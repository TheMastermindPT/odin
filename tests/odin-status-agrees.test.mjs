// tests/odin-status-agrees.test.mjs: where `odin status` and another command must give one
// answer: a detached HEAD and a flat design of another branch (as `odin next` says), and
// a folder outside any repository (the same advice from every command that needs one).

import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { statusCommand } from "../src/status.ts";
import { validate } from "./helpers/json-schema.ts";
import {
	docText,
	featureFile,
	git,
	ignoredOdinRepo,
	initRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-status-agrees-");
afterEach(clean);

const DESIGN = ".odin/artifacts/designs/x.md";
const odin = (cwd, ...args) => JSON.parse(runCli(args, { cwd }).text);

describe("odin status and odin next name one step", () => {
	it(
		"a detached HEAD: check out the feature's branch, never a start",
		() => {
			const dir = initRepo(`${temp()}/r`);
			featureFile(dir, "alpha", "intent.md", {
				id: "a",
				status: "in-review",
			});
			git(dir, "checkout", "-q", "--detach");
			const { data, next } = status(dir).envelope;
			expect(data.next).toEqual({
				action: "checkout",
				reason: "HEAD is detached; check out the feature's branch",
				target: null,
			});
			expect(next).toBe(
				"none (HEAD is detached; check out the feature's branch)",
			);
			const told = odin(dir, "next");
			expect(told.summary).toBe("HEAD is detached");
			expect(told.next).toContain("check out the feature's branch");
			const [row] = status(dir, ["--all"]).envelope.data.worktrees;
			expect(row).toMatchObject({
				next: { action: "checkout" },
				waiting_on: { who: "none" },
			});
		},
		TIMEOUT,
	);

	it(
		"a flat design of another branch is listed, and its step is not this branch's",
		() => {
			const dir = initRepo(`${temp()}/r`);
			put(dir, DESIGN, docText({ id: "x", status: "in-review" }));
			expect(status(dir).envelope.data.next.target).toBe(DESIGN);
			git(dir, "switch", "-q", "-c", "other");
			const { data } = status(dir).envelope;
			expect(data.briefs.active.map(({ file }) => file)).toEqual([DESIGN]);
			expect(data.next).toEqual({
				action: "start",
				reason: `nothing in progress on this branch (${DESIGN} names main): start with /odin:discover or /odin:diagnose`,
				target: null,
			});
			expect(odin(dir, "next").data.state).toBe("start");
		},
		TIMEOUT,
	);
});

describe("odin status --all: a flat design that waits for approval", () => {
	/** A main checkout and a worktree on feat/x sharing its `.odin/`, a design each on
	    `branches` (null for none), and `--all` from the main checkout. */
	const fleet = (branches) => {
		const root = temp();
		const main = ignoredOdinRepo(root);
		const linked = `${root}/x`;
		git(main, "worktree", "add", "-q", "-b", "feat/x", linked);
		branches.forEach((branch, i) => {
			const text = docText({ id: "d", status: "in-review", branch });
			put(
				main,
				`.odin/artifacts/designs/d${i}.md`,
				branch === null ? text.replace("branch: null\n", "") : text,
			);
		});
		const { envelope } = status(main, ["--all"]);
		expect(validate(envelope, envelopeSchema(statusCommand))).toEqual([]);
		const row = (path) => envelope.data.worktrees.find((w) => w.path === path);
		return { data: envelope.data, home: row(main), linked: row(linked) };
	};
	const D0 = ".odin/artifacts/designs/d0.md";
	const APPROVE = {
		next: { action: "approve", target: D0 },
		waiting_on: { who: "human", reason: `approve ${D0}` },
	};

	it(
		"is on the row of the worktree on its branch, and only there",
		() => {
			const { data, home, linked } = fleet(["feat/x"]);
			expect(linked).toMatchObject(APPROVE);
			expect(home.next.action).toBe("start");
			expect(data.fleet.untied_briefs).toEqual([]);
			expect(data.lines.at(-1)).not.toContain("briefs on no row");
		},
		TIMEOUT,
	);

	it(
		"is named on the fleet line when its branch is checked out nowhere",
		() => {
			const { data, home, linked } = fleet(["feat/gone"]);
			expect(home.next.action).toBe("start");
			expect(linked.next.action).toBe("start");
			expect(data.fleet.untied_briefs).toEqual([
				{ file: D0, branch: "feat/gone" },
			]);
			expect(data.lines.at(-1)).toContain(
				` · briefs on no row: ${D0} (feat/gone)`,
			);
		},
		TIMEOUT,
	);

	it(
		"stays on the home row only when it names no branch",
		() => {
			const { data, home, linked } = fleet([null]);
			expect(home).toMatchObject(APPROVE);
			expect(linked.next.action).toBe("start");
			expect(data.fleet.untied_briefs).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("outside a repository every command says what to do", () => {
	it.each([
		["stats"],
		["scan", "--all"],
		["suite-proof"],
		["status"],
		["glossary"],
	])("odin %s", (...args) => {
		const { status: state, diagnostics } = odin(temp(), ...args);
		expect(state).toBe("broken");
		expect(diagnostics.join("\n")).toContain(
			"this folder is not a git repository: run `git init` in this folder, or go to your project folder",
		);
	});
});
