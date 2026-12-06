// doctor-python.ts — the python check of `odin doctor`, run only when the repository
// holds Python tests or project manifests. For each Python project folder (each folder
// holding a manifest, else the root) it asks runners.mjs for the `.venv` pytest would run
// from, then reads that venv's site-packages with import-guard.mjs (no Python is run): a
// `.pth` line, `.egg-link` or editable finder that points outside the repository and the
// venv is a problem, since tests would import code from elsewhere; a file whose paths
// cannot be told is unknown, never ok. Files in a fixture or mock folder are test data,
// not a project: they are left out, and each such folder is listed as not checked.

import { join, relative } from "node:path";
import { editableInstalls, within } from "../skills/_shared/import-guard.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { isPythonManifest, runnerAt } from "../skills/_shared/runners.mjs";
import {
	isFixtureOrMock,
	isPythonTest,
} from "../skills/_shared/source-vocab.mjs";
import {
	type Check,
	type CheckStatus,
	check,
	type FileList,
	worst,
} from "./doctor-checks.ts";

type Finding = {
	readonly status: CheckStatus;
	readonly lines: readonly string[];
};

const parentOf = (path: string): string =>
	path.split("/").slice(0, -1).join("/");

/** `path` from the repository root `top` with `/`, else as given. */
const shown = (top: string, path: string): string =>
	within(top, path) ? relative(top, path).replaceAll("\\", "/") : path;

/** The venv of the Python project in `folder` and what its site-packages point at. */
const projectFinding = (root: string, folder: string): Finding => {
	const name = folder || ".";
	const place = runnerAt(root, folder, "pytest");
	if ("why" in place)
		return { status: "problem", lines: [`${name}: ${place.why}`] };
	const venv = join(root, place.home);
	const read = editableInstalls(venv);
	if ("unknown" in read)
		return { status: "unknown", lines: [`${name}: ${read.unknown}`] };
	const top = realPath(root);
	const home = realPath(venv);
	const outside = read.entries.filter(({ target }) => {
		const real = realPath(target);
		return !within(top, real) && !within(home, real);
	});
	const problems = outside.map(
		({ file, target }) =>
			`${name}: ${shown(top, file)} points outside the repository: ${target}`,
	);
	const unsure = read.unreadable.map(
		(why) => `${name}: cannot tell where it points: ${why}`,
	);
	if (problems.length > 0 || unsure.length > 0)
		return {
			status: problems.length > 0 ? "problem" : "unknown",
			lines: [...problems, ...unsure],
		};
	const count = read.entries.length;
	return {
		status: "ok",
		lines: [
			`${name}: ${place.exe}, ${count} editable path(s) inside the repository or its venv`,
		],
	};
};

const SUMMARY: Record<CheckStatus, (n: number) => string> = {
	ok: (n) =>
		`${n} Python project(s), each with a .venv on this repository's code`,
	unknown: () => "Python: what a venv puts on the path cannot all be told",
	problem: (n) => `Python: ${n} project folder(s) to fix`,
};

/** The folder of `path` down to its first fixture or mock folder (`tests/fixtures`). */
const fixtureFolder = (path: string): string => {
	const names = path.split("/");
	return names.slice(0, names.findIndex(isFixtureOrMock) + 1).join("/");
};

/** The Python manifests and tests outside fixture and mock folders, and the fixture
    folders holding the rest: test data, not a project to set up. */
const pythonFiles = (paths: readonly string[]) => {
	const python = paths.filter((p) => isPythonManifest(p) || isPythonTest(p));
	const real = python.filter((p) => !isFixtureOrMock(p));
	const skipped = [
		...new Set(python.filter(isFixtureOrMock).map(fixtureFolder)),
	].sort();
	return {
		manifests: real.filter(isPythonManifest),
		hasTests: real.some(isPythonTest),
		skipped: skipped.map((folder) => `${folder}: fixture folder, not checked`),
	};
};

/** The python check over the repository's files (see the header). */
export const pythonCheck = (root: string, files: FileList): Check => {
	if ("why" in files)
		return check("python", "unknown", `Python not checked: ${files.why}`);
	const { manifests, hasTests, skipped } = pythonFiles(files.paths);
	if (manifests.length === 0 && !hasTests)
		return check(
			"python",
			"ok",
			skipped.length > 0
				? "no Python tests or manifests outside fixture folders"
				: "no Python tests or manifests",
			skipped,
		);
	const folders =
		manifests.length > 0 ? [...new Set(manifests.map(parentOf))].sort() : [""];
	const findings = folders.map((folder) => projectFinding(root, folder));
	const status = worst(findings.map((f) => f.status));
	const count =
		status === "ok"
			? findings.length
			: findings.filter((f) => f.status === status).length;
	return check("python", status, SUMMARY[status](count), [
		...findings.flatMap((f) => f.lines),
		...skipped,
	]);
};
