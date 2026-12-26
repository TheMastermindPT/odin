// night-took.ts: `odin night took --slice <id> --kind <kind> --what <text> --took <text>
// --instead <text>... --why <text> --undo <text> [--rests-above yes|no]`, by which a session of `odin run` says
// what it chose in the night without the developer (night-choices.ts), and `odin night
// choices`, which lists them all. The program adds the time, the branch and the commit.
//
// It is refused while the night is off: by day the developer is asked. Each text is short,
// since all of them stand in one question, and holds no secret.
//
// Importable: TOOK_OPTIONS, tookChoice, choicesText.

import { tokenRuleIds } from "../skills/_shared/secret-rules.mjs";
import { UsageError } from "./contract.ts";
import { oneLine } from "./decision-log.ts";
import {
	addChoice,
	type Choice,
	KINDS,
	type Kind,
	readChoices,
} from "./night-choices.ts";
import { readGit } from "./status-git.ts";
import { readStatus } from "./status-read.ts";
import { branchFeature, namedSlice } from "./status-resolve.ts";

export const TOOK_OPTIONS = {
	slice: { type: "string" },
	kind: { type: "string" },
	what: { type: "string" },
	took: { type: "string" },
	instead: { type: "string", multiple: true },
	why: { type: "string" },
	undo: { type: "string" },
	"rests-above": { type: "string" },
} as const;

type Values = {
	readonly [K in Exclude<keyof typeof TOOK_OPTIONS, "instead">]?:
		| string
		| undefined;
} & { readonly instead?: readonly string[] | undefined };

const MAX = 300;

/** `text` of the option `name` on one line, without a full stop at its end. */
const checked = (name: string, text: string | undefined): string => {
	const line = oneLine(text ?? "").replace(/\.+$/, "");
	if (line === "") throw new UsageError(`--${name} needs a text`);
	if (line.length > MAX)
		throw new UsageError(
			`--${name} has ${line.length} characters, and ${MAX} is the most: it stands in the developer's question`,
		);
	const [secret] = tokenRuleIds(line);
	if (secret !== undefined)
		throw new UsageError(`--${name} holds a secret (${secret}): leave it out`);
	return line;
};

const kindOf = (text: string | undefined): Kind => {
	const kind = KINDS.find((one) => one === text);
	if (kind !== undefined) return kind;
	throw new UsageError(`--kind is one of ${KINDS.join(", ")}`);
};

/** What `--rests-above` says; nothing when it is left out, which counts as yes for a product
    choice (night-choices.ts). */
const restsIn = (
	text: string | undefined,
): { readonly rests_above?: boolean } => {
	if (text === undefined) return {};
	if (text !== "yes" && text !== "no")
		throw new UsageError(`--rests-above is yes or no, not ${text}`);
	return { rests_above: text === "yes" };
};

/** Keeps the choice that `values` tell, made in `cwd`; its number and its slice. */
export const tookChoice = (
	common: string,
	cwd: string,
	values: Values,
): { readonly n: number; readonly slice: string } => {
	const kind = kindOf(values.kind);
	const id = checked("slice", values.slice);
	const instead = values.instead ?? [];
	if (instead.length === 0)
		throw new UsageError("--instead needs what else could have been taken");
	const read = readStatus(cwd);
	const feature = branchFeature(read);
	if ("why" in feature) throw new Error(feature.why);
	// A slice the night is about to design has no file yet.
	const found = namedSlice(feature.ok, id);
	const slice = "ok" in found ? found.ok.id : id;
	const head = readGit(read.repo.root, ["rev-parse", "--verify", "-q", "HEAD"]);
	const n = addChoice(common, {
		kind,
		feature: feature.ok.slug,
		slice,
		what: checked("what", values.what),
		took: checked("took", values.took),
		instead: instead.map((one) => checked("instead", one)),
		why: checked("why", values.why),
		undo: checked("undo", values.undo),
		...restsIn(values["rests-above"]),
		branch: read.repo.facts.branch,
		commit: head.ok ? head.stdout.trim() : null,
	});
	return { n, slice };
};

const RULED = { keep: "kept by you", turn: "turned round by you" } as const;

const lineOf = (choice: Choice): string => {
	const { n, at, kind, feature, slice, what, took, instead, ruling } = choice;
	const state = ruling === null ? "not looked at yet" : RULED[ruling.ruled];
	return `#${n} ${at} ${feature} ${slice}, ${kind}, ${state}: ${what}. Taken: ${took}. Instead of: ${instead.join(" | ")}. Why: ${choice.why}. To undo it: ${choice.undo}`;
};

/** Every choice of the nights, a line each, and whether one could not be read. */
export const choicesText = (
	common: string,
): { readonly lines: readonly string[]; readonly isWhole: boolean } => {
	const { choices, problems } = readChoices(common);
	return {
		lines: [...choices.map(lineOf), ...problems],
		isWhole: problems.length === 0,
	};
};
