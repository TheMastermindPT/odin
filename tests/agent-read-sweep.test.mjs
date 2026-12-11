// tests/agent-read-sweep.test.mjs: no skill or reference file asks an agent that has no
// Read tool to read, open or parse files. Such an agent (its frontmatter `tools:` line
// lacks Read) can only list paths and match text, so a prompt asking it for file
// contents comes back as guesses dressed as facts.
//
// Scope, to stay precise: a dispatch site is any line of skills/**/*.md that names one
// of those agents; its window is that line plus the lines indented under it (the list
// item and its children) and a fenced block right after it; a dispatch line inside a
// fenced block covers that whole block. The window fails when it holds a read word (read,
// open, parse, inspect, extract, examine, load, summarize and their forms, `contents`;
// `read-only` excluded) or a file source ("from manifests", "from the package.json"). A
// line that names the agent only to say it cannot read would trip it too: reword such a
// line instead of naming the verb.

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { splitFrontmatter } from "../hooks/_shared.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const READ_VERB =
	/\b(?:(?:read|open|parse|inspect|extract|examine|load)s?|reading|opening|parsing|inspecting|extracting|examining|loading|contents|summari[sz](?:es?|ing))\b(?!-only)/i;
const READ_SOURCE =
	/\bfrom (?:the )?(?:manifests?|[\w./*-]*\.(?:json|toml|ya?ml|mod))\b/i;
const READ_ASK = new RegExp(`${READ_VERB.source}|${READ_SOURCE.source}`, "i");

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

/** Every fenced block as `{ start, end }` line numbers, both fences included. */
const fencesIn = (lines) => {
	const fences = [];
	let open = null;
	lines.forEach((line, i) => {
		const mark = line.match(/^\s*(```|~~~)/)?.[1];
		if (!mark) return;
		if (!open) {
			open = { start: i, mark };
		} else if (mark === open.mark) {
			fences.push({ start: open.start, end: i });
			open = null;
		}
	});
	if (open) fences.push({ start: open.start, end: lines.length - 1 });
	return fences;
};

/** The lines one dispatch covers: the whole fenced block when the line at `at` is in
    one, else the line, the lines indented under it, and a fenced prompt right after. */
const windowAt = (lines, at, fences) => {
	const around = fences.find(({ start, end }) => start < at && at < end);
	if (around) return lines.slice(around.start, around.end + 1).join("\n");
	const base = indentOf(lines[at]);
	let next = at + 1;
	while (next < lines.length) {
		const fence = fences.find(({ start }) => start === next);
		if (fence) next = fence.end + 1;
		else if (!lines[next].trim() || indentOf(lines[next]) > base) next += 1;
		else break;
	}
	return lines.slice(at, next).join("\n");
};

/** `<file>:<line>: <agent>` for every dispatch window that asks a no-Read agent to read. */
const readAsks = (file, text, agents) => {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const fences = fencesIn(lines);
	const hits = [];
	lines.forEach((line, at) => {
		for (const agent of agents) {
			const named = new RegExp(`(?<![\\w-])${agent}(?![\\w-])`);
			if (named.test(line) && READ_ASK.test(windowAt(lines, at, fences)))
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

	it("catches the wider verbs, file-type sources and a fenced prompt after the dispatch line", () => {
		const agents = ["codebase-locator"];
		const planted = [
			"1. Ask `codebase-locator` to inspect the config.",
			"2. Use `codebase-locator` to summarise each module.",
			"3. Have `codebase-locator` list frameworks from the package.json.",
			"4. Have `codebase-locator` list frameworks from tsconfig.base.json.",
			"5. Dispatch `odin:codebase-locator` with this prompt:",
			"",
			"```",
			"Find the routes and extract each handler.",
			"```",
			"6. Dispatch `odin:codebase-locator` to find every *.toml file.",
			"7. Dispatch `odin:codebase-locator` to find the tests.",
			"",
			"Load the fixtures it names yourself.",
			"```",
			'subagent_type: "odin:codebase-locator",',
			'prompt: "read every handler",',
			"```",
			"Parse its answer.",
			"```",
			'subagent_type: "odin:codebase-locator",',
			'prompt: "list every handler",',
			"```",
			"Parse its answer.",
		].join("\n");
		expect(readAsks("planted.md", planted, agents)).toEqual([
			"planted.md:1: codebase-locator",
			"planted.md:2: codebase-locator",
			"planted.md:3: codebase-locator",
			"planted.md:4: codebase-locator",
			"planted.md:5: codebase-locator",
			"planted.md:15: codebase-locator",
		]);
	});
});
