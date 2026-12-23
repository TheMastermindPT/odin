// tests/odin-map-github.test.mjs — the GitHub mode of the Wayfinder maps (W3c S4c):
// `odin map sync` (read-only: the offline snapshot), `odin map publish` (dry run by
// default, the pre-send gate before any gh call, `--apply` idempotent by marker with
// the issue numbers written back into the `odin-map` block only) and `odin
// import-map` (a new map from issues, never an overwrite). Every call spawns bin/odin
// with an environment built from scratch whose only `gh` is the fake
// (tests/fixtures/evidence/fake-gh.mjs, through tests/helpers/evidence.ts); each
// envelope is checked against the command's `--schema`.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { REQUIRED_COMMANDS } from "../scripts/dev/smoke-copied-plugin.mjs";
import { isIsoDate } from "../src/map-file.ts";
import {
	assertNoRealGh,
	cleanupEvidenceFixtures,
	ghWorld,
} from "./helpers/evidence.ts";
import { hostBasics } from "./helpers/host-env.ts";
import { validate } from "./helpers/json-schema.ts";
import {
	board,
	item,
	mapCheck,
	mapOf,
	mapText,
	putMap,
} from "./helpers/maps.mjs";
import { runOdin } from "./helpers/odin.ts";
import { git, initRepo, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(180_000);
const { temp, clean } = temps("odin-map-gh-");
afterEach(() => {
	clean();
	cleanupEvidenceFixtures();
});

const REPO = ["--repo", "acme/app"];
const SNAPSHOT = ".odin/maps/roadmap.snapshot.json";
const SECRET = ["AKIA", "ABCDEFGHIJKLMNOP"].join("");

const schemas = {};
const schemaOf = (command) => {
	schemas[command] ??= runOdin([command, "--schema"]).json();
	return schemas[command];
};

/** A repository and the fake gh's world, its issues as given. */
const world = (issues = [], extra = {}) => {
	const dir = initRepo(`${temp()}/r`);
	const gh = ghWorld();
	writeFileSync(
		gh.files.state,
		JSON.stringify({ comments: [], next: 1, issues, nextIssue: 10 }),
	);
	const env = gh.env({ GH_TOKEN: "t", ...extra });
	/** `odin ...args` in the repository; the envelope must match its schema. */
	const odin = (args, withEnv = env) => {
		const run = runOdin(args, dir, assertNoRealGh(withEnv));
		const envelope = run.json();
		expect(validate(envelope, schemaOf(args[0])), run.stdout).toEqual([]);
		return { status: run.status, envelope, stdout: run.stdout };
	};
	const issuesNow = () =>
		JSON.parse(readFileSync(gh.files.state, "utf-8")).issues;
	const writes = () => gh.calls().filter((argv) => argv.includes("--method"));
	return { dir, gh, env, odin, issuesNow, writes };
};

const said = (envelope, pattern) =>
	expect(envelope.diagnostics.join("\n")).toMatch(pattern);

const issue = (number, extra = {}) => ({
	number,
	title: `Issue ${number}`,
	body: "",
	state: "open",
	...extra,
});

// ---- map sync ---------------------------------------------------------------------

describe("odin map sync", () => {
	it(
		"pin: writes the snapshot of every linked issue, read-only; the board shows its time",
		() => {
			const w = world([issue(1), issue(2, { state: "closed" })]);
			putMap(
				w.dir,
				"roadmap",
				mapOf("roadmap", [
					item("a", { issue: 1 }),
					item("b", { issue: 2 }),
					item("c"),
				]),
			);
			const res = w.odin(["map", "sync", "roadmap", ...REPO]);
			expect(res.status, res.stdout).toBe(0);
			expect(res.envelope.verdict).toBe("acceptable");
			const snap = JSON.parse(readFileSync(`${w.dir}/${SNAPSHOT}`, "utf-8"));
			expect(Object.keys(snap).sort()).toEqual([
				"effort",
				"fetched_at",
				"issues",
				"repo",
				"schema_version",
			]);
			expect(snap).toMatchObject({
				schema_version: 1,
				effort: "roadmap",
				repo: "acme/app",
				issues: {
					1: {
						state: "open",
						title: "Issue 1",
						url: "https://github.com/acme/app/issues/1",
					},
					2: { state: "closed", title: "Issue 2" },
				},
			});
			expect(isIsoDate(snap.fetched_at)).toBe(true);
			expect(w.writes()).toEqual([]);
			const shown = board(w.dir, ["--text"]).envelope.data.text;
			expect(shown).toContain(`snapshot from ${snap.fetched_at}`);
		},
		TIMEOUT,
	);

	it(
		"pin: no token, or no gh at all, is unavailable (exit 0, uncertain) and writes nothing",
		() => {
			const w = world([issue(1)]);
			putMap(w.dir, "roadmap", mapOf("roadmap", [item("a", { issue: 1 })]));
			const noToken = w.odin(["map", "sync", "roadmap", ...REPO], w.gh.env({}));
			expect(noToken.status).toBe(0);
			expect(noToken.envelope).toMatchObject({
				status: "ok",
				verdict: "uncertain",
			});
			said(noToken.envelope, /unavailable: .*gh auth login/);
			const gitOnly = String(w.env.PATH)
				.split(delimiter)
				.slice(1)
				.join(delimiter);
			const noGh = w.odin(["map", "sync", "roadmap", ...REPO], {
				...hostBasics(),
				PATH: gitOnly,
				GH_TOKEN: "t",
			});
			expect(noGh.envelope.verdict).toBe("uncertain");
			said(noGh.envelope, /unavailable: gh is not installed or not on PATH/);
			expect(existsSync(`${w.dir}/${SNAPSHOT}`)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"pin: a 404 issue is state missing; any other gh failure is broken; a broken map is broken",
		() => {
			const w = world([issue(1)]);
			putMap(
				w.dir,
				"roadmap",
				mapOf("roadmap", [item("a", { issue: 1 }), item("b", { issue: 404 })]),
			);
			w.odin(["map", "sync", "roadmap", ...REPO]);
			const snap = JSON.parse(readFileSync(`${w.dir}/${SNAPSHOT}`, "utf-8"));
			expect(snap.issues["404"]).toEqual({
				state: "missing",
				title: null,
				url: null,
			});
			const server = w.odin(
				["map", "sync", "roadmap", ...REPO],
				w.gh.env({ GH_TOKEN: "t", FAKE_GH_MODE: "server" }),
			);
			expect(server.status).toBe(2);
			said(server.envelope, /HTTP 500/);
			putMap(
				w.dir,
				"roadmap",
				mapOf("roadmap", [item("a", { depends_on: ["a"] })]),
			);
			const bad = w.odin(["map", "sync", "roadmap", ...REPO]);
			expect(bad.status).toBe(2);
			said(bad.envelope, /cycle a -> a/);
		},
		TIMEOUT,
	);

	it(
		"pin: an issue url that is not http(s) renders as plain text, never an href",
		() => {
			const w = world([issue(1, { url: "javascript:alert(1)" }), issue(2)]);
			putMap(
				w.dir,
				"roadmap",
				mapOf("roadmap", [item("a", { issue: 1 }), item("b", { issue: 2 })]),
			);
			expect(w.odin(["map", "sync", "roadmap", ...REPO]).status).toBe(0);
			const html = board(w.dir, ["--stdout"]).envelope.data.html;
			expect(html).toContain('href="https://github.com/acme/app/issues/2"');
			expect(html).not.toMatch(/href="javascript/i);
			expect(html).not.toContain("javascript:alert(1)");
			expect(html).toContain("#<span>1</span>");
			expect(html).not.toMatch(/<a [^>]*>#<span>1<\/span>/);
			expect(html).toMatch(/<a [^>]*>#<span>2<\/span><\/a>/);
		},
		TIMEOUT,
	);
});

// ---- map publish ------------------------------------------------------------------

const PROSE_BEFORE = "# Roadmap\r\n\r\nWhy:  two spaces, a tab\there.\r\n";
const PROSE_AFTER =
	"\r\nAfter the block.\r\n\r\n```js\r\nconst x = 1;\r\n```\r\n";

/** A map file with CRLF prose before and after its block (and another fence). */
const publishMap = (items) => {
	const block = `\`\`\`odin-map\r\n${JSON.stringify(mapOf("roadmap", items), null, 2).replaceAll("\n", "\r\n")}\r\n\`\`\`\r\n`;
	return `${PROSE_BEFORE}\r\n${block}${PROSE_AFTER}`;
};

const PUBLISH_ITEMS = [
	item("a", { title: "Alpha" }),
	item("b", { title: "Beta renamed", issue: 5 }),
	item("c", { title: "Gamma", issue: 6 }),
];

const publishWorld = () => {
	const w = world([issue(5, { title: "Beta" }), issue(6, { title: "Gamma" })]);
	const path = putMap(w.dir, "roadmap", publishMap(PUBLISH_ITEMS));
	return { ...w, path, original: readFileSync(path, "utf-8") };
};

const MARKER_A = "<!-- odin-map:roadmap:a -->";

describe("odin map publish", () => {
	it(
		"pin: a dry run lists the creates and title updates and makes no gh write call",
		() => {
			const w = publishWorld();
			const res = w.odin(["map", "publish", "roadmap", ...REPO]);
			expect(res.status, res.stdout).toBe(0);
			expect(res.envelope.verdict).toBe("acceptable");
			const { data } = res.envelope;
			expect(data.applied).toBe(false);
			expect(data.create).toHaveLength(1);
			expect(data.create[0]).toMatchObject({ id: "a", title: "Alpha" });
			expect(data.create[0].body).toContain(MARKER_A);
			expect(data.update).toEqual([
				{ id: "b", issue: 5, title: "Beta renamed", from: "Beta" },
			]);
			expect(w.writes()).toEqual([]);
			expect(readFileSync(w.path, "utf-8")).toBe(w.original);
		},
		TIMEOUT,
	);

	it(
		"pin: --apply creates and updates, writes the issue back preserving the prose byte for byte, and is idempotent after a crash",
		() => {
			const w = publishWorld();
			const res = w.odin(["map", "publish", "roadmap", "--apply", ...REPO]);
			expect(res.status, res.stdout).toBe(0);
			expect(res.envelope.data.applied).toBe(true);
			const created = w.issuesNow().filter((i) => i.body?.includes(MARKER_A));
			expect(created).toHaveLength(1);
			expect(created[0]).toMatchObject({ number: 10, title: "Alpha" });
			expect(w.issuesNow().find((i) => i.number === 5).title).toBe(
				"Beta renamed",
			);
			const after = readFileSync(w.path, "utf-8");
			expect(after.startsWith(`${PROSE_BEFORE}\r\n\`\`\`odin-map\r\n`)).toBe(
				true,
			);
			expect(after.endsWith(`\r\n\`\`\`\r\n${PROSE_AFTER}`)).toBe(true);
			const block = after.slice(
				after.indexOf("```odin-map\r\n") + 13,
				after.lastIndexOf("\r\n```\r\n\r\nAfter"),
			);
			const map = JSON.parse(block);
			expect(map.items.map((i) => i.issue)).toEqual([10, 5, 6]);
			expect(mapCheck(w.dir, ["roadmap"]).envelope.verdict).toBe("acceptable");
			// A crash before the write-back: the map is back as it was, the issue exists.
			writeFileSync(w.path, w.original);
			const again = w.odin(["map", "publish", "roadmap", "--apply", ...REPO]);
			expect(again.status, again.stdout).toBe(0);
			expect(
				w.issuesNow().filter((i) => i.body?.includes(MARKER_A)),
			).toHaveLength(1);
			expect(readFileSync(w.path, "utf-8")).toBe(after);
			const posts = w.writes().filter((argv) => argv.includes("POST"));
			expect(posts).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"pin: a secret in a title is blocked before any gh call (dry run and --apply), never echoed",
		() => {
			const w = world([]);
			putMap(
				w.dir,
				"roadmap",
				mapOf("roadmap", [item("a", { title: `key ${SECRET}` })]),
			);
			for (const extra of [[], ["--apply"]]) {
				const res = w.odin(["map", "publish", "roadmap", ...extra, ...REPO]);
				expect(res.status).toBe(2);
				expect(res.envelope).toMatchObject({ status: "broken", data: null });
				expect(res.stdout).not.toContain(SECRET);
				const hits = res.envelope.diagnostics
					.filter((d) => d.startsWith("{"))
					.map((d) => JSON.parse(d));
				expect(hits.length).toBeGreaterThan(0);
				for (const hit of hits) {
					expect(Object.keys(hit).sort()).toEqual(["field", "rule_id"]);
					expect(hit.field).toBe("items.a.title");
				}
			}
			expect(w.gh.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"Q69: a written-back map that fails its re-check is broken before any title is PATCHed",
		() => {
			const w = publishWorld();
			// The issue created for item a takes number 6, which item c already uses.
			const state = JSON.parse(readFileSync(w.gh.files.state, "utf-8"));
			writeFileSync(
				w.gh.files.state,
				JSON.stringify({ ...state, nextIssue: 6 }),
			);
			const res = w.odin(["map", "publish", "roadmap", "--apply", ...REPO]);
			expect(res.status, res.stdout).toBe(2);
			said(res.envelope, /issue 6 is used by/);
			said(res.envelope, /no title updated: b/);
			const patches = w.writes().filter((argv) => argv.includes("PATCH"));
			expect(patches).toEqual([]);
			expect(w.issuesNow().find((i) => i.number === 5).title).toBe("Beta");
		},
		TIMEOUT,
	);

	it(
		"pin: a broken map is refused before any gh call",
		() => {
			const w = world([]);
			putMap(w.dir, "roadmap", mapText({ nope: 1 }));
			const res = w.odin(["map", "publish", "roadmap", "--apply", ...REPO]);
			expect(res.status).toBe(2);
			expect(w.gh.calls()).toEqual([]);
		},
		TIMEOUT,
	);
});

// ---- map publish: dependencies and their reasons ------------------------------------

const markerOf = (id) => `<!-- odin-map:roadmap:${id} -->`;
const sentence = (id) =>
	`slice \`${id}\` of the effort map \`docs/maps/roadmap.md\` (Effort roadmap).`;
const NO_REASON = "**no reason given in the map**";
const needsBlock = (...lines) =>
	[
		"<!-- odin-map-needs -->",
		"Depends on:",
		"",
		...lines,
		"<!-- /odin-map-needs -->",
	].join("\n");
const issueText = (id, ...parts) =>
	`${[markerOf(id), sentence(id), ...parts].join("\n\n")}\n`;

/** A world whose map holds `items`; `publish` runs on it, `remap` rewrites it. */
const needsWorld = (items, issues = [], env = {}) => {
	const w = world(issues, env);
	const remap = (next) => putMap(w.dir, "roadmap", mapOf("roadmap", next));
	remap(items);
	return {
		...w,
		remap,
		publish: (...extra) =>
			w.odin(["map", "publish", "roadmap", ...extra, ...REPO]),
		issueNow: (n) => w.issuesNow().find((i) => i.number === n),
	};
};

/** Item b (issue 5) depending on a (issue 4) for `reason`. */
const linkedPair = (reason) => [
	item("a", { title: "Issue 4", issue: 4 }),
	item("b", {
		title: "Issue 5",
		issue: 5,
		depends_on: ["a"],
		...(reason === undefined ? {} : { needs: { a: reason } }),
	}),
];

describe("odin map publish: dependencies and their reasons", () => {
	it(
		"a new issue names each dependency with its reason or says none is given; --apply sends the dry run's text, and a second publish writes nothing",
		() => {
			const w = needsWorld([
				item("a"),
				item("b"),
				item("c", { depends_on: ["a", "b"], needs: { a: "the parsed rows" } }),
			]);
			const dry = w.publish().envelope.data.create;
			expect(dry.find((c) => c.id === "c").body).toBe(
				issueText(
					"c",
					needsBlock("- `a`: the parsed rows", `- \`b\`: ${NO_REASON}`),
				),
			);
			expect(dry.find((c) => c.id === "a").body).toBe(issueText("a"));
			expect(w.publish("--apply").status).toBe(0);
			expect(w.issuesNow().map((i) => i.body)).toEqual(dry.map((c) => c.body));
			const sent = w.writes().length;
			const again = w.publish("--apply");
			expect(again.envelope).toMatchObject({
				verdict: "acceptable",
				data: { create: [], update: [] },
			});
			expect(w.writes()).toHaveLength(sent);
		},
		TIMEOUT,
	);

	it(
		"a changed reason updates that issue's text only, as the dry run shows it, keeping what people wrote byte for byte",
		() => {
			const before = `Added on top.\r\n\r\n${issueText("b", needsBlock("- `a`: old words"))}`;
			const after = "\r\nA comment by hand.  \r\n- [x] done\r\n";
			const w = needsWorld(linkedPair("new words"), [
				issue(4, { body: issueText("a") }),
				issue(5, { body: before.replaceAll(/\r?\n/g, "\r\n") + after }),
			]);
			const expected =
				`Added on top.\n\n${markerOf("b")}\n\n${sentence("b")}\n\n`.replaceAll(
					"\n",
					"\r\n",
				) +
				needsBlock("- `a`: new words") +
				`\r\n${after}`;
			const update = [
				{
					id: "b",
					issue: 5,
					title: "Issue 5",
					from: "Issue 5",
					body: expected,
				},
			];
			const dry = w.publish();
			expect(dry.envelope.data.update).toEqual(update);
			expect(dry.envelope.summary).toContain("0 title(s) and 1 text(s)");
			expect(w.writes()).toEqual([]);
			const applied = w.publish("--apply");
			expect(applied.envelope.data.update).toEqual(update);
			expect(w.issueNow(5)).toMatchObject({
				title: "Issue 5",
				body: expected,
				patched: [["body"]],
			});
			expect(w.issueNow(4)).not.toHaveProperty("patched");
			expect(w.publish("--apply").envelope.data.update).toEqual([]);
			expect(w.writes()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"an issue published before reasons existed gets them in place of its old line; one without dependencies stays as it is",
		() => {
			const w = needsWorld(linkedPair("the parser"), [
				issue(4, { body: issueText("a") }),
				issue(5, { body: issueText("b", "Depends on: a.", "Ref: `x.md`") }),
			]);
			expect(w.publish("--apply").status).toBe(0);
			expect(w.issueNow(5).body).toBe(
				issueText("b", needsBlock("- `a`: the parser"), "Ref: `x.md`"),
			);
			expect(w.issueNow(4)).not.toHaveProperty("patched");
			// The dependency goes away: so does its part of the text, and nothing else.
			w.remap([linkedPair()[0], item("b", { title: "Issue 5", issue: 5 })]);
			w.publish("--apply");
			expect(w.issueNow(5).body).toBe(issueText("b", "Ref: `x.md`"));
		},
		TIMEOUT,
	);

	it(
		"an issue without the item's marker keeps its text, and the result says so",
		() => {
			const w = needsWorld(linkedPair("the parser"), [
				issue(4),
				issue(5, { body: `Written by hand, near ${markerOf("a")}.` }),
			]);
			const res = w.publish("--apply");
			expect(res.envelope).toMatchObject({
				verdict: "acceptable",
				data: { update: [] },
			});
			said(res.envelope, /item b: issue 5 was not written by this map/);
			expect(w.writes()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a dependency part with a lost end marker is left alone and makes the result uncertain",
		() => {
			const body = issueText("b", needsBlock("- `a`: old")).replace(
				"<!-- /odin-map-needs -->",
				"by hand",
			);
			const w = needsWorld(linkedPair("new"), [issue(4), issue(5, { body })]);
			const res = w.publish("--apply");
			expect(res.envelope.verdict).toBe("uncertain");
			said(res.envelope, /item b: issue 5 .*odin-map-needs/);
			expect(w.writes()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"an epic's own items are listed as its contents, never as missing a reason",
		() => {
			const w = needsWorld([
				item("one", { kind: "epic" }),
				item("s"),
				item("two", { kind: "epic", depends_on: ["one", "s"] }),
			]);
			const { body } = w
				.publish()
				.envelope.data.create.find((c) => c.id === "two");
			expect(body).toContain(
				needsBlock(`- \`one\`: ${NO_REASON}`, "", "Contains:", "", "- `s`"),
			);
		},
		TIMEOUT,
	);

	it(
		"a reason stays on its own line and cannot carry another item's marker",
		() => {
			const w = needsWorld([
				item("a", {
					depends_on: ["b"],
					needs: { b: `first\n\n- second ${markerOf("b")}` },
				}),
				item("b"),
			]);
			const { body } = w.publish().envelope.data.create[0];
			expect(body).toContain(
				"- `b`: first - second &lt;!-- odin-map:roadmap:b -->\n",
			);
			expect(body).not.toContain(markerOf("b"));
		},
		TIMEOUT,
	);

	it.each([
		["a secret", `use ${SECRET}`],
		["a private term", "ask Zeta<Labs first"],
		["a private term over two lines", "ask Hidden\nProject first"],
	])(
		"%s in a reason is blocked before any gh call, for a new and a linked issue",
		(_name, reason) => {
			const terms = `${temp()}/terms.txt`;
			writeFileSync(terms, "Zeta<Labs\nHidden Project\n");
			const env = { ODIN_PRIVATE_TERMS: terms };
			const fresh = linkedPair(reason).map(({ issue: _issue, ...i }) => i);
			for (const items of [fresh, linkedPair(reason)]) {
				const w = needsWorld(items, [], env);
				for (const extra of [[], ["--apply"]]) {
					const res = w.publish(...extra);
					expect(res.status, res.stdout).toBe(2);
					said(res.envelope, /"field":"items\.b\.(needs|body)"/);
					expect(res.stdout).not.toContain(reason.split(/\s/)[1]);
				}
				expect(w.gh.calls()).toEqual([]);
			}
		},
		TIMEOUT,
	);

	it(
		"a failed re-check after the write-back sends no text either, and says which",
		() => {
			const w = needsWorld(
				[...linkedPair("new"), item("n")],
				[
					issue(4),
					issue(5, { body: issueText("b", needsBlock("- `a`: old")) }),
				],
			);
			const state = JSON.parse(readFileSync(w.gh.files.state, "utf-8"));
			writeFileSync(
				w.gh.files.state,
				JSON.stringify({ ...state, nextIssue: 4 }),
			);
			const res = w.publish("--apply");
			expect(res.status, res.stdout).toBe(2);
			said(res.envelope, /no title updated: none was due/);
			said(res.envelope, /no issue text updated: b/);
			expect(w.issueNow(5)).not.toHaveProperty("patched");
		},
		TIMEOUT,
	);
});

// ---- import-map -------------------------------------------------------------------

describe("odin import-map", () => {
	it(
		"pin: builds docs/maps/<slug>.md from issues (--issues, --milestone), valid by map check",
		() => {
			const w = world([
				issue(1, { title: "One", milestone: "v1" }),
				issue(2, { title: "Two", state: "closed", milestone: "v1" }),
				issue(3, { title: "Three" }),
			]);
			const res = w.odin([
				"import-map",
				"--effort",
				"imported",
				"--issues",
				"2,1",
				...REPO,
				"--title",
				"Imported work",
			]);
			expect(res.status, res.stdout).toBe(0);
			const text = readFileSync(`${w.dir}/docs/maps/imported.md`, "utf-8");
			const check = mapCheck(w.dir, ["imported"]).envelope;
			expect(check.verdict).toBe("acceptable");
			expect(check.data.maps[0].items).toEqual([
				{
					id: "i1",
					title: "One",
					kind: "task",
					status: "todo",
					depends_on: [],
					issue: 1,
				},
				{
					id: "i2",
					title: "Two",
					kind: "task",
					status: "done",
					depends_on: [],
					issue: 2,
				},
			]);
			expect(text).toContain("Imported work");
			const byMilestone = w.odin([
				"import-map",
				"--effort",
				"v1",
				"--milestone",
				"v1",
				...REPO,
			]);
			expect(byMilestone.status, byMilestone.stdout).toBe(0);
			expect(
				mapCheck(w.dir, ["v1"]).envelope.data.maps[0].items.map((i) => i.id),
			).toEqual(["i1", "i2"]);
			expect(w.writes()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"Q68: a listing that hits gh's cap is broken, never a silently shorter map",
		() => {
			const many = Array.from({ length: 1001 }, (_, i) =>
				issue(i + 1, { milestone: "big" }),
			);
			const w = world(many);
			const res = w.odin([
				"import-map",
				"--effort",
				"big",
				"--milestone",
				"big",
				...REPO,
			]);
			expect(res.status, res.stdout).toBe(2);
			said(res.envelope, /more than 1000 issues/);
			expect(existsSync(`${w.dir}/docs/maps/big.md`)).toBe(false);
			const exact = world(many.slice(0, 1000));
			const ok = exact.odin([
				"import-map",
				"--effort",
				"big",
				"--milestone",
				"big",
				...REPO,
			]);
			expect(ok.status, ok.stdout).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"pin: never overwrites an existing map (exit 2)",
		() => {
			const w = world([issue(1)]);
			const path = putMap(w.dir, "imported", mapOf("imported", [item("x")]));
			const before = readFileSync(path, "utf-8");
			const res = w.odin([
				"import-map",
				"--effort",
				"imported",
				"--issues",
				"1",
				...REPO,
			]);
			expect(res.status).toBe(2);
			said(res.envelope, /exists/);
			expect(readFileSync(path, "utf-8")).toBe(before);
		},
		TIMEOUT,
	);

	it(
		"pin: --issues 0 is a usage error before any gh call",
		() => {
			const w = world([issue(1)]);
			const res = w.odin([
				"import-map",
				"--effort",
				"imported",
				"--issues",
				"1,0",
				...REPO,
			]);
			expect(res.status).toBe(2);
			expect(w.gh.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"pin: an origin on a lookalike host (notgithub.com) names no GitHub repository",
		() => {
			const w = world([issue(1)]);
			putMap(w.dir, "roadmap", mapOf("roadmap", [item("a", { issue: 1 })]));
			git(
				w.dir,
				"remote",
				"add",
				"origin",
				"https://notgithub.com/acme/app.git",
			);
			const res = w.odin(["map", "sync", "roadmap"]);
			expect(res.status).toBe(2);
			said(res.envelope, /no GitHub repository/);
			expect(w.gh.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"pin: a secret in an issue title is blocked, never echoed, and nothing is written",
		() => {
			const w = world([issue(1, { title: `leak ${SECRET}` })]);
			const res = w.odin([
				"import-map",
				"--effort",
				"imported",
				"--issues",
				"1",
				...REPO,
			]);
			expect(res.status).toBe(2);
			expect(res.stdout).not.toContain(SECRET);
			const hits = res.envelope.diagnostics
				.filter((d) => d.startsWith("{"))
				.map((d) => JSON.parse(d));
			expect(hits).toEqual(
				expect.arrayContaining([
					expect.objectContaining({ field: "issues.1.title" }),
				]),
			);
			expect(existsSync(`${w.dir}/docs/maps/imported.md`)).toBe(false);
		},
		TIMEOUT,
	);
});

describe("odin map GitHub mode: CLI", () => {
	it(
		"pin: --help lists import-map, --schema describes it, the smoke requires it; usage names every subcommand",
		() => {
			const help = runOdin(["--help"]).json();
			const commands = help.data.commands;
			expect(commands.map((c) => c.name)).toContain("import-map");
			expect(commands.find((c) => c.name === "map").usage).toMatch(
				/check.*sync.*publish/s,
			);
			expect(schemaOf("import-map").title).toMatch(/import-map/);
			expect(REQUIRED_COMMANDS).toContain("import-map");
		},
		TIMEOUT,
	);
});
