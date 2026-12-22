// map-plan.ts — `odin map plan [<effort>] [--text]`: what can run in parallel on one
// effort map (map-plan-graph.ts). Read only: it writes nothing.
//   The map is the one named, else the only one under docs/maps/; none, or several
//   with none named, is broken (the several listed so one can be named).
//   acceptable  (exit 0) the plan, nothing to look at;
//   uncertain   (exit 0) the map's own notes (map check's), a reason marked unsure, or
//               a config whose run.max_features cannot be used (2 is used, and said);
//   broken      (exit 2) the map is broken, or epic membership closes a loop.
// `data` is { effort, path, max_features, free_slots, start_now, blocked, waves, width, chain, holds_back,
// implied, unsure }; `--text` prints the same as short plain lines instead.

import {
	loadOdinConfig,
	OdinConfigError,
} from "../skills/_shared/odin-config.mjs";
import type { CommandResult } from "./contract.ts";
import type { MapItem } from "./map-file.ts";
import { type Plan, PlanCycle, planOf } from "./map-plan-graph.ts";
import { listEfforts, type MapRead, type Roots, readMap } from "./map-read.ts";

const DEFAULT_MAX_FEATURES = 2;

/** `run.max_features` of the config at `home`, or 2 with the reason it is not used. */
const maxFeaturesOf = (home: string): { value: number; notes: string[] } => {
	try {
		return { value: loadOdinConfig(home).run.max_features, notes: [] };
	} catch (error) {
		if (!(error instanceof OdinConfigError)) throw error;
		return {
			value: DEFAULT_MAX_FEATURES,
			notes: [`${error.message}; max_features ${DEFAULT_MAX_FEATURES} is used`],
		};
	}
};

/** The effort to plan: the one named, else the only map; or why there is none. */
const effortOf = (
	roots: Roots,
	named: string | undefined,
): { effort: string } | { why: string } => {
	if (named !== undefined) return { effort: named };
	const efforts = listEfforts(roots.root);
	const [only] = efforts;
	if (only === undefined) return { why: "no maps under docs/maps/" };
	if (efforts.length > 1)
		return {
			why: `${efforts.length} maps (${efforts.join(", ")}): name the one to plan`,
		};
	return { effort: only };
};

export type PlanData = Plan & {
	readonly effort: string;
	readonly path: string;
	readonly max_features: number;
	readonly free_slots: number;
};

const BUSY = new Set(["doing", "review"]);

/** `max` less the slices and tasks under way (doing or review), never below 0. */
const freeSlotsOf = (items: readonly MapItem[], max: number): number =>
	Math.max(
		0,
		max - items.filter((i) => i.kind !== "epic" && BUSY.has(i.status)).length,
	);

// An id plain enough to print bare; any other is printed as a JSON string, so a
// separator inside it (`->`, `, `, `:`, a bracket) cannot be misread.
const PLAIN_ID = /^[\w./-]+$/;

const shown = (id: string): string =>
	PLAIN_ID.test(id) && !id.includes("->") ? id : JSON.stringify(id);

const list = (ids: readonly string[]): string =>
	ids.length === 0 ? "none" : ids.map(shown).join(", ");

const holdsBackLine = ({ holds_back }: PlanData): string =>
	`holds back: ${holds_back === null ? "none" : `${shown(holds_back.id)} (${holds_back.waiting} waiting)`}`;

/** The plan as short plain lines. */
export const planLines = (data: PlanData, notes: readonly string[]) => [
	`map plan: ${data.effort} (${data.path})`,
	`start now: ${list(data.start_now)} (at most ${data.max_features} features at once, ${data.free_slots} free)`,
	...(data.blocked.length > 0 ? [`blocked: ${list(data.blocked)}`] : []),
	...data.waves.map((wave, at) => `wave ${at + 1}: ${list(wave)}`),
	`width: ${data.width}`,
	`chain: ${data.chain.length === 0 ? "none" : data.chain.map(shown).join(" -> ")}`,
	holdsBackLine(data),
	...data.implied.map(
		(i) =>
			`implied: ${shown(i.item)} depends on ${shown(i.dep)}, already through ${shown(i.via)}`,
	),
	...data.unsure.map(
		(u) => `unsure: ${shown(u.item)} on ${shown(u.dep)}: ${u.reason}`,
	),
	...notes.map((note) => `note: ${note}`),
];

const judged = (
	read: MapRead,
	plan: Plan,
	home: string,
	text: boolean,
): CommandResult => {
	const max = maxFeaturesOf(home);
	const data: PlanData = {
		effort: read.effort,
		path: read.path,
		max_features: max.value,
		free_slots: freeSlotsOf(read.map?.items ?? [], max.value),
		...plan,
	};
	const notes = [...read.notes, ...max.notes];
	const uncertain = notes.length > 0 || plan.unsure.length > 0;
	return {
		status: "ok",
		exitCode: 0,
		verdict: uncertain ? "uncertain" : "acceptable",
		summary: `map plan: ${read.effort}: ${plan.start_now.length} to start now, ${plan.waves.length} wave(s), width ${plan.width}`,
		data,
		diagnostics: notes,
		...(text ? { text: `${planLines(data, notes).join("\n")}\n` } : {}),
	};
};

/** `odin map plan` on the map of `named` (or the only one) under `roots`. */
export const planMap = (
	roots: Roots,
	named: string | undefined,
	text: boolean,
): CommandResult => {
	const chosen = effortOf(roots, named);
	if ("why" in chosen)
		return { status: "broken", summary: `map plan: ${chosen.why}` };
	const read = readMap(roots, chosen.effort);
	if (read.map === null)
		return {
			status: "broken",
			summary: `map plan: map ${chosen.effort} is broken`,
			diagnostics: read.problems,
		};
	try {
		return judged(read, planOf(read.map), roots.home, text);
	} catch (error) {
		if (!(error instanceof PlanCycle)) throw error;
		return {
			status: "broken",
			summary: `map plan: map ${chosen.effort} cannot be planned`,
			diagnostics: [`${read.path}: ${error.message}`],
		};
	}
};
