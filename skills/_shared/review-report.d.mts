// Types of the packet side of review-report.mjs, for src/ (allowJs is off).

export declare const REVIEW_ROLES: readonly string[];

/** What a packet line keeps of a packet's text. */
export declare const packetFacts: (text: string) => {
	readonly packet_sha256: string;
	readonly lines: number;
	readonly last_line_sha256: string;
	readonly last_line_chars: number;
};
