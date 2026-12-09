// tests/arch-review-cross-prose.test.mjs — the architectural-review prose for the
// optional domain glossary (`odin glossary`) and the opt-in cross-model verify and
// sweep passes (`odin cross --role verify|sweep`), wired verbatim: the SKILL.md steps
// (2.5, 2.7, 6, 6.5, 7.4, 7.5, 8, 12), the Slop Map row, the C lens, the review
// template, entity-mapper and interaction-sweeper. The wording is the prose owner's;
// each piece is pinned exactly once, between its neighbours.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\r\n/g,
		"\n",
	);

const SKILL = "skills/architectural-review/SKILL.md";
const TEMPLATE = "skills/architectural-review/templates/architecture-review.md";

const P01 =
	"5. **Load domain glossary (opt-in `GLOSSARY.md`).** Run `odin glossary`. Record its outcome in the Slop Map's `Domain glossary:` row and under `Ground truth ingested`: `built` carries the capped text (note `truncated` when set); `none` means no `GLOSSARY.md`; `empty` means an empty file (note the diagnostic, never say `none`); `broken` (exit 2 — dangling link, folder, or unreadable) records `glossary: broken (<summary>)` and continues without glossary terms (never silently treated as `none`). Pass the glossary text ONLY to Step 2.7 (`entity-mapper`) and Wave 2's `C` lens — never bloat the other lenses with it.";

// W4-T2 C3 pass 2 split P01 at a sentence boundary: the run stays in SKILL.md,
// the outcome rules moved verbatim to references/setup-and-model.md.
const P01_KEPT =
	"5. **Load domain glossary (opt-in `GLOSSARY.md`).** Run `odin glossary`.";
const P01_MOVED = P01.slice(P01_KEPT.length + 1);

const P02 =
	"Domain glossary (from Step 2.5 `odin glossary`): when `built`, paste the glossary text as canonical domain vocabulary — prefer its names when naming entities backed by code/type/contract seeds and note where code names diverge from glossary terms (never invent entities from the glossary without code basis); when `none`, `empty`, or `broken`, state that status verbatim.";

const P03 =
	'**Optional cross-model verify pass (opt-in, human-approved).** Claude\'s `claim-verifier` in `SKILL.md` Step 6 stays mandatory; a second model is a cross-check, never a replacement. When `.odin/config.json` enables `review.cross` (or the developer asks for a second model), ask the developer before sending claims externally. Write the candidate claims (and any `owner: NONE` claims as `lens: "owner"`) to `<scratchpad>/verify-input.json` (`{ target, claims: [{ id, lens, severity, claim, evidence: [{ path, startLine, endLine, quoted }] }] }`) and build the pre-send-gated portable packet with `odin cross packet --role verify --input <scratchpad>/verify-input.json --out <scratchpad>/verify-packet.md` (a `changes-required` gate hit stops with nothing written). Then either: (a) **T3 Code**: fetch the answer JSON Schema with `odin cross schema --role verify`, pass `<scratchpad>/verify-packet.md` and the schema to a read-only `delegate_task` child on the other provider, save its JSON reply, and run `odin cross ingest --role verify --input <scratchpad>/verify-input.json --file <reply.json> --rev <HEAD> --provider <p> --model <m>`; or (b) **headless CLI**: run `odin cross run --role verify --input <scratchpad>/verify-input.json --packet <scratchpad>/verify-packet.md --rev <HEAD>` (pass `--driver <name>` only when the developer explicitly asked for a second model in this session while `review.cross` is off; never pass `--driver` unasked; note `--base` is for `--role review` only). Record `unavailable` or `broken` outcomes separately in the Verification summary without altering Claude\'s tags. For each `ingest_status: "ok"` row, merge against Claude\'s tag by precedence: cross `Unverifiable`, `unanswered`, or `rejected-by-ingest` leaves Claude\'s tag unchanged (note in diagnostics); same-side outcomes (`Verified`/`Weakened` on both sides, or `Falsified`/`Resolved` on both sides) record `crossVerify: "agreed"` (carry any narrower `Weakened` justification into Step 7.4 triage); opposite-side outcomes across the keep/drop boundary — Claude `Verified`/`Weakened`/`Unverifiable` vs cross `Falsified`/`Resolved`, OR Claude `Falsified`/`Resolved` vs cross `Verified`/`Weakened` — become **`disputed`** (`crossVerify: "disputed"`, `crossVerifyNote: "<cross:provider/model> said <tag>: <justification>"`). Never silently drop or auto-upgrade a `disputed` finding at Step 6: carry it into Step 7.4 human triage with both verifiers\' justifications side by side.';

const P04 =
	"**Optional cross-model interaction sweep (opt-in, human-approved).** Claude's `interaction-sweeper` in `SKILL.md` Step 6.5 stays mandatory; its own compounds keep the Step 6.5 provenance rule. When `.odin/config.json` enables `review.cross` (or the developer asks for a second model) and Step 6.5 did not gate-skip, ask the developer before sending findings externally. Write the verified finding set to `<scratchpad>/sweep-input.json` (`{ target, layers, findings: [{ id, lens, severity, title, what, evidence: [{ path, startLine, endLine, quoted }] }], co_change }`) and build the pre-send-gated packet with `odin cross packet --role sweep --input <scratchpad>/sweep-input.json --out <scratchpad>/sweep-packet.md` (`changes-required` stops with nothing written). Then either: (a) **T3 Code**: fetch the answer JSON Schema with `odin cross schema --role sweep`, pass `<scratchpad>/sweep-packet.md` and the schema to a read-only `delegate_task` child on the other provider, save its JSON reply, and run `odin cross ingest --role sweep --input <scratchpad>/sweep-input.json --file <reply.json> --rev <HEAD> --provider <p> --model <m>`; or (b) **headless CLI**: run `odin cross run --role sweep --input <scratchpad>/sweep-input.json --packet <scratchpad>/sweep-packet.md --rev <HEAD>` (pass `--driver <name>` only when the developer explicitly asked for a second model in this session while `review.cross` is off; never pass `--driver` unasked; note `--base` is for `--role review` only). An empty `compounds: []` is `acceptable`; `unavailable` or `broken` is recorded separately without waiving Claude's sweep. Every cross compound with `ingest_status: \"ok\"` (already checked for >=2 distinct known constituents and >=2 distinct files at `<HEAD>`) passes through Claude's `claim-verifier` to verify its cross-file claim before joining `## Interaction compounds`, Step 7.3, and Step 10 with `Source: cross:<provider>/<model>`; compounds marked `rejected-by-ingest` or `Falsified` stay in diagnostics and never enter the report.";

const P05A =
	"- **Cross-verify `disputed` findings:** present BOTH Claude's `claim-verifier` justification and the cross verifier's justification (`crossVerifyNote`) side by side, and record the human's resolution in `statusNote` — a `disputed` finding cannot pass `store finalize` while `status` is `open` or `statusNote` is empty.";

const P05B =
	'   **Cross-verify provenance in the store:** when Step 6 ran the optional cross-model verify pass, record `crossVerify: "agreed"` or `crossVerify: "disputed"` (plus required non-empty `crossVerifyNote` when `"disputed"`) via `store add` or `store update` — `odin cross ingest` is read-only toward `.odin/artifacts/` and never writes the store. `store finalize` blocks any finding with `crossVerify: "disputed"` until it is triaged (`status` not `open`) with a non-empty `statusNote`.';

const P06 =
	"When `.odin/config.json` enables `review.cross` (or the developer asks for a second model) and `store.drift.resolved` is non-empty, offer the same opt-in, human-approved cross-model verify pass using `--store <prior-review.json> --ids <comma-separated resolved ids>` on `odin cross packet|run|ingest --role verify` (with `odin cross schema --role verify` on the T3 path, and passing `--driver <name>` on `run` only when the developer explicitly asked for a second model in this session while `review.cross` is off) (the prior store holds the evidence quotes `store.drift.resolved` omits); apply the Step 6 precedence rule — any disagreement between Claude and the cross verifier on whether a prior finding is truly fixed surfaces to the developer as `disputed` instead of assuming `Resolved`.";

const P07 = "· cross: {A} agreed, {D} disputed (omit cross when off)";

const P08 =
	"Domain glossary: {built ({kept_lines} lines[, truncated: {truncated}]) | empty | none | broken ({summary}) — from Step 2.5 `odin glossary`; glossary text is passed to entity-mapper and the C lens only}";

const P09 =
	"When Step 2.5 `odin glossary` returned `built`, use the supplied `GLOSSARY.md` text as the canonical domain names: a type or concept named differently from its glossary term is a drift candidate (cite both the glossary term and the code `file:line`); when `none`, `empty`, or `broken`, note that status rather than inventing glossary terms.";

const P10A =
	"- **Source:** {interaction-sweeper | cross:<provider>/<model> (claim-verifier checked) — omit when Claude interaction-sweeper}";

const P10B =
	"| **Cross-verify** | optional (`agreed` / `disputed` + `crossVerifyNote`) when opt-in cross-model verify ran at Step 6; `disputed` blocks `store finalize` until human triage records a `statusNote` |";

const P10C =
	"- **domain glossary** (`GLOSSARY.md` via `odin glossary`): {built ({kept_lines} lines[, truncated: {truncated}]) | empty | none | broken: {summary} — never reported as `none` when broken}.";

const P11A =
	"- **Domain glossary** (optional) — `GLOSSARY.md` text from `odin glossary` (when `built`), or its status (`none` / `empty` / `broken`). Canonical domain vocabulary for naming entities.";

const P11B =
	"When a domain glossary is supplied, prefer its canonical names for entities backed by those code seeds and note where code names diverge from glossary terms; never invent an entity from the glossary without a code/type/contract basis.";

const P12 =
	"Cross-model sweep runs (`odin cross run|ingest --role sweep`) use the same grounding contract in JSON: `compounds[]` with `{ id, headline, kind, constituents, root_cause, why_it_compounds, evidence, severity }`, where `constituents` names >=2 distinct known finding IDs and `evidence` quotes >=2 distinct repository files at `--rev` (`compounds: []` is `acceptable`; any compound failing those checks is `rejected-by-ingest`).";

const STEP6_GATE =
	'The Step-6 initial gate drops undisputed never-persisted Falsified and Resolved candidates and carries Verified, Weakened, Unverifiable, and cross-verify `disputed` candidates (including Claude Falsified/Resolved vs cross Verified/Weakened, with both justifications preserved for Step 7.4 human triage) into Step 7; surviving findings persist at 7.5 with a provisional `verify:"Verified"` + raw severity.';

const VERIFY_ROW =
	'| **Verify** | `Verified` / `Weakened` (demoted one tier) / `Unverifiable` (carried at its severity; its verifyNote names the settling run); undisputed `Falsified` and `Resolved` candidates are dropped at Step 6, while `crossVerify: "disputed"` disagreements stay retained for human triage |';

// W4-T2 C3 moved the Step 2.7 prompt, the cross-model paragraphs and the Step 7.5
// store prose verbatim into references/. Each moved piece is pinned once in its
// reference, under its section heading, and SKILL.md is pinned to point at that
// section at the same place in the step. Every cross-model pointer fires whenever
// cross-model review is configured, requested or attempted, whatever the outcome.
const REFS = "skills/architectural-review/references";
const CORE = `${REFS}/core-prompts.md`;
const OPTIONAL = `${REFS}/optional-modes.md`;
const STORE = `${REFS}/triage-and-store.md`;
const SETUP = `${REFS}/setup-and-model.md`;
const SYNTH = `${REFS}/synthesis-and-plan.md`;
const DRIFT = `${REFS}/drift-and-follow-ups.md`;
const CROSS =
	"When the **Cross-model trigger** fires, read `references/optional-modes.md`";
const CROSS_SWEEP =
	"When the **Cross-model trigger** fires (unless Step 6.5 gate-skipped), read `references/optional-modes.md`";
const CROSS_DEF =
	"**Cross-model trigger:** whenever `review.cross` is enabled in `.odin/config.json`, the developer asks for a second model, or a cross-model run was attempted (any outcome, including `unavailable`, `broken`, or `changes-required`), follow the `references/optional-modes.md` pointer at Steps 6, 6.5, 7.4, 7.5, and 8.";

/** `text` holds `piece` exactly once, and that once is inside `context`. */
const pinned = (path, piece, context) => {
	const text = read(path);
	expect(text.split(piece)).toHaveLength(2);
	expect(text).toContain(context);
};

describe("the architectural-review cross and glossary prose", () => {
	it("Step 2 loads the glossary as item 5, after standing decisions and before Step 2.7", () => {
		expect(`${P01_KEPT} ${P01_MOVED}`).toBe(P01);
		pinned(
			SKILL,
			P01_KEPT,
			`the Step 6 suppression, and the Step 7.4 record offer.\n\n${P01_KEPT} Then read \`references/setup-and-model.md\` §Domain glossary and record and pass on its outcome exactly per it.\n\n### Step 2.7: Build the System Model (top-down)\n`,
		);
		pinned(SETUP, P01_MOVED, `## Domain glossary (Step 2.5)\n\n${P01_MOVED}\n`);
		expect(read(SKILL)).not.toContain("never bloat the other lenses with it");
	});

	it("Step 2.7's entity-mapper prompt takes the glossary right after the divergence note", () => {
		pinned(
			CORE,
			P02,
			`note where the code diverges. ${P02} Name the canonical entities`,
		);
		pinned(
			SKILL,
			"Read `references/core-prompts.md` §Entity-mapper prompt now",
			"Otherwise dispatch ONE `entity-mapper`:\n\n   Read `references/core-prompts.md` §Entity-mapper prompt now and send it verbatim with its seeds filled.\n\nAfter the `entity-mapper` returns, read `references/setup-and-model.md` §System model usage and hold, carry and record the model per it.\n\n### Step 3: Plan Layer Structure\n",
		);
		pinned(
			SETUP,
			"Hold the returned model.",
			"## System model usage (Step 2.7)\n\nBefore planning layers, build the top-down",
		);
	});

	it("Step 6 offers the cross verify pass as its own paragraph, before Step 6.5", () => {
		pinned(SKILL, CROSS_DEF, `\n\n${CROSS_DEF}\n\n## Steps\n`);
		pinned(OPTIONAL, P03, `## Cross-model verify (Step 6)\n\n${P03}\n\n`);
		pinned(
			SKILL,
			`${CROSS} §Cross-model verify `,
			"Read `references/triage-and-store.md` once in full now (hold all sections through Step 7; re-read only if lost after compaction) and apply §Applying Step-6 verdicts.\n\n" +
				`${CROSS} §Cross-model verify now to offer the pass and handle its outcome.\n\n### Step 6.5: Full Interaction Sweep (re-join ALL waves)\n`,
		);
		pinned(
			STORE,
			"(whose candidates get the same suppression check at 7.3).",
			"(whose candidates get the same suppression check at 7.3).\n\n## Reading a layer (Step 7.1)",
		);
	});

	it("Step 6.5 offers the cross sweep as its own paragraph, before Step 7", () => {
		pinned(OPTIONAL, P04, `## Cross-model sweep (Step 6.5)\n\n${P04}\n\n`);
		pinned(
			SKILL,
			`${CROSS_SWEEP} §Cross-model sweep `,
			"Then read `references/synthesis-and-plan.md` §Interaction compound provenance and collect, hold and record the returned `IX` compounds per it.\n\n" +
				`${CROSS_SWEEP} §Cross-model sweep now to offer the pass and handle its outcome.\n\n### Step 7: Per-Layer Review and Triage (Loop)\n`,
		);
		pinned(
			SYNTH,
			"Record the `IX` count in frontmatter `interactions`.",
			"Record the `IX` count in frontmatter `interactions`.\n\n## Methodology principles (Step 9)",
		);
	});

	it("Step 7.4 triages disputed findings as the bullet after god-file candidates", () => {
		pinned(
			OPTIONAL,
			P05A,
			`## Disputed findings in triage (Step 7.4)\n\n${P05A}\n\n`,
		);
		pinned(
			STORE,
			"using the G-lens's named extractable units.",
			"using the G-lens's named extractable units.\n\n## Finding JSON (Step 7.5)",
		);
		pinned(
			SKILL,
			`${CROSS} §Disputed findings in triage`,
			`- Before the first triage call, apply \`references/triage-and-store.md\` §Triage options and every rule in it.\n- ${CROSS} §Disputed findings in triage before triaging any \`disputed\` finding.\n\n#### 7.5 Persist Each Triaged Finding\n`,
		);
	});

	it("Step 7.5 records cross-verify provenance, indented, before the content-patch paragraph", () => {
		pinned(
			OPTIONAL,
			P05B,
			`## Cross-verify provenance (Step 7.5)\n\n${P05B}\n\n`,
		);
		pinned(
			STORE,
			"count recording is otherwise unchanged.",
			"count recording is otherwise unchanged.\n\n## Content-field patches (Step 7.5)\n\n   **`store update` also accepts content-field patches**",
		);
		pinned(
			SKILL,
			`${CROSS} §Cross-verify provenance`,
			`§Verify verdicts to the finding's Step-6 verdict.\n\n   ${CROSS} §Cross-verify provenance before the first \`store add\`.\n\n   To fix a persisted finding's text or evidence, apply \`references/triage-and-store.md\` §Content-field patches.`,
		);
	});

	it("Step 8 offers the cross re-verify at the end of the Resolved re-verify paragraph", () => {
		pinned(
			OPTIONAL,
			P06,
			`## Cross-model drift re-verify (Step 8)\n\n${P06}\n`,
		);
		pinned(
			SKILL,
			`${CROSS} §Cross-model drift re-verify`,
			`§Resolved re-verify verdicts and act on every returned row per it.\n\n${CROSS} §Cross-model drift re-verify before reporting any Resolved row as fixed.\n\n### Step 9: Capture Emergent Methodology Principles\n`,
		);
		pinned(
			DRIFT,
			"reported to the developer with its settling run, never assumed fixed.",
			"reported to the developer with its settling run, never assumed fixed.\n\n## Follow-ups (Step 13)",
		);
	});

	it("Step 12's Verification line ends with the cross counts (in references/synthesis-and-plan.md)", () => {
		pinned(SYNTH, P07, `· {VR} resolved · {VU} unverifiable ${P07}\nDrift:`);
	});

	it("the Slop Map gains the Domain glossary row after Standing decisions", () => {
		pinned(
			"skills/architectural-review/references/slop-map.md",
			P08,
			`| omitted when none accepted\n${P08}\n\`\`\``,
		);
	});

	it("the C lens prompt uses the glossary just before its closing quote", () => {
		pinned(
			"skills/architectural-review/references/wave2-lenses.md",
			P09,
			`whether definitions AGREE or DRIFTED, and the canonical home. ${P09}"\n`,
		);
	});

	it("the template's IX block names its source after Aggregate severity", () => {
		pinned(
			TEMPLATE,
			P10A,
			`promoted when the interaction IS the defect}\n${P10A}\n`,
		);
	});

	it("the template's conventions table gains Cross-verify between Verify and Status", () => {
		pinned(TEMPLATE, P10B, `\n${VERIFY_ROW}\n${P10B}\n| **Status** |`);
	});

	it("W3 F4: the Step-6 gate and the Verify row keep disputed candidates for human triage", () => {
		pinned(
			STORE,
			STEP6_GATE,
			`a PERSISTED finding, never a hand-Edit.** ${STEP6_GATE} After the \`store add\``,
		);
		pinned(TEMPLATE, VERIFY_ROW, `\n${VERIFY_ROW}\n`);
	});

	it("the template's ground truth lists the domain glossary between standing decisions and mutation", () => {
		pinned(
			TEMPLATE,
			P10C,
			`| none | unreadable: {path — diagnostic}}.\n${P10C}\n- **mutation**`,
		);
	});

	it("entity-mapper takes the glossary as the input bullet after write-site counts", () => {
		pinned(
			"agents/entity-mapper.md",
			P11A,
			`Deterministic ownership anchor.\n${P11A}\n`,
		);
	});

	it("entity-mapper prefers glossary names at the end of the Entities paragraph", () => {
		pinned(
			"agents/entity-mapper.md",
			P11B,
			`Do not invent an entity with no type / contract / persistence basis. ${P11B}\n`,
		);
	});

	it("interaction-sweeper states the JSON contract after its no-interaction block", () => {
		pinned(
			"agents/interaction-sweeper.md",
			P12,
			`reproduced in code".}\n\`\`\`\n\n${P12}\n\n## Important Guidelines\n`,
		);
	});
});
