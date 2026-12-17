// facts/python.mjs: the Python facts adapter. One call of the project's own interpreter
// (`-I -S -B odin_facts.py`: isolated, no `site` so no `.pth` file or `sitecustomize`
// runs, no bytecode written, `ast` only, no project code imported) parses every source it
// is given and returns, per source, each test function and class with its lines, its
// skip/skipif/xfail/parametrize marks and its class nesting.
//
// The `.venv` python is run only when it looks like a real interpreter: the venv is not
// committed to the repository (a committed one is anyone's code), it has a `pyvenv.cfg`,
// and the python resolves inside the venv or inside the `home` folder its `pyvenv.cfg`
// names, to a binary (ELF, PE or Mach-O), never a script. Anything else is `unavailable`
// with the reason, and nothing runs.
//
// Answers are never guessed: no usable python is `unavailable`; an interpreter that
// crashes, cannot start, prints more than the buffer or prints no readable JSON makes the
// whole call `broken`; a source Python cannot parse is `broken` with the reason and the
// version (an old interpreter can reject new syntax), never a test that is absent; an
// aliased mark (`skip = pytest.mark.skip`, then `@skip`) or a name defined twice is
// `unsure`.
//
// Importable: findPython, runPythonFacts, pythonAnswer.

import { spawnSync } from "node:child_process";
import {
	closeSync,
	openSync,
	readFileSync,
	readSync,
	realpathSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { git } from "../repo-view.mjs";
import { runnerAt } from "../runners.mjs";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "odin_facts.py");
const TIMEOUT_MS = 60_000;
const MAX_BUFFER = 64 * 1024 * 1024;

// The first bytes of an executable binary: ELF, PE (MZ) and the Mach-O forms.
const BINARY_MAGIC = [
	[0x7f, 0x45, 0x4c, 0x46],
	[0x4d, 0x5a],
	[0xfe, 0xed, 0xfa, 0xce],
	[0xfe, 0xed, 0xfa, 0xcf],
	[0xce, 0xfa, 0xed, 0xfe],
	[0xcf, 0xfa, 0xed, 0xfe],
	[0xca, 0xfe, 0xba, 0xbe],
];

const headOf = (path) => {
	const fd = openSync(path, "r");
	try {
		const head = Buffer.alloc(4);
		readSync(fd, head, 0, 4, 0);
		return head;
	} finally {
		closeSync(fd);
	}
};

const isBinary = (path) => {
	const head = headOf(path);
	return BINARY_MAGIC.some((magic) =>
		magic.every((byte, i) => head[i] === byte),
	);
};

const isInside = (folder, path) => {
	const rel = relative(folder, path);
	return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
};

/** The `home` folder a `pyvenv.cfg` text names, or null. */
const homeOf = (cfg) => /^\s*home\s*=\s*(.+?)\s*$/m.exec(cfg)?.[1] ?? null;

const realOrNull = (path) => {
	try {
		return realpathSync(path);
	} catch {
		return null;
	}
};

/** Why the venv at `home` (root-relative) must not be trusted as committed, or null. */
const committedWhy = (root, home) => {
	const tracked = git(root, ["ls-files", "-z", "--", home]);
	if (tracked.status !== 0) return `cannot tell whether ${home} is committed`;
	return tracked.stdout === ""
		? null
		: `${home} is committed to the repository`;
};

const cfgOf = (root, home) => {
	try {
		return readFileSync(join(root, home, "pyvenv.cfg"), "utf-8");
	} catch {
		return null;
	}
};

/** True when the real path `real` is inside one of `folders` (each resolved first). */
const insideAny = (folders, real) =>
	folders
		.filter(Boolean)
		.map(realOrNull)
		.some((folder) => folder !== null && isInside(folder, real));

/** Why the venv at `home` (root-relative) and its python `exe` must not run, or null. */
const distrust = (root, home, exe) => {
	const committed = committedWhy(root, home);
	if (committed !== null) return committed;
	const cfg = cfgOf(root, home);
	if (cfg === null) return `no pyvenv.cfg in ${home}`;
	const real = realOrNull(join(root, exe));
	const trusted =
		real !== null && insideAny([join(root, home), homeOf(cfg)], real);
	if (!trusted)
		return `${exe} resolves outside ${home} and its pyvenv.cfg home`;
	return isBinary(real) ? null : `${exe} is not an interpreter binary`;
};

/** The `.venv` python pytest would run from for a test in `folder` (runners.mjs owns
    that list): `{ python (absolute), venv (root-relative) }`, or `{ why }` when there is
    none, `{ why, venv }` when it is not trusted to run (see the header). */
export const findPython = (root, folder) => {
	const found = runnerAt(root, folder, "pytest");
	if (found.exe === undefined)
		return { why: `no Python interpreter: ${found.why}` };
	const why = distrust(root, found.home, found.exe);
	if (why !== null) return { why: `python not run: ${why}`, venv: found.home };
	return { python: join(root, found.exe), venv: found.home };
};

const lastLine = (text) =>
	String(text ?? "")
		.trim()
		.split(/\r?\n/)
		.at(-1) ?? "";

const isAnswer = (value) =>
	value?.status === "ok" &&
	value.files !== null &&
	typeof value.files === "object";

/** The parsed answer of a finished call, or a broken one. */
const answerOf = (res) => {
	if (res.error?.code === "ENOBUFS")
		return { status: "broken", why: "output too large" };
	if (res.error) return { status: "broken", why: lastLine(res.error.message) };
	if (res.status !== 0)
		return {
			status: "broken",
			why: `python exited ${res.status}: ${lastLine(res.stderr) || "no message"}`,
		};
	try {
		const value = JSON.parse(lastLine(res.stdout));
		if (isAnswer(value)) return value;
	} catch {}
	return { status: "broken", why: "python printed no readable JSON" };
};

/** The facts of every `{ key, text }` source from one call of `python`: `{ status: "ok",
    python (its version), files: Map(key -> file facts) }`, or `{ status: "broken", why }`.
    `spawn` stands in for spawnSync in tests. */
export const runPythonFacts = ({ python, sources, cwd, spawn = spawnSync }) => {
	const input = JSON.stringify({
		sources: sources.map(({ key, text }) => ({ key, text })),
	});
	const answer = answerOf(
		spawn(python, ["-I", "-S", "-B", SCRIPT], {
			cwd,
			input,
			encoding: "utf-8",
			maxBuffer: MAX_BUFFER,
			timeout: TIMEOUT_MS,
			windowsHide: true,
		}),
	);
	if (answer.status !== "ok") return answer;
	return {
		status: "ok",
		python: answer.python,
		files: new Map(Object.entries(answer.files)),
	};
};

const KIND_OF = {
	skip: "unconditional",
	xfail: "unconditional",
	skipif: "conditional",
};

/** The strongest skip of `marks`: unconditional over conditional over false. */
const strongest = (marks) => {
	const kinds = marks.map((mark) => KIND_OF[mark]).filter(Boolean);
	return (
		["unconditional", "conditional"].find((kind) => kinds.includes(kind)) ??
		false
	);
};

/** The classes enclosing a def of `chain`, outermost first. */
const enclosing = (file, chain) =>
	chain.map((_, i) =>
		file.classes.find(
			(c) =>
				c.name === chain[i] &&
				c.chain.join("::") === chain.slice(0, i).join("::"),
		),
	);

const idOf = (def) => [...def.chain, def.name].join("::");

/** The answer for one def: its lines and how it is skipped, or unsure on an alias. */
const defAnswer = (file, def, wanted) => {
	const classes = enclosing(file, def.chain).filter(Boolean);
	if ([def, ...classes].some((node) => node.aliased))
		return { status: "unsure", why: `an aliased mark decorates ${wanted}` };
	const marks = [
		...def.marks,
		...file.module_marks,
		...classes.flatMap((c) => [...c.marks, ...c.pytestmark]),
	];
	return {
		status: "ok",
		value: {
			found: true,
			lines: [def.start, def.end],
			skipped: strongest(marks),
		},
	};
};

/** What the facts of one file say of the test `title` (a pytest node id after `<path>::`,
    a `[…]` case id dropped): `{ status: "ok", value: { found, lines?, skipped? } }`, or
    unsure or broken with `why`. */
export const pythonAnswer = (file, title) => {
	if (file.status !== "ok") return { status: file.status, why: file.why };
	const wanted = title.split("[")[0];
	const defs = file.defs.filter((def) => idOf(def) === wanted);
	if (defs.length === 0) return { status: "ok", value: { found: false } };
	if (defs.length > 1)
		return {
			status: "unsure",
			why: `${wanted} is defined ${defs.length} times`,
		};
	return defAnswer(file, defs[0], wanted);
};
