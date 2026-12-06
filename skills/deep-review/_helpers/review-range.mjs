// review-range.mjs — scope resolution helper for the code-review skill.
//
// LLM-invoked (not render-time substituted). The LLM derives the scope spec
// from `$ARGUMENTS` (or `ask_user_question` clarification) and runs:
//
//   node "${CLAUDE_PLUGIN_ROOT}/skills/deep-review/_helpers/review-range.mjs" "<scope-spec>"
//
// Accepted <scope-spec> values:
//   auto                — empty-scope-default: feature branch vs default branch, first-parent
//   commit              — review the most recent commit (working-tree-style, HEAD)
//   staged              — files staged for commit (git diff --cached)
//   working             — files with unstaged changes only (git diff)
//   modified            — every tracked file differing from HEAD (git diff HEAD; staged + unstaged, no untracked)
//   <hash>              — single commit (~7+ hex chars)
//   <A>..<B>            — range; A is verified ancestor of B, swapped if reversed
//   <h1>,<h2>,<h3>      — comma- or whitespace-separated commit list; helper finds endpoints
//   <branch-name>       — assumed PR branch checked out at HEAD (a branch checked out in
//                         another worktree is refused with `worktree:` naming its path)
//
// Output (labeled key/value lines, then `---changed-files---` block):
//
//   default_branch: <name>|(unresolved)
//   strategy:       first-parent|working-tree|explicit-range|unrecognised
//   oldest:         <hash>|(n/a)
//   newest:         <hash>|(n/a)
//   base:           <hash>|(n/a)
//   tip:            <hash>|(n/a)
//   range:          <base>..<tip>|(n/a)
//   fp_flag:        --first-parent|(empty)
//   changed_files_manifest: <gitdir>/odin/code-review-files.json (complete categorized surface + shards;
//                                      under odin/, the state the .git write guard lets through)
//   large_change_set: yes|no; shard_count: N; prior_review: path|(none)
//   manifest_changed: yes|no          (any changed file is a dependency manifest/lockfile)
//   manifest_files: <comma list>      (only when manifest_changed: yes)
//   lockstep_self_review: yes|no      (sync-versions.js + uniform packages/*/package.json version + diff touches one)
//   dropped:        <n> file(s) with no net change  (explicit A..B only: files created and
//                                      then removed or renamed away inside the range;
//                                      gone at B with no net diff, so out of scope)
//   warnings:       <w1> | <w2>       (explicit A..B only: merge commits in range,
//                                      tip != HEAD, a failed net-change check)
//   worktree:       <path>            (only when a branch scope is checked out in another worktree)
//   note:           <reason>          (only when strategy=unrecognised)
//   ---changed-files---
//   <deduplicated file list, capped at 2000 entries OR 40 KB whichever first>
//   ---in-scope-files---
//   (identical to changed-files)   — explicit-range / working-tree strategies
//   <file list>                    — first-parent: union of the feature commits' OWN
//                                    diffs (back-merge sidecars drop out); commit-list
//                                    input iterates the user-named hashes instead
//   peer_pairs:     <N>|none — no code peers (<reason>)   (never an unexplained empty block)
//   ---peer-pairs---
//   new_file \t peer_file \t heuristic   — CODE files ADDED by the diff paired with an
//                                    existing code peer at HEAD (interface-impl | suffix |
//                                    stem); docs, config, migrations and anything under
//                                    .odin/ never pair; empty block when no pair matches
//   ---companion-candidates---
//   file \t driver=<changed file> \t support=N \t conf=R — files that historically
//                                    change together with a changed file (recent-history
//                                    co-occurrence) but are ABSENT from this diff: the
//                                    classic "you usually also update X" reviewer assist.
//                                    CANDIDATES for the Quality lens to check, never
//                                    findings. Commits inside the review range cannot
//                                    contribute (their files are all in ChangedFiles).
//
// ChangedFiles cap: 2000 lines OR 40 KB. Footer `(... N more files truncated ...)`
// when hit. Per R-1, helper output is sized for the Pi-bash-tool consumer; this
// helper is LLM-invoked so the 50 KB argument tail-truncation budget does not
// apply, but the cap keeps output manageable in context.
//
// Load-bearing comments preserved from the original code-review skill:
//   - For first-parent strategies (empty/PR-branch), OLDEST is ALREADY the
//     parent-of-first-feature-commit (computed via git merge-base), so BASE=OLDEST.
//     Do NOT compute BASE=OLDEST^ — that would skip a commit.
//   - For a single hash, BASE=HASH^ so the commit's own changes are reviewed.
//     For `A..B`, BASE=A, as in git: `A..B` excludes A.
//   - For commit-list input, BASE = parent of the OLDEST NAMED commit — the named
//     commits ARE the review set, and `A..B` excludes A, so passing the oldest
//     named commit itself as BASE silently drops its changes.
//   - --first-parent is orthogonal to --no-merges: the former prunes second-parent
//     subtrees from reachability; the latter drops merge commits themselves from
//     the log. Both flags are independently controllable in the consumer's git log.
//   - Always exit 0 (R-8) — unrecognised scope returns strategy=unrecognised with
//     `note:` so the LLM can ask the user via ask_user_question rather than fail.

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathChunks } from "../../_shared/git-path.mjs";
import {
	extOf,
	isGenerated,
	isManifest,
	isMedia,
	isMigration,
	isSource,
	isTest,
	isToolHome,
} from "../../_shared/source-vocab.mjs";
import { parseWorktreePorcelain } from "../../_shared/worktrees.mjs";

const CHANGED_FILES_LINE_CAP = 2000;
const CHANGED_FILES_BYTE_CAP = 40 * 1024;
const PEER_CAP_PER_FILE = 2; // each pair costs the peer-comparator two full file reads
const COMPANION_WINDOW = 300; // recent commits mined for co-change
const COMPANION_MIN_SUPPORT = 3; // companion must ride along in at least this many commits
const COMPANION_MIN_CONF = 0.4; // ...and in >= this share of its best driver's commits
const COMPANION_BULK_CAP = 30; // commits touching more files are bulk moves — poison co-change
const COMPANION_ROW_CAP = 10;
const REVIEW_SHARD_FILE_CAP = 60;
const REVIEW_SHARD_PATH_BYTE_CAP = 6000;

// Generated paths, media, manifests and migrations come from the shared owner
// (source-vocab.mjs, D15/D17), so review-range and the lane CLI read the same lists.
const pathCategory = (path) => {
	if (isGenerated(path)) return "generated-artifact";
	if (isMedia(path)) return "media";
	if (isTest(path)) return "test";
	if (isMigration(path)) return "migration";
	if (isSource(path)) return "source";
	if (extOf(path) === "md" || /(^|\/)docs?\//i.test(path)) return "docs";
	if (isManifest(path)) return "manifest";
	if (["json", "jsonc", "toml", "yaml", "yml"].includes(extOf(path)))
		return "config";
	return "other";
};

const isReviewExcluded = (path) => {
	const category = pathCategory(path);
	return category === "generated-artifact" || category === "media";
};

// Only code pairs with code: a range full of evidence, docs or config files gave
// dozens of stem-matched non-code pairs and no code ones. Code means the shared
// source category, outside the tool's own .odin/ folder (its evidence holds .mjs
// mutant scripts). Tests are filtered separately: they are never peers.
const isPeerCode = (path) =>
	pathCategory(path) === "source" && !isToolHome(path);

/** The `peer_pairs:` header value: the pair count, or a plain "no code peers"
    with the reason — so an empty block never reads as a silent clean result. */
const peerPairsStatus = (pairCount, codeFileCount) => {
	if (pairCount > 0) return String(pairCount);
	return codeFileCount > 0
		? `none — no code peers (${codeFileCount} added code file(s) matched no code file at HEAD)`
		: "none — no code peers (no added code files)";
};

const compatibleCompanionCategory = (left, right) =>
	pathCategory(left) === pathCategory(right) &&
	!isReviewExcluded(left) &&
	!isReviewExcluded(right);

const buildReviewShards = (files) => {
	if (files.length === 0) return [];
	if (
		files.length <= REVIEW_SHARD_FILE_CAP &&
		files.reduce((bytes, file) => bytes + Buffer.byteLength(file) + 1, 0) <=
			REVIEW_SHARD_PATH_BYTE_CAP
	) {
		const categories = new Set(files.map(pathCategory));
		return [
			{
				id: "shard-1",
				category:
					categories.size === 1 ? categories.values().next().value : "mixed",
				files: [...files],
			},
		];
	}
	const groups = new Map();
	for (const file of [...files].sort()) {
		const category = pathCategory(file);
		const topLevel = file.includes("/")
			? file.slice(0, file.indexOf("/"))
			: "root";
		const key = `${category}:${topLevel}`;
		if (!groups.has(key)) groups.set(key, []);
		groups.get(key).push(file);
	}
	const shards = [];
	for (const [group, groupedFiles] of [...groups].sort(([left], [right]) =>
		left.localeCompare(right),
	)) {
		let shardFiles = [];
		let pathBytes = 0;
		for (const file of groupedFiles) {
			const nextBytes = Buffer.byteLength(file) + 1;
			if (
				shardFiles.length > 0 &&
				(shardFiles.length >= REVIEW_SHARD_FILE_CAP ||
					pathBytes + nextBytes > REVIEW_SHARD_PATH_BYTE_CAP)
			) {
				shards.push({
					id: `shard-${shards.length + 1}`,
					category: group.slice(0, group.indexOf(":")),
					files: shardFiles,
				});
				shardFiles = [];
				pathBytes = 0;
			}
			shardFiles.push(file);
			pathBytes += nextBytes;
		}
		if (shardFiles.length > 0) {
			shards.push({
				id: `shard-${shards.length + 1}`,
				category: group.slice(0, group.indexOf(":")),
				files: shardFiles,
			});
		}
	}
	return shards;
};

const findPriorReview = (reviewedFiles) => {
	const root = safe(["rev-parse", "--show-toplevel"]);
	const branch = safe(["branch", "--show-current"]);
	if (!root || !branch) return "(none)";
	const directory = join(root, ".odin", "artifacts", "reviews");
	if (!existsSync(directory)) return "(none)";
	for (const name of readdirSync(directory)
		.filter((entry) => entry.endsWith(".json"))
		.sort()
		.reverse()) {
		const path = join(directory, name);
		try {
			const review = JSON.parse(readFileSync(path, "utf8"));
			if (
				review.review?.branch === branch &&
				baselineCovered(review, reviewedFiles)
			)
				return relative(root, path).replaceAll("\\", "/");
		} catch {
			// An unreadable prior artifact is not a compatible baseline.
		}
	}
	return "(none)";
};

const baselineCovered = (review, reviewedFiles) => {
	if (!Array.isArray(review.findings)) return false;
	const covered = new Set(reviewedFiles);
	return review.findings
		.filter((finding) => finding.status !== "withdrawn")
		.every((finding) => {
			const paths = (finding.evidence ?? []).map((evidence) => evidence.path);
			if (finding.file) paths.push(finding.file);
			return (
				paths.length > 0 &&
				paths.every((path) => covered.has(path.replaceAll("\\", "/")))
			);
		});
};

let gitRoot = null;
const gitCwd = () => {
	if (gitRoot == null) {
		try {
			gitRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "ignore"],
			}).trim();
		} catch {
			gitRoot = "";
		}
	}
	return gitRoot || undefined;
};

// core.quotepath=false: a non-ASCII path is printed as it is, never as git's quoted
// octal form, so every list names a real file.
const safe = (args, fb = "") => {
	try {
		return execFileSync("git", ["-c", "core.quotepath=false", ...args], {
			cwd: gitCwd(),
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
			maxBuffer: 64 * 1024 * 1024, // ls-tree/log on big repos exceed the 1 MiB default, which would silently return ""
		}).trim();
	} catch {
		return fb;
	}
};

const absGitPath = (p) =>
	(isAbsolute(p) ? p : resolve(gitCwd() || process.cwd(), p)).replaceAll(
		"\\",
		"/",
	);

const isAncestor = (a, b) => {
	try {
		execFileSync("git", ["merge-base", "--is-ancestor", a, b], {
			cwd: gitCwd(),
			stdio: ["ignore", "ignore", "ignore"],
		});
		return true;
	} catch {
		return false;
	}
};

const refExists = (ref) => {
	try {
		execFileSync("git", ["rev-parse", "--verify", "--quiet", ref], {
			cwd: gitCwd(),
			stdio: ["ignore", "ignore", "ignore"],
		});
		return true;
	} catch {
		return false;
	}
};

const resolveDefaultBranch = () => {
	const head = safe([
		"symbolic-ref",
		"--quiet",
		"--short",
		"refs/remotes/origin/HEAD",
	]);
	if (head) return head.replace(/^origin\//, "");
	if (refExists("main")) return "main";
	if (refExists("master")) return "master";
	return "(unresolved)";
};

const stripOuterQuotes = (s) =>
	s.replace(/^['"]/, "").replace(/['"]$/, "").trim();

const dedupChangedFiles = (raw) => {
	const seen = new Set();
	const lines = raw.split("\n");
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed) seen.add(trimmed);
	}
	return [...seen];
};

const formatChangedFiles = (files) => {
	let out = "";
	let count = 0;
	for (const f of files) {
		const next = `${f}\n`;
		if (out.length + next.length > CHANGED_FILES_BYTE_CAP) break;
		if (count >= CHANGED_FILES_LINE_CAP) break;
		out += next;
		count += 1;
	}
	if (count < files.length) {
		out += `(... ${files.length - count} more files truncated ...)\n`;
	}
	return out;
};

const UNAVAILABLE = "(unavailable)";

/** `<gitdir>/odin/<name>`, the state the .git write guard lets through, as git names it
    (a linked worktree's own gitdir). (unavailable) when git cannot name it, outside a
    repository: then nothing is written, never a made-up `.git` folder (odin#33). */
const odinStatePath = (name) => {
	const path = safe(["rev-parse", "--git-path", `odin/${name}`]);
	return path ? absGitPath(path) : UNAVAILABLE;
};

const result = {
	default_branch: resolveDefaultBranch(),
	strategy: "unrecognised",
	oldest: "(n/a)",
	newest: "(n/a)",
	base: "(n/a)",
	tip: "(n/a)",
	range: "(n/a)",
	fp_flag: "(empty)",
	patch_path: odinStatePath("code-review-patch.diff"),
	changed_files_manifest: odinStatePath("code-review-files.json"),
	note: "",
	changedFiles: "",
};

const argv = process.argv[2] ?? "";
const scope = stripOuterQuotes(argv);
const lower = scope.toLowerCase();
const defaultBranch = result.default_branch;
let commitListHashes = null; // user-named commit list — InScopeFiles iterates these, not the first-parent walk

const setFirstParent = (oldest, newest) => {
	result.strategy = "first-parent";
	result.oldest = oldest;
	result.newest = newest;
	result.base = oldest;
	result.tip = newest;
	result.range = `${oldest}..${newest}`;
	result.fp_flag = "--first-parent";
};

// A single hash reviews that commit itself (base = hash^, or a root-inclusive
// revision for a root commit); `A..B` keeps git's meaning and excludes A.
const setExplicitRange = (oldest, newest, { includeOldest = false } = {}) => {
	result.strategy = "explicit-range";
	result.oldest = oldest;
	result.newest = newest;
	const base = includeOldest ? safe(["rev-parse", `${oldest}^`]) : oldest;
	result.base = base || "(root)";
	result.tip = newest;
	result.range = base ? `${base}..${newest}` : newest;
	result.fp_flag = "(empty)";
};

const setWorkingTree = (oldest = "(n/a)", newest = "(n/a)") => {
	result.strategy = "working-tree";
	result.oldest = oldest;
	result.newest = newest;
	result.base = "(n/a)";
	result.tip = "(n/a)";
	result.range = "(n/a)";
	result.fp_flag = "(empty)";
};

const isHexHash = (s) => /^[0-9a-f]{4,40}$/i.test(s);

// The worktree (other than this one) that has `branch` checked out, or "".
// Every later step reads files from THIS checkout, so a branch living elsewhere
// is refused with its path instead of being reviewed against the wrong tree.
const worktreeOf = (branch) => {
	const here = resolve(gitCwd() || process.cwd());
	const entries = parseWorktreePorcelain(
		safe(["worktree", "list", "--porcelain"]),
	);
	const other = entries.find(
		(e) => e.branch === branch && resolve(e.path) !== here,
	);
	return other?.path ?? "";
};

// An explicit range lists every file any of its commits touched, so a file created and
// then removed or renamed away inside the range is listed though it is not there at B
// and has no net diff. Those leave the scope and are counted once in `dropped:`. When a
// git call fails nothing is dropped and a warning says so: a failed check never narrows
// the review.
let droppedNoNetChange = 0;
// The dropped files themselves: they leave the added list too, so no peer pair or
// peer count names a file that is not there at B.
let droppedFiles = new Set();
const netChangeCheckFailed = (files) => {
	result.warnings = [
		...(result.warnings ?? []),
		"net-change check failed, so files created and removed inside the range stay in scope",
	];
	return files;
};
const withoutNoNetChange = (files) => {
	if (result.base === "(root)") return files;
	const net = safe(
		["diff", "--name-only", "--no-renames", result.base, result.tip],
		null,
	);
	if (net === null) return netChangeCheckFailed(files);
	const netSet = new Set(net.split("\n"));
	const candidates = files.filter((f) => !netSet.has(f));
	if (candidates.length === 0) return files;
	const present = presentAtTip(candidates);
	if (present === null) return netChangeCheckFailed(files);
	const gone = new Set(candidates.filter((f) => !present.has(f)));
	droppedNoNetChange = gone.size;
	droppedFiles = gone;
	return files.filter((f) => !gone.has(f));
};

/** The `candidates` that exist at the tip, read one pathChunks chunk per git call; null
    when any call fails. */
function presentAtTip(candidates) {
	const present = new Set();
	for (const chunk of pathChunks(candidates)) {
		const atTip = safe(
			["ls-tree", "-r", "--name-only", result.tip, "--", ...chunk],
			null,
		);
		if (atTip === null) return null;
		for (const path of atTip.split("\n")) present.add(path);
	}
	return present;
}

// These warnings make the ways an explicit range widens or misreads a review
// visible instead of silent.
const explicitRangeWarnings = () => {
	const warnings = [];
	const merges = safe(["rev-list", "--merges", result.range])
		.split("\n")
		.filter(Boolean);
	if (merges.length > 0) {
		warnings.push(
			`range holds ${merges.length} merge commit(s) — changes merged in from other branches are in scope; for a feature branch run scope auto from its checkout`,
		);
	}
	if (result.tip !== safe(["rev-parse", "HEAD"])) {
		warnings.push(
			"range tip is not HEAD — agents read files from this checkout, not from the reviewed tip",
		);
	}
	return warnings;
};

if (defaultBranch === "(unresolved)" && (lower === "" || lower === "auto")) {
	result.strategy = "unrecognised";
	result.note =
		"default branch unresolved — pass an explicit scope or run `git remote set-head origin -a`";
} else if (lower === "" || lower === "auto") {
	const oldest = safe(["merge-base", defaultBranch, "HEAD"]);
	if (oldest) setFirstParent(oldest, safe(["rev-parse", "HEAD"]));
	else result.note = `merge-base ${defaultBranch}..HEAD failed`;
} else if (lower === "commit") {
	setWorkingTree(safe(["rev-parse", "HEAD"]), safe(["rev-parse", "HEAD"]));
} else if (lower === "staged" || lower === "working" || lower === "modified") {
	setWorkingTree();
} else if (scope.includes("..") && !scope.includes("...")) {
	const [a, b] = scope.split("..");
	if (refExists(a) && refExists(b)) {
		const aHash = safe(["rev-parse", a]);
		const bHash = safe(["rev-parse", b]);
		if (isAncestor(aHash, bHash)) setExplicitRange(aHash, bHash);
		else if (isAncestor(bHash, aHash)) setExplicitRange(bHash, aHash);
		else result.note = `neither ${a} nor ${b} is an ancestor of the other`;
		if (result.strategy === "explicit-range") {
			result.warnings = explicitRangeWarnings();
		}
	} else {
		result.note = `range endpoint(s) do not resolve: ${a}..${b}`;
	}
} else if (/[,\s]/.test(scope)) {
	const entries = scope.split(/[,\s]+/).filter(Boolean);
	const resolvedPairs = entries.map((h) => [
		h,
		safe(["rev-parse", "--verify", `${h}^{commit}`]),
	]);
	const bad = resolvedPairs.filter(([, r]) => !r).map(([h]) => h);
	const unique = [...new Set(resolvedPairs.map(([, r]) => r).filter(Boolean))];
	if (bad.length > 0) {
		// An unresolvable entry must fail the whole list — dropping it silently
		// narrows the review to fewer commits than the user named.
		result.note = `commit list has unresolvable entr${bad.length === 1 ? "y" : "ies"}: ${bad.join(", ")}`;
	} else if (unique.length < 2) {
		result.note = `commit list under-specified (need ≥2 distinct commits; got ${unique.length})`;
	} else {
		const topo = safe(["rev-list", "--topo-order", ...unique]).split("\n");
		const present = new Set(unique);
		const ordered = topo.filter((h) => present.has(h));
		// rev-list orders any input; prove the named commits sit on ONE ancestry
		// chain (each older entry an ancestor of the next newer) — otherwise
		// `oldest..newest` silently omits the side branches' changes.
		let linear = ordered.length === unique.length;
		for (let i = 0; linear && i < ordered.length - 1; i += 1) {
			if (!isAncestor(ordered[i + 1], ordered[i])) linear = false;
		}
		const oldestNamed = ordered.at(-1);
		const parent = linear ? safe(["rev-parse", `${oldestNamed}^`]) : "";
		if (!linear) {
			result.note = "commit list not on a single linear ancestry";
		} else if (!parent) {
			result.note = `oldest listed commit ${oldestNamed.slice(0, 12)} is a root commit — pass an explicit range instead`;
		} else {
			commitListHashes = [...ordered].reverse();
			setFirstParent(parent, ordered[0]);
		}
	}
} else if (isHexHash(scope) && refExists(scope)) {
	const hash = safe(["rev-parse", scope]);
	setExplicitRange(hash, hash, { includeOldest: true });
} else if (refExists(scope)) {
	const scopeHash = safe(["rev-parse", scope]);
	const headHash = safe(["rev-parse", "HEAD"]);
	const oldest =
		scopeHash === headHash ? safe(["merge-base", defaultBranch, "HEAD"]) : "";
	const worktree = scopeHash === headHash ? "" : worktreeOf(scope);
	if (worktree) {
		result.worktree = worktree;
		result.note = `branch ${scope} is checked out in another worktree (${worktree}) — run the review from that worktree; an A..B range from here reads this checkout's files`;
	} else if (scopeHash !== headHash) {
		result.note = `branch/ref ${scope} is not checked out at HEAD`;
	} else if (oldest) setFirstParent(oldest, headHash);
	else
		result.note = `merge-base ${defaultBranch}..HEAD failed for branch ${scope}`;
} else {
	result.note = `scope spec not recognised: ${scope}`;
}

// ChangedFiles + added files per strategy (arrays; the formatted block is derived).
let changedList = [];
let addedRaw = "";
if (result.strategy === "first-parent") {
	if (commitListHashes) {
		changedList = dedupChangedFiles(
			commitListHashes
				.map((hash) => safe(["show", hash, "--name-only", "--pretty=format:"]))
				.join("\n"),
		);
		addedRaw = commitListHashes
			.map((hash) =>
				safe([
					"show",
					hash,
					"--diff-filter=A",
					"--name-only",
					"--pretty=format:",
				]),
			)
			.join("\n");
	} else {
		changedList = dedupChangedFiles(
			safe([
				"log",
				result.range,
				"--first-parent",
				"--name-only",
				"--pretty=format:",
			]),
		);
		addedRaw = safe([
			"log",
			result.range,
			"--first-parent",
			"--no-merges",
			"--diff-filter=A",
			"--name-only",
			"--pretty=format:",
		]);
	}
} else if (result.strategy === "explicit-range") {
	changedList = withoutNoNetChange(
		dedupChangedFiles(
			safe(["log", result.range, "--name-only", "--pretty=format:"]),
		),
	);
	addedRaw = safe([
		"log",
		result.range,
		"--no-merges",
		"--diff-filter=A",
		"--name-only",
		"--pretty=format:",
	]);
} else if (result.strategy === "working-tree") {
	if (lower === "commit") {
		changedList = dedupChangedFiles(
			safe(["show", "HEAD", "--name-only", "--pretty=format:"]),
		);
		addedRaw = safe([
			"show",
			"HEAD",
			"--diff-filter=A",
			"--name-only",
			"--pretty=format:",
		]);
	} else if (lower === "staged") {
		changedList = dedupChangedFiles(safe(["diff", "--cached", "--name-only"]));
		addedRaw = safe(["diff", "--cached", "--diff-filter=A", "--name-only"]);
	} else if (lower === "modified") {
		// modified: every tracked file that differs from HEAD (staged + unstaged,
		// no untracked). Matches `git diff HEAD` semantics — what would be
		// committed by `git add -u && git commit`.
		changedList = dedupChangedFiles(safe(["diff", "HEAD", "--name-only"]));
		addedRaw = safe(["diff", "HEAD", "--diff-filter=A", "--name-only"]);
	} else {
		// working: unstaged only (matches git's "working tree" definition and
		// the skill's `git diff -U30` patch command — both exclude staged).
		changedList = dedupChangedFiles(safe(["diff", "--name-only"]));
		addedRaw = safe(["diff", "--diff-filter=A", "--name-only"]);
	}
}
const allChangedList = changedList;
const excludedList = allChangedList.filter(isReviewExcluded);
changedList = allChangedList.filter((file) => !isReviewExcluded(file));
result.changedFiles = formatChangedFiles(changedList);

// ---- InScopeFiles (DR Step 1.5, absorbed) -----------------------------------------
// first-parent: the union of the feature commits' OWN diffs — ChangedFiles reflects
// tree-reachability and is inflated on back-merged branches; InScopeFiles is what the
// developer actually authored, and the Step-6 pre-filter drops sidecar findings by it.
// Commit-list input iterates the user-named hashes (non-contiguous-list intent).
// explicit-range / working-tree: identical to ChangedFiles by definition.
let inScopeList = null; // null => identical to changed-files
if (result.strategy === "first-parent") {
	const hashes =
		commitListHashes ??
		safe(["log", result.range, "--first-parent", "--no-merges", "--pretty=%H"])
			.split("\n")
			.filter(Boolean);
	const set = new Set();
	for (const h of hashes) {
		for (const f of safe([
			"diff-tree",
			"--no-commit-id",
			"--name-only",
			"-r",
			h,
		]).split("\n")) {
			const t = f.trim();
			if (t && !isReviewExcluded(t)) set.add(t);
		}
	}
	inScopeList = [...set];
	const changedSet = new Set(changedList);
	if (
		inScopeList.length === changedList.length &&
		inScopeList.every((f) => changedSet.has(f))
	) {
		inScopeList = null; // no back-merge inflation — collapse to the identity marker
	}
}

// ---- ManifestChanged (DR Step 1.5, absorbed) --------------------------------------
const manifestFiles = changedList.filter(isManifest);

// ---- LockstepSelfReview (DR Step 1.5, absorbed) -----------------------------------
const lockstep = (() => {
	const top = safe(["rev-parse", "--show-toplevel"]);
	if (!top || !existsSync(join(top, "scripts/sync-versions.js"))) return false;
	if (!changedList.some((f) => /^packages\/[^/]+\/package\.json$/.test(f)))
		return false;
	const pkgs = safe(["ls-files", "packages/*/package.json"])
		.split("\n")
		.filter(Boolean);
	if (pkgs.length < 2) return false;
	const versions = new Set();
	for (const p of pkgs) {
		try {
			versions.add(
				JSON.parse(readFileSync(join(top, p), "utf-8")).version ?? "(none)",
			);
		} catch {
			return false; // an unparseable member package.json disqualifies lockstep
		}
	}
	return versions.size === 1;
})();

// ---- PeerPairs (DR Step 1.5, absorbed) --------------------------------------------
// Pair each file ADDED by the diff with an existing peer at HEAD. Heuristics, in
// priority order: interface-impl (I<Name>/<Name>.impl/<Name>{Abstract,Base,Protocol}),
// shared suffix from the peer-noun vocabulary, stem similarity (longest common
// substring / SHORTER stem >= 0.6, shared substring >= 4 chars — the shorter-stem
// denominator is what makes PhysicalProductSubscription <-> Subscription pair, per
// the skill's canonical example). Generic stems (index, utils, types, ...) never
// pair by stem: on a 5-letter stem three shared letters met the ratio, so
// AdminDashboard <-> i18n/index paired. Tests are never peers; capped per new file.
const PEER_SUFFIXES = [
	"Handler",
	"Service",
	"Repository",
	"Aggregate",
	"Reducer",
	"Controller",
	"Resolver",
	"Command",
	"Query",
	"Job",
	"Processor",
	"Strategy",
	"Policy",
	"Event",
	"Listener",
	"Subscriber",
	"Publisher",
	"Exception",
	"Eligibility",
	"Ability",
	"QueryParam",
	"Specification",
	"Factory",
	"Builder",
];
const STEM_MIN_SHARED = 4;
const GENERIC_STEMS = new Set([
	"index",
	"main",
	"mod",
	"lib",
	"util",
	"utils",
	"helper",
	"helpers",
	"type",
	"types",
	"constant",
	"constants",
	"__init__",
]);
const stemOf = (p) => {
	const b = p.slice(p.lastIndexOf("/") + 1);
	const dot = b.lastIndexOf(".");
	return dot <= 0 ? b : b.slice(0, dot);
};
const lcsLen = (a, b) => {
	// longest common substring, O(len(a)*len(b)) — stems are short
	let best = 0;
	let prev = new Array(b.length + 1).fill(0);
	for (let i = 1; i <= a.length; i += 1) {
		const cur = new Array(b.length + 1).fill(0);
		for (let j = 1; j <= b.length; j += 1) {
			if (a[i - 1] === b[j - 1]) {
				cur[j] = prev[j - 1] + 1;
				if (cur[j] > best) best = cur[j];
			}
		}
		prev = cur;
	}
	return best;
};
const similarStems = (ns, ps) => {
	const a = ns.toLowerCase();
	const b = ps.toLowerCase();
	if (GENERIC_STEMS.has(a) || GENERIC_STEMS.has(b)) return false;
	const shared = lcsLen(a, b);
	return (
		shared >= STEM_MIN_SHARED && shared / Math.min(a.length, b.length) >= 0.6
	);
};
const suffixOf = (stem) =>
	PEER_SUFFIXES.find((s) => stem.endsWith(s) && stem !== s) ?? null;
const interfaceImpl = (a, b) =>
	(a.startsWith("I") && /^[A-Z]/.test(a.slice(1)) && a.slice(1) === b) ||
	(b.startsWith("I") && /^[A-Z]/.test(b.slice(1)) && b.slice(1) === a) ||
	a === `${b}.impl` ||
	b === `${a}.impl` ||
	["Abstract", "Base", "Protocol"].some(
		(suf) => a === `${b}${suf}` || b === `${a}${suf}`,
	);
const peerPairs = [];
let peerCodeFiles = 0; // added code files the peer search looked at
if (addedRaw && result.strategy !== "unrecognised") {
	const added = dedupChangedFiles(addedRaw).filter(
		(f) => !droppedFiles.has(f) && !isTest(f) && isPeerCode(f),
	);
	peerCodeFiles = added.length;
	const headFiles =
		added.length > 0
			? safe(["ls-tree", "-r", "HEAD", "--name-only"])
					.split("\n")
					.filter(Boolean)
			: [];
	const addedSet = new Set(dedupChangedFiles(addedRaw));
	for (const nf of added) {
		const ns = stemOf(nf);
		const candidates = [];
		for (const pf of headFiles) {
			if (pf === nf || addedSet.has(pf) || isTest(pf) || !isPeerCode(pf))
				continue;
			const ps = stemOf(pf);
			if (interfaceImpl(ns, ps)) {
				candidates.push({ pf, heuristic: "interface-impl", rank: 0 });
				continue;
			}
			const nSuf = suffixOf(ns);
			if (nSuf && nSuf === suffixOf(ps) && ns !== ps) {
				candidates.push({ pf, heuristic: `suffix:${nSuf}`, rank: 1 });
				continue;
			}
			if (similarStems(ns, ps)) {
				candidates.push({ pf, heuristic: "stem", rank: 2 });
			}
		}
		candidates.sort((x, y) => x.rank - y.rank || x.pf.localeCompare(y.pf));
		for (const c of candidates.slice(0, PEER_CAP_PER_FILE)) {
			peerPairs.push(`${nf}\t${c.pf}\t${c.heuristic}`);
		}
	}
}

// ---- Companion candidates (DR "you usually also update X", absorbed) --------------
// Mine recent history for files that co-change with the diff's files but are absent
// from it. conf = P(companion | its strongest driver) over the window; bulk commits
// are skipped (a 50-file rename would make everything a companion of everything).
const companions = [];
if (changedList.length > 0 && result.strategy !== "unrecognised") {
	const raw = safe([
		"log",
		"--no-merges",
		`-n${COMPANION_WINDOW}`,
		"--name-only",
		"--pretty=format:%H",
	]);
	const commits = [];
	let cur = null;
	for (const line of raw.split("\n")) {
		const t = line.trim();
		if (/^[0-9a-f]{40}$/.test(t)) {
			cur = [];
			commits.push(cur);
		} else if (t && cur) cur.push(t);
	}
	const changedSet = new Set(changedList);
	const headSet = new Set(
		safe(["ls-tree", "-r", "HEAD", "--name-only"]).split("\n").filter(Boolean),
	);
	const driverAppearances = new Map();
	const co = new Map();
	for (const files of commits) {
		if (files.length === 0 || files.length > COMPANION_BULK_CAP) continue;
		const touched = files.filter((f) => changedSet.has(f));
		if (touched.length === 0) continue;
		for (const t of touched)
			driverAppearances.set(t, (driverAppearances.get(t) ?? 0) + 1);
		for (const f of files) {
			if (changedSet.has(f) || !headSet.has(f)) continue;
			if (
				isReviewExcluded(f) ||
				!touched.some((driver) => compatibleCompanionCategory(driver, f))
			)
				continue;
			if (!co.has(f)) co.set(f, { support: 0, drivers: new Map() });
			const e = co.get(f);
			e.support += 1;
			for (const t of touched) e.drivers.set(t, (e.drivers.get(t) ?? 0) + 1);
		}
	}
	const rows = [];
	for (const [f, e] of co) {
		let driver = null;
		let conf = 0;
		for (const [d, n] of e.drivers) {
			const c = n / (driverAppearances.get(d) ?? 1);
			if (c > conf || (c === conf && (driver === null || d < driver))) {
				conf = c;
				driver = d;
			}
		}
		if (e.support >= COMPANION_MIN_SUPPORT && conf >= COMPANION_MIN_CONF) {
			rows.push({ f, support: e.support, conf, driver });
		}
	}
	rows.sort(
		(a, b) =>
			b.conf - a.conf || b.support - a.support || a.f.localeCompare(b.f),
	);
	for (const r of rows.slice(0, COMPANION_ROW_CAP)) {
		companions.push(
			`${r.f}\tdriver=${r.driver}\tsupport=${r.support}\tconf=${r.conf.toFixed(2)}`,
		);
	}
}

const shards = buildReviewShards(changedList);
const priorReview = findPriorReview(inScopeList ?? changedList);
const manifest = {
	version: 1,
	scope,
	mode: lower,
	strategy: result.strategy,
	range: result.range,
	fpFlag: result.fp_flag === "--first-parent" ? result.fp_flag : null,
	commits: commitListHashes,
	changedFiles: changedList,
	inScopeFiles: inScopeList ?? changedList,
	excludedFiles: excludedList,
	files: changedList.map((path) => ({ path, category: pathCategory(path) })),
	shards,
	priorReview,
};
if (result.changed_files_manifest !== UNAVAILABLE) {
	try {
		mkdirSync(dirname(result.changed_files_manifest), { recursive: true });
		writeFileSync(
			result.changed_files_manifest,
			`${JSON.stringify(manifest, null, 2)}\n`,
			"utf8",
		);
	} catch {
		result.changed_files_manifest = UNAVAILABLE;
	}
}

const lines = [
	`default_branch: ${result.default_branch}`,
	`strategy:       ${result.strategy}`,
	`oldest:         ${result.oldest}`,
	`newest:         ${result.newest}`,
	`base:           ${result.base}`,
	`tip:            ${result.tip}`,
	`range:          ${result.range}`,
	`fp_flag:        ${result.fp_flag}`,
	`patch_path:     ${result.patch_path}`,
	`changed_files_manifest: ${result.changed_files_manifest}`,
	`reviewable_files_count: ${changedList.length}`,
	`excluded_files_count: ${excludedList.length}`,
	...(droppedNoNetChange
		? [`dropped:        ${droppedNoNetChange} file(s) with no net change`]
		: []),
	`large_change_set: ${changedList.length > REVIEW_SHARD_FILE_CAP ? "yes" : "no"}`,
	`shard_count: ${shards.length}`,
	"shard_strategy: category-directory-v1",
	`prior_review: ${priorReview}`,
	`manifest_changed: ${manifestFiles.length > 0 ? "yes" : "no"}`,
];
if (manifestFiles.length > 0)
	lines.push(`manifest_files: ${manifestFiles.join(", ")}`);
lines.push(`lockstep_self_review: ${lockstep ? "yes" : "no"}`);
lines.push(`peer_pairs: ${peerPairsStatus(peerPairs.length, peerCodeFiles)}`);
if (result.warnings?.length) {
	lines.push(`warnings:       ${result.warnings.join(" | ")}`);
}
if (result.worktree) lines.push(`worktree:       ${result.worktree}`);
if (result.strategy === "unrecognised" && result.note) {
	lines.push(`note:           ${result.note}`);
}
lines.push("---changed-files---");
const tail = [
	"---in-scope-files---",
	inScopeList === null
		? "(identical to changed-files)\n"
		: formatChangedFiles(inScopeList),
	"---peer-pairs---",
	peerPairs.length > 0 ? `${peerPairs.join("\n")}\n` : "",
	"---companion-candidates---",
	companions.length > 0 ? `${companions.join("\n")}\n` : "",
];
process.stdout.write(
	`${lines.join("\n")}\n${result.changedFiles}${tail.join("\n")}`,
);
