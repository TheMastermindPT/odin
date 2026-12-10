// tests/agent-read-sweep.test.mjs: no skill or reference file asks an agent that has no
// Read tool to read, open or parse files. Such an agent (its frontmatter `tools:` line
// lacks Read) can only list paths and match text, so a prompt asking it for file
// contents comes back as guesses dressed as facts.
//
// Scope, to stay precise: a dispatch site is any line of skills/**/*.md that names one
// of those agents; its window is that line plus the lines indented under it (the list
// item and its children, or a fenced block's deeper lines). The window fails when it
// holds a read verb (read, open, parse and their forms; `read-only` excluded) or the
// phrase "from manifests". A line that names the agent only to say it cannot read would
// trip it too: reword such a line instead of naming the verb.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { splitFrontmatter } from "../hooks/_shared.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const READ_ASK =
	/\b(?:read|reads|reading|open|opens|opening|parse|parses|parsing)\b(?!-only)|\bfrom manifests\b/i;

/** Agents whose frontmatter tools do not include Read. */
const agentsWithoutRead = () =>
	readdirSync(join(ROOT, "agents"))
		.filter((name) => name.endsWith(".md"))
		.filter((name) => {
			const { fm } = splitFrontmatter(
				readFileSync(join(ROOT, "agents", name), "utf-8").replaceAll(
					"\r\n",
					"\n",
				),
			);
			const tools = String(fm.tools ?? "")
				.split(",")
				.map((t) => t.trim());
			return !tools.includes("Read");
		})
		.map((name) => name.slice(0, -3));

const indentOf = (line) => line.match(/^\s*/)[0].length;

/** The dispatch line at `at` plus the lines indented under it. */
const windowAt = (lines, at) => {
	const base = indentOf(lines[at]);
	const out = [lines[at]];
	for (const line of lines.slice(at + 1)) {
		if (line.trim() && indentOf(line) <= base) break;
		out.push(line);
	}
	return out.join("\n");
};

/** `<file>:<line>: <agent>` for every dispatch window that asks a no-Read agent to read. */
const readAsks = (file, text, agents) => {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const hits = [];
	lines.forEach((line, at) => {
		for (const agent of agents) {
			const named = new RegExp(`(?<![\\w-])${agent}(?![\\w-])`);
			if (named.test(line) && READ_ASK.test(windowAt(lines, at)))
				hits.push(`${file}:${at + 1}: ${agent}`);
		}
	});
	return hits;
};

const skillDocs = () =>
	readdirSync(join(ROOT, "skills"), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
		.map((entry) =>
			join(entry.parentPath, entry.name)
				.slice(ROOT.length + 1)
				.replace(/\\/g, "/"),
		);

describe("agents without a Read tool are never asked to read files", () => {
	it("finds the agents whose tools lack Read", () => {
		const agents = agentsWithoutRead();
		expect(agents).toContain("codebase-locator");
		expect(agents).not.toContain("codebase-analyzer");
	});

	it("no skill or reference file asks one of them to read, open or parse", () => {
		const agents = agentsWithoutRead();
		const docs = skillDocs();
		expect(docs.length).toBeGreaterThan(10);
		const hits = docs.flatMap((file) =>
			readAsks(file, readFileSync(join(ROOT, file), "utf-8"), agents),
		);
		expect(hits).toEqual([]);
	});

	it("catches a planted violation, and only that", () => {
		const agents = ["codebase-locator"];
		const planted = [
			"3. Dispatch two `odin:codebase-locator` agents:",
			"   - **Agent A:** map folders.",
			"   - **Agent B:** identify frameworks from manifests.",
			"",
			"4. Ask `codebase-locator` to open package.json.",
			"5. Dispatch `odin:codebase-analyzer` to read package.json.",
			"6. Dispatch `odin:codebase-locator` to find the test files.",
			"",
			"Read the files it names yourself.",
			"7. Spawn two read-only agents, one a `codebase-locator`.",
		].join("\n");
		expect(readAsks("planted.md", planted, agents)).toEqual([
			"planted.md:1: codebase-locator",
			"planted.md:5: codebase-locator",
		]);
	});
});
