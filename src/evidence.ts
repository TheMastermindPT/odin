// evidence.ts — `odin evidence --base <rev> --head <rev> [--feature <slug>]
// [--review <path>]... [--reprove] [--checks-passed=true|false] [--out <path>] [--post]
// [--repo <owner/repo>] [--pr <n>] [--fail-on failed|broken]`: the PR's Evidence Card,
// built only from git and the odin gates (no agent-written field), as a judging command.
//
// One range, `mergeBase..head` (evidence-range.ts), feeds every part: the slices and
// their proofs (evidence-slices.ts, evidence-gates.ts), the scan, the lane, the
// reviews (evidence-reviews.ts) and the danger and blast radius (evidence-danger.ts).
// `data` is `{ card, markdown }` (evidence-card.ts). A gate that cannot run is a state
// inside an ok card (`broken (<why>)`, `not run (<why>)`), never a broken envelope.
//
// Broken (exit 2, data null): a bad flag or value, outside git, an unknown --base or
// --head, unrelated histories or a head with nothing past the merge-base, an `--out`
// that is the git dir itself or lies inside the work tree (by whole path segments, on
// canonical paths) where git does not ignore it, and, with `--post`, a pre-send gate hit
// on the card (cross-gate.ts: nothing is posted or summarised, the hits named by `{file,
// line, rule_id}` only). Exit 0 otherwise, unless `--fail-on broken` (a gate broken) or
// `--fail-on failed` (a gate failed or broken) makes it 1. Posting failures never
// change the exit code (evidence-post.ts).

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { acceptedGaps, acceptedLine } from "./accepted-gaps.ts";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { gatePacket } from "./cross-gate.ts";
import { buildCard, renderCard } from "./evidence-card.ts";
import {
	blastOf,
	dangerOf,
	judgedPaths,
	type SurfaceSeen,
	unseenWhy,
} from "./evidence-danger.ts";
import {
	checksGate,
	laneGate,
	migrationsGate,
	policyGate,
	preflightGate,
	ratchetGate,
	reproveGate,
	runReproveLine,
	scanGate,
} from "./evidence-gates.ts";
import { outPath } from "./evidence-out.ts";
import { postCard } from "./evidence-post.ts";
import { type Range, resolveRange } from "./evidence-range.ts";
import { reviewsGate } from "./evidence-reviews.ts";
import { readSlices, type Slices } from "./evidence-slices.ts";
import { GATE_STATES, messageOf } from "./evidence-types.ts";
import type { FeatureView } from "./status-artifacts.ts";
import { readStatus } from "./status-read.ts";
import { surfaceOf } from "./surface.ts";

const USAGE =
	"odin evidence --base <rev> --head <rev> [--feature <slug>] [--review <path>]... [--reprove] [--checks-passed=true|false] [--out <path>] [--post] [--repo <owner/repo>] [--pr <n>] [--fail-on failed|broken]";

export const EVIDENCE_OPTIONS = {
	base: { type: "string" },
	head: { type: "string" },
	feature: { type: "string" },
	review: { type: "string", multiple: true },
	reprove: { type: "boolean" },
	"checks-passed": { type: "string" },
	out: { type: "string" },
	post: { type: "boolean" },
	repo: { type: "string" },
	pr: { type: "string" },
	"fail-on": { type: "string" },
} as const;

type Options = {
	readonly base: string;
	readonly head: string;
	readonly feature?: string;
	readonly reviews: readonly string[];
	readonly reprove: boolean;
	readonly checksPassed?: boolean;
	readonly out?: string;
	readonly post: boolean;
	readonly repo?: string;
	readonly pr?: string;
	readonly failOn?: (typeof FAIL_ON)[number];
};

const FAIL_ON = ["failed", "broken"] as const;

const required = (value: string | undefined, name: string): string => {
	if (value === undefined) throw new UsageError(`--${name} is required`);
	return value;
};

const oneOf = <T extends string>(
	value: string | undefined,
	name: string,
	allowed: readonly T[],
): T | undefined => {
	if (value === undefined) return undefined;
	if (!(allowed as readonly string[]).includes(value))
		throw new UsageError(
			`--${name} must be ${allowed.join(" or ")} (got: ${value})`,
		);
	return value as T;
};

const checked = (
	value: string | undefined,
	name: string,
	re: RegExp,
	what: string,
) => {
	if (value !== undefined && !re.test(value))
		throw new UsageError(`--${name} must be ${what} (got: ${value})`);
	return value;
};

const parse = (args: readonly string[]): Options => {
	const { values, positionals } = parseCall(args, EVIDENCE_OPTIONS);
	requirePositionals(positionals, 0, "nothing");
	const checks = oneOf(values["checks-passed"], "checks-passed", [
		"true",
		"false",
	]);
	return {
		base: required(values.base, "base"),
		head: required(values.head, "head"),
		...(values.feature === undefined ? {} : { feature: values.feature }),
		reviews: values.review ?? [],
		reprove: values.reprove ?? false,
		...(checks === undefined ? {} : { checksPassed: checks === "true" }),
		...(values.out === undefined ? {} : { out: values.out }),
		post: values.post ?? false,
		...optional(
			"repo",
			checked(values.repo, "repo", /^[\w.-]+\/[\w.-]+$/, "<owner>/<repo>"),
		),
		...optional(
			"pr",
			checked(values.pr, "pr", /^[1-9]\d*$/, "a pull request number"),
		),
		...optional("failOn", oneOf(values["fail-on"], "fail-on", FAIL_ON)),
	};
};

const optional = <K extends string, V>(key: K, value: V | undefined) =>
	(value === undefined ? {} : { [key]: value }) as { [key in K]?: V };

const slicesOf = (
	range: Range,
	feature: string | undefined,
): Slices | { broken: string } => {
	try {
		return readSlices(range, feature);
	} catch (error) {
		return { broken: messageOf(error) };
	}
};

/** What the range's public surface (surface.ts) shows; a surface that cannot be read
    is unseen, on the card's door and in a diagnostic, never an empty clean one. */
const surfaceSeen = (range: Range): { seen: SurfaceSeen; notes: string[] } => {
	try {
		const found = surfaceOf(range.root, range.mergeBase, range.head);
		return {
			seen: { rows: found.modules, unseen: found.broken },
			notes: found.missing.map((note) => `surface: ${note}`),
		};
	} catch (error) {
		const why = messageOf(error);
		return {
			seen: { rows: [], unseen: [`odin surface failed: ${why}`] },
			notes: [`surface: broken, public api kinds left out: ${why}`],
		};
	}
};

const featureOf = (slices: Slices | { broken: string }): string | null =>
	"feature" in slices ? slices.feature : null;

/** What the accepted slices of `slug`, else of the feature that names the branch, stand
    without. */
const acceptedIn = ({ root }: Range, slug: string | null) => {
	const read = readStatus(root);
	const { features } = read.parts;
	const all: readonly FeatureView[] = Array.isArray(features) ? features : [];
	const { current, currentBy } = read.picked;
	const found =
		slug === null && currentBy === "branch"
			? current
			: all.find((feature) => feature.slug === slug);
	return acceptedGaps({ root, home: read.home }, found);
};

/** The card and its diagnostics for one parsed call. */
const evidence = (range: Range, options: Options) => {
	const slices = slicesOf(range, options.feature);
	const pre = preflightGate(range, slices);
	const reviews = reviewsGate(range, options.reviews);
	const gates = [
		pre.gate,
		reproveGate(
			pre.gate,
			pre.proofs,
			options.reprove,
			runReproveLine(range.root),
		),
		scanGate(range),
		laneGate(range, pre.proofs.length),
		checksGate(options.checksPassed),
		reviews.gate,
		...[ratchetGate(range), migrationsGate(range), policyGate(range)].filter(
			(gate) => gate !== null,
		),
	];
	const paths = judgedPaths(range);
	const { blast, notes } = blastOf(range, paths);
	const surface = surfaceSeen(range);
	const danger = dangerOf(paths, surface.seen);
	const unseen = unseenWhy(danger);
	const feature = featureOf(slices);
	const { gaps, untold } = acceptedIn(range, options.feature ?? feature);
	const card = buildCard({
		range,
		feature,
		gates,
		slices: pre.proofs,
		accepted: gaps.map(acceptedLine),
		danger,
		blast,
	});
	return {
		card,
		markdown: renderCard(card),
		notes: [
			...pre.notes,
			...reviews.notes,
			...untold,
			...notes,
			...surface.notes,
			...(unseen === null ? [] : [`danger: surface unseen: ${unseen}`]),
		],
	};
};

const exitCodeOf = (
	counts: { readonly [state: string]: number },
	failOn: Options["failOn"],
): 0 | 1 => {
	const broken = (counts.broken ?? 0) > 0;
	const failed = (counts.failed ?? 0) > 0;
	if (failOn === "broken") return broken ? 1 : 0;
	if (failOn === "failed") return broken || failed ? 1 : 0;
	return 0;
};

const GATE_FILE = "evidence-card.md";

const STATE = schema.oneOfValues(GATE_STATES);
const NULLABLE = (s: ReturnType<typeof schema.string>) =>
	schema.oneOf(s, schema.null());
const STRINGS = schema.array(schema.string());

const DATA_SCHEMA = schema.object({
	card: schema.object({
		verdict: schema.oneOfValues([
			"acceptable",
			"uncertain",
			"changes-required",
		]),
		line: schema.string(),
		base: schema.string(),
		head: schema.string(),
		merge_base: schema.string(),
		feature: NULLABLE(schema.string()),
		gates: schema.array(
			schema.object({
				name: schema.string(),
				state: STATE,
				why: NULLABLE(schema.string()),
				detail: NULLABLE(schema.string()),
				label: schema.string(),
			}),
		),
		counts: { type: "object", additionalProperties: schema.integer() },
		slices: schema.array({ type: "object" }),
		accepted: STRINGS,
		danger: schema.object(
			{
				door: schema.oneOfValues(["one-way", "two-way", "unknown"]),
				why: schema.string(),
				paths: schema.array(
					schema.object({ path: schema.string(), kinds: STRINGS }),
				),
			},
			["door", "paths"],
		),
		blast: schema.object({
			files: STRINGS,
			modules: STRINGS,
			areas: STRINGS,
			ripple: { type: "object" },
		}),
	}),
	markdown: schema.string(),
});

export const evidenceCommand: Command = {
	name: "evidence",
	summary:
		"Build the PR's machine-verified Evidence Card (gates, danger, blast radius) for mergeBase..head; --post upserts it as one PR comment after the pre-send gate.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const options = parse(args);
		const range = resolveRange(cwd, options);
		const out =
			options.out === undefined ? undefined : outPath(range, options.out, cwd);
		const { card, markdown, notes } = evidence(range, options);
		const diagnostics = [...notes];
		if (options.post) {
			const hits = gatePacket(GATE_FILE, markdown);
			if (hits.length > 0)
				return {
					status: "broken",
					summary: `evidence: the card holds ${hits.length} pre-send gate finding(s); nothing was posted or summarised`,
					diagnostics: hits.map((hit) => `gate: ${JSON.stringify(hit)}`),
				};
		}
		if (out !== undefined) {
			mkdirSync(dirname(out), { recursive: true });
			writeFileSync(out, markdown);
		}
		if (options.post)
			diagnostics.push(
				...postCard(
					markdown,
					{ ...optional("repo", options.repo), ...optional("pr", options.pr) },
					process.env,
				),
			);
		return {
			status: "ok",
			exitCode: exitCodeOf(card.counts, options.failOn),
			verdict: card.verdict,
			summary: card.line,
			data: { card, markdown },
			diagnostics,
		};
	},
};
