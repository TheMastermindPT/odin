// inject-guidance-fs.test.mjs — guidanceText (hooks/inject-guidance.mjs) when the fs
// answers ENOTDIR at a guidance path, as POSIX does when a file stands where a guidance
// folder should be (Windows answers "no entry", so the spawned case in
// inject-guidance.test.mjs is red only on POSIX). That path reads as no guidance there
// and the ancestor guidance is still told (W3 F1 Q22). node:fs is wrapped only to fail
// the chosen path; nothing runs git.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { guidanceText } from "../hooks/inject-guidance.mjs";

const failing = vi.hoisted(() => ({ notDir: "" }));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal();
	const hits = (path) =>
		failing.notDir !== "" &&
		String(path).replaceAll("\\", "/").endsWith(failing.notDir);
	return {
		...real,
		lstatSync: (path, ...rest) => {
			if (hits(path))
				throw Object.assign(new Error(`ENOTDIR: not a directory, '${path}'`), {
					code: "ENOTDIR",
				});
			return real.lstatSync(path, ...rest);
		},
	};
});

const dirs = [];
afterEach(() => {
	failing.notDir = "";
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const put = (dir, rel, text) => {
	const file = join(dir, rel);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
	return file;
};

describe("guidanceText: ENOTDIR at a guidance path", () => {
	it("reads as no guidance there; the root guidance is still told", () => {
		const dir = mkdtempSync(join(tmpdir(), "odin-guidance-fs-"));
		dirs.push(dir);
		mkdirSync(join(dir, ".git", "objects"), { recursive: true });
		writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main\n");
		put(dir, ".odin/config.json", '{"version":1,"guidance":{"mode":"shadow"}}');
		put(dir, ".odin/guidance/architecture.md", "ROOT GUIDANCE\n");
		const file = put(dir, "src/a.ts", "x");
		failing.notDir = ".odin/guidance/src/architecture.md";
		const said = guidanceText({
			session_id: "s1",
			hook_event_name: "PostToolUse",
			tool_name: "Read",
			cwd: dir,
			tool_input: { file_path: file },
		});
		expect(said).toContain("ROOT GUIDANCE");
	});
});
