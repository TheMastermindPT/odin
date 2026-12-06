// agent-model-aliases.test.mjs — every odin agent picks its model by a documented alias
// or `inherit`. Claude Code also takes a full model id, but an id pins one release and
// goes stale, so odin agents never use one. The allowed values live in one owner,
// AGENT_MODELS in hooks/_shared.mjs, next to the tiers validate-agent-model checks.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { AGENT_MODELS, splitFrontmatter } from "../hooks/_shared.mjs";

const AGENTS = join(dirname(fileURLToPath(import.meta.url)), "..", "agents");

const agentModels = () =>
	readdirSync(AGENTS)
		.filter((name) => name.endsWith(".md"))
		.map((name) => ({
			name,
			model: splitFrontmatter(
				readFileSync(join(AGENTS, name), "utf-8").replaceAll("\r\n", "\n"),
			).fm.model,
		}));

describe("agent model aliases", () => {
	it("allows the documented aliases, fable and inherit, and nothing else", () => {
		expect([...AGENT_MODELS].sort()).toEqual([
			"fable",
			"haiku",
			"inherit",
			"opus",
			"sonnet",
		]);
	});

	it("every agent's model: is an allowed alias, never a full model id", () => {
		const agents = agentModels();
		expect(agents.length).toBeGreaterThan(10);
		const bad = agents
			.filter(({ model }) => !AGENT_MODELS.includes(model))
			.map(({ name, model }) => `${name}: ${model}`);
		expect(bad).toEqual([]);
	});
});
