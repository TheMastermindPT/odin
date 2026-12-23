// night-view.ts: the night of one repository as `odin night` and `odin status` show it:
// whether it is on, until when, and how many actions are postponed
// (skills/_shared/night.mjs). A state file that cannot be read counts as off and a list
// that cannot be read has no count; each is named.
//
// Importable: NightView, NIGHT_PROPERTIES, nightView, nightLines.

import {
	clockOf,
	countPostponed,
	readNight,
} from "../skills/_shared/night.mjs";
import { schema } from "./contract.ts";

export type NightView = {
	readonly state: "on" | "off";
	/** The end (ISO), only while it is on. */
	readonly until: string | null;
	/** Why the state file that is there counts as off. */
	readonly problem: string | null;
	/** How many actions are postponed; null when the list cannot be read. */
	readonly postponed: number | null;
	readonly list_problem: string | null;
};

const TEXT_OR_NULL = schema.oneOf(schema.string(), schema.null());

export const NIGHT_PROPERTIES = {
	state: schema.oneOfValues(["on", "off"]),
	until: TEXT_OR_NULL,
	problem: TEXT_OR_NULL,
	postponed: schema.oneOf(schema.integer(), schema.null()),
	list_problem: TEXT_OR_NULL,
};

const countOf = (
	common: string,
): Pick<NightView, "postponed" | "list_problem"> => {
	try {
		return { postponed: countPostponed(common), list_problem: null };
	} catch (error) {
		return {
			postponed: null,
			list_problem: error instanceof Error ? error.message : String(error),
		};
	}
};

/** The night of the repository whose git common dir is `common`. */
export const nightView = (common: string): NightView => {
	const { on, until, problem } = readNight(common);
	return {
		state: on ? "on" : "off",
		until: until?.toISOString() ?? null,
		problem,
		...countOf(common),
	};
};

const isQuiet = (view: NightView): boolean =>
	view.state === "off" && view.problem === null && view.postponed === 0;

const stateLabel = ({ until, problem }: NightView): string => {
	if (until !== null) return `on until ${clockOf(new Date(until))}`;
	return problem === null ? "off" : `counts as off: ${problem}`;
};

/** The night's line of `odin status`; none when it is off and nothing is postponed. */
export const nightLines = (view: NightView): string[] => {
	if (isQuiet(view)) return [];
	const listLabel =
		view.list_problem === null
			? `${view.postponed} postponed (odin night list)`
			: `its list cannot be read (${view.list_problem})`;
	return [`night: ${stateLabel(view)}, ${listLabel}`];
};
