// repo-copy.ts: one fixture repository built by git once per test file, then written out
// again for every test that asks for it. Building one takes 7 to 20 git processes, which
// is most of a test's time on Windows; writing its files takes none.
//
// The files are kept in memory, so no shared folder is left behind and no test can change
// another one's repository. Only git itself ever makes the first one.

import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

type Entry = {
	readonly rel: string;
	/** The file's bytes, or null for a folder. */
	readonly bytes: Buffer | null;
	readonly mode: number;
};

const kept = new Map<string, { entries: Entry[]; made: unknown }>();

/** Every file and folder under `root`, a folder before what it holds. */
const entriesOf = (root: string, at = ""): Entry[] =>
	readdirSync(join(root, at), { withFileTypes: true }).flatMap((item) => {
		const rel = join(at, item.name);
		const { mode } = statSync(join(root, rel));
		if (item.isDirectory())
			return [{ rel, bytes: null, mode }, ...entriesOf(root, rel)];
		if (!item.isFile()) throw new Error(`cannot copy ${rel}: not a plain file`);
		return [{ rel, bytes: readFileSync(join(root, rel)), mode }];
	});

const buildAside = <T>(build: (dir: string) => T) => {
	const aside = mkdtempSync(join(tmpdir(), "odin-repo-copy-"));
	try {
		const made = build(aside);
		return { entries: entriesOf(aside), made };
	} finally {
		rmSync(aside, { recursive: true, force: true, maxRetries: 20 });
	}
};

const textOf = (path: string): string | null => {
	try {
		return readFileSync(path, "utf-8").trim();
	} catch {
		return null;
	}
};

const SHA = /^[0-9a-f]{40}$/;

/** The commit checked out in `dir`, read from git's own files; git itself is asked when
    they do not give it (a linked worktree, packed branches). */
export const headOf = (dir: string): string => {
	const gitDir = join(dir, ".git");
	const head = textOf(join(gitDir, "HEAD")) ?? "";
	const branch = /^ref: (refs\/heads\/.+)$/.exec(head)?.[1];
	const sha = branch ? (textOf(join(gitDir, branch)) ?? "") : head;
	if (SHA.test(sha)) return sha;
	return execFileSync("git", ["rev-parse", "HEAD"], {
		cwd: dir,
		encoding: "utf-8",
	}).trim();
};

/** What can change the repository git makes: its own variables and the user's home. */
const gitSettings = (): string =>
	JSON.stringify(
		Object.entries(process.env)
			.filter(([name]) => /^(GIT_.*|HOME|USERPROFILE|XDG_.*)$/i.test(name))
			.sort(),
	);

/** Puts at `dir` the repository `build` makes, and returns what `build` returned. `build`
    runs once per `key`, in a folder of its own, so neither the repository nor the returned
    value may hold that folder's path. A `dir` that is a repository already is built on in
    place, as git would. */
export const repoCopy = <T>(
	key: string,
	dir: string,
	build: (dir: string) => T,
): T => {
	mkdirSync(dir, { recursive: true });
	if (existsSync(join(dir, ".git"))) return build(dir);
	const full = `${key}\n${gitSettings()}`;
	let copy = kept.get(full);
	if (!copy) {
		copy = buildAside(build);
		kept.set(full, copy);
	}
	for (const { rel, bytes, mode } of copy.entries) {
		if (bytes === null) mkdirSync(join(dir, rel), { recursive: true });
		else writeFileSync(join(dir, rel), bytes, { mode });
	}
	return copy.made as T;
};
