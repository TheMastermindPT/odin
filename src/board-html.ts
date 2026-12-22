// board-html.ts — `odin board`'s HTML page, one self-contained file rendered only from
// the board (board-read.ts): how far the project is (Odin before a moon that fills with
// the finished steps), what waits for the developer (board-waiting.ts), the map's steps
// as Now, Next, Later and Finished (board-steps.ts) or the features or maps
// (board-catalog.ts), and last, folded, every technical fact (board-details.ts). No
// script, no handler, no request: fonts and picture are embedded (board-style.ts), and
// the CSP allows nothing else. Every value goes through board-html-parts.ts `h`, which
// escapes it. The page never refreshes, so it says when it was made (`now`, which a
// test can fix) and gives clock times, never "ago".

import { featureSections, listSection, stepCounts } from "./board-catalog.ts";
import { detailsOf } from "./board-details.ts";
import {
	clock,
	type Html,
	h,
	moon,
	NOTHING,
	named,
	page,
	plural,
	span,
} from "./board-html-parts.ts";
import type { Plan } from "./board-plan.ts";
import type { ListBoard } from "./board-read.ts";
import { type Facts, planOfBoard, stepSections } from "./board-steps.ts";
import { boardCss } from "./board-style.ts";
import type { BoardView, FeaturesView } from "./board-view.ts";
import { waitingOf, waitingSection } from "./board-waiting.ts";
import { looseLines, owedOf, warningsOf } from "./board-warnings.ts";

export type { BoardView } from "./board-view.ts";

/** The top of the page: its name, the one big line, what is left, and the moon. */
type Head = {
	readonly name: string;
	readonly big: string;
	readonly rest: Html;
	readonly lit: number;
};

const finishedOf = (finished: number, total: number): string => {
	const steps = total === 1 ? "step" : "steps";
	if (finished < total) return `${finished} of ${total} ${steps} finished`;
	return total === 1
		? "The one step is finished"
		: `All ${total} steps finished`;
};

const mapHead = (name: string, plan: Plan): Head => {
	const { now, next, later, finished } = plan;
	const total = now.length + next.length + later.length + finished.length;
	if (total === 0)
		return { name, big: "No steps yet", rest: h`This map is empty.`, lit: 0 };
	const blocked = now.filter((i) => i.status === "blocked").length;
	const counts = [
		[now.length - blocked, "started"],
		[blocked, "blocked"],
		[next.length + later.length, "not started"],
	] as const;
	const parts = counts
		.filter(([n]) => n > 0)
		.map(([n, words], i) => h`${i === 0 ? "" : ", "}${span(n)} ${words}`);
	return {
		name,
		big: finishedOf(finished.length, total),
		rest: parts.length === 0 ? NOTHING : h`${parts}.`,
		lit: finished.length / total,
	};
};

const featuresHead = ({ board, plans: { features } }: FeaturesView): Head => {
	const name = "This project";
	if ("status" in board.features) {
		const rest = h`The last part of this page says why.`;
		return { name, big: "The plans could not be read", rest, lit: 0 };
	}
	const { total, finished } = stepCounts(features);
	if (features.length === 0)
		return { name, big: "Nothing planned yet", rest: NOTHING, lit: 0 };
	const rest = h`${plural(features.length, "feature")}, and no map of the whole project yet. Ask for /odin:wayfinder to draw one.`;
	return total === 0
		? { name, big: "No steps written yet", rest, lit: 0 }
		: { name, big: finishedOf(finished, total), rest, lit: finished / total };
};

const listHead = ({ maps }: ListBoard): Head => {
	const broken = maps.filter((m) => m.state === "broken").length;
	const bad =
		broken === 0
			? NOTHING
			: h` <span>${broken}</span> of them ${broken === 1 ? "is" : "are"} broken.`;
	return {
		name: "This project",
		big: `${maps.length} maps to choose from`,
		rest: h`Each map has its own page.${bad}`,
		lit: 0,
	};
};

const bodyOf = (
	view: BoardView,
	facts: Facts,
): { readonly head: Head; readonly main: Html } => {
	switch (view.mode) {
		case "map": {
			const plan = planOfBoard(view);
			const head = mapHead(view.board.map.title, plan);
			return { head, main: stepSections(view, plan, facts) };
		}
		case "features":
			return {
				head: featuresHead(view),
				main: featureSections(view, facts),
			};
		case "map-list":
			return { head: listHead(view.board), main: listSection(view.board) };
	}
};

const header = ({ name, big, rest, lit }: Head, facts: Facts, now: number) => {
	const n = facts.waiting.length;
	const waits =
		n === 0
			? NOTHING
			: h` ${plural(n, "thing")} ${n === 1 ? "waits" : "wait"} for you.`;
	return h`<header><div class="wide"><div class="sky">${moon(lit)}<div class="odin"></div></div>
<h1>${named(name)}</h1>
<p class="when">As it was on ${clock(now)}</p>
<p class="big">${big}</p>
<p class="rest">${rest}${waits}</p></div>
<svg class="hill" viewBox="0 0 1440 46" preserveAspectRatio="none" aria-hidden="true"><path d="M0 24C260 2 520 8 760 22S1240 34 1440 12V46H0Z"/></svg></header>
`;
};

/** The whole page of `view`, a complete HTML document, made at `now`. An `inline` one,
    which an agent hands on, leaves out the fonts and the picture. */
export const renderBoardHtml = (
	view: BoardView,
	now = Date.now(),
	{ inline = false }: { readonly inline?: boolean } = {},
): string => {
	const warnings = warningsOf(view);
	const tellings = [...warnings, ...owedOf(view)];
	const facts = { waiting: waitingOf(view), tellings };
	const { head, main } = bodyOf(view, facts);
	const credit = inline
		? NOTHING
		: h`<footer class="wide"><p>Odin after Arthur Rackham, 1911.</p></footer>
`;
	const body = h`${header(head, facts, now)}<main class="wide">
${waitingSection(view, facts.waiting, now)}${looseLines(view, tellings)}${main}${detailsOf(view, warnings)}</main>
${credit}`;
	return page(`${head.name}: ${head.big}`, boardCss(inline), body);
};
