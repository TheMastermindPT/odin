// doctor-stacks.ts — the test stacks a repository shows that Odin has no built-in runner
// for (runners.mjs knows vitest, playwright, pytest and jest): Go, Rust, Bun and
// `node --test`. The runners check (doctor-runners.ts) adds one line per stack as
// information, saying how to re-prove anyway; the lines never change its status.
//
// Reads only the repository's package.json files; nothing is run. One that cannot be
// read or parsed shows no stack and gets its own information line, `<path>: cannot be
// read (<code>)` or `<path>: not valid JSON`, never quoting its content.

import { readFileSync } from "node:fs";
import { join } from "node:path";

const basename = (path: string): string =>
	path.slice(path.lastIndexOf("/") + 1);

/** A package.json read: its script lines, or why it could not be used (never its
    content). */
type Manifest =
	| { readonly scripts: readonly string[] }
	| { readonly problem: string };

const codeOf = (error: unknown): string =>
	String((error as NodeJS.ErrnoException | null)?.code ?? "unknown");

/** A package.json: the repository root and its `/`-separated path from there. */
type ManifestFile = { readonly root: string; readonly path: string };

/** The text of the package.json `file`, or why it cannot be read. */
const textAt = ({
	root,
	path,
}: ManifestFile): { readonly text: string } | { readonly problem: string } => {
	try {
		return { text: readFileSync(join(root, ...path.split("/")), "utf-8") };
	} catch (error) {
		return { problem: `${path}: cannot be read (${codeOf(error)})` };
	}
};

/** The script lines of the package.json `file`, or a line saying it cannot be read or
    is not JSON (degrade-distinguishes-broken). */
const manifestAt = (file: ManifestFile): Manifest => {
	const { path } = file;
	const read = textAt(file);
	if ("problem" in read) return read;
	let pkg: { scripts?: unknown };
	try {
		pkg = JSON.parse(read.text);
	} catch {
		return { problem: `${path}: not valid JSON` };
	}
	const scripts: unknown = pkg?.scripts;
	return {
		scripts:
			scripts && typeof scripts === "object"
				? Object.values(scripts).filter((s) => typeof s === "string")
				: [],
	};
};

type Facts = {
	readonly names: ReadonlySet<string>;
	readonly paths: readonly string[];
	readonly scripts: readonly string[];
};

const scriptRuns = (facts: Facts, command: RegExp): boolean =>
	facts.scripts.some((script) => command.test(script));

/** Each stack, in the order its line is listed, with how the repository shows it. */
const STACKS: readonly {
	readonly stack: string;
	readonly shows: (facts: Facts) => boolean;
}[] = [
	{
		stack: "Go",
		shows: (f) =>
			f.names.has("go.mod") && f.paths.some((p) => p.endsWith("_test.go")),
	},
	{ stack: "Rust", shows: (f) => f.names.has("Cargo.toml") },
	{
		stack: "Bun",
		shows: (f) =>
			(f.names.has("bun.lockb") || f.names.has("bun.lock")) &&
			scriptRuns(f, /\bbun\s+test\b/),
	},
	{
		stack: "node --test",
		shows: (f) => scriptRuns(f, /\bnode\s+(?:--\S+\s+)*--test\b/),
	},
];

const LINE =
	"no built-in runner yet; reprove-red still works with -- <your test command> (use {tests} for the test files and {report} for a JUnit XML report; see odin --help), and preflight needs that tail written by hand";

/** One line per package.json that cannot be read or parsed, then one per stack the
    repository at `root` (its files `paths`) shows. */
export const unrunnableStackLines = (
	root: string,
	paths: readonly string[],
): string[] => {
	const read = paths
		.filter((p) => basename(p) === "package.json")
		.map((path) => manifestAt({ root, path }));
	const manifests = read.flatMap((m) => ("problem" in m ? [] : [m]));
	const facts: Facts = {
		names: new Set(paths.map(basename)),
		paths,
		scripts: manifests.flatMap((m) => m.scripts),
	};
	return [
		...read.flatMap((m) => ("problem" in m ? [m.problem] : [])),
		...STACKS.filter(({ shows }) => shows(facts)).map(
			({ stack }) => `${stack}: ${LINE}`,
		),
	];
};
