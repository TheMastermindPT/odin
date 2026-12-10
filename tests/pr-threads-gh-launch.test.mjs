// tests/pr-threads-gh-launch.test.mjs: how deep-review's PR thread helper tells
// a missing gh ("unavailable") from a gh that exists but cannot start
// ("broken"), split from tests/pr-threads.test.mjs. Every gh here is a temp
// placeholder that can never run; the real gh is never called.

import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../skills/deep-review/_helpers/pr-threads.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HELPER = join(
	ROOT,
	"skills",
	"deep-review",
	"_helpers",
	"pr-threads.mjs",
);
const ARGS = ["--pr", "42", "--repo", "o/r", "--json"];
const IS_WIN = process.platform === "win32";

// Paths (by prefix) whose metadata read fails with the given code, standing in
// for a folder without search permission on any OS.
const statFailures = vi.hoisted(() => new Map());
vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal();
	const statSync = (path, ...rest) => {
		for (const [prefix, code] of statFailures) {
			if (String(path).startsWith(prefix)) {
				throw Object.assign(new Error(`${code}: stat '${path}'`), { code });
			}
		}
		return real.statSync(path, ...rest);
	};
	return { ...real, default: { ...real.default, statSync }, statSync };
});

const tempDirs = [];
afterEach(() => {
	vi.unstubAllEnvs();
	statFailures.clear();
	for (const dir of tempDirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-pr-threads-bin-"));
	tempDirs.push(dir);
	return dir;
};

/** A gh file spawn will try but can never start: an empty gh.exe on Windows,
    an executable script whose interpreter does not exist elsewhere. */
const unrunnableGh = (dir) => {
	const file = join(dir, IS_WIN ? "gh.exe" : "gh");
	writeFileSync(file, IS_WIN ? "" : "#!/nonexistent/odin-test-interpreter\n");
	chmodSync(file, 0o755);
	return file;
};

// Drop inherited gh overrides, and every spelling of PATH when the test sets
// one, so only what the test names can stand in for gh.
const runCliSubprocess = (env = {}) => {
	const {
		ODIN_GH_SCRIPT: _script,
		ODIN_GH_BIN: _bin,
		...inherited
	} = process.env;
	if ("PATH" in env) {
		for (const key of Object.keys(inherited)) {
			if (key.toUpperCase() === "PATH") delete inherited[key];
		}
	}
	const res = spawnSync(process.execPath, [HELPER, ...ARGS], {
		cwd: ROOT,
		encoding: "utf-8",
		env: { ...inherited, ...env },
	});
	return { exitCode: res.status, out: JSON.parse(res.stdout) };
};

describe("pr-threads gh launch failures", () => {
	it("reports an existing gh that cannot start as broken, naming its path", () => {
		const bin = unrunnableGh(tempDir());
		const { exitCode, out } = runCliSubprocess({ ODIN_GH_BIN: bin });
		expect(exitCode).toBe(1);
		expect(out.status).toBe("broken");
		expect(out.reason).toMatch(/^gh could not start: /);
		expect(out.reason).toContain(bin);
		expect(out.items).toBeUndefined();
	});

	it("keeps unavailable when ODIN_GH_BIN names a path that does not exist", () => {
		const { exitCode, out } = runCliSubprocess({
			ODIN_GH_BIN: join(tempDir(), "missing", "gh"),
		});
		expect(exitCode).toBe(0);
		expect(out.status).toBe("unavailable");
		expect(out.reason).toBe("gh not installed");
	});

	it("resolves a relative ODIN_GH_BIN against the working directory", () => {
		const dir = tempDir();
		mkdirSync(join(dir, "tools"));
		const bin = unrunnableGh(join(dir, "tools"));
		vi.stubEnv("ODIN_GH_SCRIPT", "");
		vi.stubEnv("ODIN_GH_BIN", join("tools", "gh"));
		const res = runCli(ARGS, { cwd: dir });
		expect(res.exitCode).toBe(1);
		const out = JSON.parse(res.stdout);
		expect(out.status).toBe("broken");
		expect(out.reason).toMatch(/^gh could not start: /);
		expect(out.reason).toContain(bin);
	});

	it("reports a bare gh found on PATH that cannot start as broken", () => {
		const dir = tempDir();
		const bin = unrunnableGh(dir);
		const { exitCode, out } = runCliSubprocess({
			ODIN_GH_BIN: "gh",
			PATH: dir,
		});
		expect(exitCode).toBe(1);
		expect(out.status).toBe("broken");
		expect(out.reason).toMatch(/^gh could not start: /);
		expect(out.reason).toContain(bin);
	});

	it.each([
		["given as a path", (dir) => ({ ODIN_GH_BIN: join(dir, "gh") })],
		["found on PATH", (dir) => ({ ODIN_GH_BIN: "gh", PATH: dir })],
	])(
		"never counts a folder named gh %s as an installed gh",
		(_label, envFor) => {
			const dir = tempDir();
			mkdirSync(join(dir, "gh"));
			const { exitCode, out } = runCliSubprocess(envFor(dir));
			expect(out.reason).not.toMatch(/^gh could not start/);
			if (IS_WIN) {
				expect(exitCode).toBe(0);
				expect(out).toMatchObject({
					status: "unavailable",
					reason: "gh not installed",
				});
			} else {
				// POSIX spawn refuses a folder with EACCES: a broken launch, not a
				// missing gh.
				expect(exitCode).toBe(1);
				expect(out.status).toBe("broken");
			}
		},
	);

	it("keeps the spawn failure broken when a gh candidate cannot be checked", () => {
		const locked = join(tempDir(), "locked");
		const bin = join(locked, "gh");
		statFailures.set(locked, "EACCES");
		vi.stubEnv("ODIN_GH_SCRIPT", "");
		vi.stubEnv("ODIN_GH_BIN", bin);
		const res = runCli(ARGS, { cwd: ROOT });
		expect(res.exitCode).toBe(1);
		const out = JSON.parse(res.stdout);
		expect(out.status).toBe("broken");
		expect(out.reason).toMatch(/ENOENT/);
		expect(out.reason).toContain(`could not check ${bin}`);
		expect(out.reason).toContain("EACCES");
		expect(out.items).toBeUndefined();
	});

	it.skipIf(IS_WIN).each([
		["a leading colon", ":/nonexistent-odin-test"],
		["a trailing colon", "/nonexistent-odin-test:"],
		["a double colon", "/nonexistent-odin-test::/also-missing"],
		["an empty PATH", ""],
	])(
		"reads %s on PATH as the working directory, as spawn does",
		(_label, path) => {
			const dir = tempDir();
			const bin = unrunnableGh(dir);
			vi.stubEnv("ODIN_GH_SCRIPT", "");
			vi.stubEnv("ODIN_GH_BIN", "gh");
			vi.stubEnv("PATH", path);
			const res = runCli(ARGS, { cwd: dir });
			expect(res.exitCode).toBe(1);
			const out = JSON.parse(res.stdout);
			expect(out.status).toBe("broken");
			expect(out.reason).toMatch(/^gh could not start: /);
			expect(out.reason).toContain(bin);
		},
	);

	it.skipIf(!IS_WIN)(
		"reports a lone gh.cmd on PATH as found but not runnable without a shell",
		() => {
			const dir = tempDir();
			const script = join(dir, "gh.cmd");
			writeFileSync(script, "@echo off\r\n");
			const { exitCode, out } = runCliSubprocess({ PATH: dir });
			expect(exitCode).toBe(1);
			expect(out.status).toBe("broken");
			expect(out.reason).toBe(
				`gh found at ${script} but cannot run without a shell`,
			);
		},
	);
});
