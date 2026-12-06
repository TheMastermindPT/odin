// packet-evidence.ts — the evidence files a candidate packet lists. Each must exist. A
// prior review report is broken, so an earlier reviewer's conclusions never reach a
// fresh review: a path under `.odin/artifacts/reviews/`, a file named `review-*.md`, or
// a Markdown file whose frontmatter says `kind: review` (or `type: review`) or that holds
// a `## Plan Review` table outside code fences (stored under `.odin/evidence/`). A preflight
// result passed as evidence (an `odin preflight` JSON envelope, or slice-preflight.mjs's
// text lines) gets a compact summary; any other file is listed with its size and hash.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { headingTitles } from "./markdown.ts";
import { absolutePath, displayPath } from "./packet-input.ts";
import type { AbsPath, GivenPath } from "./packet-types.ts";

const MAX_LINES = 20;

// The review table artifact-review-dispatch.md has the parent persist (`## Plan Review
// (<review-step>)`), wherever it is stored: after approval it lives in the evidence
// folder, under no review-like name.
const REVIEW_TABLE = /^plan review\b/i;

export type EvidenceFile = {
	readonly display: string;
	readonly bytes: number;
	readonly sha256: string;
	/** The compact preflight summary lines, when the file is a preflight result. */
	readonly preflight: readonly string[] | null;
};

/** Why `abs` (with text `text`) is a prior review report, or null. */
const reviewReason = (abs: AbsPath, text: string): string | null => {
	if (abs.includes("/.odin/artifacts/reviews/"))
		return "it is under .odin/artifacts/reviews/";
	const name = abs.slice(abs.lastIndexOf("/") + 1);
	if (/^review-.*\.md$/i.test(name)) return "its name is review-*.md";
	if (!name.toLowerCase().endsWith(".md")) return null;
	const lf = text.replace(/\r\n/g, "\n");
	const fm = parseFrontmatter(lf);
	if (fm.kind === "review" || fm.type === "review")
		return "its frontmatter says it is a review";
	const table = headingTitles(lf).find((t) => REVIEW_TABLE.test(t));
	return table ? `it holds a \`## ${table}\` review table` : null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const capped = (lines: readonly string[]): string[] =>
	lines.length > MAX_LINES
		? [...lines.slice(0, MAX_LINES), `… ${lines.length - MAX_LINES} more`]
		: [...lines];

const listOf = (data: Record<string, unknown>, key: string): string[] => {
	const value = data[key];
	return Array.isArray(value) ? value.map(String) : [];
};

/** The summary of an `odin preflight` envelope, or null for any other JSON. */
const envelopeSummary = (text: string): string[] | null => {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!isRecord(parsed) || parsed.command !== "preflight") return null;
	const data = isRecord(parsed.data) ? parsed.data : {};
	return [
		`preflight ${String(parsed.status)}, verdict ${String(parsed.verdict)}: ${String(parsed.summary)}`,
		...capped([
			...listOf(data, "findings").map((f) => `finding: ${f}`),
			...listOf(data, "unchecked").map((u) => `unchecked: ${u}`),
		]),
	];
};

/** The summary of slice-preflight.mjs's text output, or null for any other text. */
const linesSummary = (text: string): string[] | null => {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	if (!lines[0]?.startsWith("preflight: ")) return null;
	const kept = lines.filter((l) =>
		/^(?:finding|unchecked|diagnostic): /.test(l),
	);
	return [lines[0], ...capped(kept)];
};

/** One evidence path read and checked; throws when it is missing or a prior review. */
const readEvidence = (
	root: AbsPath,
	given: GivenPath,
	cwd: AbsPath,
	forCross: boolean,
): EvidenceFile => {
	const abs = absolutePath(given, cwd);
	if (!existsSync(abs) || !statSync(abs).isFile())
		throw new Error(`evidence is not a readable file: ${given}`);
	const bytes = readFileSync(abs);
	const text = bytes.toString("utf-8");
	const review = reviewReason(abs, text);
	if (review)
		throw new Error(
			`evidence ${given} is a prior review report (${review}): an earlier reviewer's conclusions never go into a fresh review`,
		);
	return {
		display: displayPath(root, given, abs, forCross),
		bytes: bytes.length,
		sha256: createHash("sha256").update(bytes).digest("hex"),
		preflight: envelopeSummary(text) ?? linesSummary(text),
	};
};

/** Every evidence path of the call, checked; throws on the first broken one. With
    `forCross` a path outside the repository is shown by its file name only. */
export const readEvidenceFiles = (
	root: AbsPath,
	given: readonly GivenPath[],
	cwd: AbsPath,
	forCross = false,
): EvidenceFile[] =>
	given.map((path) => readEvidence(root, path, cwd, forCross));
