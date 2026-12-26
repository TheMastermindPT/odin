// status-artifacts.ts — the work `odin status` finds under `.odin/artifacts/`: each
// feature folder's `intent.md` and `slices/<NN>-<id>.md`, and the flat briefs of every
// other kind folder. Each file's `status:` comes from frontmatter.mjs, its title from its
// first `#` heading (markdown.ts), and each approvable file's approval from
// approval-match.mjs inspectApproval, the read-only check (it never validates, stamps or records).
//
// A file that cannot be read, a folder that cannot be listed and an approval that cannot
// be told (a corrupt sidecar, a tampered approved copy, two equally newest copies) are
// reported as such and collected as `broken`, never shown as unapproved or absent
// (degrade-distinguishes-broken). A missing `status:` field is `unavailable`, not a value.

import {
	type Dirent,
	lstatSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import type { Unproven } from "../skills/_shared/acceptance.mjs";
import {
	inspectApproval,
	type ProvenanceState,
} from "../skills/_shared/approval-match.mjs";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { contractRefusals } from "../skills/_shared/validate-artifact.mjs";
import { sectionsOf } from "./markdown.ts";
import { SLICE_FILE_NAME, shownPath } from "./packet-input.ts";
import type { AbsPath, RepoPath, Slug } from "./packet-types.ts";
import { type Unavailable, unavailable } from "./stats-log.ts";

const APPROVAL_STATES = [
	"matches",
	"append-only",
	"reopens",
	"none",
	"unknown",
	"broken",
] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];

/** inspectApproval's state, or `unknown: <why>` (which approved copy governs cannot be
    told) or `broken: <why>` (it could not be read: a corrupt sidecar, a tampered copy). */
export type Approval =
	| "matches"
	| "append-only"
	| "reopens"
	| "none"
	| `unknown: ${string}`
	| `broken: ${string}`;

export type DocStatus = string | Unavailable;

export type FileView = {
	readonly file: RepoPath;
	/** Its first `#` heading, or null without one. */
	readonly title: string | null;
	readonly status: DocStatus;
	readonly approval: Approval;
	/** What the governing approved copy's sidecar says about where its approval came
	    from (inspectApproval); null with no approved copy, or one that cannot be told. */
	readonly provenance: Provenance | null;
	/** What in its contracts an approval of now would refuse (validate-artifact.mjs
	    contractRefusals); only for a feature's file with no approval that holds, and absent
	    when there is nothing. */
	readonly contract_faults?: readonly string[];
};

/** `recorded` (a human answer), `none` (recorded without one) or `legacy` (a sidecar
    from before provenance was kept). */
type Provenance = ProvenanceState;

export type SliceView = FileView & {
	readonly id: string;
	/** The `build_branch:` its frontmatter records (the branch the slice is built on);
	    absent when it records none. */
	readonly build_branch?: string;
	/** Whether the developer accepted it as built (acceptance-state.ts, which status
	    adds); absent when there is nothing to say. */
	readonly acceptance?: Acceptance;
};

export const ACCEPTANCE_STATES = [
	"accepted",
	"awaiting",
	"void",
	"broken",
] as const;

/** A slice's human acceptance: the commit accepted, and why it is void, broken or
    settled. */
export type Acceptance =
	| {
			readonly state: "accepted";
			readonly commit: string;
			/** Null unless the slice is settled (its build branch is gone) or a fix commit
			    came after it and its write-set names what could not be read as a file. */
			readonly reason: string | null;
			/** The proofs the developer knowingly accepted it without. */
			readonly unproven?: Unproven;
	  }
	| {
			readonly state: "awaiting";
			readonly commit: null;
			readonly reason: null;
	  }
	| {
			readonly state: "void";
			readonly commit: string;
			readonly reason: string;
			/** The newest deep-review fix commit that reaches it (acceptance-fixes.ts), when
			    that alone voids it. */
			readonly fix_commit?: string;
			/** With `fix_commit`: the proofs it was accepted without, which it still lacks. */
			readonly unproven?: Unproven;
	  }
	| {
			readonly state: "broken";
			readonly commit: null;
			readonly reason: string;
	  };

export type FeatureView = {
	readonly slug: Slug;
	readonly path: RepoPath;
	/** Its intent's status (`unavailable: no intent.md` without one). */
	readonly status: DocStatus;
	readonly current: boolean;
	/** The `branch:` its intent names, or null without one. */
	readonly branch: string | null;
	/** The newest change time of its files (ISO), or null when none could be read. */
	readonly last_changed: string | null;
	/** Null when the feature has no `intent.md`. */
	readonly intent: FileView | null;
	readonly slices: readonly SliceView[];
};

export type BriefView = {
	readonly kind: string;
	readonly file: RepoPath;
	readonly title: string | null;
	readonly status: DocStatus;
	/** Only for the approvable kinds (designs, plans). */
	readonly approval?: Approval;
	readonly provenance?: Provenance | null;
};

/** Something status could not read or tell: where, and why. */
export type Broken = { readonly target: string; readonly reason: string };

export const ARTIFACTS = ".odin/artifacts";
export const FEATURES = `${ARTIFACTS}/features`;

/** The kinds that report on work: they never make a worktree the home (status-home.ts). */
export const REPORT_KINDS: ReadonlySet<string> = new Set([
	"reviews",
	"validation",
	"architecture-reviews",
]);

/** A kind folder under `.odin/artifacts/` (`designs`, `research`, ...). */
type Kind = string;

/** The flat kinds a developer approves: a flat brief and its plan. */
const APPROVABLE_KINDS: ReadonlySet<Kind> = new Set(["designs", "plans"]);

/** The state an approval names, without its reason. */
export const approvalState = (approval: Approval): ApprovalState => {
	const [head = ""] = approval.split(":");
	return head === "unknown" || head === "broken"
		? head
		: (approval as ApprovalState);
};

/** The why of an `unknown:` or `broken:` approval, or null for any other. */
const approvalProblem = (approval: Approval): string | null => {
	const state = approvalState(approval);
	return state === "unknown" || state === "broken"
		? approval.slice(state.length + 2)
		: null;
};

/** True when `feature` names `branch`: its intent's `branch:`, or the `build_branch:` of
    one of its slices. The one rule for which feature a checked-out branch is on. */
export const namesBranch = (feature: FeatureView, branch: string): boolean =>
	feature.branch === branch ||
	feature.slices.some((slice) => slice.build_branch === branch);

/** An approval that holds: the file is the approved copy, or only allowed additions. */
export const isApproved = (approval: Approval | undefined): boolean =>
	approval === "matches" || approval === "append-only";

/** How the branch of a slice begins that was built before its approval (run-trial.ts). */
export const TRIAL = "trial/";

/** Whether `slice` is built, or being built, without its approval. */
export const isTrial = ({
	approval,
	build_branch = "",
}: Pick<SliceView, "approval" | "build_branch">): boolean =>
	approval === "none" && build_branch.startsWith(TRIAL);

/** Accepted, or marked done with no acceptance state that says otherwise. */
export const isSliceFinished = ({ acceptance, status }: SliceView): boolean =>
	acceptance === undefined
		? status === "done"
		: acceptance.state === "accepted";

/** The commit the developer accepted the slice at, also when only a deep-review fix voids
    it since: the work after it goes on from there, and it is accepted again after the last
    slice. Null for any other slice. */
export const stoodCommit = ({
	acceptance,
}: Pick<SliceView, "acceptance">): string | null => {
	if (acceptance?.state === "accepted") return acceptance.commit;
	return acceptance?.state === "void" && acceptance.fix_commit !== undefined
		? acceptance.commit
		: null;
};

/** The unfinished slices whose turn may be now: those that only a deep-review fix voids
    wait for all others. */
export const openSlices = (slices: readonly SliceView[]): SliceView[] => {
	const left = slices.filter((slice) => !isSliceFinished(slice));
	const first = left.filter((slice) => stoodCommit(slice) === null);
	return first.length > 0 ? first : left;
};

/** The slice whose turn it is, by the order `odin next` walks them (next-walk.ts): the
    first open one. One that `isPassed` (built, and the lane goes on without its
    acceptance) gives its turn to the next open one, the last never. */
export const sliceInTurn = (
	slices: readonly SliceView[],
	isPassed: (slice: SliceView) => boolean,
): SliceView | undefined => {
	const left = openSlices(slices);
	return left.find((slice, i) => i === left.length - 1 || !isPassed(slice));
};

export const isFinished = ({ slices }: FeatureView): boolean =>
	slices.length > 0 && slices.every(isSliceFinished);

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The entries of `dir`, or null when nothing is there; a link to a missing folder
    (lstat finds it, readdir does not) and any other failure throw. */
const listDir = (dir: AbsPath): Dirent[] | null => {
	try {
		return readdirSync(dir, { withFileTypes: true });
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT")
			throw new Error(`cannot list the folder: ${messageOf(error)}`);
		if (lstatSync(dir, { throwIfNoEntry: false }) !== undefined)
			throw new Error("is a link to a missing folder");
		return null;
	}
};

type ApprovalRead = {
	readonly approval: Approval;
	readonly provenance: Provenance | null;
};

export const approvalOf = (abs: AbsPath): ApprovalRead => {
	try {
		const found = inspectApproval(abs);
		if (found.state === "unknown")
			return { approval: `unknown: ${found.reason}`, provenance: null };
		return {
			approval: found.state,
			provenance: "provenance" in found ? found.provenance : null,
		};
	} catch (error) {
		return { approval: `broken: ${messageOf(error)}`, provenance: null };
	}
};

/** One file read: its status, title, the `branch:` and `build_branch:` it names and when
    it changed; or why it could not be read. */
type Read =
	| {
			readonly ok: true;
			readonly status: DocStatus;
			readonly title: string | null;
			readonly branch: string | null;
			readonly buildBranch: string | null;
			readonly mtime: number;
	  }
	| { readonly ok: false; readonly status: Unavailable; readonly why: string };

const titleOf = (body: string): string | null =>
	sectionsOf(body.replace(/\r\n/g, "\n"), 1).find((s) => s.level === 1)
		?.title ?? null;

const readArtifact = (abs: AbsPath): Read => {
	try {
		const text = readFileSync(abs, "utf-8").replace(/^\uFEFF/, "");
		const { fm, body } = splitFrontmatter(text);
		// No block was read, yet the file opens with one: its fields are lost.
		if (body === text && /^\s*---\s*\n/.test(text))
			throw new Error(
				"its frontmatter must open with --- on the first line and close with another ---",
			);
		return {
			ok: true,
			status: fm.status ? fm.status : unavailable("no status field"),
			title: titleOf(body),
			branch: fm.branch ? fm.branch : null,
			buildBranch: fm.build_branch ? fm.build_branch : null,
			mtime: statSync(abs).mtimeMs,
		};
	} catch (error) {
		const why = messageOf(error);
		return { ok: false, status: unavailable(`unreadable: ${why}`), why };
	}
};

const titleIn = (read: Read): string | null => (read.ok ? read.title : null);

/** Collects what could not be read while the scan goes on. */
class Scan {
	readonly broken: Broken[] = [];
	/** The `branch:` of each flat brief that names one, by its file. */
	readonly briefBranches = new Map<RepoPath, string>();
	readonly root: AbsPath;

	constructor(root: AbsPath) {
		this.root = root;
	}

	rel(abs: AbsPath): RepoPath {
		return shownPath(this.root, abs);
	}

	/** The entries of `abs`, or null when absent; an unlistable folder is broken (null). */
	list(abs: AbsPath): Dirent[] | null {
		try {
			return listDir(abs);
		} catch (error) {
			this.broken.push({ target: this.rel(abs), reason: messageOf(error) });
			return null;
		}
	}

	/** A file a developer approves: its status and its approval, read-only. */
	approvable(abs: AbsPath): { view: FileView; read: Read } {
		const read = readArtifact(abs);
		const { approval, provenance }: ApprovalRead = read.ok
			? approvalOf(abs)
			: { approval: `broken: cannot read: ${read.why}`, provenance: null };
		const file = this.rel(abs);
		const problem = approvalProblem(approval);
		if (problem) this.broken.push({ target: file, reason: problem });
		const title = titleIn(read);
		const view = { file, title, status: read.status, approval, provenance };
		return { view, read };
	}

	/** A feature's file: approvable, with what in its contracts could not be approved. */
	featureFile(abs: AbsPath): { view: FileView; read: Read } {
		const { view, read } = this.approvable(abs);
		if (view.approval !== "none" && view.approval !== "reopens")
			return { view, read };
		const found = read.ok ? contractRefusals(abs) : [];
		const faults = found.length === 0 ? {} : { contract_faults: found };
		return { view: { ...view, ...faults }, read };
	}

	/** A flat brief of `kind`; approvable kinds carry their approval. */
	brief(abs: AbsPath, kind: Kind): BriefView {
		if (APPROVABLE_KINDS.has(kind)) {
			// A brief with no approved copy keeps the shape it had: no provenance.
			const { view: found, read } = this.approvable(abs);
			this.keepBranch(found.file, read);
			const { provenance, ...view } = found;
			return { kind, ...view, ...(provenance === null ? {} : { provenance }) };
		}
		const read = readArtifact(abs);
		const file = this.rel(abs);
		if (!read.ok)
			this.broken.push({ target: file, reason: read.status.reason });
		this.keepBranch(file, read);
		return { kind, file, title: titleIn(read), status: read.status };
	}

	private keepBranch(file: RepoPath, read: Read): void {
		if (read.ok && read.branch !== null)
			this.briefBranches.set(file, read.branch);
	}
}

const sliceFiles = (entries: readonly Dirent[]) =>
	entries
		.map((entry) => ({ name: entry.name, m: SLICE_FILE_NAME.exec(entry.name) }))
		.flatMap(({ name, m }) =>
			m ? [{ name, number: Number(m[1]), id: m[2] ?? "" }] : [],
		)
		.sort((a, b) => a.number - b.number || a.name.localeCompare(b.name));

const mtimeOf = (read: Read | undefined): number | null =>
	read?.ok ? read.mtime : null;

const newest = (times: readonly (number | null)[]): string | null => {
	const known = times.filter((t): t is number => t !== null);
	return known.length > 0 ? new Date(Math.max(...known)).toISOString() : null;
};

const readFeature = (scan: Scan, folder: AbsPath, slug: Slug): FeatureView => {
	const hasIntent = scan.list(folder)?.some((e) => e.name === "intent.md");
	const intent = hasIntent ? scan.featureFile(join(folder, "intent.md")) : null;
	const slicesDir = join(folder, "slices");
	const slices = sliceFiles(scan.list(slicesDir) ?? []).map((file) => {
		const { view, read } = scan.featureFile(join(slicesDir, file.name));
		const built = read.ok ? read.buildBranch : null;
		const recorded = built === null ? {} : { build_branch: built };
		return { view: { id: file.id, ...view, ...recorded }, read };
	});
	return {
		slug,
		path: scan.rel(folder),
		status: intent ? intent.view.status : unavailable("no intent.md"),
		current: false,
		branch: intent?.read.ok ? intent.read.branch : null,
		last_changed: newest([
			mtimeOf(intent?.read),
			...slices.map((s) => mtimeOf(s.read)),
		]),
		intent: intent ? intent.view : null,
		slices: slices.map((s) => s.view),
	};
};

/** Every feature under `.odin/artifacts/features/`, or unavailable when the folder
    cannot be listed. */
const readFeatures = (scan: Scan): readonly FeatureView[] | Unavailable => {
	const dir = join(scan.root, ...FEATURES.split("/"));
	const entries = scan.list(dir);
	if (entries === null)
		return scan.broken.some((b) => b.target === FEATURES)
			? unavailable(`cannot list ${FEATURES}`)
			: [];
	return entries
		.filter((entry) => entry.isDirectory())
		.map((entry) => readFeature(scan, join(dir, entry.name), entry.name));
};

/** Every `.md` file under `dir`, folders walked, sorted by path. */
const markdownUnder = (scan: Scan, dir: AbsPath): AbsPath[] =>
	(scan.list(dir) ?? [])
		.flatMap((entry) => {
			const abs = join(dir, entry.name);
			if (entry.isDirectory()) return markdownUnder(scan, abs);
			return entry.name.endsWith(".md") ? [abs] : [];
		})
		.sort();

/** The field that tells whose a report is. */
const OWNER_FIELD = { reviews: "branch", validation: "parent" } as const;

/** Why nobody can tell whose the report at `abs` is, or null. A file that gives no
    `merge_status:` or `verdict:` is a note, no report. */
const reportProblem = (abs: AbsPath, owner: string): string | null => {
	const read = readArtifact(abs);
	if (!read.ok) return read.why;
	const text = readFileSync(abs, "utf-8").replace(/^\uFEFF/, "");
	const { fm } = splitFrontmatter(text);
	return !fm[owner] && /^\s*(?:merge_status|verdict)\s*:/m.test(text)
		? `its frontmatter has no ${owner}; add it, or move the file out of the folder if it is about other work`
		: null;
};

/** The reviews and validation reports under `root` that cannot be read or placed. */
export const brokenReports = (root: AbsPath): Broken[] => {
	const scan = new Scan(root);
	const found = Object.entries(OWNER_FIELD).flatMap(([kind, owner]) =>
		markdownUnder(scan, join(root, ARTIFACTS, kind)).flatMap((abs) => {
			const reason = reportProblem(abs, owner);
			return reason === null ? [] : [{ target: scan.rel(abs), reason }];
		}),
	);
	return [...scan.broken, ...found];
};

export type Briefs =
	| { readonly active: readonly BriefView[]; readonly settled: number }
	| Unavailable;

/** A flat brief needs attention unless it is ready and, when approvable, approved. */
const isActive = (brief: BriefView): boolean =>
	brief.status !== "ready" ||
	(brief.approval !== undefined && !isApproved(brief.approval));

const readBriefs = (scan: Scan): Briefs => {
	const dir = join(scan.root, ...ARTIFACTS.split("/"));
	const kinds = scan.list(dir);
	if (kinds === null)
		return scan.broken.some((b) => b.target === ARTIFACTS)
			? unavailable(`cannot list ${ARTIFACTS}`)
			: { active: [], settled: 0 };
	const briefs = kinds
		.filter((entry) => entry.isDirectory() && entry.name !== "features")
		.flatMap((entry) =>
			markdownUnder(scan, join(dir, entry.name)).map((abs) =>
				scan.brief(abs, entry.name),
			),
		)
		.sort((a, b) => a.file.localeCompare(b.file));
	const active = briefs.filter(isActive);
	return { active, settled: briefs.length - active.length };
};

export type Artifacts = {
	readonly features: readonly FeatureView[] | Unavailable;
	readonly briefs: Briefs;
	/** The `branch:` of each flat brief that names one, by its file. */
	readonly briefBranches: ReadonlyMap<RepoPath, string>;
	readonly broken: readonly Broken[];
};

/** The features and flat briefs of the repository at `root`, read-only. */
export const readArtifacts = (root: AbsPath): Artifacts => {
	const scan = new Scan(root);
	const { briefBranches, broken } = scan;
	// A folder that cannot be listed above the features (a link to a missing
	// folder) leaves both parts unreadable, never empty.
	if (
		scan.list(join(root, ...ARTIFACTS.split("/"))) === null &&
		scan.broken.length
	)
		return {
			features: unavailable(`cannot list ${FEATURES}`),
			briefs: unavailable(`cannot list ${ARTIFACTS}`),
			briefBranches,
			broken,
		};
	const features = readFeatures(scan);
	const briefs = readBriefs(scan);
	return { features, briefs, briefBranches, broken };
};
