// rule-ratchet.ts: the fixtures the rule-ratchet tests share: a rule file's text, a rule
// entry, a repository whose HEAD commits rule ratchets, and an `odin ratchet` caller
// that checks every envelope against the command's schema.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { runCli } from "../../src/cli.ts";
import { envelopeSchema } from "../../src/contract.ts";
import { ratchetCommand } from "../../src/ratchet.ts";
import { evidenceRepo } from "./evidence.ts";
import { validate } from "./json-schema.ts";

export const HEADER = {
	why: "eval runs text",
	source: "4f2a9c1",
	created: "2026-12-06",
};

/** The text of a rule file `id` matching `pattern`, TypeScript unless `extra` says. */
export const ruleText = (
	id: string,
	pattern = "evil($A)",
	extra: Record<string, unknown> = {},
	odin: Record<string, unknown> = {},
): string =>
	`${JSON.stringify(
		{
			id,
			language: "TypeScript",
			rule: { pattern },
			metadata: { odin: { ...HEADER, ...odin } },
			...extra,
		},
		null,
		2,
	)}\n`;

export const ruleEntry = (id: string, paths?: readonly string[]) => ({
	id,
	rule: `.odin/rules/${id}.yml`,
	...(paths === undefined ? {} : { paths }),
});

export const FILES = {
	"src/a.ts": "evil(1); evil(2)\nok()\n",
	"src/b.ts": "// note\nevil(3)\n",
	"src/c.js": "evil(4)\n",
	"lib/d.ts": "evil(5)\n",
};

/** The `.odin/` files of `ratchets` and their rule texts, by path. */
export const policyFiles = (
	ratchets: readonly object[],
	rules: Record<string, string>,
): Record<string, string> => ({
	...Object.fromEntries(
		Object.entries(rules).map(([id, text]) => [`.odin/rules/${id}.yml`, text]),
	),
	".odin/config.json": JSON.stringify({ version: 1, ratchets }),
});

/** A repository whose HEAD commits `files`, the rule entries and their rule files. */
export const repoWith = (
	ratchets: readonly object[],
	files: Record<string, string | Buffer> = FILES,
	rules: Record<string, string> = { "no-evil": ruleText("no-evil") },
) => {
	const r = evidenceRepo();
	r.commit("feat: code\n", { ...files, ...policyFiles(ratchets, rules) });
	const baseline = (value: object) =>
		r.put(".odin/ratchets.json", `${JSON.stringify(value)}\n`);
	const readBaseline = () =>
		JSON.parse(readFileSync(join(r.dir, ".odin", "ratchets.json"), "utf-8"));
	return { ...r, baseline, readBaseline };
};

export type Row = {
	readonly id: string;
	readonly baseline: number | null;
	readonly count: number | null;
	readonly state: string;
	readonly where: readonly string[];
	readonly unsure: readonly string[];
	readonly uncounted: string | null;
};

/** `odin ratchet ...args` in-process, on the clock `now` when given; the envelope must
    match the schema. */
export const ratchet = (
	cwd: string,
	args: readonly string[] = [],
	now?: () => number,
) => {
	const out = runCli(["ratchet", ...args], {
		cwd,
		...(now === undefined ? {} : { now }),
	});
	const env = JSON.parse(out.text);
	expect(validate(env, envelopeSchema(ratchetCommand))).toEqual([]);
	return { exitCode: out.exitCode, env };
};

export const rowOf = (env: { data: { ratchets: Row[] } }, id: string) =>
	env.data.ratchets.find((row) => row.id === id);

/** A clock whose every reading is 6000 ms after the last: each ast-grep run is slow. */
export const slowClock = (): (() => number) => {
	let at = 0;
	return () => {
		at += 6000;
		return at;
	};
};

export const SLOW_NOTE = "slow: ast-grep took 6000 ms for 1 rule(s)";
