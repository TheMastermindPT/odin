// node-floor.mjs — the single owner of the oldest Node.js major Odin runs on. bin/odin's
// gate (bin/_node-gate.mjs), doctor's node check (src/doctor-checks.ts) and the session
// hook's warning (hooks/bootstrap-session.mjs) all read it here.
//
// Plain JavaScript that an old Node can parse: bin/odin imports it before it knows the
// running Node can strip types.
//
// Importable: MIN_NODE_MAJOR, nodeMajor, meetsNodeFloor. Pure.

/** Odin's helpers, its CLI and its tests run on this Node.js major and newer. */
export const MIN_NODE_MAJOR = 24;

/** The major of a Node.js version (`24.1.0`, `v20.0.0`); NaN when it cannot be read. */
export const nodeMajor = (version) =>
	Number.parseInt(String(version).replace(/^v/, "").split(".")[0] ?? "", 10);

/** True when `version` is MIN_NODE_MAJOR or newer; false when it cannot be read. */
export const meetsNodeFloor = (version) => {
	const major = nodeMajor(version);
	return Number.isInteger(major) && major >= MIN_NODE_MAJOR;
};
