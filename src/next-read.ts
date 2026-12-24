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
import { isJs } from "../skills/_shared/runners.mjs";
import { shellLine, shellWords } from "../skills/_shared/shell-word.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { validatedCommit } from "../skills/_shared/target-base.mjs";
import {
	type ContractBehavior,
	contractSections,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { writeSetReader } from "./acceptance-fixes.ts";
import { contractNames } from "./contract-name.ts";
import type {
	Built,
	ChainLook,
	Owed,
	Review,
	SliceLook,
} from "./next-state.ts";
import { unsure } from "./next-state.ts";
import { type ProofRead, readProof } from "./proof-read.ts";
import { isRecordCommit, workUnder } from "./record-commits.ts";
import { type Doc, docAt, isSaidFast, laneSaid } from "./slice-passed.ts";
import { readGit } from "./status-git.ts";
import { reviewAt } from "./status-home.ts";
import { readStatus, type StatusRead } from "./status-read.ts";
import { openerOf } from "./status-resolve.ts";
import { answers, wholeRunOf } from "./whole-run.ts";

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

type Planned = ReturnType<typeof runPreflight>["calls"][number];

/** True when only what ran on the base of `built` itself counts for it. */
const isOnOneBase = ({ isFix, merge }: Built): boolean =>
	isFix === true || merge !== undefined;

/** `call` on the base of `built`: its first `--base`, before the runner, is the call's. One
    that has to be green after a merge too runs on both sides, or, for a pin, on the
    commit itself. */
const onBaseOf = (
	{ base, candidate, merge }: Built,
	call: Planned,
): Planned => {
	const words = shellWords(call.line);
	const at = words.indexOf("--base") + 1;
	const isPin = call.kind === "pin";
	const sides = merge && !isPin ? ["--shadow", "two-sided"] : [];
	const on = merge && isPin ? candidate : base;
	return { ...call, line: shellLine(words.toSpliced(at, 1, on, ...sides)) };
};

/** A call of preflight's plan, read back from the words of its line. */
const callWords = ({ kind, line, behaviors }: Planned) => {
	const words = shellWords(line);
	const end = words.indexOf("--");
	const own = end === -1 ? words : words.slice(0, end);
	const wordAfter = (flag: string): string | null => {
		const at = own.indexOf(flag);
		return at === -1 ? null : (own[at + 1] ?? null);
	};
	const [test, base] = [wordAfter("--test"), wordAfter("--base")];
	const whole = wholeRunOf(words);
	const hasRunner = end !== -1;
	return { kind, line, behaviours: behaviors, hasRunner, test, base, whole };
};

type CallWords = ReturnType<typeof callWords>;

/** `call`, told when it is for whole files no runner Odin names can run (runners.mjs). */
const withForeign = (
	call: CallWords,
	behaviors: readonly ContractBehavior[],
): CallWords => {
	const { whole, behaviours } = call;
	if (whole === null || whole.runner !== null) return call;
	const isForeign = behaviors
		.filter(({ id }) => behaviours.includes(id))
		.flatMap(({ tests }) => tests.filter((t) => t.title === undefined))
		.some(({ path }) => !isJs(path) && !path.toLowerCase().endsWith(".py"));
	return { ...call, whole: { ...whole, isForeign } };
};

/** `calls`, those that differ by their named test only on one line that names them all: one
    run then proves each. */
const inOneRun = (calls: readonly CallWords[]): CallWords[] => {
	const restOf = ({ line, test }: CallWords): string => {
		const words = shellWords(line);
		return test === null
			? line
			: shellLine(words.toSpliced(words.indexOf("--test"), 2));
	};
	const isJoined = (call: CallWords): boolean =>
		call.hasRunner && call.test !== null;
	const groups = Map.groupBy(calls.filter(isJoined), restOf);
	return calls.map((call) => {
		const group = isJoined(call) ? (groups.get(restOf(call)) ?? []) : [];
		if (group.length < 2) return call;
		const words = shellWords(call.line);
		const tests = group.flatMap(({ test }) => ["--test", test ?? ""]);
		const at = words.indexOf("--test");
		return { ...call, line: shellLine(words.toSpliced(at, 2, ...tests)) };
	});
};

/** True when two calls are on one base, a short id beside a full one too. */
const isSameBase = (a: CallWords, b: CallWords): boolean => {
	const [one, two] = [a.base ?? "", b.base ?? ""];
	return one.startsWith(two) || two.startsWith(one);
};

/** The test the record is asked for `call`, or the runs that answer it when it names none
    (whole-run.ts); `twins` are the calls of its kind and test on its base. */
const testOf = ({ test, whole }: CallWords, twins: readonly CallWords[]) =>
	whole === null
		? (test ?? "")
		: answers(
				whole,
				twins.flatMap((o) => (o.whole === null ? [] : [o.whole])),
			);

/** What the record is asked for `call`, one of the calls `all`. The base is asked for when
    another call of the test is on another one. Else it is not compared, so a run on
    another still counts. */
const askOf = (call: CallWords, all: readonly CallWords[]) => {
	const others = all
		.filter((c) => c !== call && c.kind === call.kind)
		.filter((c) => c.test === call.test);
	const twins = others.filter((o) => isSameBase(o, call));
	return {
		test: testOf(call, twins),
		base: twins.length < others.length ? (call.base ?? "") : null,
	};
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
	/** The same, a fix round's only on its own base: a run on another proves no fix. After a
	    merge solved by hand only on the target's side of it, and green on the commit. */
	const onOwnBase = (built: Built) => ({
		...at(built),
		onBase: isOnOneBase(built) ? built.base : null,
		isGreen: built.merge !== undefined,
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

	/** The calls of the plan. A fix round's are all on the commit before the fix, also where
	    its contract expects a red at another one: only that base counts for it. So are
	    those after a merge solved by hand, on the target's side of it. */
	const callsOf = (built: Built): readonly Planned[] => {
		const { calls } = planOf(built);
		if (!isOnOneBase(built)) return calls;
		const moved = calls.map((call) => onBaseOf(built, call));
		// Two calls that differed by the base only are one now, for the behaviors of both.
		return [...Map.groupBy(moved, ({ line }) => line).values()].flatMap(
			([first, ...more]) =>
				first === undefined
					? []
					: [
							{
								...first,
								behaviors: [first, ...more].flatMap((c) => c.behaviors),
							},
						],
		);
	};

	/** The words that make a call run from the top folder when its caller is not there. */
	const runFolder = (line: string): readonly string[] =>
		isAtTop || shellWords(line).includes("--in") ? [] : ["--in", "."];

	const sliceLook: SliceLook = {
		note,
		preflight: (built) => proof.preflightAt(onOwnBase(built)),
		runs: (built) => proof.runsAt(onOwnBase(built)),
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
			const { behaviors } = parseTestContract(
				readFileSync(built.abs, "utf-8"),
				built.contract,
			);
			const planned = callsOf(built).map((call) =>
				withForeign(callWords(call), behaviors),
			);
			const words = built.merge === undefined ? planned : inOneRun(planned);
			return words.map((call) => {
				const { kind, line, hasRunner, test, behaviours } = call;
				return {
					kind,
					hasRunner,
					test,
					behaviours,
					// The place, so the proof line names this contract even when the commit is
					// shared by stacked slices or the file holds several contracts.
					line: `${shellLine(["--slice-file", built.file, "--slice", built.contract, ...runFolder(line)])} ${line}`,
					state: proof.stateOf({
						...onOwnBase(built),
						kind,
						...askOf(call, words),
					}),
				};
			});
		},
		unnamed: (built) =>
			planOf(built).unnamed.map(({ behavior, ...rest }) => ({
				id: behavior,
				...rest,
			})),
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
		/** True when the candidate holds no work past `base`: Odin's own records at most. */
		isUnbuilt: ({ base, candidate }: { base: string; candidate: string }) =>
			reaches(workOf(candidate), base),
		contractsOf,
		docAt: (file: string) => docAt(join(home, file)),
		reviewAt: (review: string) => reviewAt(read.reports, review),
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
		/** Every commit a re-proof of that contract ran at, the newest run first. */
		provenAt: (named: Parameters<typeof nameOf>[0]) =>
			proof.provenAt(nameOf(named)),
		/** Which of some paths are the slice file's (acceptance-fixes.ts). */
		sliceFilesIn: writeSetReader(root, home),
	};
};
