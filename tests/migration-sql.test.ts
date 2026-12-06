// migration-sql.test.ts: src/migration-sql.ts (W4h C), the text reader behind `odin
// migrations`. It finds destructive DDL in a migration's SQL with comments and string
// literals stripped first, the `-- odin: contract-step: <reason>` marker, a Down
// section, and an exported `down` in a JS/TS migration. It only reads text: nothing is
// run.

import { describe, expect, it } from "vitest";
import { downExport, readSql } from "../src/migration-sql.ts";

const kinds = (sql: string) =>
	readSql(sql).destructive.map(({ line, kind }) => `${line} ${kind}`);

describe("readSql: destructive statements", () => {
	it.each([
		["DROP TABLE users;", "1 DROP TABLE"],
		["ALTER TABLE t DROP COLUMN c;", "1 DROP COLUMN"],
		["ALTER TABLE t RENAME COLUMN a TO b;", "1 RENAME COLUMN"],
		["ALTER TABLE t RENAME TO u;", "1 RENAME TO"],
		["ALTER TABLE t ALTER COLUMN c TYPE bigint;", "1 ALTER COLUMN TYPE"],
		[
			'ALTER TABLE t ALTER COLUMN "a b" SET DATA TYPE text;',
			"1 ALTER COLUMN TYPE",
		],
		["ALTER TABLE t ALTER COLUMN c SET NOT NULL;", "1 SET NOT NULL"],
		["ALTER TABLE t DROP CONSTRAINT k;", "1 DROP CONSTRAINT"],
		["drop table users;", "1 DROP TABLE"],
		["ALTER TABLE t\n  DROP\n  COLUMN c;", "2 DROP COLUMN"],
	])("%j is %s", (sql, found) => {
		expect(kinds(sql)).toEqual([found]);
	});

	it("lists every statement in line order", () => {
		const sql =
			"CREATE TABLE a (x int);\nDROP TABLE b;\nALTER TABLE a ALTER COLUMN x SET NOT NULL;\n";
		expect(kinds(sql)).toEqual(["2 DROP TABLE", "3 SET NOT NULL"]);
	});

	it("a statement inside a comment is ignored", () => {
		const sql =
			"-- DROP TABLE a;\n/* ALTER TABLE b\n DROP COLUMN c; */\nCREATE TABLE d (x int); -- SET NOT NULL\n";
		expect(kinds(sql)).toEqual([]);
		expect(readSql(sql).unterminated).toBe(false);
	});

	it("a statement inside a string literal is ignored", () => {
		const sql =
			"INSERT INTO log VALUES ('DROP TABLE a', 'it''s SET NOT NULL');";
		expect(kinds(sql)).toEqual([]);
	});

	it("text after a string or comment still counts, on its own line", () => {
		const sql = "SELECT 'a\nb';\nDROP TABLE c; /* x */ DROP TABLE d;\n";
		expect(kinds(sql)).toEqual(["3 DROP TABLE", "3 DROP TABLE"]);
	});

	it("a quoted identifier is not a comment", () => {
		expect(kinds('CREATE TABLE "a--b" (x int);\nDROP TABLE c;')).toEqual([
			"2 DROP TABLE",
		]);
	});

	it("an unterminated string or comment is said, never read as clean", () => {
		expect(readSql("SELECT 'a;\nDROP TABLE b;").unterminated).toBe(true);
		expect(readSql("/* DROP TABLE b;").unterminated).toBe(true);
		expect(readSql("SELECT $$ x").unterminated).toBe(true);
	});
});

describe("readSql: ALTER TABLE clauses without COLUMN", () => {
	it.each([
		["ALTER TABLE t DROP c;", "1 DROP COLUMN"],
		["ALTER TABLE t DROP IF EXISTS c;", "1 DROP COLUMN"],
		["ALTER TABLE IF EXISTS ONLY t DROP c;", "1 DROP COLUMN"],
		['ALTER TABLE "s"."t" DROP "c";', "1 DROP COLUMN"],
		["ALTER TABLE t ADD COLUMN x int, DROP y;", "1 DROP COLUMN"],
		["ALTER TABLE t\n  DROP c;", "2 DROP COLUMN"],
		["ALTER TABLE t RENAME c TO d;", "1 RENAME COLUMN"],
		["ALTER TABLE t ALTER c TYPE bigint;", "1 ALTER COLUMN TYPE"],
		["ALTER TABLE t ALTER c SET DATA TYPE text;", "1 ALTER COLUMN TYPE"],
		["alter table t drop c;", "1 DROP COLUMN"],
		["alter table t rename c to d;", "1 RENAME COLUMN"],
		["alter table t alter c type bigint;", "1 ALTER COLUMN TYPE"],
	])("%j is %s", (sql, found) => {
		expect(kinds(sql)).toEqual([found]);
	});

	it.each([
		"ALTER TABLE t DROP PRIMARY KEY;",
		"ALTER TABLE t DROP FOREIGN KEY fk;",
		"ALTER TABLE t DROP INDEX i;",
		"ALTER TABLE t DROP KEY k;",
		"ALTER TABLE t DROP UNIQUE u;",
		"ALTER TABLE t DROP CHECK c;",
		"ALTER TABLE t DROP PARTITION p;",
		"ALTER TABLE t DROP DEFAULT;",
		"ALTER TABLE t DROP NOT NULL;",
		"ALTER TABLE t DROP IDENTITY;",
		"ALTER TABLE t DROP EXPRESSION;",
		"ALTER TABLE t ALTER c DROP DEFAULT;",
		"ALTER TABLE t ADD CHECK (a IN (1, 2)), ADD COLUMN d int;",
		"ALTER TABLE t RENAME CONSTRAINT a TO b;",
	])("%j drops or renames no column", (sql) => {
		expect(kinds(sql)).toEqual([]);
	});

	it("a clause with no ; ends at the next ALTER TABLE or a GO line (T-SQL)", () => {
		expect(
			kinds("ALTER TABLE a ADD x int\nALTER TABLE b ADD y int, DROP z\n"),
		).toEqual(["2 DROP COLUMN"]);
		expect(
			kinds(
				"ALTER TABLE a ADD x int\nGO\nALTER TABLE b ADD y int, DROP z\nGO\n",
			),
		).toEqual(["3 DROP COLUMN"]);
		expect(
			kinds(
				"ALTER TABLE a ADD x int\nGO\nGRANT SELECT, ALTER ON TYPE::dbo.t TO u\nGO\n",
			),
		).toEqual([]);
	});

	it("the forms with COLUMN, or a table rename, count once", () => {
		expect(kinds("ALTER TABLE t DROP COLUMN c;")).toEqual(["1 DROP COLUMN"]);
		expect(kinds("ALTER TABLE t RENAME COLUMN a TO b;")).toEqual([
			"1 RENAME COLUMN",
		]);
		expect(kinds("ALTER TABLE t RENAME TO u;")).toEqual(["1 RENAME TO"]);
		expect(kinds("ALTER TABLE t ALTER COLUMN c TYPE int;")).toEqual([
			"1 ALTER COLUMN TYPE",
		]);
		expect(kinds("ALTER TABLE t DROP CONSTRAINT k;")).toEqual([
			"1 DROP CONSTRAINT",
		]);
	});
});

describe("readSql: dollar-quoted bodies are read as SQL", () => {
	it.each([
		["DO $$ BEGIN ALTER TABLE t DROP COLUMN c; END $$;", "1 DROP COLUMN"],
		["DO $fn$ BEGIN EXECUTE $q$ DROP TABLE t $q$; END $fn$;", "1 DROP TABLE"],
	])("%j is %s", (sql, found) => {
		expect(kinds(sql)).toEqual([found]);
		expect(readSql(sql).unterminated).toBe(false);
	});

	const bodyKinds = (sql: string) =>
		readSql(sql).functionBodyDdl.map(({ line, kind }) => `${line} ${kind}`);

	it.each([
		[
			"CREATE FUNCTION f() RETURNS void AS $fn$\nBEGIN\n  DROP TABLE b;\nEND\n$fn$ LANGUAGE plpgsql;",
			"3 DROP TABLE",
		],
		[
			"CREATE OR REPLACE PROCEDURE p() LANGUAGE plpgsql AS $$ BEGIN ALTER TABLE t DROP c; END $$;",
			"1 DROP COLUMN",
		],
	])(
		"DDL in a function or procedure body is a doubt, not destructive: %j",
		(sql, found) => {
			expect(kinds(sql)).toEqual([]);
			expect(bodyKinds(sql)).toEqual([found]);
		},
	);

	it("a DO body after a function stays destructive", () => {
		const sql =
			"CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;\nDO $$ BEGIN DROP TABLE t; END $$;\n";
		expect(kinds(sql)).toEqual(["2 DROP TABLE"]);
		expect(bodyKinds(sql)).toEqual([]);
	});

	it("a string or comment inside a body is ignored", () => {
		const sql =
			"DO $$\nBEGIN\n  RAISE NOTICE 'DROP TABLE a';\n  -- DROP TABLE b\n  /* SET NOT NULL */\nEND $$;";
		expect(kinds(sql)).toEqual([]);
		expect(readSql(sql).unterminated).toBe(false);
	});

	it("a marker inside a body is no marker", () => {
		const sql =
			"CREATE FUNCTION f() AS $$\n-- +goose Down\n-- odin: contract-step: x\n$$;\nDROP TABLE t;\n";
		const read = readSql(sql);
		expect(read.downSection).toBe(false);
		expect(read.contractStep).toBe(false);
		expect(kinds(sql)).toEqual(["5 DROP TABLE"]);
	});

	it("a body left open inside, or nested too deep, is not read to the end", () => {
		expect(readSql("DO $$ SELECT 'a $$;\nSELECT 1;").unterminated).toBe(true);
		const deep = ["a", "b", "c", "d", "e"].reduce(
			(inner, tag) => `$${tag}$ ${inner} $${tag}$`,
			"DROP TABLE t;",
		);
		expect(readSql(`DO ${deep};`).unterminated).toBe(true);
	});
});

describe("readSql: single-quoted bodies", () => {
	it.each([
		["DO 'BEGIN DROP TABLE t; END';", [1]],
		["DO\n  'BEGIN ALTER TABLE t DROP c; END';", [2]],
		["DO /* x */ 'BEGIN EXECUTE ''DROP TABLE t''; END';", [1]],
		[
			"CREATE FUNCTION f() RETURNS void AS 'DROP TABLE users' LANGUAGE sql;",
			[1],
		],
		["CREATE OR REPLACE PROCEDURE p()\nLANGUAGE sql\nAS 'TRUNCATE t';", [3]],
	])("%j is a body not read to the end, at %j", (sql, lines) => {
		expect(readSql(sql).quotedBodies).toEqual(lines);
	});

	it.each([
		"DO 'BEGIN RAISE NOTICE ''hi''; END';",
		"CREATE FUNCTION f() RETURNS int AS 'SELECT 1' LANGUAGE sql;",
		"INSERT INTO log VALUES ('DROP TABLE a');",
		"SELECT 1 AS 'drop table';",
		"CREATE FUNCTION f() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql;\nSELECT x AS 'drop table' FROM t;",
	])("%j has none", (sql) => {
		expect(readSql(sql).quotedBodies).toEqual([]);
	});
});

describe("readSql: a backslash before a closing quote (MySQL escapes)", () => {
	it("the destructive statements of both readings count", () => {
		const sql =
			"INSERT INTO m VALUES ('don\\'t');\nALTER TABLE users DROP COLUMN email;\nINSERT INTO m VALUES ('can\\'t');\n";
		expect(kinds(sql)).toEqual(["2 DROP COLUMN"]);
	});

	it("a string standard SQL closes is never unterminated for the MySQL reading alone", () => {
		const sql = "INSERT INTO p VALUES ('C:\\dir\\');\nDROP TABLE t;\n";
		expect(kinds(sql)).toEqual(["2 DROP TABLE"]);
		expect(readSql(sql).unterminated).toBe(false);
	});

	it("a Down marker counts only when every reading that closes reads it as a comment", () => {
		const sql =
			"INSERT INTO m VALUES ('a\\');\n-- +goose Down\n');\nALTER TABLE users DROP COLUMN email;\n-- '\n";
		const read = readSql(sql);
		expect(kinds(sql)).toEqual(["4 DROP COLUMN"]);
		expect(read.downSection).toBe(false);
	});

	it("a contract-step marker one closing reading reads as text is no marker", () => {
		const sql =
			"INSERT INTO m VALUES ('a\\');\n-- odin: contract-step: x\n');\nDROP TABLE t;\n-- '\n";
		expect(readSql(sql).contractStep).toBe(false);
	});

	it("a reading that runs to the end is left out when another closes", () => {
		const sql = "INSERT INTO p VALUES ('C:\\tmp\\', 'rename to archive');";
		expect(kinds(sql)).toEqual([]);
		expect(readSql(sql).unterminated).toBe(false);
	});

	it("the destructive statements of two readings are never counted twice", () => {
		const sql = "DROP TABLE c; DROP TABLE d;\nSELECT 'it\\'s';\n";
		expect(kinds(sql)).toEqual(["1 DROP TABLE", "1 DROP TABLE"]);
		const both = "DROP TABLE c; DROP TABLE d;\n# note\n";
		expect(kinds(both)).toEqual(["1 DROP TABLE", "1 DROP TABLE"]);
	});

	it("the contract-step marker counts only as a standard SQL comment", () => {
		const sql =
			"SELECT 'a\\', '\n-- odin: contract-step: x\n';\nDROP TABLE t;\n";
		expect(readSql(sql).contractStep).toBe(false);
		expect(kinds(sql)).toEqual(["4 DROP TABLE"]);
	});
});

describe("readSql: MySQL comment forms", () => {
	it("a # comment runs to the end of the line in the MySQL reading", () => {
		const sql =
			"# don't run twice\nALTER TABLE users DROP COLUMN email;\n# it's fine\n";
		expect(kinds(sql)).toEqual(["2 DROP COLUMN"]);
	});

	it.each([
		"/*!50001 DROP TABLE IF EXISTS v*/;",
		"/*! DROP TABLE IF EXISTS v */;",
	])("the inside of %j is read as SQL", (sql) => {
		expect(kinds(sql)).toEqual(["1 DROP TABLE"]);
		expect(readSql(sql).unterminated).toBe(false);
	});
});

describe("readSql: nested block comments", () => {
	it("a marker or statement inside a nested comment never counts", () => {
		const sql =
			"/* outer\n/* inner */\n-- +goose Down\n*/\nDROP TABLE accounts;\n";
		const read = readSql(sql);
		expect(read.downSection).toBe(false);
		expect(kinds(sql)).toEqual(["5 DROP TABLE"]);
		expect(kinds("/* a /* b */ DROP TABLE x; */ SELECT 1;")).toEqual([]);
	});

	it("a nested comment left open is not read to the end", () => {
		expect(readSql("/* a /* b */ DROP TABLE x;").unterminated).toBe(true);
	});
});

describe("readSql: the contract-step marker", () => {
	it("a line comment with a reason marks the file", () => {
		const sql =
			"-- odin: contract-step: the expand step shipped in 0003\nALTER TABLE t DROP COLUMN c;\n";
		expect(readSql(sql).contractStep).toBe(true);
		expect(
			readSql("ALTER TABLE t DROP COLUMN c; --odin:contract-step: later")
				.contractStep,
		).toBe(true);
	});

	it.each([
		["no reason", "-- odin: contract-step:\nDROP TABLE t;"],
		["no marker", "-- the expand step shipped\nDROP TABLE t;"],
		["inside a string", "SELECT '-- odin: contract-step: x';\nDROP TABLE t;"],
		["a block comment", "/* odin: contract-step: x */\nDROP TABLE t;"],
	])("%s does not mark it", (_what, sql) => {
		expect(readSql(sql).contractStep).toBe(false);
	});
});

describe("readSql: a Down section", () => {
	it.each(["-- +goose Down", "-- +migrate Down", "--+goose down"])(
		"%j starts one; what follows it is not scanned",
		(marker) => {
			const sql = `-- +goose Up\nCREATE TABLE t (x int);\n${marker}\nDROP TABLE t;\n`;
			const read = readSql(sql);
			expect(read.downSection).toBe(true);
			expect(read.destructive).toEqual([]);
		},
	);

	it("an Up section alone has none", () => {
		const read = readSql("-- +goose Up\nDROP TABLE t;\n");
		expect(read.downSection).toBe(false);
		expect(read.destructive.map((d) => d.kind)).toEqual(["DROP TABLE"]);
	});
});

describe("downExport: a JS/TS migration's down", () => {
	it.each([
		"export async function down(knex) {}",
		"export function down() {}",
		"export const down = async () => {};",
		"const down = () => {};\nexport { up, down };",
		"exports.down = function () {};",
		"module.exports = {\n  up() {},\n  down() {},\n};",
		"export default {\n  async up() {},\n  async down() {},\n};",
		"export class AddUsers1 implements MigrationInterface {\n  public async down(q: QueryRunner): Promise<void> {}\n}",
	])("%j has one", (text) => {
		expect(downExport(text)).toBe(true);
	});

	it.each([
		"export async function up() {}",
		"function down() {}\nexport { up };",
		"// export function down() {}\nexport function up() {}",
	])("%j has none", (text) => {
		expect(downExport(text)).toBe(false);
	});
});
