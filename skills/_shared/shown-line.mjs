// shown-line.mjs: a line of a tool's log made fit to be kept in a summary or a record, which
// outlive the log: no escape code or control character (cleanText), no home folder, no
// secret, one line of a bounded length (shownLine). The secret rules are `odin scan`'s
// (secret-rules.mjs); a URL with a user or a password in it is a shape they do not know, and
// is told here, since a rule there would change what `odin scan` finds.
//
// Importable: cleanText, shownLine.

import { homedir } from "node:os";
import { HOME_PATH } from "./home-path.mjs";
import { lineRuleIds } from "./secret-rules.mjs";

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
// A CSI sequence (colours, cursor), an OSC one (titles, links) up to its end, and any other
// two-character escape.
const ESCAPES = new RegExp(
	`${ESC}(?:\\[[0-?]*[ -/]*[@-~]|\\][^${BEL}${ESC}\\n]*(?:${BEL}|${ESC}\\\\)?|[^\\n])`,
	"g",
);
// Control and invisible format characters, but a line end and a tab.
const CONTROLS = /[^\P{C}\r\n\t]/gu;

/** `text` without escape codes and control characters, its line ends and tabs kept. */
export const cleanText = (text) =>
	text.replace(ESCAPES, "").replace(CONTROLS, "");

const URL_LOGIN = /:\/\/(?:[^\s/?#@]+|[^\s/@:]*:[^\s@]*)@/;

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** This user's home folder, each separator `/` or one or two `\`: a name with a space in it
    is more than HOME_PATH reads. */
const OWN_HOME = new RegExp(
	`${homedir()
		.split(/[\\/]+/)
		.filter(Boolean)
		.map(escaped)
		.join("[\\\\/]{1,2}")}(?![\\w-])`,
	"gi",
);

/** `line` on one line of at most `max` characters, a home folder in it as `~`; undefined
    when it looks like a secret. Judged whole, so a cut never hides one. */
export const shownLine = (line, max) => {
	const text = cleanText(line)
		.replace(OWN_HOME, "~")
		.replace(HOME_PATH, "~")
		.replace(/\s+/g, " ")
		.trim();
	if (URL_LOGIN.test(text) || lineRuleIds(text).length > 0) return undefined;
	return text.length > max ? `${text.slice(0, max - 3)}...` : text;
};
