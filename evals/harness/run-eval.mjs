// run-eval.mjs — execute one eval case headless and grade it mechanically.
//
//   node run-eval.mjs --case <case.json> --rundir <workspace/iteration-N/eval-name/with_skill> [--model fable]
//
// --case is a plain path: a private case under "$ODIN_EVAL_PACK/evals/cases/..." or a
// public one under evals/public/.
//
// The harness philosophy: the faithful way to eval an orchestration skill is the real
// runtime, `claude -p` from a pinned worktree of the project under evaluation with the
// odin plugin loaded, not a subagent simulation. This runner (1) isolates the worktree (wipes prior .odin
// review artifacts so the skill cannot read an old answer), (2) invokes the case's
// prompt headless, (3) captures timing/token/cost from the CLI's JSON envelope,
// (4) locates the produced artifact, and (5) runs grade-artifact.mjs over it.
//
// Contamination controls baked in: worktrees are detached at pinned refs; the
// project's .odin/artifacts is gitignored so historical review artifacts (the ground truth) never
// exist inside a worktree; agent cases write output to the run dir, not the worktree.

import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readCase } from "./eval-home.mjs";
import { seedTree } from "./seed-tree.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Copy the produced .md AND its sibling review.json (when present) into outputs/, so
 * the grader can read the canonical review.json alongside the rendered .md. The .md is
 * the primary artifact; the .json rides beside it (present-.md/absent-.json falls to
 * the grader's markdown path). */
export function copyArtifactOutputs(artifact, outputsDir) {
	cpSync(artifact, join(outputsDir, "artifact.md"));
	const sibling = artifact.replace(/\.md$/, ".json");
	if (existsSync(sibling)) cpSync(sibling, join(outputsDir, "artifact.json"));
}

/** Where opengrep's CLI lives under the user's home folder. The interactive shell
 * profile adds it to PATH; headless sessions do not see that. */
export const opengrepDir = () => join(homedir(), ".opengrep", "cli", "latest");

/** Where a case runs and the base commit its review must name. A `seed_tree` case
 * (a snapshot folder relative to the case file) gets a fresh single-commit repository
 * per run, so a `--worktree` override cannot apply to it. A pinned case runs in its
 * `worktree`. --worktree overrides that pinned worktree: used to fan parallel runs
 * across multiple clean worktrees at the SAME ref (e.g. two plan runs both write .odin/
 * artifacts/plans/, so they cannot share one worktree). The override must point at a
 * worktree checked out at the case's `ref`, or grading resolves against the wrong tree. */
export function runTarget(caseSpec, caseDir, worktreeOverride) {
	if (!caseSpec.seed_tree)
		return {
			worktree: worktreeOverride ?? caseSpec.worktree,
			ref: caseSpec.ref,
		};
	if (worktreeOverride)
		throw new Error(
			`[${caseSpec.id}] --worktree cannot be combined with seed_tree: each run seeds its own repository`,
		);
	const { dir, ref } = seedTree(resolve(caseDir, caseSpec.seed_tree));
	console.log(`[${caseSpec.id}] seeded ${caseSpec.seed_tree} into ${dir}`);
	return { worktree: dir, ref };
}

/** The run's eval_metadata.json body. It names the worktree and ref the run used: a
 * seed_tree repository is kept after the run, so this is where to find it. */
export const evalMetadata = (caseSpec, { worktree, ref }) => ({
	eval_id: caseSpec.id,
	eval_name: caseSpec.name,
	prompt: caseSpec.prompt ?? `(file) ${caseSpec.prompt_file}`,
	worktree,
	ref: ref ?? null,
	assertions: [],
});

/** The node arguments that grade a run's artifact into `<rundir>/grading.json`.
 * `worktree` is the repository the run used; `ref`, when known, is the base the
 * review must name (`--ref`). */
export const graderArgs = ({ artifact, worktree, casePath, rundir, ref }) =>
	[join(HERE, "grade-artifact.mjs"), "--artifact", artifact]
		.concat(["--repo", worktree, "--case", casePath])
		.concat(["--out", join(rundir, "grading.json")])
		.concat(ref ? ["--ref", ref] : []);

/** The newest `.md` file in `dir` (an artifact_glob's "<dir>/*.md" folder), or null
 * when the folder is missing or holds none. */
const newestArtifact = (dir) => {
	if (!existsSync(dir)) return null;
	const cands = readdirSync(dir)
		.filter((f) => f.endsWith(".md"))
		.map((f) => join(dir, f))
		.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
	return cands[0] ?? null;
};

/** process.env with the profile-added tool folders (opengrepDir) appended to PATH. */
const runEnv = () => {
	const extra = [opengrepDir()].filter((d) => existsSync(d));
	const pathKey =
		Object.keys(process.env).find((k) => k.toUpperCase() === "PATH") ?? "PATH";
	return {
		...process.env,
		[pathKey]: [process.env[pathKey], ...extra]
			.filter(Boolean)
			.join(process.platform === "win32" ? ";" : ":"),
	};
};

/** The run's timing.json body from the CLI's final JSON record (`cli`, null when it
 * could not be parsed), the process exit `status` and the wall time in ms. */
const runTiming = (cli, status, wall) => {
	const u = cli?.usage ?? {};
	const duration = cli?.duration_ms ?? wall;
	return {
		total_tokens:
			(u.input_tokens ?? 0) +
			(u.output_tokens ?? 0) +
			(u.cache_creation_input_tokens ?? 0) +
			(u.cache_read_input_tokens ?? 0),
		duration_ms: duration,
		total_duration_seconds: Math.round(duration / 100) / 10,
		total_cost_usd: cli?.total_cost_usd ?? null,
		num_turns: cli?.num_turns ?? null,
		is_error: cli?.is_error ?? status !== 0,
	};
};

/** Run grade-artifact.mjs with graderArgs. */
const runGrader = (run) =>
	spawnSync("node", graderArgs(run), { encoding: "utf-8" });

const isMain = (() => {
	try {
		return fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? "");
	} catch {
		return false;
	}
})();

function main() {
	const args = {};
	for (let i = 2; i < process.argv.length; i += 2)
		args[process.argv[i]?.replace(/^--/, "")] = process.argv[i + 1];

	const casePath = resolve(args.case);
	const caseSpec = readCase(casePath);
	const rundir = resolve(args.rundir);
	const model = args.model ?? caseSpec.model ?? "fable";
	const target = runTarget(caseSpec, dirname(casePath), args.worktree);
	const { worktree, ref } = target;
	mkdirSync(join(rundir, "outputs"), { recursive: true });

	// 1. isolate: wipe any review artifacts a previous run left in the worktree
	for (const rel of caseSpec.clean ?? []) {
		const p = join(worktree, rel);
		if (existsSync(p)) rmSync(p, { recursive: true, force: true });
	}

	// 1b. seed pinned upstream artifacts into the worktree (pipeline-chain cases: design
	// needs a research artifact to read, plan needs a design artifact). `from` is relative
	// to the case's own dir; `to` is relative to the worktree. Seeding runs AFTER clean, and
	// `clean` must only list the skill's OWN output dir — never the seeded dir — so the seed
	// survives. Without this, design/plan evals have no upstream input to consume.
	for (const s of caseSpec.seed ?? []) {
		const src = resolve(dirname(casePath), s.from);
		const dst = join(worktree, s.to);
		if (!existsSync(src)) {
			console.error(`[${caseSpec.id}] seed source missing: ${src}`);
			process.exit(1);
		}
		mkdirSync(dirname(dst), { recursive: true });
		cpSync(src, dst);
		console.log(`[${caseSpec.id}] seeded ${s.to}`);
	}

	// 2. resolve the prompt ({OUT} -> absolute agent-output path inside the run dir)
	const outFile = join(rundir, "outputs", "agent-output.md").replaceAll(
		"\\",
		"/",
	);
	let prompt =
		caseSpec.prompt ??
		readFileSync(join(dirname(casePath), caseSpec.prompt_file), "utf-8");
	prompt = prompt.replaceAll("{OUT}", outFile);

	// 3. run headless claude from the worktree
	console.log(`[${caseSpec.id}] claude -p (model=${model}) in ${worktree} ...`);
	const t0 = Date.now();
	// Prompt goes via stdin — argv quoting on Windows would mangle backticks/quotes/newlines.
	// PATH: profile-added tool dirs (opengrep lives in ~/.opengrep/cli/latest, added by the
	// user's interactive shell profile) are invisible to headless sessions, which made the
	// skills' tool probes report tools "absent" that real interactive runs DO have. Append
	// them so eval runs match the environment the user actually reviews in.
	const env = runEnv();
	const exe = process.platform === "win32" ? "claude.exe" : "claude";
	const res = spawnSync(
		exe,
		[
			"-p",
			"--output-format",
			"json",
			"--dangerously-skip-permissions",
			"--model",
			model,
		],
		{
			cwd: worktree,
			input: prompt,
			encoding: "utf-8",
			maxBuffer: 256 * 1024 * 1024,
			env,
		},
	);
	const wall = Date.now() - t0;
	writeFileSync(join(rundir, "cli-output.json"), res.stdout ?? "");
	if (res.stderr?.trim())
		writeFileSync(join(rundir, "cli-stderr.txt"), res.stderr);

	let cli = null;
	try {
		cli = JSON.parse(res.stdout.trim().split("\n").filter(Boolean).at(-1));
	} catch {
		console.error(
			`[${caseSpec.id}] could not parse CLI JSON (exit ${res.status}); see cli-output.json`,
		);
	}
	const timing = runTiming(cli, res.status, wall);
	writeFileSync(join(rundir, "timing.json"), JSON.stringify(timing, null, 2));

	// 4. locate the produced artifact
	let artifact = null;
	if (caseSpec.output === "agent") {
		artifact = existsSync(outFile) ? outFile : null;
	} else {
		artifact = newestArtifact(join(worktree, dirname(caseSpec.artifact_glob)));
		// Copy BOTH the .md and its sibling review.json (when present) into outputs/ so the
		// grader can field-assert over the canonical review.json. The no-artifact gate below
		// and the `.md`-primary discovery filter above are unchanged.
		if (artifact) copyArtifactOutputs(artifact, join(rundir, "outputs"));
	}
	writeFileSync(
		join(rundir, "eval_metadata.json"),
		JSON.stringify(evalMetadata(caseSpec, target), null, 2),
	);

	// 5. grade — but a run the CLI itself reports as errored (session limit, crash) must
	// not be graded as if it finished: partial artifacts make precision checks vacuously
	// pass. Record the run-level failure and stop.
	if (timing.is_error) {
		const reason = (cli?.result ?? "").slice(-200) || `exit ${res.status}`;
		writeFileSync(
			join(rundir, "grading.json"),
			JSON.stringify(
				{
					case: caseSpec.id,
					artifact,
					expectations: [
						{
							text: "run completed without a CLI-level error",
							passed: false,
							evidence: reason,
						},
					],
					summary: { passed: 0, failed: 1 },
				},
				null,
				2,
			),
		);
		console.error(
			`[${caseSpec.id}] RUN ERRORED (${Math.round(wall / 1000)}s): ${reason}`,
		);
		process.exit(1);
	}
	if (!artifact) {
		writeFileSync(
			join(rundir, "grading.json"),
			JSON.stringify(
				{
					case: caseSpec.id,
					artifact: null,
					expectations: [
						{
							text: "produced artifact exists",
							passed: false,
							evidence: "no artifact found",
						},
					],
					summary: { passed: 0, failed: 1 },
				},
				null,
				2,
			),
		);
		console.error(
			`[${caseSpec.id}] NO ARTIFACT PRODUCED (wall ${Math.round(wall / 1000)}s)`,
		);
		process.exit(1);
	}
	const grade = runGrader({ artifact, worktree, casePath, rundir, ref });
	console.log(grade.stdout);
	console.log(
		`[${caseSpec.id}] done: ${Math.round(wall / 1000)}s, ${timing.total_tokens} tokens, $${timing.total_cost_usd} — grading ${grade.status === 0 ? "ALL PASS" : "has FAILs"}`,
	);
}

if (isMain) main();
