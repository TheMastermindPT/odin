// tests/hook-network-paths.test.mjs: no hook decision looks a network path up. On
// Windows a path that starts with two slashes names another computer, so asking the file
// system for a text such as `\\bparse\\b` (a search pattern) or `//todo/later` (a
// comment) makes Windows search the network for seconds, past the hook's time limit.
// Seam: the hooks' decision functions, with every file system call recorded.
//
//   node node_modules/vitest/vitest.mjs run tests/hook-network-paths.test.mjs

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { safeDecide } from "../hooks/approve-outward-actions.mjs";
import { decide } from "../hooks/guard-secret-reads.mjs";
import { isNetworkPath, realPath } from "../skills/_shared/real-path.mjs";

const lookups = vi.hoisted(() => []);
vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal();
	/** `fn`, recording a network path instead of looking it up. */
	const recorded = (fn) => {
		const wrapped = (path, ...rest) => {
			if (typeof path !== "string" || !/^[\\/]{2}[^\\/]/.test(path))
				return fn(path, ...rest);
			lookups.push(path);
			throw Object.assign(new Error("network"), { code: "ENOENT" });
		};
		return Object.assign(wrapped, fn);
	};
	const realpathSync = recorded(real.realpathSync);
	realpathSync.native = recorded(real.realpathSync.native);
	const mocked = {
		...real,
		realpathSync,
		existsSync: recorded(real.existsSync),
		lstatSync: recorded(real.lstatSync),
		readFileSync: recorded(real.readFileSync),
		statSync: recorded(real.statSync),
	};
	return { ...mocked, default: mocked };
});

const isWindows = process.platform === "win32";
let cwd;
beforeAll(() => {
	cwd = mkdtempSync(join(tmpdir(), "odin-network-"));
	mkdirSync(join(cwd, "src"));
	// The outward hook asks for the git folders of the repository it runs in.
	mkdirSync(join(cwd, ".git"));
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));
beforeEach(() => {
	lookups.length = 0;
});

const event = (command, tool_name = "Bash") => ({
	tool_name,
	tool_input: { command },
	cwd,
});

describe("a text that starts with two slashes is never looked up", () => {
	it.each([
		["a search pattern", String.raw`rg -n '\\bparse\\b' src`],
		["a comment in a program", "node - <<'EOF'\n//todo/later fix\nEOF"],
		[
			"several patterns in a script",
			String.raw`python - <<'EOF'
re.sub('\\name\\x', '\\other\\y', '\\third\\z')
EOF`,
		],
		["a word after a directory change", String.raw`cd src && rg '\\bparse\\b'`],
	])("by the secret guard: %s", (_name, command) => {
		expect(decide(event(command))).toBe(null);
		expect(lookups).toEqual([]);
	});

	it("by the secret guard in a Read, which still judges the name", () => {
		const read = (file_path) =>
			decide({ tool_name: "Read", tool_input: { file_path }, cwd });
		expect(read("//server/share/notes.txt")).toBe(null);
		expect(read("//server/share/.env")?.reason).toContain("(env file)");
		expect(lookups).toEqual([]);
	});

	it.each([
		["a redirection", "echo x > //server/share/x"],
		["a quoted pattern as a target", String.raw`echo x > '\\bparse\\b'`],
		["an in-place edit", String.raw`sed -i 's/a/b/' '\\bparse\\b'`],
		["a removal", "rm -rf //server/share/x"],
		["a copy", "cp a //server/share/x"],
	])("by the outward hook: %s", (_name, command) => {
		expect(safeDecide(event(command))).toBe(null);
		expect(lookups).toEqual([]);
	});

	it("by the outward hook, which still judges the path's own parts", () => {
		expect(safeDecide(event("echo x > //server/share/.git/config"))).toMatch(
			/^write into \.git:/,
		);
		expect(
			safeDecide(event("echo x > //server/share/.claude/settings.json")),
		).toMatch(/^protected write:/);
		expect(lookups).toEqual([]);
	});

	it("by the outward hook placing a commit", () => {
		safeDecide(event("cd //server/share && git commit -m x"));
		safeDecide(event("git -C //server/share commit -m x"));
		safeDecide(event("cd //server/share && git switch -c x"));
		expect(lookups).toEqual([]);
	});

	it("by a file tool", () => {
		const write = (file_path) =>
			safeDecide({ tool_name: "Write", tool_input: { file_path }, cwd });
		expect(write("//server/share/a.txt")).toBe(null);
		expect(lookups).toEqual([]);
	});
});

describe("isNetworkPath", () => {
	it("is a path that starts with two slashes on Windows, but for a long-path prefix", () => {
		for (const path of ["//server/share", "\\\\server\\share\\x"])
			expect(isNetworkPath(path)).toBe(isWindows);
		for (const path of ["C:/x", "/x", "x//y", "\\\\?\\C:\\x", ""])
			expect(isNetworkPath(path)).toBe(false);
	});

	it.runIf(isWindows)("realPath gives it back as text", () => {
		expect(realPath("//server/share/x/../y")).toBe("\\\\server\\share\\y");
		expect(lookups).toEqual([]);
	});
});
