// packet-model.ts — what every `odin packet` section is built from, read once: the
// call's options, the located feature files, the verified revisions and the files the
// candidate changed. Section builders (packet-sections.ts, packet-checks.ts) only read
// it; each pushes its diagnostics into `notes`.

import type { ContractBehavior } from "../skills/_shared/test-contract.mjs";
import type { SliceDecisions } from "./packet-decisions.ts";
import type { EvidenceFile } from "./packet-evidence.ts";
import type {
	Located,
	PacketOptions,
	Patch,
	Revisions,
} from "./packet-input.ts";
import type { Glossary } from "./packet-types.ts";
import type { ChangedFile, WriteSet } from "./packet-writeset.ts";

export type PacketModel = {
	readonly options: PacketOptions;
	readonly located: Located;
	readonly sliceId: string;
	/** The slice body without frontmatter, Developer Context and TDD Evidence. */
	readonly normative: string;
	readonly contract: {
		readonly behaviors: readonly ContractBehavior[];
		readonly exempt: number;
		readonly problem?: string;
	};
	/** Candidate mode only. */
	readonly revisions: Revisions | null;
	/** The commit history is read from: base in candidate mode, else --base or HEAD. */
	readonly historyRev: string | null;
	readonly patch: Patch | null;
	readonly evidence: readonly EvidenceFile[];
	/** The --graph file, canonical, and as the packet shows it. */
	readonly graph: { readonly abs: string; readonly display: string } | null;
	readonly writeSet: readonly string[];
	/** How the write-set was read: what it names that was left out, for section 4. */
	readonly writeSetRead: WriteSet;
	/** Candidate mode only: every file base..candidate changes. */
	readonly changed: readonly ChangedFile[] | null;
	/** The touched files: planned (concrete write-set entries) or changed (minus the
	    feature's own `.odin/` files). */
	readonly touched: readonly string[];
	/** The repository's GLOSSARY.md, capped (packet-glossary.ts), or null: none. */
	readonly glossary: Glossary | null;
	/** The decisions `odin decide` logged (packet-decisions.ts). */
	readonly decisions: SliceDecisions;
};

export const SECTION_STATUSES = ["built", "not-available", "none"] as const;
type SectionStatus = (typeof SECTION_STATUSES)[number];

export type BuiltSection<D extends object = object> = {
	readonly title: string;
	readonly body: string;
	readonly status: SectionStatus;
	readonly data: D;
};

/** The line a part that could not be built shows, never an empty space. */
export const notAvailable = (why: string): string => `not available: ${why}`;

/** `items` as a Markdown list, or `- none` style text when empty. */
export const bullets = (items: readonly string[], empty: string): string =>
	items.length ? items.map((item) => `- ${item}`).join("\n") : `- ${empty}`;

export const code = (text: string): string => `\`${text}\``;
