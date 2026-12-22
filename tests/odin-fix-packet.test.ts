// odin-fix-packet.test.ts: `odin fix-packet` builds the code reviewer's packet for round
// 2 or later of a review stage: the fix patch, the lines outside it that name what it
// changed, a pointer to the round's full packet, and the prior findings the fix claims
// to address, last. It answers `full` (send the full blind packet) when the fix touches a
// file no fixed prior finding cites, when no prior finding was fixed, or when the fix
// packet would be over 60% of the full one; it is broken when an input cannot be read.
// Seams: runCli in-process on fixture repositories.

import { execFileSync } from "node:child_process";
import {
	existsSync,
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
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { fixPacketCommand } from "../src/fix-packet.ts";
import { validate } from "./helpers/json-schema.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const REVIEW = `## Plan Review (candidate 1)

| source | plan-loc | codebase-loc | severity | dimension | finding | recommendation | resolution |
| --- | --- | --- | --- | --- | --- | --- | --- |
| code | s1 B1 | \`src/calc.py:2\` | blocker | correctness | FIXED-FINDING-MARK total drops the last item | sum every item | fixed — patch: off by one |
| coverage | s1 B2 | \`src/report.py:9\` | concern | verification-coverage | DISMISSED-FINDING-MARK report wording | reword | dismissed — out of scope |
`;

const BIG = `${"filler line of the full packet\n".repeat(800)}LAST-LINE\n`;

const repo = () => {
	const dir = realPosix(mkdtempSync(join(tmpdir(), "odin-fix-packet-")));
	dirs.push(dir);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
	const put = (files: Record<string, string>) => {
		for (const [rel, text] of Object.entries(files)) {
			const path = join(dir, ...rel.split("/"));
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, text);
		}
	};
	const commit = (files: Record<string, string>) => {
		put(files);
		git("add", "-A");
		git("commit", "-q", "-m", "step");
		return git("rev-parse", "HEAD");
	};
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	git("config", "core.autocrlf", "false");
	const fixPacket = (...args: string[]) => {
		const out = runCli(["fix-packet", ...args], { cwd: dir });
		const env = JSON.parse(out.text);
		expect(validate(env, envelopeSchema(fixPacketCommand))).toEqual([]);
		return { exitCode: out.exitCode, env };
	};
	return { dir, commit, put, fixPacket };
};

/** A repository with a first candidate, the full packet of the next round and the
    prior round's review; returns the first candidate's revision. */
const candidateRound = (full = BIG) => {
	const r = repo();
	const prior = r.commit({
		"src/calc.py": "def total(items):\n    return sum(items[:-1])\n",
		"src/use.py":
			"from calc import total\n\n\ndef show(xs):\n    return total(xs)\n",
		"src/report.py": "def report():\n    return 'r'\n",
	});
	r.put({ ".odin/out/full.md": full, ".odin/out/review-1.md": REVIEW });
	return { ...r, prior };
};

const candidateArgs = (prior: string, candidate: string) => [
	"--mode",
	"candidate",
	"--full",
	".odin/out/full.md",
	"--findings",
	".odin/out/review-1.md",
	"--prior",
	prior,
	"--candidate",
	candidate,
	"--out",
	".odin/out/fix.md",
];

describe("odin fix-packet: candidate rounds", () => {
	it(
		"builds a fix packet with the patch and callers first and the fixed prior findings last",
		() => {
			const r = candidateRound();
			const candidate = r.commit({
				"src/calc.py": "def total(items):\n    return sum(items)\n",
			});
			const { exitCode, env } = r.fixPacket(
				...candidateArgs(r.prior, candidate),
			);
			expect(exitCode).toBe(0);
			expect(env.data.packet).toBe("fix");
			expect(env.data.changed).toEqual(["src/calc.py"]);
			expect(env.data.findings).toBe(1);
			expect(env.data.fix_bytes).toBeLessThan(env.data.full_bytes);
			expect(env.data.ratio).toBe(
				Math.round((env.data.fix_bytes / env.data.full_bytes) * 100) / 100,
			);
			const text = readFileSync(join(r.dir, ".odin/out/fix.md"), "utf-8");
			expect(Buffer.byteLength(text)).toBe(env.data.fix_bytes);
			const order = [
				"## 1. Fix patch",
				"## 2. Direct callers",
				"## 3. The full packet",
				"## 4. Prior findings the fix claims to address (read last)",
			].map((h) => text.indexOf(h));
			expect(order.every((at) => at >= 0)).toBe(true);
			expect([...order].sort((a, b) => a - b)).toEqual(order);
			expect(text).toContain("+    return sum(items)");
			expect(text).toMatch(/`src\/use\.py:5`: +return total\(xs\)/);
			expect(text).not.toContain("`src/calc.py:1`");
			expect(text).toContain("`.odin/out/full.md`");
			expect(text).toContain("FIXED-FINDING-MARK");
			expect(text).not.toContain("DISMISSED-FINDING-MARK");
		},
		TIMEOUT,
	);

	it(
		"answers full when the fix touches a file no fixed prior finding cites",
		() => {
			const r = candidateRound();
			const candidate = r.commit({
				"src/calc.py": "def total(items):\n    return sum(items)\n",
				"src/report.py": "def report():\n    return 'report'\n",
			});
			const { exitCode, env } = r.fixPacket(
				...candidateArgs(r.prior, candidate),
			);
			expect(exitCode).toBe(0);
			expect(env.data.packet).toBe("full");
			expect(env.data.why).toBe(
				"the fix touches files no fixed prior finding cites: src/report.py",
			);
			expect(existsSync(join(r.dir, ".odin/out/fix.md"))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"answers full when a fixed finding names the file only by its bare name, not its repository path",
		() => {
			const r = candidateRound();
			r.put({
				".odin/out/review-1.md": REVIEW.replace(
					"`src/calc.py:2`",
					"`calc.py:2`",
				),
			});
			const candidate = r.commit({
				"src/calc.py": "def total(items):\n    return sum(items)\n",
			});
			const { env } = r.fixPacket(...candidateArgs(r.prior, candidate));
			expect(env.data.packet).toBe("full");
			expect(env.data.why).toBe(
				"the fix touches files no fixed prior finding cites: src/calc.py",
			);
		},
		TIMEOUT,
	);

	it(
		"answers full when the fix packet would be over 60% of the full packet",
		() => {
			const r = candidateRound("a small full packet\n");
			const candidate = r.commit({
				"src/calc.py": "def total(items):\n    return sum(items)\n",
			});
			const { env } = r.fixPacket(...candidateArgs(r.prior, candidate));
			expect(env.data.packet).toBe("full");
			expect(env.data.why).toMatch(
				/^the fix packet would be \d+% of the full packet, over 60%$/,
			);
			expect(existsSync(join(r.dir, ".odin/out/fix.md"))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"answers full when no prior finding was fixed",
		() => {
			const r = candidateRound();
			r.put({
				".odin/out/review-1.md": REVIEW.replace(
					"fixed — patch: off by one",
					"deferred — later",
				),
			});
			const candidate = r.commit({
				"src/calc.py": "def total(items):\n    return sum(items)\n",
			});
			const { env } = r.fixPacket(...candidateArgs(r.prior, candidate));
			expect(env.data.packet).toBe("full");
			expect(env.data.why).toBe("no prior finding is marked fixed");
		},
		TIMEOUT,
	);

	it(
		"is broken and says to send the full packet when the findings file cannot be read",
		() => {
			const r = candidateRound();
			const candidate = r.commit({
				"src/calc.py": "def total(items):\n    return sum(items)\n",
			});
			const args = candidateArgs(r.prior, candidate);
			args[args.indexOf(".odin/out/review-1.md")] = ".odin/out/missing.md";
			const { exitCode, env } = r.fixPacket(...args);
			expect(exitCode).toBe(2);
			expect(env.summary).toMatch(
				/^fix-packet: cannot build, send the full packet: /,
			);
		},
		TIMEOUT,
	);
});

/** A packet line, or one built from the fixture repository's absolute path. */
type Line = string | ((dir: string) => string);

/** An intent round whose prior and full packets differ on one line: `old` in the prior
    packet and `now` in this round's; `src/calc.py`, `src/report.py` and
    `.odin/notes/kept.md` are tracked, `.odin/notes/loose.md` is on disk. */
const intentRound = (old: Line, now: Line, review = REVIEW) => {
	const r = repo();
	r.commit({
		"README.md": "x\n",
		"src/calc.py": "def total(items):\n    return sum(items)\n",
		"src/report.py": "def report():\n    return 'r'\n",
		".odin/notes/kept.md": "kept\n",
	});
	r.put({ ".odin/notes/loose.md": "loose\n" });
	const line = (l: Line) => (typeof l === "string" ? l : l(r.dir));
	old = line(old);
	now = line(now);
	r.put({
		".odin/out/prior.md": `${BIG}${old}\n`,
		".odin/out/full.md": `${BIG}${now}\n`,
		".odin/out/review-1.md": review,
	});
	return r.fixPacket(
		"--mode",
		"intent",
		"--full",
		".odin/out/full.md",
		"--prior-packet",
		".odin/out/prior.md",
		"--findings",
		".odin/out/review-1.md",
		"--out",
		".odin/out/fix.md",
	);
};

describe("odin fix-packet: intent rounds", () => {
	it(
		"builds the patch from the prior round's full packet, leaving the feature's own files out of what the fix touches",
		() => {
			const r = repo();
			r.commit({
				"README.md": "x\n",
				"src/calc.py": "def total(items):\n    return sum(items)\n",
			});
			const prior = `${BIG}- artifact: \`.odin/artifacts/features/f/slices/01-s1.md\` hash aaa\n- B1 reads \`src/calc.py\`, old example\n`;
			const full = `${BIG}- artifact: \`.odin/artifacts/features/f/slices/01-s1.md\` hash bbb\n- B1 reads \`src/calc.py\`, new example\n`;
			r.put({
				".odin/out/prior.md": prior,
				".odin/out/full.md": full,
				".odin/out/review-1.md": REVIEW,
			});
			const { exitCode, env } = r.fixPacket(
				"--mode",
				"intent",
				"--full",
				".odin/out/full.md",
				"--prior-packet",
				".odin/out/prior.md",
				"--findings",
				".odin/out/review-1.md",
				"--out",
				".odin/out/fix.md",
			);
			expect(exitCode).toBe(0);
			expect(env.data.packet).toBe("fix");
			expect(env.data.changed).toEqual(["src/calc.py"]);
			const text = readFileSync(join(r.dir, ".odin/out/fix.md"), "utf-8");
			expect(text).toContain("+- B1 reads `src/calc.py`, new example");
			expect(text).toContain("## 2. Direct callers\n\nnot applicable");
		},
		TIMEOUT,
	);

	it.each([
		["a decimal", "`2.5`", "`3.5`"],
		["a Python module name", "`pkg.module`", "`pkg.other_module`"],
		["a behavior or decision id", "`S1.B2`", "`S1.B3`"],
		[
			"a path whose drive prefix the token scan strips",
			"`C:/work/repo/.odin/artifacts/f/approved-0a1b2c.md`",
			"`C:/work/repo/.odin/artifacts/f/approved-3d4e5f.md`",
		],
		["a nested feature-file path", "`x/.odin/a.md`", "`x/.odin/b.md`"],
		["a path outside the repository", "`../other/a.ts`", "`../other/b.ts`"],
		[
			"an absolute path outside the repository",
			"`C:/elsewhere/a.ts`",
			"`C:/elsewhere/b.ts`",
		],
		[
			"a feature file the repository tracks",
			"`.odin/notes/kept.md` v1",
			"`.odin/notes/kept.md` v2",
		],
		[
			"a feature file on disk",
			"`.odin/notes/loose.md` v1",
			"`.odin/notes/loose.md` v2",
		],
		["a version number", "`v1/2.5`", "`v1/3.5`"],
	])(
		"does not count %s as a touched file",
		(_, old, now) => {
			const { exitCode, env } = intentRound(
				`- B1 reads \`src/calc.py\` with ${old}`,
				`- B1 reads \`src/calc.py\` with ${now}`,
			);
			expect(exitCode).toBe(0);
			expect(env.data.changed).toEqual(["src/calc.py"]);
			expect(env.data.packet).toBe("fix");
		},
		TIMEOUT,
	);

	it.each([
		["a new file", "`src/brand-new.ts`", "src/brand-new.ts"],
		["a bare file name", "`report.py`", "report.py"],
		["a backslashed path", "`src\\report.py`", "src/report.py"],
		[
			"a Git Bash absolute path inside the repository",
			(dir: string) =>
				`\`${dir.replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`)}/src/report.py\``,
			"src/report.py",
		],
		[
			"an absolute path inside the repository",
			(dir: string) => `\`${dir}/src/report.py\``,
			"src/report.py",
		],
	])(
		"counts %s as a touched file, so a fix no finding cites gets the full packet",
		(_, token, path) => {
			const { env } = intentRound(
				"- B1 reads `src/calc.py`, old example",
				(dir) =>
					`- B1 reads \`src/calc.py\` and ${typeof token === "string" ? token : token(dir)}, new example`,
			);
			expect(env.data.changed).toEqual(["src/calc.py", path].sort());
			expect(env.data.packet).toBe("full");
			expect(env.data.why).toBe(
				`the fix touches files no fixed prior finding cites: ${path}`,
			);
		},
		TIMEOUT,
	);

	it(
		"still answers full when the fix names a repository file no fixed finding cites",
		() => {
			const { env } = intentRound(
				"- B1 reads `src/calc.py`, old example",
				"- B1 reads `src/calc.py` and `src/report.py`, new example",
			);
			expect(env.data.changed).toEqual(["src/calc.py", "src/report.py"]);
			expect(env.data.packet).toBe("full");
			expect(env.data.why).toBe(
				"the fix touches files no fixed prior finding cites: src/report.py",
			);
		},
		TIMEOUT,
	);

	it(
		"warns when a findings table has no resolution column instead of falling back silently",
		() => {
			const review = REVIEW.replace(" resolution |", " note |");
			const { env } = intentRound(
				"- B1 reads `src/calc.py`, old example",
				"- B1 reads `src/calc.py`, new example",
				review,
			);
			expect(env.data.packet).toBe("full");
			expect(env.data.why).toBe("no prior finding is marked fixed");
			expect(env.diagnostics).toContain(
				"warning: 1 of 1 findings tables has no resolution or triage column, so none of its rows can count as fixed",
			);
		},
		TIMEOUT,
	);

	it(
		"warns when a findings table marks no row fixed",
		() => {
			const review = REVIEW.replace(
				"fixed — patch: off by one",
				"deferred — later",
			);
			const { env } = intentRound(
				"- B1 reads `src/calc.py`, old example",
				"- B1 reads `src/calc.py`, new example",
				review,
			);
			expect(env.data.packet).toBe("full");
			expect(env.diagnostics).toContain(
				"warning: 1 of 1 findings tables marks no row fixed in its resolution or triage column",
			);
		},
		TIMEOUT,
	);

	it(
		"gives no warning when every findings table marks a row fixed",
		() => {
			const { env } = intentRound(
				"- B1 reads `src/calc.py`, old example",
				"- B1 reads `src/calc.py`, new example",
			);
			expect(env.data.packet).toBe("fix");
			expect(env.diagnostics).toEqual([]);
		},
		TIMEOUT,
	);
});
