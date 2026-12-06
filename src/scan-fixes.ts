// scan-fixes.ts — `odin scan`'s `data.fixes` (scan.ts): how to fix each unsuppressed
// blocking finding, once per (file, rule_id, advisory), sorted that way. An unreadable or
// too-large blob and a non-blocking advisory have no fix. Each fix says what to do by its
// rule and carries the `secrets.allow` entry that would accept the finding instead
// (`allow`, a JSON object). It holds only paths, rule ids, advisory ids and checked
// package names: never a matched value or a line's text.

import { posix } from "node:path";
import {
	SPIKE_MARKER,
	UNCHECKED_RULE_IDS,
} from "../skills/_shared/secret-rules.mjs";

/** The finding fields a fix is built from. */
export type FixableFinding = {
	readonly file: string;
	readonly rule_id: string;
	readonly suppressed: boolean;
	readonly advisory?: string;
	readonly blocking?: boolean;
};

export type Fix = {
	readonly file: string;
	readonly rule_id: string;
	readonly advisory?: string;
	readonly fix: string;
	readonly allow: {
		readonly path: string;
		readonly rule_id: string;
		readonly reason: string;
	};
};

/** What a fix needs beyond the finding: the package each advisory upgrades (keyed by
    `upgradeKey`) and the lockfile each drifted package.json should update. */
export type FixContext = {
	readonly upgrades: ReadonlyMap<string, string>;
	readonly lockfiles: ReadonlyMap<string, string>;
};

const ALLOW_REASON = "<why this is safe to commit>";
const REMOVE = "remove it from the branch (and rotate it if it was real)";
const UNCHECKED: readonly string[] = UNCHECKED_RULE_IDS;

// The package manager of each lockfile name.
const PACKAGE_MANAGERS: ReadonlyMap<string, string> = new Map([
	["pnpm-lock.yaml", "pnpm"],
	["package-lock.json", "npm"],
	["yarn.lock", "yarn"],
	["bun.lock", "bun"],
	["bun.lockb", "bun"],
]);

/** The key of one advisory on one lockfile in `FixContext.upgrades`. */
export const upgradeKey = (file: string, advisory: string): string =>
	`${file}\0${advisory}`;

/** The lockfile-drift fix: install with the lockfile's package manager in its folder. */
const driftFix = (file: string, context: FixContext): string => {
	const lockfile = context.lockfiles.get(file) ?? "";
	const pm =
		PACKAGE_MANAGERS.get(posix.basename(lockfile)) ?? "the package manager";
	const folder = posix.dirname(lockfile);
	const where = folder === "." ? "" : ` in ${folder}`;
	return `run ${pm} install${where} and commit ${lockfile}`;
};

/** The vulnerable-dependency fix: upgrade the named package, else see the advisory. */
const advisoryFix = (finding: FixableFinding, context: FixContext): string => {
	const advisory = finding.advisory ?? "";
	const upgrade = context.upgrades.get(upgradeKey(finding.file, advisory));
	return upgrade === undefined
		? `see ${advisory}`
		: `upgrade ${upgrade} past ${advisory}`;
};

/** What to do about one finding, by its rule. */
const fixText = (finding: FixableFinding, context: FixContext): string => {
	switch (finding.rule_id) {
		case "tracked-env-file":
			// Never the path: a name holding shell syntax must not become a command.
			return "remove the file from git (git rm --cached) and rotate it if it was real";
		case "lockfile-drift":
			return driftFix(finding.file, context);
		case "vulnerable-dependency":
			return advisoryFix(finding, context);
		case SPIKE_MARKER:
			return "remove the spike code or the marker";
		default:
			return REMOVE;
	}
};

/** True when `finding` blocks the verdict: a real rule, not suppressed, not an advisory
    below high. */
export const isBlocking = (finding: FixableFinding): boolean =>
	!UNCHECKED.includes(finding.rule_id) &&
	!finding.suppressed &&
	finding.blocking !== false;

const keyOf = (f: FixableFinding): string =>
	`${f.file}\0${f.rule_id}\0${f.advisory ?? ""}`;

const order = (a: string, b: string): number => (a < b ? -1 : Number(a > b));

/** The fixes of `findings`: one per unsuppressed blocking (file, rule_id, advisory). */
export const fixesOf = (
	findings: readonly FixableFinding[],
	context: FixContext,
): Fix[] => {
	const unique = new Map(
		findings.filter(isBlocking).map((finding) => [keyOf(finding), finding]),
	);
	return [...unique.entries()]
		.sort(([a], [b]) => order(a, b))
		.map(([, finding]) => ({
			file: finding.file,
			rule_id: finding.rule_id,
			...(finding.advisory === undefined ? {} : { advisory: finding.advisory }),
			fix: fixText(finding, context),
			allow: {
				path: finding.file,
				rule_id: finding.rule_id,
				reason: ALLOW_REASON,
			},
		}));
};
