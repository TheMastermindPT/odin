// odin-packet-rejected.test.ts — `odin packet` section 6, Already rejected: the earlier
// review findings (rejected, or withdrawn as Falsified) and the mechanism options not
// chosen that cite a touched file, renames followed, each marked `current` when its
// quoted lines still read the same at the checked commit and `possibly stale` otherwise.
// A source file that cannot be read is never a clean `none` (degrade-distinguishes-broken).

import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { odinHere } from "./helpers/printed.ts";
import { repoCopy } from "./helpers/repo-copy.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(120_000);
const FEATURE = ".odin/artifacts/features/alpha";
const SLICE = `${FEATURE}/slices/01-s1.md`;
const REVIEWS = ".odin/artifacts/reviews";
const OPTIONS_DIR = ".odin/evidence/features/alpha/slices/01-s1";

/** Twenty lines, line n reading `export const l<n> = <n>;`. */
const LINES = Array.from(
	{ length: 20 },
	(_, i) => `export const l${i + 1} = ${i + 1};`,
);
const SOURCE = `${LINES.join("\n")}\n`;
const quoteOf = (n: number) => `export const l${n} = ${n};`;

const sliceText = (writeSet: readonly string[]) => `# Slice s1

${writeSet.length ? `## Write set\n\n${writeSet.map((p) => `- \`${p}\``).join("\n")}\n` : ""}
### Test Contract: s1

- **TDD-exempt**: nothing to test - fixture only.
`;

type Section = {
	readonly status: string;
	readonly entries: readonly Record<string, unknown>[];
	readonly more: number;
};

type Env = {
	readonly data: {
		readonly rendered: string;
		readonly sections: Record<string, Section>;
	};
	readonly diagnostics: readonly string[];
};

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

type RepoOptions = {
	/** Where the source lives in the first commit (default `src/a.ts`). */
	readonly first?: string;
	/** Skip every commit (an unborn repository). */
	readonly unborn?: boolean;
	readonly writeSet?: readonly string[];
};

/** git, file writing and commits in the repository at `dir`. */
const toolsIn = (dir: string) => {
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
	const put = (rel: string, text: string) => {
		const path = join(dir, ...rel.split("/"));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
		return path;
	};
	const commit = (message: string) => {
		git("add", "-A");
		git("commit", "-q", "-m", message);
		return git("rev-parse", "HEAD");
	};
	return { git, put, commit };
};

const repo = (options: RepoOptions = {}) => {
	const dir = realPosix(mkdtempSync(join(tmpdir(), "odin-rejected-")));
	dirs.push(dir);
	const base = repoCopy(`rejected ${JSON.stringify(options)}`, dir, (at) => {
		const { git, put, commit } = toolsIn(at);
		git("init", "-q", "-b", "main");
		git("config", "user.email", "p@example.invalid");
		git("config", "user.name", "p");
		git("config", "core.autocrlf", "false");
		put(options.first ?? "src/a.ts", SOURCE);
		put(SLICE, sliceText(options.writeSet ?? ["src/a.ts"]));
		return options.unborn ? null : commit("first");
	});
	const { git, put, commit } = toolsIn(dir);
	// In this process: odin-packet.test.ts runs the real `odin packet`.
	const packet = (cwd = dir, ...args: string[]) => {
		const { text, exitCode } = odinHere(
			args.length
				? ["packet", ...args]
				: ["packet", "--mode", "build", "--slice-file", SLICE],
			realPosix(cwd),
		);
		expect(exitCode, text).toBe(0);
		return JSON.parse(text) as Env;
	};
	return { dir, git, put, commit, base, packet };
};

type Finding = Record<string, unknown>;

const finding = (over: Finding = {}): Finding => ({
	kind: "dr",
	id: "F1",
	title: "missing guard",
	status: "rejected",
	statusNote: "the caller checks it first",
	evidence: [
		{ path: "src/a.ts", startLine: 10, endLine: 10, quoted: [quoteOf(10)] },
	],
	...over,
});

const store = (findings: readonly Finding[]) =>
	`${JSON.stringify({ schema: 1, artifact: "r.md", target: "src", findings }, null, 2)}\n`;

const rejected = (env: Env) => env.data.sections.rejected as Section;
const sectionText = (env: Env) => {
	const r = env.data.rendered;
	const start = r.indexOf("## 6. Already rejected");
	return r.slice(start, r.indexOf("\n## ", start + 1));
};

const SRC = `${REVIEWS}/review-2026-01-01.json`;

describe("odin packet: Already rejected from review stores", () => {
	it.each(["./src/a.ts", "src\\a.ts"])(
		"1b. a store citation written %s still matches the touched src/a.ts",
		(cited) => {
			const r = repo();
			const ev = { path: cited, startLine: 10, endLine: 10 };
			r.put(
				SRC,
				store([finding({ evidence: [{ ...ev, quoted: [quoteOf(10)] }] })]),
			);
			const env = r.packet();
			expect(rejected(env).entries).toEqual([
				expect.objectContaining({
					path: "src/a.ts",
					line: 10,
					freshness: "current",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"1. a rejection on src/a.ts:10 whose quote is unchanged is current",
		() => {
			const r = repo();
			r.put(SRC, store([finding()]));
			const env = r.packet();
			expect(rejected(env).status).toBe("built");
			expect(sectionText(env)).toContain(
				`- src/a.ts:10 — rejected (missing guard): the caller checks it first (${SRC}) [current]`,
			);
			expect(rejected(env).entries).toEqual([
				{
					path: "src/a.ts",
					line: 10,
					kind: "rejected",
					claim: "missing guard",
					reason: "the caller checks it first",
					source: SRC,
					freshness: "current",
				},
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"2. a rejection whose quoted line was edited since is possibly stale",
		() => {
			const r = repo();
			r.put("src/a.ts", SOURCE.replace(quoteOf(10), "export const l10 = 99;"));
			r.commit("edit line 10");
			r.put(SRC, store([finding()]));
			expect(rejected(r.packet()).entries[0]?.freshness).toBe(
				"possibly stale (quote moved or changed)",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"3. a rejection citing src/old.ts, renamed to src/a.ts in history, is matched",
		() => {
			const r = repo({ first: "src/old.ts" });
			r.git("mv", "src/old.ts", "src/a.ts");
			r.commit("rename");
			const cite = (n: number, quoted: string) => ({
				path: "src/old.ts",
				startLine: n,
				endLine: n,
				quoted: [quoted],
			});
			r.put(
				SRC,
				store([
					finding({ evidence: [cite(10, quoteOf(10))] }),
					finding({ id: "F2", evidence: [cite(12, "gone line")] }),
				]),
			);
			const entries = rejected(r.packet()).entries;
			expect(entries).toEqual([
				expect.objectContaining({
					path: "src/a.ts",
					line: 10,
					freshness: "current",
				}),
				expect.objectContaining({
					path: "src/a.ts",
					line: 12,
					freshness: "possibly stale (renamed from src/old.ts)",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"4. withdrawn + Falsified shows as falsified; withdrawn + Resolved is absent",
		() => {
			const r = repo();
			r.put(
				SRC,
				store([
					finding({
						status: "withdrawn",
						verify: "Falsified",
						verifyNote: "the guard exists at line 3",
					}),
					finding({
						id: "F2",
						status: "withdrawn",
						verify: "Resolved",
						verifyNote: "fixed in abc",
					}),
				]),
			);
			const env = r.packet();
			expect(sectionText(env)).toContain(
				`- src/a.ts:10 — falsified (missing guard): the guard exists at line 3 (${SRC}) [current]`,
			);
			expect(sectionText(env)).not.toContain("fixed in abc");
			expect(rejected(env).entries).toHaveLength(1);
		},
		TEST_TIMEOUT,
	);

	it(
		"5. open, accepted and deferred findings are absent",
		() => {
			const r = repo();
			r.put(
				SRC,
				store(
					["open", "accepted", "deferred"].map((status, i) =>
						finding({ id: `F${i}`, status }),
					),
				),
			);
			const env = r.packet();
			expect(rejected(env)).toEqual({ status: "none", entries: [], more: 0 });
			expect(sectionText(env)).toContain(
				"nothing rejected touches these paths",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"6. eight matches show five and a `… 3 more` line",
		() => {
			const r = repo();
			r.put(
				SRC,
				store(
					Array.from({ length: 8 }, (_, i) =>
						finding({ id: `F${i + 1}`, title: `claim ${i + 1}` }),
					),
				),
			);
			const env = r.packet();
			expect(rejected(env).entries).toHaveLength(5);
			expect(rejected(env).more).toBe(3);
			expect(sectionText(env)).toContain("\n- … 3 more");
		},
		TEST_TIMEOUT,
	);

	it(
		"7. one corrupt store and one valid: built, with a diagnostic naming the corrupt one",
		() => {
			const r = repo();
			r.put(`${REVIEWS}/review-a.json`, "{not json");
			r.put(`${REVIEWS}/review-b.json`, store([finding()]));
			const env = r.packet();
			expect(rejected(env).status).toBe("built");
			expect(rejected(env).entries).toHaveLength(1);
			expect(sectionText(env)).toContain(
				`- not available: unreadable or malformed source file(s): ${REVIEWS}/review-a.json`,
			);
			expect(
				env.diagnostics.filter((d) => d.includes(`${REVIEWS}/review-a.json`)),
			).toHaveLength(1);
		},
		TEST_TIMEOUT,
	);

	it(
		"8. every store corrupt and nothing matched: not-available, never none",
		() => {
			const r = repo();
			r.put(`${REVIEWS}/review-a.json`, "{not json");
			r.put(
				".odin/artifacts/architecture-reviews/ar-b.json",
				JSON.stringify({ findings: "x" }),
			);
			const env = r.packet();
			expect(rejected(env).status).toBe("not-available");
			expect(sectionText(env)).toContain("not available:");
			for (const name of [
				`${REVIEWS}/review-a.json`,
				".odin/artifacts/architecture-reviews/ar-b.json",
			])
				expect(env.diagnostics.some((d) => d.includes(name))).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"12. a reason with a newline renders on one line; a fake token is redacted",
		() => {
			const r = repo();
			const token = ["gh", "p_", "x".repeat(36)].join("");
			r.put(
				SRC,
				store([
					finding({ statusNote: "line one\r\nline two\t\u0007 end" }),
					finding({ id: "F2", statusNote: `leaked ${token} here` }),
				]),
			);
			const env = r.packet();
			const text = sectionText(env);
			expect(text).toContain(
				"- src/a.ts:10 — rejected (missing guard): line one line two end (",
			);
			expect(text).toContain(
				`- src/a.ts:10 — rejected: [redacted: github-token] (${SRC}) [current]`,
			);
			expect(env.data.rendered).not.toContain(token);
		},
		TEST_TIMEOUT,
	);

	it(
		"12b. claim and reason together are cut to 200 characters with `…`",
		() => {
			const r = repo();
			r.put(SRC, store([finding({ statusNote: "w".repeat(400) })]));
			const [entry] = rejected(r.packet()).entries;
			const claim = String(entry?.claim);
			const reason = String(entry?.reason);
			expect(claim.length + reason.length).toBe(200);
			expect(reason.endsWith("…")).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"16. a finding with several matching evidence entries is one entry",
		() => {
			const r = repo();
			r.put(
				SRC,
				store([
					finding({
						evidence: [
							{
								path: "src/a.ts",
								startLine: 10,
								endLine: 10,
								quoted: ["nope"],
							},
							{
								path: "src/a.ts",
								startLine: 12,
								endLine: 12,
								quoted: [quoteOf(12)],
							},
						],
					}),
				]),
			);
			const entries = rejected(r.packet()).entries;
			expect(entries).toEqual([
				expect.objectContaining({ line: 12, freshness: "current" }),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"17. no touched files while a rejection exists: not available, saying why, never none",
		() => {
			const r = repo({ writeSet: [] });
			r.put(SRC, store([finding()]));
			const env = r.packet();
			expect(rejected(env).status).toBe("not-available");
			expect(sectionText(env)).toBe(
				"## 6. Already rejected\n\nnot available: no touched files (the slice names no file), so 1 earlier rejection(s) could not be matched\n",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"17b. no touched files and nothing rejected anywhere: none, `no touched files`",
		() => {
			const r = repo({ writeSet: [] });
			const env = r.packet();
			expect(rejected(env)).toEqual({ status: "none", entries: [], more: 0 });
			expect(sectionText(env)).toBe(
				"## 6. Already rejected\n\nno touched files\n",
			);
		},
		TEST_TIMEOUT,
	);
});

const optionRow = (n: number, mechanism: string, failsAt: string) =>
	`OPTION ${n} | ${mechanism} | fails when: input ${n} -> wrong ${n} | fails at: ${failsAt} | switch cost: cost ${n} | grounding: src/a.ts:1`;

const optionsFile = (rows: readonly string[], chosen: readonly string[]) =>
	[...rows, `options: ${rows.length}`, "", ...chosen, ""].join("\n");

const OPT = `${OPTIONS_DIR}/mechanism-options-1.md`;

describe("odin packet: Already rejected from mechanism options", () => {
	it.each(["./src/a.ts:5", "src\\a.ts:5"])(
		"9b. an option row citing %s still matches the touched src/a.ts",
		(at) => {
			const r = repo();
			r.put(
				OPT,
				optionsFile([optionRow(1, "lock file", at)], ["chosen: author"]),
			);
			const env = r.packet();
			expect(rejected(env).entries).toEqual([
				expect.objectContaining({ kind: "option", path: "src/a.ts", line: 5 }),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"9. `chosen: OPTION 2`: row 1 shows as option not chosen, row 2 is absent",
		() => {
			const r = repo();
			r.put(
				OPT,
				optionsFile(
					[
						optionRow(1, "lock file", "src/a.ts:5"),
						optionRow(2, "queue", "src/a.ts:7"),
					],
					["chosen: OPTION 2"],
				),
			);
			const env = r.packet();
			expect(sectionText(env)).toContain(
				`- src/a.ts:5 — option not chosen (lock file): input 1 -> wrong 1 (${OPT}) [possibly stale (no quote to check)]`,
			);
			expect(sectionText(env)).not.toContain("src/a.ts:7");
			expect(rejected(env).entries).toEqual([
				expect.objectContaining({ kind: "option", line: 5 }),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"10. `chosen: author`: every row shows",
		() => {
			const r = repo();
			r.put(
				OPT,
				optionsFile(
					[
						optionRow(1, "lock file", "src/a.ts:5"),
						optionRow(2, "queue", "`src/a.ts:7`"),
					],
					["chosen: author"],
				),
			);
			const lines = rejected(r.packet()).entries.map((e) => e.line);
			expect(lines.sort()).toEqual([5, 7]);
		},
		TEST_TIMEOUT,
	);

	it(
		"11. no `chosen:` line: not available, naming the file, with a diagnostic",
		() => {
			const r = repo();
			r.put(OPT, optionsFile([optionRow(1, "lock file", "src/a.ts:5")], []));
			const env = r.packet();
			expect(rejected(env).status).toBe("not-available");
			expect(sectionText(env)).toContain(
				`not available: no \`chosen:\` line in ${OPT}`,
			);
			expect(
				env.diagnostics.some(
					(d) => d.includes(OPT) && d.includes("no `chosen:` line"),
				),
			).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["two `chosen:` lines", ["chosen: OPTION 1", "chosen: author"]],
		["an OPTION that is not there", ["chosen: OPTION 9"]],
	])(
		"11b. %s is malformed: skipped with a diagnostic, never guessed",
		(_, chosen) => {
			const r = repo();
			r.put(
				OPT,
				optionsFile(
					[
						optionRow(1, "lock file", "src/a.ts:5"),
						optionRow(2, "queue", "src/a.ts:7"),
					],
					chosen,
				),
			);
			const env = r.packet();
			expect(rejected(env).entries).toEqual([]);
			expect(rejected(env).status).toBe("not-available");
			expect(
				env.diagnostics.some((d) => d.includes(OPT) && d.includes("malformed")),
			).toBe(true);
		},
		TEST_TIMEOUT,
	);

	const OTHER =
		".odin/evidence/features/beta/slices/01-s1/mechanism-options-1.md";

	it(
		"11f. another slice's file with no `chosen:` line counts only when a row names a touched file",
		() => {
			const r = repo();
			r.put(OTHER, optionsFile([optionRow(1, "lock file", "src/z.ts:5")], []));
			const apart = r.packet();
			expect(rejected(apart).status).toBe("none");
			r.put(OTHER, optionsFile([optionRow(1, "lock file", "src/a.ts:5")], []));
			const env = r.packet();
			expect(rejected(env).status).toBe("not-available");
			expect(sectionText(env)).toContain(OTHER);
		},
		TEST_TIMEOUT,
	);

	it(
		"11h. the slice's own file with no `chosen:` line is a gap whatever its rows name",
		() => {
			const r = repo();
			for (const at of ["n/a", "lib/far.ts:3"]) {
				r.put(OPT, optionsFile([optionRow(1, "lock file", at)], []));
				const env = r.packet();
				expect(rejected(env).status).toBe("not-available");
				expect(sectionText(env)).toContain(`no \`chosen:\` line in ${OPT}`);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"11i. the slice's own option leads, before five earlier findings",
		() => {
			const r = repo();
			r.put(
				SRC,
				store(
					Array.from({ length: 5 }, (_, i) => finding({ id: `F${i + 1}` })),
				),
			);
			r.put(
				OPT,
				optionsFile(
					[optionRow(1, "lock file", "lib/far.ts:3")],
					["chosen: author"],
				),
			);
			const { entries, more } = rejected(r.packet());
			expect(entries.map((e) => e.kind)).toEqual([
				"option",
				"rejected",
				"rejected",
				"rejected",
				"rejected",
			]);
			expect(more).toBe(1);
		},
		TEST_TIMEOUT,
	);

	it.each([
		[
			"no `options:` line and a misspelled row",
			`${optionRow(1, "lock file", "src/a.ts:5")}\n${optionRow(2, "queue", "src/a.ts:7").replace("OPTION", "OPTOIN")}\nchosen: author\n`,
			[
				"has no `options: <k>` line, so a lost row would not show",
				"a line looks like an option row but is none: `OPTOIN 2 | queue",
			],
			true,
		],
		[
			"no `options:` line",
			`${optionRow(1, "lock file", "src/a.ts:5")}\nchosen: author\n`,
			["has no `options: <k>` line, so a lost row would not show"],
			false,
		],
		[
			"prose beside its rows",
			`# Options\n\nWe compared two.\n\n${optionsFile([optionRow(1, "lock file", "src/a.ts:5")], ["chosen: author"])}`,
			["holds more than the scout's reply, first: `# Options`"],
			false,
		],
	])(
		"11j. a file with %s is still read, with a diagnostic",
		(_, text, reasons, gap) => {
			const r = repo();
			r.put(OPT, text);
			const env = r.packet();
			expect(rejected(env).entries).toEqual([
				expect.objectContaining({ kind: "option", line: 5 }),
			]);
			const said = env.diagnostics.filter((d) => d.includes(OPT));
			expect(said).toHaveLength(1);
			for (const reason of reasons) expect(said[0]).toContain(reason);
			expect(said[0]).toMatch(NEEDS_FORMAT);
			expect(
				sectionText(env).includes(
					`- not available: unread option row(s) in ${OPT}`,
				),
			).toBe(gap);
		},
		TEST_TIMEOUT,
	);

	it(
		"11k. the scout's documented trailers are not prose, and a quoted line is redacted",
		() => {
			const r = repo();
			const rows = [optionRow(1, "lock file", "src/a.ts:5")];
			const file = optionsFile(rows, ["chosen: author"]);
			r.put(
				OPT,
				`anchored: the packet named it\nfewer than two real options: one way\n${file}`,
			);
			expect(r.packet().diagnostics.some((d) => d.includes(OPT))).toBe(false);
			const token = ["gh", "p_", "x".repeat(36)].join("");
			r.put(OPT, `${token} pasted\n${file}`);
			const said = r.packet().diagnostics.filter((d) => d.includes(OPT));
			expect(said[0]).toContain("first: [redacted: github-token]");
		},
		TEST_TIMEOUT,
	);

	it(
		"11l. the author's mechanism before the run and the outcome are read; another outcome is named",
		() => {
			const r = repo();
			const file = (outcome: string) =>
				`author before: a queue per cart\n\n${optionsFile([optionRow(1, "lock file", "src/a.ts:5")], ["chosen: author"])}outcome: ${outcome}\n`;
			const said = (outcome: string) => {
				r.put(OPT, file(outcome));
				return r.packet().diagnostics.filter((d) => d.includes(OPT));
			};
			for (const outcome of [
				"kept",
				"improved: a timeout from OPTION 1",
				"switched",
				"first choice",
			])
				expect(said(outcome), outcome).toEqual([]);
			expect(said("improved")[0]).toContain("first: `outcome: improved`");
			expect(said("better")[0]).toContain("first: `outcome: better`");
		},
		TEST_TIMEOUT,
	);

	it(
		"11n. the `model:` line that says which model was asked for is expected; one with no single model is not",
		() => {
			const r = repo();
			const said = (model: string) => {
				r.put(
					OPT,
					optionsFile(
						[optionRow(1, "lock file", "src/a.ts:5")],
						[`model: ${model}`, "chosen: author"],
					),
				);
				const env = r.packet();
				expect(rejected(env).entries).toHaveLength(1);
				return env.diagnostics.filter((d) => d.includes(OPT));
			};
			expect(said("fable")).toEqual([]);
			expect(said("fable or opus")[0]).toContain(
				"first: `model: fable or opus`",
			);
		},
		TEST_TIMEOUT,
	);

	it.each(["a queue per cart", "none"])(
		"11m. a run with no scout reply (author before: %s) is named, never a bad file",
		(before) => {
			const r = repo();
			r.put(OPT, `author before: ${before}\n`);
			const env = r.packet();
			expect(env.diagnostics.filter((d) => d.includes(OPT))).toEqual([
				`already rejected: ${OPT} skipped: holds only the author's mechanism, so that run has no scout reply`,
			]);
			expect(sectionText(env)).not.toContain("malformed");
			r.put(OPT, `author before: ${before}\nchosen: author\n`);
			expect(sectionText(r.packet())).toContain("malformed");
		},
		TEST_TIMEOUT,
	);

	it.each(["src/", "src/*.ts"])(
		"21. an earlier rejection on a file under the planned `%s` is shown",
		(entry) => {
			const r = repo({ writeSet: [entry] });
			r.put(SRC, store([finding()]));
			const env = r.packet();
			expect(rejected(env).entries).toEqual([
				expect.objectContaining({
					path: "src/a.ts",
					line: 10,
					freshness: "current",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"22. a rejection a planned folder does not reach is a diagnostic, since renames are not followed there",
		() => {
			const NOTE =
				"already rejected: renames are not followed under `src/`: 1 earlier rejection(s) on other paths not shown";
			const r = repo({ writeSet: ["src/"] });
			r.put(
				OTHER,
				optionsFile([optionRow(1, "x", "old/a.ts:3")], ["chosen: author"]),
			);
			expect(r.packet().diagnostics).toContain(NOTE);
			r.put(
				OTHER,
				optionsFile([optionRow(1, "x", "src/a.ts:3")], ["chosen: author"]),
			);
			expect(r.packet().diagnostics).not.toContain(NOTE);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["outside its write-set", ["src/a.ts"]],
		["with no write-set yet", []],
		["with only a folder in its write-set", ["lib/"]],
	])(
		"11g. intent mode: the slice's own options not chosen are shown %s",
		(_, writeSet) => {
			const r = repo({ writeSet });
			const file = optionsFile(
				[
					optionRow(1, "lock file", "src/caller.ts:5"),
					optionRow(2, "queue", "src/a.ts:7"),
				],
				["chosen: OPTION 2"],
			);
			r.put(OPT, file);
			r.put(OTHER, file);
			const env = r.packet(r.dir, "--mode", "intent", "--slice-file", SLICE);
			expect(rejected(env).entries).toEqual([
				expect.objectContaining({
					kind: "option",
					path: "src/caller.ts",
					source: OPT,
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	const NEEDS_FORMAT =
		/expected .*`OPTION <n> \| .*`options: <k>`.*`chosen: OPTION <n>` or `chosen: author`.*Mechanism Options in skills\/_shared\/dimension-sweep-and-checkpoint\.md/;

	it.each([
		[
			"free prose",
			"# Options\n\nWe compared a lock file with a queue. The queue was chosen.\n",
		],
		[
			"free prose with a `chosen:` line and no row",
			"We compared a lock file with a queue.\n\nchosen: author\n",
		],
		[
			"a choice explained on its line",
			optionsFile(
				[optionRow(1, "lock file", "src/a.ts:5")],
				["chosen: OPTION 1 because it is simpler"],
			),
		],
		[
			"an OPTION written as a list item",
			optionsFile(
				["- OPTION 1: a lock file, fails at src/a.ts:5"],
				["chosen: author"],
			),
		],
		[
			"an `options:` count that differs from the rows",
			`${optionRow(1, "lock file", "src/a.ts:5")}\noptions: 2\nchosen: author\n`,
		],
		[
			"two locations in one `fails at:`",
			optionsFile(
				[optionRow(1, "lock file", "src/a.ts:5, src/b.ts:7")],
				["chosen: author"],
			),
		],
	])(
		"11c. %s is refused with the expected format and the guide that shows it",
		(_, text) => {
			const r = repo();
			r.put(OPT, text);
			const env = r.packet();
			expect(rejected(env).status).toBe("not-available");
			expect(sectionText(env)).toContain(
				`not available: unreadable or malformed source file(s): ${OPT}`,
			);
			const said = env.diagnostics.filter((d) => d.includes(OPT));
			expect(said).toHaveLength(1);
			expect(said[0]).toContain("malformed");
			expect(said[0]).toMatch(NEEDS_FORMAT);
		},
		TEST_TIMEOUT,
	);

	it(
		"11d. a run that found no real option (`options: 0`, `chosen: author`) is not malformed",
		() => {
			const r = repo();
			r.put(
				OPT,
				"fewer than two real options: one way only\noptions: 0\nchosen: author\n",
			);
			const env = r.packet();
			expect(rejected(env).status).toBe("none");
			expect(env.diagnostics.some((d) => d.includes(OPT))).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"11e. the guide's example file is one the packet accepts",
		() => {
			const guide = readFileSync(
				new URL(
					"../skills/_shared/dimension-sweep-and-checkpoint.md",
					import.meta.url,
				),
				"utf-8",
			).replace(/\r\n/g, "\n");
			const example = [...guide.matchAll(/^ *```text\n([\s\S]*?)^ *```$/gm)]
				.map((m) => (m[1] ?? "").replace(/^ {3}/gm, ""))
				.find((block) => block.startsWith("author before: "));
			expect(example).toBeDefined();
			const r = repo({ writeSet: ["src/cart.ts"] });
			r.put(OPT, example ?? "");
			const env = r.packet();
			expect(rejected(env).entries).toEqual([
				expect.objectContaining({ kind: "option", path: "src/cart.ts" }),
			]);
			expect(env.diagnostics.some((d) => d.includes(OPT))).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"18. the slice's own row with `fails at: n/a` shows without a line; another slice's stays out",
		() => {
			const r = repo();
			r.put(
				OPT,
				optionsFile(
					[
						optionRow(1, "lock file", "n/a"),
						optionRow(2, "queue", "src/a.ts:7"),
					],
					["chosen: author"],
				),
			);
			r.put(
				OTHER,
				optionsFile([optionRow(1, "other slice", "n/a")], ["chosen: author"]),
			);
			const env = r.packet();
			expect(rejected(env).entries).toEqual([
				expect.objectContaining({ line: 7 }),
				expect.objectContaining({ path: SLICE, line: null, source: OPT }),
			]);
			expect(sectionText(env)).toContain(
				`- ${SLICE} — option not chosen (lock file): input 1 -> wrong 1 (${OPT}) [possibly stale (no code location)]`,
			);
			expect(env.diagnostics.some((d) => d.includes(OPT))).toBe(false);
			const schema = runOdin(["packet", "--schema"], r.dir).json();
			expect(validate(env, schema)).toEqual([]);
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet: Already rejected across modes and layouts", () => {
	it(
		"13. candidate mode: a rejection citing the file the slice renamed is shown on its new name, current",
		() => {
			const r = repo({ first: "src/old.ts", writeSet: ["src/new.ts"] });
			r.git("mv", "src/old.ts", "src/new.ts");
			const candidate = r.commit("rename in the slice");
			const patch = r.put(
				"out/s1.patch",
				r.git("diff", r.base ?? "", candidate),
			);
			r.put(
				SRC,
				store([
					finding({
						evidence: [
							{
								path: "src/old.ts",
								startLine: 10,
								endLine: 10,
								quoted: [quoteOf(10)],
							},
						],
					}),
				]),
			);
			const env = r.packet(
				r.dir,
				"--mode",
				"candidate",
				"--slice-file",
				SLICE,
				"--base",
				r.base ?? "",
				"--candidate",
				candidate,
				"--patch",
				patch,
			);
			expect(rejected(env).status).toBe("built");
			expect(rejected(env).entries).toHaveLength(1);
			expect(rejected(env).entries[0]).toMatchObject({
				path: "src/new.ts",
				line: 10,
				source: SRC,
				freshness: "current",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"14. an unborn repository: exact paths only, with a diagnostic",
		() => {
			const r = repo({ unborn: true });
			r.put(SRC, store([finding()]));
			const env = r.packet();
			expect(rejected(env).entries).toEqual([
				expect.objectContaining({
					path: "src/a.ts",
					freshness: "possibly stale (no commit to check quote)",
				}),
			]);
			expect(
				env.diagnostics.some((d) => d.includes("no commit to follow renames")),
			).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"15. a linked worktree with `.odin/` only in the main checkout reads its stores",
		() => {
			const r = repo();
			r.put(".gitignore", ".odin/\n");
			r.git("rm", "-r", "-q", "--cached", ".odin");
			r.commit("ignore .odin");
			r.put(SRC, store([finding()]));
			const wt = `${r.dir}-wt`;
			dirs.push(wt);
			r.git("worktree", "add", "-q", "-b", "feat", wt);
			const env = r.packet(
				wt,
				"--mode",
				"build",
				"--slice-file",
				join(r.dir, ...SLICE.split("/")),
			);
			expect(rejected(env).entries).toEqual([
				expect.objectContaining({
					path: "src/a.ts",
					source: SRC,
					freshness: "current",
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"15b. a linked worktree and the main checkout each holding a store at the same path with the same ids keep both",
		() => {
			const r = repo();
			r.put(".gitignore", ".odin/\n");
			r.git("rm", "-r", "-q", "--cached", ".odin");
			r.commit("ignore .odin");
			r.put(SRC, store([finding({ title: "home guard" })]));
			const wt = `${r.dir}-wt`;
			dirs.push(wt);
			r.git("worktree", "add", "-q", "-b", "feat", wt);
			const twin = join(wt, ...SRC.split("/"));
			mkdirSync(dirname(twin), { recursive: true });
			writeFileSync(twin, store([finding({ title: "root guard" })]));
			const env = r.packet(
				wt,
				"--mode",
				"build",
				"--slice-file",
				join(r.dir, ...SLICE.split("/")),
			);
			expect(
				rejected(env)
					.entries.map((e) => e.claim)
					.sort(),
			).toEqual(["home guard", "root guard"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"19. --schema validates the section with entries in it",
		() => {
			const r = repo();
			r.put(SRC, store([finding()]));
			const env = r.packet();
			expect(rejected(env).entries).toHaveLength(1);
			const schema = runOdin(["packet", "--schema"], r.dir).json();
			expect(validate(env, schema)).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"20. sections are numbered 1–8 with Already rejected sixth and Developer Context last",
		() => {
			const r = repo();
			const headings = r
				.packet()
				.data.rendered.split("\n")
				.filter((l) => l.startsWith("## "));
			expect(headings.slice(5)).toEqual([
				"## 6. Already rejected",
				"## 7. Evidence and deterministic checks",
				"## 8. Developer Context",
			]);
		},
		TEST_TIMEOUT,
	);
});
