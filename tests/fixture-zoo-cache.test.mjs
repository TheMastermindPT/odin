// tests/fixture-zoo-cache.test.mjs — where the fixture zoo keeps its cached Playwright
// install (tests/fixtures/zoo/node-runners.mjs zooCache): a user-private folder, never a
// shared temporary one. On POSIX it is `${XDG_CACHE_HOME || ~/.cache}/odin-zoo`, made
// 0o700, and used only when it is no symbolic link, the user owns it and neither group
// nor others can write it; otherwise the zoo is unavailable with the reason, and its
// real-Playwright cases skip. On Windows it is `%LOCALAPPDATA%\odin-zoo-cache`. The
// folder checks go through a stat seam.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { zooCache } from "./fixtures/zoo/node-runners.mjs";

const UID = 1000;
// Example home folders, built from parts so this file never holds a literal home path.
const HOME = ["", "home", "p"].join("/");
const WIN_HOME = ["C:", "Users", "p"].join("\\");
const WIN_LOCAL = [WIN_HOME, "AppData", "Local"].join("\\");

/** An lstat stand-in: a folder (or link) with `mode` owned by `uid`. */
const statOf =
	({ uid = UID, mode = 0o40700, link = false } = {}) =>
	() => ({ uid, mode, isSymbolicLink: () => link });

const posix = (over = {}) => {
	const made = [];
	const result = zooCache({
		platform: "linux",
		env: {},
		home: HOME,
		uid: UID,
		mkdir: (dir, options) => made.push([dir, options]),
		lstat: statOf(),
		...over,
	});
	return { result, made };
};

describe("zooCache: a user-private cache folder", () => {
	it("POSIX: ~/.cache/odin-zoo, created 0o700, used when private", () => {
		const { result, made } = posix();
		expect(result).toEqual({ dir: join(HOME, ".cache", "odin-zoo") });
		expect(made).toEqual([
			[join(HOME, ".cache", "odin-zoo"), { recursive: true, mode: 0o700 }],
		]);
	});

	it("POSIX: XDG_CACHE_HOME wins over ~/.cache", () => {
		const { result } = posix({ env: { XDG_CACHE_HOME: "/xdg" } });
		expect(result).toEqual({ dir: join("/xdg", "odin-zoo") });
	});

	it.each([
		["a symbolic link", { link: true }, /is a symbolic link/],
		["owned by another user", { uid: 0 }, /is owned by uid 0, not 1000/],
		[
			"writable by its group",
			{ mode: 0o40770 },
			/group or others can write it \(mode 770\)/,
		],
		[
			"writable by others",
			{ mode: 0o40707 },
			/group or others can write it \(mode 707\)/,
		],
	])(
		"POSIX: a folder that is %s makes the zoo unavailable, naming why",
		(_name, stat, why) => {
			const { result } = posix({ lstat: statOf(stat) });
			expect(result.dir).toBeUndefined();
			expect(result.unavailable).toMatch(why);
		},
	);

	it("POSIX: a folder that cannot be made or read makes the zoo unavailable", () => {
		const fail = () => {
			throw new Error("EACCES: permission denied");
		};
		expect(posix({ mkdir: fail }).result.unavailable).toMatch(/EACCES/);
		expect(posix({ lstat: fail }).result.unavailable).toMatch(/EACCES/);
	});

	it("Windows: %LOCALAPPDATA%\\odin-zoo-cache, no POSIX checks", () => {
		const result = zooCache({
			platform: "win32",
			env: { LOCALAPPDATA: WIN_LOCAL },
			home: WIN_HOME,
			mkdir: () => {},
			lstat: () => {
				throw new Error("no stat on Windows");
			},
		});
		expect(result).toEqual({
			dir: join(WIN_LOCAL, "odin-zoo-cache"),
		});
	});
});
