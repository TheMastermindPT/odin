// odin-approve.test.ts — approvals for the feature layout (docs/design/w1-cli-and-slices.md
// sections 1-2) and the `odin approve` command (section 3): feature files keep their
// approved copies under their feature-relative path, a sidecar's file_sha256 catches a
// tampered copy, recorded_at never ties, CRLF never costs an approval, and each
// decision is its own envelope.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	checkApproval,
	inspectApproval,
	recordApproval,
} from "../skills/_shared/approval.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { onYesTo } from "./helpers/said-yes.mjs";
import { toldClaude } from "./helpers/told-claude.mjs";

const HELPER = fileURLToPath(
	new URL("../skills/_shared/approval.mjs", import.meta.url),
);
const HOOKS = fileURLToPath(new URL("../hooks/", import.meta.url));

const dirs: string[] = [];
afterEach(() => {
	vi.useRealTimers();
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

type Doc = {
	readonly slice: string;
	readonly extra?: string;
	readonly eol?: string;
};

const docText = ({ slice, extra = "", eol = "\n" }: Doc) =>
	`---
date: d
author: a
commit: c
branch: b
repository: r
status: in-progress
---

# Slice ${slice}

### Test Contract: ${slice}

- **Behavior B1**: At capacity, an item is rejected.
  - Example: capacity 2, [A, B], add C -> failure; [A, B] kept.
${extra}
## Developer Context

- 2026-11-20: intent agreed.
`.replaceAll("\n", eol);

const S1: Doc = { slice: "s1" };

/** A file under test: its path and the edits the tests make to it. */
const textFile = (path: string) => ({
	path,
	dir: dirname(path),
	read: () => readFileSync(path, "utf-8"),
	write: (text: string) => writeFileSync(path, text),
	append: (text: string) => appendFileSync(path, text),
	/** The approved copy's sidecar, parsed. */
	sidecar: () =>
		JSON.parse(readFileSync(path.replace(/\.md$/, ".json"), "utf-8")),
	setSidecar: (value: object) =>
		writeFileSync(path.replace(/\.md$/, ".json"), JSON.stringify(value)),
});
type TextFile = ReturnType<typeof textFile>;

const replaceIn = (file: TextFile, from: string, to: string) =>
	file.write(file.read().replace(from, to));

const BEHAVIOR_CHANGE = ["failure", "refused"] as const;

/** A fresh project folder (canonical, as the helpers print paths). */
const project = () => {
	const home = realPath(mkdtempSync(join(tmpdir(), "odin-approve-")));
	dirs.push(home);
	const put = (rel: string, text: string) => {
		const path = join(home, ...rel.split("/"));
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
		return textFile(path);
	};
	const odin = (...args: string[]) => {
		const res = runOdin(args, home);
		const env = res.json();
		return {
			status: res.status,
			env,
			data: env.data as Record<string, unknown>,
		};
	};
	return {
		home,
		put,
		odin,
		evidence: (rel: string) =>
			join(home, ".odin", "evidence", ...rel.split("/")),
		check: (file: TextFile) => checkApproval(file.path, home),
		/** `odin approve record`, which must succeed; the approved copy. */
		record: (file: TextFile) => {
			const { status, data } = onYesTo(file.path, home, () =>
				odin("approve", "record", file.path),
			);
			expect(status).toBe(0);
			return textFile(String(data.copy));
		},
	};
};

const mdIn = (dir: string) => readdirSync(dir).filter((n) => n.endsWith(".md"));

describe("approved copies of feature files", () => {
	it("keeps two features' slices of the same name apart, under their feature-relative paths", () => {
		const p = project();
		const a = p.put(
			".odin/artifacts/features/alpha/slices/01-s1.md",
			docText(S1),
		);
		const b = p.put(
			".odin/artifacts/features/beta/slices/01-s1.md",
			docText({ slice: "s1", extra: "- **Behavior B2**: Beta only.\n" }),
		);
		const copyA = p.record(a);
		const copyB = p.record(b);
		expect(copyA.dir).toBe(p.evidence("features/alpha/slices/01-s1"));
		expect(copyB.dir).toBe(p.evidence("features/beta/slices/01-s1"));
		expect(mdIn(copyA.dir)).toHaveLength(1);
		expect(mdIn(copyB.dir)).toHaveLength(1);
		expect(p.check(a)).toMatchObject({ decision: "keep", copy: copyA.path });
		expect(p.check(b)).toMatchObject({ decision: "keep", copy: copyB.path });
	});

	it("keeps intent.md under features/<slug>/intent/", () => {
		const p = project();
		const copy = p.record(
			p.put(".odin/artifacts/features/alpha/intent.md", docText(S1)),
		);
		expect(copy.dir).toBe(p.evidence("features/alpha/intent"));
	});

	it("leaves a flat artifact's copies in .odin/evidence/<stem>/", () => {
		const p = project();
		const copy = p.record(
			p.put(".odin/artifacts/designs/brief.md", docText(S1)),
		);
		expect(copy.dir).toBe(p.evidence("brief"));
	});

	it("applies the finalization fence rule to feature files", () => {
		const p = project();
		const fence = `\n\`\`\`js\n${"x();\n".repeat(11)}\`\`\`\n`;
		const slice = p.put(
			".odin/artifacts/features/alpha/slices/01-s1.md",
			docText({ slice: "s1", extra: fence }),
		);
		const { status, data } = p.odin("approve", "record", slice.path);
		expect(status).toBe(1);
		expect(data.decision).toBe("invalid");
		expect(data.errors).toEqual([
			expect.stringMatching(/^code fence over 10 lines at line \d+: 11 lines$/),
		]);
	});
});

describe("approval sidecars", () => {
	const briefIn = (p: ReturnType<typeof project>, doc: Doc = S1) =>
		p.put(".odin/artifacts/designs/brief.md", docText(doc));

	it("record writes file_sha256 of the copy with LF line ends", () => {
		const p = project();
		const copy = p.record(briefIn(p, { slice: "s1", eol: "\r\n" }));
		const lf = copy.read().replaceAll("\r\n", "\n");
		expect(copy.sidecar().file_sha256).toBe(
			createHash("sha256").update(lf).digest("hex"),
		);
	});

	it("is broken, never a verdict, when an approved copy no longer matches its file_sha256", () => {
		const p = project();
		const brief = briefIn(p);
		const copy = p.record(brief);
		replaceIn(copy, "failure", "success");
		const helper = spawnSync(process.execPath, [HELPER, "check", brief.path], {
			cwd: p.home,
			encoding: "utf-8",
		});
		expect(helper.status).toBe(2);
		expect(helper.stdout).toBe("");
		expect(helper.stderr).toContain(
			"approval: broken: approved copy changed after it was recorded (file_sha256 mismatch):",
		);
		const { status, env } = p.odin("approve", "check", brief.path);
		expect(status).toBe(2);
		expect(env).toMatchObject({ status: "broken", data: null });
		expect(String(env.summary)).toContain("file_sha256 mismatch");
	});

	it("inspectApproval reads the newest copy and never stamps the artifact", () => {
		const p = project();
		const brief = briefIn(p);
		const copy = p.record(brief);
		// Recorded outside git: no provenance (W3c P3).
		expect(inspectApproval(brief.path)).toEqual({
			state: "matches",
			copy: copy.path,
			provenance: "none",
		});
		brief.append("- 2026-11-25: a later note.\n");
		const before = brief.read();
		expect(inspectApproval(brief.path)).toEqual({
			state: "append-only",
			copy: copy.path,
			provenance: "none",
		});
		expect(brief.read()).toBe(before);
		replaceIn(brief, ...BEHAVIOR_CHANGE);
		expect(inspectApproval(brief.path)).toMatchObject({
			state: "reopens",
			copy: copy.path,
		});
		replaceIn(copy, "failure", "success");
		expect(() => inspectApproval(brief.path)).toThrow(/file_sha256 mismatch/);
	});

	it("inspectApproval reopens a frontmatter-only change that check would reopen", () => {
		const p = project();
		const brief = briefIn(p);
		const copy = p.record(brief);
		// The body hash skips the frontmatter, so a body match alone must not read as
		// a match: a changed `repository:` (like a lowered `lane:`) reopens approval.
		replaceIn(brief, "repository: r", "repository: elsewhere");
		expect(inspectApproval(brief.path)).toMatchObject({
			state: "reopens",
			copy: copy.path,
		});
		expect(checkApproval(brief.path)).toMatchObject({ decision: "ask" });
	});

	it("accepts an older sidecar without file_sha256", () => {
		const p = project();
		const brief = briefIn(p);
		const copy = p.record(brief);
		const { file_sha256: _, ...older } = copy.sidecar();
		copy.setSidecar(older);
		expect(p.check(brief).decision).toBe("keep");
	});

	it("never ties two records made within the same millisecond", () => {
		const p = project();
		const brief = briefIn(p);
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-11-25T10:00:00.000Z"));
		const first = recordApproval(brief.path, [], p.home);
		replaceIn(brief, ...BEHAVIOR_CHANGE);
		const second = recordApproval(brief.path, [], p.home);
		if (!("copy" in first) || !("copy" in second))
			throw new Error("not recorded");
		expect(textFile(first.copy).sidecar().recorded_at).toBe(
			"2026-11-25T10:00:00.000Z",
		);
		expect(textFile(second.copy).sidecar().recorded_at).toBe(
			"2026-11-25T10:00:00.001Z",
		);
		expect(p.check(brief)).toMatchObject({
			decision: "keep",
			copy: second.copy,
		});
	});

	it("records after a newer existing copy even when the clock is behind it", () => {
		const p = project();
		const brief = briefIn(p);
		const first = p.record(brief);
		first.setSidecar({
			...first.sidecar(),
			recorded_at: "2099-01-01T00:00:00.000Z",
		});
		replaceIn(brief, ...BEHAVIOR_CHANGE);
		const second = p.record(brief);
		expect(second.sidecar().recorded_at).toBe("2099-01-01T00:00:00.001Z");
		expect(p.check(brief)).toMatchObject({
			decision: "keep",
			copy: second.path,
		});
	});
});

describe("CRLF working copies", () => {
	it("keep the approval whether the artifact or the copy was checked out with CRLF", () => {
		const p = project();
		const brief = p.put(
			".odin/artifacts/designs/brief.md",
			docText({ slice: "s1", eol: "\r\n" }),
		);
		const copy = p.record(brief);
		expect(p.check(brief).decision).toBe("keep");
		// git stores the copy LF (eol=lf); a later checkout gives LF back and the artifact CRLF.
		copy.write(copy.read().replaceAll("\r\n", "\n"));
		expect(p.check(brief).decision).toBe("keep");
		brief.append("- 2026-11-21: a note.\r\n");
		expect(p.check(brief).decision).toBe("keep");
	});

	it("keep the approval in a core.autocrlf=true checkout of committed evidence", () => {
		const p = project();
		const git = (...args: string[]) => {
			const res = spawnSync("git", args, { cwd: p.home, encoding: "utf-8" });
			if (res.status !== 0) throw new Error(res.stderr);
		};
		git("init", "-q", "-b", "main");
		git("config", "user.email", "a@example.invalid");
		git("config", "user.name", "a");
		git("config", "core.autocrlf", "true");
		const brief = p.put(".odin/artifacts/designs/brief.md", docText(S1));
		const copy = p.record(brief);
		git("add", "-A");
		git("commit", "-q", "-m", "approved");
		for (const name of readdirSync(copy.dir)) rmSync(join(copy.dir, name));
		rmSync(brief.path);
		git("checkout", "--", ".");
		expect(brief.read()).toContain("\r\n");
		expect(p.odin("approve", "check", brief.path).data.decision).toBe("keep");
	});
});

describe("odin approve", () => {
	const schemaOf = (home: string) =>
		runOdin(["approve", "--schema"], home).json();

	it("reports each decision as its envelope, valid against --schema", () => {
		const p = project();
		const brief = p.put(".odin/artifacts/designs/brief.md", docText(S1));
		const seen: Record<string, unknown>[] = [];
		const call = (
			expected: { status: number; decision: string },
			...args: string[]
		) => {
			const res = p.odin("approve", ...args, brief.path);
			expect.soft(res.status, expected.decision).toBe(expected.status);
			expect.soft(res.data.decision, expected.decision).toBe(expected.decision);
			expect.soft(res.env.verdict, expected.decision).toBeUndefined();
			seen.push(res.env);
			return res.data;
		};
		const ask = { status: 1, decision: "ask" };
		expect(call(ask, "check").reason).toBe(
			"no approved copy yet (first approval)",
		);
		const recorded = call(
			{ status: 0, decision: "recorded" },
			"record",
			"--slice",
			"s1",
		);
		expect(recorded.content_hash).toMatch(/^[0-9a-f]{64}$/);
		brief.append("- 2026-11-21: a note.\n");
		expect(call({ status: 0, decision: "keep" }, "check").copy).toBe(
			recorded.copy,
		);
		brief.append("- TODO finish\n");
		expect(call({ status: 1, decision: "invalid" }, "check").errors).toEqual([
			"placeholder left in prose: TODO",
		]);
		replaceIn(brief, "failure", "accepted");
		// Record would refuse the placeholder, so nobody is asked before it is gone.
		expect(call({ status: 1, decision: "invalid" }, "check").errors).toEqual([
			"placeholder left in prose: TODO",
		]);
		replaceIn(brief, "- TODO finish\n", "");
		expect(call(ask, "check").changes).toEqual(
			expect.arrayContaining([expect.stringContaining("add C -> accepted")]),
		);
		const printed = schemaOf(p.home);
		for (const env of seen) expect.soft(validate(env, printed)).toEqual([]);
	});

	it("resolves a relative parent from the checkout holding the artifact when called from a linked worktree", () => {
		const parent = realPath(mkdtempSync(join(tmpdir(), "odin-approve-wt-")));
		dirs.push(parent);
		const main = join(parent, "main");
		const linked = join(parent, "linked");
		mkdirSync(main);
		const git = (...args: string[]) => {
			const res = spawnSync("git", args, { cwd: main, encoding: "utf-8" });
			if (res.status !== 0) throw new Error(res.stderr);
		};
		git("init", "-q", "-b", "main");
		git("config", "user.email", "a@example.invalid");
		git("config", "user.name", "a");
		writeFileSync(join(main, ".gitignore"), ".odin/\n");
		git("add", "-A");
		git("commit", "-q", "-m", "base");
		git("worktree", "add", "-q", "-b", "feat/wt", linked);

		const sliceRel = ".odin/artifacts/features/alpha/slices/01-a.md";
		const slice1 = join(main, ...sliceRel.split("/"));
		const slice2 = join(
			main,
			".odin",
			"artifacts",
			"features",
			"alpha",
			"slices",
			"02-b.md",
		);
		mkdirSync(dirname(slice1), { recursive: true });
		writeFileSync(slice1, docText({ slice: "a" }));
		writeFileSync(
			slice2,
			docText({ slice: "b" }).replace(
				"status: in-progress",
				`status: in-progress\nparent: ${sliceRel}`,
			),
		);

		const record = (path: string, cwd: string) =>
			onYesTo(path, cwd, () => runOdin(["approve", "record", path], cwd));
		const rec1 = record(slice1, main);
		expect(rec1.status).toBe(0);
		// Both record and check from the linked worktree on the absolute path find parent in main.
		const rec2FromWt = record(slice2, linked);
		expect(rec2FromWt.status).toBe(0);
		expect((rec2FromWt.json().data as Record<string, unknown>).decision).toBe(
			"recorded",
		);

		const checkMain = runOdin(["approve", "check", slice2], main);
		const checkWt = runOdin(["approve", "check", slice2], linked);
		expect(checkMain.status).toBe(0);
		expect(checkWt.status).toBe(0);
		expect((checkMain.json().data as Record<string, unknown>).decision).toBe(
			"keep",
		);
		expect((checkWt.json().data as Record<string, unknown>).decision).toBe(
			"keep",
		);
	});

	it.each([
		[["check", "missing.md"], /artifact is not a readable file/],
		[["check"], /missing check\|record and <path>/],
		[["approve", "x.md"], /unknown action: approve/],
		[["check", "x.md", "--slice"], /--slice/],
		[["record", "x.md", "--bogus"], /Unknown option '--bogus'/],
	])("odin approve %j is broken, exit 2, data null", (args, why) => {
		const p = project();
		const { status, env } = p.odin("approve", ...args);
		expect(status).toBe(2);
		expect(env).toMatchObject({
			command: "approve",
			status: "broken",
			data: null,
		});
		expect(String(env.summary)).toMatch(why);
		expect(validate(env, schemaOf(p.home))).toEqual([]);
	});
});

describe("artifact hooks and the feature layout", () => {
	const SLICE = ".odin/artifacts/features/alpha/slices/01-s1.md";
	const COPY = ".odin/evidence/features/alpha/slices/01-s1/approved-x.md";

	/** Run hook `name` on a Write of `file` in project `p`. */
	const hook = (
		p: ReturnType<typeof project>,
		run: { name: string; file: TextFile; validator?: TextFile },
	) =>
		spawnSync(process.execPath, [join(HOOKS, run.name)], {
			cwd: p.home,
			input: JSON.stringify({
				tool_name: "Write",
				tool_input: { file_path: run.file.path },
			}),
			encoding: "utf-8",
			env: {
				...process.env,
				CLAUDE_PROJECT_DIR: p.home,
				...(run.validator ? { ODIN_VALIDATOR: run.validator.path } : {}),
			},
		});

	it("validate-on-write validates feature files and skips approved copies", () => {
		const p = project();
		const validator = p.put(
			"stub.mjs",
			`process.stderr.write("lint: ran\\n"); process.exit(1);\n`,
		);
		const name = "validate-on-write.mjs";
		const onSlice = hook(p, {
			name,
			validator,
			file: p.put(SLICE, docText(S1)),
		});
		expect(onSlice.status).toBe(0);
		expect(toldClaude("PostToolUse", onSlice.stdout)).toContain("lint: ran");
		const onCopy = hook(p, { name, validator, file: p.put(COPY, docText(S1)) });
		expect(onCopy.status).toBe(0);
		expect(onCopy.stdout).toBe("");
	});

	it("fence-duplication-check reads feature files and skips approved copies", () => {
		const p = project();
		const open = `${docText(S1)}\n\`\`\`js\nconst a = 1;\n`;
		const name = "fence-duplication-check.mjs";
		const onSlice = hook(p, { name, file: p.put(SLICE, open) });
		expect(onSlice.status).toBe(0);
		expect(toldClaude("PostToolUse", onSlice.stdout)).toContain(
			"Duplication check INCOMPLETE for 01-s1.md",
		);
		const onCopy = hook(p, { name, file: p.put(COPY, open) });
		expect(onCopy.status).toBe(0);
		expect(onCopy.stdout).toBe("");
	});
});
