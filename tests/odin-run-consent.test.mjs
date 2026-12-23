// tests/odin-run-consent.test.mjs: what an answer given through `odin run` may prove
// (src/run-asked.ts, run-decision.ts, skills/_shared/approval.mjs, acceptance.mjs). The
// rules behind every case: a yes is to the text, or the commit, that the question was
// about, and to none that came later; a no is never the proof of a yes; and an answer that
// says something else than the one before it is told, never put over it in silence.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { commit, S1, sliceText } from "./helpers/next-fixtures.mjs";
import {
	answered,
	answerOf,
	builtToAccept,
	GAMES,
	markersOf,
	run,
	shown,
	twoWorktrees,
} from "./helpers/run-window.mjs";
import { git, gitDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-consent-");
afterEach(clean);

const CHANGED = "the contract changed after the answer; ask again";
const MOVED = "the commit is not one the answer was about; ask again";
const FROM = ["main", "dir"];
const textOf = (...ids) => sliceText({ ids });
const sliceOf = (w) => `${w.main}/${S1}`;

/** The contract of s1 changed to `text`: the run in `from` stops for its approval. */
const askedOn = (w, from, text) => {
	writeFileSync(sliceOf(w), text);
	const args = from === "main" ? [`--worktree=${w.dir}`] : [];
	const { data, told } = run(w, args, { dir: w[from] });
	expect(data?.state, told).toBe("re-approve");
	return data;
};

const give = (w, from, { id }, label) =>
	run(w, [`--answer-to=${id}`, `--answer=${label}`], { dir: w[from] });

/** The developer picks `label` in the window at `from`, and it is kept. */
const kept = (w, from, data, label) => {
	answered(w[from], "window", data.asked, label);
	const result = give(w, from, data, label);
	expect(result.exitCode, result.told).toBe(0);
	return result;
};

const record = (w, from) => recordApproval(sliceOf(w), ["parse-v1"], w[from]);

const copiesOf = (w) => {
	const own = `${w.main}/.odin/evidence/features/alpha/slices/01-s1`;
	return readdirSync(own).filter((name) => name.endsWith(".md"));
};

/** Changes the answer kept for `linked` as `change` says. */
const rewrite = (w, change) => {
	const last = answerOf(w.dir);
	change(last.decision);
	put(gitDirOf(w.dir), "odin/last-answer.json", JSON.stringify(last));
};

describe.each(FROM)("an approval, asked in the window at %s", (from) => {
	it(
		"the contract changed between the question and the answer: another question, and the answer to the old one approves nothing",
		() => {
			const w = twoWorktrees(temp());
			const old = askedOn(w, from, textOf("B1"));
			shown(w[from], "window", old.asked);
			const now = askedOn(w, from, textOf("B1", "B2", "B3"));
			expect(now.id).not.toBe(old.id);
			answered(w[from], "window", old.asked, "1. Approve");
			const refused = give(w, from, old, "1. Approve");
			expect(refused.exitCode).toBe(2);
			expect(refused.told).toMatch(/no decision has the id .*its contract/);
			const before = copiesOf(w);
			const result = record(w, from);
			expect(result.provenance ?? null).toBe(null);
			expect(copiesOf(w).length - before.length).toBe(
				result.decision === "recorded" ? 1 : 0,
			);

			kept(w, from, now, "1. Approve");
			expect(record(w, from)).toMatchObject({
				decision: "recorded",
				provenance: { questions: [{ header: now.id }] },
			});
		},
		TIMEOUT,
	);

	it(
		"the contract changed after the answer was kept: the record is refused, nothing is written, and a new answer counts",
		() => {
			const w = twoWorktrees(temp());
			kept(w, from, askedOn(w, from, textOf("B1")), "1. Approve");
			const later = textOf("B1", "B2", "B3");
			writeFileSync(sliceOf(w), later);
			const before = copiesOf(w);
			expect(record(w, from)).toMatchObject({
				decision: "ask",
				reason: CHANGED,
			});
			expect(copiesOf(w)).toEqual(before);
			expect(readFileSync(sliceOf(w), "utf-8")).toBe(later);

			kept(w, from, askedOn(w, from, later), "1. Approve");
			expect(record(w, from).provenance).not.toBe(null);
			// Its own stamp is no change: recorded again, it still counts.
			expect(record(w, from).provenance).not.toBe(null);
		},
		TIMEOUT,
	);

	it(
		"an answer kept without the hash of its contract, as before, gives the same refusal",
		() => {
			const w = twoWorktrees(temp());
			kept(w, from, askedOn(w, from, textOf("B1")), "1. Approve");
			rewrite(w, (decision) => {
				delete decision.contracts;
			});
			expect(record(w, from)).toMatchObject({
				decision: "ask",
				reason: CHANGED,
			});
		},
		TIMEOUT,
	);
});

describe("an approval beside a newer answer", () => {
	it(
		"a session that asked itself, after the contract changed, is not held up by the older answer",
		() => {
			const w = twoWorktrees(temp());
			kept(w, "main", askedOn(w, "main", textOf("B1")), "1. Approve");
			writeFileSync(sliceOf(w), textOf("B1", "B2", "B3"));
			answered(w.main, "window", GAMES, "Old");
			expect(record(w, "main")).toMatchObject({
				decision: "recorded",
				provenance: { questions: [{ header: "Games" }] },
			});
		},
		TIMEOUT,
	);
});

describe.each(FROM)("an acceptance, asked in the window at %s", (from) => {
	const args = (w) => (from === "main" ? [`--worktree=${w.dir}`] : []);

	it(
		"counts for the commit it was asked about, and for none made after it",
		() => {
			const w = twoWorktrees(temp());
			const data = builtToAccept(w, args(w), w[from]);
			const asked = git(w.dir, "rev-parse", "HEAD");
			kept(w, from, data, "1. Accept");
			const later = commit(w.dir, "src/a.mjs", "export const a = 9;\n", "more");
			const accept = (rev) => recordAcceptance(sliceOf(w), rev, w[from]);
			expect(accept(later)).toMatchObject({
				decision: "refused",
				reason: MOVED,
			});
			expect(accept(asked)).toMatchObject({
				decision: "recorded",
				record: { provenance: { questions: [{ answer: "1. Accept" }] } },
			});
			rewrite(w, (decision) => {
				delete decision.commits;
			});
			expect(accept(asked)).toMatchObject({
				decision: "refused",
				reason: MOVED,
			});
		},
		TIMEOUT,
	);
});

describe("an answer that says no", () => {
	it.each(["1. Accept", "3. Request changes"])(
		"%s, not given to odin run yet, proves nothing: the record waits for it",
		(label) => {
			const w = twoWorktrees(temp());
			const { id, asked } = builtToAccept(w);
			answered(w.dir, "window", asked, label);
			expect(recordAcceptance(sliceOf(w), "HEAD", w.dir)).toMatchObject({
				decision: "refused",
				reason: expect.stringContaining(`odin run --answer-to=${id}`),
			});
			// It says nothing of an approval either.
			expect(record(w, "dir").provenance ?? null).toBe(null);
			run(w, [`--answer-to=${id}`, `--answer=${label}`]);
			const result = recordAcceptance(sliceOf(w), "HEAD", w.dir);
			const { questions = [] } = result.record.provenance ?? {};
			expect(questions.map(({ answer }) => answer)).toEqual(
				label === "1. Accept" ? [label] : [],
			);
		},
		TIMEOUT,
	);

	it(
		"Request changes in a session's own panel is never the proof of an acceptance or an approval",
		() => {
			const w = twoWorktrees(temp());
			builtToAccept(w);
			const own = JSON.stringify({
				questions: [
					{
						question: "Accept s1?",
						header: "Accept",
						options: [{ label: "Accept" }, { label: "Request changes" }],
					},
				],
			});
			answered(w.dir, "window", own, "Request changes");
			const no = recordAcceptance(sliceOf(w), "HEAD", w.dir);
			expect(no.record).toMatchObject({
				provenance: null,
				provenance_note: expect.stringContaining("asks for changes"),
			});
			expect(record(w, "dir").provenance).toBe(null);
			answered(w.dir, "window", own, "Accept");
			const yes = recordAcceptance(sliceOf(w), "HEAD", w.dir);
			expect(yes.record.provenance).not.toBe(null);
		},
		TIMEOUT,
	);
});

describe("two windows with the same decision", () => {
	/** What `claude agents --json` lists: the open sessions. */
	const open = (w, ...ids) =>
		put(
			w.root,
			"bin/agents.txt",
			JSON.stringify(ids.map((sessionId) => ({ sessionId }))),
		);

	it(
		"a panel that is still on screen elsewhere stays, one whose window is gone goes",
		() => {
			const w = twoWorktrees(temp());
			const data = builtToAccept(w);
			for (const session of ["live", "gone", "window"])
				shown(w.dir, session, data.asked);
			open(w, "live", "window");
			kept(w, "dir", data, "1. Accept");
			expect(markersOf(w)).toEqual(["toolu_live.json"]);
		},
		TIMEOUT,
	);

	it(
		"when nobody can say which sessions are open, no panel of another window goes",
		() => {
			const w = twoWorktrees(temp());
			const data = builtToAccept(w);
			shown(w.dir, "other", data.asked);
			put(w.root, "bin/agents.txt", "no list");
			kept(w, "dir", data, "1. Accept");
			expect(markersOf(w)).toEqual(["toolu_other.json"]);
		},
		TIMEOUT,
	);

	it.each(FROM)(
		"another answer in the window at %s is told as such when it is kept, and the no counts",
		(from) => {
			const w = twoWorktrees(temp());
			const args = from === "main" ? [`--worktree=${w.dir}`] : [];
			const data = builtToAccept(w, args, w[from]);
			expect(kept(w, from, data, "1. Accept").text).not.toContain("earlier");
			const { text } = kept(w, from, data, "3. Request changes");
			expect(text).toContain('takes the place of the earlier "1. Accept"');
			expect(answerOf(w.dir)).toMatchObject({ decision: { grants: null } });
			const { record: none } = recordAcceptance(sliceOf(w), "HEAD", w.dir);
			expect(none.provenance).toBe(null);
		},
		TIMEOUT,
	);
});
