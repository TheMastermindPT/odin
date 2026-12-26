// tests/fixtures/zoo/approvals.mjs — a zoo repository whose slice file was approved
// twice, as a real feature is: approved, changed beyond the append-only rule, approved
// again, the evidence committed each time. Its fresh clones are what a teammate, a CI
// runner or a second worktree checks the approval in: every file time is the clone's
// own, and with core.autocrlf=true every text file is CRLF.

import { rmSync, utimesSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { onYesTo } from "../../helpers/said-yes.mjs";
import { gitIn, odinIn, repoHandles, zooFolder, zooRepo } from "./repo.mjs";

export const APPROVED_SLICE = ".odin/artifacts/features/zoo/slices/01-s1.md";

/** The slice file's text, its one example ending in `outcome`. */
const sliceText = (outcome) => `---
date: 2026-11-20
author: zoo
commit: c
branch: b
repository: r
status: in-progress
---

# Slice s1

### Test Contract: s1

- **Behavior B1**: At capacity, an item is rejected.
  - Example: capacity 2, [A, B], add C -> ${outcome}; [A, B] kept.

## Developer Context

- 2026-11-20: intent agreed.
`;

/** The first approval's outcome, and the second's (a change beyond the append-only rule). */
export const FIRST = "failure";
export const SECOND = "refused";

/** `odin approve <action> <path>` in `dir`, a record on the developer's yes to it: exit code
    and the envelope's data. */
export const approve = (dir, action, path = APPROVED_SLICE) => {
	const call = () => odinIn(dir, ["approve", action, path]);
	const res =
		action === "record" ? onYesTo(resolve(dir, path), dir, call) : call();
	return { status: res.status, envelope: res.envelope() };
};

/** A repository whose slice file was approved with FIRST, then changed to SECOND and
    approved again, each approval committed (at a commit time a day apart).
    `sidecars: false` deletes the sidecars before committing, as copies recorded before
    sidecars existed are. Returns the repository and both approved copies' paths from
    its root (`first`, `second`). */
export const approvedTwice = ({ sidecars = true } = {}) => {
	const repo = zooRepo();
	repo.put("README.md", "app\n");
	repo.commit("base");
	const approveAs = (outcome, date) => {
		repo.put(APPROVED_SLICE, sliceText(outcome));
		const { status, envelope } = approve(repo.dir, "record");
		if (status !== 0) throw new Error(JSON.stringify(envelope));
		const copy = String(envelope.data.copy);
		const rel = relative(repo.dir, copy).replaceAll("\\", "/");
		if (!sidecars) rmSync(copy.replace(/\.md$/, ".json"));
		repo.git("add", "-A");
		gitIn(repo.dir, ["commit", "-q", "-m", `approve ${outcome}`], {
			GIT_AUTHOR_DATE: date,
			GIT_COMMITTER_DATE: date,
		});
		return rel;
	};
	const first = approveAs(FIRST, "2026-11-20T10:00:00Z");
	const second = approveAs(SECOND, "2026-11-21T10:00:00Z");
	return { repo, first, second };
};

/** A fresh clone of `repo` (handles as zooRepo's), `autocrlf` set for its checkout. */
export const cloneOf = (repo, { autocrlf = false } = {}) => {
	const dir = join(zooFolder(), "clone");
	gitIn(dirname(dir), [
		"clone",
		"-q",
		"-c",
		`core.autocrlf=${autocrlf}`,
		repo.dir,
		dir,
	]);
	return repoHandles(dir);
};

const OLD = new Date("2020-01-01T00:00:00Z");
const NEW = new Date("2030-01-01T00:00:00Z");

/** Gives the `older` approved copy (and its sidecar) the newest file time in `clone`,
    and the `newer` one the oldest, so ordering by file time picks the wrong copy. */
export const scrambleTimes = (clone, { older, newer }) => {
	for (const [rel, at] of [
		[older, NEW],
		[newer, OLD],
	]) {
		for (const path of [rel, rel.replace(/\.md$/, ".json")]) {
			try {
				utimesSync(join(clone.dir, ...path.split("/")), at, at);
			} catch (error) {
				if (error.code !== "ENOENT") throw error;
			}
		}
	}
};
