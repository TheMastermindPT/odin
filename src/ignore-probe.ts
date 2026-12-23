// ignore-probe.ts: what git itself ignores under a proposed ignore text, so `odin init`
// never decides by matching lines (init-ignore.ts plans the text; git judges it). Each
// probe builds a throwaway repository in the temporary folder holding the root
// `.gitignore` and `.git/info/exclude` texts it is given, creates the probe files, and
// asks `git check-ignore --no-index`. The user's own ignore file is switched off
// (`core.excludesFile` empty) unless the caller names it (userIgnoreFile), so only what is
// given decides. A probe git cannot run is a problem, never a clean answer.
//
// Importable: probeIgnored, userIgnoreFile, ODIN_PROBE, KEPT_PROBES.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { TEMP_PREFIX } from "../skills/_shared/odin-temp.mjs";
import { gitProblem, nulFields, runGit } from "./git.ts";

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

/** The user's own ignore file, for every repository: a path, or null for the place git
    reads when no setting names one. */
export type UserIgnore = string | null;

export type IgnoreTexts = {
	readonly gitignore?: string | undefined;
	readonly exclude?: string | undefined;
	/** Left out: none is read. */
	readonly user?: UserIgnore | undefined;
};

/** The line that ignores a path, and the file it is in, as git names it. */
export type IgnoreRule = { readonly file: string; readonly line: string };

export type ProbeResult =
	| { readonly ok: true; readonly ignored: ReadonlyMap<string, IgnoreRule> }
	| { readonly ok: false; readonly problem: string };

const put = (dir: string, file: string, text: string): void => {
	mkdirSync(dirname(join(dir, file)), { recursive: true });
	writeFileSync(join(dir, file), text);
};

const failed = (what: string, problem: string): ProbeResult => ({
	ok: false,
	problem: `cannot check the ignore rule with git: ${what}: ${problem}`,
});

/** The ignore file `core.excludesFile` names for the repository at `root`, from any of
    git's settings files. Throws when git cannot tell. */
export const userIgnoreFile = (root: string): UserIgnore => {
	const run = runGit(root, ["config", "--type=path", "core.excludesFile"]);
	if (run.status === 1) return null;
	if (!run.ok)
		throw new Error(`cannot read core.excludesFile: ${gitProblem(run)}`);
	const file = run.stdout.replace(/\r?\n$/, "");
	return file === "" ? "" : resolve(root, file).replaceAll("\\", "/");
};

/** The ignored paths of `check-ignore --verbose -z`: file, line number, pattern and path
    each. It lists a path that a `!` pattern keeps too. */
const ignoredOf = (out: string): Map<string, IgnoreRule> => {
	const fields = nulFields(out);
	const ignored = new Map<string, IgnoreRule>();
	for (let i = 0; i + 3 < fields.length; i += 4) {
		const [file = "", , line = "", path = ""] = fields.slice(i, i + 4);
		if (!line.startsWith("!")) ignored.set(path, { file, line });
	}
	return ignored;
};

/** The probe paths git ignores, with the line that does it, with `texts` as the root
    `.gitignore` and the exclude file of a throwaway repository. */
export const probeIgnored = (texts: IgnoreTexts): ProbeResult => {
	const dir = mkdtempSync(join(tmpdir(), TEMP_PREFIX.ignoreProbe));
	const { user = "" } = texts;
	try {
		const init = runGit(dir, ["init", "-q", "--template=", "."]);
		if (!init.ok) return failed("git init", gitProblem(init));
		put(dir, ".gitignore", texts.gitignore ?? "");
		put(dir, ".git/info/exclude", texts.exclude ?? "");
		for (const probe of PROBES) put(dir, probe, "");
		const run = runGit(
			dir,
			[
				...(user === null ? [] : ["-c", `core.excludesFile=${user}`]),
				"check-ignore",
				"--no-index",
				"--verbose",
				"-z",
				"--stdin",
			],
			PROBES.join("\0"),
		);
		if (run.status !== 0 && run.status !== 1)
			return failed("git check-ignore", gitProblem(run));
		return { ok: true, ignored: ignoredOf(run.stdout) };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
};
