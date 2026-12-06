// glossary.ts — `odin glossary`: the repository's optional GLOSSARY.md (at the git top
// level of the cwd) as the architectural review reads it, through the very reader `odin
// packet` uses (packet-glossary.ts), so the two can never disagree. An action command
// (no verdict): exit 0 ok, exit 2 broken with data null.
//
//   data.status  none   no GLOSSARY.md: text null, no diagnostic (zero-config)
//                empty  a GLOSSARY.md with nothing but blank lines: text "", and the
//                       `GLOSSARY.md is empty` diagnostic
//                built  the shown text (headings moved down, capped, a fence left open
//                       closed) and its size fields; the truncation and unclosed-fence
//                       notes are diagnostics
// A link to a missing file, a folder, a file that cannot be read, or a cwd outside a
// repository is broken, never `none` (degrade-distinguishes-broken).

import { parseCall, requirePositionals } from "./args.ts";
import { type Command, type CommandResult, schema } from "./contract.ts";
import { gitTop } from "./git.ts";
import {
	GLOSSARY_EMPTY,
	GLOSSARY_FIELDS,
	glossaryNotes,
	glossaryText,
	readGlossary,
} from "./packet-glossary.ts";

const USAGE = "odin glossary";

const DATA_SCHEMA = schema.oneOf(
	schema.object({ status: schema.constant("none"), text: schema.null() }),
	schema.object({
		status: schema.constant("empty"),
		text: schema.constant(""),
	}),
	schema.object({
		status: schema.constant("built"),
		text: schema.string(),
		...GLOSSARY_FIELDS,
	}),
);

const ok = (
	summary: string,
	data: Record<string, unknown>,
	diagnostics: readonly string[],
): CommandResult => ({
	status: "ok",
	exitCode: 0,
	summary,
	data,
	diagnostics: [...diagnostics],
});

const run = (args: readonly string[], cwd: string): CommandResult => {
	requirePositionals(parseCall(args, {}).positionals, 0, "nothing");
	const glossary = readGlossary(gitTop(cwd));
	if (glossary === null)
		return ok(
			"glossary: none (no GLOSSARY.md)",
			{ status: "none", text: null },
			[],
		);
	const text = glossaryText(glossary);
	const notes = glossaryNotes(glossary);
	if (text === "")
		return ok("glossary: empty", { status: "empty", text: "" }, [
			...notes,
			GLOSSARY_EMPTY,
		]);
	const { data } = glossary;
	const cut = data.truncated ? `, truncated: ${data.truncated}` : "";
	return ok(
		`glossary: built (${data.kept_lines} lines${cut})`,
		{ status: "built", text, ...data },
		notes,
	);
};

export const glossaryCommand: Command = {
	name: "glossary",
	summary:
		"Show the repository's optional GLOSSARY.md as a reviewer reads it: none, empty, or built (capped text and size); broken when it is there but no readable file.",
	usage: USAGE,
	judges: false,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
