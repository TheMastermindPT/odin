// facts-sweep.ts: `odin facts-sweep [--root <dir>] [--json] [--out <file>]`: a one-shot,
// read-only comparison of the test scanner and the Python facts adapter over every
// git-tracked pytest file under the root (default the cwd), through the shadow's own
// comparison (skills/_shared/facts/sweep.mjs). It prints a readable summary (the files,
// tests compared, agreed, disagreed, unsure, broken and unavailable, and the venvs used)
// and every disagreement with what each engine said; `--json` prints the envelope
// instead, `--out` also writes the JSONL lines (each answer that is not agreement, then
// the summary) to a file. Nothing in the repository is written.
//
// A judging command:
//   any disagreement                                      -> changes-required, exit 1
//   else any unsure, broken, unavailable or unreadable    -> uncertain, exit 0 (never ok)
//   else                                                  -> acceptable, exit 0
// Outside a repository, a missing --root, bad arguments or an --out that cannot be
// written is broken, exit 2.

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type {
	Placement,
	Reason,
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
	type JsonSchema,
	schema,
} from "./contract.ts";
import { gitTop } from "./git.ts";

const USAGE = "odin facts-sweep [--root <dir>] [--json] [--out <file>]";

const count = schema.integer;
const nullable = (of: JsonSchema): JsonSchema =>
	schema.oneOf(of, schema.null());

const PLACEMENT = schema.oneOf(
	schema.object({ found: { const: false } }),
	schema.object({
		found: { const: true },
		lines: schema.array(count()),
		skipped: schema.oneOf(
			schema.boolean(),
			schema.oneOfValues(["conditional", "unconditional"]),
		),
	}),
);

const REASON = schema.object({
	path: schema.string(),
	test: nullable(schema.string()),
	why: schema.string(),
});

const DATA_SCHEMA = schema.object({
	summary: schema.object({
		files: count(),
		tests: count(),
		compared: count(),
		agreed: count(),
		disagreed: count(),
		unsure: count(),
		broken: count(),
		unavailable: count(),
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
	disagreements: schema.array(
		schema.object({
			path: schema.string(),
			test: schema.string(),
			differs: schema.oneOfValues([
				"range",
				"skip state",
				"range and skip state",
				"missing in scanner",
				"missing in ast",
			]),
			scanner: PLACEMENT,
			ast: PLACEMENT,
		}),
	),
	unsure: schema.array(REASON),
	broken: schema.array(REASON),
	unreadable: schema.array(
		schema.object({ path: schema.string(), why: schema.string() }),
	),
	out: nullable(schema.string()),
});

const plural = (n: number, word: string): string =>
	`${n} ${word}${n === 1 ? "" : "s"}`;

const countsLine = (s: SweepSummary): string =>
	`${plural(s.files, "file")}, ${plural(s.tests, "test")}: ${s.compared} compared, ${s.agreed} agreed, ${s.disagreed} disagreed, ${s.unsure} unsure, ${s.broken} broken, ${s.unavailable} unavailable`;

const venvLine = (v: SweepVenv): string => {
	const python = v.python === null ? "" : ` (Python ${v.python})`;
	const why = v.why === null ? "" : `: ${v.why}`;
	return `venv ${v.venv ?? "(none)"}: ${v.status}${python}${why}, ${plural(v.calls, "call")}, ${plural(v.files, "file")}, ${plural(v.tests, "test")}`;
};

const placementText = (p: Placement): string => {
	if (!p.found) return "not found";
	const skip = p.skipped === false ? "not skipped" : `skipped (${p.skipped})`;
	return `lines ${p.lines[0]}-${p.lines[1]}, ${skip}`;
};

const reasonLine = (r: Omit<Reason, "test"> & Partial<Reason>): string =>
	`  ${r.path}${r.test ? `::${r.test}` : ""}  ${r.why}`;

/** A titled section of `items`, or nothing when there are none. */
const section = (title: string, items: readonly string[]): string[] =>
	items.length ? ["", `${title} (${items.length}):`, ...items] : [];

const textOf = (verdict: string, sweep: Sweep): string => {
	const { summary } = sweep;
	const disagreements = sweep.disagreements.map(
		(d) =>
			`  ${d.path}::${d.test}  ${d.differs}  scanner: ${placementText(d.scanner)}  ast: ${placementText(d.ast)}`,
	);
	const lines = [
		`facts-sweep: ${verdict}`,
		countsLine(summary),
		...summary.venvs.map(venvLine),
		...sweep.notes.map((note) => `note: ${note}`),
		...(disagreements.length ? [] : ["", "no disagreements"]),
		...section("disagreements", disagreements),
		...section("unsure", sweep.unsure.map(reasonLine)),
		...section("broken", sweep.broken.map(reasonLine)),
		...section("unreadable", sweep.unreadable.map(reasonLine)),
	];
	return `${lines.join("\n")}\n`;
};

/** The verdict and exit code of a sweep (see the header). */
const judge = (s: SweepSummary) => {
	if (s.disagreed > 0)
		return { verdict: "changes-required", exitCode: 1 } as const;
	if (s.unsure + s.broken + s.unavailable + s.unreadable > 0)
		return { verdict: "uncertain", exitCode: 0 } as const;
	return { verdict: "acceptable", exitCode: 0 } as const;
};

const run = (args: readonly string[], cwd: string): CommandResult => {
	const { values, positionals } = parseCall(args, {
		root: { type: "string" },
		json: { type: "boolean" },
		out: { type: "string" },
	});
	requirePositionals(positionals, 0, "nothing");
	const folder = realPath(resolve(cwd, values.root ?? "."));
	const sweep = sweepFacts({ top: gitTop(folder), folder });
	const out = values.out === undefined ? null : resolve(cwd, values.out);
	if (out !== null)
		writeFileSync(
			out,
			sweep.lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
		);
	const { verdict, exitCode } = judge(sweep.summary);
	const { summary, disagreements, unsure, broken, unreadable, notes } = sweep;
	return {
		status: "ok",
		exitCode,
		verdict,
		summary: countsLine(summary),
		data: { summary, disagreements, unsure, broken, unreadable, out },
		diagnostics: [...notes],
		...(values.json ? {} : { text: textOf(verdict, sweep) }),
	};
};

export const factsSweepCommand: Command = {
	name: "facts-sweep",
	summary:
		"Compare the test scanner and the Python facts adapter over every tracked pytest file, read-only: a summary and each disagreement (--json for the envelope, --out for JSONL).",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
