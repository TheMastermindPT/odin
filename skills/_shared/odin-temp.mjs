// odin-temp.mjs: the one owner of the names Odin gives the entries it makes directly in
// the system's temporary folder (os.tmpdir()). Every creator imports its prefix from
// here, and `odin clean` (src/clean.ts) reads the same list, so a new temp folder cannot
// be made under a name `odin clean` does not know.
//
//   TEMP_PREFIX.reproveRed   odin-rr-        reprove-red.mjs scratch copies
//   TEMP_PREFIX.importGuard  odin-guard-     import-guard.mjs probe folders
//   TEMP_PREFIX.gh           odin-gh-        gh.ts request bodies
//   TEMP_PREFIX.fenceDup     odin-fencedup-  fence-duplication-check.mjs scans
//   TEMP_PREFIX.zoo          odin-zoo-       the test fixture zoo's folders
//   TEMP_PREFIX.ignoreProbe  odin-ignore-    ignore-probe.ts throwaway repositories
//   TEMP_PREFIX.rules        odin-rules-     ratchet-rules.ts ast-grep runs over exported blobs
//   TEMP_PREFIX.facts        odin-jsfacts-   facts/js.mjs ast-grep runs over test files
//   TEMP_PREFIX.asked        odin-asked-     append-only.mjs copy of the text a yes was about
//   BRANCH_NOTES             odin-branch-notes  _branch-creations.mjs before-notes
//
// Importable: TEMP_PREFIX, BRANCH_NOTES, isOdinTempName. Pure, no file system.

export const TEMP_PREFIX = Object.freeze({
	reproveRed: "odin-rr-",
	importGuard: "odin-guard-",
	gh: "odin-gh-",
	fenceDup: "odin-fencedup-",
	zoo: "odin-zoo-",
	ignoreProbe: "odin-ignore-",
	rules: "odin-rules-",
	facts: "odin-jsfacts-",
	asked: "odin-asked-",
});

/** The one fixed-name folder Odin keeps in the temporary folder. */
export const BRANCH_NOTES = "odin-branch-notes";

const PREFIXES = Object.values(TEMP_PREFIX);

/** True when `name`, an entry directly in the temporary folder, is one Odin makes. */
export const isOdinTempName = (name) =>
	name === BRANCH_NOTES || PREFIXES.some((prefix) => name.startsWith(prefix));
