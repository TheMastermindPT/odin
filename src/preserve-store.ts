// preserve-store.ts: where `odin preserve` (preserve.ts) keeps one worktree's copies,
// `<git-common-dir>/odin/preserved/<wt-id>/`, out of reach of `git worktree remove`
// and never swept by `odin clean`.
//
//   objects/<sha256>          one file per distinct content; its name proves it
//   snapshots/<stamp>.json    one per change: `{ schema, odin, at, worktree, branch,
//                             head, git_dir, files, skipped }`, newest by name
//
// Every write goes to `<name>.tmp-<pid>-<hex>` first and is renamed into place, so a
// copy or snapshot is never half written; a temp file is never read as either. A temp
// leftover older than 60 minutes is deleted, a younger one left (another run may be
// writing it), each with a diagnostic that never changes the verdict.
//
// A copy is trusted only after it is read back: writeCopies writes again any copy whose
// bytes do not hash to its name, and verifyCopies reads every copy a snapshot names.
// A snapshot that does not parse is renamed `<name>.unreadable`, never trusted, and
// reported. No folder on the way, from `odin` down, may be a link.
//
// Importable: openStore, sweepLeftovers, writeCopies, verifyCopies, newestSnapshot,
// parseSnapshot,
// writeSnapshot, Store, Snapshot.

import { createHash, randomBytes } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { linkProblem } from "../skills/_shared/link-check.mjs";
import type { Collected, Entry, Skip } from "./preserve-sources.ts";

export type Store = {
	readonly root: string;
	readonly objects: string;
	readonly snapshots: string;
};

/** A snapshot file's content (schema 1). */
export type Snapshot = {
	readonly schema: 1;
	readonly odin: string;
	readonly at: string;
	readonly worktree: string;
	readonly branch: string | null;
	readonly head: string | null;
	readonly git_dir: string;
	readonly files: readonly Entry[];
	readonly skipped: readonly Skip[];
};

const LEFTOVER = /\.tmp-\d+-[0-9a-f]+$/;
export const LEFTOVER_MS = 60 * 60_000;

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const sha256 = (bytes: Uint8Array): string =>
	createHash("sha256").update(bytes).digest("hex");

/** Whose store: the common git dir and the worktree's id (cycleShardId). */
type StoreKey = { readonly common: string; readonly wtId: string };

/** A file in a store folder. */
type Named = { readonly dir: string; readonly name: string };

/** The store of `key.wtId` under the common git dir `key.common`; a link on the way is
    a thrown broken detail. Nothing is made yet. */
export const openStore = ({ common, wtId }: StoreKey): Store => {
	const parts = ["odin", "preserved", wtId];
	const root = join(common, ...parts).replaceAll("\\", "/");
	const store = {
		root,
		objects: `${root}/objects`,
		snapshots: `${root}/snapshots`,
	};
	const guarded = [
		...parts.map((_, at) => join(common, ...parts.slice(0, at + 1))),
		store.objects,
		store.snapshots,
		`${root}/lock`,
	];
	for (const path of guarded) {
		const problem = linkProblem(path);
		if (problem !== null) throw new Error(`preserve: ${problem}`);
	}
	return store;
};

/** Writes `bytes` as `dir/name` through a temp file and a rename. */
const writeAtomic = ({ dir, name }: Named, bytes: Uint8Array): void => {
	mkdirSync(dir, { recursive: true });
	const temp = `${dir}/${name}.tmp-${process.pid}-${randomBytes(2).toString("hex")}`;
	try {
		writeFileSync(temp, bytes, { flag: "wx" });
		renameSync(temp, `${dir}/${name}`);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
};

/** The leftover temp files of `store`: older ones deleted, younger ones left; one
    diagnostic each. */
export const sweepLeftovers = (store: Store, now: Date): string[] =>
	[store.objects, store.snapshots].flatMap((dir) =>
		existsSync(dir)
			? readdirSync(dir)
					.filter((name) => LEFTOVER.test(name))
					.sort()
					.map((name) => sweepOne({ dir, name }, now))
			: [],
	);

const sweepOne = ({ dir, name }: Named, now: Date): string => {
	const path = `${dir}/${name}`;
	try {
		if (now.getTime() - lstatSync(path).mtimeMs <= LEFTOVER_MS)
			return `preserve: left the leftover ${name} (younger than 60 min; another run may be writing it)`;
		rmSync(path, { recursive: true, force: true });
		return `preserve: removed the leftover ${name} (older than 60 min)`;
	} catch (error) {
		return `preserve: could not remove the leftover ${name}: ${messageOf(error)}`;
	}
};

/** True when the copy of `file` in `store` is a file whose bytes hash to its name. */
const copyHolds = (store: Store, file: Entry): boolean => {
	const path = `${store.objects}/${file.sha256}`;
	if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return false;
	return sha256(readFileSync(path)) === file.sha256;
};

/** Writes each file's copy unless a good one is there; a copy that was there and did
    not match is written again, with a diagnostic. A failed write is thrown broken. */
export const writeCopies = (store: Store, collected: Collected): string[] => {
	const done = new Set<string>();
	const diagnostics: string[] = [];
	for (const file of collected.files) {
		if (done.has(file.sha256)) continue;
		done.add(file.sha256);
		const path = `${store.objects}/${file.sha256}`;
		if (copyHolds(store, file)) continue;
		const existed = lstatSync(path, { throwIfNoEntry: false }) !== undefined;
		try {
			writeAtomic({ dir: store.objects, name: file.sha256 }, file.bytes);
		} catch (error) {
			throw new Error(
				`preserve: cannot write the copy of ${file.path}: ${messageOf(error)}`,
			);
		}
		if (existed)
			diagnostics.push(
				`preserve: the copy of ${file.path} did not match; written again`,
			);
	}
	return diagnostics;
};

/** Reads back every copy `files` names; one that is missing or does not hash to its
    name and size is a thrown broken detail. */
export const verifyCopies = (store: Store, files: readonly Entry[]): void => {
	for (const file of files) {
		const path = `${store.objects}/${file.sha256}`;
		let bytes: Buffer;
		try {
			bytes = readFileSync(path);
		} catch (error) {
			throw new Error(
				`preserve: the copy of ${file.path} cannot be read back: ${messageOf(error)}`,
			);
		}
		if (bytes.length !== file.size || sha256(bytes) !== file.sha256)
			throw new Error(
				`preserve: the copy of ${file.path} does not match its snapshot`,
			);
	}
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isEntry = (value: unknown): value is Entry =>
	isRecord(value) &&
	(value.side === "worktree" || value.side === "git-dir") &&
	typeof value.path === "string" &&
	Number.isInteger(value.size) &&
	typeof value.sha256 === "string" &&
	/^[0-9a-f]{64}$/.test(value.sha256);

const isSkip = (value: unknown): value is Skip =>
	isRecord(value) &&
	(value.side === "worktree" || value.side === "git-dir") &&
	typeof value.path === "string" &&
	typeof value.reason === "string";

/** The snapshot in `text`, or null when it is not a whole schema-1 snapshot. */
export const parseSnapshot = (text: string): Snapshot | null => {
	try {
		const value: unknown = JSON.parse(text);
		if (!isRecord(value) || value.schema !== 1) return null;
		const { files, skipped } = value;
		if (!Array.isArray(files) || !files.every(isEntry)) return null;
		if (!Array.isArray(skipped) || !skipped.every(isSkip)) return null;
		return value as Snapshot;
	} catch {
		return null;
	}
};

/** The newest snapshot that reads whole, with its file name; each newer one that does
    not is renamed `<name>.unreadable`, with a diagnostic. */
export const newestSnapshot = (
	store: Store,
): {
	readonly found: { readonly name: string; readonly snapshot: Snapshot } | null;
	readonly diagnostics: readonly string[];
} => {
	if (!existsSync(store.snapshots)) return { found: null, diagnostics: [] };
	const names = readdirSync(store.snapshots)
		.filter((name) => name.endsWith(".json"))
		.sort()
		.reverse();
	const diagnostics: string[] = [];
	for (const name of names) {
		const path = `${store.snapshots}/${name}`;
		const snapshot = parseSnapshot(readFileSync(path, "utf-8"));
		if (snapshot !== null) return { found: { name, snapshot }, diagnostics };
		renameSync(path, `${path}.unreadable`);
		diagnostics.push(
			`preserve: snapshot ${name} is unreadable; set aside as ${name}.unreadable`,
		);
	}
	return { found: null, diagnostics };
};

/** Writes `snapshot` as a new snapshot file named by its time,
    `YYYYMMDDTHHMMSSmmmZ-<4 hex>.json`; returns the name. */
export const writeSnapshot = (store: Store, snapshot: Snapshot): string => {
	const stamp = snapshot.at.replace(/[-:.]/g, "");
	const name = `${stamp}-${randomBytes(2).toString("hex")}.json`;
	try {
		writeAtomic(
			{ dir: store.snapshots, name },
			Buffer.from(`${JSON.stringify(snapshot, null, "\t")}\n`),
		);
	} catch (error) {
		throw new Error(
			`preserve: cannot write the snapshot ${name}: ${messageOf(error)}`,
		);
	}
	return name;
};
