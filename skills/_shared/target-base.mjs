// target-base.mjs: does the validated commit hold everything its target branch has now?
// `/odin:pr` runs it before it offers a pull request, and before a merge made locally
// (`--local`): two features can break each other without sharing a file, and only a check
// of the combined commit finds that. review-and-integration.md, **When The Target Moved**,
// owns what to do about a target that moved.
//
// CLI: `node target-base.mjs --target <branch> [--validation <report>] [--remote <name>]
// [--local]`. The commit is the report's `candidate_revision`, or HEAD without a report.
// The target is the branch at the remote a pull request goes to, fetched first: --remote,
// else the one gh recorded as its base, else `upstream`, else `origin`, else the only one.
// With `--local`, or when there is no remote, it is the local branch. Lines on stdout:
//   state:      fresh | stale | unchecked (nothing is missing from what could be read, but
//               it may be old; never called fresh)
//   base:       the ref the commit was compared with, for the calls that take a base
//   validated:  the commit
//   unchecked:  what could not be checked, and why
//   note:       a local target branch with commits that neither side has; a target that
//               was merged, so that the developer accepts the combined result
//   suite:      what proves the full suite: with `suite.command` configured only the run
//               record (suite-runs.mjs: proven | owed), the report's `- Full suite:` line
//               after it as a citation; with none, that line, and that no record proves it
//   missing:    how many commits of the target the commit does not hold, then the newest
//   next:       the one step to take, only with exit 1
// Exit 0: go on. Exit 1: the target moved, or the full suite is of another commit or did
// not pass, or a configured suite has no passing run recorded on it. Exit 2 with
// `target-base: broken: <detail>` on stderr: it cannot tell.
//
// It writes nothing but the remote-tracking branch that git fetch updates.
//
// Importable: validatedCommit.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { git } from "./commit-marks.mjs";
import { isMain } from "./is-main.mjs";
import { foundPath } from "./main-checkout.mjs";
import { shellLine } from "./shell-word.mjs";
import { suiteProofAt } from "./suite-runs.mjs";

const NETWORK_MS = 60_000;
const SHOWN = 10;
/** Merges of the target at the end of the feature that the agent makes without asking. */
const ROUNDS = 2;

const VALUED = new Set(["--target", "--validation", "--remote"]);

const VALIDATED = /candidate_revision\W+(?:commit\W+)?([0-9a-f]{7,40})\b/i;
const SUITE =
	/^\s*[-*]\s*\**Full suite\**:.*?\bcommit\W+([0-9a-f]{7,40})\b.*?\bexit\W+(\d+)/im;

/** The commit a validation report says it validated, or null when it names none. */
export const validatedCommit = (text) => VALIDATED.exec(text)?.[1] ?? null;

/** The value `--name` takes from the front of `left`. */
const takeValue = (name, left) => {
	if (!VALUED.has(name)) throw new Error(`unknown option: ${name}`);
	const value = left.shift();
	if (!value || value.startsWith("--"))
		throw new Error(`${name} needs a value`);
	return value;
};

const parseArgs = (argv) => {
	const opts = { local: argv.includes("--local") };
	const left = argv.filter((arg) => arg !== "--local");
	while (left.length > 0) {
		const name = left.shift();
		opts[name.slice(2)] = takeValue(name, left);
	}
	if (opts.target === undefined) throw new Error("--target is required");
	return opts;
};

/** git's output in `cwd`; throws `what` when it fails. */
const ask = (cwd, args, what) => {
	const res = git(cwd, args);
	if (res.status !== 0)
		throw new Error(`${what}: ${res.err.split("\n")[0] || "git failed"}`);
	return res.out.trim();
};

const commitAt = (cwd, rev) => {
	const args = ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`];
	const res = git(cwd, args);
	return res.status === 0 ? res.out.trim() : null;
};

const isAncestor = (cwd, older, newer) => {
	const res = git(cwd, ["merge-base", "--is-ancestor", older, newer]);
	if (res.status > 1) throw new Error(`git merge-base failed: ${res.err}`);
	return res.status === 0;
};

/** `git <args>` that talks to a remote: never a prompt, never longer than a minute.
    `{ ok, out, why }`, a name or password in a URL left out of `why`. */
const overNetwork = (cwd, args) => {
	const res = spawnSync("git", args, {
		cwd,
		encoding: "utf-8",
		timeout: NETWORK_MS,
		windowsHide: true,
		stdio: ["ignore", "pipe", "pipe"],
		env: {
			...process.env,
			LC_ALL: "C",
			GIT_TERMINAL_PROMPT: "0",
			GCM_INTERACTIVE: "never",
		},
	});
	const said = (res.error?.message ?? res.stderr ?? "").trim().split("\n")[0];
	return {
		ok: res.status === 0,
		out: res.stdout ?? "",
		why: said.replace(/\/\/[^/@\s]*@/g, "//"),
	};
};

/** The remote a pull request of this repository goes to, or null without a remote. */
const remoteOf = (cwd, named) => {
	const remotes = ask(cwd, ["remote"], "cannot list the remotes")
		.split("\n")
		.filter(Boolean);
	if (named !== undefined) {
		if (!remotes.includes(named)) throw new Error(`no remote ${named}`);
		return named;
	}
	const isBase = (name) =>
		git(cwd, ["config", "--get", `remote.${name}.gh-resolved`]).out.trim() ===
		"base";
	const found =
		remotes.find(isBase) ??
		["upstream", "origin"].find((name) => remotes.includes(name));
	if (found !== undefined) return found;
	if (remotes.length > 1)
		throw new Error(
			`cannot tell which remote the pull request goes to (${remotes.join(", ")}): pass --remote`,
		);
	return remotes[0] ?? null;
};

const localTarget = (cwd, target, unchecked) => {
	const tip = commitAt(cwd, `refs/heads/${target}`);
	if (tip === null) throw new Error(`there is no local branch ${target}`);
	return { base: target, tip, ...(unchecked && { unchecked }) };
};

/** The target at `remote` as it is now, or as last fetched when it cannot be reached. */
const remoteTarget = (cwd, target, remote) => {
	const ref = `refs/remotes/${remote}/${target}`;
	const branch = `refs/heads/${target}`;
	const list = overNetwork(cwd, ["ls-remote", remote, branch]);
	if (list.ok && list.out.trim() === "")
		throw new Error(`${remote} has no branch ${target}: name the new target`);
	const fetched = list.ok
		? overNetwork(cwd, [
				"fetch",
				"--quiet",
				"--no-tags",
				remote,
				`+${branch}:${ref}`,
			])
		: list;
	const tip = commitAt(cwd, ref);
	if (fetched.ok && tip !== null) return { base: `${remote}/${target}`, tip };
	// The remote may have answered with its tip, and only the fetch failed.
	const now = list.ok ? list.out.split(/\s/)[0] : undefined;
	const why = `${remote} could not be read (${fetched.why || "git failed"})`;
	return lastKnown(cwd, { target, remote, tip, now }, why);
};

/** The target when it could not be fetched: as last fetched, or the local branch; a
    tip the remote named that differs from the copy here is `unfetched`. */
const lastKnown = (cwd, { target, remote, tip, now }, why) => {
	const base = `${remote}/${target}`;
	if (now !== undefined && now !== tip)
		return { base, tip, unchecked: why, unfetched: now };
	if (tip === null)
		return localTarget(cwd, target, `${why}; compared with local ${target}`);
	return {
		base,
		tip,
		unchecked: `${why}; compared with ${base} as last fetched`,
	};
};

const targetOf = (cwd, { target, remote: named, local }) => {
	if (git(cwd, ["check-ref-format", `refs/heads/${target}`]).status !== 0)
		throw new Error(`no branch name: ${target}`);
	if (local) return localTarget(cwd, target);
	const remote = remoteOf(cwd, named);
	return remote === null
		? localTarget(cwd, target, `no remote; compared with local ${target}`)
		: remoteTarget(cwd, target, remote);
};

const countOf = (n) => `${n} commit${n === 1 ? "" : "s"}`;

/** The commits `range` (rev-list arguments) holds, newest first. */
const commitsOf = (cwd, range) =>
	ask(cwd, ["log", "--format=%h %s", ...range], "cannot read the history")
		.split("\n")
		.filter(Boolean);

/** A local branch of the target's name with commits that neither side has. */
const localNote = (cwd, { target }, { base, tip }, commit) => {
	// With no copy of the remote's branch here there is nothing to compare it with.
	const here = tip === null ? null : commitAt(cwd, `refs/heads/${target}`);
	if (here === null) return [];
	const extra = commitsOf(cwd, [here, `^${tip}`, `^${commit}`]).length;
	return extra === 0
		? []
		: [
				`note: local ${target} has ${countOf(extra)} that neither ${base} nor this feature has; they are not compared`,
			];
};

const trailer = (key) =>
	`%(trailers:key=${key},valueonly,separator=%x2C,unfold)`;

/** The commits of the feature's own line that `tip` does not hold, oldest first:
    `{ merged, slice }`, `merged` the second parent of a merge, `slice` the value of its
    `Odin-Slice:` trailer. A fix commit is marked by its `Review:` trailer and is no
    slice's, whatever else it carries. */
const lineOf = (cwd, tip, commit) => {
	const format = `--format=%P%x00${trailer("Odin-Slice")}%x00${trailer("Review")}`;
	const range = `${tip}..${commit}`;
	const args = ["log", "--first-parent", "--reverse", format, range];
	return ask(cwd, args, "cannot read the merges")
		.split("\n")
		.filter(Boolean)
		.map((entry) => {
			const [parents, slice, review] = entry.split("\0");
			const merged = parents.split(" ")[1];
			return { merged, slice: merged || review ? "" : slice.trim() };
		});
};

/** How often the feature merged the target already: `all`, and `atEnd`, those after the
    first commit of its newest slice. A merge between two slices is none of the rounds at
    the end. Only the first commit of a slice starts the count again: a later one, such as
    the repair of a merge, would let merge and repair go on without end. Without
    `Odin-Slice:` trailers nothing tells the slices, so every merge counts. */
const roundsOf = (cwd, tip, commit) => {
	const seen = new Set();
	const rounds = { all: 0, atEnd: 0 };
	for (const { merged, slice } of lineOf(cwd, tip, commit)) {
		if (merged && isAncestor(cwd, merged, tip)) {
			rounds.all += 1;
			rounds.atEnd += 1;
		} else if (slice && !seen.has(slice)) {
			seen.add(slice);
			rounds.atEnd = 0;
		}
	}
	return rounds;
};

const readReport = (cwd, path) => {
	try {
		return readFileSync(resolve(cwd, foundPath(path, cwd)), "utf-8");
	} catch (err) {
		throw new Error(`cannot read ${path} (${err.code ?? err.message})`);
	}
};

/** The validated commit and the report's text (none without a report). */
const validatedOf = (cwd, { validation }) => {
	const text = validation === undefined ? null : readReport(cwd, validation);
	const named = text === null ? "HEAD" : validatedCommit(text);
	if (named === null)
		throw new Error(`${validation} names no candidate_revision commit`);
	const commit = commitAt(cwd, named);
	if (commit === null) throw new Error(`${named} names no commit here`);
	return { commit, text };
};

/** What the report says of the full suite: its line, and whether it stops the pull
    request. A report that does not name the commit proves nothing, and that is told;
    after a merge of the target (`rounds` > 0) its suite is owed. */
const reportSuite = (cwd, { commit, text }, rounds) => {
	const found = SUITE.exec(text);
	if (found === null)
		return {
			lines: [
				"suite: not shown: the report has no `- Full suite:` line with a commit and an exit code",
			],
			// After a merge of the target, a suite from before it may be all there is.
			isOwed: rounds > 0,
		};
	const [, named, exit] = found;
	const at = commitAt(cwd, named);
	if (at !== commit)
		return {
			lines: [`suite: ran at ${named.slice(0, 7)}, not at this commit`],
			isOwed: true,
		};
	return exit === "0"
		? { lines: [`suite: passed at ${named.slice(0, 7)}`] }
		: { lines: [`suite: failed (exit ${exit})`], isOwed: true };
};

const UNRECORDED =
	"suite: full suite not proven by a record: set suite.command (odin init --suite)";

/** Without a report: nothing to say with no suite configured, else a stop that names
    the missing report. */
const unreported = ({ state }) =>
	state === "unconfigured"
		? { lines: [] }
		: {
				lines: [
					"suite: not checked: no validation report was given, so no commit is named",
				],
				isOwed: true,
				step: "/odin:validate, then run this check again with --validation <report>",
			};

/** With a suite configured only the run record proves it on `commit`, the report's line
    shown as a citation; with none, the report's line decides, and that no record proves
    it is said. A record that cannot be read is broken. */
const suiteOf = (cwd, validated, rounds) => {
	const proof = suiteProofAt(cwd, { commit: validated.commit });
	if (proof.state === "broken")
		throw new Error(`the full-suite record: ${proof.why}`);
	if (validated.text === null) return unreported(proof);
	const said = reportSuite(cwd, validated, rounds);
	if (proof.state === "unconfigured")
		return { ...said, lines: [...said.lines, UNRECORDED] };
	const cited = said.lines.map((line) =>
		line
			.replace(/^suite: /, "suite: the report says: ")
			.concat(" (a citation, not proof)"),
	);
	const lines = [`suite: ${proof.state}: ${proof.why}`, ...cited];
	return proof.state === "proven"
		? { lines }
		: {
				lines,
				isOwed: true,
				step: `/odin:validate (run \`${proof.next}\` on this very commit and write a new report)`,
			};
};

const mergeStep = ({ base }, rounds) =>
	rounds < ROUNDS
		? shellLine(["git", "merge", "--no-ff", "--no-edit", base])
		: `none (the developer decides: ${base} moved again after ${rounds} merges. Either hold other merges into it and merge once more, or open the pull request behind it, with the missing commits named in the body)`;

/** The step when the remote's tip could not be fetched: nothing to merge yet. */
const refetchStep = ({ base }) =>
	`none (fetch ${base} again, then run this check again)`;

/** The remote's tip that could not be fetched, unless `commit` already holds it. */
const unfetchedMissing = (cwd, { base, unfetched }, commit) =>
	commitAt(cwd, unfetched) !== null && isAncestor(cwd, unfetched, commit)
		? []
		: [`${unfetched.slice(0, 7)} (the tip of ${base} now, not fetched)`];

const missingOf = (cwd, target, commit) => {
	if (target.unfetched !== undefined)
		return unfetchedMissing(cwd, target, commit);
	// The target's commits that `commit` lacks; throws when a cut history cannot tell.
	const { tip } = target;
	if (isAncestor(cwd, tip, commit)) return [];
	const shallow = ["rev-parse", "--is-shallow-repository"];
	if (ask(cwd, shallow, "cannot read the repository") === "true")
		throw new Error(
			"the history here is shallow and cannot tell: run git fetch --unshallow",
		);
	return commitsOf(cwd, [tip, `^${commit}`]);
};

const stateOf = (missing, { unchecked }) => {
	if (missing.length > 0) return "stale";
	return unchecked === undefined ? "fresh" : "unchecked";
};

const missingLines = (missing) =>
	missing.length === 0
		? []
		: [
				`missing: ${countOf(missing.length)}`,
				...missing.slice(0, SHOWN).map((line) => `- ${line}`),
			];

const run = (argv, cwd) => {
	const opts = parseArgs(argv);
	const validated = validatedOf(cwd, opts);
	const { commit } = validated;
	const target = targetOf(cwd, opts);
	const missing = missingOf(cwd, target, commit);
	const isStale = missing.length > 0;
	const rounds =
		target.tip === null
			? { all: 0, atEnd: 0 }
			: roundsOf(cwd, target.tip, commit);
	const suite = suiteOf(cwd, validated, rounds.all);
	const lines = [
		`state: ${stateOf(missing, target)}`,
		`base: ${target.base}`,
		`validated: ${commit}`,
		...(target.unchecked === undefined
			? []
			: [`unchecked: ${target.unchecked}`]),
		...localNote(cwd, opts, target, commit),
		...(rounds.all > 0 && !isStale
			? [
					`note: the feature merged ${target.base}: the question says so, and that a yes accepts the combined result`,
				]
			: []),
		...suite.lines,
		...missingLines(missing),
	];
	const next = nextOf({ target, rounds: rounds.atEnd, isStale, suite });
	if (next !== null) lines.push(`next: ${next}`);
	return { text: `${lines.join("\n")}\n`, exitCode: next === null ? 0 : 1 };
};

/** The one step to take, or null when the pull request may go on. */
const nextOf = ({ target, rounds, isStale, suite }) => {
	if (isStale)
		return (target.unfetched === undefined ? mergeStep : refetchStep)(
			target,
			rounds,
		);
	if (!suite.isOwed) return null;
	return (
		suite.step ??
		"/odin:validate (run the full suite on this very commit and write a new report)"
	);
};

if (isMain(import.meta.url)) {
	try {
		const { text, exitCode } = run(process.argv.slice(2), process.cwd());
		process.stdout.write(text);
		process.exitCode = exitCode;
	} catch (err) {
		process.stderr.write(`target-base: broken: ${err?.message ?? err}\n`);
		process.exitCode = 2;
	}
}
