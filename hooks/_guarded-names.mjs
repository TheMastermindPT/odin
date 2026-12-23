// _guarded-names.mjs: does the readable text of a command name something the
// outward-action hook guards? The hook asks about a part it cannot read (a computed
// write target, a command kept in a variable, unbalanced quotes) only then: an unknown
// part alone is no sign of a mistake. Pure string work: no file system.
//
//   a protected place    a git folder (`.git`, `git~1`, a `git rev-parse` query for it),
//                        Claude Code configuration, a git hooks folder or a hook's file
//                        name, the user's git configuration, the plugin's own folder.
//                        odin's own state in `<git folder>/odin/` is none, unless a `..`
//                        or a link maker may lead out of it
//   an outward action    git, gh or odin as a command, or the words of a push, a pull
//                        request or an odin call that sends content off the machine
//
// Importable: namesProtectedPlace, namesOutwardAction.

import { fileURLToPath } from "node:url";

const PLACE = new RegExp(
	[
		// Also joined to an option (`-C.git`), but not the end of a name (`repo.git`).
		String.raw`(?:(?<![\w-])|(?<=\s-[A-Za-z]))\.git(?![\w-])`,
		String.raw`\bgit~\d`,
		String.raw`\.(?:husky|githooks|gitconfig)(?![\w-])`,
		String.raw`\bgit/config\b`,
		String.raw`\.mcp\.json`,
		String.raw`\.claude(?:\.json|(?!/projects/|[\w.-]))`,
		String.raw`\bhooks(?:~\d)?/(?:pre-|post-|commit-msg|prepare-commit|applypatch|update\b)`,
		"hookspath",
		"odinapproved",
		"claude_plugin_root",
	].join("|"),
	"i",
);

// A query that prints a git folder. Only the whole text says what follows it, so it is
// not looked for in single words.
const QUERY = /--(?:git-dir|git-common-dir|absolute-git-dir|git-path)\b/;
const ODIN_STATE =
	/(?:--(?:git-dir|git-common-dir|absolute-git-dir)\)?["']?|\.git(?:\/worktrees\/[^/\s]+)?)\/odin\/|--git-path[= ]odin\//gi;
const LEADS_OUT = /\.\.|\b(?:ln|mklink|symboliclink|junction|hardlink)\b/i;

const PLUGIN_ROOT = fileURLToPath(new URL("..", import.meta.url))
	.replaceAll("\\", "/")
	.replace(/\/$/, "")
	.toLowerCase();
// The same folder as Git Bash spells it.
const SHELL_ROOT = PLUGIN_ROOT.replace(/^([a-z]):/, "/$1");

/** `text` with `/` for every separator, and without the paths of odin's own state. */
const pathText = (text) => {
	const path = text.replaceAll("\\", "/");
	return LEADS_OUT.test(path) ? path : path.replace(ODIN_STATE, " ");
};

const placeIn = (path) => {
	const lower = path.toLowerCase();
	if (lower.includes(PLUGIN_ROOT) || lower.includes(SHELL_ROOT)) return true;
	return PLACE.test(path);
};

const OUTWARD = new RegExp(
	[
		String.raw`(?:^|[\s"'\`(=;|&$/\\{!])(?:git(?:-[a-z-]+)?|gh|odin)(?:\.(?:exe|cmd))?(?=$|[\s"'\`);|&},])`,
		String.raw`\bpush\b`,
		String.raw`\bpr\s+(?:create|merge)\b`,
		String.raw`\brelease\s+create\b`,
		String.raw`\bmap\s+publish\b`,
		String.raw`--post\b`,
		String.raw`\bcross\s+run\b`,
	].join("|"),
	"i",
);

/** Does `text`, or one of the `values` the shell decodes from it (`".g""it"`), name a
    protected place? */
export const namesProtectedPlace = (text, values) => {
	const whole = pathText(text);
	return (
		QUERY.test(whole) ||
		placeIn(whole) ||
		values.some((value) => placeIn(pathText(value)))
	);
};

/** Does `text`, or one of the `values` the shell decodes from it, name an outward
    action? */
export const namesOutwardAction = (text, values) =>
	OUTWARD.test(text) || values.some((value) => OUTWARD.test(value));
