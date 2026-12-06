// ignore-probe.ts: what git itself ignores under a proposed ignore text, so `odin init`
// never decides by matching lines (init-ignore.ts plans the text; git judges it). Each
// probe builds a throwaway repository in the temporary folder holding the root
// `.gitignore` and `.git/info/exclude` texts it is given, creates the probe files, and
// asks `git check-ignore --no-index`. The user's global excludes file is switched off
// (`core.excludesFile` empty), so only the texts given decide. A probe git cannot run
// is a problem, never a clean answer.
//
// Importable: probeIgnored, ODIN_PROBE, KEPT_PROBES.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TEMP_PREFIX } from "../skills/_shared/odin-temp.mjs";
import { gitProblem, runGit } from "./git.ts";

/** A file inside `.odin/` that both profiles ignore. */
export const ODIN_PROBE = ".odin/x";
/** The files the team profile shares: the config, its schema, the standing
    decisions, with the decision log under them, the ratchet baselines, the
    ratchet rules with their selftests, and the Defect Memory lessons. */
export const KEPT_PROBES = [
	".odin/config.json",
	".odin/config.schema.json",
	".odin/decisions/example.md",
	".odin/decisions/log/2026-01-01-x.md",
	".odin/ratchets.json",
	".odin/rules/x.yml",
	".odin/rules/tests/x-test.yml",
	".odin/lessons/x.md",
] as const;
const PROBES = [ODIN_PROBE, ...KEPT_PROBES];

export type IgnoreTexts = {
	readonly gitignore?: string | undefined;
	readonly exclude?: string | undefined;
};

export type ProbeResult =
	| { readonly ok: true; readonly ignored: ReadonlySet<string> }
	| { readonly ok: false; readonly problem: string };

const put = (dir: string, file: string, text: string): void => {
	mkdirSync(dirname(join(dir, file)), { recursive: true });
	writeFileSync(join(dir, file), text);
};

const failed = (what: string, problem: string): ProbeResult => ({
	ok: false,
	problem: `cannot check the ignore rule with git: ${what}: ${problem}`,
});

/** The probe paths git ignores with `texts` as the root `.gitignore` and the exclude
    file of a throwaway repository. */
export const probeIgnored = (texts: IgnoreTexts): ProbeResult => {
	const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX.ignoreProbe));
	try {
		const init = runGit(dir, ["init", "-q", "--template=", "."]);
		if (!init.ok) return failed("git init", gitProblem(init));
		put(dir, ".gitignore", texts.gitignore ?? "");
		put(dir, ".git/info/exclude", texts.exclude ?? "");
		for (const probe of PROBES) put(dir, probe, "");
		const run = runGit(dir, [
			"-c",
			"core.excludesFile=",
			"check-ignore",
			"--no-index",
			...PROBES,
		]);
		if (run.status !== 0 && run.status !== 1)
			return failed("git check-ignore", gitProblem(run));
		const ignored = run.stdout.split(/\r?\n/).filter((line) => line !== "");
		return { ok: true, ignored: new Set(ignored) };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};
