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
	ROLES,
	reportOf,
	reviewsDir,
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
			last_line_chars: 4,
			...fields,
		});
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
			inspection: "completed",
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
	return { ...w, append, line, packet, review, all, amend };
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
			const w = world(temp());
			passedAt(w.dir, w.Y);
			const { envelope } = odin(w.dir, [
				"packet",
				"--mode",
				"candidate",
				"--slice-file",
				S1,
				"--out",
				".odin/evidence/p.md",
			]);
			const text = readFileSync(join(w.dir, ".odin/evidence/p.md"), "utf-8");
			const packet = {
				sha: envelope.data.packet_sha256,
				lines: text.split("\n").length - 1,
				last: text.trimEnd().split("\n").at(-1),
				commit: w.Y,
			};
			const hook = (role) =>
				runHook(w.dir, handBack(w.dir, role, reportOf(role, packet)));
			hook(VERIFIER);
			hook(CODE);
			asks(w, `${COVERAGE} is not on record`);
			hook(COVERAGE);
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
		"a clean retry clears an incomplete or unreadable report",
		() => {
			const w = reviewed();
			w.all(w.Y, { inspection: "incomplete" });
			w.review(CODE, w.Y, { inspection: "unreadable", agent_id: "b" });
			asks(w, `${CODE}: its report cannot be read`);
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
			w.review(CODE, w.Y, { packet_sha256: null, read: "unknown-packet" });
			asks(
				w,
				`${COVERAGE} is not on record`,
				`${CODE} is not on record at ${short(w.Y)} (a report of it names no packet odin knows)`,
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
		["unreadable", { inspection: "unreadable" }, "its report cannot be read"],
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
		["no commit", { candidate: null }, "it names no candidate"],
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

	it(
		"a blocker survives a clean rerun on the same commit",
		() => {
			const w = reviewed();
			w.all(w.Y, { blockers: 1 });
			w.review(CODE, w.Y, { agent_id: "again" });
			asks(w, `${CODE}: 1 blocker reported`);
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
			// A blocker reported there stays with the commit.
			const lines = { packet_sha256: shaOf("again") };
			w.packet(w.Y, lines);
			for (const role of ROLES) w.review(role, w.Y, lines);
			accepts(w);
			w.review(CODE, w.Y, { blockers: 1 });
			asks(w, `${CODE}: a blocker reported at ${short(w.Y)}, on another base`);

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
			w.packet(w.Y);
			const fix = { packet_sha256: shaOf("fix") };
			w.line({
				kind: "fix-packet",
				mode: "candidate",
				commit: w.Y,
				...fix,
				full_packet_sha256: shaOf(short(w.Y)),
				lines: 9,
				last_line_sha256: shaOf("last"),
				last_line_chars: 4,
			});
			w.review(CODE, w.Y, fix);
			w.review(VERIFIER, w.Y);
			w.review(COVERAGE, w.Y, fix);
			asks(
				w,
				`${COVERAGE} is not on record at ${short(w.Y)} (it read a fix packet)`,
			);
			w.review(COVERAGE, w.Y);
			accepts(w);
		},
		TIMEOUT,
	);

	it(
		"the reviewed candidates with blockers are counted",
		() => {
			const w = reviewed();
			w.all(w.Y, { blockers: 1 });
			const second = w.amend("src/a.mjs", "1\n");
			w.all(second, { blockers: 2 });
			const third = w.amend("src/a.mjs", "2\n");
			w.packet(third);
			asks(
				w,
				`2 reviewed candidates had blockers: ${short(w.Y)}, ${short(second)}`,
			);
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
