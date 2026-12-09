// tests/arch-review-prepub-prose.test.mjs — the architectural-review prose of the
// pre-public slice AR, each piece pinned exactly once, between its neighbours:
//   A: Step 3.2's DB runtime enrichment is opt-in through
//      `architecture.postgres_stats_env` (a variable's name, never a fixed project's
//      paths or URL variable), and "not configured" is told apart from "unavailable".
//      psql runs only after `[ -n "$<NAME>" ]` passes; an empty variable is
//      "unavailable", never a psql call on its defaults (PR24 CR14).
//   B: Wave 1's peer-comparator (the D pair check) runs only with `peers=on`, the
//      token deep-review uses, and is off by default.
//   C: Step 12's handoff chain uses the feature layout of
//      skills/_shared/candidate-workflow.md (`slices/<NN>-<id>.md`).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { skillCorpus } from "./helpers/skill-refs.mjs";

// W4-T2 T3: architectural-review is split across SKILL.md, references/ and
// templates/, so an absence or a count holds over all of them, never one file.
const AR_CORPUS = skillCorpus("architectural-review", { templates: true });
/** How many times `piece` occurs across the architectural-review corpus. */
const corpusCount = (piece) =>
	AR_CORPUS.reduce((n, { text }) => n + text.split(piece).length - 1, 0);

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\r\n/g,
		"\n",
	);

const SKILL = "skills/architectural-review/SKILL.md";
// W4-T2 C3 moved the Wave-1 lens prompts, with the D pair check, here verbatim.
const CORE = "skills/architectural-review/references/core-prompts.md";
// W4-T2 C3 pass 2 + Block 4 PR-A moved the layer proposal, DB enrichment, and Step 12 template verbatim.
const SETUP = "skills/architectural-review/references/setup-and-model.md";
const SYNTH = "skills/architectural-review/references/synthesis-and-plan.md";

/** `text` holds `piece` exactly once, and that once is inside `context`. */
const pinned = (path, piece, context) => {
	const text = read(path);
	expect(text.split(piece)).toHaveLength(2);
	expect(text).toContain(context);
};

const DB_OPT_IN =
	"   **Database layer performance enrichment (opt-in).** This runs only when `.odin/config.json` sets `architecture.postgres_stats_env`, the name of the environment variable that holds a Postgres connection URL. Read the name from the config, or from the `architecture db stats:` part of the `config` line `odin doctor` prints. It runs only on the target's schema or migration files: the files that define its tables, as the responsibility agent classified them. There are no fixed paths. With `<NAME>` the variable's name (never its value), query pg_stat_statements for runtime evidence on the tables these files define. First check that the variable is non-empty with `[ -n \"$<NAME>\" ]`. When it is empty or unset, record `DB runtime: unavailable` and do not run psql: given an empty URL, psql falls back to its default connection, which can be another database. Only when it is non-empty, run:";

const DB_QUERY =
	'   psql "$<NAME>" -c "SELECT LEFT(query, 120), calls, ROUND(total_exec_time::numeric, 2) AS total_ms, shared_blks_read FROM pg_stat_statements WHERE query ~ \'table_name\' ORDER BY total_exec_time DESC LIMIT 10;"';

const DB_RISK =
	"Schema findings backed by runtime evidence outrank pure structural ones in the Risk Rollup.";

const DB_OUTCOMES =
	"When `architecture.postgres_stats_env` is not set, record `DB runtime: not configured`. When it is set but psql or the DB fails (the variable missing from the environment included), record `DB runtime: unavailable`. The two are different, and neither blocks the review: the structural lenses remain the fallback.";

describe("AR A: the DB runtime enrichment is opt-in", () => {
	it("Step 3.2 runs it only when architecture.postgres_stats_env is set, after the layer proposal", () => {
		pinned(
			SKILL,
			"when `.odin/config.json` sets `architecture.postgres_stats_env`, read `references/setup-and-model.md` §DB runtime evidence",
			"2. **Synthesize a layer proposal:** read `references/setup-and-model.md` §Layer proposal now and build the proposal per it.\n\n   **Database layer performance enrichment (opt-in):** when `.odin/config.json` sets `architecture.postgres_stats_env`, read `references/setup-and-model.md` §DB runtime evidence and follow its non-empty env check, `psql` query, and status recording rules (otherwise record `DB runtime: not configured`).\n",
		);
		pinned(
			SETUP,
			DB_OPT_IN,
			`## DB runtime evidence (Step 3)\n\n${DB_OPT_IN}\n   \`\`\`bash\n${DB_QUERY}\n   \`\`\`\n`,
		);
		pinned(
			SETUP,
			"onto its layer so the slop-lens wave (Step 5) and the per-layer loop (Step 7) know where each signal lands.",
			"## Layer proposal (Step 3)\n\nGroup by responsibility (not file count);",
		);
	});

	it("the paragraph ends with not configured and unavailable told apart, before the checkpoint", () => {
		pinned(
			SETUP,
			DB_OUTCOMES,
			`   \`\`\`\n   When psql succeeds, read \`references/setup-and-model.md\` §DB runtime evidence and fold its rows per it. ${DB_OUTCOMES}\n\n   For each table in the target's schema layer, capture:`,
		);
		pinned(SETUP, DB_RISK, `${DB_RISK}\n\n## Layer rules validation (Step 3)`);
	});

	it("no fixed project paths or URL variable are left in the skill", () => {
		expect(corpusCount("SUPABASE_DB_URL")).toBe(0);
		expect(corpusCount("`lib/db/` or `supabase/migrations/`")).toBe(0);
	});
});

const PEERS_HINT =
	'argument-hint: "[target path: file, directory, or module — empty auto-picks the densest source root] [peers=on]"';

const PEERS_TOKEN =
	"An optional `peers=on` token, removed before the target is read, turns on Wave 1's `peer-comparator` (the D pair check), which is off by default: the same token deep-review uses.";

const PEERS_D_END =
	"If the shared block is a repeated DECLARATION that should be a named type/helper, emit tagged **M (missing abstraction)** — don't force it into D.\"";

const PEERS_BULLET =
	"- **D pair check** (only when `peers=on` was passed and D ran): `peer-comparator` on the strongest D pair. It emits Mirrored / Missing / Diverged / Intentionally-absent, no severity. Without the token, skip it and record `peer comparison: off (default; peers=on runs it)` in the artifact's notes.";

// W4-T2 C3 cut the Subagent Usage table, which restated the steps; this was its
// Step 5b row. The gate now lives in the D pair bullet alone.
const PEERS_ROW =
	"| Step 5b Wave 1 (structural) | `lens-analyst` (G, Lc, D), `peer-comparator` (D pair; only with `peers=on`, off by default), `integration-scanner` (blast radius) — single parallel message, context-isolated. **Tc (temporal coupling) has NO agent** — metric-only |";

describe("AR B: the D pair check is off by default", () => {
	it("argument-hint documents peers=on after the target", () => {
		pinned(SKILL, PEERS_HINT, `${PEERS_HINT}\nshell-timeout: 10\n`);
	});

	it("the arguments paragraph explains the token right after the target", () => {
		pinned(
			SKILL,
			PEERS_TOKEN,
			`auto-picks the densest source root (by LOC + churn) and confirms via a checkpoint. ${PEERS_TOKEN}\n`,
		);
	});

	it("the D lens prompt no longer runs peer-comparator; the gated bullet follows it", () => {
		pinned(
			CORE,
			PEERS_BULLET,
			`${PEERS_D_END}\n${PEERS_BULLET}\n\nAlso dispatch`,
		);
		pinned(
			SKILL,
			"§Wave-1 lens prompts",
			"Before dispatching, read `references/core-prompts.md` §Wave-1 lens prompts and send each prompt verbatim with its placeholders filled, together with the D pair check and the `integration-scanner` it holds.",
		);
	});

	it("the cut dispatch table row is gone; the gated bullet is the only pair-check dispatch", () => {
		expect(read(SKILL)).not.toContain(PEERS_ROW);
		expect(read(SKILL)).not.toContain("on the strongest D pair");
		expect(read(CORE).split("on the strongest D pair")).toHaveLength(2);
		expect(corpusCount(PEERS_ROW)).toBe(0);
		expect(corpusCount("on the strongest D pair")).toBe(1);
	});

	it.each(AR_CORPUS.map((t) => [t.file, t.text]))(
		"no ungated peer-comparator dispatch is left in %s",
		(_file, text) => {
			expect(text).not.toContain(
				"Then, for the strongest pair, `peer-comparator`",
			);
			expect(text).not.toContain("`peer-comparator` (D pair),");
		},
	);
});

const CHAIN = [
	"The artifact is design-consumable per phase:",
	'- `/odin:design .odin/artifacts/architecture-reviews/{filename}.md "Phase 1: {phase name}"` writes a feature folder, `.odin/artifacts/features/<slug>/`, with `intent.md` and the first slice file.',
	"- Then `/odin:implement .odin/artifacts/features/<slug>/slices/<NN>-<id>.md` builds that slice.",
	"- Repeat per phase.",
].join("\n");

// W4 #2 S3: the Step 12 graduate pointer follows the chain, before the tip.
const GRADUATE =
	"- Recurring findings tagged `mechanizable` or classified `Still-open` / `Regressed` can graduate via `/odin:graduate <fp or finding ID>`.";

describe("AR C: the Step 12 handoff uses the feature layout", () => {
	it("Step 12 chains design into the feature folder, then implement on its slice file", () => {
		pinned(
			SKILL,
			"Read `references/synthesis-and-plan.md` §Presentation template now",
			"### Step 12: Present and Chain\n\nRead `references/synthesis-and-plan.md` §Presentation template now and present the review summary, top 3 fixes, and design/implement/graduate chain verbatim.\n",
		);
		pinned(
			SYNTH,
			CHAIN,
			`3. {ID} — \`file:line\` — {headline}\n\n${CHAIN}\n${GRADUATE}\n\n> Tip: run \`/clear\``,
		);
	});

	it("the old brief wording is gone", () => {
		expect(corpusCount("on the resulting brief")).toBe(0);
	});

	it("the layout words match briefs-and-approvals.md", () => {
		const layout = read("skills/_shared/briefs-and-approvals.md");
		expect(layout).toContain(
			"A new feature uses one folder, `.odin/artifacts/features/<slug>/`:",
		);
		expect(layout).toContain("own file, `slices/<NN>-<id>.md`");
		expect(layout).toContain("`intent.md` is the brief");
	});
});
