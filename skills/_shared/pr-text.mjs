// pr-text.mjs: the last check of a pull request's text (odin#122). `/odin:pr` runs it on
// the finished body and title before it asks, after each edit and before it sends, and
// the outward-action hook runs it again on `gh pr create|edit` (hooks/_pr-text-note.mjs).
//
// CLI: `node pr-text.mjs --body <file, or - for stdin> [--title <text>]`, run in the
// repository. Lines on stdout, never the text that was found:
//   pr-text: clean              exit 0
//   title: <rule>               exit 1, one line for each finding
//   body line <n>: <rule>
// Exit 2 with `pr-text: broken: <detail>` on stderr: it cannot tell. An empty body and one
// that is not UTF-8 text are broken, never clean.
//
// Rules: the content rules of `odin scan` and of the pre-send gate (lineRuleIds: tokens,
// personal-path, private-term, spike-marker), and repository-path, which only this check
// has: the folder of any worktree of this repository, or its git folder, with either
// slash, in any case on Windows, and there also as Git Bash writes it (`/c/...`). A
// repository at the root of a disk has no such pattern. The gate's rule on cited file
// names (tracked-env-file) is left out: the name of an env file is no secret.
//
// Known limits, read as clean: a folder written with percent-encoding or with spaces
// escaped for Bash (`/my\ app`), by a Windows 8.3 short name, or as a network path
// (`\\server\share`) that git does not print; a path cut by a line break. The commit
// messages of the branch are not read: `git push` sends them as they are.
//
// Importable: placePattern.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { cycleCommonAt } from "./cycles.mjs";
import { isMain } from "./is-main.mjs";
import { privateTermPattern, privateTerms } from "./odin-issue.mjs";
import { realPosix } from "./real-path.mjs";
import { lineRuleIds } from "./secret-rules.mjs";
import { listWorktrees } from "./worktrees.mjs";

const REPOSITORY_PATH = "repository-path";

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// What may not stand right before a path (else it is part of a longer one, or of a web
// address), and right after it (else it is the start of another name).
const NOT_BEFORE = "(?<![\\p{L}\\p{N}_.~/-])";
const NOT_AFTER = "(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}_])";

/** The pattern of the absolute folder `path` in a line whose slashes are all `/`; null
    for the root of a disk, which would match nearly anything. */
export const placePattern = (path, windows = process.platform === "win32") => {
	const place = path.replaceAll("\\", "/").replace(/\/+$/, "");
	if (/^(?:[a-z]:)?$/i.test(place)) return null;
	const [, drive, rest] = /^([a-z]):(\/.*)$/i.exec(place) ?? [];
	const start =
		drive === undefined
			? `${NOT_BEFORE}${escaped(place)}`
			: `(?:(?<![\\p{L}\\p{N}])${drive}:|${NOT_BEFORE}(?:/mnt)?/${drive})${escaped(rest)}`;
	return new RegExp(`${start}${NOT_AFTER}`, windows ? "iu" : "u");
};

/** The patterns of this repository's folders: its worktrees, its git folder, and `cwd`
    as it is written, which may lead there through a link. */
const placesOf = (cwd) => {
	const common = realPosix(cycleCommonAt(cwd));
	const roots = listWorktrees(cwd).map(({ path }) => path);
	return [...new Set([...roots, common, resolve(cwd)])]
		.map((path) => placePattern(path))
		.filter((pattern) => pattern !== null);
};

/** `line` with `/` for every run of `\`, and without `file://` before a path. */
const withSlashes = (line) =>
	line.replace(/\\+/g, "/").replace(/file:\/\/(?=\/)/gi, " ");

/** The reader of one line for the repository at `cwd`: the ids of the rules that hit. */
const rulesFor = (cwd) => {
	const places = placesOf(cwd);
	const terms = privateTerms().map(privateTermPattern);
	return (line) => {
		const plain = withSlashes(line);
		const here = places.some((pattern) => pattern.test(plain));
		// The plain line too: personal-path knows no path that was escaped twice.
		const ids = [...lineRuleIds(line, terms), ...lineRuleIds(plain, terms)];
		return [...new Set([...ids, ...(here ? [REPOSITORY_PATH] : [])])];
	};
};

const bytesOf = (path) => {
	try {
		return readFileSync(path === "-" ? 0 : path);
	} catch (error) {
		throw new Error(`cannot read ${path} (${error.code ?? error.message})`);
	}
};

/** The text of the body at `path`; throws when it is empty or not UTF-8 text. */
const bodyOf = (path) => {
	const bytes = bytesOf(path);
	let text;
	try {
		text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
	} catch {
		text = "\0";
	}
	if (text.includes("\0")) throw new Error(`${path} is not UTF-8 text`);
	if (text.trim() === "") throw new Error(`${path} is empty`);
	return text;
};

/** Every finding of the call `argv` in `cwd`, as the line it prints. */
const findingsOf = (argv, cwd) => {
	const { values } = parseArgs({
		args: argv,
		options: { body: { type: "string" }, title: { type: "string" } },
	});
	if (!values.body) throw new Error("--body is required");
	const rulesOf = rulesFor(cwd);
	const body = bodyOf(values.body).split(/\r\n|\r|\n/);
	return [
		...rulesOf(values.title ?? "").map((rule) => `title: ${rule}`),
		...body.flatMap((line, i) =>
			rulesOf(line).map((rule) => `body line ${i + 1}: ${rule}`),
		),
	];
};

if (isMain(import.meta.url)) {
	try {
		const findings = findingsOf(process.argv.slice(2), process.cwd());
		const lines = findings.length > 0 ? findings : ["pr-text: clean"];
		process.stdout.write(`${lines.join("\n")}\n`);
		process.exitCode = findings.length > 0 ? 1 : 0;
	} catch (error) {
		process.stderr.write(`pr-text: broken: ${error?.message ?? error}\n`);
		process.exitCode = 2;
	}
}
