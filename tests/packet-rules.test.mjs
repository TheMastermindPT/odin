// tests/packet-rules.test.mjs — the rule files and standing decisions a review packet
// lists (src/packet-rules.ts), and the one AGENTS.md shim test they share with
// regen-decisions-index.mjs (skills/_shared/agents-shim.mjs). Each folder from the root
// down lists its AGENTS.md, CLAUDE.md and .odin/guidance/<folder>/architecture.md, the
// ones that exist; a CLAUDE.md that only says `@AGENTS.md` next to an AGENTS.md is
// listed once, as the AGENTS.md.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isAgentsShim } from "../skills/_shared/agents-shim.mjs";
import {
	NO_RULE_FILES,
	ruleFiles,
	standingDecisions,
} from "../src/packet-rules.ts";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const folderWith = (files) => {
	const root = mkdtempSync(join(tmpdir(), "odin-rules-"));
	dirs.push(root);
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(root, path)), { recursive: true });
		writeFileSync(join(root, path), text);
	}
	return root;
};

const DECISIONS =
	"## Standing Decisions\n\n- **keep-small** — keep it small.\n";

describe("isAgentsShim", () => {
	it.each([
		["@AGENTS.md", true],
		["@AGENTS.md\n", true],
		["\r\n  @AGENTS.md  \r\n\r\n", true],
		["@AGENTS.md\n@AGENTS.md\n", true],
		["", false],
		["\n  \n", false],
		["@AGENTS.md\n# more rules\n", false],
		["see @AGENTS.md\n", false],
		["@agents.md\n", false],
	])("%j is a shim: %s", (text, shim) => {
		expect(isAgentsShim(text)).toBe(shim);
	});
});

describe("ruleFiles", () => {
	it("pin 1: a src/CLAUDE.md shim next to src/AGENTS.md is listed once", () => {
		const root = folderWith({
			"src/AGENTS.md": "# src\n",
			"src/CLAUDE.md": "@AGENTS.md\n",
		});
		expect(ruleFiles(root, ["src/a.ts"])).toEqual(["src/AGENTS.md"]);
	});

	it("pin 2: a non-shim CLAUDE.md next to an AGENTS.md lists both", () => {
		const root = folderWith({
			"src/AGENTS.md": "# src\n",
			"src/CLAUDE.md": "@AGENTS.md\n# Claude-only rules\n",
		});
		expect(ruleFiles(root, ["src/a.ts"])).toEqual([
			"src/AGENTS.md",
			"src/CLAUDE.md",
		]);
	});

	it("a shim with no AGENTS.md beside it stays listed (it names a missing file)", () => {
		const root = folderWith({ "src/CLAUDE.md": "@AGENTS.md\n" });
		expect(ruleFiles(root, ["src/a.ts"])).toEqual(["src/CLAUDE.md"]);
	});

	it("each folder lists AGENTS.md, CLAUDE.md, then its shadow architecture.md", () => {
		const root = folderWith({
			"AGENTS.md": "# root\n",
			"src/CLAUDE.md": "# src\n",
			".odin/guidance/architecture.md": "# root shadow\n",
			".odin/guidance/src/architecture.md": "# src shadow\n",
		});
		expect(ruleFiles(root, ["src/a.ts"])).toEqual([
			"AGENTS.md",
			".odin/guidance/architecture.md",
			"src/CLAUDE.md",
			".odin/guidance/src/architecture.md",
		]);
	});

	it("G18 pin: a folder two levels down lists its AGENTS.md and shadow file", () => {
		const root = folderWith({
			"src/a/AGENTS.md": "# a\n",
			".odin/guidance/src/a/architecture.md": "# a shadow\n",
		});
		expect(ruleFiles(root, ["src/a/x.ts"])).toEqual([
			"src/a/AGENTS.md",
			".odin/guidance/src/a/architecture.md",
		]);
	});
});

it("the packet's none-found message names all three kinds", () => {
	expect(NO_RULE_FILES).toBe(
		"none found (no AGENTS.md, CLAUDE.md or .odin/guidance architecture.md)",
	);
});

describe("standingDecisions", () => {
	it("reads the root CLAUDE.md when it is a real file", () => {
		const root = folderWith({
			"CLAUDE.md": `# Rules\n\n${DECISIONS}`,
			"AGENTS.md": "## Standing Decisions\n\n- **other** — no.\n",
		});
		expect(standingDecisions(root)).toEqual([
			"- **keep-small** — keep it small.",
		]);
	});

	it.each([
		["a shim", { "CLAUDE.md": "@AGENTS.md\n" }],
		["absent", {}],
	])(
		"pin 13: falls back to the root AGENTS.md when the root CLAUDE.md is %s",
		(_, claude) => {
			const root = folderWith({
				...claude,
				"AGENTS.md": `# Agents\n\n${DECISIONS}`,
			});
			expect(standingDecisions(root)).toEqual([
				"- **keep-small** — keep it small.",
			]);
		},
	);

	it("is null with neither file", () => {
		expect(standingDecisions(folderWith({}))).toBeNull();
	});
});
