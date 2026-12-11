// tests/helpers/recon-fixtures.mjs: throwaway repositories and output readers for the
// annotate recon helper tests. Call `cleanRecon()` from an afterEach.

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { git, initRepo } from "./git-fixtures.mjs";
import { scaled } from "./timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const HELPER = join(ROOT, "skills", "annotate", "_helpers", "recon.mjs");
export const TIMEOUT = scaled(60_000);

const dirs = [];

/** Removes every folder made since the last call. */
export const cleanRecon = () => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
};

export const tempDir = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-recon-"));
	dirs.push(dir);
	return dir;
};

export const put = (root, rel, text = "x\n") => {
	const file = join(root, ...rel.split("/"));
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
};

/** A committed repository holding `files` (path -> text). */
export const repoWith = (files) => {
	const dir = initRepo(join(tempDir(), "repo"));
	for (const [rel, text] of Object.entries(files)) put(dir, rel, text);
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "fixture");
	return dir;
};

export const reconWith = (extra, cwd, ...args) =>
	spawnSync(process.execPath, [HELPER, ...args], {
		cwd,
		encoding: "utf-8",
		// A temp folder must never be read as inside some enclosing repository.
		env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(cwd), ...extra },
	});

export const recon = (cwd, ...args) => reconWith({}, cwd, ...args);

/** The rows of a `---<label>---` block. */
export const block = (stdout, label) => {
	const lines = stdout.replace(/\r\n/g, "\n").split("\n");
	const start = lines.indexOf(`---${label}---`);
	if (start < 0) return [];
	const rows = [];
	for (const line of lines.slice(start + 1)) {
		if (line.startsWith("---")) break;
		if (line.trim()) rows.push(line);
	}
	return rows;
};

/** The value of the first `<key>:` header line. */
export const header = (stdout, key) => headers(stdout, key)[0];

/** The values of every `<key>:` header line, in order. */
export const headers = (stdout, key) =>
	stdout
		.split("\n")
		.filter((line) => line.startsWith(`${key}:`))
		.map((line) => line.slice(key.length + 1).trim());

/** `count` files named f<i>.ts under `folder`. */
export const many = (folder, count) =>
	Object.fromEntries(
		Array.from({ length: count }, (_, i) => [
			`${folder}/f${i}.ts`,
			`export const v${i} = ${i};\n`,
		]),
	);

export const pkg = (fields) => `${JSON.stringify(fields, null, 2)}\n`;

export { git };
