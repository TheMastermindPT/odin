// tests/helpers/worktree-fixtures.mjs — the worktree shapes `git worktree list
// --porcelain` prints (git 2.53, probed): as text, and as real repositories. The text
// keeps git's exact form: forward slashes, the full long name, one blank line after
// each stanza, the main worktree first and the linked ones by name. A bare repository
// prints `worktree <path>` and `bare`, with no HEAD; an unborn (`--orphan`) worktree
// prints a null HEAD with its branch; a prunable one keeps its branch line.

import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { realPosix } from "../../skills/_shared/real-path.mjs";
import { git, initRepo } from "./git-fixtures.mjs";

const SHA_A = "1111111111111111111111111111111111111111";
const SHA_B = "2222222222222222222222222222222222222222";
const NULL_SHA = "0000000000000000000000000000000000000000";

const stanzas = (...blocks) =>
	blocks.map((b) => `${b.join("\n")}\n\n`).join("");

/** Text fixtures of `git worktree list --porcelain`, by shape. */
export const PORCELAIN = {
	mainAndLinked: stanzas(
		["worktree C:/r/main", `HEAD ${SHA_A}`, "branch refs/heads/main"],
		["worktree C:/r/wt a", `HEAD ${SHA_B}`, "branch refs/heads/feat/a"],
	),
	detached: stanzas(
		["worktree C:/r/main", `HEAD ${SHA_A}`, "branch refs/heads/main"],
		["worktree C:/r/det", `HEAD ${SHA_B}`, "detached"],
	),
	bare: stanzas(
		["worktree C:/r/bare.git", "bare"],
		["worktree C:/r/wt1", `HEAD ${SHA_A}`, "branch refs/heads/wt1"],
	),
	locked: stanzas(
		["worktree C:/r/main", `HEAD ${SHA_A}`, "branch refs/heads/main"],
		["worktree C:/r/l1", `HEAD ${SHA_A}`, "branch refs/heads/l1", "locked"],
		[
			"worktree C:/r/l2",
			`HEAD ${SHA_A}`,
			"branch refs/heads/l2",
			"locked on a usb stick",
		],
	),
	prunable: stanzas(
		["worktree C:/r/main", `HEAD ${SHA_A}`, "branch refs/heads/main"],
		[
			"worktree C:/r/gone",
			`HEAD ${SHA_B}`,
			"branch refs/heads/gone",
			"prunable gitdir file points to non-existent location",
		],
	),
	unborn: stanzas(
		["worktree C:/r/main", `HEAD ${SHA_A}`, "branch refs/heads/main"],
		["worktree C:/r/orphan", `HEAD ${NULL_SHA}`, "branch refs/heads/orphan"],
	),
};

/** The main-and-linked fixture with CRLF line ends. */
PORCELAIN.crlf = PORCELAIN.mainAndLinked.replaceAll("\n", "\r\n");

export const SHAS = { A: SHA_A, B: SHA_B };

const commitIn = (dir, name) => {
	writeFileSync(join(dir, `${name}.txt`), name);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", name);
};

/** A real repository under `root` (a canonical folder) with a linked worktree of every
    shape: `wt-a` on feat/a, `wt-det` detached, `wt-gone` prunable (its folder deleted),
    `wt-lock` locked with a reason, `wt-lock2` locked without one and `wt-orphan` unborn.
    feat/a, feat/gone and feat/lock each carry one commit of their own. Paths are
    realPosix, as git prints them. */
export const worktreeRepo = (root) => {
	const base = realPosix(root);
	const main = initRepo(`${base}/main`);
	const at = (name) => `${base}/${name}`;
	const add = (...args) => git(main, "worktree", "add", "-q", ...args);
	add("-b", "feat/a", at("wt-a"));
	commitIn(at("wt-a"), "a");
	add("--detach", at("wt-det"));
	add("-b", "feat/gone", at("wt-gone"));
	commitIn(at("wt-gone"), "gone");
	add("-b", "feat/lock", at("wt-lock"));
	commitIn(at("wt-lock"), "lock");
	git(main, "worktree", "lock", "--reason", "on a usb stick", at("wt-lock"));
	// `add --lock` would store the reason "added with --lock"; a bare lock stores none.
	add("-b", "feat/lock2", at("wt-lock2"));
	git(main, "worktree", "lock", at("wt-lock2"));
	add("--orphan", "-b", "feat/orphan", at("wt-orphan"));
	rmSync(at("wt-gone"), { recursive: true, force: true });
	return {
		main,
		a: at("wt-a"),
		det: at("wt-det"),
		gone: at("wt-gone"),
		lock: at("wt-lock"),
		lock2: at("wt-lock2"),
		orphan: at("wt-orphan"),
	};
};

/** A bare clone under `root` with one linked worktree `wt1`. */
export const bareRepo = (root) => {
	const base = realPosix(root);
	const src = initRepo(`${base}/src`);
	git(base, "clone", "-q", "--bare", src, `${base}/bare.git`);
	git(`${base}/bare.git`, "worktree", "add", "-q", `${base}/wt1`);
	return { bare: `${base}/bare.git`, wt1: `${base}/wt1` };
};
