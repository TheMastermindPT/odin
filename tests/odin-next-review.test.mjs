// tests/odin-next-review.test.mjs: `odin next` in the normal lane once a slice's gates
// pass, by the review record: `accept-owed` when every reviewer reported 0 blockers on
// this commit, contract and packet (or on one that differs only in tests, documents and
// `.odin/`), else `review-or-accept` with what is known. One case runs the whole path,
// `odin packet` and the hook; the others write the record's lines.

import {
	appendFileSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contractHash } from "../skills/_shared/test-contract.mjs";
import { envelopeSchema } from "../src/contract.ts";
import { nextCommand } from "../src/next.ts";
import { decisionOf, planAt } from "../src/run-decision.ts";
import { validate } from "./helpers/json-schema.ts";
import {
	approved,
	commit,
	next,
	odin,
	passedAt,
	S1,
	short,
	world,
} from "./helpers/next-fixtures.mjs";
import {
	CODE,
	COVERAGE,
	handBack,
	packetIn,
	ROLES,
	reportOf,
	reviewsDir,
	row,
	runHook,
	VERIFIER,
} from "./helpers/review-fixtures.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-next-review-");
afterEach(clean);

const run = (w) => {
	const { exitCode, envelope } = next(w.dir);
	expect(validate(envelope, envelopeSchema(nextCommand))).toEqual([]);
	return { exitCode, envelope, data: envelope.data };
};

const shaOf = (name) => Buffer.from(name.padEnd(32, ".")).toString("hex");

/** `world` with the gates of s1 passed at Y, and writers of its review record. */
const reviewed = () => {
	const w = world(temp());
	passedAt(w.dir, w.Y);
	// Behind the real time, so that the file is written after every line's own time.
	let clock = Date.now() - 600_000;
	const append = (text) => {
		mkdirSync(reviewsDir(w.dir), { recursive: true });
		appendFileSync(join(reviewsDir(w.dir), "t.jsonl"), text);
	};
	const line = (fields) => {
		clock += 1000;
		append(
			`\n${JSON.stringify({ schema: 1, at: new Date(clock).toISOString(), ...fields })}\n`,
		);
	};
	const packet = (at, fields = {}) =>
		line({
			kind: "packet",
			mode: "candidate",
			feature: "alpha",
			slice: "parse-v1",
			contract: contractHash(
				readFileSync(join(w.dir, S1), "utf-8"),
				"parse-v1",
			),
			base: w.X,
			commit: at,
			packet_sha256: shaOf(short(at)),
			lines: 9,
			last_line_sha256: shaOf("last"),
			...fields,
		});
	/** The packet of a fix from `prior` to `at`, and what a report on it says. */
	const fixPacket = (prior, at) => {
		const own = { packet_sha256: shaOf(`fix ${short(at)}`) };
		line({
			kind: "fix-packet",
			mode: "candidate",
			commit: at,
			prior_commit: prior,
			...own,
			full_packet_sha256: shaOf(short(at)),
			lines: 9,
			last_line_sha256: shaOf("last"),
		});
		return own;
	};
	const review = (role, at, fields = {}) =>
		line({
			kind: "review",
			role,
			agent_id: `agent-${role}`,
			via: "hand-back",
			packet_sha256: shaOf(short(at)),
			mode: "candidate",
			candidate: at,
			read: "full",
			result: "read",
			doubt: null,
			inspection: "complete",
			blockers: 0,
			concerns: 0,
			suggestions: 0,
			needs_run: 0,
			...fields,
		});
	/** Every role at `at`; `odd` is what the code reviewer says instead. */
	const all = (at, odd = {}) => {
		packet(at);
		for (const role of ROLES) review(role, at, role === CODE ? odd : {});
	};
	/** s1 amended: `text` at `path` in a new commit on the same base. */
	const amend = (path, text = "x\n") => {
		put(w.dir, path, text);
		git(w.dir, "add", "-A", "-f", path);
		git(w.dir, "commit", "-q", "--amend", "--no-edit");
		const at = git(w.dir, "rev-parse", "HEAD");
		passedAt(w.dir, at);
		return at;
	};
	return { ...w, append, line, packet, fixPacket, review, all, amend };
};

/** `world` with its gates passed, a real packet, and reports given through the hook. */
const hooked = () => {
	const w = world(temp());
	passedAt(w.dir, w.Y);
	const pack = () => {
		const out = ".odin/evidence/p.md";
		const { envelope } = odin(w.dir, [
			...["packet", "--mode", "candidate", "--slice-file", S1],
			...["--out", out],
		]);
		const text = readFileSync(join(w.dir, out), "utf-8");
		return packetIn(text, envelope.data.packet_sha256, w.Y);
	};
	const say = (role, text) => runHook(w.dir, handBack(w.dir, role, text));
	const allSay = (packet) => {
		for (const role of ROLES) say(role, reportOf(role, packet));
	};
	return { ...w, pack, say, allSay };
};

const OLD = { packet_sha256: shaOf("old contract") };
const ELSEWHERE = { packet_sha256: shaOf("other base") };

/** What the record holds of a report with no result line. */
const NO_LINE = {
	result: "no-result-line",
	read: "unknown-packet",
	packet_sha256: null,
	mode: null,
	inspection: "unknown",
};

/** What the record holds of a blocker at a commit whose packet was not recorded. */
const UNPACKED = {
	blockers: 1,
	packet_sha256: shaOf("not recorded"),
	read: "unknown-packet",
};

/** A new commit of s1 that writes `path`, with its gates passed. */
const committed = (w, path) => {
	const at = commit(w.dir, path, "x\n", `change ${path}`);
	passedAt(w.dir, at);
	return at;
};

/** The step is still the developer's question, and says `known`. */
const asks = (w, ...known) => {
	const { exitCode, envelope, data } = run(w);
	expect(exitCode).toBe(1);
	expect(data).toMatchObject({ state: "review-or-accept", who: "human" });
	for (const text of known) {
		expect(envelope.next).toContain(text);
		expect(data.reason).toContain(text);
	}
	return { envelope, data };
};

const accepts = (w) => {
	const { exitCode, envelope, data } = run(w);
	expect(data.state).toBe("accept-owed");
	expect(exitCode).toBe(1);
	expect(data).toMatchObject({ who: "human", stage: "implement" });
	expect(envelope.next).toMatch(/^none \(the developer accepts s1 at /);
	expect(JSON.stringify(envelope)).not.toMatch(/no errors|passed the review/i);
	return { envelope, data };
};

describe("accept-owed", () => {
	it(
		"a packet that odin built and three reports the hook saw",
		() => {
			const w = hooked();
			const packet = w.pack();
			w.say(VERIFIER, reportOf(VERIFIER, packet));
			w.say(CODE, reportOf(CODE, packet));
			asks(w, `${COVERAGE} is not on record`);
			w.say(COVERAGE, reportOf(COVERAGE, packet));
			accepts(w);
		},
		TIMEOUT,
	);

	it(
		"says who reported 0 blockers, where, and what else they reported",
		() => {
			const w = reviewed();
			w.all(w.Y, { concerns: 2, suggestions: 1 });
			const { envelope, data } = accepts(w);
			expect(envelope.next).toBe(
				`none (the developer accepts s1 at ${short(w.Y)}, then odin accept: ${ROLES.join(", ")} reported 0 blockers at ${short(w.Y)}, with 2 concerns and 1 suggestion)`,
			);
			expect(data.gate).toMatchObject({
				name: "acceptance",
				state: "awaiting",
			});
		},
		TIMEOUT,
	);

	it.each([
		"tests/b.test.mjs",
		"docs/a.md",
		"AGENTS.md",
		"src/CLAUDE.md",
		".odin/notes.json",
	])(
		"an amend that touches only %s keeps the reviews and names the file",
		(path) => {
			const w = reviewed();
			w.all(w.Y);
			const at = w.amend(path, "{}\n");
			const { envelope, data } = accepts(w);
			expect(envelope.next).toContain(`accepts s1 at ${short(at)}`);
			expect(envelope.next).toContain(`0 blockers at ${short(w.Y)}`);
			expect(envelope.next).toContain(
				`no reviewer read what changed since: ${path}`,
			);
			expect(data.gate.evidence).toContain(`not reviewed: ${path}`);
		},
		TIMEOUT,
	);

	it(
		"odin run asks the developer to accept it, with the approval rules of before",
		() => {
			const w = reviewed();
			w.all(w.Y);
			const plan = planAt(w.dir, []);
			expect(plan).toMatchObject({ kind: "person", state: "accept-owed" });
			const { choices, asked } = decisionOf(w.dir, plan);
			expect(choices.map((c) => [c.label, c.grants])).toEqual([
				["Accept", "accept"],
				["Request changes", null],
			]);
			expect(asked).toContain("do you accept the result?");
		},
		TIMEOUT,
	);

	it(
		"a clean retry clears a report that was incomplete or had no result line",
		() => {
			const w = reviewed();
			w.all(w.Y, { inspection: "incomplete" });
			w.review(CODE, w.Y, NO_LINE);
			asks(w, `${CODE}: its report has no result line`);
			w.review(CODE, w.Y, { agent_id: "c" });
			accepts(w);
		},
		TIMEOUT,
	);
});

describe("review-or-accept says what is known", () => {
	it(
		"nothing on record: the question of before, word for word",
		() => {
			const w = reviewed();
			const { envelope } = asks(w);
			expect(envelope.next).toBe(
				`none (odin next cannot tell whether the candidate review of s1 at ${short(w.Y)} ran: run /odin:implement ${S1} to review it, or the developer accepts it, then odin accept)`,
			);
		},
		TIMEOUT,
	);

	it(
		"a missing role, and one whose report named no known packet",
		() => {
			const w = reviewed();
			w.packet(w.Y);
			w.review(VERIFIER, w.Y);
			const strange = { packet_sha256: shaOf("x"), read: "unknown-packet" };
			w.review(CODE, w.Y, strange);
			asks(
				w,
				`${COVERAGE} is not on record`,
				`${CODE}: it names no packet odin knows`,
			);
		},
		TIMEOUT,
	);

	it.each([
		["blockers", { blockers: 2 }, "2 blockers reported"],
		["a needs-run", { needs_run: 1 }, "1 needs-run check to settle"],
		[
			"incomplete",
			{ inspection: "incomplete" },
			"its inspection is incomplete",
		],
		["no result line", NO_LINE, "its report has no result line"],
		[
			"a text that contradicts",
			{ result: "contradicts", doubt: "partial" },
			"its text contradicts its result line (partial)",
		],
		[
			"intent mode",
			{ mode: "intent" },
			"it does not say it reviewed a candidate",
		],
		[
			"another commit",
			{ candidate: "b".repeat(40) },
			"it names another candidate",
		],
		["no commit", { candidate: null }, "it names another candidate"],
		[
			"no line count",
			{ read: "no-line-count" },
			"nothing shows it read the whole packet",
		],
		[
			"no last line",
			{ read: "no-last-line" },
			"nothing shows it read the whole packet",
		],
	])(
		"%s",
		(_, odd, known) => {
			const w = reviewed();
			w.all(w.Y, odd);
			asks(w, `${CODE}: ${known}`);
		},
		TIMEOUT,
	);

	it.each([
		["in its line", { blockers: 1 }],
		["under a miscopied hash", { blockers: 1, packet_sha256: shaOf("x") }],
		["on a packet of an older contract", { blockers: 1, ...OLD }],
		["on a packet of another base", { blockers: 1, ...ELSEWHERE }],
	])(
		"a blocker %s survives a clean rerun on the same commit",
		(_, said) => {
			const w = reviewed();
			w.packet(w.Y, { contract: shaOf("old"), ...OLD });
			w.packet(w.Y, { base: "c".repeat(40), ...ELSEWHERE });
			w.packet(w.Y);
			w.review(CODE, w.Y, said);
			for (const role of ROLES) w.review(role, w.Y);
			asks(w, `${CODE}: 1 blocker reported at ${short(w.Y)}`);
			w.all(w.Y);
			asks(w, `${CODE}: 1 blocker reported at ${short(w.Y)}`);
		},
		TIMEOUT,
	);

	it(
		"a doubt in the text beside a result line holds only while that report is the newest",
		() => {
			const w = hooked();
			const packet = w.pack();
			w.allSay(packet);
			const rows = [row("blocker")];
			w.say(CODE, reportOf(CODE, packet, { rows }));
			asks(w, `${CODE}: its text contradicts its result line (blocker)`);
			w.say(CODE, reportOf(CODE, packet));
			accepts(w);
		},
		TIMEOUT,
	);

	it(
		"through the hook: a miscopied hash, a changed contract and an unread last line",
		() => {
			const w = hooked();
			const packet = w.pack();
			const wrong = { ...packet, sha: "b".repeat(64) };
			w.say(CODE, reportOf(CODE, wrong, { blockers: 1 }));
			w.allSay(packet);
			asks(w, `${CODE}: 1 blocker reported at ${short(w.Y)}`);

			const other = hooked();
			other.say(CODE, reportOf(CODE, other.pack(), { blockers: 1 }));
			const file = join(other.dir, S1);
			const text = readFileSync(file, "utf-8");
			approved(other.dir, S1, text.replace("1 -> 1.", "2 -> 2."), ["parse-v1"]);
			passedAt(other.dir, other.Y);
			other.allSay(other.pack());
			asks(other, `${CODE}: 1 blocker reported at ${short(other.Y)}`);

			const unread = hooked();
			unread.allSay({ ...unread.pack(), last: "" });
			asks(unread, "nothing shows it read the whole packet");
		},
		TIMEOUT,
	);

	it(
		"an amend of a production file names it, with the older review and the new pass",
		() => {
			const w = reviewed();
			w.all(w.Y);
			const at = w.amend("src/a.mjs");
			asks(
				w,
				`reviewed at ${short(w.Y)}`,
				"production files changed since: src/a.mjs",
			);
			w.packet(at);
			w.review(CODE, at);
			asks(
				w,
				`${VERIFIER} is not on record at ${short(at)}`,
				"production files changed since: src/a.mjs",
			);
		},
		TIMEOUT,
	);

	it.each([
		"skills/x/SKILL.md",
		"package.json",
		"api/openapi.spec.json",
		"requirements.txt",
		"src/demo/tests/utils.py",
		"app/fixtures/initial_data.json",
		"lib/e2e/crypto.mjs",
		"pkg/test/server.go",
		"content/prompt.md",
	])(
		"%s is a production file: when unsure, it is one",
		(path) => {
			const w = reviewed();
			w.all(w.Y);
			w.amend(path);
			asks(w, `production files changed since: ${path}`);
		},
		TIMEOUT,
	);

	it(
		"an amend of a test does not carry a review that had a blocker",
		() => {
			const w = reviewed();
			w.all(w.Y, { blockers: 1 });
			w.amend("tests/b.test.mjs");
			asks(w, `${CODE}: 1 blocker reported`);
		},
		TIMEOUT,
	);

	it(
		"another base, another contract and a commit git has lost do not count",
		() => {
			const w = reviewed();
			w.packet(w.Y, { base: "c".repeat(40) });
			for (const role of ROLES) w.review(role, w.Y);
			asks(w, "its packet was built on another base");

			const other = reviewed();
			other.packet(other.Y, { contract: shaOf("old") });
			for (const role of ROLES) other.review(role, other.Y);
			asks(other, "its contract changed after its packet was built");

			const lost = reviewed();
			lost.all("d".repeat(40));
			asks(lost, "is no longer in git");
		},
		TIMEOUT,
	);

	it(
		"a fix packet counts for the code reviewer and for nobody else",
		() => {
			const w = reviewed();
			w.all(w.Y, { blockers: 1 });
			const at = w.amend("src/a.mjs");
			w.packet(at);
			const fix = w.fixPacket(w.Y, at);
			w.review(CODE, at, fix);
			w.review(VERIFIER, at);
			w.review(COVERAGE, at, fix);
			asks(w, `${COVERAGE} is not on record at ${short(at)}`);
			w.review(COVERAGE, at);
			accepts(w);
			// A blocker is one on any packet.
			w.review(COVERAGE, at, { ...fix, blockers: 1 });
			asks(w, `${COVERAGE}: 1 blocker reported at ${short(at)}`);
		},
		TIMEOUT,
	);

	it.each([
		["no code review", () => {}],
		["an incomplete one", (w) => w.review(CODE, w.Y, { inspection: "broken" })],
		["a partial read", (w) => w.review(CODE, w.Y, { read: "no-last-line" })],
	])(
		"a fix packet over %s of the commit before it is no whole review, and says why",
		(_, before) => {
			const w = reviewed();
			w.packet(w.Y);
			before(w);
			const at = w.amend("src/a.mjs");
			w.packet(at);
			for (const role of [VERIFIER, COVERAGE]) w.review(role, at);
			w.review(CODE, at, w.fixPacket(w.Y, at));
			asks(
				w,
				`${CODE}: it read a fix packet, and there is no complete report of it on the full packet of ${short(w.Y)} at ${short(at)}`,
			);
		},
		TIMEOUT,
	);

	it(
		"a second fix round on a fix packet says that the commit before has no full review",
		() => {
			const w = reviewed();
			w.all(w.Y, { blockers: 1 });
			const round = (prior, text) => {
				const at = w.amend("src/a.mjs", text);
				w.packet(at);
				for (const role of [VERIFIER, COVERAGE]) w.review(role, at);
				w.review(CODE, at, w.fixPacket(prior, at));
				return at;
			};
			const first = round(w.Y, "1\n");
			accepts(w);
			round(first, "2\n");
			asks(w, `no complete report of it on the full packet of ${short(first)}`);
		},
		TIMEOUT,
	);

	it.each([
		["harmless words", (w) => `Candidate ${w.Y}. No blockers found.`, ""],
		["a row", (w) => `At ${w.Y}:\n${row("blocker")}`, " (blocker)"],
	])(
		"a report with no result line, %s, holds until a later complete one of its role",
		(_, text, doubt) => {
			const w = hooked();
			const packet = w.pack();
			w.allSay(packet);
			w.say(CODE, text(w));
			asks(w, `${CODE}: its report has no result line${doubt}`);
			w.say(VERIFIER, reportOf(VERIFIER, packet));
			w.say(CODE, reportOf(CODE, { ...packet, lines: 1 }));
			asks(w, `${CODE}: nothing shows it read the whole packet`);
			w.say(CODE, reportOf(CODE, packet));
			accepts(w);
		},
		TIMEOUT,
	);

	it(
		"a blocker at the base, on another branch or on another slice's packet is of other work",
		() => {
			const w = reviewed();
			w.review(CODE, w.X, UNPACKED);
			w.all(w.Y);
			w.review(CODE, w.X, UNPACKED);
			accepts(w);

			git(w.dir, "switch", "-q", "-c", "feat/other");
			const other = commit(w.dir, "tests/o.test.mjs", "o\n", "other work");
			git(w.dir, "switch", "-q", "feat/s1");
			w.review(CODE, other, UNPACKED);
			accepts(w);

			const old = w.amend("tests/b.test.mjs");
			w.amend("docs/a.md");
			w.packet(old, { slice: "other-v1" });
			w.review(CODE, old, { blockers: 1 });
			accepts(w);
		},
		TIMEOUT,
	);

	it.each([
		["an earlier commit", (w, path) => committed(w, path)],
		["a commit that was amended", (w, path) => w.amend(path)],
	])(
		"a blocker at %s with no packet line counts until a later clean review",
		(_, change) => {
			const w = reviewed();
			w.all(w.Y);
			const second = change(w, "tests/b.test.mjs");
			w.review(CODE, second, UNPACKED);
			const third = change(w, "docs/notes.md");
			const known = `${CODE}: 1 blocker reported at ${short(second)}`;
			asks(w, known);
			w.packet(third);
			asks(w, known);
			for (const role of ROLES) w.review(role, third);
			accepts(w);
			// A reviewer that ends after it was not covered by it.
			w.review(COVERAGE, second, UNPACKED);
			asks(w, `${COVERAGE}: 1 blocker reported at ${short(second)}`);
		},
		TIMEOUT,
	);

	it(
		"a later clean review of the commit before a blocker does not cover it",
		() => {
			const w = reviewed();
			w.all(w.Y);
			const second = committed(w, "tests/b.test.mjs");
			w.review(CODE, second, UNPACKED);
			w.all(w.Y);
			committed(w, "docs/notes.md");
			asks(w, `${CODE}: 1 blocker reported at ${short(second)}`);
		},
		TIMEOUT,
	);

	it.each([
		["one git does not know", { candidate: "c".repeat(40), blockers: 1 }],
		["none, in its text", { ...NO_LINE, candidate: null, doubt: "blocker" }],
	])(
		"a blocker at a commit that is %s holds until a new packet and a rerun of every reviewer",
		(_, said) => {
			const w = reviewed();
			w.all(w.Y);
			const nowhere = { packet_sha256: null, read: "unknown-packet", ...said };
			w.review(COVERAGE, w.Y, nowhere);
			const known = `a blocker of ${COVERAGE} names no commit odin knows`;
			asks(w, known);
			w.packet(w.Y);
			asks(w, known);
			w.review(VERIFIER, w.Y);
			w.review(CODE, w.Y);
			asks(w, known);
			w.review(COVERAGE, w.Y);
			accepts(w);
		},
		TIMEOUT,
	);

	it(
		"a blocker in a report that names no commit is named and asked about",
		() => {
			const w = hooked();
			const packet = w.pack();
			w.say(CODE, row("blocker"));
			w.allSay(packet);
			asks(w, `a blocker of ${CODE} names no commit odin knows`);

			const none = hooked();
			const own = none.pack();
			const nowhere = { ...own, commit: "none", sha: "none" };
			none.say(COVERAGE, reportOf(COVERAGE, nowhere, { blockers: 1 }));
			none.allSay(own);
			asks(none, `a blocker of ${COVERAGE} names no commit odin knows`);
		},
		TIMEOUT,
	);

	it(
		"a blocker that names no commit but came before the packet, or in an intent review, is not of it",
		() => {
			const w = reviewed();
			const nowhere = { ...NO_LINE, candidate: null, doubt: "blocker" };
			w.review(CODE, w.Y, nowhere);
			w.all(w.Y);
			w.review(CODE, w.Y, {
				...{ mode: "intent", candidate: null, packet_sha256: null },
				...{ read: "unknown-packet", blockers: 1 },
			});
			accepts(w);
		},
		TIMEOUT,
	);
});

describe("a line that cannot be read", () => {
	it(
		"after the packet it may be a blocker: told, and never clean",
		() => {
			const w = reviewed();
			w.packet(w.Y);
			w.append('\n{"schema":1,"kind":"review","blockers":1');
			for (const role of ROLES) w.review(role, w.Y);
			asks(w, "line 4 of t.jsonl cannot be read");
		},
		TIMEOUT,
	);

	it(
		"before the packet it is told and blocks nothing",
		() => {
			const w = reviewed();
			w.append('\n{"torn');
			w.all(w.Y);
			const { envelope } = accepts(w);
			expect(envelope.diagnostics.join("\n")).toContain(
				"review record: line 2 of t.jsonl cannot be read",
			);
		},
		TIMEOUT,
	);

	it(
		"a newer schema and a folder that is none are told, not skipped",
		() => {
			const w = reviewed();
			w.all(w.Y);
			w.line({ schema: 2, kind: "review" });
			asks(w, "is from a newer odin");

			const none = reviewed();
			mkdirSync(join(reviewsDir(none.dir), ".."), { recursive: true });
			writeFileSync(reviewsDir(none.dir), "a file\n");
			expect(asks(none).envelope.diagnostics.join("\n")).toMatch(
				/review record: cannot read .*reviews/,
			);
		},
		TIMEOUT,
	);
});
