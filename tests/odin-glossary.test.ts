// odin-glossary.test.ts — `odin glossary`: the repository's optional GLOSSARY.md as the
// architectural review reads it (Step 2.5), through the same reader `odin packet` uses.
// An action command (no verdict). Pinned, one state each: no GLOSSARY.md is `none`
// (text null, no diagnostic); an empty or whitespace-only one is `empty` (text "", the
// `GLOSSARY.md is empty` diagnostic); any other is `built`, with the shown text
// (headings moved down, capped, a fence left open closed) and the size metrics; a link
// to a missing file, a folder or an unreadable file is broken (exit 2), never `none`.

import { execFileSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { danglingLink } from "./helpers/dangling-link.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(60_000);

type Envelope = {
	readonly command: string;
	readonly status: string;
	readonly summary: string;
	readonly data: Record<string, unknown> | null;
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

const tempDir = (prefix: string): string => {
	const dir = realPosix(mkdtempSync(join(tmpdir(), prefix)));
	dirs.push(dir);
	return dir;
};

/** An empty git repository, with GLOSSARY.md written when `glossary` is given. */
const repo = (glossary?: string): string => {
	const dir = tempDir("odin-glossary-");
	execFileSync("git", ["init", "-q"], { cwd: dir });
	if (glossary !== undefined) writeFileSync(join(dir, "GLOSSARY.md"), glossary);
	return dir;
};

let glossarySchema: Record<string, unknown> | undefined;
const schemaOfGlossary = () => {
	glossarySchema ??= runOdin(["glossary", "--schema"], tmpdir()).json();
	return glossarySchema;
};

/** `odin glossary ...args` in `cwd`; its envelope must match `odin glossary --schema`. */
const glossary = (cwd: string, ...args: string[]) => {
	const res = runOdin(["glossary", ...args], cwd);
	const env = res.json();
	expect(validate(env, schemaOfGlossary())).toEqual([]);
	return { status: res.status, env: env as unknown as Envelope };
};

const brokenWith = (cwd: string, why: RegExp) => {
	const { status, env } = glossary(cwd);
	expect(status).toBe(2);
	expect(env).toMatchObject({ command: "glossary", status: "broken" });
	expect(env.data).toBeNull();
	expect(env.summary).toMatch(why);
	expect(env).not.toHaveProperty("verdict");
};

describe("odin glossary states", () => {
	it(
		"no GLOSSARY.md is none: text null, no diagnostic, exit 0",
		() => {
			const { status, env } = glossary(repo());
			expect(status).toBe(0);
			expect(env.status).toBe("ok");
			expect(env).not.toHaveProperty("verdict");
			expect(env.data).toEqual({ status: "none", text: null });
			expect(env.diagnostics).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["an empty", ""],
		["a whitespace-only", "  \n\n\t\r\n"],
	])(
		"%s GLOSSARY.md is empty, with the empty diagnostic, never none",
		(_what, text) => {
			const { status, env } = glossary(repo(text));
			expect(status).toBe(0);
			expect(env.data).toEqual({ status: "empty", text: "" });
			expect(env.diagnostics).toEqual(["GLOSSARY.md is empty"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a glossary is built: headings moved down, CRLF read as LF, and its size",
		() => {
			const text =
				"# Glossary\r\n\r\n- **Cart**: the items a shopper holds.\r\n";
			const { status, env } = glossary(repo(text));
			expect(status).toBe(0);
			expect(env.data).toEqual({
				status: "built",
				text: "### Glossary\n\n- **Cart**: the items a shopper holds.",
				path: "GLOSSARY.md",
				lines: 3,
				bytes: Buffer.byteLength(text.replace(/\r\n/g, "\n")),
				kept_lines: 3,
				kept_bytes: Buffer.byteLength(text.replace(/\r\n/g, "\n")),
				truncated: null,
			});
			expect(env.diagnostics).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a glossary over 200 lines is cut there, with the truncation diagnostic",
		() => {
			const lines = Array.from({ length: 250 }, (_, i) => `- term ${i + 1}`);
			const { env } = glossary(repo(`${lines.join("\n")}\n`));
			expect(env.data).toMatchObject({
				status: "built",
				lines: 250,
				kept_lines: 200,
				truncated: "lines",
			});
			const shown = String(env.data?.text);
			expect(shown.split("\n")).toHaveLength(200);
			expect(shown.endsWith("- term 200")).toBe(true);
			expect(env.diagnostics).toEqual([
				"glossary truncated: kept 200 of 250 lines",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a fence the author left open is closed in the text, with a diagnostic",
		() => {
			const { env } = glossary(repo("- **Cart**: x\n\n```ts\nconst a = 1;\n"));
			expect(env.data).toMatchObject({
				status: "built",
				text: "- **Cart**: x\n\n```ts\nconst a = 1;\n```",
				truncated: null,
			});
			expect(env.diagnostics).toEqual([
				"GLOSSARY.md: the code fence opened on line 3 never closes; closed before the next section",
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("odin glossary broken cases", () => {
	it(
		"a GLOSSARY.md link to a missing file is broken, never none",
		(ctx) => {
			const dir = repo();
			const why = danglingLink(join(dir, "GLOSSARY.md"));
			if (why) return ctx.skip(why);
			brokenWith(dir, /GLOSSARY\.md is a link to a missing file/);
		},
		TEST_TIMEOUT,
	);

	it(
		"a GLOSSARY.md folder is broken",
		() => {
			const dir = repo();
			mkdirSync(join(dir, "GLOSSARY.md"));
			brokenWith(dir, /GLOSSARY\.md is a folder, not a file/);
		},
		TEST_TIMEOUT,
	);

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"a GLOSSARY.md that cannot be read is broken",
		() => {
			const dir = repo("- **Cart**: x\n");
			chmodSync(join(dir, "GLOSSARY.md"), 0o000);
			brokenWith(dir, /GLOSSARY\.md cannot be read \(EACCES\)/);
		},
		TEST_TIMEOUT,
	);

	it(
		"outside a git repository, and with an argument, it is broken",
		() => {
			brokenWith(tempDir("odin-glossary-norepo-"), /not a git repository/);
			const { status, env } = glossary(repo(), "--loud");
			expect(status).toBe(2);
			expect(env.diagnostics).toContain("usage: odin glossary");
		},
		TEST_TIMEOUT,
	);

	it(
		"reads the GLOSSARY.md of the repository root from a subfolder",
		() => {
			const dir = repo("- **Cart**: root term\n");
			mkdirSync(join(dir, "src"));
			const { env } = glossary(join(dir, "src"));
			expect(env.data).toMatchObject({
				status: "built",
				text: "- **Cart**: root term",
			});
		},
		TEST_TIMEOUT,
	);
});

describe("odin glossary --schema and --help", () => {
	it(
		"--schema needs no repository, and --help lists glossary with its usage",
		() => {
			const schema = runOdin(["glossary", "--schema"], tmpdir());
			expect(schema.status).toBe(0);
			expect(schema.json()).toMatchObject({
				title: "odin glossary envelope (contract 1)",
			});
			const help = runOdin(["--help"], tmpdir()).json() as {
				data: { commands: { name: string; usage: string }[] };
			};
			expect(help.data.commands).toContainEqual(
				expect.objectContaining({
					name: "glossary",
					usage: "odin glossary",
				}),
			);
		},
		TEST_TIMEOUT,
	);
});
