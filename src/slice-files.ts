// slice-files.ts: whether what changed on a slice's branch since a commit touches one of the
// slice's files: the paths that it declares (its write set, packet-writeset.ts) and the
// tests of its contracts. A commit beside them, such as one that only edits other docs, may
// be about something else, so nobody takes it for the change that the developer asked for
// (run-said.ts).
//
// Importable: changedBeside.

import { readFileSync } from "node:fs";
import { contractSections } from "../skills/_shared/test-contract.mjs";
import type { AbsPath } from "./packet-types.ts";
import {
	changedFiles,
	contractOf,
	declaredWriteSet,
	normativeOf,
	outsideWriteSet,
	trackedAt,
} from "./packet-writeset.ts";
import { unreadNote } from "./packet-writeset-text.ts";
import { readGit } from "./status-git.ts";

/** The declared files of the slice in `file`; null when it declares none, or some that
    cannot be read, so that nothing is known to be beside them. */
const declaredIn = (root: AbsPath, file: AbsPath): readonly string[] | null => {
	const text = readFileSync(file, "utf-8");
	const behaviors = contractSections(text).flatMap(
		({ id }) => contractOf(text, id).behaviors,
	);
	const tracked = trackedAt(root, [null], []);
	const read = declaredWriteSet(normativeOf(text), behaviors, tracked);
	return read.listsFiles && !unreadNote(read) ? read.paths : null;
};

/** The commits from `from` to `to`, `abc1234 subject`, when none of them touches a file of
    the slice in `file`; null when one does, or when that cannot be told. */
export const changedBeside = (
	root: AbsPath,
	file: AbsPath,
	{ from, to }: { readonly from: string; readonly to: string },
): readonly string[] | null => {
	try {
		const declared = declaredIn(root, file);
		if (declared === null) return null;
		const paths = changedFiles(root, from, to).map(({ path }) => path);
		if (outsideWriteSet(declared, paths).length < paths.length) return null;
	} catch {
		return null;
	}
	const range = `${from}..${to}`;
	const run = readGit(root, ["log", "--reverse", "--format=%h %s", range]);
	const made = run.stdout.split("\n").filter((line) => line !== "");
	return run.ok && made.length > 0 ? made : null;
};
