// facts-sweep.ts: `odin facts-sweep [--root <dir>] [--json] [--out <file>]`: a one-shot,
// read-only comparison of the test scanner and the Python facts adapter over every
// git-tracked pytest file under the root (default the cwd), through the shadow's own
// comparison (skills/_shared/facts/sweep.mjs). It prints a readable summary (the files,
// tests compared, agreed, disagreed, unsure, broken and unavailable, and the venvs used)
// and every disagreement with what each engine said; `--json` prints the envelope
// instead, `--out` also writes the JSONL lines (each answer that is not agreement, then
// the summary) to a file. Nothing in the swept repository is written: an `--out` inside
// its working tree, its git dir or its common git dir is refused, and so is an existing
// file unless `--force` is given. Broken and unavailable are counted in files and in
// tests, separately; the `broken` list has one entry per broken file.
//
// A judging command:
//   any disagreement                                       -> changes-required, exit 1
//   else any venv not ok, or anything unsure, broken,
//   unavailable or unreadable                              -> uncertain, exit 0 (never ok)
//   else no test compared at all                           -> uncertain, exit 0
//   else                                                   -> acceptable, exit 0
// Outside a repository, a missing --root, bad arguments or a refused or unwritable
// --out is broken, exit 2.
//
// `--lang js` (default `python`) compares the scanner with the syntax tree ast-grep reads
// over the JS/TS test files instead, with the same options (facts-sweep-js.ts).

import { existsSync, writeFileSync } from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path";
import type {
	Sweep,
	SweepSummary,
	SweepVenv,
} from "../skills/_shared/facts/sweep.d.mts";
import { sweepFacts } from "../skills/_shared/facts/sweep.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { JS_DATA_SCHEMA, jsSweep } from "./facts-sweep-js.ts";
import {
	BROKEN,
	brokenLine,
	count,
	DISAGREEMENTS,
	disagreementLine,
	nullable,
	plural,
	REASON,
	reasonLine,
	section,
	UNREADABLE,
	unlessEmpty,
} from "./facts-sweep-parts.ts";
import { gitProblem, gitTop, runGit } from "./git.ts";

const USAGE =
	"odin facts-sweep [--lang python|js] [--root <dir>] [--json] [--out <file> [--force]]";

const PYTHON_DATA_SCHEMA = schema.object({
	summary: schema.object({
		files: count(),
		tests: count(),
		compared: count(),
		agreed: count(),
		disagreed: count(),
		unsure: count(),
		broken_files: count(),
		broken_tests: count(),
		unavailable_files: count(),
		unavailable_tests: count(),
		unreadable: count(),
		venvs: schema.array(
			schema.object({
				venv: nullable(schema.string()),
				status: schema.oneOfValues(["ok", "unavailable", "broken"]),
				python: nullable(schema.string()),
				why: nullable(schema.string()),
				calls: count(),
				files: count(),
				tests: count(),
				compared: count(),
				agreed: count(),
			}),
		),
	}),
	disagreements: DISAGREEMENTS,
	unsure: schema.array(REASON),
	broken: BROKEN,
	unreadable: UNREADABLE,
	out: nullable(schema.string()),
});

const countsLine = (s: SweepSummary): string =>
	`${plural(s.files, "file")}, ${plural(s.tests, "test")}: ${s.compared} compared, ${s.agreed} agreed, ${s.disagreed} disagreed, ${s.unsure} unsure, ${s.broken_tests} broken tests in ${plural(s.broken_files, "file")}, ${s.unavailable_tests} unavailable tests in ${plural(s.unavailable_files, "file")}`;

const venvLine = (v: SweepVenv): string => {
	const python = v.python === null ? "" : ` (Python ${v.python})`;
	const why = v.why === null ? "" : `: ${v.why}`;
	return `venv ${v.venv ?? "(none)"}: ${v.status}${python}${why}, ${plural(v.calls, "call")}, ${plural(v.files, "file")}, ${plural(v.tests, "test")}`;
};

const textOf = (verdict: string, sweep: Sweep): string => {
	const { summary } = sweep;
	const disagreements = sweep.disagreements.map(disagreementLine);
	const lines = [
		`facts-sweep: ${verdict}`,
		countsLine(summary),
		...summary.venvs.map(venvLine),
		...sweep.notes.map((note) => `note: ${note}`),
		...(disagreements.length ? [] : ["", "no disagreements"]),
		...section("disagreements", disagreements),
		...section("unsure", sweep.unsure.map(reasonLine)),
		...section("broken files", sweep.broken.map(brokenLine)),
		...section("unreadable", sweep.unreadable.map(reasonLine)),
	];
	return `${lines.join("\n")}\n`;
};

/** The verdict and exit code of a sweep (see the header). */
const judge = (s: SweepSummary) => {
	if (s.disagreed > 0)
		return { verdict: "changes-required", exitCode: 1 } as const;
	const unsettled =
		s.unsure + s.broken_files + s.unavailable_files + s.unreadable;
	if (unsettled > 0 || s.venvs.some((v) => v.status !== "ok"))
		return { verdict: "uncertain", exitCode: 0 } as const;
	return { verdict: "acceptable", exitCode: 0 } as const;
};

/** Where `--out` asks to write, for the repository at `top`. */
type OutCall = {
	readonly out: string;
	readonly top: string;
	readonly force: boolean;
};

/** The real path `--out` names: the file's own when it exists, else its folder's. */
const realOut = ({ out }: OutCall): string =>
	existsSync(out) ? realPath(out) : join(realPath(dirname(out)), basename(out));

/** The real folders of the repository an `--out` must stay out of. */
const repoFolders = ({ top }: OutCall): string[] => {
	const run = runGit(top, [
		"rev-parse",
		"--path-format=absolute",
		"--absolute-git-dir",
		"--git-common-dir",
	]);
	if (!run.ok) throw new Error(`cannot find the git dir: ${gitProblem(run)}`);
	const dirs = run.stdout.split("\n").filter((line) => line.trim() !== "");
	return [top, ...dirs].map((dir) => realPath(dir.trim()));
};

/** True when a relative path climbs out of its base (`..`, `../x`, `..\\x`), not a name like `..cache`. */
const isAbove = (rel: string): boolean =>
	rel === ".." || rel.startsWith("../") || rel.startsWith("..\\");

/** The `--out` path, refused (a UsageError naming it) inside the repository at `top`,
    or when it exists and `force` is not given. */
const checkedOut = (call: OutCall): string => {
	const { out, force } = call;
	const real = realOut(call);
	const inside = repoFolders(call).find((folder) => {
		const rel = relative(folder, real);
		return rel === "" || (!isAbove(rel) && !isAbsolute(rel));
	});
	if (inside !== undefined)
		throw new UsageError(
			`--out ${out} is inside the swept repository (${inside}): choose a path outside it`,
		);
	if (!force && existsSync(out))
		throw new UsageError(
			`--out ${out} already exists: pass --force to replace it`,
		);
	return out;
};

/** The Python sweep as the command answers it, the fields jsSweep gives too. */
const pythonSweep = (where: {
	readonly top: string;
	readonly folder: string;
}) => {
	const swept = sweepFacts(where);
	const { verdict, exitCode, notes } = unlessEmpty(
		{ ...judge(swept.summary), notes: swept.notes },
		swept.summary,
	);
	const sweep = { ...swept, notes };
	const { lines, notes: _notes, ...data } = sweep;
	return {
		exitCode,
		verdict,
		summary: countsLine(sweep.summary),
		data,
		diagnostics: [...notes],
		text: textOf(verdict, sweep),
		lines,
	};
};

/** The sweep of the language `--lang` names. */
const sweepOf = (lang: string) => {
	if (lang === "python") return pythonSweep;
	if (lang === "js") return jsSweep;
	throw new UsageError(`--lang must be python or js, got ${lang}`);
};

const run = (args: readonly string[], cwd: string): CommandResult => {
	const { values, positionals } = parseCall(args, {
		lang: { type: "string" },
		root: { type: "string" },
		json: { type: "boolean" },
		out: { type: "string" },
		force: { type: "boolean" },
	});
	requirePositionals(positionals, 0, "nothing");
	const force = values.force === true;
	if (force && values.out === undefined)
		throw new UsageError("--force only goes with --out");
	const sweep = sweepOf(values.lang ?? "python");
	const folder = realPath(resolve(cwd, values.root ?? "."));
	const top = gitTop(folder);
	const out =
		values.out === undefined
			? null
			: checkedOut({ out: resolve(cwd, values.out), top, force });
	const { lines, text, data, ...answer } = sweep({ top, folder });
	if (out !== null)
		writeFileSync(
			out,
			lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
			{ flag: force ? "w" : "wx" },
		);
	return {
		status: "ok",
		...answer,
		data: { ...data, out },
		...(values.json ? {} : { text }),
	};
};

export const factsSweepCommand: Command = {
	name: "facts-sweep",
	summary:
		"Compare the test scanner and the Python facts adapter over every tracked pytest file, or with --lang js the scanner and ast-grep over the JS/TS test files, read-only: a summary and each disagreement (--json for the envelope, --out for JSONL).",
	usage: USAGE,
	judges: true,
	dataSchema: schema.oneOf(PYTHON_DATA_SCHEMA, JS_DATA_SCHEMA),
	run: (args, { cwd }) => run(args, cwd),
};
