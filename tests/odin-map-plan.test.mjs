// tests/odin-map-plan.test.mjs — `odin map plan [<effort>] [--text]`: read only, it
// shows what can run in parallel on one effort map. `start_now` lists the open items
// whose dependencies are all done and that nobody works on yet, beside `max_features`
// (run.max_features in .odin/config.json, 2 when left out or not usable); `waves` layers
// the open items so each wave can start once the earlier ones are done; `width` is the
// largest wave, `chain` the longest line of open items, `holds_back` the open item most
// open items wait on. `implied` names a dependency already reached through another one,
// `unsure` a reason that starts with "unsure:". An epic with items is a container: a
// dependency on it means its items, and it is left out of the plan.

import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli.ts";
import { validate } from "./helpers/json-schema.ts";
import { item, mapOf, mapPlan, putMap } from "./helpers/maps.mjs";
import { git, initRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-map-plan-");
afterEach(clean);

const repo = () => initRepo(`${temp()}/r`);

/** `id` depending on `deps`, each with a reason. */
const needing = (id, deps, extra = {}) =>
	item(id, {
		depends_on: deps,
		needs: Object.fromEntries(deps.map((d) => [d, `what ${id} uses of ${d}`])),
		...extra,
	});

/** The plan of a map `plan` holding `items`, after asserting it is ok. */
const planOf = (items, setup = () => {}) => {
	const dir = repo();
	putMap(dir, "plan", mapOf("plan", items));
	setup(dir);
	const { exitCode, envelope } = mapPlan(dir);
	expect(exitCode, JSON.stringify(envelope)).toBe(0);
	expect(envelope.status).toBe("ok");
	return envelope;
};

const DIAMOND = [
	item("a"),
	needing("b", ["a"]),
	needing("c", ["a"]),
	needing("d", ["b", "c"]),
];

describe("odin map plan: waves", () => {
	it(
		"a diamond: one item to start, then two side by side, then the last",
		() => {
			const envelope = planOf(DIAMOND);
			expect(envelope.verdict).toBe("acceptable");
			expect(envelope.data).toMatchObject({
				effort: "plan",
				path: "docs/maps/plan.md",
				start_now: ["a"],
				blocked: [],
				max_features: 2,
				waves: [["a"], ["b", "c"], ["d"]],
				width: 2,
				chain: ["a", "b", "d"],
				holds_back: { id: "a", waiting: 3 },
				implied: [],
				unsure: [],
			});
		},
		TIMEOUT,
	);

	it(
		"a chain with its first item done starts at the second",
		() => {
			const { data } = planOf([
				item("a", { status: "done" }),
				needing("b", ["a"]),
				needing("c", ["b"]),
			]);
			expect(data).toMatchObject({
				start_now: ["b"],
				waves: [["b"], ["c"]],
				width: 1,
				chain: ["b", "c"],
				holds_back: { id: "b", waiting: 1 },
			});
		},
		TIMEOUT,
	);

	it(
		"nothing open: no waves, no chain, nothing holds back",
		() => {
			const { data } = planOf([
				item("a", { status: "done" }),
				needing("b", ["a"], { status: "done" }),
			]);
			expect(data).toMatchObject({
				start_now: [],
				waves: [],
				width: 0,
				chain: [],
				holds_back: null,
			});
		},
		TIMEOUT,
	);

	it(
		"an item already in doing or review is in a wave but not in start now",
		() => {
			const { data } = planOf([
				item("a", { status: "doing" }),
				item("b"),
				item("r", { status: "review" }),
				needing("c", ["a"]),
			]);
			expect(data.start_now).toEqual(["b"]);
			expect(data.waves).toEqual([["a", "b", "r"], ["c"]]);
		},
		TIMEOUT,
	);

	it(
		"a blocked item is not started now but listed as blocked, and stays in its wave",
		() => {
			const { data } = planOf([
				item("a", { status: "blocked" }),
				item("b"),
				needing("c", ["a"]),
			]);
			expect(data.start_now).toEqual(["b"]);
			expect(data.blocked).toEqual(["a"]);
			expect(data.waves).toEqual([["a", "b"], ["c"]]);
			expect(data.holds_back).toEqual({ id: "a", waiting: 1 });
		},
		TIMEOUT,
	);

	it(
		"the items of a blocked epic are blocked: not started now, listed as blocked",
		() => {
			const { data } = planOf([
				item("s1"),
				item("s2", { kind: "task" }),
				item("e", {
					kind: "epic",
					status: "blocked",
					depends_on: ["s1", "s2"],
				}),
				item("s3"),
			]);
			expect(data.start_now).toEqual(["s3"]);
			expect(data.blocked).toEqual(["s1", "s2"]);
			expect(data.waves).toEqual([["s1", "s2", "s3"]]);
		},
		TIMEOUT,
	);

	it(
		"an item in two epics, the second depending on the first, runs beside its fellow items of the first",
		() => {
			const { data } = planOf([
				item("s"),
				item("x"),
				item("e1", { kind: "epic", depends_on: ["s", "x"] }),
				item("e2", {
					kind: "epic",
					depends_on: ["s", "e1"],
					needs: { e1: "the first phase done" },
				}),
			]);
			expect(data.waves).toEqual([["s", "x"]]);
			expect(data.start_now).toEqual(["s", "x"]);
		},
		TIMEOUT,
	);

	it(
		"an item in two epics, a fellow item needing it, plans without a cycle",
		() => {
			const dir = repo();
			putMap(
				dir,
				"plan",
				mapOf("plan", [
					item("s"),
					needing("x", ["s"]),
					item("e1", { kind: "epic", depends_on: ["s", "x"] }),
					item("e2", {
						kind: "epic",
						depends_on: ["s", "e1"],
						needs: { e1: "the first phase done" },
					}),
				]),
			);
			const { exitCode, envelope } = mapPlan(dir);
			expect(exitCode, JSON.stringify(envelope)).toBe(0);
			expect(envelope.data.waves).toEqual([["s"], ["x"]]);
		},
		TIMEOUT,
	);

	it(
		"on a tie, holds_back is the first of the tied items in map order",
		() => {
			const { data } = planOf([
				item("a"),
				item("b"),
				needing("d", ["b"]),
				needing("c", ["a"]),
			]);
			expect(data.holds_back).toEqual({ id: "a", waiting: 1 });
		},
		TIMEOUT,
	);

	it(
		"free_slots is max_features minus what is in doing or review, never below 0: an epic with items holds no place of its own, one without holds one",
		() => {
			const some = planOf([
				item("a", { status: "doing" }),
				item("e", { kind: "epic", status: "doing", depends_on: ["a"] }),
				item("b"),
			]).data;
			expect(some).toMatchObject({ max_features: 2, free_slots: 1 });
			const epics = planOf([
				item("e", { kind: "epic", status: "doing" }),
				item("f", { kind: "epic", status: "review" }),
				item("g", { kind: "epic" }),
			]).data;
			expect(epics).toMatchObject({ start_now: ["g"], free_slots: 0 });
			const none = planOf([
				item("a", { status: "doing" }),
				item("b", { kind: "task", status: "review" }),
				item("c", { status: "doing" }),
			]).data;
			expect(none.free_slots).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"epics with items are containers: a dependency on one waits for its items, and they stay out of the plan",
		() => {
			const { data } = planOf([
				item("s1"),
				needing("s2", ["s1"]),
				item("e", { kind: "epic", depends_on: ["s1", "s2"] }),
				item("s3"),
				item("f", {
					kind: "epic",
					depends_on: ["s3", "e"],
					needs: { e: "the accounts in place" },
				}),
				needing("s4", ["f"]),
				item("g", { kind: "epic" }),
			]);
			expect(data).toMatchObject({
				start_now: ["s1", "g"],
				waves: [["s1", "g"], ["s2"], ["s3"], ["s4"]],
				width: 2,
				chain: ["s1", "s2", "s3", "s4"],
				holds_back: { id: "s1", waiting: 3 },
			});
		},
		TIMEOUT,
	);
});

describe("odin map plan: implied and unsure dependencies", () => {
	it(
		"a dependency already reached through another one is named with the one it goes through",
		() => {
			const { data } = planOf([
				item("a"),
				needing("b", ["a"]),
				needing("c", ["a", "b"]),
			]);
			expect(data.implied).toEqual([{ item: "c", dep: "a", via: "b" }]);
		},
		TIMEOUT,
	);

	it(
		"a dependency reached through a longer line is implied too",
		() => {
			const { data } = planOf([
				item("a"),
				needing("b", ["a"]),
				needing("c", ["b"]),
				needing("d", ["a", "c"]),
			]);
			expect(data.implied).toEqual([{ item: "d", dep: "a", via: "c" }]);
		},
		TIMEOUT,
	);

	it(
		"a reason that starts with unsure: is listed, in any case, and makes the plan uncertain",
		() => {
			const envelope = planOf([
				item("a"),
				item("b", {
					depends_on: ["a"],
					needs: { a: "UNSURE: maybe only the API" },
				}),
			]);
			expect(envelope.verdict).toBe("uncertain");
			expect(envelope.data.unsure).toEqual([
				{ item: "b", dep: "a", reason: "UNSURE: maybe only the API" },
			]);
		},
		TIMEOUT,
	);
});

describe("odin map plan: max_features", () => {
	const config = (run) => (dir) =>
		put(dir, ".odin/config.json", JSON.stringify({ version: 1, run }));

	it(
		"run.max_features 3 in the config is used",
		() => {
			const envelope = planOf(DIAMOND, config({ max_features: 3 }));
			expect(envelope.data.max_features).toBe(3);
			expect(envelope.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"a value out of range is named in a diagnostic and 2 is used",
		() => {
			const envelope = planOf(DIAMOND, config({ max_features: 9 }));
			expect(envelope.data.max_features).toBe(2);
			expect(envelope.verdict).toBe("uncertain");
			expect(envelope.diagnostics.join("\n")).toMatch(/max_features/);
		},
		TIMEOUT,
	);

	it(
		"with no config, 2",
		() => {
			expect(planOf(DIAMOND).data.max_features).toBe(2);
		},
		TIMEOUT,
	);
});

describe("odin map plan: which map, output and schema", () => {
	it(
		"with one map it is picked; with several, one must be named; with none it is broken",
		() => {
			const dir = repo();
			expect(mapPlan(dir).exitCode).toBe(2);
			putMap(dir, "README", "# How we keep maps\n");
			const note = "docs/maps/README.md: not read as a map (no odin-map block)";
			expect(mapPlan(dir).envelope.diagnostics).toContain(note);
			putMap(dir, "one", mapOf("one", [item("a")]));
			const one = mapPlan(dir).envelope;
			expect(one.data?.effort).toBe("one");
			expect(one).toMatchObject({ verdict: "acceptable", diagnostics: [note] });
			putMap(dir, "gone", "");
			expect(mapPlan(dir).envelope.verdict).toBe("uncertain");
			putMap(dir, "two", mapOf("two", [item("b")]));
			const several = mapPlan(dir);
			expect(several.exitCode).toBe(2);
			expect(several.envelope.diagnostics.join("\n")).toMatch(/one, two/);
			expect(mapPlan(dir, ["two"]).envelope.data.start_now).toEqual(["b"]);
		},
		TIMEOUT,
	);

	it(
		"a broken map is exit 2",
		() => {
			const dir = repo();
			putMap(dir, "bad", mapOf("bad", [item("a", { depends_on: ["a"] })]));
			const { exitCode, envelope } = mapPlan(dir, ["bad"]);
			expect(exitCode).toBe(2);
			expect(envelope).toMatchObject({ status: "broken", verdict: "broken" });
			expect(envelope.diagnostics.join("\n")).toMatch(/cycle a -> a/);
		},
		TIMEOUT,
	);

	it(
		"a loop that only epic membership makes is broken, naming it",
		() => {
			const dir = repo();
			putMap(
				dir,
				"loop",
				mapOf("loop", [
					item("s1"),
					item("e", {
						kind: "epic",
						depends_on: ["s1", "f"],
						needs: { f: "the reports" },
					}),
					item("f", { kind: "epic", depends_on: ["s2"] }),
					needing("s2", ["s1"]),
				]),
			);
			const { exitCode, envelope } = mapPlan(dir);
			expect(exitCode).toBe(2);
			expect(envelope.diagnostics.join("\n")).toMatch(
				/docs\/maps\/loop\.md: dependency cycle through epic membership: s1 -> s2 -> s1/,
			);
		},
		TIMEOUT,
	);

	it(
		"--text prints the plan in short plain lines and writes nothing",
		() => {
			const dir = repo();
			putMap(dir, "plan", mapOf("plan", DIAMOND));
			const before = git(dir, "status", "--porcelain", "-uall");
			const { text, exitCode } = runCli(["map", "plan", "--text"], {
				cwd: dir,
			});
			expect(exitCode).toBe(0);
			expect(text.split("\n")).toEqual(
				expect.arrayContaining([
					"start now: a (at most 2 features at once, 2 free)",
					"wave 1: a",
					"wave 2: b, c",
					"wave 3: d",
					"width: 2",
					"chain: a -> b -> d",
					"holds back: a (3 waiting)",
				]),
			);
			expect(git(dir, "status", "--porcelain", "-uall")).toBe(before);
		},
		TIMEOUT,
	);

	it(
		"--text quotes an id that holds a separator, so each line reads one way",
		() => {
			const dir = repo();
			putMap(
				dir,
				"plan",
				mapOf("plan", [item("a->b"), item("c, d"), needing("e", ["a->b"])]),
			);
			const { text } = runCli(["map", "plan", "--text"], { cwd: dir });
			expect(text.split("\n")).toEqual(
				expect.arrayContaining([
					'wave 1: "a->b", "c, d"',
					'chain: "a->b" -> e',
				]),
			);
		},
		TIMEOUT,
	);

	it(
		"the data matches the map command's schema",
		() => {
			const dir = repo();
			putMap(dir, "plan", mapOf("plan", DIAMOND));
			const schema = JSON.parse(runCli(["map", "--schema"], { cwd: dir }).text);
			expect(validate(mapPlan(dir).envelope, schema)).toEqual([]);
		},
		TIMEOUT,
	);
});
