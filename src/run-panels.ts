// run-panels.ts: the panels (AskUserQuestion) of `odin run` that a window left open. The
// cycle hook keeps a marker of every panel until it is answered or its session's turn ends
// (skills/_shared/asks.mjs), so a window that was closed leaves one for good, and `odin
// next` then says `question-open` in that worktree. For most questions that is right:
// nothing tells whether they still wait. `odin run` knows more about its own:
//   a decision or an overlap question has an id as its header, and is asked again under
//   that id for as long as it is owed. So its marker never hides what the worktree owes
//   (isOwnPanel). Not counting it answers nothing: only a kept answer does;
//   once a decision is answered (dropIdPanels), a feature started (dropOverlapPanels), or
//   a session got the answer to its question (dropAskedPanels), every panel that shows it
//   is over.
// Any other question, and a marker from before it said what was asked, stops the run.
//
// Importable: isDecisionId, isOwnPanel, dropIdPanels, dropOverlapPanels, dropAskedPanels.

import { rmSync } from "node:fs";
import { type OpenAsk, openAsks } from "../skills/_shared/asks.mjs";
import { isOverlapId } from "../skills/_shared/overlap-answers.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { isAnswerTo } from "./run-answer.ts";
import type { Repo } from "./status-git.ts";

const DECISION_ID = /^[0-9a-f]{8}\.d$/;

export const isDecisionId = (text: string): boolean => DECISION_ID.test(text);

/** Whether all that the panel asks is a decision or an overlap question of `odin run`. */
export const isOwnPanel = ({ questions }: OpenAsk): boolean =>
	questions.length > 0 &&
	questions.every(
		({ header }) =>
			header !== null && (isDecisionId(header) || isOverlapId(header)),
	);

/** Removes the markers in the worktree of `repo` of the panels that are `over`. One that
    cannot be removed stays, and `odin next` goes on naming it. */
const dropPanels = (repo: Repo, over: (ask: OpenAsk) => boolean): void => {
	const { asks } = openAsks({
		worktree: realPosix(repo.root),
		branch: repo.facts.branch,
		commonDir: repo.commonDir,
	});
	for (const { marker } of asks.filter(over)) {
		try {
			rmSync(marker, { force: true });
		} catch {
			// It only says that a question may be open: the answer is kept all the same.
		}
	}
};

/** Removes the panels in `repo`'s worktree that ask only the question `id`. */
export const dropIdPanels = (repo: Repo, id: string): void =>
	dropPanels(
		repo,
		(ask) =>
			isOwnPanel(ask) && ask.questions.every(({ header }) => header === id),
	);

/** Removes the panels in `repo`'s worktree that ask whether its feature may start beside
    others, once it started. */
export const dropOverlapPanels = (repo: Repo): void =>
	dropPanels(
		repo,
		({ questions }) =>
			questions.length > 0 &&
			questions.every(({ header }) => isOverlapId(header)),
	);

/** Removes the panels in `repo`'s worktree that show the questions `asked` of a session. */
export const dropAskedPanels = (repo: Repo, asked: string): void =>
	dropPanels(repo, ({ questions }) => isAnswerTo(questions, asked));
