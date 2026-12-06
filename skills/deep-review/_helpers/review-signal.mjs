// review-signal.mjs — deep-review's signal mode (W4b B), and the one owner of its limits.
// High-signal mode is for large changes: quality lenses report only behavior defects, a
// boundary lens walks boundary-pairs.mjs's pairs, and hygiene items go to one capped pass.
//
//   node review-signal.mjs --manifest <code-review-files.json> [--signal high|normal]
//                          [--depth light|full]
//
// Run it at the repository root. At light depth (high-signal behavior runs only at full
// depth) the mode is always normal, with reason `light depth`. At full depth (the
// default) a passed --signal wins. With none, the mode is high when the manifest's
// reviewable file count is over HIGH_SIGNAL_FILES or the net diff's changed lines
// (added plus removed, `git diff --numstat`, net-diff.mjs) are over HIGH_SIGNAL_LINES,
// so a fixup-heavy branch counts only what it changes at its tip. Output:
//
//   signal: high|normal
//   reason: <why>
//   hygiene_cap: <n>        (high only)
//
// A manifest or git read that fails, or a --signal or --depth it does not know, prints
// `signal: broken: <why>` and exits 1, never a mode (R1).
//
// Importable: HIGH_SIGNAL_FILES, HIGH_SIGNAL_LINES, HYGIENE_CAP, reviewSignal.

import { isMain } from "../../_shared/is-main.mjs";
import { REVIEW_SIGNALS } from "../../_shared/review-signals.mjs";
import { gitRoot, netNumstat, readManifest } from "./net-diff.mjs";

// Uncalibrated until the W4 Part 2 evals: more reviewable files than this turns
// high-signal mode on.
export const HIGH_SIGNAL_FILES = 80;
// Uncalibrated until the W4 Part 2 evals: more changed lines than this turns
// high-signal mode on.
export const HIGH_SIGNAL_LINES = 6000;
// Uncalibrated until the W4 Part 2 evals: the most rows the one hygiene pass keeps.
export const HYGIENE_CAP = 15;

const DEPTHS = ["light", "full"];

/** The signal mode of a review and the reason for it. At light depth it is always
    normal; else `passed` is the signal=… token, when one was passed; otherwise the
    size of the change decides. */
export function reviewSignal({ depth = "full", passed, reviewable, lines }) {
	if (depth === "light") return { signal: "normal", reason: "light depth" };
	if (passed) return { signal: passed, reason: `passed signal=${passed}` };
	if (reviewable > HIGH_SIGNAL_FILES)
		return {
			signal: "high",
			reason: `${reviewable} reviewable files over HIGH_SIGNAL_FILES (${HIGH_SIGNAL_FILES})`,
		};
	if (lines > HIGH_SIGNAL_LINES)
		return {
			signal: "high",
			reason: `${lines} changed lines over HIGH_SIGNAL_LINES (${HIGH_SIGNAL_LINES})`,
		};
	return {
		signal: "normal",
		reason: `${reviewable} reviewable file(s), ${lines} changed line(s): at or under both limits`,
	};
}

// Each option and the field it fills.
const OPTIONS = {
	"--manifest": "manifest",
	"--signal": "passed",
	"--depth": "depth",
};

/** `--manifest <path>`, an optional `--signal high|normal` and `--depth light|full`;
    throws on anything else. */
function parseArgs(argv) {
	const options = {};
	for (let i = 0; i < argv.length; i += 2) {
		const [flag, value] = [argv[i], argv[i + 1]];
		if (!Object.hasOwn(OPTIONS, flag))
			throw new Error(`unknown option ${flag}`);
		if (value === undefined) throw new Error(`${flag} needs a value`);
		options[OPTIONS[flag]] = value;
	}
	return checkOptions(options);
}

/** The parsed options, or a throw naming the missing manifest or an unknown signal. */
function checkOptions(options) {
	if (!options.manifest)
		throw new Error("--manifest <code-review-files.json> is required");
	if (options.passed !== undefined && !REVIEW_SIGNALS.includes(options.passed))
		throw new Error(
			`--signal must be ${REVIEW_SIGNALS.join(" or ")} (got: ${options.passed})`,
		);
	if (options.depth !== undefined && !DEPTHS.includes(options.depth))
		throw new Error(`--depth must be light or full (got: ${options.depth})`);
	return options;
}

/** The CLI's stdout for `argv`; throws on a broken read or call. Light depth still
    reads the manifest, so a broken one is never a mode. */
function runCli(argv) {
	const { manifest: path, passed, depth } = parseArgs(argv);
	const manifest = readManifest(path);
	const lines =
		depth === "light"
			? 0
			: netNumstat(manifest, gitRoot(process.cwd())).reduce(
					(sum, f) => sum + f.added + f.deleted,
					0,
				);
	const { signal, reason } = reviewSignal({
		depth,
		passed,
		reviewable: (manifest.changedFiles ?? []).length,
		lines,
	});
	return [
		`signal: ${signal}`,
		`reason: ${reason}`,
		...(signal === "high" ? [`hygiene_cap: ${HYGIENE_CAP}`] : []),
	]
		.map((line) => `${line}\n`)
		.join("");
}

if (isMain(import.meta.url)) {
	try {
		process.stdout.write(runCli(process.argv.slice(2)));
	} catch (error) {
		const detail = String(error?.message ?? error).split("\n")[0];
		process.stdout.write(`signal: broken: ${detail}\n`);
		process.exitCode = 1;
	}
}
