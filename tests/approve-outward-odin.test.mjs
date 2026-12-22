// tests/approve-outward-odin.test.mjs: the outward-action approval hook
// (hooks/approve-outward-actions.mjs) on odin's own commands: which ask (map publish
// --apply, evidence --post, cross run, a computed word before them) and which stay local
// (clean --apply). Moved from approve-outward-actions.test.mjs, which holds the rest.

import { afterAll, describe, it } from "vitest";
import { makeFixtures } from "./helpers/git-fixtures.mjs";
import { BROKEN, eventsIn, OUTWARD } from "./helpers/outward-hook.mjs";
import { scaled } from "./helpers/timeout.mjs";

// Some behaviors spawn over a hundred hook processes.
const TEST_TIMEOUT = scaled(120_000);

const FX = makeFixtures();
afterAll(() => FX.cleanup());
const { psEvent, expectAsks, expectSilent } = eventsIn(FX);

describe("odin clean --apply (Q6 C)", () => {
	it(
		"pin: odin clean is local, never an outward action: no opinion in any spelling",
		() => {
			expectSilent([
				"odin clean",
				"odin clean --apply",
				"odin clean --apply --older-than 48",
				"odin clean --older-than 1 --apply",
				"./bin/odin clean --apply",
				"node ./bin/odin clean --apply",
				'node "C:\\tools\\odin\\bin\\odin" clean --apply',
				"bin/odin.cmd clean --apply",
				"cd x && odin clean --apply",
				'bash -c "odin clean --apply"',
			]);
			expectSilent(["node bin/odin clean --apply"], psEvent);
		},
		TEST_TIMEOUT,
	);
});

describe("odin map publish --apply (W3c S4c)", () => {
	it(
		"pin: odin map publish --apply asks, in every spelling the tokenizer recognises",
		() => {
			expectAsks(
				[
					"odin map publish roadmap --apply",
					"odin map publish --apply roadmap --repo acme/app",
					"./bin/odin map publish roadmap --apply",
					"node ./bin/odin map publish roadmap --apply",
					"node C:/tools/odin/bin/odin map publish roadmap --repo a/b --apply",
					'node "C:\\tools\\odin\\bin\\odin" map publish roadmap --apply',
					"bin/odin.cmd map publish roadmap --apply",
					"cd x && odin map publish roadmap --apply",
					'bash -c "odin map publish roadmap --apply"',
				],
				`${OUTWARD}odin map publish --apply`,
			);
			expectAsks(
				["node bin/odin map publish roadmap --apply"],
				`${OUTWARD}odin map publish --apply`,
				psEvent,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin: map check, map sync, import-map and a dry-run map publish are not asked about",
		() => {
			expectSilent([
				"odin map check roadmap",
				"odin map sync roadmap --repo acme/app",
				"node bin/odin map sync roadmap",
				"odin import-map --effort roadmap --milestone v1",
				"odin map publish roadmap",
				"node ./bin/odin map publish roadmap --repo acme/app",
				"odin board --map roadmap --text",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed (W3 F1 Q27, Q29): computed subcommand words are broken, with or without a visible --apply",
		() => {
			expectAsks(
				[
					"odin $CMD",
					"odin $CMD --apply",
					"odin map $S $F",
					"odin map $S roadmap",
					"odin $(echo map) publish roadmap",
					"node bin/odin $SUB roadmap",
				],
				`${BROKEN} odin runs a computed subcommand`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed (W3 F1 Q29): a computed argument and a joined --apply= on map publish",
		() => {
			expectAsks(
				["odin map publish roadmap $FLAGS", "odin map publish $(cat f)"],
				`${BROKEN} odin map publish has a computed argument`,
			);
			expectAsks(
				["odin map publish roadmap --apply=true"],
				`${OUTWARD}odin map publish --apply`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed (W3 F1 Q27, Q29): xargs and parallel supply odin's arguments at run time",
		() => {
			expectAsks(
				[
					"echo roadmap | xargs odin map publish",
					"echo x | xargs -n1 odin.cmd evidence",
					"echo x | xargs odin board",
					"parallel odin map publish {} ::: a b",
				],
				BROKEN,
			);
			// A visible write flag still asks; the outward reason outranks the broken one.
			expectAsks(
				[
					"echo roadmap | xargs odin map publish --apply",
					"parallel odin map publish {} --apply ::: a b",
				],
				`${OUTWARD}odin map publish --apply`,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("odin evidence --post (W3 F1 Q28)", () => {
	it(
		"pin: odin evidence --post asks as outward; it upserts a PR comment",
		() => {
			expectAsks(
				[
					"odin evidence --base main --head HEAD --post",
					"node ./bin/odin evidence --post --base main --head HEAD --pr 4",
					'bash -c "odin evidence --base main --head HEAD --post"',
				],
				`${OUTWARD}odin evidence --post`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin: odin evidence without --post is not asked about",
		() => {
			expectSilent([
				"odin evidence --base main --head HEAD",
				"odin evidence --base main --head HEAD --out card.md",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed (W3 F1 Q29): a computed argument on odin evidence may hide --post",
		() => {
			expectAsks(
				[
					"odin evidence --base main --head HEAD $EXTRA",
					"odin evidence --base main $(cat args)",
				],
				`${BROKEN} odin evidence has a computed argument`,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("a computed word followed by an odin write (W3 F6 B1)", () => {
	const FOLLOWED = `${BROKEN} a computed word is followed by an outward git, gh or odin action`;

	it(
		"fail closed: a computed word followed by an outward odin call asks",
		() => {
			expectAsks(
				[
					'node "$ODIN_BIN" map publish --apply',
					'node "${CLAUDE_PLUGIN_ROOT}/bin/odin" evidence --post --pr 3',
				],
				FOLLOWED,
			);
			expectAsks(["node $env:ODIN_BIN map publish --apply"], FOLLOWED, psEvent);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin: a computed word followed by an odin read, a dry run or other words is not asked about",
		() => {
			expectSilent([
				'node "$ODIN_BIN" map publish',
				'node "$ODIN_BIN" status',
				// W4 fix 1 C: `cp "$A" "$B"` now asks (a computed write target).
				'diff "$A" "$B"',
				'echo "$X" evidence',
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("odin cross run (W3 F6 B3)", () => {
	it(
		"pin: odin cross run asks as outward, whatever its arguments, computed ones included",
		() => {
			expectAsks(
				[
					"odin cross run",
					"odin cross run --packet p.md",
					"node ./bin/odin cross run --packet p.md --worktree wt",
					"odin cross run $ARGS",
					"odin cross run --packet $(cat f)",
				],
				`${OUTWARD}odin cross run`,
			);
			expectAsks(
				["odin.cmd cross run --packet p.md"],
				`${OUTWARD}odin cross run`,
				psEvent,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"pin: cross packet, ingest, schema and a bare cross are not asked about",
		() => {
			expectSilent([
				"odin cross packet --out p.md",
				"odin cross ingest reply.json",
				"odin cross schema",
				"odin cross",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed: xargs odin cross run still asks; a computed word before it asks",
		() => {
			// The runner's broken reason (RUN_TARGETS) is outranked by the outward
			// one, as for `xargs odin map publish --apply`.
			expectAsks(["xargs odin cross run"], `${OUTWARD}odin cross run`);
			expectAsks(
				["echo x | xargs odin cross"],
				`${BROKEN} xargs supplies the arguments of odin at run time`,
			);
			expectAsks(
				['node "$ODIN_BIN" cross run --packet p.md'],
				`${BROKEN} a computed word is followed by an outward git, gh or odin action`,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("Start-Process running odin (W3 F6 B2)", () => {
	it(
		"pin: -ArgumentList straight after odin is read as odin's words, like git's",
		() => {
			expectAsks(
				[
					"Start-Process odin.cmd -ArgumentList 'map publish x --apply'",
					"Start-Process -FilePath odin.cmd -ArgumentList 'map','publish','--apply'",
				],
				`${OUTWARD}odin map publish --apply`,
				psEvent,
			);
			expectAsks(
				["Start-Process odin -ArgumentList 'evidence','--post'"],
				`${OUTWARD}odin evidence --post`,
				psEvent,
			);
			expectSilent(
				["Start-Process odin.cmd -ArgumentList 'status --all'"],
				psEvent,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"fail closed: -ArgumentList placed apart from the odin word is broken",
		() => {
			expectAsks(
				[
					"Start-Process -ArgumentList 'map publish --apply' -FilePath odin",
					"start -ArgumentList status odin.cmd",
				],
				`${BROKEN} Start-Process passes -ArgumentList apart from odin`,
				psEvent,
			);
		},
		TEST_TIMEOUT,
	);
});
