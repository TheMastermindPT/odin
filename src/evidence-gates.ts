// evidence-gates.ts — the machine gates of the Evidence Card, each folded into one state
// (evidence-types.ts):
//   preflight    per matched slice, runPreflight at (slice base, slice candidate), and
//                again through head (a later commit that lost or touched an earlier
//                slice's test, or left a finding the candidate did not have, such as
//                the slice's own test deleted or changed: failed). A slice file with no
//                one contract id is broken before it can be unmatched (not run);
//                clean -> passed, partial ->
//                uncertain, findings -> failed, a throw -> broken. Every preflight
//                runs in one detached worktree at the range head (cross-worktree.ts,
//                removed after), never the working tree; one that cannot be made
//                breaks each matched slice.
//   reprove-red  only with --reprove: every `data.reprove` and `data.reprove_pin` line
//                of each slice's preflight, run by `odin reprove-red`'s own command; a
//                broken preflight (the gate's, or a slice's) breaks it, an unmatched
//                slice or unchecked lines leave it uncertain: never passed.
//   scan         `odin scan --range mergeBase..head`, by its verdict.
//   lane         the range's lane (lane.mjs's classifier): passed, the lane as detail;
//                a lane config that cannot be used (`.odin-lanes.json`) is broken.
//   checks       `--checks-passed`: true -> passed, false -> failed, absent -> not run.
//   ratchets     only when `.odin/config.json` configures ratchets at either end: each
//                counted at the range head and judged by the merge-base's config and
//                `.odin/ratchets.json`, a raise with a reason honoured
//                (evidence-ratchets.ts): above it -> failed, not baselined -> not run,
//                not fully counted -> uncertain, else passed. What the range changed in
//                that policy is the policy gate's, never this one's.
//   migrations   only when the range changes a migration: `odin migrations`' verdict
//                at the stricter of the merge-base's and the head's maturity
//                (migrations.ts, policy-at.ts): changes-required -> failed, uncertain ->
//                uncertain, else passed; below production it passes, its findings kept
//                as information in the detail. A lowered maturity is the policy gate's.
//   policy       only when the range changes policy (evidence-policy.ts): every change
//                listed in the detail, the state the worst of them. An unreasoned raise
//                or a removed baseline entry -> failed; a reasoned raise, a ratchet
//                removed or redefined, a lowered maturity -> uncertain; a raised
//                maturity alone -> passed. A config or baseline that cannot be used at
//                either end -> broken.

import {
	classifyLane,
	isLaneExcluded,
	loadLaneThresholds,
} from "../skills/_shared/lane.mjs";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import {
	type PreflightResult,
	runPreflight,
} from "../skills/_shared/slice-preflight.mjs";
import type { Command } from "./contract.ts";
import { closeRun, openRun } from "./cross-worktree.ts";
import { policyChanges } from "./evidence-policy.ts";
import type { Range } from "./evidence-range.ts";
import { rangeRatchets } from "./evidence-ratchets.ts";
import type { Matched, SliceMatch, Slices } from "./evidence-slices.ts";
import {
	type Gate,
	labelOf,
	messageOf,
	type Outcome,
	outcome,
	PASSED,
	worstOf,
} from "./evidence-types.ts";
import {
	migrationInfo,
	migrationReport,
	migrationVerdict,
	migrationWhy,
} from "./migrations.ts";
import { maturityAt } from "./policy-at.ts";
import { rose } from "./ratchet.ts";
import type { RatchetRow } from "./ratchet-count.ts";
import { reproveRedCommand } from "./reprove-red.ts";
import { scanCommand } from "./scan.ts";

/** One slice's proof on the card. */
export type SliceProof = {
	readonly file: string;
	readonly id: string | null;
	readonly base: string | null;
	readonly candidate: string | null;
	readonly commits: readonly string[];
	readonly preflight: string;
	readonly outcome: Outcome;
	/** The preflight's reprove-red calls (red, then refactor pins); empty unless run. */
	readonly calls: readonly string[];
	/** True when its preflight was broken or left lines unchecked. */
	readonly doubtful: boolean;
};

const VERDICT_STATE = {
	acceptable: "passed",
	uncertain: "uncertain",
	"changes-required": "failed",
} as const;

const PREFLIGHT_STATE = {
	clean: "passed",
	partial: "uncertain",
	findings: "failed",
} as const;

const gateOf = (
	name: string,
	o: Outcome,
	detail: string | null = null,
): Gate => ({
	name,
	...o,
	detail,
});

/** The folder the slice preflights read files from: a detached worktree at the range
    head, so they never read the working tree. */
type Snapshot = { readonly cwd: string } | { readonly broken: string };

/** `use` run on a snapshot of the range head (or why none could be made), and the
    snapshot's cleanup diagnostics; the snapshot is removed after `use`. */
const atHeadSnapshot = <T>(
	range: Range,
	use: (snapshot: Snapshot) => T,
): { readonly value: T; readonly notes: string[] } => {
	let opened: ReturnType<typeof openRun>;
	try {
		opened = openRun(range.root, range.head, "evidence");
	} catch (error) {
		const broken = `cannot snapshot head: ${messageOf(error)}`;
		return { value: use({ broken }), notes: [] };
	}
	const notes = [...opened.diagnostics];
	try {
		return { value: use({ cwd: opened.run.wt }), notes };
	} finally {
		notes.push(...closeRun(range.root, opened.run));
	}
};

/** What a later commit of the range did to the proofs a slice's commits left intact at
    its candidate, as one outcome: an earlier slice's proof altered, or a finding the
    candidate did not have (the slice's own test deleted or changed), fails it. */
const throughHead = (
	range: Range,
	m: Matched,
	at: {
		readonly slice: string;
		readonly cwd: string;
		readonly candidate: PreflightResult;
	},
): Outcome => {
	if (m.candidate === range.head) return PASSED;
	const later = runPreflight({
		artifact: m.slice.file,
		slice: at.slice,
		base: m.base,
		candidate: range.head,
		cwd: at.cwd,
	});
	const altered = later.earlierProofs.filter(
		(p) => p.state === "lost" || !p.acknowledged,
	);
	const known = new Set(at.candidate.findings);
	const added = later.findings.filter((f) => !known.has(f)).length;
	const failing = (n: number, what: string): Outcome[] =>
		n > 0 ? [outcome("failed", `${n} ${what} through head`)] : [];
	const touched =
		later.earlierProofs.length > 0
			? [outcome("uncertain", "earlier proofs touched through head")]
			: [];
	const read = new Set(at.candidate.unchecked);
	const unread = later.unchecked.some((line) => !read.has(line))
		? [outcome("uncertain", "tests that cannot be told through head")]
		: [];
	const settled =
		later.ownSettled > 0
			? [outcome("uncertain", "own tests renamed or retired through head")]
			: [];
	return worstOf(
		[
			...failing(altered.length, "earlier proof(s) altered"),
			...failing(added, "new preflight finding(s)"),
			...touched,
			...unread,
			...settled,
		],
		PASSED,
	);
};

const preflightOutcome = (result: PreflightResult): Outcome => {
	const state = PREFLIGHT_STATE[result.outcome];
	if (state === "passed") return PASSED;
	const why =
		state === "failed"
			? `${result.findings.length} finding(s)`
			: `${result.unchecked.length + result.earlierProofs.length + result.ownSettled} line(s) to check by hand`;
	return outcome(state, why);
};

type Proven = Pick<SliceProof, "outcome" | "preflight" | "calls" | "doubtful">;

/** A proof that never ran a preflight: doubtful, with no reprove calls. */
const unproven = (o: Outcome): Proven => ({
	...proofOutcome(o),
	calls: [],
	doubtful: true,
});

/** The matched slice `id`'s preflight on the head snapshot, and through head. */
const proven = (
	range: Range,
	match: Matched,
	{ id, snapshot }: { readonly id: string; readonly snapshot: Snapshot },
): Proven => {
	try {
		if ("broken" in snapshot) throw new Error(snapshot.broken);
		const { cwd } = snapshot;
		const result = runPreflight({
			artifact: match.slice.file,
			slice: id,
			base: match.base,
			candidate: match.candidate,
			cwd,
			// The lines run in range.root (runReproveLine), whose gitignored
			// installs the head snapshot lacks.
			runnerRoot: range.root,
		});
		const folded = worstOf(
			[
				preflightOutcome(result),
				throughHead(range, match, { slice: id, cwd, candidate: result }),
			],
			PASSED,
		);
		return {
			...proofOutcome(folded),
			calls: [...result.reprove, ...result.reprovePin],
			doubtful: result.unchecked.length > 0,
		};
	} catch (error) {
		return unproven(outcome("broken", messageOf(error)));
	}
};

const provenOf = (
	range: Range,
	match: SliceMatch,
	snapshot: Snapshot,
): Proven => {
	// An unreadable slice file is broken before it can be unmatched.
	const { id, idProblem } = match.slice;
	if (id === null)
		return unproven(outcome("broken", idProblem ?? "no slice id"));
	if (!match.matched) return unproven(match.outcome);
	return proven(range, match, { id, snapshot });
};

const proofOf = (
	range: Range,
	match: SliceMatch,
	snapshot: Snapshot,
): SliceProof => ({
	file: match.slice.file,
	id: match.slice.id,
	base: match.matched ? match.base : null,
	candidate: match.matched ? match.candidate : null,
	commits: match.matched ? match.commits.map((c) => c.short) : [],
	...provenOf(range, match, snapshot),
});

const proofOutcome = (o: Outcome) => ({ outcome: o, preflight: labelOf(o) });

const countsDetail = (proofs: readonly SliceProof[]): string =>
	`${proofs.filter((p) => p.outcome.state === "passed").length}/${proofs.length} slice(s) passed`;

/** The preflight gate, each slice's proof, and the head snapshot's diagnostics. */
export const preflightGate = (
	range: Range,
	slices: Slices | { readonly broken: string },
): { gate: Gate; proofs: SliceProof[]; notes: string[] } => {
	if ("broken" in slices)
		return {
			gate: gateOf("preflight", outcome("broken", slices.broken)),
			proofs: [],
			notes: [],
		};
	if ("notRun" in slices)
		return {
			gate: gateOf("preflight", outcome("not run", slices.notRun)),
			proofs: [],
			notes: [],
		};
	const { matches } = slices;
	const prove = (snapshot: Snapshot) =>
		matches.map((m) => proofOf(range, m, snapshot));
	// An unmatched slice never reads the snapshot: none is made when no slice matched.
	const { value: proofs, notes } = matches.some((m) => m.matched)
		? atHeadSnapshot(range, prove)
		: { value: prove({ broken: "no matched slice" }), notes: [] };
	const folded = worstOf(
		proofs.map((p) => p.outcome),
		outcome("not run", "no slice files"),
	);
	return {
		gate: gateOf("preflight", folded, countsDetail(proofs)),
		proofs,
		notes,
	};
};

/** One reprove-red call's outcome, through `odin reprove-red`'s own command. */
export type ReproveRunner = (line: string) => Outcome;

export const runReproveLine =
	(cwd: string): ReproveRunner =>
	(line) =>
		commandOutcome(reproveRedCommand, shellWords(line), cwd);

/** A judging command's result as an outcome: its verdict, or broken with its summary. */
const commandOutcome = (
	command: Command,
	args: readonly string[],
	cwd: string,
): Outcome => {
	try {
		const result = command.run(args, { cwd });
		if (result.status === "broken") return outcome("broken", result.summary);
		const state = VERDICT_STATE[result.verdict ?? "uncertain"];
		return state === "passed" ? PASSED : outcome(state, result.summary);
	} catch (error) {
		return outcome("broken", messageOf(error));
	}
};

const NOT_ASKED = "pass --reprove, or see CI";

/** Why the slices' proofs keep the gate from passing: a broken slice preflight breaks
    it; an unmatched slice or unchecked lines leave it uncertain. */
const doubtOf = (proofs: readonly SliceProof[]): Outcome[] => {
	if (proofs.some((p) => p.outcome.state === "broken"))
		return [outcome("broken", "a slice preflight was broken")];
	if (proofs.some((p) => p.doubtful))
		return [
			outcome(
				"uncertain",
				"a slice was unmatched or its preflight left lines unchecked",
			),
		];
	return [];
};

/** The reprove-red gate over the slices' proofs. */
export const reproveGate = (
	preflight: Gate,
	proofs: readonly SliceProof[],
	enabled: boolean,
	run: ReproveRunner,
): Gate => {
	if (!enabled) return gateOf("reprove-red", outcome("not run", NOT_ASKED));
	if (proofs.length === 0)
		return gateOf(
			"reprove-red",
			preflight.state === "broken"
				? outcome("broken", preflight.why)
				: outcome("not run", preflight.why ?? "no slices"),
		);
	const calls = proofs.flatMap((p) => p.calls);
	const ran = calls.map(run);
	const folded = worstOf(
		[...ran, ...doubtOf(proofs)],
		outcome("not run", "no reprove lines in the matched slices"),
	);
	return gateOf("reprove-red", folded, `${calls.length} call(s)`);
};

export const scanGate = (range: Range): Gate =>
	gateOf(
		"scan",
		commandOutcome(
			scanCommand,
			["--range", `${range.mergeBase}..${range.head}`],
			range.root,
		),
	);

export const laneGate = (range: Range, slices: number): Gate => {
	try {
		const files = range.files.filter((f) => !isLaneExcluded(f.path));
		const thresholds = loadLaneThresholds(range.root);
		const { lane, diagnostics } = classifyLane(
			{ files, ...(slices > 0 ? { slices } : {}) },
			thresholds,
		);
		// The lane config that cannot be used says so in its `broken config:` line.
		const broken = diagnostics.find((d) => d.startsWith("broken config:"));
		if (thresholds.broken !== undefined)
			return gateOf(
				"lane",
				outcome("broken", broken ?? thresholds.broken),
				`lane: ${lane}`,
			);
		return gateOf("lane", PASSED, `lane: ${lane}`);
	} catch (error) {
		return gateOf("lane", outcome("broken", messageOf(error)));
	}
};

/** One ratchet's outcome on the card. */
const ratchetOutcome = (row: RatchetRow): Outcome => {
	if (row.state === "failed") return outcome("failed", rose(row));
	if (row.state === "not baselined")
		return outcome("not run", `not baselined: ${row.id}`);
	if (row.state === "uncertain")
		return outcome(
			"uncertain",
			row.uncounted === null
				? `not fully counted: ${row.id}`
				: `not counted: ${row.id}: ${row.uncounted}`,
		);
	return PASSED;
};

/** The ratchets gate, or null when neither end of the range configures any: each
    ratchet counted at the range head and judged by the merge-base's policy, what the
    range changed in that policy a finding of its own (evidence-ratchets.ts). The
    count's notes (a slow rule run) follow the count in the detail. The rule run is
    timed by `now` when given. */
export const ratchetGate = (range: Range, now?: () => number): Gate | null => {
	try {
		const counted = rangeRatchets(range, now);
		if (counted === null) return null;
		const { rows, notes } = counted;
		return gateOf(
			"ratchets",
			worstOf(rows.map(ratchetOutcome), PASSED),
			[`${rows.length} ratchet(s)`, ...notes].join("; "),
		);
	} catch (error) {
		return gateOf("ratchets", outcome("broken", messageOf(error)));
	}
};

/** The migrations gate, or null when the range changes no migration: `odin
    migrations`' own report and verdict at the stricter maturity (migrations.ts). */
export const migrationsGate = (range: Range): Gate | null => {
	try {
		const { maturity } = maturityAt(range.root, range);
		const report = migrationReport({
			root: range.root,
			from: range.mergeBase,
			to: range.head,
		});
		if (report.changed === 0) return null;
		const state = VERDICT_STATE[migrationVerdict(report, maturity)];
		const judged =
			state === "passed" ? PASSED : outcome(state, migrationWhy(report));
		// A passed gate still says what it found (below production, information).
		const info = state === "passed" ? migrationInfo(report) : null;
		const detail = [
			`${report.changed} migration(s), maturity ${maturity}`,
			...(info === null ? [] : [info]),
		].join("; ");
		return gateOf("migrations", judged, detail);
	} catch (error) {
		return gateOf("migrations", outcome("broken", messageOf(error)));
	}
};

/** The policy gate, or null when the range changes no policy: every change listed in
    its detail, its state the worst of them (evidence-policy.ts). */
export const policyGate = (range: Range): Gate | null => {
	try {
		const changes = policyChanges(range);
		if (changes.length === 0) return null;
		const worst = worstOf(changes, PASSED);
		return gateOf(
			"policy",
			worst.state === "passed" ? PASSED : worst,
			changes.map((change) => change.why).join("; "),
		);
	} catch (error) {
		return gateOf("policy", outcome("broken", messageOf(error)));
	}
};

export const checksGate = (passed: boolean | undefined): Gate => {
	if (passed === undefined) return gateOf("checks", outcome("not run", "CI"));
	return gateOf("checks", passed ? PASSED : outcome("failed"));
};
