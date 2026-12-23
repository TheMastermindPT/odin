// tests/odin-status-agrees.test.mjs: where `odin status` and another command must give one
// answer: a detached HEAD and a flat design of another branch (as `odin next` says), and
// a folder outside any repository (the same advice from every command that needs one).

import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import {
	docText,
	featureFile,
	git,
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
