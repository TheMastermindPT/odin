// next-scope.ts: the scope `odin next` answers for (odin-next-v1), the current branch
// only: the feature naming it (`--feature` picks among several, never another branch's;
// next-walk.ts walks it), else the one flat design in `.odin/artifacts/designs/` whose
// `branch:` is it, else the discover, research and solutions briefs on it; `--brief`
// names a design or stage brief. Several at one level is an Unsure naming the flag. A
// finished feature on the integration branch is left out and told (next-finished.ts); with
// no other feature there, a design or brief found after it is a person's step, since it
// may be as old. An open developer question in this worktree comes before any step.
//
// A flat design: its approval stop in status's words, then its one contract built from
// the integration base to HEAD and each fix round's on the commit before the fix, judged
// like a slice's (slice-gate.ts designGate); a flat brief's acceptance is
// prose, so after its gates the reviews and reports decide (next-state.ts postBuild).
// The stage briefs: research unfinished is resumed; a solutions brief, else a complete
// research brief, owes a design (or, `lane: fast` research, the build); a discover brief
// unfinished is the developer's interview, complete it owes research; nothing is start.
// Explore is never named: only a person picks it.
//
// Importable: nextOf, Outcome, PICK_FEATURE.

import type { OpenAsk } from "../skills/_shared/asks.mjs";
import { DETACHED } from "../skills/_shared/cycles.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { suiteStop } from "./hand-merge.ts";
import { tellMutation } from "./mutation-owed.ts";
import { openFeatures } from "./next-finished.ts";
import {
	buildOwed,
	type Call,
	firstBase,
	noCommitPast,
	type Placed,
	placed,
	statusStop,
	type Where,
} from "./next-parts.ts";
import type { Lane, NextReads } from "./next-read.ts";
import { postBuild, type Step, step, Unsure, unsure } from "./next-state.ts";
import { statusNext } from "./next-step.ts";
import { featureOutcome } from "./next-walk.ts";
import { designGate, type SliceGate } from "./slice-gate.ts";
import {
	approvalOf,
	approvalState,
	type FeatureView,
} from "./status-artifacts.ts";
import { agoText, waitingOn } from "./status-waiting.ts";
import { coveredWork, targetMerges, targetMergesIn } from "./target-merge.ts";

export type Outcome = Placed & {
	readonly context: string;
	/** One line for each finished feature that was left out. */
	readonly leftOut: readonly string[];
};

/** A flat design's own approval stop, in status's words. */
const designApproval = (r: NextReads, file: string): Step | null => {
	const { approval } = approvalOf(r.abs(file));
	const state = approvalState(approval);
	if (state === "unknown" || state === "broken")
		throw new Unsure(
			`${file}: ${approval}`,
			statusNext({ action: "reconcile", target: file, reason: approval }),
		);
	if (state !== "reopens" && state !== "none") return null;
	const status = r.docAt(file)?.fm.status ?? "no status";
	return statusStop(r, null, [
		{ kind: "designs", file, title: null, status, approval },
	]);
};

/** `id` when it is one of the design's Test Contracts, else an Unsure naming them. */
const namedContract = (r: NextReads, file: string, id: string): string => {
	const ids = r.contractsOf(r.abs(file));
	if (ids.includes(id)) return id;
	throw unsure(
		`${r.open(file)} has no Test Contract ${id}: it has ${ids.join(", ") || "none"}`,
		`pass --slice <id> of one of ${r.open(file)}'s contracts`,
	);
};

/** The flat design's contract the answer is about: `--slice` when it names one of its
    Test Contracts (else an Unsure), else the only one that is no fix round. */
const designContract = (gate: SliceGate, file: string, call: Call): string => {
	const { r } = gate;
	if (call.slice !== undefined) return namedContract(r, file, call.slice);
	const [first, ...more] = gate.own({ file });
	if (first !== undefined && more.length === 0) return first.id;
	throw unsure(
		`cannot tell the contract of ${r.open(file)}: one ### Test Contract, or pass --slice <id>`,
		"pass --slice <contract id>",
	);
};

const headOf = (r: NextReads): string => {
	if (r.head !== null) return r.head;
	throw unsure("HEAD names no commit", "commit the design's work first");
};

const designOutcome = (r: NextReads, file: string, call: Call): Placed => {
	const shown = r.open(file);
	const gate = designGate(r, file);
	const stop = designApproval(r, file) ?? suiteStop(gate);
	if (stop !== null)
		return {
			step: stop,
			where: placed({ scope: "design", slice_file: shown }),
		};
	const named = designContract(gate, file, call);
	const doc = r.docAt(file);
	const tip = headOf(r);
	const merged = targetMerges(r.root, tip);
	const head = merged?.work ?? tip;
	const work = gate.firstWork({ file }, head, named);
	const base = firstBase(r, head, work);
	const where = (lane: Lane, contract = named): Where =>
		placed(
			{ scope: "design", contract, slice: contract, slice_file: shown },
			lane,
		);
	if (r.isUnbuilt({ base, candidate: head }))
		return {
			where: where(r.laneOf(doc, doc, null)),
			step: buildOwed(shown, noCommitPast(r.branch, base, work.preflight())),
		};
	const lane = r.laneOf(doc, doc, { base, candidate: head });
	// Whichever contract is named, the fix rounds since the base are judged with it.
	const owed = gate.owing(0, head, named);
	if (owed !== null)
		return { where: where(lane, owed.built.contract), step: owed.step };
	const end = {
		kind: "design",
		doc: shown,
		folder: shown,
		base: gate.seenFirst(base, head),
		head: tip,
		merged,
		covered: coveredWork(r.root, tip),
		merges: targetMergesIn(r.root, { base, tip }),
		fast: lane.fast,
		toAccept: [],
		later: null,
	} as const;
	const after = postBuild(r.chainLook, end);
	tellMutation(r, { doc: shown, base, head: tip }, after);
	return { where: where(lane), step: after };
};

type Brief = {
	readonly kind: string;
	readonly file: string;
	readonly status: string;
	readonly fast: boolean;
};

const STAGE_KINDS = ["discover", "research", "solutions"] as const;

const briefsOn = (r: NextReads, only: string | null): Brief[] =>
	STAGE_KINDS.flatMap((kind) =>
		r.markdownIn(`.odin/artifacts/${kind}`).flatMap((file) => {
			const doc = r.docAt(file);
			const picked =
				only === null ? doc?.fm.branch === r.branch : file === only;
			if (!picked) return [];
			const status = doc?.fm.status ?? "no status";
			return [
				{ kind, file: r.open(file), status, fast: doc?.fm.lane === "fast" },
			];
		}),
	);

const one = (briefs: readonly Brief[], kind: string): Brief | null => {
	const found = briefs.filter((b) => b.kind === kind);
	if (found.length > 1)
		throw unsure(
			`${found.length} ${kind} briefs name the branch: ${found.map((b) => b.file).join(", ")}`,
			"pass --brief <path>",
		);
	return found[0] ?? null;
};

/** The step a research or solutions brief owes, or null with neither. */
const designStep = (
	research: Brief | null,
	solutions: Brief | null,
): Step | null => {
	if (research !== null && research.status !== "complete")
		return step({
			state: "brief-unfinished",
			stage: "research",
			next: `/odin:research ${research.file}`,
			reason: `${research.file} is ${research.status}`,
			gate: null,
		});
	const from = solutions ?? research;
	if (from === null) return null;
	const fast = solutions === null && from.fast;
	return step({
		state: "design-owed",
		stage: fast ? "implement" : "design",
		next: `${fast ? "/odin:implement" : "/odin:design"} ${from.file}`,
		reason: `${from.file} is done and no feature or design names the branch`,
		gate: null,
	});
};

const discoverStep = (discover: Brief | null): Step => {
	if (discover === null)
		return step({
			state: "start",
			stage: "start",
			next: "none (the developer names the work: /odin:discover)",
			reason: "nothing on this branch is in progress",
			gate: null,
		});
	if (discover.status !== "complete")
		return step({
			state: "brief-unfinished",
			stage: "discover",
			next: `none (finish the interview in ${discover.file})`,
			reason: "discover is an interview with the developer",
			gate: null,
		});
	return step({
		state: "research-owed",
		stage: "research",
		next: `/odin:research ${discover.file}`,
		reason: `${discover.file} is complete and no research names the branch`,
		gate: null,
	});
};

const briefStep = (briefs: readonly Brief[]): Step =>
	designStep(one(briefs, "research"), one(briefs, "solutions")) ??
	discoverStep(one(briefs, "discover"));

/** The flat designs whose `branch:` is the branch, or `only`. */
const designsOn = (r: NextReads, only: string | null): string[] =>
	r
		.markdownIn(".odin/artifacts/designs")
		.filter((file) =>
			only === null ? r.docAt(file)?.fm.branch === r.branch : file === only,
		);

/** `path` as a home-relative name with `/`. */
const homeFile = (r: NextReads, path: string): string => {
	const plain = path.replaceAll("\\", "/");
	const abs = realPosix(r.abs(plain));
	const home = realPosix(r.home);
	return abs.startsWith(`${home}/`) ? abs.slice(home.length + 1) : plain;
};

/** What to do when several features name the branch. */
export const PICK_FEATURE = "pass --feature <slug>";

/** The feature the call is about, or null for none on the branch. */
const featureOf = (
	r: NextReads,
	call: Call,
	named: readonly FeatureView[],
): FeatureView | null => {
	if (call.feature === undefined) {
		if (named.length <= 1) return named[0] ?? null;
		const slugs = named.map((f) => f.slug).sort();
		throw unsure(
			`${named.length} features name branch ${r.branch}: ${slugs.join(", ")}`,
			PICK_FEATURE,
		);
	}
	const found = named.find((f) => f.slug === call.feature);
	if (found !== undefined) return found;
	throw unsure(
		`feature ${call.feature} does not name branch ${r.branch}`,
		`pass --feature <slug> of a feature on ${r.branch}`,
	);
};

type Scoped = Placed & { readonly why: string };
type Candidates = ReturnType<typeof openFeatures>;

const briefsOutcome = (r: NextReads, brief: string | null): Scoped => {
	const briefs = briefsOn(r, brief);
	if (brief !== null && briefs.length === 0)
		throw unsure(
			`${brief} is no design or stage brief`,
			"pass --brief <path> of a design, discover, research or solutions brief",
		);
	const research = briefs.filter((b) => b.kind === "research");
	const lane: Lane = {
		fast: research.some((b) => b.fast),
		from: research.map((b) => `research lane: ${b.fast ? "fast" : "normal"}`),
	};
	const scope = briefs.length === 0 ? "none" : "briefs";
	const why = `the briefs on branch ${r.branch}`;
	return { step: briefStep(briefs), where: placed({ scope }, lane), why };
};

const designOrBriefs = (
	r: NextReads,
	call: Call,
	brief: string | null,
): Scoped => {
	const designs = designsOn(r, brief);
	if (designs.length > 1)
		throw unsure(
			`${designs.length} flat designs name branch ${r.branch}: ${designs.join(", ")}`,
			"pass --brief <path>",
		);
	const [design] = designs;
	if (design === undefined) return briefsOutcome(r, brief);
	return { ...designOutcome(r, design, call), why: `design ${design}` };
};

/** A person's step for the flat designs and briefs on the branch when a finished feature
    was left out: nothing tells whether they are new work or belong to what is finished
    too. Null when there are none. */
const newOrOld = (r: NextReads): Scoped | null => {
	const designs = designsOn(r, null).map((file) => r.open(file));
	const files = [...designs, ...briefsOn(r, null).map((b) => b.file)];
	const [file] = files;
	if (file === undefined) return null;
	const go =
		files.length === 1
			? `whether ${file} is new work: if it is, go on with odin next --brief ${file}`
			: `whether ${files.join(" or ")} is new work: if one is, go on with odin next --brief <path>`;
	return {
		step: step({
			state: "new-or-old-work",
			stage: "start",
			next: `none (the developer says ${go})`,
			reason: `a finished feature was left out, and nothing says whether ${files.join(", ")} on branch ${r.branch} is new work or finished too`,
			gate: null,
		}),
		where: placed({ scope: designs.length > 0 ? "design" : "briefs" }),
		why: `the designs and briefs on branch ${r.branch}`,
	};
};

const scopedStep = (
	r: NextReads,
	call: Call,
	{ open, leftOut }: Candidates,
): Scoped => {
	if (call.brief !== undefined)
		return designOrBriefs(r, call, homeFile(r, call.brief));
	const feature = featureOf(r, call, open);
	if (feature === null)
		return (
			(leftOut.length > 0 ? newOrOld(r) : null) ?? designOrBriefs(r, call, null)
		);
	const why = `feature ${feature.slug} (it names branch ${r.branch})`;
	return { ...featureOutcome(r, feature, call), why };
};

/** Why the ask markers cannot be told, or null when they can. */
const unreadAsk = (asked: ReturnType<typeof waitingOn>): string | null => {
	const [unread] = asked.diagnostics;
	if (unread !== undefined) return unread;
	const { waiting } = asked;
	return asked.isAsk && "reason" in waiting ? waiting.reason : null;
};

const askerOf = ({ session, agent }: OpenAsk): string => {
	const of =
		session === null
			? "a session its marker does not name"
			: `session ${session}`;
	return agent === null ? of : `subagent ${agent} of ${of}`;
};

const ageOf = ({ at }: OpenAsk): string => agoText(new Date(at).toISOString());

type IsPassed = (ask: OpenAsk) => boolean;

/** The open question of this worktree that is not `isPassed`, or null; what cannot be
    read is an Unsure. */
const questionOpen = (r: NextReads, isPassed: IsPassed): Step | null => {
	const asked = waitingOn({
		worktree: realPosix(r.root),
		branch: r.branch,
		commonDir: r.commonDir,
		handoff: { status: "none" },
		next: null,
	});
	const unread = unreadAsk(asked);
	if (unread !== null)
		throw unsure(
			`cannot tell whether a question is open: ${unread}`,
			"a person settles the ask markers, then runs odin next again",
		);
	const asks = asked.asks.filter((ask) => !isPassed(ask));
	const [newest] = asks;
	if (newest === undefined) return null;
	const who = askerOf(newest);
	return step({
		state: "question-open",
		stage: "implement",
		next: `none (answer the open question of ${who} in ${r.root})`,
		reason: `${who} asked a question ${ageOf(newest)} and nothing shows it ended; if that ${newest.agent === null ? "session" : "subagent"} is gone, delete its marker ${newest.marker}`,
		gate: {
			name: "question",
			state: "awaiting",
			evidence: asks.map(
				(ask) => `${ask.marker}: ${askerOf(ask)}, asked ${ageOf(ask)}`,
			),
		},
	});
};

/** The features the call chooses from, and what was left out (next-finished.ts). A
    call that names a feature, slice or brief reads what it names, finished or not. */
const candidatesOf = (r: NextReads, call: Call): Candidates => {
	const named = r.read.picked.onBranch;
	const isNamed = [call.feature, call.slice, call.brief].some(
		(value) => value !== undefined,
	);
	return isNamed ? { open: named, leftOut: [] } : openFeatures(r, named);
};

/** The one next step for the call, from what was read; an open question that `isPassed`
    does not come before it. What was left out is told with the step, and with what could
    not be told. */
export const nextOf = (
	r: NextReads,
	call: Call,
	isPassed: IsPassed,
): Outcome => {
	if (r.branch === DETACHED)
		throw unsure("HEAD is detached", "check out the feature's branch");
	const candidates = candidatesOf(r, call);
	const { leftOut } = candidates;
	try {
		const scoped = scopedStep(r, call, candidates);
		return {
			where: scoped.where,
			step: questionOpen(r, isPassed) ?? scoped.step,
			context: `scope ${scoped.why}`,
			leftOut,
		};
	} catch (error) {
		if (!(error instanceof Unsure)) throw error;
		throw new Unsure(error.message, error.next, [...error.detail, ...leftOut]);
	}
};
