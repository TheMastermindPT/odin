// secret-rules.mjs — the one owner of the rules `odin scan` (src/scan.ts) checks: what a
// secret, a tracked environment file, a personal path or a private term looks like.
// A rule answers only whether it hit; it never returns the text it matched, so a caller
// cannot leak the value by accident.
//
//   content rules   one line at a time: the token shapes below, personal-path
//                   (home-path.mjs), private-term (the ODIN_PRIVATE_TERMS patterns
//                   odin-issue.mjs builds, passed in) and spike-marker (a throwaway
//                   spike's marker after a comment opener)
//   path rules      the file's path: tracked-env-file (isEnvFile, templates excluded)
//
// unreadable and too-large are not rules: they say a blob could not be checked, so no
// allow entry can ever suppress them (UNCHECKED_RULE_IDS).
//
// Importable: SECRET_RULE_IDS, UNCHECKED_RULE_IDS, SPIKE_MARKER, lineRuleIds,
// pathRuleIds, hasSpikeMarker, tokenRuleIds.

import { hasPersonalPath } from "./home-path.mjs";
import { isEnvFile } from "./source-vocab.mjs";

/** The token shapes, each `[rule id, pattern]`; no pattern is global. */
const TOKEN_RULES = [
	["private-key", /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/],
	["aws-access-key-id", /(?<![A-Z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Z0-9])/],
	[
		"github-token",
		/(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})(?![A-Za-z0-9_])/,
	],
	[
		"slack-token",
		/(?<![A-Za-z0-9-])xox[abprs]-[0-9A-Za-z-]{10,}(?![A-Za-z0-9-])/,
	],
	[
		"stripe-secret-key",
		/(?<![A-Za-z0-9_])[sr]k_live_[A-Za-z0-9]{24,}(?![A-Za-z0-9_])/,
	],
	[
		"anthropic-key",
		/(?<![A-Za-z0-9_-])sk-ant-(?:api|admin)\d{2}-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/,
	],
	[
		"openai-key",
		/(?<![A-Za-z0-9_-])(?:sk-proj-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9]{48})(?![A-Za-z0-9_-])/,
	],
	[
		"google-api-key",
		/(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/,
	],
	// An npm access token, or any value an `.npmrc` gives `_authToken` except a
	// `${NPM_TOKEN}` placeholder read from the environment.
	[
		"npm-auth-token",
		// A literal _authToken value is token characters only (8+), so a ${NPM_TOKEN}
		// placeholder, or this very pattern written down, never reads as a token.
		/(?<![A-Za-z0-9_])npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])|:_authToken[ \t]*=[ \t]*["']?[A-Za-z0-9._~+/=-]{8,}(?![^\s"'])/,
	],
];

const TRACKED_ENV_FILE = "tracked-env-file";
const PERSONAL_PATH = "personal-path";
const PRIVATE_TERM = "private-term";

// A throwaway spike left in the tree: its marker after a comment opener (`//`, `#`,
// `/*`, `<!--`, `--`, or a leading `*`). A markdown heading or `*` bullet naming the
// marker reads the same way, on purpose. The marker is built from parts, so this file
// never holds it after a comment opener.
export const SPIKE_MARKER = "spike-marker";
const MARKER = ["ODIN", "SPIKE"].join("-");
const SPIKE_PATTERN = new RegExp(
	String.raw`(?:\/\/|#|\/\*|<!--|--|^\s*\*)\s*${MARKER}\b`,
);
// The dependency checks of `odin scan` (src/scan-drift.ts, src/scan-audit.ts): no line
// or path rule here, but ids an allow entry may name all the same.
const LOCKFILE_DRIFT = "lockfile-drift";
const VULNERABLE_DEPENDENCY = "vulnerable-dependency";

/** Every built-in rule id: the ones an allow entry may name. */
export const SECRET_RULE_IDS = Object.freeze([
	...TOKEN_RULES.map(([id]) => id),
	TRACKED_ENV_FILE,
	PERSONAL_PATH,
	PRIVATE_TERM,
	SPIKE_MARKER,
	LOCKFILE_DRIFT,
	VULNERABLE_DEPENDENCY,
]);

/** The ids of a blob that could not be checked: never a rule, never allowed. */
export const UNCHECKED_RULE_IDS = Object.freeze(["unreadable", "too-large"]);

/** True when one of `patterns` occurs in `line`. `search` ignores `lastIndex`, so a
    global pattern never skips a later line. */
const anyIn = (line, patterns) =>
	patterns.some((pattern) => line.search(pattern) !== -1);

/** The ids of the content rules that hit `line`, each once, in rule order;
    `privatePatterns` are the private terms' patterns (privateTermPattern). */
export const lineRuleIds = (line, privatePatterns = []) => [
	...tokenRuleIds(line),
	...(hasPersonalPath(line) ? [PERSONAL_PATH] : []),
	...(anyIn(line, privatePatterns) ? [PRIVATE_TERM] : []),
	...(SPIKE_PATTERN.test(line) ? [SPIKE_MARKER] : []),
];

/** The ids of the token rules alone that hit `line` (private keys, cloud and service
    tokens), each once, in rule order: for `odin preserve`, which must not skip a log
    for a personal path or a private term. */
export function tokenRuleIds(line) {
	return TOKEN_RULES.filter(([, pattern]) => pattern.test(line)).map(
		([id]) => id,
	);
}

/** True when `line` holds a spike marker after a comment opener: the spike-marker rule
    alone, for slice-preflight.mjs. */
export const hasSpikeMarker = (line) => SPIKE_PATTERN.test(line);

/** The ids of the path rules that hit `path`. */
export const pathRuleIds = (path) =>
	isEnvFile(path) ? [TRACKED_ENV_FILE] : [];
