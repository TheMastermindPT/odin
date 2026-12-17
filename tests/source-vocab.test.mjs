// source-vocab.test.mjs — union-identity proofs for the owning vocabulary module
// (shared-vocab-union: prove the union before migrating consumers). No dependencies.
//
//   npx vitest run tests/source-vocab.test.mjs
import assert from "node:assert/strict";
import { homedir } from "node:os";
import { describe, it } from "vitest";
import {
	CITE_EXT,
	extOf,
	isFixture,
	isSecretPath,
	isSource,
	isTest,
	isToolConfig,
	isToolHome,
	SOURCE_EXT,
	secretPathKind,
	TEST_EXCLUDE_RE,
} from "../skills/_shared/source-vocab.mjs";

describe("source-vocab", () => {
	// ── Union identity: CITE_EXT ⊇ both prior copies ─────────────────────────────
	it("CITE_EXT is the union of the two prior copies", () => {
		// The old citation-grammar whitelist, expanded from its regex alternation.
		const oldCite = [
			"ts",
			"tsx",
			"mjs",
			"cjs",
			"js",
			"jsx",
			"sql",
			"css",
			"scss",
			"json",
			"yaml",
			"yml",
			"toml",
			"md",
		];
		for (const e of oldCite)
			assert.ok(CITE_EXT.has(e), `CITE_EXT keeps old citation ext .${e}`);
		for (const e of SOURCE_EXT)
			assert.ok(CITE_EXT.has(e), `CITE_EXT covers source ext .${e}`);
	});

	// ── isTest: every OLD JS/TS pattern still matches (no regression) ────────────
	it("isTest keeps the JS/TS vocabulary intact", () => {
		for (const p of [
			"a/b.test.ts",
			"a/b.spec.js",
			"x/__tests__/y.tsx",
			"b.test.mjs",
			"B.SPEC.TS",
		]) {
			assert.ok(isTest(p), `old JS/TS pattern still a test: ${p}`);
		}
		for (const p of [
			"a/b.ts",
			"src/service.ts",
			"a/latest.ts",
			"contest.go",
			"protester.py",
		]) {
			assert.ok(!isTest(p), `production file not a test: ${p}`);
		}
	});

	// ── isTest: per-language conventions now classify (the foo_test.go defect) ───
	it("non-JS test conventions classify; generic dirs stay out", () => {
		for (const p of [
			"pkg/foo_test.go",
			"app/util_test.py",
			"app/test_util.py",
			"lib/thing_test.rb",
			"src/FooTest.java",
			"src/FooTests.cs",
			"src/BarTest.kt",
			"spec/models/user_spec.rb",
			"src/test/java/FooIT.java",
			"lib/parser_test.exs",
		]) {
			assert.ok(isTest(p), `non-JS test convention classifies: ${p}`);
		}
		// The deliberate omission: generic test/ trees do NOT reclassify (JS baselines move).
		assert.ok(
			!isTest("test/helpers.js"),
			"generic test/ dir deliberately NOT matched",
		);
		assert.ok(!isTest("pkg/foo.go"), "plain Go source is production");
		assert.ok(
			!isTest("src/contest.java") && !isTest("app/protest.php"),
			"lowercase ...test suffix is NOT the CamelCase convention",
		);
	});

	// ── TEST_EXCLUDE_RE byte-identity (generated depcruise configs must not move) ─
	it("TEST_EXCLUDE_RE unchanged", () => {
		assert.equal(
			TEST_EXCLUDE_RE,
			"\\.(test|spec)\\.[a-z]+$|(^|/)__tests__/",
			"byte-identical to the prior literal",
		);
	});

	// ── extOf / isSource / isFixture smoke ───────────────────────────────────────
	it("extOf/isSource/isFixture", () => {
		assert.equal(extOf("a/b/C.TSX"), "tsx");
		assert.equal(extOf("a/Makefile"), "");
		assert.ok(
			isSource("x/y.py") && !isSource("x/y.sql"),
			"source vs citable-only split",
		);
		assert.ok(
			isFixture("e2e/run.ts") &&
				isFixture("a/__mocks__/m.ts") &&
				!isFixture("src/mockingbird.ts"),
		);
	});

	// ── isToolHome: the tool's own folder, at any depth, either separator ────────
	it("isToolHome", () => {
		for (const p of [
			".odin/evidence/S1-mutant.mjs",
			"pkg/.odin/artifacts/x.md",
			".odin\\decisions\\d.md",
			".odin",
		]) {
			assert.ok(isToolHome(p), `tool home: ${p}`);
		}
		for (const p of [
			"src/odin/x.ts",
			".odin-lanes.json",
			"docs/.odinrc",
			"a.odin/x.ts",
		]) {
			assert.ok(!isToolHome(p), `not tool home: ${p}`);
		}
	});

	// ── isSecretPath: files whose contents are a secret, any case, any OS ────────
	it("isSecretPath names each secret file's kind", () => {
		for (const [p, kind] of [
			[".env", "env file"],
			[".ENV", "env file"],
			["config/.env.local", "env file"],
			["C:\\repo\\app.env", "env file"],
			["~/.ssh/id_rsa", "SSH private key"],
			["/home/x/.ssh/id_dsa", "SSH private key"],
			["id_ecdsa", "SSH private key"],
			["ID_ED25519", "SSH private key"],
			["keys/id_ecdsa_sk", "SSH private key"],
			["id_ed25519_sk", "SSH private key"],
			["certs/server.pem", "key or certificate file"],
			["tls.KEY", "key or certificate file"],
			["a.p12", "key or certificate file"],
			["a.pfx", "key or certificate file"],
			["release.jks", "key or certificate file"],
			[".netrc", "credentials file"],
			["C:\\Users\\x\\_netrc", "credentials file"],
			[".pypirc", "credentials file"],
			[".Git-Credentials", "credentials file"],
		]) {
			assert.equal(secretPathKind(p), kind, p);
			assert.ok(isSecretPath(p), `secret: ${p}`);
		}
		for (const p of [
			".env.example",
			".env.sample",
			".ENV.TEMPLATE",
			"app.env.dist",
			"id_rsa.pub",
			"id_ed25519_sk.pub",
			"server.pem.txt",
			"keys.ts",
			"notes.txt",
			"netrc",
			".environment",
			"process.env.FOO",
			"",
		]) {
			assert.equal(secretPathKind(p), null, p);
			assert.ok(!isSecretPath(p), `not secret: ${p}`);
		}
	});

	it("isSecretPath names the credential files of common developer tools", () => {
		const home = homedir().replaceAll("\\", "/");
		for (const p of [
			"~/.aws/credentials",
			"C:\\Users\\x\\.aws\\credentials",
			"/home/x/.config/gh/hosts.yml",
			"C:/Users/x/AppData/Roaming/GitHub CLI/hosts.yml",
			"~/.docker/config.json",
			"/home/x/.kube/config",
			"~/.claude/.credentials.json",
			"infra/terraform.tfstate",
			"infra/terraform.tfstate.backup",
			"~/.terraform.d/credentials.tfrc.json",
			"~/.config/gcloud/credentials.db",
			"C:/Users/x/AppData/Roaming/gcloud/access_tokens.db",
			"~/.azure/msal_token_cache.json",
			"~/.config/gcloud/application_default_credentials.json",
			"C:/Users/x/AppData/Roaming/Microsoft/UserSecrets/abc-123/secrets.json",
			"~/.npmrc",
			`${home}/.npmrc`,
		]) {
			assert.equal(secretPathKind(p), "credentials file", p);
		}
		for (const p of [
			"src/credentials",
			"docs/credentials.md",
			"config.json",
			"src/docker/config.json",
			"kube/config",
			"hosts.yml",
			"src/gh/hosts.yaml",
			"config/secrets.json",
			"prod.tfvars.example",
			"infra/prod.tfvars",
			"infra/prod.auto.tfvars.json",
			"src/credentials.db",
			"msal_token_cache.json",
			"main.tf",
			"project/.npmrc",
			".npmrc",
		]) {
			assert.equal(secretPathKind(p), null, p);
		}
	});

	it("P3: isToolConfig names tool config files, never API modules", () => {
		for (const p of [
			"tailwind.config.js",
			"apps/web/vite.config.ts",
			"vitest.config.mts",
			"next.config.mjs",
			"jest.config.cjs",
			"stryker.config.cts",
			".eslintrc.js",
			".prettierrc.cjs",
			"pkg/.babelrc.mjs",
			".dependency-cruiser.cjs",
			".dependency-cruiser.js",
		])
			assert.ok(isToolConfig(p), `tool config: ${p}`);
		for (const p of [
			"src/config.ts",
			"src/app.config.json",
			"src/config/index.ts",
			"src/rc.ts",
			"src/sourcerc.ts",
			"tailwind.config.py",
			"src/dependency-cruiser.ts",
		])
			assert.ok(!isToolConfig(p), `not tool config: ${p}`);
	});
});
