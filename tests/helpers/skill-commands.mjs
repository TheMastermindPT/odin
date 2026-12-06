// tests/helpers/skill-commands.mjs — the shell commands the skills write, for the
// outward-action hook tests: every helper call (odin#26, round 2 CV7) and every
// fenced shell block (round 2 R2), with the plugin root and the scratchpad made
// absolute paths.

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scaled } from "./timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SKILLS = join(ROOT, "skills");
const PLUGIN_ROOT = ROOT.replaceAll("\\", "/");

/** What `<scratchpad>` in a skill command becomes. */
export const SCRATCHPAD = `${tmpdir().replaceAll("\\", "/")}/odin-cv7-scratchpad`;

// Every skill's own helper call, as SKILL.md writes it in a code span: any
// `node "${CLAUDE_PLUGIN_ROOT}/skills/…"`, `skills/*/_helpers/` included.
const HELPER_CALL = /node "\$\{CLAUDE_PLUGIN_ROOT\}\/skills\/[^`]*/g;
const FENCE = /^\s*(```|~~~)/;
const SHELL_FENCE =
	/^\s*(```|~~~)\s*(bash|sh|shell|zsh|console|powershell|pwsh|ps1)\s*$/i;
const POWERSHELL_TAG = /^(powershell|pwsh|ps1)$/i;

const absolute = (command) =>
	command
		.replaceAll("${CLAUDE_PLUGIN_ROOT}", PLUGIN_ROOT)
		.replaceAll("<scratchpad>", SCRATCHPAD);

/** `text` with this machine's plugin root, scratchpad and `extra` paths put
    back as placeholders, so a snapshot holds the same text on every machine
    (round 3 T7). */
export const portable = (text, extra = {}) =>
	Object.entries(extra).reduce(
		(out, [path, name]) => out.replaceAll(path, name),
		text
			.replaceAll(PLUGIN_ROOT, "${CLAUDE_PLUGIN_ROOT}")
			.replaceAll(SCRATCHPAD, "<scratchpad>"),
	);

/** The skill files whose relative path passes `test`, with their text. */
const skillFiles = (test) =>
	readdirSync(SKILLS, { recursive: true })
		.map((f) => String(f).replaceAll("\\", "/"))
		.filter(test)
		.map((file) => ({ file, text: readFileSync(join(SKILLS, file), "utf-8") }));

/** The helper calls in one SKILL.md: inside a fenced block, or an inline span. */
function helperCallsIn(text) {
	const calls = [];
	let fenced = false;
	for (const line of text.split("\n")) {
		if (FENCE.test(line)) fenced = !fenced;
		const spans = fenced ? [line] : line.split("`").filter((_, k) => k % 2);
		for (const span of spans) calls.push(...(span.match(HELPER_CALL) ?? []));
	}
	return calls.map((c) => c.trim());
}

/** A skill's own instructions: its SKILL.md and the references/ files it points
    to (W4-T1 A: a helper call moved to a reference stays scanned). */
const isSkillInstruction = (f) =>
	f.endsWith("SKILL.md") || /\/references\/[^/]+\.md$/.test(f);

/** Every distinct helper call in skills/**\/SKILL.md and references/*.md, made absolute. */
export function skillHelperCalls() {
	const calls = skillFiles(isSkillInstruction).flatMap(({ text }) =>
		helperCallsIn(text),
	);
	return [...new Set(calls)].map(absolute);
}

/** The fenced blocks of one markdown text as `{ tag, lines }`; `tag` is the
    shell language, or null for any other fence. */
function fencedBlocks(text) {
	const blocks = [];
	let open = null;
	for (const line of text.split("\n")) {
		if (open !== null && FENCE.test(line)) {
			blocks.push(open);
			open = null;
		} else if (open !== null) open.lines.push(line);
		else if (FENCE.test(line))
			open = { tag: SHELL_FENCE.exec(line)?.[2] ?? null, lines: [] };
	}
	return blocks;
}

/** A snippet's key in a snapshot: `file\nmode\ncommand`, the command portable. */
const snippetKey = ({ file, mode, command }) => `${file}\n${mode}\n${command}`;

/** The stdout of the hook script `hook` for one shell event from `cwd`; a run
    that could not start, was killed or did not exit 0 throws, naming the
    snippet `key` (W4 CR2 G6: empty stdout is no opinion only after exit 0). */
function hookAnswer(hook, cwd, { key, mode, command }) {
	const res = spawnSync(process.execPath, [hook], {
		input: JSON.stringify({ tool_name: mode, tool_input: { command }, cwd }),
		encoding: "utf-8",
		timeout: scaled(10_000),
	});
	const failure = hookFailure(res);
	if (failure !== null)
		throw new Error(`the hook failed (${failure}) on snippet ${key}`);
	return res.stdout ?? "";
}

/** Why a hook run failed, or null when it exited 0. */
function hookFailure(res) {
	if (res.error) return `could not run: ${res.error.message}`;
	if (res.signal) return `killed by ${res.signal}`;
	if (res.status !== 0) return `exit ${res.status}`;
	return null;
}

/** Against a snapshot of each fenced snippet's hook reason (`baselinePath`,
    rows `{ file, mode, command, reason }`, reason null for no opinion), the
    snippets the hook script `hook` now asks for from `cwd` that did not ask
    then and are not in `allowed` (round 3 T7). `matched`: how many of this
    machine's snippets found their row. */
export function snippetsNewlyAsking({ baselinePath, allowed, hook, cwd }) {
	const rows = JSON.parse(readFileSync(baselinePath, "utf-8"));
	const baseline = new Map(rows.map((row) => [snippetKey(row), row.reason]));
	const current = skillShellSnippets().map((snippet) => ({
		...snippet,
		key: snippetKey({ ...snippet, command: portable(snippet.command) }),
	}));
	const askedBefore = (key) => (baseline.get(key) ?? null) !== null;
	const newlyAsking = current
		.filter(({ key }) => !askedBefore(key) && !allowed.has(key))
		.filter((snippet) => hookAnswer(hook, cwd, snippet) !== "")
		.map(({ key }) => key);
	const matched = current.filter(({ key }) => baseline.has(key)).length;
	return { matched, newlyAsking };
}

/** Every fenced shell block in skills/**, as `{ file, mode, command }` (mode is
    the tool name: Bash or PowerShell), made absolute. */
export function skillShellSnippets() {
	return skillFiles((f) => f.endsWith(".md")).flatMap(({ file, text }) =>
		fencedBlocks(text)
			.filter(({ tag }) => tag !== null)
			.map(({ tag, lines }) => ({
				file,
				mode: POWERSHELL_TAG.test(tag) ? "PowerShell" : "Bash",
				command: absolute(lines.join("\n")),
			})),
	);
}
