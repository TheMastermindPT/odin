// tests/odin-decide-regen.test.mjs — W3c Slice 2: the decision log `odin decide` writes
// under `.odin/decisions/log/` is never a standing decision. regen-decisions-index.mjs
// reads `.odin/decisions/*.md` only, so after many decisions (and a planted log file
// that looks accepted) its block and CLAUDE.md are unchanged. Also: the copied-plugin
// smoke requires `odin decide`.

import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { REQUIRED_COMMANDS } from "../scripts/dev/smoke-copied-plugin.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import {
	checkBlock,
	readDecisions,
	renderBlock,
	writeBlock,
} from "../skills/_shared/regen-decisions-index.mjs";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(60_000);
const TARGET = ".odin/artifacts/features/alpha/slices/01-s1.md";
const LOG = ".odin/decisions/log";

const TMP = realPosix(mkdtempSync(join(tmpdir(), "odin-decide-regen-")));
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

const put = (dir, rel, text) => {
	const path = join(dir, ...rel.split("/"));
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
};

const repo = () => {
	const dir = `${TMP}/r`;
	mkdirSync(dir, { recursive: true });
	const git = (...args) => execFileSync("git", args, { cwd: dir });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	put(dir, TARGET, "# Slice s1\n");
	return dir;
};

const lead = (i) => [
	"decide",
	"--target",
	TARGET,
	"--choice",
	`Choice ${i}`,
	"--rejected",
	`Rejected ${i}`,
	"--owner",
	"lead",
	"--source",
	"fixture",
];

describe("odin decide: the standing-decisions index never reads the log", () => {
	it(
		"9. after many decisions the regen output and CLAUDE.md are unchanged",
		() => {
			const dir = repo();
			put(
				dir,
				".odin/decisions/std.md",
				"---\nkey: std\nstatus: accepted\nrule: one rule\n---\n\nbody\n",
			);
			put(dir, "CLAUDE.md", "# Project\n");
			writeBlock(dir);
			const claude = readFileSync(join(dir, "CLAUDE.md"), "utf-8");
			const block = renderBlock(readDecisions(dir));
			for (let i = 0; i < 5; i++) {
				const res = runOdin(lead(i), dir);
				expect(res.status, res.stdout).toBe(0);
			}
			expect(readdirSync(join(dir, ...LOG.split("/")))).toHaveLength(5);
			put(
				dir,
				`${LOG}/planted.md`,
				"---\nkey: planted\nstatus: accepted\nrule: never shown\n---\n",
			);
			expect(renderBlock(readDecisions(dir))).toBe(block);
			expect(block).toContain("**std**");
			expect(block).not.toContain("planted");
			expect(readDecisions(dir).map((d) => d.file)).toEqual(["std.md"]);
			expect(checkBlock(dir)).toBe(true);
			expect(writeBlock(dir)).toBe(false);
			expect(readFileSync(join(dir, "CLAUDE.md"), "utf-8")).toBe(claude);
		},
		TEST_TIMEOUT,
	);
});

describe("odin decide: the copied-plugin smoke", () => {
	it("12b. REQUIRED_COMMANDS lists decide", () => {
		expect(REQUIRED_COMMANDS).toContain("decide");
	});
});
