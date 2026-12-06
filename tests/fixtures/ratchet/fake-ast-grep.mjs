// fake-ast-grep.mjs: the only `ast-grep` the rule-ratchet unit tests reach (a shim on a
// test PATH runs it; the real ast-grep runs only in the integration tests that name it).
// Each call appends `{ args, cwd, files, rules }` to FAKE_SG_LOG (one JSON line): `files`
// every file under the cwd with its text, `rules` the rule files a scan's config names,
// so a test can see what Odin exported and compiled.
//   scan -c <sgconfig> ... .   reads the config's `ruleDirs`, then each rule file there
//       (JSON). For each file of the rule's `files` (a `[c]` class read as c) and not in
//       its `ignores`, it counts every match of `rule.pattern` read literally, `$NAME`
//       standing for any text without `)`, line by line. Like ast-grep 0.44.0 it skips
//       a line right after one holding `ast-grep-ignore`. Like ast-grep it skips a file
//       under a dot folder, or a dotfile, unless given `--no-ignore hidden`. Prints one
//       JSON array, ast-grep's `--json=compact` shape, `file` with the platform's
//       separator; exit 0.
//   test ...                   prints FAKE_SG_TEST_STDOUT and exits FAKE_SG_TEST_EXIT
//       (default 0).
// FAKE_SG_STDOUT, when set, answers any call with that text and exit FAKE_SG_EXIT.
// A scan given `--inspect summary` prints ast-grep 0.44.0's file summary line to stderr,
// `sg: summary|file: scannedFileCount=<n>,skippedFileCount=<m>`: n every file under the
// cwd (FAKE_SG_SCANNED overrides it), m 0 (FAKE_SG_SKIPPED); FAKE_SG_NO_SUMMARY=1 prints
// none.

import { appendFileSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const args = process.argv.slice(2);
const cwd = process.cwd();

const filesUnder = (dir) =>
	readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		return statSync(path).isDirectory() ? filesUnder(path) : [path];
	});
const posix = (path) => relative(cwd, path).split(sep).join("/");

/** The rule files of the `-c` config's `ruleDirs`, parsed. */
const configRules = () => {
	const configPath = resolve(cwd, args[args.indexOf("-c") + 1]);
	return readFileSync(configPath, "utf-8")
		.split("\n")
		.filter((line) => line.startsWith("  - "))
		.map((line) => resolve(dirname(configPath), line.slice(4).trim()))
		.flatMap((dir) =>
			readdirSync(dir).map((name) =>
				JSON.parse(readFileSync(join(dir, name), "utf-8")),
			),
		);
};
const rules = args[0] === "scan" ? configRules() : [];

if (process.env.FAKE_SG_LOG) {
	const files = Object.fromEntries(
		filesUnder(cwd).map((path) => [posix(path), readFileSync(path, "utf-8")]),
	);
	appendFileSync(
		process.env.FAKE_SG_LOG,
		`${JSON.stringify({ args, cwd, files, rules })}\n`,
	);
}

if (
	args[0] === "scan" &&
	args.join(" ").includes("--inspect summary") &&
	process.env.FAKE_SG_NO_SUMMARY !== "1"
) {
	const scanned = process.env.FAKE_SG_SCANNED ?? filesUnder(cwd).length;
	const skipped = process.env.FAKE_SG_SKIPPED ?? 0;
	process.stderr.write(
		`sg: summary|file: scannedFileCount=${scanned},skippedFileCount=${skipped}\n`,
	);
}

if (process.env.FAKE_SG_STDOUT !== undefined) {
	process.stdout.write(process.env.FAKE_SG_STDOUT);
	process.exit(Number(process.env.FAKE_SG_EXIT ?? 0));
}

if (args[0] === "test") {
	process.stdout.write(process.env.FAKE_SG_TEST_STDOUT ?? "");
	process.exit(Number(process.env.FAKE_SG_TEST_EXIT ?? 0));
}

const literal = (glob) => glob.replace(/\[(.)\]/g, "$1");
const matcher = (pattern) =>
	new RegExp(
		pattern.replace(/[.*+?^{}()|[\]\\]/g, "\\$&").replace(/\$[A-Z]+/g, "[^)]*"),
		"g",
	);

/** The text of the repo-relative `file`, or null when it is not there. */
const textOf = (file) => {
	try {
		return readFileSync(join(cwd, file), "utf-8");
	} catch {
		return null;
	}
};

const seesHidden = args.join(" ").includes("--no-ignore hidden");
/** True when ast-grep would skip `file` as hidden: a part of it starts with a dot. */
const hidden = (file) =>
	!seesHidden && file.split("/").some((part) => part.startsWith("."));

const hits = [];
for (const rule of rules) {
	const ignores = new Set((rule.ignores ?? []).map(literal));
	const re = matcher(rule.rule.pattern);
	for (const file of (rule.files ?? []).map(literal)) {
		const text = ignores.has(file) || hidden(file) ? null : textOf(file);
		if (text === null) continue;
		const lines = text.split("\n");
		lines.forEach((line, i) => {
			if (i > 0 && lines[i - 1].includes("ast-grep-ignore")) return;
			for (const m of line.matchAll(re))
				hits.push({
					text: m[0],
					range: { start: { line: i, column: m.index } },
					file: file.split("/").join(sep),
					ruleId: rule.id,
				});
		});
	}
}
process.stdout.write(JSON.stringify(hits));
