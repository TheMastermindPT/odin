// next-read.ts: everything `odin next` reads, read-only, through the modules that own
// each part: the status pipeline (status-read.ts: features, approvals, acceptance,
// reconcile, handoff), the proof record (proof-show.ts readProof), the Test Contract
// (test-contract.mjs), the reprove-red lines preflight's own check prints
// (slice-preflight.mjs runPreflight, in-process: no verdict or proof line is written,
// though it may start the Python facts process), the lane signals (lane.mjs), the
// deep-review and validation files (frontmatter.mjs), fix commits (commit-marks.mjs) and
// git. It writes nothing: no record, no patch, no index refresh.
//
// The lane is fast only when every signal says fast: the scope document's `lane:`,
// the slice's `lane:` when present, its `Lane:` line and `lane.mjs` over the range
// once a candidate exists. Any missing, unreadable or broken signal reads normal.
//
// Importable: readNext, NextReads, Lane.

import { readdirSync, readFileSync } from "node:fs";
import { join, relative as relativePath } from "node:path";
import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { commitsIn, reviewOf } from "../skills/_shared/commit-marks.mjs";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	classifyLane,
	isLaneExcluded,
	loadLaneThresholds,
	renamedRangeFiles,
} from "../skills/_shared/lane.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { parseTestContract } from "../skills/_shared/test-contract.mjs";
import type {
	Built,
	ChainLook,
	Owed,
	Review,
	SliceLook,
} from "./next-state.ts";
import { unsure } from "./next-state.ts";
import { sliceIdOf } from "./proof-log.ts";
import { type ProofRead, readProof } from "./proof-show.ts";
import { readGit } from "./status-git.ts";
import { readStatus, type StatusRead } from "./status-read.ts";
import { openerOf } from "./status-resolve.ts";

export type Lane = {
	readonly fast: boolean;
	readonly from: readonly string[];
};

/** A markdown document read: its frontmatter fields and body; null when unreadable. */
export type Doc = {
	readonly fm: { readonly [field: string]: string };
	readonly body: string;
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The document at `abs`, or null when it cannot be read. */
const docAt = (abs: string): Doc | null => {
	try {
		return splitFrontmatter(readFileSync(abs, "utf-8").replace(/^\uFEFF/, ""));
	} catch {
		return null;
	}
};

const LANE_LINE = /^[\s>*_-]*Lane[*_]*\s*:[\s*_]*([A-Za-z]+)/m;

/** A folder under the repository home. */
type Folder = { readonly home: string; readonly dir: string };

/** Every `.md` file under the folder (home-relative names, `/`), sorted; none when
    the folder is absent; an unlistable folder throws. */
const markdownIn = ({ home, dir }: Folder): string[] => {
	let names: string[];
	try {
		names = readdirSync(join(home, dir), { recursive: true }) as string[];
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
		throw unsure(
			`cannot list ${dir}: ${messageOf(error)}`,
			`a person makes ${dir} readable, then runs odin next again`,
		);
	}
	return names
		.map((name) => `${dir}/${name.replaceAll("\\", "/")}`)
		.filter((name) => name.endsWith(".md"))
		.sort();
};

/** A path in a document's frontmatter (the folder's `dir`), home-relative with `/`. */
const homePath = ({ home, dir }: Folder): string => {
	const plain = dir.replaceAll("\\", "/").replace(/^\.\//, "");
	return /^([A-Za-z]:)?\//.test(plain)
		? relativePath(home, plain).replaceAll("\\", "/")
		: plain;
};

type Range = { readonly base: string; readonly head: string };

export type NextReads = ReturnType<typeof readNext>;

/** What `odin next` reads in `cwd`. Throws outside a repository. */
export const readNext = (cwd: string) => {
	const read: StatusRead = readStatus(cwd);
	const { root, commonDir } = read.repo;
	const home = read.home;
	const proof: ProofRead = readProof(cwd);
	if ("broken" in proof)
		throw unsure(
			`cannot tell the proof: ${proof.broken[0]}`,
			"a person repairs the proof shard, then runs odin next again",
			proof.broken,
		);
	const git = (args: readonly string[]) => readGit(root, args);
	const commitOf = (ref: string): string | null => {
		const run = git(["rev-parse", "--verify", "-q", `${ref}^{commit}`]);
		return run.ok ? run.stdout.trim() : null;
	};
	const reaches = (commit: string, tip: string): boolean =>
		isAncestor(root, commit, tip);
	const open = openerOf(read);

	const plans = new Map<string, ReturnType<typeof runPreflight> | null>();
	const planOf = (built: Built) => {
		const key = `${built.abs}\0${built.contract}\0${built.base}\0${built.candidate}`;
		if (!plans.has(key)) {
			try {
				plans.set(
					key,
					runPreflight({
						artifact: built.abs,
						slice: built.contract,
						base: built.base,
						candidate: built.candidate,
						cwd: root,
					}),
				);
			} catch {
				plans.set(key, null);
			}
		}
		return plans.get(key) ?? null;
	};

	const sliceLook: SliceLook = {
		preflightAt: proof.preflightAt,
		rows: (built) =>
			proof.rows.filter(
				(r) => r.feature === built.feature && r.slice === built.contract,
			),
		behaviours: (built): Owed[] => {
			const doc = readFileSync(built.abs, "utf-8");
			return parseTestContract(doc, built.contract).behaviors.map((b) => ({
				id: b.id,
				kind: b.refactorPin ? "pin" : b.pin ? "none" : "red",
			}));
		},
		reproveLine: (built, behaviour) => {
			const plan = planOf(built);
			if (plan === null) return null;
			const named = new RegExp(`::${behaviour}(?![\\w])`);
			return (
				[...plan.reprove, ...plan.reprovePin].find(
					(line) => named.test(line) && line.includes(" -- "),
				) ?? null
			);
		},
	};

	const branch = read.repo.facts.branch;
	const reviews = (): Review[] =>
		markdownIn({ home, dir: ".odin/artifacts/reviews" }).flatMap((file) => {
			const doc = docAt(join(home, file));
			if (doc === null || doc.fm.branch !== branch) return [];
			const named = doc.fm.commit ?? "";
			const sha = named === "" ? null : commitOf(named);
			if (sha === null)
				throw unsure(
					`cannot tell the review ${file}: its commit ${named || "(none)"} names no commit`,
					`a person fixes the commit of ${file}, then runs odin next again`,
				);
			return [{ file: open(file), sha, status: doc.fm.merge_status ?? "" }];
		});

	const fixesSinceSliceCommit = ({ base, head }: Range): number => {
		let fixes = 0;
		for (const commit of commitsIn(root, base, head).reverse()) {
			if (reviewOf(commit) === null) break;
			fixes += 1;
		}
		return fixes;
	};

	const chainLook: ChainLook = {
		reviews,
		validations: (doc) => {
			const wanted = homePath({ home, dir: doc });
			return markdownIn({ home, dir: ".odin/artifacts/validation" }).flatMap(
				(file) => {
					const report = docAt(join(home, file));
					const parent = report?.fm.parent;
					if (
						parent === undefined ||
						homePath({ home, dir: parent }) !== wanted
					)
						return [];
					return [{ file: open(file), verdict: report?.fm.verdict ?? "" }];
				},
			);
		},
		reaches,
		fixesSinceSliceCommit,
	};

	/** The range's own lane, by lane.mjs's classifier. */
	const rangeLane = ({ base, head }: Range): string => {
		try {
			const thresholds = loadLaneThresholds(root);
			if (thresholds.broken !== undefined)
				return `broken: ${thresholds.broken}`;
			const files = renamedRangeFiles(root, `${base}..${head}`).filter(
				(f) => !isLaneExcluded(f.path),
			);
			return classifyLane({ files }, thresholds).lane;
		} catch (error) {
			return `broken: ${messageOf(error)}`;
		}
	};

	/** The lane of a slice (or flat design) under the scope document `scope`. */
	const laneOf = (
		scope: Doc | null,
		slice: Doc | null,
		range: { readonly base: string; readonly candidate: string } | null,
	): Lane => {
		const from = [`intent lane: ${scope?.fm.lane ?? "missing"}`];
		if (slice?.fm.lane !== undefined) from.push(`slice lane: ${slice.fm.lane}`);
		const line = slice === null ? null : LANE_LINE.exec(slice.body);
		from.push(`slice Lane: line: ${line?.[1]?.toLowerCase() ?? "missing"}`);
		const said = from.every((f) => f.endsWith(": fast"));
		if (said && range !== null)
			from.push(
				`range lane: ${rangeLane({ base: range.base, head: range.candidate })}`,
			);
		else from.push("range lane: not read");
		return { fast: from.every((f) => f.endsWith(": fast")), from };
	};

	return {
		read,
		root,
		home,
		commonDir,
		branch,
		head: commitOf("HEAD"),
		open,
		abs: (file: string) => join(home, file),
		commitOf,
		reaches,
		contractOf: (abs: string) => sliceIdOf(abs),
		docAt: (file: string) => docAt(join(home, file)),
		markdownIn: (dir: string) => markdownIn({ home, dir }),
		sliceLook,
		chainLook,
		laneOf,
		preflightsOf: proof.preflightsOf,
	};
};
