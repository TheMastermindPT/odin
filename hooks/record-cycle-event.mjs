// record-cycle-event.mjs: PreToolUse, PostToolUse, SubagentStart/Stop and UserPromptExpansion hook
// (S15-cycle-metrics, D24). Appends one line to the cycle metrics log
// (skills/_shared/cycles.mjs owns where it lives and reads it) per cycle event:
//   - stage: a typed `/odin:<name>` command (UserPromptExpansion) or an odin skill
//     the model starts (PostToolUse of Skill);
//   - decision: an answered AskUserQuestion (PostToolUse fires only after the tool
//     succeeded), counting each of its questions;
//   - dispatch: a subagent start (SubagentStart; also fires on resume, so the reader
//     counts distinct agent ids);
//   - agent-done: a subagent finish (SubagentStop), so the reader can time agents;
//   - brief: a subagent dispatch request (PreToolUse of Agent/Task) with the agent
//     type and `brief_bytes`, the size of its prompt (the prompt itself is not kept);
//   - edit: a file edit (PostToolUse of Edit/Write/MultiEdit/NotebookEdit) with the
//     `kind` of the file, `source`, `test`, `artifact` (in `.odin/`) or `other`
//     (source-vocab.mjs owns each word). The path itself is never kept, and an edit of
//     a file outside the worktree records nothing.
// A line or a stored question of an event from inside a subagent also carries its
// `agent_id`: only the asker's own work, the main conversation's or that subagent's,
// shows that its question has ended (skills/_shared/asks.mjs).
// A decision line also carries `wait_ms`, how long the developer took to answer: the
// time from the question's PreToolUse (which stores when it was asked, by which
// session, in which worktree and on which branch, with each header and the sha256 of each
// question, by tool_use_id, under
// <git-common-dir>/odin/asks/) to its PostToolUse. The event's own `duration_ms`
// is not used: it is the tool's run time and excludes the wait (it read 0-3 ms on
// every answer). With no stored ask time the line has no `wait_ms`, never a guess.
// An answered question also replaces `<git-dir>/odin/last-answer.json`, the latest
// human answer of this worktree (the picked option labels and question hashes), which
// approval.mjs record reads as the approval's provenance (W3c P3). A multiSelect answer
// keeps every pick, each an offered label or `other`, joined as one string. A failed
// write removes its temp file; when both the shard line and the last answer fail, both
// are said. The answer to a question that Odin wrote for an approval or an acceptance, and
// every "Request changes", is also kept under <git-common-dir>/odin/answers/, a file for
// each (said-answers.mjs), so no window's answer is lost to another. The answer to an overlap question of `odin run` is also kept under
// <git-common-dir>/odin/overlap-answers/ (overlap-answers.mjs), for `odin run --questions`
// alone.
// Lines go to this worktree's shard (cycles.mjs cycleShardPath), are keyed by the
// branch checked out in the event's directory and hold no prompt, argument, question
// or answer text, and no file path. Each hook call starts one git process (W3c P1). A directory outside
// any repository and any other event record nothing and say nothing; a broken event,
// git or write says why. The hook never blocks.

import { createHash } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { endedMarkers } from "../skills/_shared/asks.mjs";
import {
	cycleLogPath,
	cycleShardPath,
	readCommonDir,
	readHeadBranch,
	readHeadFile,
	stageName,
} from "../skills/_shared/cycles.mjs";
import { withKept } from "../skills/_shared/kept-answer.mjs";
import { keepOverlapAnswers } from "../skills/_shared/overlap-answers.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { keepAnswers } from "../skills/_shared/said-answers.mjs";
import {
	isSource,
	isTest,
	isToolHome,
} from "../skills/_shared/source-vocab.mjs";
import { limitGitTime, runGit } from "./_git-branch.mjs";

const AGENT_EVENTS = { SubagentStart: "dispatch", SubagentStop: "agent-done" };

const textOrNull = (value) => (typeof value === "string" ? value : null);
/** A name, or null when the event gives none or an empty one ("unknown", never ""). */
const nameOrNull = (value) =>
	typeof value === "string" && value !== "" ? value : null;

/** `{ agent_id }` for an event from inside a subagent, else `{}`. */
const agentField = (event) => {
	const agentId = nameOrNull(event.agent_id);
	return agentId === null ? {} : { agent_id: agentId };
};

const askFile = (asks, toolUseId) =>
	join(asks, `${toolUseId.replace(/[^\w.-]/g, "_")}.json`);

/** The fields this event adds to a line, or null when it is no cycle event. A
    decision's `wait_ms` is added once the repository is known (recordEvent). */
function eventFields(event) {
	const agentEvent = AGENT_EVENTS[event.hook_event_name];
	if (agentEvent) {
		const agent = nameOrNull(event.agent_type);
		// Ephemeral non-Odin background subagents fire SubagentStop with no
		// agent_type and no matching SubagentStart; skip them (#9).
		if (event.hook_event_name === "SubagentStop" && agent === null) return null;
		return {
			event: agentEvent,
			agent,
			agent_id: textOrNull(event.agent_id),
		};
	}
	if (event.hook_event_name === "UserPromptExpansion")
		return stageFields(event.command_name, "command");
	if (event.hook_event_name === "PreToolUse") return briefFields(event);
	if (event.hook_event_name === "PostToolUse") return postToolFields(event);
	return null;
}

/** A PostToolUse event's fields: a skill stage, a file edit or an answered decision,
    else null. */
function postToolFields(event) {
	if (event.tool_name === "Skill")
		return stageFields(event.tool_input?.skill, "skill");
	if (EDIT_TOOLS.has(event.tool_name)) return editFields(event);
	if (event.tool_name !== "AskUserQuestion") return null;
	const questions = event.tool_input?.questions;
	// A changed tool shape must not silently count zero decisions (W2).
	if (!Array.isArray(questions))
		return { problem: "AskUserQuestion input has no questions list" };
	return { event: "decision", questions: questions.length };
}

/** `{ wait_ms }` from the stored ask time to now; `{}` when there is none, so a
    missing time never reads as an instant answer. */
const waitField = (askedAt, now = Date.now()) =>
	Number.isInteger(askedAt) && askedAt <= now ? { wait_ms: now - askedAt } : {};

/** The stored ask time for `toolUseId` (removing it), or null. */
function takeAskTime(asks, toolUseId) {
	if (typeof toolUseId !== "string" || toolUseId === "") return null;
	const file = askFile(asks, toolUseId);
	if (!existsSync(file)) return null;
	let at = null;
	try {
		at = JSON.parse(readFileSync(file, "utf-8")).at;
	} catch {
		at = null;
	}
	rmSync(file, { force: true });
	return at;
}

const errorText = (err) => err?.code ?? err?.message ?? err;

/** One asked question as a marker and last-answer.json keep it: its header, and the
    sha256 of its text (never the text). */
const askedRecord = (q) => ({
	header: textOrNull(q?.header),
	question_sha256: createHash("sha256").update(questionText(q)).digest("hex"),
});

const questionText = (q) => textOrNull(q?.question) ?? "";

/** What the panel of `event` asks; none for a changed tool shape. */
const askedIn = ({ tool_input: input }) =>
	Array.isArray(input?.questions) ? input.questions.map(askedRecord) : [];

/** Stores when the question `toolUseId` was asked, by which session, in which
    worktree and on which branch (W3c P1), and what it asks, then drops the ask files of questions that
    are over. Null, or why it could not. The marker is stored first: the cleanup can
    never cost the current question its time. */
function storeAskTime(place, event) {
	const { asks } = place;
	const toolUseId = event.tool_use_id;
	if (typeof toolUseId !== "string" || toolUseId === "")
		return "AskUserQuestion event has no tool_use_id";
	const current = askFile(asks, toolUseId);
	const marker = {
		at: Date.now(),
		session_id: textOrNull(event.session_id),
		...agentField(event),
		worktree: place.worktree,
		branch: place.branch,
		questions: askedIn(event),
	};
	try {
		mkdirSync(asks, { recursive: true });
		writeFileSync(current, JSON.stringify(marker));
	} catch (err) {
		return `cannot store the ask time in ${asks} (${errorText(err)})`;
	}
	return dropEndedAsks(place);
}

/** Removes the ask files of questions that ended by the shared rule, or whose worktree
    is gone (asks.mjs endedMarkers), never by age: a question left for days may still be
    open. One that cannot be read stays, and its readers say so. A failed removal is
    reported after the current time is already stored. */
function dropEndedAsks({ asks, common }) {
	try {
		for (const file of endedMarkers(common)) rmSync(file, { force: true });
	} catch (err) {
		return `ask time stored, but ended asks could not be cleared in ${asks} (${errorText(err)})`;
	}
	return null;
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/** An edit's fields with the edited file's `path` as the event gives it, which only
    serves to find its kind (editLine) and is never written. */
function editFields(event) {
	const input = event.tool_input;
	const path = nameOrNull(input?.file_path) ?? nameOrNull(input?.notebook_path);
	return path === null
		? { problem: `${event.tool_name} input has no file path` }
		: { event: "edit", path };
}

/** What kind of file the repository-relative posix path `rel` is: the tool's own
    `.odin/` folder, a test, source code, or anything else (source-vocab.mjs owns each
    word). */
function editKind(rel) {
	if (isToolHome(rel)) return "artifact";
	if (isTest(rel)) return "test";
	return isSource(rel) ? "source" : "other";
}

/** An edit line's fields `{ event, kind }` for the file at `path` (from the event's
    directory), or null when the file is outside this worktree (or there is no work
    tree): an edit outside the repository records nothing. The path is never kept. */
function editLine(place, event, path) {
	if (place.worktree === null) return null;
	const rel = posix.relative(
		place.worktree,
		realPosix(resolve(cwdOf(event), path)),
	);
	const outside =
		["", ".."].includes(rel) || rel.startsWith("../") || posix.isAbsolute(rel);
	return outside ? null : { event: "edit", kind: editKind(rel) };
}

const DISPATCH_TOOLS = new Set(["Agent", "Task"]);

/** A brief line for a subagent dispatch: which agent and how many bytes its prompt
    holds (never the prompt), so review cost can be traced to brief size. */
function briefFields(event) {
	if (!DISPATCH_TOOLS.has(event.tool_name)) return null;
	const prompt = event.tool_input?.prompt;
	if (typeof prompt !== "string")
		return { problem: `${event.tool_name} input has no prompt text` };
	return {
		event: "brief",
		agent: nameOrNull(event.tool_input?.subagent_type),
		brief_bytes: Buffer.byteLength(prompt, "utf8"),
	};
}

/** A stage line's fields for an odin command or skill name, else null. */
function stageFields(name, via) {
	const stage = stageName(name);
	return stage ? { event: "stage", stage, via } : null;
}

const gitFailed = (error) => ({ problem: `git could not run (${error})` });

/** `{ branch }` from the HEAD file in `gitDir`, read without starting git; only a
    reftable repository, whose HEAD file is a placeholder, asks `git symbolic-ref`.
    `{ problem }` when HEAD cannot be read. */
function headOf(gitDir, dir) {
	let head;
	try {
		head = readHeadFile(readFileSync(join(gitDir, "HEAD"), "utf-8"));
	} catch (err) {
		return { problem: `git could not read HEAD (${errorText(err)})` };
	}
	if (!head.reftable) return head;
	const ref = runGit(dir, ["symbolic-ref", "--quiet", "HEAD"]);
	return ref.error ? gitFailed(ref.error) : readHeadBranch(ref);
}

/** `{ common, gitDir, worktree, branch, asks, shard }` for the repository at `dir`,
    from ONE `git rev-parse` (W3c P1); `{ absent: true }` when `dir` is in no
    repository, or `{ problem }` when git could not run, refused the repository or
    could not read its HEAD (degrade-distinguishes-broken). */
function placeOf(dir) {
	// A vanished directory (a worktree removed mid-session) is a dropped event,
	// not an absent repository (S15 revision 3).
	if (!existsSync(dir)) return { problem: `cwd does not exist: ${dir}` };
	const dirs = gitDirsOf(dir);
	if (dirs.absent || dirs.problem) return dirs;
	const { common, gitDir, top } = dirs;
	const head = headOf(gitDir, dir);
	if (head.problem) return head;
	const worktree = top === null ? null : realPosix(top);
	return {
		common,
		gitDir,
		worktree,
		branch: head.branch,
		asks: resolve(common, "odin", "asks"),
		// With no work tree to shard by, lines go to the legacy log as before.
		shard:
			worktree === null
				? cycleLogPath(common)
				: cycleShardPath(common, worktree),
	};
}

const COMMON_AND_GIT_DIR = [
	"rev-parse",
	"--path-format=absolute",
	"--git-common-dir",
	"--git-dir",
];

/** `{ common, gitDir, top }` for `dir` from one `git rev-parse`; `top` is null where
    git has no work tree (inside `.git`, a bare repository), which only there costs a
    second rev-parse without `--show-toplevel`. `{ absent: true }` outside any
    repository, `{ problem }` when git could not run or refused it. */
function gitDirsOf(dir) {
	const res = runGit(dir, [...COMMON_AND_GIT_DIR, "--show-toplevel"]);
	if (res.error) return gitFailed(res.error);
	const repo = readCommonDir(res, dir);
	if (repo.outside) return { absent: true };
	if (repo.common !== undefined) {
		const [common, gitDir, top] = res.out.split(/\r?\n/);
		return { common, gitDir, top: top || null };
	}
	const bare = runGit(dir, COMMON_AND_GIT_DIR);
	if (bare.error) return gitFailed(bare.error);
	const again = readCommonDir(bare, dir);
	if (again.problem) return again;
	if (again.outside) return { absent: true };
	const [common, gitDir] = bare.out.split(/\r?\n/);
	return { common, gitDir, top: null };
}

/** The event's directory: its `cwd`, else the hook's own. */
const cwdOf = (event) =>
	typeof event.cwd === "string" ? event.cwd : process.cwd();

const placeOfEvent = (event) => placeOf(cwdOf(event));

/** Stores the ask time of an AskUserQuestion PreToolUse: null, or why it could not. A panel
    that `odin night` denies never opens, so it leaves no question behind; the night's code
    is loaded for a question only. */
async function recordAsk(event) {
	const { nightOverQuestion } = await import("./_night-lookup.mjs");
	if (nightOverQuestion(event) !== null) return null;
	const place = placeOfEvent(event);
	if (place.absent) return null;
	if (place.problem) return place.problem;
	return storeAskTime(place, event);
}

/** Appends the line of an event with `fields` to the worktree's shard: null, or why
    it could not. */
function appendLine(place, event, fields) {
	const wait =
		fields.event === "decision"
			? waitField(takeAskTime(place.asks, event.tool_use_id))
			: {};
	const line = {
		v: 1,
		time: new Date().toISOString(),
		branch: place.branch,
		session: textOrNull(event.session_id),
		...agentField(event),
		...fields,
		...wait,
	};
	try {
		mkdirSync(dirname(place.shard), { recursive: true });
		appendFileSync(place.shard, `${JSON.stringify(line)}\n`);
	} catch (err) {
		return `cannot write ${place.shard} (${errorText(err)})`;
	}
	return null;
}

const isPlainObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

/** The items of a multiSelect answer: an array as given, a string that is one offered
    label as that label, else the string split at its commas. */
const selectedItems = (given, labels) => {
	if (Array.isArray(given)) return given;
	if (labels.includes(given)) return [given];
	return given.split(",").map((item) => item.trim());
};

/** What the developer picked for question `q`: the offered option label it equals,
    `"other"` for anything else (free text is never kept), or null when unanswered. A
    multiSelect answer (an array, or a comma-separated string) keeps each pick matched
    the same way, joined as one string (`"Keep, other"`), so the record stays the
    `string | null` approval.mjs and `odin decide` read. */
function pickedLabel(q, given) {
	if ([undefined, null, ""].includes(given)) return null;
	const labels = optionLabels(q);
	const known = (item) =>
		typeof item === "string" && labels.includes(item) ? item : "other";
	if (!isMultiAnswer(q, given)) return known(given);
	const picks = selectedItems(given, labels).filter((item) => item !== "");
	return picks.length === 0 ? null : picks.map(known).join(", ");
}

/** The labels question `q` offered. */
const optionLabels = (q) =>
	Array.isArray(q?.options) ? q.options.map((option) => option?.label) : [];

/** True when `given` answers a multiSelect question: an array, or a string for a
    question marked multiSelect. */
const isMultiAnswer = (q, given) =>
	Array.isArray(given) ||
	(q?.multiSelect === true && typeof given === "string");

/** One answered question as last-answer.json keeps it: its header, the sha256 of its
    text (never the text) and the picked label. */
function answerRecord(q, answers) {
	const text = questionText(q);
	return {
		...askedRecord(q),
		answer: pickedLabel(q, Object.hasOwn(answers, text) ? answers[text] : null),
	};
}

/** Keeps the latest human answer of this worktree at `<git-dir>/odin/last-answer.json`
    (W3c P3), for approval.mjs record to name where an approval came from. Only an
    answer whose `tool_response.answers` is a plain object is kept; null, or why it
    could not be written. A decision that `odin run` kept there goes on with it
    (kept-answer.mjs). An answer to an overlap question of `odin run` is kept once
    more (overlap-answers.mjs), since the next answer replaces this one. */
function storeLastAnswer(place, event) {
	const answers = event.tool_response?.answers;
	if (!isPlainObject(answers)) return null;
	const last = {
		at: new Date().toISOString(),
		session_id: textOrNull(event.session_id),
		worktree: place.worktree,
		questions: event.tool_input.questions.map((q) => answerRecord(q, answers)),
	};
	const file = join(place.gitDir, "odin", "last-answer.json");
	const kept = withKept(last, answerIn(file));
	const problems = [
		storeSaid(place, event, last),
		writeLast(file, kept),
		storeOverlap(place, last),
	];
	return problems.filter(Boolean).join("; ") || null;
}

/** Keeps what the panel said to a question that Odin wrote, and each "Request changes", in a
    file of its own (said-answers.mjs): null, or why it could not be written. */
function storeSaid({ common }, event, { at, session_id, worktree }) {
	const { questions } = event.tool_input;
	const { answers } = event.tool_response;
	const given = questions.map((q) =>
		Object.hasOwn(answers, questionText(q)) ? answers[questionText(q)] : null,
	);
	try {
		keepAnswers(common, { at, session_id, worktree }, questions, given);
	} catch (err) {
		return `cannot keep the answer to a question of odin (${errorText(err)})`;
	}
	return null;
}

/** The answer in `file`; undefined without one, or when it cannot be read: it holds no
    kept decision then, and is replaced. */
function answerIn(file) {
	try {
		return JSON.parse(readFileSync(file, "utf-8"));
	} catch {
		return undefined;
	}
}

/** Keeps the overlap answers in `last`: null, or why they could not be written. */
function storeOverlap({ common }, last) {
	try {
		keepOverlapAnswers(common, last);
	} catch (err) {
		return `cannot keep the answer to an overlap question (${errorText(err)})`;
	}
	return null;
}

/** Writes `last` through a temp file, so a reader never sees half: null, or why it could
    not be written. */
function writeLast(file, last) {
	const next = `${file}.${process.pid}.tmp`;
	try {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(next, JSON.stringify(last));
		renameSync(next, file);
	} catch (err) {
		removeTemp(next);
		return `cannot write ${file} (${errorText(err)})`;
	}
	return null;
}

/** Removes a temp file a failed write left; one that cannot be there (its folder is
    blocked by a file: POSIX ENOTDIR) or cannot be removed is left, since the write's
    own error is what gets reported. */
function removeTemp(path) {
	try {
		rmSync(path, { force: true });
	} catch {
		// Best effort: the failed write is reported either way.
	}
}

const isAsk = (event) =>
	event.hook_event_name === "PreToolUse" &&
	event.tool_name === "AskUserQuestion";

/** Appends this event's line (and keeps an answer): null, or why it was not
    recorded. */
async function recordEvent(event) {
	if (isAsk(event)) return recordAsk(event);
	const fields = eventFields(event);
	if (!fields) return null;
	if (fields.problem) return fields.problem;
	const place = placeOfEvent(event);
	if (place.absent) return null;
	if (place.problem) return place.problem;
	return recordAt(place, event, fields);
}

/** Appends the line of an event with `fields` in the repository `place` (an edit's
    line holds its kind, never its path) and keeps a decision's answer: null, or why
    it was not recorded. */
function recordAt(place, event, fields) {
	const line =
		fields.event === "edit" ? editLine(place, event, fields.path) : fields;
	if (!line) return null;
	const written = appendLine(place, event, line);
	const kept =
		fields.event === "decision" ? storeLastAnswer(place, event) : null;
	// Both failures are said: the last answer is the provenance approval.mjs trusts.
	return [written, kept].filter(Boolean).join("; ") || null;
}

const EVENTS = new Set([
	"PreToolUse",
	"PostToolUse",
	"SubagentStart",
	"SubagentStop",
	"UserPromptExpansion",
]);

/** `{ eventName, note }`: the note says why nothing was recorded, or is null. */
async function readAndRecord() {
	let event;
	try {
		event = JSON.parse(readFileSync(0, "utf-8"));
	} catch {
		return {
			eventName: "PostToolUse",
			note: "the hook event is not valid JSON",
		};
	}
	const name = event?.hook_event_name;
	const eventName = EVENTS.has(name) ? name : "PostToolUse";
	try {
		return { eventName, note: await recordEvent(event) };
	} catch (err) {
		return { eventName, note: `internal error: ${err?.message ?? err}` };
	}
}

/** A line that could not be recorded is told to Claude, never dropped silently
    (degrade-distinguishes-broken); the hook never blocks. */
async function main() {
	// Recording stays inside the 10-second hook timeout (D13).
	limitGitTime(6_000);
	const { eventName, note } = await readAndRecord();
	if (!note) return;
	process.stdout.write(
		JSON.stringify({
			hookSpecificOutput: {
				hookEventName: eventName,
				additionalContext: `[odin-hook] cycle event not recorded: ${note}`,
			},
		}),
	);
}

main();
