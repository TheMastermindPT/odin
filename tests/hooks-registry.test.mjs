// hooks-registry.test.mjs — hooks.json names its scripts by path. A script deleted
// without its entry, or an entry whose script never existed, is a hook that silently
// never runs; this pins every registered command to a file in the plugin.
//
//   npx vitest run tests/hooks-registry.test.mjs

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { withoutAdditions } from "./helpers/hooks-baseline.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const registry = JSON.parse(
	readFileSync(join(ROOT, "hooks", "hooks.json"), "utf-8"),
);
const commands = Object.values(registry.hooks)
	.flat()
	.flatMap((group) => group.hooks.map((hook) => hook.command));
const scriptOf = (command) =>
	command.match(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"]+)/)?.[1];

describe("hook registry", () => {
	it("every registered hook script exists", () => {
		// An empty or misread registry must not pass by having nothing to check.
		expect(commands.length).toBeGreaterThanOrEqual(15);
		const missing = commands.filter((command) => {
			const script = scriptOf(command);
			return !script || !existsSync(join(ROOT, script));
		});
		expect(missing).toEqual([]);
	});

	it("the night's two hooks run on the events they read", () => {
		const entryOf = (event, script) =>
			registry.hooks[event]?.find((entry) =>
				entry.hooks.some((hook) => hook.command.includes(script)),
			);
		expect(entryOf("PreToolUse", "night-question.mjs")?.matcher).toBe(
			"AskUserQuestion",
		);
		expect(entryOf("UserPromptSubmit", "offer-night.mjs")).toBeDefined();
	});

	it("registers no hook whose payload never carries what it reads", () => {
		// cross-agent-consistency read agent_type/result/tool_output from PostToolBatch,
		// which carries none of them, so it returned early on every batch.
		expect(
			commands.filter((command) => command.includes("cross-agent-consistency")),
		).toEqual([]);
		expect(registry.hooks.PostToolBatch).toBeUndefined();
	});

	it("the baseline leaves out only the exact entries added on purpose", () => {
		const pre = registry.hooks.PreToolUse;
		const entryOf = (script) =>
			pre.find((entry) =>
				entry.hooks.some((hook) => hook.command.includes(script)),
			);
		const guard = entryOf("guard-secret-reads");
		const night = entryOf("night-question");
		expect(guard).toBeDefined();
		expect(night).toBeDefined();
		expect(withoutAdditions(registry.hooks).PreToolUse).toEqual(
			pre.filter((entry) => entry !== guard && entry !== night),
		);
		// Any drift in the added entry keeps it in the comparison, so it still fails.
		for (const drifted of [
			{ ...guard, matcher: `${guard.matcher}|Write` },
			{ ...guard, hooks: [{ ...guard.hooks[0], timeout: 30 }] },
		])
			expect(withoutAdditions({ PreToolUse: [drifted] })).toEqual({
				PreToolUse: [drifted],
			});
		expect(withoutAdditions({ PostToolUse: [guard] })).toEqual({
			PostToolUse: [guard],
		});
	});

	it("the baseline strips the guidance reset only from the entries it was added to", () => {
		const [preCompact] = registry.hooks.PreCompact;
		const [reset] = preCompact.hooks.filter((hook) =>
			hook.command.includes("guidance-reset.mjs"),
		);
		expect(reset).toBeDefined();
		const kept = preCompact.hooks.filter((hook) => hook !== reset);
		expect(withoutAdditions({ PreCompact: [preCompact] })).toEqual({
			PreCompact: [{ ...preCompact, hooks: kept }],
		});
		// Drifted, or under another matcher, it stays in the comparison.
		const drifted = { ...reset, timeout: 30 };
		expect(
			withoutAdditions({ PreCompact: [{ matcher: "", hooks: [drifted] }] }),
		).toEqual({ PreCompact: [{ matcher: "", hooks: [drifted] }] });
		expect(
			withoutAdditions({ PreCompact: [{ matcher: "x", hooks: [reset] }] }),
		).toEqual({ PreCompact: [{ matcher: "x", hooks: [reset] }] });
	});
});
