// acceptance.mjs: the record that the developer accepted a built slice at one commit.
// approval.mjs keeps what a slice must do; this keeps which built revision of it was
// accepted. `odin accept` writes it, `odin status` and the slice preflight
// (slice-order.mjs) read it.
//
// Each record is `accepted-<commit, 12 digits>-<time>.json` in the slice's evidence
// folder (approval-copies.mjs approvedCopyDir, where its approved copies are), never
// overwritten:
//   { commit, contract_hash, build_branch, recorded_at, provenance[, provenance_note]
//     [, unproven][, proofs_checked] }
// `commit` is the full id accepted, `contract_hash` the content_hash of the approved copy
// that governed then, `build_branch` the local branch that held the commit then (the
// slice's `build_branch:`, which must be one, else the checked-out branch, else the only one that has it;
// null when none can be told). `recorded_at` and `provenance` follow approval.mjs's rules:
// the latest record governs, two different ones equally late are a tie. Records of an older
// odin may have no provenance, or one that is to another question: they stay valid. A record made
// later from written evidence (`--evidence <path:line>`) has no provenance and says where
// the developer's acceptance is written. `unproven` is `{ proofs, reason }`, the proofs the
// developer knowingly accepted without and why they could not be made; a record without it
// says nothing about proofs (those before `odin accept` asked for them have none), unless
// `proofs_checked` is true: `odin accept` then found every other proof on record.
//
// A record that cannot be read, has another shape, or ties with another throws: it is
// broken, never read as no record (degrade-distinguishes-broken).
//
// Importable: planAcceptance, recordAcceptance, acceptancesOf, governingContract, staleContract,
// hasPreflightLog, preflightLogs, acceptanceProblem, isAncestor (git answers through commit-marks.mjs's git).

import {
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
	approvalPlaceOf,
	isProvenance,
	nextRecordedAt,
	provenanceFor,
	provenanceOf,
} from "./approval.mjs";
import { approvedCopyDir, evidenceDirs } from "./approval-copies.mjs";
import { inspectApproval, latestOf, sidecarTime } from "./approval-match.mjs";
import { acceptQuestion } from "./bound-question.mjs";
import { git } from "./commit-marks.mjs";
import { parseFrontmatter } from "./frontmatter.mjs";
import { isAskingOnce } from "./git-once.mjs";
import { isNightSession } from "./night-own.mjs";
import { contractSections } from "./test-contract.mjs";

const RECORD_FILE = /^accepted-.*\.json$/;
const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const CONTRACT_HASH = /^[0-9a-f]{64}$/;

// ---- reading ----

const isPlainObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const matches = (pattern, value) =>
	typeof value === "string" && pattern.test(value);

/** What is wrong with the shape of a record, or null. */
export const acceptanceProblem = (record) => {
	if (!isPlainObject(record)) return "not an object";
	if (!matches(COMMIT_ID, record.commit)) return "no full commit id";
	if (!matches(CONTRACT_HASH, record.contract_hash)) return "no contract_hash";
	if (Number.isNaN(Date.parse(record.recorded_at))) return "no recorded_at";
	const branch = record.build_branch ?? null;
	if (branch !== null && typeof branch !== "string")
		return "a build_branch that is no text";
	return originProblem(record);
};

/** What is wrong with what a record says of the developer's answer, or null. */
const originProblem = ({ provenance, unproven }) => {
	if (provenance !== null && !isProvenance(provenance))
		return "no valid provenance";
	return isUnproven(unproven)
		? null
		: "an unproven that is no reason with its proofs";
};

/** True when `value` is what a developer accepted without, or absent. */
const isUnproven = (value) =>
	value === undefined ||
	(isPlainObject(value) &&
		typeof value.reason === "string" &&
		Array.isArray(value.proofs) &&
		value.proofs.every((proof) => typeof proof === "string"));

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
	const problem = acceptanceProblem(record);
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

/** The acceptance records of the slice file `artifact`: `{ latest, all }`, the governing
    (latest) one or null, and every one, the latest first. Throws when one is broken or
    the latest are tied. */
export const acceptancesOf = (artifact) => {
	const records = recordsOf(artifact).sort((a, b) => b.at - a.at);
	const { tied } = latestOf(records);
	if (tied)
		throw new Error(
			`cannot tell which acceptance record is the latest: ${tied.join(", ")}`,
		);
	const all = records.map((r) => r.record);
	return { latest: all[0] ?? null, all };
};

const APPROVED_NAME = /^approved-([0-9a-f]{64})\.md$/;

/** The contract of `artifact` that holds now: `{ hash, at }`, the content_hash of its
    governing approved copy and when that approval was recorded (ms; undefined for a copy
    with no sidecar, whose commit may be far later than its approval), or `{ problem, changes }` when no approval holds (none yet,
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
	return { hash, at: sidecarTime(seen.copy) };
};

/** Why the contract that the slice file `artifact` was accepted under, by `record`, no
    longer governs, or null. Throws when that cannot be told. */
export const staleContract = (artifact, record) => {
	const contract = governingContract(artifact);
	if (contract.problem !== undefined) return contract.problem;
	// The same hash can be approved again: it leaves the frontmatter out.
	const isSame =
		contract.hash === record.contract_hash &&
		(contract.at ?? 0) <= Date.parse(record.recorded_at);
	return isSame
		? null
		: "its contract was approved again after it was accepted";
};

// ---- evidence of a build ----

const logsIn = (dir) =>
	namesIn(dir)
		.filter((name) => name.toLowerCase().endsWith(".log"))
		.map((name) => join(dir, name));

/** The preflight logs kept for the slice file `artifact`, the sign that a candidate of it
    was built (candidate-workflow.md has implement save one): `<slice-id>-preflight*.log`
    in the feature's evidence folder, the id being a Test Contract's, the file name or its
    part after the number, or any `*preflight*.log` in the slice's own folder. */
export const preflightLogs = (artifact) => {
	const stem = basename(artifact, ".md");
	const contracts = contractSections(readFileSync(artifact, "utf-8"));
	const heads = [
		stem,
		stem.replace(/^\d+-/, ""),
		...contracts.map((c) => c.id),
	].map((id) => `${id.toLowerCase()}-preflight`);
	const isNamed = (name) =>
		heads.some((head) => name.toLowerCase().startsWith(head));
	return evidenceDirs(artifact).flatMap((own) => [
		...logsIn(own).filter((path) =>
			basename(path).toLowerCase().includes("preflight"),
		),
		...logsIn(dirname(dirname(own))).filter((path) => isNamed(basename(path))),
	]);
};

/** True when a preflight log of the slice file `artifact` is kept. */
export const hasPreflightLog = (artifact) => preflightLogs(artifact).length > 0;

// ---- git ----

const firstLine = (text) => text.split(/\r?\n/)[0];

/** The full id of the commit `rev` names in the repository at `root`, or null when it
    names none (git's exit 1); any other failure throws. */
const commitAt = (root, rev) => {
	const res = git(root, [
		"rev-parse",
		"--verify",
		"--quiet",
		"--end-of-options",
		`${rev}^{commit}`,
	]);
	if (res.status === 0) return res.out.trim();
	if (res.status === 1) return null;
	throw new Error(`git rev-parse failed: ${firstLine(res.err)}`);
};

const isShallow = (root) => {
	const res = git(root, ["rev-parse", "--is-shallow-repository"]);
	if (res.status !== 0)
		throw new Error(`git rev-parse failed: ${firstLine(res.err)}`);
	return res.out.trim() === "true";
};

/** What to ask git about `tip`: inside askingOnce the id of the commit it names, so that two
    names of one commit are one question; else, and when it names none, `tip` itself. */
const askedOf = (root, tip) =>
	isAskingOnce() && !COMMIT_ID.test(tip) ? (commitAt(root, tip) ?? tip) : tip;

/** True when the commit `commit` is `tip` or an ancestor of it; false too when a whole
    repository does not have `commit` (amended away and pruned). Throws when a shallow one
    does not have it, since the history that would tell is cut, and when git fails. */
export const isAncestor = (root, commit, tip) => {
	const asked = askedOf(root, tip);
	const res = git(root, ["merge-base", "--is-ancestor", commit, asked]);
	if (res.status === 0) return true;
	if (res.status === 1) return false;
	if (commitAt(root, commit) !== null)
		throw new Error(`git merge-base failed: ${firstLine(res.err)}`);
	if (isShallow(root))
		throw new Error(
			`commit ${commit.slice(0, 7)} is not here and the history is shallow: run git fetch --unshallow`,
		);
	return false;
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

/** The branch `commit` was built on (see the header): `{ branch }`, null when it cannot be
    told, or `{ problem }` when the slice names one that is not there or lacks `commit`. */
const buildBranchOf = (artifact, root, commit) => {
	const { build_branch: named } = parseFrontmatter(
		readFileSync(artifact, "utf-8"),
	);
	const holding = branchesWith(root, commit);
	if (named) {
		if (holding.includes(named)) return { branch: named };
		const ref = `refs/heads/${named}`;
		return commitAt(root, ref) === null
			? { problem: `its build_branch ${named} is not a local branch` }
			: {
					problem: `its build_branch ${named} does not hold the commit ${commit.slice(0, 7)}`,
				};
	}
	const head = headBranch(root);
	if (head !== null && holding.includes(head)) return { branch: head };
	return { branch: holding.length === 1 ? holding[0] : null };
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
	return { worktree: place.worktree, gitDir: place.gitDir, commit };
};

const WRITTEN_LINE = /^(.+):([1-9]\d*)$/;

/** True when `place` (`<path:line>`, the path from `root`) is a line with text. */
const isWrittenLine = (place, root) => {
	const [, path, line] = WRITTEN_LINE.exec(place) ?? [];
	if (path === undefined) return false;
	const file = resolve(root, path);
	if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
	const text = readFileSync(file, "utf-8").split("\n")[Number(line) - 1];
	return (text ?? "").trim() !== "";
};

/** Where the acceptance came from: the `answer` that the caller matched with its own
    question, else the human answer to just this (provenanceFor), or, with `evidence`
    (`<path:line>`), what was written down when the developer accepted. That one never
    claims a human answer, however fresh the last one is: it was to another question. In a
    session of the night (night-own.mjs) neither of those two stands in for the answer that
    `odin run` kept. */
const originOf = (artifact, root, { evidence, answer, ...about }) => {
	const onlyKept = isNightSession(artifact, root);
	if (answer !== undefined && !onlyKept) return provenanceOf(answer);
	if (evidence === undefined || onlyKept)
		return provenanceFor(artifact, root, { ...about, kind: "accept" });
	if (!isWrittenLine(evidence, root))
		throw new Error(
			`--evidence ${evidence} is not <path:line> of a written line`,
		);
	return {
		provenance: null,
		note: `no human answer claimed: the developer's acceptance is written at ${evidence}`,
	};
};

/** Whether the contract was approved at `approvedAt` (ms) between the question and the
    answer that an acceptance came from (provenanceFor). Only an answer given through `odin run`
    says when its question was asked (src/run-answer.ts). One given before the approval,
    such as the answer that approved it, is not about what was built since. */
const isApprovedBetween = ({ provenance, question_at }, approvedAt) =>
	Date.parse(question_at) < approvedAt &&
	Date.parse(provenance?.asked_at) > approvedAt;

/** `question`: what to ask the developer, as Odin writes it, or null for nothing. */
const refused = (reason, changes = [], question = null) => ({
	decision: "refused",
	reason,
	changes,
	question,
});

/** What recordAcceptance would record for the slice file `artifact` (absolute) at `rev`,
    writing nothing: `{ decision: "plain", commit, worktree, gitDir, contract, branch,
    at }`, or
    `{ decision: "refused", reason, changes }` when no approval of its contract holds, or
    the `build_branch` it names is no local branch that holds the commit. Throws on a
    broken call: no feature slice file, no repository, a `rev` git cannot resolve, an
    earlier record that cannot be read. It does not read the proof record: `odin accept`
    does (src/accept-gate.ts). */
export const planAcceptance = (artifact, rev, root = process.cwd()) => {
	if (!SLICE_FILE.test(artifact.replaceAll("\\", "/")))
		throw new Error(
			`not a feature's slice file (.odin/artifacts/features/<slug>/slices/<NN>-<id>.md): ${artifact}`,
		);
	const contract = governingContract(artifact);
	if (contract.problem) return refused(contract.problem, contract.changes);
	const { worktree, gitDir, commit } = candidateOf(artifact, rev, root);
	const { problem, branch } = buildBranchOf(artifact, worktree, commit);
	if (problem) return refused(problem);
	// Later than the approval too, so a clock step back never voids it at once.
	const at = nextRecordedAt([...recordsOf(artifact), contract]);
	return { decision: "plain", commit, worktree, gitDir, contract, branch, at };
};

/** Record that the developer accepted the slice file `artifact` as built at `rev`:
    `{ decision: "recorded", path, record }`, planAcceptance's refusal, or a refusal when
    the developer gave no yes to just this slice at this commit (provenanceFor), with the
    `question` to ask when nobody answered one, or when the contract was approved between
    their last question and its answer (isApprovedBetween); it throws as planAcceptance does.
    `root` is the caller's folder; `options` holds `evidence` (originOf), `notes` (what the
    question tells the developer beside the slice), `unproven` (what they accepted without,
    `{ proofs, reason }`), `checked` (true when the caller found every other proof on
    record), `answer` (the yes to the question that asked for that) and, for
    tests, provenanceFor's clock. */
export const recordAcceptance = (
	artifact,
	rev,
	root = process.cwd(),
	{ unproven, notes, checked = false, ...options } = {},
) => {
	const plan = planAcceptance(artifact, rev, root);
	if (plan.decision === "refused") return plan;
	const { commit, contract, branch } = plan;
	const recordedAt = plan.at.toISOString();
	const isIn = (commits) =>
		commits.some((tip) => isAncestor(plan.worktree, commit, tip));
	const slice = { artifact, hash: contract.hash, commit, notes };
	const about = { isIn, slice, asked: () => acceptQuestion([slice]) };
	const origin = originOf(artifact, root, { ...options, ...about });
	const { provenance, note } = origin;
	if (origin.isRefused) return refused(note, [], origin.question);
	// The question may have been about the contract before this one.
	if (isApprovedBetween(origin, contract.at))
		return refused(
			"its contract was approved after the question of the last answer was asked; ask for the acceptance again",
		);
	const record = {
		commit,
		contract_hash: contract.hash,
		build_branch: branch,
		recorded_at: recordedAt,
		provenance,
		...(provenance === null ? { provenance_note: note } : {}),
		...(unproven === undefined ? {} : { unproven }),
		...(checked ? { proofs_checked: true } : {}),
	};
	const path = join(
		approvedCopyDir(artifact),
		`accepted-${commit.slice(0, 12)}-${stamp(recordedAt)}.json`,
	);
	mkdirSync(dirname(path), { recursive: true });
	// `wx`: a record is history, never overwritten.
	writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
	return { decision: "recorded", path, record };
};
