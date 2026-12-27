// night-view.ts: the night of one repository as `odin night` and `odin status` show it:
// whether it is on or planned, from when until when, and how many actions and questions
// are postponed (skills/_shared/night.mjs). A state file that cannot be read counts as off
// and a list that cannot be read has no count; each is named.
//
// Importable: NightView, NIGHT_PROPERTIES, nightView, aroundText, nightLines.

import { basename, dirname } from "node:path";
import {
	countPostponed,
	nightAround,
	readNight,
} from "../skills/_shared/night.mjs";
import { clockOf } from "../skills/_shared/night-times.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { schema } from "./contract.ts";

const STATES = ["on", "planned", "off"] as const;

export type NightView = {
	readonly state: (typeof STATES)[number];
	/** The start and the end (ISO), while it is on or planned. */
	readonly from: string | null;
	readonly until: string | null;
	/** Whether sessions of `odin run` may send to a second model in it. */
	readonly cross: boolean;
	/** Why the state file that is there counts as off. */
	readonly problem: string | null;
	/** How many lines the list has; null when it cannot be read. */
	readonly postponed: number | null;
	readonly list_problem: string | null;
	/** In a submodule: the repository around it whose night is on, which counts here too. */
	readonly around: Around | null;
};

type Around = { readonly repository: string; readonly until: string };

const TEXT_OR_NULL = schema.oneOf(schema.string(), schema.null());

export const NIGHT_PROPERTIES = {
	state: schema.oneOfValues(STATES),
	from: TEXT_OR_NULL,
	until: TEXT_OR_NULL,
	cross: schema.boolean(),
	problem: TEXT_OR_NULL,
	postponed: schema.oneOf(schema.integer(), schema.null()),
	list_problem: TEXT_OR_NULL,
	around: schema.oneOf(
		schema.object({ repository: schema.string(), until: schema.string() }),
		schema.null(),
	),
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

const aroundOf = (own: string): Around | null => {
	const { common, on, until } = nightAround(own);
	const end = on ? until : null;
	if (common === own || end === null) return null;
	const folder = basename(common) === ".git" ? dirname(common) : common;
	return { repository: realPosix(folder), until: end.toISOString() };
};

/** The night of the repository whose git common dir is `common`. */
export const nightView = (common: string): NightView => {
	const { on, from, until, cross, problem } = readNight(common);
	const waits = until === null ? "off" : "planned";
	return {
		state: on ? "on" : waits,
		from: from?.toISOString() ?? null,
		until: until?.toISOString() ?? null,
		cross,
		problem,
		...countOf(common),
		around: aroundOf(common),
	};
};

/** What `odin night` says in a submodule while the night around it is on. */
export const aroundText = ({ around }: NightView): string[] =>
	around === null
		? []
		: [
				`The repository around this submodule, ${around.repository}, has its night on until ${clockOf(new Date(around.until))}, which counts here too. Its list is kept there.`,
			];

const isQuiet = (view: NightView): boolean =>
	view.state === "off" && view.problem === null && view.postponed === 0;

const stateLabel = ({ state, from, until, problem }: NightView): string => {
	if (problem !== null) return `counts as off: ${problem}`;
	if (from === null || until === null) return "off";
	const end = `until ${clockOf(new Date(until))}`;
	return state === "on"
		? `on ${end}`
		: `starts at ${clockOf(new Date(from))}, ${end}`;
};

const aroundLines = ({ around }: NightView): string[] =>
	around === null
		? []
		: [
				`night: on until ${clockOf(new Date(around.until))} in the repository around, ${around.repository}`,
			];

/** The night's lines of `odin status`; none when it is off and nothing is postponed. */
export const nightLines = (view: NightView): string[] => {
	if (isQuiet(view)) return aroundLines(view);
	const listLabel =
		view.list_problem === null
			? `${view.postponed} postponed (odin night list)`
			: `its list cannot be read (${view.list_problem})`;
	return [`night: ${stateLabel(view)}, ${listLabel}`, ...aroundLines(view)];
};
