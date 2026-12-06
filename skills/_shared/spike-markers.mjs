// spike-markers.mjs — slice-preflight.mjs's throwaway-spike guard: every line the slice's
// diff (base..candidate) adds that holds a spike marker (secret-rules.mjs, rule
// `spike-marker`) is a `spike-marker: <file>:<line>` finding, the line counted in the
// candidate's file. Files in the tool's own `.odin/` folder (isToolHome) are never
// checked, and an `.odin/config.json` `secrets.allow` entry for `spike-marker` whose
// path matches the file accepts it, as it does for `odin scan`. The matched text is
// never part of a finding. A diff git cannot produce throws (a broken call).
//
// Importable: spikeMarkerFindings.

import { spawnSync } from "node:child_process";
import { allowsFinding } from "./odin-config.mjs";
import { hasSpikeMarker, SPIKE_MARKER } from "./secret-rules.mjs";
import { isToolHome } from "./source-vocab.mjs";

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** The `-U0` diff of `path` from `base` to `candidate`; throws when git fails. */
const diffOf = (root, base, candidate, path) => {
	const res = spawnSync(
		"git",
		[
			"diff",
			"-U0",
			"--no-color",
			"--no-ext-diff",
			"--no-textconv",
			"--no-renames",
			base,
			candidate,
			"--",
			path,
		],
		{ cwd: root, encoding: "utf-8", maxBuffer: 256 * 1024 * 1024 },
	);
	if (res.status !== 0)
		throw new Error(
			`git diff failed for ${path}: ${String(res.stderr).trim().split("\n")[0]}`,
		);
	return res.stdout;
};

/** The added lines of `diff`, each `{ at, text }` with its candidate line number. A
    `-U0` hunk lists its removed lines before its added ones, so only `+` lines count. */
const addedLines = (diff) => {
	const added = [];
	let next = 0;
	for (const line of diff.split("\n")) {
		const hunk = HUNK.exec(line);
		if (hunk) next = Number(hunk[1]);
		else if (next > 0 && line.startsWith("+"))
			added.push({ at: next++, text: line.slice(1) });
	}
	return added;
};

/** The candidate line numbers of the added lines of `diff` that hold a spike marker. */
const markedLines = (diff) =>
	addedLines(diff)
		.filter(({ text }) => hasSpikeMarker(text))
		.map(({ at }) => at);

/** True when an allow entry accepts a spike marker in `path`. */
const allowed = (allow, path) => allowsFinding(allow, path, SPIKE_MARKER);

/** The spike-marker findings of the slice: `changed` its root-relative changed paths,
    `allow` the checked config's `secrets.allow`. */
export const spikeMarkerFindings = (
	{ root, base, candidate },
	changed,
	allow,
) =>
	[...changed]
		.filter((path) => !isToolHome(path) && !allowed(allow, path))
		.sort()
		.flatMap((path) =>
			markedLines(diffOf(root, base, candidate, path)).map(
				(line) => `${SPIKE_MARKER}: ${path}:${line}`,
			),
		);
