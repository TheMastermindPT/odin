// next-read.ts: everything `odin next` reads, read-only, through the modules that own
// each part: the status pipeline (status-read.ts: features, approvals, acceptance,
// reconcile, handoff), the proof record (proof-read.ts readProof), the Test Contract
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
import {
	classifyLane,
	isLaneExcluded,
	loadLaneThresholds,
	renamedRangeFiles,
} from "../skills/_shared/lane.mjs";
import { laterSlices } from "../skills/_shared/later-slices.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { shellLine, shellWords } from "../skills/_shared/shell-word.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { validatedCommit } from "../skills/_shared/target-base.mjs";
import {
	type ContractBehavior,
	contractSections,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { isTitledBy } from "../skills/_shared/test-titles.mjs";
import { contractNames } from "./contract-name.ts";
import type {
	Built,
	ChainLook,
	Owed,
	ProofCall,
	Review,
	SliceLook,
} from "./next-state.ts";
import { unsure } from "./next-state.ts";
import { sliceIdOf } from "./proof-log.ts";
import { type ProofRead, readProof } from "./proof-read.ts";
import { isRecordCommit, workUnder } from "./record-commits.ts";
import { type Doc, docAt, isSaidFast, laneSaid } from "./slice-passed.ts";
import { readGit } from "./status-git.ts";
import { readStatus, type StatusRead } from "./status-read.ts";
import { openerOf } from "./status-resolve.ts";

export type Lane = {
	readonly fast: boolean;
	readonly from: readonly string[];
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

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

/** A review or validation report: the folder it was read under, its path, and its name as
    the caller opens it. */
type Report = {
	readonly at: string;
	readonly abs: string;
	readonly file: string;
};

/** A path in a document's frontmatter (the folder's `dir`), home-relative with `/`. */
const homePath = ({ home, dir }: Folder): string => {
	const plain = dir.replaceAll("\\", "/").replace(/^\.\//, "");
	return /^([A-Za-z]:)?\//.test(plain)
		? relativePath(home, plain).replaceAll("\\", "/")
		: plain;
};

/** A `data.reprove` (or `reprove_pin`) line of preflight, read back from its words. */
const callWords = (kind: ProofCall["kind"], line: string) => {
	const words = shellWords(line);
	const end = words.indexOf("--");
	const own = end === -1 ? words : words.slice(0, end);
	const wordAfter = (flag: string): string | null => {
		const at = own.indexOf(flag);
		return at === -1 ? null : (own[at + 1] ?? null);
	};
	const [test, base] = [wordAfter("--test"), wordAfter("--base")];
	return { kind, line, hasRunner: end !== -1, test, base };
};

/** True when `call` is one preflight makes for the behaviour: its test is titled by the
    behaviour's id or named in its Test line, or the call runs the whole files it names. */
const isPlanned = (
	behaviour: ContractBehavior,
	{ kind, test }: Pick<ProofCall, "kind" | "test">,
): boolean => {
	if (behaviour.pin || behaviour.refactorPin !== (kind === "pin")) return false;
	if (test === null) return behaviour.tests.some((t) => t.title === undefined);
	const at = test.indexOf("::");
	const [path, title] = [test.slice(0, at), test.slice(at + 2)];
	return (
		isTitledBy(title, behaviour.id, path) ||
		behaviour.tests.some((t) => t.title === title)
	);
};

type Range = { readonly base: string; readonly head: string };

export type NextReads = ReturnType<typeof readNext>;

/** What `odin next` reads in `cwd`, for a caller who types the commands it names in the
    folder `caller`; `read` is what status read there, when the caller has it. Throws
    outside a repository. */
export const readNext = (
	cwd: string,
	caller = cwd,
	read: StatusRead = readStatus(cwd),
) => {
	const { root, commonDir } = read.repo;
	const home = read.home;
	const notes = new Set<string>();
	const note = (text: string): void => {
		notes.add(text);
	};
	const proof: ProofRead = readProof(cwd, note);
	if ("broken" in proof)
		throw unsure(
			`cannot tell the proof: ${proof.broken[0]}`,
			"a person makes the proof folder readable, then runs the command again",
			proof.broken,
		);
	const git = (args: readonly string[]) => readGit(root, args);
	const commitOf = (ref: string): string | null => {
		const run = git(["rev-parse", "--verify", "-q", `${ref}^{commit}`]);
		return run.ok ? run.stdout.trim() : null;
	};
	const reaches = (commit: string, tip: string): boolean =>
		isAncestor(root, commit, tip);
	/** The work under the commits of Odin's own records on top of `sha`. */
	const workOf = (sha: string): string => workUnder(root, sha);
	const isAtTop = realPosix(root) === realPosix(caller);
	// A relative path names the file only from the worktree's top folder.
	const open = isAtTop
		? openerOf(read)
		: (file: string): string => realPosix(join(home, file));
	/** Every Test Contract id of the file at `abs`; none when it cannot be read. */
	const contractsOf = (abs: string): string[] => {
		try {
			return contractSections(readFileSync(abs, "utf-8")).map((s) => s.id);
		} catch {
			return [];
		}
	};
	const nameOf = contractNames(read);
	const at = (built: Built) => ({
		...nameOf(built),
		commit: built.candidate,
	});

	const plans = new Map<string, ReturnType<typeof runPreflight>>();
	/** Preflight's own check of the built slice, in-process. A check that throws is an
	    Unsure: only a plan whose lines lack a runner reads as no runner. */
	const planOf = (built: Built) => {
		const key = `${built.abs}\0${built.contract}\0${built.base}\0${built.candidate}`;
		const known = plans.get(key);
		if (known !== undefined) return known;
		try {
			const plan = runPreflight({
				artifact: built.abs,
				slice: built.contract,
				base: built.base,
				candidate: built.candidate,
				cwd: root,
			});
			plans.set(key, plan);
			return plan;
		} catch (error) {
			throw unsure(
				`cannot tell the reprove-red lines: preflight's check failed: ${messageOf(error)}`,
				"a person fixes what the check names, then runs odin next again",
			);
		}
	};

	/** The words that make a call run from the top folder when its caller is not there. */
	const runFolder = (line: string): readonly string[] =>
		isAtTop || shellWords(line).includes("--in") ? [] : ["--in", "."];

	const sliceLook: SliceLook = {
		note,
		preflight: (built) => proof.preflightAt(at(built)),
		runs: (built) => proof.runsAt(at(built)),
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
		calls: (built) => {
			const plan = planOf(built);
			const { behaviors } = parseTestContract(
				readFileSync(built.abs, "utf-8"),
				built.contract,
			);
			const words = [
				...plan.reprove.map((line) => callWords("red", line)),
				...plan.reprovePin.map((line) => callWords("pin", line)),
			];
			return words.map(({ base, ...call }) => {
				// A test re-proved on two bases is told apart by the base; one base is not
				// compared, so a run on another base still counts.
				const twins = words.filter(
					(w) => w.test === call.test && w.kind === call.kind,
				);
				return {
					...call,
					// The place, so the proof line names this contract even when the commit is
					// shared by stacked slices or the file holds several contracts.
					line: `${shellLine(["--slice-file", built.file, "--slice", built.contract, ...runFolder(call.line)])} ${call.line}`,
					behaviours: behaviors
						.filter((b) => isPlanned(b, call))
						.map((b) => b.id),
					state: proof.stateOf({
						...at(built),
						kind: call.kind,
						test: call.test,
						base: call.test !== null && twins.length > 1 ? base : null,
					}),
				};
			});
		},
	};

	const branch = read.repo.facts.branch;
	/** The reports under `dir` in every folder they are read from (status-home.ts). A
	    review or validation that cannot be read may be the one that blocks: an Unsure,
	    whichever of the two is asked for. */
	const reportsIn = (dir: string): Report[] => {
		const [bad, ...more] = read.badReports;
		if (bad !== undefined)
			throw unsure(
				`cannot tell the review or validation ${bad.target}: ${bad.reason}`,
				`a person fixes ${bad.target}, then runs odin next again`,
				more.map(({ target, reason }) => `${target}: ${reason}`),
			);
		return read.reports.flatMap((at) =>
			markdownIn({ home: at, dir }).map((name) => {
				const abs = join(at, name);
				// The home's as every other file of it; the worktree's own from its top.
				const own = isAtTop ? name : realPosix(abs);
				return { at, abs, file: at === home ? open(name) : own };
			}),
		);
	};
	const reviews = (): Review[] =>
		reportsIn(".odin/artifacts/reviews").flatMap(({ abs, file }) => {
			const doc = docAt(abs);
			if (doc === null || doc.fm.branch !== branch) return [];
			const named = doc.fm.commit ?? "";
			const sha = named === "" ? null : commitOf(named);
			if (sha === null)
				throw unsure(
					`cannot tell the review ${file}: its commit ${named || "(none)"} names no commit`,
					`a person fixes the commit of ${file}, then runs odin next again`,
				);
			return [{ file, sha, status: doc.fm.merge_status ?? "" }];
		});

	const fixesSinceSliceCommit = ({ base, head }: Range): number => {
		let fixes = 0;
		// The branch's own line, merges too: what a merge brings in is another feature's.
		const own = ["--first-parent", "--no-max-parents"];
		for (const commit of commitsIn(root, base, head, own).reverse()) {
			if (reviewOf(commit) !== null) fixes += 1;
			else if (!isRecordCommit(root, commit.sha)) break;
		}
		return fixes;
	};

	const chainLook: ChainLook = {
		reviews,
		validations: (doc) => {
			const wanted = homePath({ home, dir: doc });
			return reportsIn(".odin/artifacts/validation").flatMap(
				({ at, abs, file }) => {
					const report = docAt(abs);
					const parent = report?.fm.parent;
					// A full path may name the document in the home or where the report is.
					const isOfDoc =
						parent !== undefined &&
						[home, at].some(
							(root) => homePath({ home: root, dir: parent }) === wanted,
						);
					// One that gives no verdict is a note; one with no date may be the newest.
					const { verdict = "", date = "" } = report?.fm ?? {};
					if (!isOfDoc || verdict === "") return [];
					if (date === "")
						throw unsure(
							`cannot tell the validation ${file}: its frontmatter has no date`,
							`a person fixes ${file}, then runs odin next again`,
						);
					const named = validatedCommit(report?.body ?? "");
					return [
						{
							file,
							verdict,
							date,
							commit: named === null ? null : commitOf(named),
						},
					];
				},
			);
		},
		reaches,
		workOf,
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
		const from = laneSaid(scope, slice);
		if (isSaidFast(from) && range !== null)
			from.push(
				`range lane: ${rangeLane({ base: range.base, head: range.candidate })}`,
			);
		else from.push("range lane: not read");
		return { fast: isSaidFast(from), from };
	};

	return {
		read,
		/** What a step was worked out from and should be told with it (BASE_MARK). */
		notes,
		root,
		home,
		commonDir,
		branch,
		head: commitOf("HEAD"),
		open,
		abs: (file: string) => join(home, file),
		commitOf,
		reaches,
		workOf,
		/** True when the candidate holds no work past `base`: Odin's own records at most. */
		isUnbuilt: ({ base, candidate }: { base: string; candidate: string }) =>
			reaches(workOf(candidate), base),
		contractOf: (abs: string) => sliceIdOf(abs),
		contractsOf,
		docAt: (file: string) => docAt(join(home, file)),
		textOf: (file: string) => readFileSync(join(home, file), "utf-8"),
		/** The slices the intent at `file` plans after the first one (later-slices.mjs). */
		laterSlicesOf: (file: string): readonly string[] => {
			const shown = open(file);
			const doc = docAt(join(home, file));
			const fix = `a person corrects later_slices in ${shown}, then runs odin next again`;
			if (doc === null)
				throw unsure(
					`cannot tell the later slices: ${shown} cannot be read`,
					fix,
				);
			try {
				return laterSlices(doc.fm.later_slices);
			} catch (error) {
				throw unsure(
					`cannot tell the later slices of ${shown}: ${messageOf(error)}`,
					fix,
				);
			}
		},
		markdownIn: (dir: string) => markdownIn({ home, dir }),
		sliceLook,
		chainLook,
		laneOf,
		/** Every preflight line of the contract of the file at `abs`, newest first. */
		preflightsOf: (named: Parameters<typeof nameOf>[0]) =>
			proof.preflightsOf(nameOf(named)),
	};
};
