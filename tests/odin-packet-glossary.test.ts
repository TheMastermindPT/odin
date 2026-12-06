// odin-packet-glossary.test.ts — the optional `GLOSSARY.md` at the repository root that
// `odin packet` shows in section 4 (Guardrails) of every mode. Absent: no glossary part
// at all, never broken. Present: its text, CRLF read as LF, capped at 200 lines and
// 16384 bytes on a line boundary with a `glossary truncated: kept N of M <unit>` note.
// A link to a missing file, a folder or a file that cannot be read is broken (exit 2),
// never silently left out (degrade-distinguishes-broken).

import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseFences } from "../skills/_shared/fences.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(120_000);
const SLICE = ".odin/artifacts/features/gloss/slices/01-s1.md";
const GLOSSARY_HEAD =
	"Glossary (`GLOSSARY.md`, the repository's terms; use them as defined):";
const MAX_LINES = 200;
const MAX_BYTES = 16_384;

const SLICE_TEXT = `# Slice s1

## Write set

- \`src/cart.ts\`

### Test Contract: s1

- **Behavior B1**: At capacity, an item is rejected.
  - Test: \`B1: rejects at capacity\` -> \`tests/cart.test.ts\`
`;

const GLOSSARY = "# Glossary\n\n- **Cart**: the items a shopper holds.\n";

type Env = Record<string, unknown> & {
	readonly data: Record<string, unknown> & {
		readonly rendered: string;
		readonly sections: Record<string, Record<string, unknown>>;
	};
	readonly diagnostics: readonly string[];
};

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) {
		try {
			chmodSync(join(dir, "GLOSSARY.md"), 0o644);
		} catch {
			// no glossary file, or a link or folder: nothing to restore
		}
		rmSync(dir, { recursive: true, force: true });
	}
});

/** A repository with one feature slice, a base and a candidate commit. The glossary
    (when given) is written after the commits, as an untracked working-tree file. */
const repo = () => {
	const dir = realPosix(mkdtempSync(join(tmpdir(), "odin-terms-")));
	dirs.push(dir);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
	const put = (rel: string, text: string | Buffer) => {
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
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	git("config", "core.autocrlf", "false");
	put("src/cart.ts", "export const v = 1;\n");
	put(SLICE, SLICE_TEXT);
	const base = commit("base");
	put("src/cart.ts", "export const v = 2;\n");
	const candidate = commit("candidate");
	const patch = put("out/s1.patch", git("diff", base, candidate));
	const args = {
		build: ["--mode", "build", "--slice-file", SLICE],
		intent: ["--mode", "intent", "--slice-file", SLICE],
		candidate: [
			"--mode",
			"candidate",
			"--slice-file",
			SLICE,
			"--base",
			base,
			"--candidate",
			candidate,
			"--patch",
			patch,
		],
	} as const;
	const packet = (mode: keyof typeof args) => {
		const res = runOdin(["packet", ...args[mode]], dir);
		return { status: res.status, env: res.json() as Env };
	};
	return { dir, put, packet };
};

const schemaOf = (cwd: string) => runOdin(["packet", "--schema"], cwd).json();

/** Section 4 of a rendered packet, up to section 5. */
const guardrails = (rendered: string) =>
	rendered.slice(
		rendered.indexOf("## 4. Guardrails"),
		rendered.indexOf("## 5. Known impact"),
	);

/** The glossary part of section 4: its heading up to the local checks. */
const glossaryPart = (rendered: string) => {
	const section = guardrails(rendered);
	const start = section.indexOf(GLOSSARY_HEAD);
	return start < 0
		? ""
		: section.slice(start, section.indexOf("Local checks:", start));
};

const MODES = ["build", "intent", "candidate"] as const;

describe("odin packet glossary: absent and present", () => {
	it.each(MODES)(
		"%s mode: no GLOSSARY.md leaves no glossary part, and is not broken",
		(mode) => {
			const r = repo();
			const { status, env } = r.packet(mode);
			expect(status).toBe(0);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
			expect(env.data.rendered).not.toMatch(/glossary/i);
			expect(env.data.sections.guardrails?.glossary).toBeNull();
			expect(env.diagnostics.join("\n")).not.toMatch(/glossary/i);
		},
		TEST_TIMEOUT,
	);

	it.each(MODES)(
		"%s mode: GLOSSARY.md is shown in section 4, headings below the packet's",
		(mode) => {
			const r = repo();
			r.put("GLOSSARY.md", GLOSSARY);
			const { status, env } = r.packet(mode);
			expect(status).toBe(0);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
			const part = glossaryPart(env.data.rendered);
			expect(part).toContain("### Glossary");
			expect(part).toContain("- **Cart**: the items a shopper holds.");
			expect(part).not.toContain("truncated");
			expect(
				env.data.rendered.split("\n").filter((l) => /^## /.test(l)),
			).toHaveLength(8);
			expect(env.data.sections.guardrails?.glossary).toEqual({
				path: "GLOSSARY.md",
				lines: 3,
				bytes: Buffer.byteLength(GLOSSARY),
				kept_lines: 3,
				kept_bytes: Buffer.byteLength(GLOSSARY),
				truncated: null,
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a CRLF GLOSSARY.md reads exactly like the LF one",
		() => {
			const lf = repo();
			lf.put("GLOSSARY.md", GLOSSARY);
			const crlf = repo();
			// With a UTF-8 byte order mark too, which is dropped like the CRs.
			crlf.put(
				"GLOSSARY.md",
				Buffer.concat([
					Buffer.from([0xef, 0xbb, 0xbf]),
					Buffer.from(GLOSSARY.replace(/\n/g, "\r\n")),
				]),
			);
			const a = lf.packet("build").env;
			const b = crlf.packet("build").env;
			expect(glossaryPart(a.data.rendered)).toContain("- **Cart**:");
			expect(glossaryPart(b.data.rendered)).not.toContain("\r");
			expect(glossaryPart(b.data.rendered)).toBe(glossaryPart(a.data.rendered));
			expect(b.data.sections.guardrails?.glossary).toEqual(
				a.data.sections.guardrails?.glossary,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"an empty GLOSSARY.md says so, never an empty part",
		() => {
			const r = repo();
			r.put("GLOSSARY.md", "");
			const { status, env } = r.packet("build");
			expect(status).toBe(0);
			expect(glossaryPart(env.data.rendered)).toContain(
				"- not available: GLOSSARY.md is empty",
			);
			expect(env.diagnostics).toContain("GLOSSARY.md is empty");
		},
		TEST_TIMEOUT,
	);
});

/** `count` lines of 99 `x` plus LF: 100 bytes each. */
const hundreds = (count: number) => `${"x".repeat(99)}\n`.repeat(count);

describe("odin packet glossary caps", () => {
	it(
		`keeps ${MAX_LINES} of 250 lines, with the note`,
		() => {
			const r = repo();
			const text = Array.from({ length: 250 }, (_, i) => `- t${i}\n`).join("");
			r.put("GLOSSARY.md", text);
			const { status, env } = r.packet("intent");
			expect(status).toBe(0);
			const part = glossaryPart(env.data.rendered);
			expect(part).toContain("- t199\n");
			expect(part).not.toContain("- t200");
			const note = "glossary truncated: kept 200 of 250 lines";
			expect(part).toContain(`- ${note}`);
			expect(env.diagnostics).toContain(note);
			expect(env.data.sections.guardrails?.glossary).toMatchObject({
				lines: 250,
				kept_lines: 200,
				truncated: "lines",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"cuts before a line whose multi-byte character straddles the byte cap",
		() => {
			const r = repo();
			// 163 lines end at byte 16300; the next line's 84 bytes reach 16383, so its
			// 3-byte € spans bytes 16383..16385 across the 16384 cap.
			const straddler = `${"a".repeat(83)}€\n`;
			const text = `${hundreds(163)}${straddler}- after\n`;
			r.put("GLOSSARY.md", text);
			const { status, env } = r.packet("candidate");
			expect(status).toBe(0);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
			const part = glossaryPart(env.data.rendered);
			expect(part).not.toContain("€");
			expect(part).not.toContain("�");
			expect(part).not.toContain("a".repeat(83));
			const note = `glossary truncated: kept 16300 of ${Buffer.byteLength(text)} bytes`;
			expect(part).toContain(`- ${note}`);
			expect(env.diagnostics).toContain(note);
			expect(env.data.sections.guardrails?.glossary).toMatchObject({
				kept_lines: 163,
				kept_bytes: 16_300,
				truncated: "bytes",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		`keeps a glossary of exactly ${MAX_BYTES} bytes whole, multi-byte last character included`,
		() => {
			const r = repo();
			// 16300 + 80 `a` + `€` (3 bytes) + LF = 16384: the cap, exactly.
			const last = `${"a".repeat(80)}€\n`;
			const text = `${hundreds(163)}${last}`;
			expect(Buffer.byteLength(text)).toBe(MAX_BYTES);
			r.put("GLOSSARY.md", text);
			const { env } = r.packet("build");
			const part = glossaryPart(env.data.rendered);
			expect(part).toContain(last);
			expect(part).not.toContain("truncated");
			expect(env.data.sections.guardrails?.glossary).toMatchObject({
				bytes: MAX_BYTES,
				kept_bytes: MAX_BYTES,
				truncated: null,
			});
		},
		TEST_TIMEOUT,
	);
});

/** Whether the line `heading` of `rendered` stands outside every code fence (fences.mjs's
    rules), an unclosed one included, so a glossary fence never swallows it. */
const outsideFences = (rendered: string, heading: string) => {
	const at =
		rendered.split("\n").findIndex((line) => line.startsWith(heading)) + 1;
	const { fences, unterminated } = parseFences(rendered);
	return (
		at > 0 &&
		(unterminated === null || unterminated.start > at) &&
		fences.every((f) => at < f.start || at > f.end)
	);
};

/** `count` term lines `- t<i>`. */
const terms = (count: number, from = 0) =>
	Array.from({ length: count }, (_, i) => `- t${from + i}\n`).join("");

// S8 (W3a): the cap's cut never lands inside a code fence (fences.mjs's rules: backtick
// fences, a longer opener holding shorter runs as content; `~~~` fences too), and an
// unclosed fence is closed before the packet's next section.
describe("odin packet glossary and code fences", () => {
	it(
		"a cut inside a fence backs up to just before the fence opens",
		() => {
			const r = repo();
			const before = terms(190);
			const fence = `\`\`\`sh\n${"echo x\n".repeat(20)}\`\`\`\n`;
			const text = `${before}${fence}- after\n`;
			r.put("GLOSSARY.md", text);
			const { status, env } = r.packet("build");
			expect(status).toBe(0);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
			const part = glossaryPart(env.data.rendered);
			expect(part).toContain("- t189\n");
			expect(part).not.toContain("```");
			expect(part).not.toContain("echo x");
			const note = "glossary truncated: kept 190 of 213 lines";
			expect(part).toContain(`- ${note}`);
			expect(env.diagnostics).toContain(note);
			expect(env.data.sections.guardrails?.glossary).toEqual({
				path: "GLOSSARY.md",
				lines: 213,
				bytes: Buffer.byteLength(text),
				kept_lines: 190,
				kept_bytes: Buffer.byteLength(before),
				truncated: "lines",
			});
			expect(outsideFences(env.data.rendered, "## 5. Known impact")).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"a 4-backtick fence holding 3-backtick lines is one fence; a byte cut inside it backs up",
		() => {
			const r = repo();
			const before = hundreds(100);
			const inner = `\`\`\`js\n${hundreds(70)}\`\`\`\n`;
			const fence = `\`\`\`\`md\n${inner}\`\`\`\`\n`;
			const text = `${before}${fence}- after\n`;
			r.put("GLOSSARY.md", text);
			const { status, env } = r.packet("intent");
			expect(status).toBe(0);
			const part = glossaryPart(env.data.rendered);
			expect(part).not.toContain("```");
			const note = `glossary truncated: kept 10000 of ${Buffer.byteLength(text)} bytes`;
			expect(part).toContain(`- ${note}`);
			expect(env.data.sections.guardrails?.glossary).toMatchObject({
				kept_lines: 100,
				kept_bytes: 10_000,
				truncated: "bytes",
			});
			expect(outsideFences(env.data.rendered, "## 5. Known impact")).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"a fence opening on line 1 that the cap cuts keeps no line, cleanly",
		() => {
			const r = repo();
			const text = `\`\`\`\n${terms(250)}\`\`\`\n`;
			r.put("GLOSSARY.md", text);
			const { status, env } = r.packet("candidate");
			expect(status).toBe(0);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
			const part = glossaryPart(env.data.rendered);
			const note = "glossary truncated: kept 0 of 252 lines";
			expect(part.trim()).toBe(`${GLOSSARY_HEAD}\n\n- ${note}`);
			expect(env.diagnostics).toContain(note);
			expect(env.diagnostics).not.toContain("GLOSSARY.md is empty");
			expect(env.data.sections.guardrails?.glossary).toMatchObject({
				lines: 252,
				kept_lines: 0,
				kept_bytes: 0,
				truncated: "lines",
			});
			expect(outsideFences(env.data.rendered, "## 5. Known impact")).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"an unclosed fence in a whole glossary is closed before section 5, with a diagnostic",
		() => {
			const r = repo();
			const text =
				"# Glossary\n\n- **Cart**: items.\n\n````sh\n# a comment\n```\necho hi\n";
			r.put("GLOSSARY.md", text);
			const { status, env } = r.packet("build");
			expect(status).toBe(0);
			expect(validate(env, schemaOf(r.dir))).toEqual([]);
			const note =
				"GLOSSARY.md: the code fence opened on line 5 never closes; closed before the next section";
			expect(env.diagnostics).toContain(note);
			const part = glossaryPart(env.data.rendered);
			expect(part).toContain("````sh\n# a comment\n```\necho hi\n````\n");
			expect(part).toContain(`- ${note}`);
			expect(env.data.sections.guardrails?.glossary).toMatchObject({
				kept_lines: 8,
				truncated: null,
			});
			expect(outsideFences(env.data.rendered, "## 5. Known impact")).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"a ~~~ block is a fence (contract C3): a cut inside it backs up to just before it",
		() => {
			const r = repo();
			const text = `${terms(190)}~~~sh\n${"echo x\n".repeat(20)}~~~\n- after\n`;
			r.put("GLOSSARY.md", text);
			const { status, env } = r.packet("build");
			expect(status).toBe(0);
			expect(env.data.sections.guardrails?.glossary).toMatchObject({
				kept_lines: 190,
				truncated: "lines",
			});
			expect(glossaryPart(env.data.rendered)).not.toContain("~~~");
			expect(env.diagnostics.join("\n")).not.toMatch(/never closes/);
		},
		TEST_TIMEOUT,
	);

	it(
		"an unclosed ~~~ fence in a whole glossary is closed with ~~~ (contract C3)",
		() => {
			const r = repo();
			const text = "# Glossary\n\n~~~~sh\n```\necho hi\n";
			r.put("GLOSSARY.md", text);
			const { status, env } = r.packet("build");
			expect(status).toBe(0);
			expect(env.diagnostics).toContain(
				"GLOSSARY.md: the code fence opened on line 3 never closes; closed before the next section",
			);
			const part = glossaryPart(env.data.rendered);
			expect(part).toContain("~~~~sh\n```\necho hi\n~~~~\n");
			expect(outsideFences(env.data.rendered, "## 5. Known impact")).toBe(true);
		},
		TEST_TIMEOUT,
	);

	// W2bS1-1 (coverage): a `# comment` line in a fenced block is content, never a
	// heading, so it is not moved down.
	it(
		"a # comment line inside a fenced block is not demoted",
		() => {
			const r = repo();
			r.put(
				"GLOSSARY.md",
				"# Glossary\n\n```sh\n# comment inside fence\necho hi\n```\n\n## Real heading\n",
			);
			const part = glossaryPart(r.packet("build").env.data.rendered);
			expect(part).toContain("```sh\n# comment inside fence\necho hi\n```");
			expect(part).toContain("#### Real heading");
			expect(part).not.toContain("### comment inside fence");
		},
		TEST_TIMEOUT,
	);
});

// W2bS1-5 (coverage): run from a linked worktree, the packet reads that worktree's
// GLOSSARY.md, never the main checkout's.
describe("odin packet glossary in a linked worktree", () => {
	it(
		"reads the worktree's GLOSSARY.md",
		() => {
			const r = repo();
			const wt = realPosix(mkdtempSync(join(tmpdir(), "odin-terms-wt-")));
			dirs.push(wt);
			rmSync(wt, { recursive: true, force: true });
			execFileSync("git", ["worktree", "add", "-q", "-b", "wt", wt], {
				cwd: r.dir,
			});
			r.put("GLOSSARY.md", "- **Cart**: MAIN-CHECKOUT term.\n");
			writeFileSync(join(wt, "GLOSSARY.md"), "- **Cart**: WORKTREE term.\n");
			const fromWorktree = runOdin(
				["packet", "--mode", "intent", "--slice-file", SLICE],
				wt,
			);
			expect(fromWorktree.status).toBe(0);
			const part = glossaryPart((fromWorktree.json() as Env).data.rendered);
			expect(part).toContain("WORKTREE term.");
			expect(part).not.toContain("MAIN-CHECKOUT");
			const fromSubfolder = runOdin(
				["packet", "--mode", "intent", "--slice-file", `../${SLICE}`],
				join(wt, "src"),
			);
			expect(
				glossaryPart((fromSubfolder.json() as Env).data.rendered),
			).toContain("WORKTREE term.");
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet glossary broken cases", () => {
	const broken = (res: { status: number | null; env: Env }, why: RegExp) => {
		expect(res.status).toBe(2);
		expect(res.env).toMatchObject({ status: "broken", data: null });
		expect(String(res.env.summary)).toMatch(why);
	};

	it.for([...MODES])(
		"%s mode: GLOSSARY.md as a link to a missing file is broken",
		{ timeout: TEST_TIMEOUT },
		(mode, ctx) => {
			const r = repo();
			const why = danglingLink(join(r.dir, "GLOSSARY.md"));
			if (why) return ctx.skip(why);
			broken(r.packet(mode), /GLOSSARY\.md is a link to a missing file/);
		},
	);

	it.each(MODES)(
		"%s mode: GLOSSARY.md as a folder is broken",
		(mode) => {
			const r = repo();
			mkdirSync(join(r.dir, "GLOSSARY.md"));
			broken(r.packet(mode), /GLOSSARY\.md is a folder, not a file/);
		},
		TEST_TIMEOUT,
	);

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"a GLOSSARY.md that cannot be read is broken",
		() => {
			const r = repo();
			const path = r.put("GLOSSARY.md", GLOSSARY);
			chmodSync(path, 0o000);
			broken(r.packet("build"), /GLOSSARY\.md cannot be read \(EACCES\)/);
		},
		TEST_TIMEOUT,
	);
});

describe("odin packet glossary --schema", () => {
	it("describes the glossary data, so a present and an absent one validate", () => {
		const props = (schemaOf(tmpdir()) as Record<string, unknown>) ?? {};
		expect(JSON.stringify(props)).toContain('"glossary"');
		expect(JSON.stringify(props)).toContain('"kept_bytes"');
	});
});
