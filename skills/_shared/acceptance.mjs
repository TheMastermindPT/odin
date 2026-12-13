// acceptance.mjs: the record that the developer accepted a built slice at one commit.
// approval.mjs keeps what a slice must do; this keeps which built revision of it was
// accepted. `odin accept` writes it, `odin status` and the slice preflight
// (slice-order.mjs) read it.
//
// Each record is `accepted-<commit, 12 digits>-<time>.json` in the slice's evidence
// folder (validate-artifact.mjs approvedCopyDir, where its approved copies are), never
// overwritten:
//   { commit, contract_hash, build_branch, recorded_at, provenance[, provenance_note] }
// `commit` is the full id accepted, `contract_hash` the content_hash of the approved copy
// that governed then, `build_branch` the local branch that held the commit then (the
// slice's `build_branch:`, else the checked-out branch, else the only one that has it;
// null when none can be told). `recorded_at` and `provenance` follow approval.mjs's rules:
// the latest record governs, two different ones equally late are a tie.
//
// A record that cannot be read, has another shape, or ties with another throws: it is
// broken, never read as no record (degrade-distinguishes-broken).
//
// Importable: recordAcceptance, acceptanceRecords, latestAcceptance, governingContract,
// hasPreflightLog, isAncestor (git answers through commit-marks.mjs's git).

import {
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import {
	approvalPlaceOf,
	inspectApproval,
	latestOf,
	nextRecordedAt,
	provenanceFor,
} from "./approval.mjs";
import { git } from "./commit-marks.mjs";
import { parseFrontmatter } from "./frontmatter.mjs";
import { contractSections } from "./test-contract.mjs";
import { approvedCopyDir, evidenceDirs } from "./validate-artifact.mjs";

const RECORD_FILE = /^accepted-.*\.json$/;
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const CONTRACT_HASH = /^[0-9a-f]{64}$/;

// ---- reading ----

const isPlainObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const matches = (pattern, value) =>
	typeof value === "string" && pattern.test(value);

/** What is wrong with the shape of a record, or null. */
const shapeProblem = (record) => {
	if (!isPlainObject(record)) return "not an object";
	if (!matches(COMMIT_ID, record.commit)) return "no full commit id";
	if (!matches(CONTRACT_HASH, record.contract_hash)) return "no contract_hash";
	if (Number.isNaN(Date.parse(record.recorded_at))) return "no recorded_at";
	const branch = record.build_branch ?? null;
	if (branch !== null && typeof branch !== "string")
		return "a build_branch that is no text";
	const { provenance } = record;
	if (provenance !== null && !isPlainObject(provenance)) return "no provenance";
	return null;
};

/** The record at `path` as `{ path, at, name, record }` (latestOf's shape, `name` its
    content); throws when it cannot be read or is malformed. */
const readRecord = (path) => {
	let record;
	try {
		record = JSON.parse(readFileSync(path, "utf-8"));
	} catch (error) {
		throw new Error(
			`unreadable acceptance record: ${path} (${error.code ?? "not JSON"})`,
		);
	}
	const problem = shapeProblem(record);
	if (problem)
		throw new Error(`malformed acceptance record: ${path} (${problem})`);
	return {
		path,
		at: Date.parse(record.recorded_at),
		name: JSON.stringify(record),
		record,
	};
};

/** The file names in `dir`, [] when nothing is there; any other failure throws. */
const namesIn = (dir) => {
	if (lstatSync(dir, { throwIfNoEntry: false }) === undefined) return [];
	try {
		return readdirSync(dir);
	} catch (error) {
		throw new Error(`cannot list the evidence folder: ${dir} (${error.code})`);
	}
};

const recordsOf = (artifact) =>
	evidenceDirs(artifact).flatMap((dir) =>
		namesIn(dir)
			.filter((name) => RECORD_FILE.test(name))
			.map((name) => readRecord(join(dir, name))),
	);

/** Every acceptance record of the slice file `artifact`; throws when one is broken. */
export const acceptanceRecords = (artifact) =>
	recordsOf(artifact).map((r) => r.record);

/** The governing (latest) acceptance record of the slice file `artifact`, or null when
    there is none; throws when one is broken or the latest are tied. */
export const latestAcceptance = (artifact) => {
	const records = recordsOf(artifact);
	const { path, tied } = latestOf(records);
	if (tied)
		throw new Error(
			`cannot tell which acceptance record is the latest: ${tied.join(", ")}`,
		);
	return records.find((r) => r.path === path)?.record ?? null;
};

const APPROVED_NAME = /^approved-([0-9a-f]{64})\.md$/;

/** The contract of `artifact` that holds now: `{ hash }`, the content_hash of its
    governing approved copy, or `{ problem, changes }` when no approval holds (none yet,
    or the file changed beyond the append-only rule). Throws when that cannot be told. */
export const governingContract = (artifact) => {
	const seen = inspectApproval(artifact);
	if (seen.state === "unknown") throw new Error(seen.reason);
	if (seen.state === "none")
		return { problem: "its contract has no approval", changes: [] };
	if (seen.state === "reopens")
		return {
			problem: "its contract changed since it was approved",
			changes: seen.changes,
		};
	const hash = APPROVED_NAME.exec(basename(seen.copy))?.[1];
	if (hash === undefined)
		throw new Error(`approved copy without a content hash: ${seen.copy}`);
	return { hash };
};

// ---- evidence of a build ----

const logsIn = (dir) =>
	namesIn(dir)
		.map((name) => name.toLowerCase())
		.filter((name) => name.endsWith(".log"));

/** True when a preflight log of the slice file `artifact` is kept, the sign that a
    candidate of it was built (candidate-workflow.md has implement save one):
    `<slice-id>-preflight*.log` in the feature's evidence folder, the id being a Test
    Contract's, the file name or its part after the number, or any `*preflight*.log` in
    the slice's own folder. */
export const hasPreflightLog = (artifact) => {
	const stem = basename(artifact, ".md");
	const contracts = contractSections(readFileSync(artifact, "utf-8"));
	const heads = [
		stem,
		stem.replace(/^\d+-/, ""),
		...contracts.map((c) => c.id),
	].map((id) => `${id.toLowerCase()}-preflight`);
	return evidenceDirs(artifact).some(
		(own) =>
			logsIn(own).some((name) => name.includes("preflight")) ||
			logsIn(dirname(dirname(own))).some((name) =>
				heads.some((head) => name.startsWith(head)),
			),
	);
};

// ---- git ----

const firstLine = (text) => text.split(/\r?\n/)[0];

/** The full id of the commit `rev` names in the repository at `root`, or null. */
const commitAt = (root, rev) => {
	const res = git(root, [
		"rev-parse",
		"--verify",
		"--quiet",
		"--end-of-options",
		`${rev}^{commit}`,
	]);
	return res.status === 0 ? res.out.trim() : null;
};

/** True when the commit `commit` is `tip` or an ancestor of it; false too when the
    repository does not have `commit` (amended away and pruned). Throws when git fails. */
export const isAncestor = (root, commit, tip) => {
	if (commitAt(root, commit) === null) return false;
	const res = git(root, ["merge-base", "--is-ancestor", commit, tip]);
	if (res.status === 0) return true;
	if (res.status === 1) return false;
	throw new Error(`git merge-base failed: ${firstLine(res.err)}`);
};

/** The checked-out branch of `root`, or null when HEAD is detached. */
const headBranch = (root) => {
	const res = git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	return res.status === 0 ? res.out.trim() : null;
};

/** The local branches of `root` that hold `commit`. */
const branchesWith = (root, commit) => {
	const res = git(root, [
		"for-each-ref",
		"--format=%(refname:lstrip=2)",
		"--contains",
		commit,
		"refs/heads",
	]);
	if (res.status !== 0)
		throw new Error(`git for-each-ref failed: ${firstLine(res.err)}`);
	return res.out.split("\n").filter(Boolean);
};

/** The branch `commit` was built on (see the header), or null when it cannot be told. */
const buildBranchOf = (artifact, root, commit) => {
	const recorded = parseFrontmatter(readFileSync(artifact, "utf-8"));
	if (recorded.build_branch) return recorded.build_branch;
	const holding = branchesWith(root, commit);
	const head = headBranch(root);
	if (head !== null && holding.includes(head)) return head;
	return holding.length === 1 ? holding[0] : null;
};

// ---- recording ----

const SLICE_FILE =
	/\/\.odin\/artifacts\/features\/[^/]+\/slices\/\d+-[^/]+\.md$/;

/** `2026-01-02T03:04:05.006Z` as a file name part. */
const stamp = (iso) => iso.replace(/[-:.]/g, "");

/** The worktree `artifact` is accepted from (approvalPlaceOf) and the full commit `rev`
    names there; throws when there is none. */
const candidateOf = (artifact, rev, root) => {
	const place = approvalPlaceOf(artifact, root);
	if (place.outside) throw new Error("not a git repository");
	if (place.problem) throw new Error(place.problem);
	const commit = commitAt(place.worktree, rev);
	if (commit === null)
		throw new Error(`--commit ${rev} does not name a commit`);
	return { worktree: place.worktree, commit };
};

/** Record that the developer accepted the slice file `artifact` (absolute) as built at
    `rev`: `{ decision: "recorded", path, record }`, or `{ decision: "refused", reason,
    changes }` when no approval of its contract holds. Throws on a broken call: no
    feature slice file, no repository, a `rev` git cannot resolve, an earlier record
    that cannot be read. `root` is the caller's folder; `clock` as in provenanceFor. */
export const recordAcceptance = (
	artifact,
	rev,
	root = process.cwd(),
	clock = {},
) => {
	if (!SLICE_FILE.test(artifact.replaceAll("\\", "/")))
		throw new Error(
			`not a feature's slice file (.odin/artifacts/features/<slug>/slices/<NN>-<id>.md): ${artifact}`,
		);
	const contract = governingContract(artifact);
	if (contract.problem)
		return {
			decision: "refused",
			reason: contract.problem,
			changes: contract.changes,
		};
	const { worktree, commit } = candidateOf(artifact, rev, root);
	const recordedAt = nextRecordedAt(recordsOf(artifact)).toISOString();
	const { provenance, note } = provenanceFor(artifact, root, clock);
	const record = {
		commit,
		contract_hash: contract.hash,
		build_branch: buildBranchOf(artifact, worktree, commit),
		recorded_at: recordedAt,
		provenance,
		...(provenance === null ? { provenance_note: note } : {}),
	};
	const dir = approvedCopyDir(artifact);
	mkdirSync(dir, { recursive: true });
	const path = join(
		dir,
		`accepted-${commit.slice(0, 12)}-${stamp(recordedAt)}.json`,
	);
	// `wx`: a record is history, never overwritten.
	writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
	return { decision: "recorded", path, record };
};
