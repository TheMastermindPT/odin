// tests/odin-run-consent.test.mjs: what an answer given through `odin run` may prove
// (src/run-asked.ts, run-decision.ts, skills/_shared/approval.mjs, acceptance.mjs). The
// rules behind every case: a yes is to the text, or the commit, that the question was
// about, and to none that came later; a no is never the proof of a yes; and an answer that
// says something else than the one before it is told, never put over it in silence.

import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { checkApprovals, recordApproval } from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { dropAnswer, dropAnswerTo, readAnswerOf } from "../src/run-answer.ts";
import {
	approved,
	commit,
	INTENT,
	S1,
	S2,
	sliceText,
} from "./helpers/next-fixtures.mjs";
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
import { commonDirOf, git, gitDirOf, put, temps } from "./helpers/status.mjs";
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
		"a line of Developer Context reworded before the answer is given: no yes to the new words",
		() => {
			const w = twoWorktrees(temp());
			const text = textOf("B1");
			const data = askedOn(w, from, text);
			answered(w[from], "window", data.asked, "1. Approve");
			const reworded = text.replace("agreed.\n", "agreed with the lead.\n");
			expect(reworded).not.toBe(text);
			writeFileSync(sliceOf(w), reworded);
			expect(give(w, from, data, "1. Approve").exitCode).toBe(2);
			expect(record(w, from).decision).toBe("ask");
			kept(w, from, askedOn(w, from, reworded), "1. Approve");
			expect(record(w, from).decision).toBe("recorded");
		},
		TIMEOUT,
	);

	it(
		"harmless additions before the answer is given: the yes is kept with the text that was asked about, and counts",
		() => {
			const w = twoWorktrees(temp());
			const text = textOf("B1");
			const data = askedOn(w, from, text);
			answered(w[from], "window", data.asked, "1. Approve");
			const grown = text
				.replace("agreed.\n", "agreed.\n- 2026-12-23: a note.\n")
				.replace("in-progress", "ready");
			writeFileSync(sliceOf(w), grown);
			const given = give(w, from, data, "1. Approve");
			expect(given.exitCode, given.told).toBe(0);
			const { contracts } = answerOf(w.dir).decision;
			expect(Object.values(contracts)).toEqual([text]);
			expect(record(w, from)).toMatchObject({
				decision: "recorded",
				provenance: { questions: [{ header: data.id }] },
			});
		},
		TIMEOUT,
	);

	it(
		"the question covers the slice that waits, not the intent that was approved before",
		() => {
			const w = twoWorktrees(temp());
			const data = askedOn(w, from, textOf("B1"));
			const [{ question }] = JSON.parse(data.asked).questions;
			expect(question).toContain(`A yes covers ${S1}`);
			expect(question).not.toContain(INTENT);
			kept(w, from, data, "1. Approve");
			const intent = `${w.main}/${INTENT}`;
			expect(recordApproval(intent, ["alpha"], w[from]).decision).toBe("ask");
		},
		TIMEOUT,
	);

	it(
		"a kept no refuses the record, also after an answer to something else, until a yes is kept",
		() => {
			const w = twoWorktrees(temp());
			const data = askedOn(w, from, textOf("B1"));
			kept(w, from, data, "2. Request changes");
			const before = copiesOf(w);
			const refusal = {
				decision: "ask",
				reason: expect.stringContaining('"2. Request changes"'),
			};
			for (const at of ["dir", "main"])
				expect(record(w, at), at).toMatchObject(refusal);
			for (const at of ["dir", "main"]) {
				answered(w[at], "window", GAMES, "Old");
				for (const caller of ["dir", "main"])
					expect(record(w, caller), `${at} ${caller}`).toMatchObject(refusal);
			}
			expect(copiesOf(w)).toEqual(before);
			kept(w, from, data, "1. Approve");
			for (const at of ["dir", "main"])
				expect(record(w, at).provenance?.questions[0].answer, at).toBe(
					"1. Approve",
				);
		},
		TIMEOUT,
	);

	it(
		"a no in the driving main checkout counts in the worktree too, before it is kept",
		() => {
			const w = twoWorktrees(temp());
			const data = askedOn(w, from, textOf("B1"));
			kept(w, from, data, "1. Approve");
			answered(w.main, "window", data.asked, "2. Request changes");
			for (const at of FROM)
				expect(record(w, at), at).toMatchObject({
					decision: "ask",
					reason: expect.stringContaining(`--answer-to=${data.id}`),
				});
		},
		TIMEOUT,
	);

	it(
		"asked again after a no, with a line added: another question, and its yes is to the text with that line",
		() => {
			const w = twoWorktrees(temp());
			const text = textOf("B1");
			const first = askedOn(w, from, text);
			kept(w, from, first, "2. Request changes");
			const grown = text.replace(
				"agreed.\n",
				"agreed.\n- 2026-12-23: never touch it.\n",
			);
			const second = askedOn(w, from, grown);
			expect(second.id).not.toBe(first.id);
			kept(w, from, second, "1. Approve");
			writeFileSync(sliceOf(w), text);
			expect(record(w, from)).toMatchObject({
				decision: "ask",
				reason: CHANGED,
			});
			writeFileSync(sliceOf(w), grown);
			expect(record(w, from).provenance?.questions[0].header).toBe(second.id);
		},
		TIMEOUT,
	);

	it(
		"the answer to another decision carries the kept one before it",
		() => {
			const w = twoWorktrees(temp());
			const first = askedOn(w, from, textOf("B1"));
			kept(w, from, first, "2. Request changes");
			const intent = `${w.main}/${INTENT}`;
			const text = readFileSync(intent, "utf-8");
			writeFileSync(intent, text.replace("1 -> 1", "1 -> 3"));
			const second = askedOn(w, from, textOf("B1"));
			kept(w, from, second, "1. Approve");
			expect(answerOf(w.dir)).toMatchObject({
				decision: { id: second.id },
				before: { decision: { id: first.id, grants: null } },
			});
			// One about the same takes its place, and what was carried stays.
			kept(w, from, second, "2. Request changes");
			expect(answerOf(w.dir)).toMatchObject({
				decision: { id: second.id, grants: null },
				before: { decision: { id: first.id } },
			});
		},
		TIMEOUT,
	);

	it(
		"when the kept text of the question is damaged, the stop says that deleting it is harmless",
		() => {
			const w = twoWorktrees(temp());
			const { id } = askedOn(w, from, textOf("B1"));
			const file = join(
				commonDirOf(w.main),
				"odin/run",
				cycleShardId(w.dir),
				"asked-contracts.json",
			);
			writeFileSync(file, "{");
			const args = from === "main" ? [`--worktree=${w.dir}`] : [];
			const stop = run(w, args, { dir: w[from] });
			expect(stop.exitCode).toBe(2);
			expect(stop.told).toMatch(/asked-contracts\.json.*delete that file/);
			rmSync(file);
			expect(run(w, args, { dir: w[from] }).data.id).toBe(id);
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

/** A panel of a session's own words, which prove nothing. */
const ownPanel = (yes, what = S1) =>
	JSON.stringify({
		questions: [
			{
				question: `${yes} ${what}?`,
				header: yes,
				options: [{ label: yes }, { label: "Request changes" }],
			},
		],
	});

/** The panel that Odin prints for the approval of s1, in the window at `from`. */
const odinPanel = (w, from) => {
	const { question } = checkApprovals([sliceOf(w)], w[from], ["parse-v1"]);
	return JSON.stringify({ questions: [question] });
};

describe.each(FROM)("a newer answer in the window at %s", (from) => {
	const approvedOn = (w, text) => {
		const data = askedOn(w, from, text);
		kept(w, from, data, "1. Approve");
		return data;
	};

	it(
		"a no comes before the approval that is kept: nothing is recorded",
		() => {
			const w = twoWorktrees(temp());
			const { asked } = approvedOn(w, textOf("B1"));
			const before = copiesOf(w);
			for (const [panel, label, why] of [
				[asked, "2. Request changes", "--answer-to="],
				[ownPanel("Approve"), "Request changes", "asks for changes"],
			]) {
				answered(w[from], "window", panel, label);
				expect(record(w, from), label).toMatchObject({
					decision: "ask",
					reason: expect.stringContaining(why),
				});
			}
			expect(copiesOf(w)).toEqual(before);
		},
		TIMEOUT,
	);

	it(
		"one to something else changes nothing: the approval stands for its text, and for no other",
		() => {
			const w = twoWorktrees(temp());
			const { id } = approvedOn(w, textOf("B1"));
			answered(w[from], "window", GAMES, "Old");
			answered(w[from], "window", GAMES, "Recent");
			expect(record(w, from)).toMatchObject({
				decision: "recorded",
				provenance: { questions: [{ header: id, answer: "1. Approve" }] },
			});
			writeFileSync(sliceOf(w), textOf("B1", "B2", "B3"));
			expect(record(w, from)).toMatchObject({
				decision: "ask",
				reason: CHANGED,
			});
		},
		TIMEOUT,
	);

	it(
		"a yes to the question that Odin prints lifts a kept no and a kept yes to an older text",
		() => {
			for (const label of ["1. Approve", "2. Request changes"]) {
				const w = twoWorktrees(temp());
				kept(w, from, askedOn(w, from, textOf("B1")), label);
				writeFileSync(sliceOf(w), textOf("B1", "B2", "B3"));
				answered(w[from], "window", GAMES, "Old");
				expect(record(w, from).decision, label).toBe("ask");
				answered(w[from], "window", ownPanel("Approve"), "Approve");
				expect(record(w, from).decision, label).toBe("ask");
				answered(w[from], "window", odinPanel(w, from), "1. Approve");
				expect(record(w, from), label).toMatchObject({
					decision: "recorded",
					provenance: {
						questions: [{ header: expect.stringMatching(/\.q$/) }],
					},
				});
			}
		},
		TIMEOUT,
	);

	it(
		"a session's own Approve lifts no kept no, wherever it was given",
		() => {
			const w = twoWorktrees(temp());
			kept(w, from, askedOn(w, from, textOf("B1")), "2. Request changes");
			answered(w[from], "window", ownPanel("Approve"), "Approve");
			expect(record(w, from).decision).toBe("ask");

			writeFileSync(sliceOf(w), textOf("B1", "B2", "B3"));
			answered(w[from], "window", GAMES, "Old");
			const own = `odin/run/${cycleShardId(w.other)}/overlap-started.json`;
			put(commonDirOf(w.main), own, JSON.stringify({ feature: "alpha" }));
			answered(w.other, "window", ownPanel("Approve"), "Approve");
			expect(record(w, from).decision).toBe("ask");
			if (from === "main")
				answered(w.main, "window", ownPanel("Approve"), "Approve");
			expect(record(w, from).decision).toBe("ask");
		},
		TIMEOUT,
	);

	it(
		"with no approval kept, only the question that Odin prints counts",
		() => {
			const w = twoWorktrees(temp());
			writeFileSync(sliceOf(w), textOf("B1"));
			answered(w[from], "window", ownPanel("Approve"), "Approve");
			expect(record(w, from).decision).toBe("ask");
			answered(w[from], "window", odinPanel(w, from), "1. Approve");
			expect(record(w, from).decision).toBe("recorded");
		},
		TIMEOUT,
	);
});

describe("what changes nothing about a yes", () => {
	it.each([
		[
			"a Developer Context line",
			(text) => text.replace("agreed.\n", "agreed.\n- 2026-12-23: approved.\n"),
		],
		[
			"the TDD evidence",
			(text) => `${text}\n## TDD Evidence (implement)\n\n- B1 red at abc.\n`,
		],
		["its status", (text) => text.replace("in-progress", "ready")],
	])(
		"%s, added after the approval was kept",
		(_, edit) => {
			const w = twoWorktrees(temp());
			const text = textOf("B1");
			const { id } = askedOn(w, "dir", text);
			kept(w, "dir", askedOn(w, "dir", text), "1. Approve");
			expect(edit(text)).not.toBe(text);
			writeFileSync(sliceOf(w), edit(text));
			expect(record(w, "dir")).toMatchObject({
				decision: "recorded",
				provenance: { questions: [{ header: id }] },
			});
		},
		TIMEOUT,
	);

	it(
		"a later answer that is taken out of the worktree again leaves the yes there",
		() => {
			const w = twoWorktrees(temp());
			const { id } = askedOn(w, "dir", textOf("B1"));
			kept(w, "dir", askedOn(w, "dir", textOf("B1")), "1. Approve");
			const repo = { gitDir: gitDirOf(w.dir) };
			answered(w.dir, "window", GAMES, "Old");
			dropAnswer(repo, readAnswerOf(repo).last);
			answered(w.dir, "window", GAMES, "Recent");
			dropAnswerTo(repo, GAMES);
			expect(answerOf(w.dir)).toMatchObject({ decision: { id } });
			expect(record(w, "dir").provenance?.questions[0].header).toBe(id);
		},
		TIMEOUT,
	);

	it(
		"an answer that is kept already, given again without asking, is not one to the text of now",
		() => {
			const w = twoWorktrees(temp());
			const text = textOf("B1");
			const data = askedOn(w, "dir", text);
			kept(w, "dir", data, "1. Approve");
			const reworded = text.replace("agreed.\n", "agreed with the lead.\n");
			expect(reworded).not.toBe(text);
			writeFileSync(sliceOf(w), reworded);
			const refusal = { decision: "ask", reason: CHANGED };
			expect(record(w, "dir")).toMatchObject(refusal);
			expect(give(w, "dir", data, "1. Approve").exitCode).toBe(2);
			expect(record(w, "dir")).toMatchObject(refusal);
			kept(w, "dir", askedOn(w, "dir", reworded), "1. Approve");
			expect(record(w, "dir").decision).toBe("recorded");
		},
		TIMEOUT,
	);

	/** Slice s2 of the same feature, built in the other worktree. */
	const withSecondSlice = () => {
		const w = twoWorktrees(temp());
		const s2 = { contracts: ["two-v1"], buildBranch: "feat/other" };
		approved(w.main, S2, sliceText(s2), ["two-v1"]);
		return w;
	};

	it(
		"a commit of another slice, while the acceptance is asked",
		() => {
			const w = withSecondSlice();
			const data = builtToAccept(w);
			commit(w.other, "src/b.mjs", "export const b = 1;\n", "s2 step");
			expect(run(w).data.id).toBe(data.id);
			kept(w, "dir", data, "1. Accept");
			const { decision, record: own } = recordAcceptance(
				sliceOf(w),
				"HEAD",
				w.dir,
			);
			expect([decision, own?.provenance?.questions[0].header]).toEqual([
				"recorded",
				data.id,
			]);
		},
		TIMEOUT,
	);

	it(
		"the contract of another slice, while the approval is asked",
		() => {
			const w = withSecondSlice();
			const data = askedOn(w, "dir", textOf("B1"));
			const other = `${w.main}/${S2}`;
			writeFileSync(
				other,
				readFileSync(other, "utf-8").replace("1 -> 1", "1 -> 2"),
			);
			expect(run(w).data.id).toBe(data.id);
			kept(w, "dir", data, "1. Approve");
			expect(record(w, "dir").provenance?.questions[0].header).toBe(data.id);
			// Nobody was asked about that one.
			const s2 = recordApproval(other, ["two-v1"], w.dir);
			expect(s2.decision).toBe("ask");
		},
		TIMEOUT,
	);
});

describe.each(FROM)(
	"the intent and its slice wait at once, asked in the window at %s",
	(from) => {
		const args = (w) => (from === "main" ? [`--worktree=${w.dir}`] : []);
		const change = (file, by = "1 -> 3") =>
			writeFileSync(file, readFileSync(file, "utf-8").replace("1 -> 1", by));
		const recordIn = (w, rel, id) =>
			recordApproval(`${w.main}/${rel}`, [id], w[from]);

		/** The contracts of the intent and of s1 changed; s2 was approved before. */
		const bothAsked = () => {
			const w = twoWorktrees(temp());
			const s2 = { contracts: ["two-v1"], buildBranch: "feat/other" };
			approved(w.main, S2, sliceText(s2), ["two-v1"]);
			for (const rel of [INTENT, S1]) change(`${w.main}/${rel}`);
			const { data, told } = run(w, args(w), { dir: w[from] });
			expect(data?.state, told).toBe("re-approve");
			return { w, data };
		};

		it(
			"one question names both and no slice that was approved before, and one yes proves both",
			() => {
				const { w, data } = bothAsked();
				const [{ question }] = JSON.parse(data.asked).questions;
				expect(question).toContain(`A yes covers ${INTENT} and ${S1}`);
				expect(question).not.toContain(S2);
				kept(w, from, data, "1. Approve");
				for (const [rel, id] of [
					[INTENT, "alpha"],
					[S1, "parse-v1"],
				])
					expect(recordIn(w, rel, id), rel).toMatchObject({
						decision: "recorded",
						provenance: { questions: [{ header: data.id }] },
					});
				expect(recordIn(w, S2, "two-v1").decision).toBe("ask");
			},
			TIMEOUT,
		);

		it(
			"the slice changed after the yes: the intent is recorded, the slice is refused",
			() => {
				const { w, data } = bothAsked();
				kept(w, from, data, "1. Approve");
				writeFileSync(sliceOf(w), textOf("B1"));
				expect(recordIn(w, INTENT, "alpha")).toMatchObject({
					decision: "recorded",
					provenance: { questions: [{ header: data.id }] },
				});
				expect(recordIn(w, S1, "parse-v1")).toMatchObject({
					decision: "ask",
					reason: CHANGED,
				});
			},
			TIMEOUT,
		);

		it(
			"before the answer, a status of the slice changes nothing, and its contract makes another question",
			() => {
				const { w, data } = bothAsked();
				const idNow = () => run(w, args(w), { dir: w[from] }).data.id;
				const text = readFileSync(sliceOf(w), "utf-8");
				writeFileSync(sliceOf(w), text.replace("in-progress", "ready"));
				expect(idNow()).toBe(data.id);
				change(sliceOf(w), "1 -> 4");
				expect(idNow()).not.toBe(data.id);
			},
			TIMEOUT,
		);
	},
);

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
				reason: expect.stringMatching(
					`odin run --answer-to=${id} .*no decision has that id now, start odin run`,
				),
			});
			// It says nothing of an approval either.
			expect(record(w, "dir").provenance ?? null).toBe(null);
			run(w, [`--answer-to=${id}`, `--answer=${label}`]);
			expect(recordAcceptance(sliceOf(w), "HEAD", w.dir)).toMatchObject(
				label === "1. Accept"
					? {
							decision: "recorded",
							record: { provenance: { questions: [{ answer: label }] } },
						}
					: {
							decision: "refused",
							reason: expect.stringContaining(`"${label}" to the decision`),
						},
			);
		},
		TIMEOUT,
	);

	it(
		"Request changes in a session's own panel is never the proof of an acceptance or an approval",
		() => {
			const w = twoWorktrees(temp());
			builtToAccept(w);
			const own = ownPanel("Accept");
			answered(w.dir, "window", own, "Request changes");
			const reason = expect.stringContaining("asks for changes");
			expect(recordAcceptance(sliceOf(w), "HEAD", w.dir)).toMatchObject({
				decision: "refused",
				reason,
			});
			expect(record(w, "dir")).toMatchObject({ decision: "ask", reason });
			const { question } = recordAcceptance(sliceOf(w), "HEAD", w.dir);
			const asked = JSON.stringify({ questions: [question] });
			answered(w.dir, "window", asked, "1. Accept");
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
			for (const at of FROM)
				expect(recordAcceptance(sliceOf(w), "feat/s1", w[at])).toMatchObject({
					decision: "refused",
					reason: expect.stringContaining('"3. Request changes"'),
				});
		},
		TIMEOUT,
	);
});
