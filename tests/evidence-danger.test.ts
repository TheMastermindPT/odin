// evidence-danger.test.ts: the Evidence Card's door with the public surface (W4g A):
// a path whose public names were removed is a one-way door (`public api removed`); one
// that only gained public names is listed (`public api added`) and stays two-way. An
// internal module never counts; a possibly public one counts as public. The surface is
// the one `odin surface` computes (src/surface.ts), never parsed twice. A surface that
// was not seen (it threw, a manifest is broken, or a non-internal module's names were
// guessed) is an unknown door, never a clean two-way one (W4 fix 3 A).

import { describe, expect, it } from "vitest";
import { dangerOf, type SurfaceSeen } from "../src/evidence-danger.ts";
import type { SurfaceModule } from "../src/surface.ts";

const mod = (
	path: string,
	change: Partial<SurfaceModule> = {},
): SurfaceModule => ({
	path,
	added: [],
	removed: [],
	kept: 1,
	exposure: "public",
	...change,
});

const seen = (
	rows: readonly SurfaceModule[],
	unseen: readonly string[] = [],
): SurfaceSeen => ({ rows, unseen });

describe("dangerOf with the public surface", () => {
	it("a public removal turns the door one-way and lists the path", () => {
		const danger = dangerOf(
			["src/api.ts"],
			seen([mod("src/api.ts", { removed: ["b"], added: ["c"] })]),
		);
		expect(danger).toEqual({
			door: "one-way",
			paths: [
				{
					path: "src/api.ts",
					kinds: ["public api removed", "public api added"],
				},
			],
		});
	});

	it("a public addition alone is listed and stays two-way", () => {
		expect(
			dangerOf(["src/api.ts"], seen([mod("src/api.ts", { added: ["c"] })])),
		).toEqual({
			door: "two-way",
			paths: [{ path: "src/api.ts", kinds: ["public api added"] }],
		});
	});

	it("an internal module never counts; a possibly public one does", () => {
		expect(
			dangerOf(
				["src/util.ts"],
				seen([mod("src/util.ts", { removed: ["w"], exposure: "internal" })]),
			),
		).toEqual({ door: "two-way", paths: [] });
		expect(
			dangerOf(
				["src/lib.ts"],
				seen([
					mod("src/lib.ts", { removed: ["w"], exposure: "possibly public" }),
				]),
			).door,
		).toBe("one-way");
	});

	it("joins the surface kinds to a path's file kinds", () => {
		expect(
			dangerOf(
				["api/openapi.yaml", "src/api.ts"],
				seen([mod("src/api.ts", { removed: ["b"] })]),
			),
		).toEqual({
			door: "one-way",
			paths: [
				{ path: "api/openapi.yaml", kinds: ["openapi spec"] },
				{ path: "src/api.ts", kinds: ["public api removed"] },
			],
		});
	});

	it("without a surface, the door is read from the paths alone", () => {
		expect(dangerOf(["src/api.ts"])).toEqual({ door: "two-way", paths: [] });
	});
});

describe("dangerOf: the unknown door", () => {
	it("a surface that went unseen is an unknown door, with why", () => {
		expect(
			dangerOf(["src/a.ts"], seen([], ["odin surface failed: boom"])),
		).toEqual({
			door: "unknown",
			why: "odin surface failed: boom",
			paths: [],
		});
	});

	it("a guessed module that is not internal is an unknown door naming it", () => {
		expect(
			dangerOf(
				["pkg/core.py"],
				seen([
					mod("pkg/core.py", {
						added: ["run"],
						guessed: true,
						exposure: "possibly public",
					}),
				]),
			),
		).toEqual({
			door: "unknown",
			why: "names guessed in pkg/core.py",
			paths: [{ path: "pkg/core.py", kinds: ["public api added"] }],
		});
	});

	it("joins every reason the surface went unseen", () => {
		expect(
			dangerOf(
				["pkg/a.py"],
				seen([mod("pkg/a.py", { guessed: true })], ["lib/package.json broken"]),
			),
		).toMatchObject({
			door: "unknown",
			why: "lib/package.json broken; names guessed in pkg/a.py",
		});
	});

	it("a guessed internal module never makes the door unknown", () => {
		expect(
			dangerOf(
				["pkg/_impl.py"],
				seen([
					mod("pkg/_impl.py", {
						removed: ["h"],
						guessed: true,
						exposure: "internal",
					}),
				]),
			),
		).toEqual({ door: "two-way", paths: [] });
	});

	it("M2: a one-way door stays one-way and still carries why the surface went unseen or guessed", () => {
		expect(
			dangerOf(
				["db/migrations/001.sql", "pkg/a.py"],
				seen([mod("pkg/a.py", { guessed: true })], ["odin surface failed"]),
			),
		).toEqual({
			door: "one-way",
			why: "odin surface failed; names guessed in pkg/a.py",
			paths: [{ path: "db/migrations/001.sql", kinds: ["migration"] }],
		});
		expect(
			dangerOf(
				["pkg/a.py"],
				seen([mod("pkg/a.py", { removed: ["x"], guessed: true })]),
			),
		).toMatchObject({ door: "one-way", why: "names guessed in pkg/a.py" });
	});

	it("a one-way door with the whole surface seen carries no why", () => {
		expect(
			dangerOf(["db/migrations/001.sql"], seen([mod("src/a.ts")])),
		).not.toHaveProperty("why");
	});

	it("N4: a removal in a module the paths never named (it moved) reaches the door", () => {
		expect(
			dangerOf(
				["pkg/__init__.py"],
				seen([mod("pkg/core.py", { removed: ["run"] })]),
			),
		).toEqual({
			door: "one-way",
			paths: [{ path: "pkg/core.py", kinds: ["public api removed"] }],
		});
	});

	it("a possibly public module that only gained names, seen and not guessed, stays two-way", () => {
		expect(
			dangerOf(
				["src/lib.ts"],
				seen([
					mod("src/lib.ts", { added: ["b"], exposure: "possibly public" }),
				]),
			),
		).toEqual({
			door: "two-way",
			paths: [{ path: "src/lib.ts", kinds: ["public api added"] }],
		});
	});
});
