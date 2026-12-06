// git-tree.ts: commits a tree built with `git mktree`, never through the working tree, so
// a test can hold paths no file system can: two folders that differ only in case, a
// Windows reserved name (`nul.ts`), an entry named `..`, a name with backslashes, a
// symbolic link. HEAD moves to the new commit; the working tree is left as it was.

import { execFileSync } from "node:child_process";

/** One blob: its text (or bytes), and its mode (`100644` unless given). */
type Blob = string | Buffer | { readonly link: string };

const git = (dir: string, args: readonly string[], input?: string | Buffer) =>
	execFileSync("git", args, {
		cwd: dir,
		encoding: "utf-8",
		...(input === undefined ? {} : { input }),
	}).trim();

const blobOid = (dir: string, blob: Blob): string =>
	git(
		dir,
		["hash-object", "-w", "--stdin"],
		typeof blob === "object" && "link" in blob ? blob.link : blob,
	);

/** The tree of `files` (paths split on `/` only), written with `git mktree`. */
const treeOf = (dir: string, files: ReadonlyMap<string, Blob>): string => {
	const here = new Map<string, Blob>();
	const below = new Map<string, Map<string, Blob>>();
	for (const [path, blob] of files) {
		const cut = path.indexOf("/");
		if (cut < 0) {
			here.set(path, blob);
			continue;
		}
		const name = path.slice(0, cut);
		const sub = below.get(name) ?? new Map<string, Blob>();
		sub.set(path.slice(cut + 1), blob);
		below.set(name, sub);
	}
	const lines = [
		...[...here].map(([name, blob]) => {
			const mode =
				typeof blob === "object" && "link" in blob ? "120000" : "100644";
			return `${mode} blob ${blobOid(dir, blob)}\t${name}`;
		}),
		...[...below].map(
			([name, sub]) => `040000 tree ${treeOf(dir, sub)}\t${name}`,
		),
	];
	return git(dir, ["mktree"], `${lines.join("\n")}\n`);
};

/** Commits exactly `files` as HEAD's whole tree, parent HEAD; returns the commit. */
export const commitTree = (
	dir: string,
	files: Readonly<Record<string, Blob>>,
): string => {
	const tree = treeOf(dir, new Map(Object.entries(files)));
	const commit = git(dir, ["commit-tree", tree, "-p", "HEAD", "-m", "tree"]);
	git(dir, ["update-ref", "HEAD", commit]);
	return commit;
};
