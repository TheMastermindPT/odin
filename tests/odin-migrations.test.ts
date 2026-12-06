// odin-migrations.test.ts: `odin migrations --base <rev> --head <rev>` (W4h C). For each
// migration the range adds, edits or deletes, it finds destructive DDL and a rollback
// path, read through git only; nothing is run. Maturity is the stricter of the
// merge-base's and the head's. With `maturity: production`, a destructive statement
// without the contract-step marker is changes-required and a missing rollback is
// uncertain; below production both are information. No output holds SQL text. Seams:
// runCli in-process on fixture repositories.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MATURITY_LEVELS } from "../skills/_shared/odin-config.mjs";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { migrationsGate } from "../src/evidence-gates.ts";
import { resolveRange } from "../src/evidence-range.ts";
import { migrationsCommand } from "../src/migrations.ts";
import { cleanupEvidenceFixtures, evidenceRepo } from "./helpers/evidence.ts";
import { validate } from "./helpers/json-schema.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(cleanupEvidenceFixtures);

const config = (maturity?: string) => ({
	".odin/config.json": JSON.stringify(
		maturity === undefined ? { version: 1 } : { version: 1, maturity },
	),
});

/** A repository at `maturity` whose feature commit adds `files`. */
const repoWith = (
	maturity: string | undefined,
	files: Record<string, string>,
) => {
	const r = evidenceRepo();
	r.commit("chore: config\n", config(maturity));
	const start = r.git("rev-parse", "HEAD");
	r.commit("feat: migrate\n", files);
	return { ...r, start };
};

const migrations = (cwd: string, base: string) => {
	const out = runCli(["migrations", "--base", base, "--head", "HEAD"], { cwd });
	const env = JSON.parse(out.text);
	expect(validate(env, envelopeSchema(migrationsCommand))).toEqual([]);
	return { exitCode: out.exitCode, env, text: out.text };
};

// The secret-looking names must never reach the output: findings name file:line only.
const DROP = "DROP TABLE customer_secrets_ledger;\n";
const DOWN = "CREATE TABLE customer_secrets_ledger (x int);\n";

describe("odin migrations: production", () => {
	it(
		"a destructive statement without the marker is changes-required, naming file:line and kind only",
		() => {
			const r = repoWith("production", {
				"db/migrations/0002_drop.sql": `-- tidy up\n${DROP}`,
				"db/migrations/0002_drop.down.sql": DOWN,
			});
			const { exitCode, env, text } = migrations(r.dir, r.start);
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data.maturity).toBe("production");
			expect(env.data.migrations).toEqual([
				{
					path: "db/migrations/0002_drop.sql",
					destructive: [{ line: 2, kind: "DROP TABLE" }],
					contract_step: false,
					rollback: "down file",
				},
			]);
			expect(env.data.findings).toEqual([
				"destructive without a contract step: db/migrations/0002_drop.sql:2 DROP TABLE",
			]);
			expect(text).not.toContain("customer_secrets_ledger");
			expect(text).not.toContain("tidy up");
		},
		TIMEOUT,
	);

	it(
		"the contract-step marker makes it a contract step, acceptable with a rollback",
		() => {
			const r = repoWith("production", {
				"db/migrations/0004_drop.sql": `-- odin: contract-step: the expand step shipped in 0003\n${DROP}`,
				"db/migrations/0004_drop.down.sql": DOWN,
			});
			const { exitCode, env, text } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.findings).toEqual([
				"contract step: db/migrations/0004_drop.sql:2 DROP TABLE",
			]);
			expect(text).not.toContain("expand step shipped");
		},
		TIMEOUT,
	);

	it(
		"a migration with no rollback is uncertain",
		() => {
			const r = repoWith("production", {
				"db/migrations/0005_add.sql": "CREATE TABLE a (x int);\n",
			});
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.findings).toEqual([
				"no rollback found: db/migrations/0005_add.sql",
			]);
		},
		TIMEOUT,
	);

	it(
		"each rollback style counts",
		() => {
			const r = repoWith("production", {
				"db/migrations/0001_a.up.sql": "CREATE TABLE a (x int);\n",
				"db/migrations/0001_a.down.sql": "DROP TABLE a;\n",
				"migrations/2026-01-01_b/up.sql": "CREATE TABLE b (x int);\n",
				"migrations/2026-01-01_b/down.sql": "DROP TABLE b;\n",
				"migrations/0003_c.sql":
					"-- +goose Up\nCREATE TABLE c (x int);\n-- +goose Down\nDROP TABLE c;\n",
				"migrations/0004_d.sql":
					"-- +migrate Up\nCREATE TABLE d (x int);\n-- +migrate Down\nDROP TABLE d;\n",
				"migrations/0005_e.ts":
					"export async function up() {}\nexport async function down() {}\n",
				"migrations/0006_f.js":
					"exports.up = () => {};\nexports.down = () => {};\n",
			});
			const { exitCode, env } = migrations(r.dir, r.start);
			// Only the JS/TS migrations' bodies go unread: no rollback finding.
			expect(env.data.findings).toEqual([
				"not checked: migrations/0005_e.ts",
				"not checked: migrations/0006_f.js",
			]);
			expect(env.verdict).toBe("uncertain");
			expect(exitCode).toBe(0);
			const rollback = Object.fromEntries(
				env.data.migrations.map((m: { path: string; rollback: string }) => [
					m.path,
					m.rollback,
				]),
			);
			expect(rollback).toEqual({
				"db/migrations/0001_a.up.sql": "down file",
				"migrations/2026-01-01_b/up.sql": "down file",
				"migrations/0003_c.sql": "down section",
				"migrations/0004_d.sql": "down section",
				"migrations/0005_e.ts": "down export",
				"migrations/0006_f.js": "down export",
			});
		},
		TIMEOUT,
	);

	it(
		"a destructive statement inside a DO block is found, naming no SQL",
		() => {
			const r = repoWith("production", {
				"db/migrations/0010_do.sql":
					"DO $$\nBEGIN\n  ALTER TABLE customer_secrets_ledger DROP COLUMN x;\nEND $$;\n",
				"db/migrations/0010_do.down.sql": DOWN,
			});
			const { exitCode, env, text } = migrations(r.dir, r.start);
			expect(exitCode).toBe(1);
			expect(env.data.findings).toEqual([
				"destructive without a contract step: db/migrations/0010_do.sql:3 DROP COLUMN",
			]);
			expect(text).not.toContain("customer_secrets_ledger");
		},
		TIMEOUT,
	);

	it(
		"a JS/TS migration's body is never read, so it is not checked, never clean",
		() => {
			const r = repoWith("production", {
				"migrations/0009_knex.js":
					"exports.up = (knex) => knex.schema.table('customer_secrets_ledger', (t) => t.dropColumn('x'));\nexports.down = () => {};\n",
			});
			const { exitCode, env, text } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.findings).toEqual([
				"not checked: migrations/0009_knex.js",
			]);
			expect(env.data.migrations).toEqual([
				{
					path: "migrations/0009_knex.js",
					destructive: [],
					contract_step: false,
					rollback: "down export",
				},
			]);
			expect(text).not.toContain("customer_secrets_ledger");
		},
		TIMEOUT,
	);

	it(
		"a JS migration with only exports.up is not checked and has no rollback",
		() => {
			const r = repoWith("production", {
				"migrations/0011_x.js": "exports.up = () => {};\n",
			});
			const { env } = migrations(r.dir, r.start);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.findings).toEqual([
				"not checked: migrations/0011_x.js",
				"no rollback found: migrations/0011_x.js",
			]);
		},
		TIMEOUT,
	);

	it(
		"DDL in a function body is a doubt, not destructive, naming no SQL",
		() => {
			const r = repoWith("production", {
				"db/migrations/0012_fn.sql":
					"CREATE FUNCTION purge() RETURNS void AS $$\nBEGIN\n  DROP TABLE customer_secrets_ledger;\nEND\n$$ LANGUAGE plpgsql;\n",
				"db/migrations/0012_fn.down.sql": "DROP FUNCTION purge();\n",
			});
			const { exitCode, env, text } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.findings).toEqual([
				"function body holds DDL: db/migrations/0012_fn.sql:3 DROP TABLE",
			]);
			expect(env.data.migrations[0].destructive).toEqual([]);
			expect(text).not.toContain("customer_secrets_ledger");
		},
		TIMEOUT,
	);

	it(
		"a single-quoted DO or function body holding DDL is not read to the end: uncertain, never clean",
		() => {
			const r = repoWith("production", {
				"db/migrations/0013_do.sql": "DO 'BEGIN DROP TABLE t; END';\n",
				"db/migrations/0013_do.down.sql": DOWN,
				"db/migrations/0014_fn.sql":
					"SELECT 1;\nCREATE FUNCTION f() RETURNS void AS 'DROP TABLE customer_secrets_ledger' LANGUAGE sql;\n",
				"db/migrations/0014_fn.down.sql": "DROP FUNCTION f();\n",
			});
			const { exitCode, env, text } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.findings).toEqual([
				"body not read to the end: db/migrations/0013_do.sql:1",
				"body not read to the end: db/migrations/0014_fn.sql:2",
			]);
			expect(text).not.toContain("customer_secrets_ledger");
		},
		TIMEOUT,
	);

	it(
		"a migration it cannot read is uncertain, never clean",
		() => {
			const r = repoWith("production", {
				"migrations/0007_g.py": "def upgrade():\n    pass\n",
				"migrations/0008_h.sql": "SELECT 'a;\nDROP TABLE b;\n",
				"migrations/0008_h.down.sql": "SELECT 1;\n",
			});
			const { env } = migrations(r.dir, r.start);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.findings).toEqual([
				"not checked: migrations/0007_g.py",
				"not read to the end (an unclosed string or comment): migrations/0008_h.sql",
			]);
		},
		TIMEOUT,
	);
});

describe("odin migrations: below production", () => {
	it.each([
		["standard", "standard"],
		["left out", undefined],
		["prototype", "prototype"],
	])(
		"%s: the same findings are information, acceptable",
		(_what, maturity) => {
			const r = repoWith(maturity, {
				"db/migrations/0002_drop.sql": DROP,
				"db/migrations/0003_add.sql": "CREATE TABLE a (x int);\n",
			});
			const { exitCode, env, text } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.maturity).toBe(maturity ?? "standard");
			expect(env.data.findings).toEqual([
				"destructive without a contract step: db/migrations/0002_drop.sql:1 DROP TABLE",
				"no rollback found: db/migrations/0002_drop.sql",
				"no rollback found: db/migrations/0003_add.sql",
			]);
			expect(env.summary).toContain("information only below production");
			expect(text).not.toContain("customer_secrets_ledger");
		},
		TIMEOUT,
	);

	it(
		"a range with no changed migration is acceptable, with nothing to check",
		() => {
			const r = repoWith("production", { "src/a.ts": "export const a = 1;\n" });
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.migrations).toEqual([]);
			expect(env.summary).toBe("migrations: no migration changed");
		},
		TIMEOUT,
	);
});

describe("odin migrations: existing migrations the range changes", () => {
	const APPLIED = {
		"db/migrations/0001_a.sql": "CREATE TABLE a (x int);\n",
		"db/migrations/0001_a.down.sql": "DROP TABLE a;\n",
	};

	/** A repository at `maturity` whose merge-base already has 0001_a. */
	const appliedRepo = (maturity: string) => {
		const r = repoWith(maturity, APPLIED);
		return { ...r, start: r.git("rev-parse", "HEAD") };
	};

	it(
		"an edited migration is read and its edit is a doubt of its own",
		() => {
			const r = appliedRepo("production");
			r.commit("feat: edit\n", {
				"db/migrations/0001_a.sql": `CREATE TABLE a (x int);\n${DROP}`,
			});
			const { exitCode, env, text } = migrations(r.dir, r.start);
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data.findings).toEqual([
				"existing migration edited: db/migrations/0001_a.sql",
				"destructive without a contract step: db/migrations/0001_a.sql:2 DROP TABLE",
			]);
			expect(env.summary).toContain("1 changed");
			expect(text).not.toContain("customer_secrets_ledger");
		},
		TIMEOUT,
	);

	it(
		"a harmless edit is still uncertain at production, information below it",
		() => {
			const edit = {
				"db/migrations/0001_a.sql": "CREATE TABLE a (x int, y int);\n",
			};
			const r = appliedRepo("production");
			r.commit("feat: edit\n", edit);
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.findings).toEqual([
				"existing migration edited: db/migrations/0001_a.sql",
			]);
			const s = appliedRepo("standard");
			s.commit("feat: edit\n", edit);
			expect(migrations(s.dir, s.start).env.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"a deleted migration is uncertain at production",
		() => {
			const r = appliedRepo("production");
			r.git("rm", "-q", "db/migrations/0001_a.sql");
			r.git("commit", "-q", "-m", "feat: drop migration");
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.migrations).toEqual([]);
			expect(env.data.findings).toEqual([
				"existing migration deleted: db/migrations/0001_a.sql",
			]);
		},
		TIMEOUT,
	);

	it(
		"each changed migration is counted once, read or not",
		() => {
			const r = repoWith("standard", {
				"migrations/0007_g.py": "def upgrade():\n    pass\n",
				"db/migrations/0003_add.sql": "CREATE TABLE a (x int);\n",
				"migrations/0011_x.js": "exports.up = () => {};\n",
			});
			const { env } = migrations(r.dir, r.start);
			expect(env.summary).toMatch(
				/^migrations: 3 changed \(maturity standard\)/,
			);
		},
		TIMEOUT,
	);

	it("the maturity levels are the config parser's own", () => {
		const maturity = (
			migrationsCommand.dataSchema as {
				properties: { maturity: { enum: readonly string[] } };
			}
		).properties.maturity.enum;
		expect(maturity).toEqual([...MATURITY_LEVELS]);
	});
});

describe("odin migrations: maturity at the stricter of the merge-base and the head", () => {
	const DROPPED = {
		"db/migrations/0002_drop.sql": DROP,
		"db/migrations/0002_drop.down.sql": DOWN,
	};

	it(
		"production at the merge-base, standard in the working tree: changes-required",
		() => {
			const r = repoWith("production", DROPPED);
			r.put(".odin/config.json", config("standard")[".odin/config.json"]);
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(1);
			expect(env.data.maturity).toBe("production");
		},
		TIMEOUT,
	);

	it(
		"standard at the merge-base, production in the working tree: information",
		() => {
			const r = repoWith("standard", DROPPED);
			r.put(".odin/config.json", config("production")[".odin/config.json"]);
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.maturity).toBe("standard");
		},
		TIMEOUT,
	);

	it(
		"a range lowering maturity is judged at the merge-base's level and says so",
		() => {
			const r = repoWith("production", { ...config("prototype"), ...DROPPED });
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data.maturity).toBe("production");
			expect(env.data.findings[0]).toBe(
				"maturity lowered in this range: production -> prototype",
			);
			expect(env.diagnostics).toContain(
				"maturity lowered in this range: production -> prototype",
			);
		},
		TIMEOUT,
	);

	it(
		"a range lowering maturity with no migration is uncertain",
		() => {
			const r = repoWith("standard", config("prototype"));
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.maturity).toBe("standard");
		},
		TIMEOUT,
	);

	it(
		"a range raising maturity is judged at the stricter head level, naming both ends",
		() => {
			const r = repoWith("standard", { ...config("production"), ...DROPPED });
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.data.maturity).toBe("production");
			expect(env.diagnostics).toEqual([
				"maturity raised in this range: standard -> production",
			]);
		},
		TIMEOUT,
	);

	it(
		"no config at the merge-base reads as the defaults (standard)",
		() => {
			const r = evidenceRepo();
			r.commit("feat: migrate\n", { ...config("prototype"), ...DROPPED });
			const { exitCode, env } = migrations(r.dir, r.base);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.maturity).toBe("standard");
			expect(env.diagnostics).toEqual([
				"maturity lowered in this range: standard -> prototype",
			]);
		},
		TIMEOUT,
	);

	it(
		"a config the merge-base cannot parse is broken, never the defaults",
		() => {
			const r = evidenceRepo();
			r.commit("chore: config\n", { ".odin/config.json": "{" });
			const start = r.git("rev-parse", "HEAD");
			r.commit("feat: migrate\n", { ...config("production"), ...DROPPED });
			const { exitCode, env } = migrations(r.dir, start);
			expect(exitCode).toBe(2);
			expect(env.status).toBe("broken");
			expect(env.summary).toContain(".odin/config.json");
		},
		TIMEOUT,
	);
});

describe("odin migrations: a migration that is not a text file", () => {
	/** Stages `path` at HEAD as a link (mode 120000) to README.md's text and commits. */
	const commitLink = (r: ReturnType<typeof evidenceRepo>, path: string) => {
		const blob = r.git("rev-parse", "HEAD:README.md");
		r.git("update-index", "--add", "--cacheinfo", `120000,${blob},${path}`);
		r.git("commit", "-q", "-m", "feat: link");
	};

	it(
		"a UTF-16 migration with a down file is not checked, uncertain at production",
		() => {
			const r = repoWith("production", {
				"db/migrations/0002_drop.down.sql": DOWN,
			});
			writeFileSync(
				join(r.dir, "db", "migrations", "0002_drop.sql"),
				Buffer.from(`﻿${DROP}`, "utf16le"),
			);
			r.git("add", "-A");
			r.git("commit", "-q", "-m", "feat: utf-16");
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.migrations).toEqual([]);
			expect(env.data.findings).toEqual([
				"not checked: db/migrations/0002_drop.sql",
			]);
		},
		TIMEOUT,
	);

	it(
		"a Git LFS pointer migration is not checked, uncertain at production",
		() => {
			const r = repoWith("production", {
				"db/migrations/0003_lfs.sql":
					"version https://git-lfs.github.com/spec/v1\noid sha256:4d7a214614ab2935c943f9e0ff69d22eadbb8f32b1258daaa5e2ca24d17e2393\nsize 12345\n",
				"db/migrations/0003_lfs.down.sql": DOWN,
			});
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.migrations).toEqual([]);
			expect(env.data.findings).toEqual([
				"not checked: db/migrations/0003_lfs.sql",
			]);
		},
		TIMEOUT,
	);

	it(
		"a migration over 2 MiB with a down file is not checked, uncertain at production",
		() => {
			const big = `${"-- padding line for a large migration\n".repeat(60_000)}${DROP}`;
			expect(big.length).toBeGreaterThan(2 * 1024 * 1024);
			const r = repoWith("production", {
				"db/migrations/0004_big.sql": big,
				"db/migrations/0004_big.down.sql": DOWN,
			});
			const { exitCode, env } = migrations(r.dir, r.start);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.findings).toEqual([
				"not checked: db/migrations/0004_big.sql",
			]);
		},
		TIMEOUT,
	);

	it(
		"a migration committed as a link is not checked, never read",
		() => {
			const r = repoWith("production", {
				"db/migrations/0011_link.down.sql": DOWN,
			});
			commitLink(r, "db/migrations/0011_link.sql");
			const { env } = migrations(r.dir, r.start);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.findings).toEqual([
				"not checked: db/migrations/0011_link.sql",
			]);
		},
		TIMEOUT,
	);

	it(
		"a migration changed into a link is an edit, not checked",
		() => {
			const r = repoWith("production", {
				"db/migrations/0001_a.sql": "CREATE TABLE a (x int);\n",
				"db/migrations/0001_a.down.sql": "DROP TABLE a;\n",
			});
			const start = r.git("rev-parse", "HEAD");
			commitLink(r, "db/migrations/0001_a.sql");
			const { env } = migrations(r.dir, start);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.findings).toEqual([
				"existing migration edited: db/migrations/0001_a.sql",
				"not checked: db/migrations/0001_a.sql",
			]);
		},
		TIMEOUT,
	);

	it(
		"a range that only deletes a migration, or only adds a Python one, has an uncertain gate at production",
		() => {
			const deleted = repoWith("production", {
				"db/migrations/0001_a.sql": "CREATE TABLE a (x int);\n",
			});
			deleted.git("rm", "-q", "db/migrations/0001_a.sql");
			deleted.git("commit", "-q", "-m", "feat: drop migration");
			const python = repoWith("production", {});
			python.commit("feat: py\n", {
				"migrations/0007_g.py": "def upgrade():\n    pass\n",
			});
			for (const r of [deleted, python]) {
				const range = resolveRange(r.dir, {
					base: r.git("rev-parse", "HEAD~1"),
					head: "HEAD",
				});
				expect(migrationsGate(range)).toMatchObject({
					state: "uncertain",
					why: "1 to check by hand",
				});
			}
		},
		TIMEOUT,
	);
});

describe("odin migrations: the call", () => {
	it("--base and --head are required", () => {
		const r = evidenceRepo();
		const out = runCli(["migrations", "--head", "HEAD"], { cwd: r.dir });
		expect(out.exitCode).toBe(2);
		expect(JSON.parse(out.text).summary).toContain("--base is required");
	});
});
