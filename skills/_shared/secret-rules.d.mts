// Types of secret-rules.mjs, for src/ (allowJs is off).

/** Every built-in rule id: the ones an allow entry may name. */
export declare const SECRET_RULE_IDS: readonly string[];
/** The ids of a blob that could not be checked: never a rule, never allowed. */
export declare const UNCHECKED_RULE_IDS: readonly ["unreadable", "too-large"];
/** The ids of the content rules that hit `line`, each once, in rule order. */
export declare const lineRuleIds: (
	line: string,
	privatePatterns?: readonly RegExp[],
) => string[];
/** The id of the throwaway-spike rule. */
export declare const SPIKE_MARKER: "spike-marker";
/** True when `line` holds a spike marker after a comment opener. */
export declare const hasSpikeMarker: (line: string) => boolean;
/** The ids of the path rules that hit `path`. */
export declare const pathRuleIds: (path: string) => string[];
/** The ids of the token rules alone that hit `line`, each once, in rule order. */
export declare const tokenRuleIds: (line: string) => string[];
