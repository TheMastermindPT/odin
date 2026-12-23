// _artifact-writes.mjs: which artifacts a shell command that just ran wrote, for the
// note that such a write skipped the validation validate-on-write.mjs runs after Write
// and Edit. record-approved-branch.mjs carries it: that hook already runs after every
// Bash and PowerShell command, so the note starts no process of its own.
//
// The note helps against a mistake; it is no boundary. Only a sure write counts, and
// anything else is silent:
//   - a firm target of the shell-write reader (_shell-writes.mjs, _reach-writes.mjs): a
//     redirection, tee, an in-place editor, the destination of a copy, move or download,
//     a PowerShell path; never a computed one, a removal, a moved-away source or a link;
//   - a `.md` file inside this project's `.odin/artifacts/` that is there now, which is
//     what validate-on-write.mjs would have validated;
//   - not odin's own output (`odin ... > f`, `node .../skills/.../x.mjs | tee f`), and not
//     a command that runs the validator itself.
//
// Importable: artifactWriteNote.

import { statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { literalCommand } from "./_literal-variables.mjs";
import { artifactPathOf } from "./_shared.mjs";
import { commandBase } from "./_shell-writes.mjs";
import {
	forEachWriteTarget,
	isComputed,
	tokenize,
} from "./approve-outward-actions.mjs";

const VALIDATOR = join(
	fileURLToPath(new URL("..", import.meta.url)),
	"skills",
	"_shared",
	"validate-artifact.mjs",
);

const SKILL_HELPER = /(^|[\\/])skills[\\/].+\.mjs$/;

/** Does the segment run the odin CLI or one of the skills' helpers? */
const runsOdin = ({ words }) =>
	words.some(
		({ value }) => commandBase(value) === "odin" || SKILL_HELPER.test(value),
	);

/** The segments that print odin's own output: an odin call, and what it is piped to. */
function odinSegments(segments) {
	const own = new Set();
	let feeds = false;
	for (const segment of segments) {
		const isOwn = feeds || runsOdin(segment);
		if (isOwn) own.add(segment);
		feeds = isOwn && segment.joiner === "pipe";
	}
	return own;
}

const runsValidator = (segments) =>
	segments.some(({ words }) =>
		words.some(({ value }) => commandBase(value) === "validate-artifact.mjs"),
	);

/** Is the target surely written, with content, at the path it names? */
const isSureWrite = ({ word, firm, keepsOdin, computed, reach }) =>
	firm &&
	keepsOdin &&
	reach !== "holds" &&
	!word.processSubstitution &&
	!(computed ?? isComputed(word));

const isFile = (path) =>
	statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/** The absolute paths the segments surely write, a moved-away source left out. */
function writtenPaths(segments, mode, cwd) {
	const own = odinSegments(segments);
	const movedAway = new Set();
	const writes = [];
	forEachWriteTarget(segments, mode, cwd, (write) => {
		if (write.target.reach === "holds") movedAway.add(write.target.word);
		if (!own.has(write.segment)) writes.push(write);
	});
	return writes
		.filter(({ target }) => isSureWrite(target) && !movedAway.has(target.word))
		.map(({ path }) => path)
		.filter((path) => path !== null);
}

/** The artifacts Write or Edit would have validated among `paths`, each once. */
function artifactsAmong(paths) {
	const found = paths
		.filter((path) => path.endsWith(".md") && isFile(path))
		.map(artifactPathOf)
		.filter((path) => path !== null);
	return [...new Set(found)];
}

const SHOWN_FILES = 5;

function noteOn(files) {
	const shown = files.slice(0, SHOWN_FILES).map((file) => `"${file}"`);
	const more = files.length - shown.length;
	const rest = more > 0 ? ` (and ${more} more)` : "";
	return (
		`[odin-hook] This command wrote ${files.length} artifact(s) from the shell, which skips the validation Write and Edit run. ` +
		`Validate: node "${VALIDATOR}" ${shown.join(" ")}${rest}. Next time change artifacts with Edit or Write.`
	);
}

/** The note for a `command` that ran in `cwd` (`mode` "bash" or "ps"), "" when it wrote
    no artifact for sure. Throws for a command that cannot be tokenized. */
export function artifactWriteNote({ command, mode, cwd }) {
	// Most commands never come near an artifact: they cost this one test.
	if (!/artifacts/i.test(`${cwd}\n${command}`)) return "";
	const read = (text) => tokenize(text, mode);
	const text =
		mode === "bash"
			? literalCommand(command, read, { env: process.env })
			: command;
	const segments = read(text);
	if (runsValidator(segments)) return "";
	const files = artifactsAmong(writtenPaths(segments, mode, cwd));
	return files.length === 0 ? "" : noteOn(files);
}
