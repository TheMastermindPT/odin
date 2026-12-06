// review-range.test.mjs — scope-resolution tests for review-range.mjs, built on
// throwaway git repos. Pins the commit-list contract (BASE = parent of the oldest
// NAMED commit, so the oldest commit's own changes stay in the review — the
// 2026-08 regression), the unresolvable-entry and non-linear-list refusals, and
// the auto/explicit-range/working-tree strategies. No dependencies.
//
//   npx vitest run tests/review-range.test.mjs
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	it,
} from "vitest";
import { realPath } from "../skills/_shared/real-path.mjs";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const HELPER = join(
	join(
		dirname(fileURLToPath(import.meta.url)),
		"..",
		"skills",
		"deep-review",
		"_helpers",
	),
	"review-range.mjs",
);

const git = (repo, ...args) =>
	execFileSync("git", args, {
		cwd: repo,
		encoding: "utf-8",
		stdio: ["ignore", "pipe", "ignore"],
	}).trim();

const commit = (repo, file, msg) => {
	writeFileSync(join(repo, file), `${msg}\n`);
	git(repo, "add", ".");
	git(repo, "commit", "-q", "-m", msg);
	return git(repo, "rev-parse", "HEAD");
};

/** Run the helper, parse the labeled head lines + the three trailing blocks. */
const run = (repo, scope) => {
	const out = execFileSync("node", [HELPER, scope], {
		cwd: repo,
		encoding: "utf-8",
	});
	const [head, rest = ""] = out.split("---changed-files---\n");
	const kv = {};
	for (const line of head.trim().split("\n")) {
		const m = line.match(/^(\w+):\s+(.*)$/);
		if (m) kv[m[1]] = m[2];
	}
	const [changedPart, tail = ""] = rest.split("---in-scope-files---\n");
	const [inScopePart, tail2 = ""] = tail.split("---peer-pairs---\n");
	const [peerPart, companionPart = ""] = tail2.split(
		"---companion-candidates---\n",
	);
	const listOf = (t) =>
		t
			.split("\n")
			.map((s) => s.trim())
			.filter(Boolean);
	kv.files = listOf(changedPart);
	kv.inScope = listOf(inScopePart);
	kv.peers = listOf(peerPart);
	kv.companions = listOf(companionPart);
	return kv;
};
const IDENTICAL = "(identical to changed-files)";

/** The shared throwaway repo's commits, built once before its test (W4h E). */
const buildSharedRepo = () => {
	const repo = mkdtempSync(join(tmpdir(), "review-range-"));
	git(repo, "init", "-q", "-b", "main");
	git(repo, "config", "user.email", "t@t.test");
	git(repo, "config", "user.name", "t");
	git(repo, "config", "commit.gpgsign", "false");

	const c1 = commit(repo, "a.txt", "C1 root");
	const c2 = commit(repo, "b.txt", "C2");
	const c3 = commit(repo, "c.txt", "C3");
	const c4 = commit(repo, "d.txt", "C4");
	// Side branch off the root — NOT an ancestor/descendant of C3.
	git(repo, "checkout", "-q", "-b", "side", c1);
	const x1 = commit(repo, "x.txt", "X1 side");
	// Feature branch off C2, two commits; stays checked out for the auto tests.
	git(repo, "checkout", "-q", "-b", "feat", c2);
	commit(repo, "f1.txt", "F1 feat");
	const f2 = commit(repo, "f2.txt", "F2 feat");
	return { repo, c1, c2, c3, c4, x1, f2 };
};

// The shared-repo test alone runs about 50 s and once timed out at 120 s in a full
// Windows run: its limit covers about 3x that, and its repo has its own (W4h E).
const SHARED_TIMEOUT = scaled(180_000);

describe("review-range", () => {
	let shared;
	beforeAll(() => {
		shared = buildSharedRepo();
	}, SHARED_TIMEOUT);
	afterAll(() => {
		if (shared) rmSync(shared.repo, { recursive: true, force: true });
	});

	it(
		"resolves every review scope on one shared throwaway repo (auto, commit lists, ranges, working tree, peers, companions)",
		() => {
			const { repo, c1, c2, c3, c4, x1, f2 } = shared;

			// ── auto / empty / branch-name: first-parent from merge-base(main, HEAD) ──
			{
				mkdirSync(join(repo, ".odin", "artifacts", "reviews"), {
					recursive: true,
				});
				writeFileSync(
					join(repo, ".odin", "artifacts", "reviews", "2026-08-01_prior.json"),
					JSON.stringify({
						review: { branch: "feat", scope: "main..HEAD" },
						findings: [],
					}),
				);
				for (const scope of ["auto", "", "feat"]) {
					const r = run(repo, scope);
					assert.equal(
						r.strategy,
						"first-parent",
						`scope "${scope}" is first-parent`,
					);
					assert.equal(r.base, c2, `scope "${scope}" base = merge-base (C2)`);
					assert.equal(r.tip, f2, `scope "${scope}" tip = F2`);
					assert.equal(
						r.fp_flag,
						"--first-parent",
						`scope "${scope}" carries the fp flag`,
					);
					assert.ok(
						r.files.includes("f1.txt") && r.files.includes("f2.txt"),
						`scope "${scope}" lists both feature files`,
					);
					assert.ok(
						!r.files.includes("b.txt"),
						`scope "${scope}" excludes the merge-base commit's own files`,
					);
				}
				assert.ok(
					run(repo, "auto").patch_path.includes("code-review-patch.diff"),
					"patch_path is emitted",
				);
				assert.match(
					run(repo, "auto").prior_review,
					/2026-08-01_prior\.json$/,
					"latest review for the active branch is announced as baseline",
				);
				const narrowerBaseline = join(
					repo,
					".odin",
					"artifacts",
					"reviews",
					"2026-08-02_broader.json",
				);
				writeFileSync(
					narrowerBaseline,
					JSON.stringify({
						review: { branch: "feat" },
						findings: [
							{
								id: "Q1",
								evidence: [{ path: "unreviewed.txt", startLine: 1 }],
							},
						],
					}),
				);
				assert.match(
					run(repo, "auto").prior_review,
					/2026-08-01_prior\.json$/,
					"a review of unrelated files cannot resolve an omitted prior finding",
				);
				rmSync(narrowerBaseline);
				const inactive = run(repo, "main");
				assert.equal(
					inactive.strategy,
					"unrecognised",
					"an existing but inactive branch is rejected",
				);
				assert.match(inactive.note, /not checked out at HEAD/);
				const wtPath = join(repo, "..", `${basename(repo)}-wt`);
				git(repo, "worktree", "add", "-q", wtPath, "main");
				const elsewhere = run(repo, "main");
				assert.equal(
					elsewhere.strategy,
					"unrecognised",
					"a branch in another worktree is still refused here",
				);
				assert.match(
					elsewhere.note,
					/checked out in another worktree/,
					"the refusal names the worktree, not a generic not-at-HEAD",
				);
				assert.equal(
					resolve(elsewhere.worktree),
					// git names the worktree canonically (long, under an 8.3 TEMP).
					realPath(wtPath),
					"the worktree path is emitted so the review can run from there",
				);
				git(repo, "worktree", "remove", "--force", wtPath);
			}

			// ── commit list: BASE = parent of the oldest NAMED commit (regression pin) ──
			{
				for (const scope of [`${c2},${c3}`, `${c2} ${c3}`]) {
					const r = run(repo, scope);
					assert.equal(
						r.strategy,
						"first-parent",
						"commit list is first-parent",
					);
					assert.equal(
						r.base,
						c1,
						"base = C2^ (parent of the oldest NAMED commit)",
					);
					assert.equal(
						r.range,
						`${c1}..${c3}`,
						"range spans parent-of-oldest..newest",
					);
					assert.ok(
						r.files.includes("b.txt"),
						"the OLDEST named commit's own changes are IN scope (the bug)",
					);
					assert.ok(
						r.files.includes("c.txt"),
						"the newest named commit's changes are in scope",
					);
					assert.ok(
						!r.files.includes("d.txt"),
						"commits after the newest named stay out of scope",
					);
					assert.deepEqual(
						r.inScope,
						[IDENTICAL],
						"named commits' own diffs == changed set → identity marker",
					);
				}
				const nonContiguous = run(repo, `${c2},${c4}`);
				assert.deepEqual(
					nonContiguous.files.sort(),
					["b.txt", "d.txt"],
					"unnamed intermediate commits stay out of scope",
				);
				const nonContiguousManifest = JSON.parse(
					readFileSync(
						resolve(repo, nonContiguous.changed_files_manifest),
						"utf8",
					),
				);
				assert.deepEqual(
					nonContiguousManifest.commits,
					[c2, c4],
					"manifest preserves the exact named commits",
				);
			}

			// ── commit-list refusals: every degrade is a DISTINCT note, never a silent narrow ──
			{
				const root = run(repo, `${c1},${c3}`);
				assert.equal(root.strategy, "unrecognised", "root-commit list refuses");
				assert.match(
					root.note,
					/root commit/,
					"root-commit note names the reason",
				);

				const bad = run(repo, `${c2},deadbeef`);
				assert.equal(
					bad.strategy,
					"unrecognised",
					"unresolvable entry refuses the WHOLE list",
				);
				assert.match(
					bad.note,
					/unresolvable entry: deadbeef/,
					"note names the bad entry",
				);

				const forked = run(repo, `${c3},${x1}`);
				assert.equal(
					forked.strategy,
					"unrecognised",
					"cross-branch list refuses",
				);
				assert.match(forked.note, /linear ancestry/, "non-linear note");

				const dup = run(repo, `${c2},${c2}`);
				assert.equal(
					dup.strategy,
					"unrecognised",
					"duplicate-only list refuses",
				);
				assert.match(dup.note, /under-specified/, "under-specified note");

				const prose = run(repo, "please review my changes");
				assert.equal(prose.strategy, "unrecognised", "prose refuses");
				assert.match(
					prose.note,
					/unresolvable entr/,
					"prose lands on the unresolvable-entries note",
				);
			}

			// ── explicit range: A..B excludes A, as in git; single hash: BASE = hash^ ──
			{
				for (const scope of [`${c2}..${c4}`, `${c4}..${c2}`]) {
					const r = run(repo, scope);
					assert.equal(
						r.strategy,
						"explicit-range",
						`"${scope}" is explicit-range`,
					);
					assert.equal(
						r.base,
						c2,
						`"${scope}" base = OLDEST, as git reads A..B`,
					);
					assert.equal(
						r.range,
						`${c2}..${c4}`,
						`"${scope}" range = oldest..newest (reversed input swapped)`,
					);
					assert.equal(
						r.fp_flag,
						"(empty)",
						"explicit range carries no fp flag",
					);
					assert.deepEqual(
						[...r.files].sort(),
						["c.txt", "d.txt"],
						`"${scope}" reviews the commits after OLDEST, never OLDEST itself`,
					);
				}
				const single = run(repo, c3);
				assert.equal(
					single.strategy,
					"explicit-range",
					"single hash is explicit-range",
				);
				assert.equal(
					single.range,
					`${c2}..${c3}`,
					"single-hash range = hash^..hash",
				);
				assert.deepEqual(
					single.files,
					["c.txt"],
					"single hash lists exactly its own files",
				);
				const rootSingle = run(repo, c1);
				assert.equal(
					rootSingle.range,
					c1,
					"a root hash uses a root-inclusive revision",
				);
				assert.deepEqual(
					rootSingle.files,
					["a.txt"],
					"a root hash includes the root commit's changes",
				);
				const rootRange = run(repo, `${c1}..${c4}`);
				assert.equal(
					rootRange.range,
					`${c1}..${c4}`,
					"a range starting at root excludes the root, as git does",
				);
				assert.deepEqual(rootRange.files.sort(), ["b.txt", "c.txt", "d.txt"]);
			}

			// ── working-tree strategies + manifest/lockstep flags ──
			{
				git(repo, "checkout", "-q", "main");
				const head = run(repo, "commit");
				assert.equal(head.strategy, "working-tree", "commit is working-tree");
				assert.deepEqual(head.files, ["d.txt"], "commit lists HEAD's files");
				assert.deepEqual(
					head.inScope,
					[IDENTICAL],
					"working-tree in-scope = changed by definition",
				);

				appendFileSync(join(repo, "a.txt"), "edit\n");
				const working = run(repo, "working");
				assert.deepEqual(
					working.files,
					["a.txt"],
					"working lists the unstaged edit",
				);
				assert.equal(working.manifest_changed, "no", "a.txt is not a manifest");
				assert.equal(
					working.lockstep_self_review,
					"no",
					"no sync-versions.js → no lockstep",
				);
				assert.deepEqual(
					run(repo, "staged").files,
					[],
					"staged is empty before git add",
				);
				git(repo, "add", "a.txt");
				assert.deepEqual(
					run(repo, "staged").files,
					["a.txt"],
					"staged lists the staged edit",
				);
				assert.deepEqual(
					run(repo, "working").files,
					[],
					"working is empty once fully staged",
				);
				assert.deepEqual(
					run(repo, "modified").files,
					["a.txt"],
					"modified lists staged+unstaged vs HEAD",
				);
				git(repo, "reset", "-q", "--hard");

				commit(repo, "package.json", '{"name":"t","version":"1.0.0"}');
				appendFileSync(join(repo, "package.json"), "\n");
				const manifest = run(repo, "working");
				assert.equal(
					manifest.manifest_changed,
					"yes",
					"touched package.json flips the gate",
				);
				assert.equal(
					manifest.manifest_files,
					"package.json",
					"manifest file named",
				);
				git(repo, "reset", "-q", "--hard");
			}

			// ── InScopeFiles: back-merge inflation drops sidecar files ──
			{
				git(repo, "checkout", "-q", "feat");
				assert.equal(
					run(repo, `${c2}..feat`).warnings,
					undefined,
					"a plain feature range ending at HEAD carries no warning",
				);
				git(repo, "merge", "-q", "main", "-m", "back-merge main");
				commit(repo, "f3.txt", "F3 after back-merge");
				const widened = run(repo, "main..feat");
				assert.equal(widened.strategy, "explicit-range");
				assert.match(
					widened.warnings,
					/1 merge commit/,
					"a range holding a back-merge warns that other branches' changes are in scope",
				);
				assert.doesNotMatch(
					widened.warnings,
					/default branch/,
					"a range starting at the default branch no longer includes its tip, so it needs no warning",
				);
				assert.ok(
					!run(repo, "main..feat").files.includes("package.json"),
					"main..feat leaves out main's own tip commit",
				);
				assert.match(
					run(repo, `${c1}..${c2}`).warnings,
					/tip is not HEAD/,
					"a range whose tip is not checked out warns that file reads come from this checkout",
				);
				const r = run(repo, "auto");
				assert.equal(
					r.strategy,
					"first-parent",
					"back-merged feature branch still first-parent",
				);
				for (const f of ["c.txt", "d.txt", "package.json"]) {
					assert.ok(
						r.files.includes(f),
						`ChangedFiles inflated by the back-merge sidecar ${f}`,
					);
				}
				assert.deepEqual(
					[...r.inScope].sort(),
					["f1.txt", "f2.txt", "f3.txt"],
					"InScopeFiles = the feature commits' OWN diffs — sidecars dropped",
				);
			}

			// ── PeerPairs: added file paired with an existing suffix peer at HEAD ──
			{
				git(repo, "checkout", "-q", "main");
				commit(repo, "OrderService.ts", "peer service");
				commit(repo, "OrderService.test.ts", "peer test");
				const added = commit(repo, "PaymentService.ts", "new service");
				const r = run(repo, added);
				assert.deepEqual(
					r.peers,
					["PaymentService.ts\tOrderService.ts\tsuffix:Service"],
					"added file pairs with the suffix peer; the peer's TEST file is never a peer",
				);
				assert.deepEqual(
					run(repo, "commit").peers,
					r.peers,
					"working-tree `commit` scope finds the same pair",
				);
				const noAdds = run(repo, `${c2},${c3}`);
				assert.deepEqual(
					noAdds.peers,
					[],
					"modified-only scopes emit no pairs",
				);
			}

			// ── PeerPairs: incompatible file categories never pair by stem/suffix ──
			{
				for (const directory of ["docs", "public", "src"]) {
					mkdirSync(join(repo, directory), { recursive: true });
				}
				commit(repo, "docs/LegacyService.md", "legacy docs");
				commit(repo, "public/LegacyService.png", "image placeholder");
				const added = commit(
					repo,
					"src/LegacyService.ts",
					"new source service",
				);
				const r = run(repo, added);
				assert.ok(
					!r.peers.some(
						(row) =>
							row.includes("docs/LegacyService.md") ||
							row.includes("public/LegacyService.png"),
					),
					"source files never pair with docs or media that merely share a stem",
				);
			}

			// ── PeerPairs: stem similarity needs a real shared name, not a generic stem ──
			{
				mkdirSync(join(repo, "src", "i18n"), { recursive: true });
				commit(repo, "src/i18n/index.ts", "generic index");
				commit(repo, "src/Subscription.ts", "stem peer");
				const dashboard = run(
					repo,
					commit(repo, "src/AdminDashboard.tsx", "new page"),
				);
				assert.ok(
					!dashboard.peers.some((row) => row.includes("src/i18n/index.ts")),
					"a generic stem (index) never pairs on three shared letters",
				);
				const physical = run(
					repo,
					commit(
						repo,
						"src/PhysicalProductSubscription.ts",
						"new subscription",
					),
				);
				assert.ok(
					physical.peers.includes(
						"src/PhysicalProductSubscription.ts\tsrc/Subscription.ts\tstem",
					),
					"a long shared stem still pairs",
				);
			}

			// ── Small homogeneous scopes preserve their category for lens dispatch ──
			{
				appendFileSync(
					join(repo, "docs", "LegacyService.md"),
					"docs-only edit\n",
				);
				const r = run(repo, "working");
				const manifest = JSON.parse(
					readFileSync(resolve(repo, r.changed_files_manifest), "utf8"),
				);
				assert.equal(
					manifest.shards[0].category,
					"docs",
					"docs-only scope does not become mixed",
				);
				git(repo, "reset", "-q", "--hard");
			}

			// ── Review manifest: generated artifacts are excluded and every shard is bounded ──
			{
				mkdirSync(join(repo, ".odin", "artifacts", "reviews"), {
					recursive: true,
				});
				writeFileSync(
					join(repo, ".odin", "artifacts", "reviews", "self.md"),
					"review output\n",
				);
				mkdirSync(join(repo, "src", "bulk"), { recursive: true });
				for (let i = 0; i < 61; i += 1) {
					writeFileSync(
						join(repo, "src", "bulk", `file-${String(i).padStart(2, "0")}.ts`),
						`export const value${i} = ${i};\n`,
					);
				}
				for (let i = 0; i < 40; i += 1) {
					writeFileSync(
						join(
							repo,
							"src",
							"bulk",
							`long-${String(i).padStart(2, "0")}-${"x".repeat(145)}.ts`,
						),
						`export const longValue${i} = ${i};\n`,
					);
				}
				git(repo, "add", ".");
				git(repo, "commit", "-q", "-m", "large review fixture");
				const r = run(repo, "commit");
				assert.equal(
					r.excluded_files_count,
					"1",
					"Odin review output is excluded from code review files",
				);
				assert.ok(
					!r.files.some((file) => file.startsWith(".odin/artifacts/")),
					"excluded artifact stays out of ChangedFiles",
				);
				assert.equal(
					r.large_change_set,
					"yes",
					"more than one shard marks a large change set",
				);
				assert.ok(
					Number(r.shard_count) > 1,
					"61 source files are partitioned into multiple shards",
				);
				const manifest = JSON.parse(
					readFileSync(resolve(repo, r.changed_files_manifest), "utf8"),
				);
				assert.equal(manifest.version, 1, "manifest schema is versioned");
				assert.equal(
					manifest.excludedFiles.length,
					1,
					"manifest preserves excluded paths for audit",
				);
				assert.ok(
					manifest.shards.every((shard) => shard.files.length <= 60),
					"every shard respects the file cap",
				);
				assert.ok(
					manifest.shards.every(
						(shard) =>
							shard.files.reduce(
								(bytes, file) => bytes + Buffer.byteLength(file) + 1,
								0,
							) <= 6000,
					),
					"every shard keeps its Git pathspec below the Windows-safe byte cap",
				);
				assert.deepEqual(
					manifest.shards.flatMap((shard) => shard.files).sort(),
					manifest.changedFiles.slice().sort(),
					"shards cover every reviewable changed file exactly once",
				);
			}

			// ── Companion candidates: co-change history flags the missing usual partner ──
			{
				for (let i = 0; i < 3; i += 1) {
					writeFileSync(join(repo, "pair-a.txt"), `a${i}\n`);
					writeFileSync(join(repo, "pair-b.txt"), `b${i}\n`);
					git(repo, "add", ".");
					git(repo, "commit", "-q", "-m", `pair change ${i}`);
				}
				appendFileSync(join(repo, "pair-a.txt"), "solo edit\n");
				const r = run(repo, "working");
				assert.deepEqual(
					r.companions,
					["pair-b.txt\tdriver=pair-a.txt\tsupport=3\tconf=1.00"],
					"the historical partner absent from the diff is flagged as a companion candidate",
				);
				git(repo, "reset", "-q", "--hard");
				appendFileSync(join(repo, "d.txt"), "unrelated edit\n");
				assert.deepEqual(
					run(repo, "working").companions,
					[],
					"no co-change history → no companions",
				);
				git(repo, "reset", "-q", "--hard");
			}
		},
		SHARED_TIMEOUT,
	);

	// A range full of evidence files once gave dozens of evidence/doc pairs and no
	// code ones: only code pairs, and the tool's own .odin/ folder is never a peer.
	describe("peer pairs", () => {
		let repo;
		const write = (file, body) => {
			mkdirSync(join(repo, dirname(file)), { recursive: true });
			writeFileSync(join(repo, file), `${body}\n`);
		};
		const commitAll = (msg) => {
			git(repo, "add", ".");
			git(repo, "commit", "-q", "-m", msg);
			return git(repo, "rev-parse", "HEAD");
		};
		beforeEach(() => {
			repo = mkdtempSync(join(tmpdir(), "review-range-peers-"));
			git(repo, "init", "-q", "-b", "main");
			git(repo, "config", "user.email", "t@t.test");
			git(repo, "config", "user.name", "t");
			git(repo, "config", "commit.gpgsign", "false");
			write(".odin/evidence/S1-candidate-review-round1.md", "round 1");
			write(".odin/evidence/S1-mutant-script.mjs", "export {}");
			write("docs/S1-checklist.md", "checklist");
			write("config/featureFlags.json", "{}");
			write("src/ShippingService.ts", "peer");
			commitAll("evidence and docs peers");
		});
		afterEach(() => rmSync(repo, { recursive: true, force: true }));

		it(
			"never pairs evidence, docs or config, and says there are no code peers",
			() => {
				write(".odin/evidence/S2-candidate-review-round1.md", "round 1");
				write(".odin/evidence/S2-mutant-script.mjs", "export {}");
				write("docs/S2-checklist.md", "checklist");
				write("config/featureFlagz.json", "{}");
				const r = run(repo, commitAll("evidence only"));
				assert.deepEqual(
					r.peers,
					[],
					"evidence, docs and config files never pair — and an .mjs under .odin/ is not code",
				);
				assert.equal(
					r.peer_pairs,
					"none — no code peers (no added code files)",
					"an empty peer list says so plainly instead of an empty block",
				);
			},
			TEST_TIMEOUT,
		);

		it(
			"pairs the code file in a mixed range and leaves the evidence out",
			() => {
				write(".odin/evidence/S3-candidate-review-round1.md", "round 1");
				write("src/BillingService.ts", "new");
				const r = run(repo, commitAll("code plus evidence"));
				assert.deepEqual(r.peers, [
					"src/BillingService.ts\tsrc/ShippingService.ts\tsuffix:Service",
				]);
				assert.equal(r.peer_pairs, "1");
			},
			TEST_TIMEOUT,
		);

		it(
			"names the added code files that found no code peer",
			() => {
				write("src/Ledger.ts", "new");
				const r = run(repo, commitAll("lone code file"));
				assert.deepEqual(r.peers, []);
				assert.equal(
					r.peer_pairs,
					"none — no code peers (1 added code file(s) matched no code file at HEAD)",
				);
			},
			TEST_TIMEOUT,
		);
	});
});

// W4a F (#8): an explicit A..B range listed files created and then removed or renamed
// away inside the range. They do not exist at B and have no net diff, so they are not
// in scope; a file deleted from A, or changed and reverted, still is.
describe("review-range — explicit range drops files with no net change", () => {
	it(
		"drops files gone at B with no net diff, once, and keeps deleted or reverted files",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "review-range-net-"));
			try {
				git(repo, "init", "-q", "-b", "main");
				git(repo, "config", "user.email", "t@t.test");
				git(repo, "config", "user.name", "t");
				git(repo, "config", "commit.gpgsign", "false");
				commit(repo, "a.txt", "A root");
				const base = commit(repo, "b.txt", "B kept");
				commit(repo, "tmp.txt", "created");
				commit(repo, "peer-old.ts", "created to be renamed");
				git(repo, "rm", "-q", "tmp.txt", "b.txt");
				git(repo, "mv", "peer-old.ts", "peer-new.ts");
				writeFileSync(join(repo, "a.txt"), "changed\n");
				git(repo, "commit", "-q", "-am", "remove, rename, change");
				const tip = commit(repo, "a.txt", "A root");

				const r = run(repo, `${base}..${tip}`);
				assert.equal(r.strategy, "explicit-range");
				assert.deepEqual(
					[...r.files].sort(),
					["a.txt", "b.txt", "peer-new.ts"],
					"tmp.txt and peer-old.ts never exist at B and have no net diff",
				);
				assert.equal(r.reviewable_files_count, "3");
				assert.equal(r.dropped, "2 file(s) with no net change");
				const manifest = JSON.parse(
					readFileSync(r.changed_files_manifest, "utf-8"),
				);
				assert.deepEqual([...manifest.changedFiles].sort(), [
					"a.txt",
					"b.txt",
					"peer-new.ts",
				]);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	/** A fresh repository for one F1 case; the caller removes it. */
	const netRepo = () => {
		const repo = mkdtempSync(join(tmpdir(), "review-range-f1-"));
		git(repo, "init", "-q", "-b", "main");
		git(repo, "config", "user.email", "t@t.test");
		git(repo, "config", "user.name", "t");
		git(repo, "config", "commit.gpgsign", "false");
		return repo;
	};

	it(
		"F1: a dropped added file is never a peer candidate",
		() => {
			const repo = netRepo();
			try {
				mkdirSync(join(repo, "src"), { recursive: true });
				const base = commit(repo, "src/ShippingService.ts", "peer");
				commit(repo, "src/BillingService.ts", "created");
				git(repo, "rm", "-q", "src/BillingService.ts");
				writeFileSync(join(repo, "a.txt"), "changed\n");
				git(repo, "add", ".");
				git(repo, "commit", "-q", "-m", "remove it again");
				const r = run(repo, `${base}..HEAD`);
				assert.equal(r.dropped, "1 file(s) with no net change");
				assert.deepEqual(r.peers, []);
				assert.equal(
					r.peer_pairs,
					"none — no code peers (no added code files)",
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"F1: drops hundreds of long-named files, checked in batches, with no warning",
		() => {
			const repo = netRepo();
			try {
				const base = commit(repo, "a.txt", "root");
				const dir = `generated/${"deep-folder-name-".repeat(5)}`;
				mkdirSync(join(repo, dir), { recursive: true });
				const names = Array.from(
					{ length: 450 },
					(_, i) => `${dir}/file-with-a-long-name-number-${i}.txt`,
				);
				for (const name of names) writeFileSync(join(repo, name), "x\n");
				git(repo, "add", ".");
				git(repo, "commit", "-q", "-m", "many");
				git(repo, "rm", "-q", "-r", "generated");
				writeFileSync(join(repo, "a.txt"), "changed\n");
				git(repo, "add", ".");
				git(repo, "commit", "-q", "-m", "remove them");
				const r = run(repo, `${base}..HEAD`);
				assert.equal(r.dropped, "450 file(s) with no net change");
				assert.deepEqual(r.files, ["a.txt"]);
				assert.ok(
					!String(r.warnings ?? "").includes("net-change check failed"),
					r.warnings,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"K11: checks paths by argument bytes, keeping files edited then reverted",
		() => {
			const repo = netRepo();
			try {
				// About 173 bytes a path: 200 of them are over the Windows command line.
				const dir = `generated/${"deep-folder-name-".repeat(9)}`;
				mkdirSync(join(repo, dir), { recursive: true });
				const name = (i) => `${dir}/f-${String(i).padStart(3, "0")}.txt`;
				const kept = Array.from({ length: 50 }, (_, i) => name(400 + i));
				for (const path of kept) writeFileSync(join(repo, path), "x\n");
				const base = commit(repo, "a.txt", "root");
				for (let i = 0; i < 400; i++)
					writeFileSync(join(repo, name(i)), "new\n");
				for (const path of kept) writeFileSync(join(repo, path), "edited\n");
				git(repo, "add", ".");
				git(repo, "commit", "-q", "-m", "add 400, edit 50");
				for (let i = 0; i < 400; i++) git(repo, "rm", "-q", name(i));
				for (const path of kept) writeFileSync(join(repo, path), "x\n");
				writeFileSync(join(repo, "a.txt"), "changed\n");
				git(repo, "add", ".");
				git(repo, "commit", "-q", "-m", "remove the 400, revert the 50");
				const r = run(repo, `${base}..HEAD`);
				assert.ok(
					!String(r.warnings ?? "").includes("net-change check failed"),
					r.warnings,
				);
				assert.equal(r.dropped, "400 file(s) with no net change");
				assert.deepEqual(r.files.sort(), ["a.txt", ...kept].sort());
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"F1: a non-ASCII path is listed as it is, never in git's quoted form",
		() => {
			const repo = netRepo();
			try {
				const base = commit(repo, "a.txt", "root");
				commit(repo, "café.txt", "new");
				const r = run(repo, `${base}..HEAD`);
				assert.deepEqual(r.files, ["café.txt"]);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});

// odin#33: the review state lives in <gitdir>/odin/, which the .git write guard lets
// through as Odin's own state. Bare <gitdir>/code-review-* made every deep review ask.
describe("review-range: review state under <gitdir>/odin/ (odin#33)", () => {
	const odinDirOf = (checkout) =>
		realPath(join(git(checkout, "rev-parse", "--absolute-git-dir"), "odin"));
	const assertUnderOdin = (checkout, r, where) => {
		const odinDir = odinDirOf(checkout);
		assert.equal(
			realPath(r.changed_files_manifest),
			join(odinDir, "code-review-files.json"),
			`${where}: the manifest is in <gitdir>/odin/`,
		);
		assert.equal(
			realPath(r.patch_path),
			join(odinDir, "code-review-patch.diff"),
			`${where}: the patch path is in <gitdir>/odin/`,
		);
		assert.ok(
			JSON.parse(readFileSync(r.changed_files_manifest, "utf8")).changedFiles
				.length > 0,
			`${where}: the manifest is written, never (unavailable)`,
		);
	};

	it(
		"writes the manifest under <gitdir>/odin/ in a fresh main checkout and in a linked worktree",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "review-range-odin-"));
			const wt = `${repo}-wt`;
			try {
				git(repo, "init", "-q", "-b", "main");
				git(repo, "config", "user.email", "t@t.test");
				git(repo, "config", "user.name", "t");
				git(repo, "config", "commit.gpgsign", "false");
				const base = commit(repo, "a.txt", "root");
				commit(repo, "b.txt", "main change");
				assert.throws(
					() => readFileSync(join(odinDirOf(repo), "x")),
					"a fresh repo has no <gitdir>/odin/ yet",
				);
				assertUnderOdin(repo, run(repo, `${base}..HEAD`), "main checkout");

				git(repo, "worktree", "add", "-q", "-b", "side", wt, base);
				commit(wt, "c.txt", "worktree change");
				assert.match(
					odinDirOf(wt).replaceAll("\\", "/"),
					/\/worktrees\/[^/]+\/odin$/,
					"a linked worktree has its own gitdir",
				);
				assertUnderOdin(wt, run(wt, `${base}..HEAD`), "linked worktree");
			} finally {
				rmSync(wt, { recursive: true, force: true });
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"outside a repository writes nothing: the manifest is (unavailable) and no .git is made",
		() => {
			const outside = mkdtempSync(join(tmpdir(), "review-range-norepo-"));
			try {
				const out = execFileSync("node", [HELPER, "working"], {
					cwd: outside,
					encoding: "utf-8",
					env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(outside) },
				});
				assert.match(
					out,
					/^changed_files_manifest: \(unavailable\)$/m,
					"no git folder, so no manifest",
				);
				assert.equal(
					existsSync(join(outside, ".git")),
					false,
					"no .git is created outside a repository",
				);
			} finally {
				rmSync(outside, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});
