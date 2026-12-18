// tests/cross-model-prose.test.mjs — the cross-model (`odin cross`) prose, wired verbatim:
// the Mechanism Options steps (scout packet, optional cross-model scout), the scout's
// JSON honesty contract, design's offer, the review dispatch paragraph, implement's
// offer, and deep-review's verification of cross-model findings. The wording is the
// prose owner's; each piece is pinned exactly once, between its neighbours.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { skillCorpus } from "./helpers/skill-refs.mjs";

// W4-T2 T3: architectural-review is split across SKILL.md, references/ and
// templates/, so an absence or a count holds over all of them, never one file.
const AR_CORPUS = skillCorpus("architectural-review", { templates: true });

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\r\n/g,
		"\n",
	);

const SCOUT_PACKET =
	'For a feature slice, build this packet mechanically with `odin packet --mode scout --slice-file <slice file> [--base <rev>] [--trigger "<reason>"] [--seam-fit "<line>"] [--do-not-read <path>]... [--for-cross] --out <path>`; it shows `Outcomes` in place of the Test Contract, warns when it has only a contract to show, drops `Architecture`, `Decisions`, `Approach`, `Chosen mechanism`, `Developer Context`, `TDD Evidence`, and `Already rejected` at every heading level, emits repo-relative paths only, and with `--for-cross` runs the pre-send secret, personal-path, and `ODIN_PRIVATE_TERMS` gate before writing anything (exit `2`, `{ file, line, rule_id }` only on any hit).';

const CROSS_SCOUT =
	'3b. **Optional cross-model scout (opt-in, human-approved).** When `.odin/config.json` sets `review.cross`, or when the developer asks for a second model, offer a cross-model scout alongside `odin:mechanism-scout` and ask the developer before sending the packet outside this session. Once approved, build the scout packet with `--for-cross` (pre-send gated) and choose one path: (a) **T3 Code**: fetch the answer JSON Schema with `odin cross schema --role scout`, pass the gated scout packet and schema to a read-only `delegate_task` child on the other provider (for example Antigravity), save its JSON reply, and run `odin cross ingest --role scout --file <reply.json> --rev <base> --provider <p> --model <m>`; or (b) **headless CLI**: run `odin cross run --role scout --packet <packet.md> --rev <base>` (pass `--driver <name>` only when the developer explicitly asked for a second model in this session while `review.cross` is off; never pass `--driver` unasked; note `--base` is for `--role review` only; the pre-send gate checks packet and prompt for secrets and personal paths before spawning `agy` in a detached worktree at `<base>`). Treat `unavailable` (when all drivers failed, follow its T3 pointer; when config is off and no `--driver` was requested, ask the developer) and `broken` (tampered worktree, bad schema, escaping path) as distinct open states under step 6, never as "no alternatives". Save the normalised JSON beside `mechanism-options-<n>.md` as `mechanism-options-<n>-cross.json`; its `options` rows, `anchored`, and `fewer_than_two_reason` follow the same comparison and honesty rules as `odin:mechanism-scout`.';

const SCOUT_JSON =
	"Cross-model scout runs (`odin cross run|ingest --role scout`) use the same honesty contract in JSON: `options[]` with one object per column, optional `anchored`, and optional `fewer_than_two_reason` (blank strings do not count; fewer than two options without `fewer_than_two_reason` reads `uncertain`).";

const DESIGN =
	"When `.odin/config.json` enables `review.cross` (or the developer requests another model), offer the cross-model scout option in **Mechanism Options** and confirm with the developer before sending the packet externally.";

const DISPATCH =
	'**Optional cross-model review (opt-in, human-approved).** A slice review runs it only when the developer explicitly asks for a second model for that review. `review.cross` in `.odin/config.json` does not turn it on here: it runs the cross-model review once per feature, at deep-review. Ask the developer before sending the packet externally. Build the portable packet with `odin packet --mode <intent|candidate> --for-cross ... --out <packet.md>` (repo-relative paths only, same frozen identity and contract hashes; `--for-cross` runs the pre-send secret, personal-path, and `ODIN_PRIVATE_TERMS` gate and exits `2` with `{ file, line, rule_id }` only and nothing written on any hit). Then choose one path: (a) **T3 Code**: fetch the answer JSON Schema with `odin cross schema --role review`, pass the gated packet and schema to a read-only `delegate_task` child on the other provider, save its JSON reply, and run `odin cross ingest --role review --file <reply.json> --rev <rev> --provider <p> --model <m>` (pass `--driver agy` instead of the default `t3` when ingesting a hand-run `agy` answer); or (b) **headless CLI**: run `odin cross run --role review --packet <packet.md> --rev <rev> [--base <base>]` (pass `--driver <name>`, such as `--driver agy`, only when the developer explicitly asked for a second model in this session while `review.cross` is off; never pass `--driver` unasked; `--base <base>` attaches `diff.patch` and is for `--role review` only; the pre-send gate checks packet, prompt, and patch before spawning and stops on `changes-required`). Save the normalised result under the slice\'s `evidence/reviews` folder as `cross-review-<round>.json`. Findings marked `ingest_status: "ok"` join the merged `## Plan Review` table with `source` set to lowercase `cross:<provider>/<model>` (never overriding mandatory reviewers), mapping cross severities to table tiers (`blocker` -> `blocker`, `major` -> `concern`, `minor` and `nit` -> `suggestion`) with `plan-loc: n/a`, `codebase-loc: <first evidence path:startLine>`, `dimension: cross-review`, `finding: <title>: <claim>`, and `recommendation: see claim`; findings marked `rejected-by-ingest` stay in diagnostics and never enter the table. Record `unavailable` or `broken` cross-model outcomes separately above the table without waiving mandatory reviews.';

const IMPLEMENT =
	"With `review.cross` on, cross-model review runs once per feature, at deep-review, not per slice. Only when the developer explicitly asks for a second model on this slice, also offer the opt-in cross-model review in the shared dispatch contract (asking the developer before any external send) using `odin packet --mode candidate --for-cross` (pre-send gated; exits `2` with `{ file, line, rule_id }` only and writes nothing on any hit).";

const DEEP_REVIEW =
	'Any opt-in cross-model findings (`odin cross run --role review --base <BASE> --rev <TIP>` for range reviews, passing `--driver <name>` only when the developer explicitly asked for a second model in this session while `review.cross` is off; or `odin cross schema --role review` + human-approved T3 `delegate_task` + `odin cross ingest --role review --driver t3|agy ...`, saved under `.odin/artifacts/reviews/`, never the sibling-file `Peer-Mirror` lens) enter Step 6 on the same footing: every `ingest_status: "ok"` finding passes through `claim-verifier` before it can reach the final artifact or trigger a fix round. In Step 7, store unique cross-model findings in the deep-review store with `kind: "dr"`, `lens: "X"`, and required `source: "cross:<provider>/<model>"` (cross severities `blocker`, `major`, `minor`, `nit` may be passed as is because `store add` maps them automatically to `critical`, `important`, `suggestion`, `discuss`); if a cross finding duplicates an existing lens finding on the same defect, merge it into that lens finding rather than storing a duplicate record. Ask the developer before any cross-model send, the same as every other cross path; the outward-action hook asks again for `odin cross run`. For a range review, leave out `--packet`: `odin cross run --role review --base <BASE> --rev <TIP>` builds the range packet itself. Record an `unavailable` or `broken` cross run, or one the pre-send gate stopped with `changes-required`, in `## Reconciliation Notes` with its summary, never as "no cross findings".';

/** `text` holds `piece` exactly once, and that once is inside `context`. */
const pinned = (path, piece, context) => {
	const text = read(path);
	expect(text.split(piece)).toHaveLength(2);
	expect(text).toContain(context);
};

describe("the cross-model prose", () => {
	it("W3 F4: every cross-model path fetches the schema and passes --driver only when asked", () => {
		for (const path of [
			"skills/_shared/artifact-review-dispatch.md",
			"skills/_shared/dimension-sweep-and-checkpoint.md",
			// W4-T2 C3: architectural-review's cross-model paragraphs moved
			// verbatim to optional-modes.md.
			"skills/architectural-review/references/optional-modes.md",
		]) {
			const text = read(path);
			expect(text, path).toContain("never pass `--driver` unasked");
			expect(text, path).toContain("odin cross schema --role ");
			expect(text, path).not.toContain("**T3 Code** —");
			expect(text, path).not.toContain("**headless CLI** —");
		}
		for (const { file, text } of AR_CORPUS) {
			expect(text, file).not.toContain("**T3 Code** —");
			expect(text, file).not.toContain("**headless CLI** —");
		}
		// W4-T1 A: deep-review's cross-model paragraph moved verbatim to optional-modes.md.
		for (const path of ["skills/deep-review/references/optional-modes.md"])
			expect(read(path)).toContain(
				"passing `--driver <name>` only when the developer explicitly asked for a second model in this session while `review.cross` is off",
			);
	});

	it("the dimension sweep ends Mechanism Options step 2 with the scout packet, on the same line", () => {
		pinned(
			"skills/_shared/dimension-sweep-and-checkpoint.md",
			SCOUT_PACKET,
			`\n   \`odin:mechanism-scout\` never sees the chosen mechanism. ${SCOUT_PACKET}\n3. **Dispatch one \`odin:mechanism-scout\`** with that packet.`,
		);
	});

	it("the dimension sweep holds the cross-model scout as item 3b, between steps 3 and 4", () => {
		pinned(
			"skills/_shared/dimension-sweep-and-checkpoint.md",
			CROSS_SCOUT,
			`\n   chosen mechanism anyway.\n${CROSS_SCOUT}\n4. **Compare, then decide with the developer.**`,
		);
	});

	it("mechanism-scout states the JSON honesty contract after its OPTION-count line", () => {
		pinned(
			"agents/mechanism-scout.md",
			SCOUT_JSON,
			`\`options: <k>\` is always last and counts the \`OPTION\` rows. ${SCOUT_JSON}\n`,
		);
	});

	it("design offers the cross-model scout at the end of its Mechanism Options bullet", () => {
		pinned(
			"skills/design/SKILL.md",
			DESIGN,
			`\`unavailable\`, \`broken\` and \`anchored\` are open questions there. ${DESIGN}\n- In the normal lane (**Lanes**), when a decision rejects an option`,
		);
	});

	it("the review dispatch states it as its own paragraph after the Agent calls, before section 2", () => {
		pinned(
			"skills/_shared/artifact-review-dispatch.md",
			DISPATCH,
			`  prompt: review_packet\n})\n\`\`\`\n\n${DISPATCH}\n\n## 2. Validate outcomes and persist the table\n`,
		);
	});

	it("implement offers it at the end of Section 3 step 3, on the same line", () => {
		pinned(
			"skills/implement/SKILL.md",
			IMPLEMENT,
			`\n3. Dispatch the reviewers the lane requires (shared **Lanes**) through \`Agent\` using the shared dispatch contract. Reviewers are read-only; your own inspection does not substitute for their review. ${IMPLEMENT}\n\nApply project-defined gates`,
		);
	});

	it("deep-review points at its cross-model verification right after Step 6's opening sentence", () => {
		// W4-T1 A: the paragraph moved verbatim to optional-modes.md under its own
		// heading; SKILL.md keeps a pointer to it between the same neighbours.
		pinned(
			"skills/deep-review/references/optional-modes.md",
			DEEP_REVIEW,
			`## Cross-model findings (Step 6)\n\n${DEEP_REVIEW}\n\n## `,
		);
		const skill = read("skills/deep-review/SKILL.md");
		expect(skill).not.toContain("Any opt-in cross-model findings");
		expect(skill).toContain(
			"at its cited `file:line`.\n\nWhen `review.cross` is enabled in `.odin/config.json`, the developer asks for a second model, or a cross-model run was attempted (any outcome, including `unavailable`, `broken`, or `changes-required`), read `references/optional-modes.md` §Cross-model findings before dispatching `claim-verifier`. With `review.cross` on, this range run is the feature's one cross-model review: slice reviews skip it unless the developer asks.\n\n**Dispatch** after Step 5's reconciled severity map is final",
		);
	});
});
