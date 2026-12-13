// slice-order.mjs: which slices of a feature come before the slice under preflight, so
// their approved tests are kept (earlier-proofs.mjs judges the tests).
//
// A slice file beside `slices/NN-*.md` comes before it when either holds:
//   - its number is lower (MM < NN; MM <= NN in a deep-review fix round, `--slice fix<N>`,
//     so the owning slice's own tests are kept);
//   - the developer accepted it (acceptance.mjs) at a commit that is --base or an ancestor
//     of it: a slice inserted later, with a lower number, is built on top of it.
// Either is enough on purpose: a rebase or a squash loses the accepted commit, and the
// fast lane records no acceptance before the combined one, but the number still counts.
// Except in a fix round, a slice never comes before itself.
//
// An earlier slice owns its tests when its approval (approval.mjs inspectApproval)
// `matches` or is `append-only`. `reopens` is a diagnostic. With no approval (`none`) a
// lower number owns nothing, in silence, and an accepted slice is a diagnostic. An
// approval that cannot be told (`unknown`), a tampered copy, or a broken acceptance
// record of any slice of the feature throws: the preflight is broken.
//
// Two cases own nothing and say so in a diagnostic, never in silence:
//   - a lower slice that shows no sign of being built: no acceptance record, no line in
//     its TDD Evidence, no preflight log;
//   - a higher slice accepted at a commit --base does not hold.
// Any file that is no slice is a flat brief: one diagnostic, nothing owned.
//
// Importable: earlierSlices, evidenceSection, SLICE_NAME.

import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import {
	hasPreflightLog,
	isAncestor,
	latestAcceptance,
} from "./acceptance.mjs";
import { inspectApproval } from "./approval.mjs";

export const SLICE_NAME = /^(\d+)-(.*)\.md$/;
const FIX_ROUND = /^fix\d+$/;

/** The lines of the `## TDD Evidence (implement)` section of `text`. */
export const evidenceSection = (text) => {
	const lines = text.split(/\r?\n/);
	const at = lines.findIndex((l) =>
		/^##\s+TDD Evidence \(implement\)\s*$/.test(l),
	);
	if (at < 0) return [];
	const end = lines.findIndex((l, i) => i > at && /^#{1,2}\s/.test(l));
	return lines.slice(at + 1, end < 0 ? lines.length : end);
};

/** True when the slice file at `path` keeps evidence of a build (implement writes both). */
const showsBuild = (path) =>
	evidenceSection(readFileSync(path, "utf-8")).some((l) => l.trim() !== "") ||
	hasPreflightLog(path);

// What each approval state makes of an earlier slice; `unknown` throws.
const OWNERSHIP = {
	matches: ({ path }) => ({ owner: path }),
	"append-only": ({ path }) => ({ owner: path }),
	reopens: ({ shown }) => ({
		diagnostic: `earlier slice ${shown} skipped (reopens)`,
	}),
	none: ({ shown, record }) =>
		record === null
			? {}
			: {
					diagnostic: `earlier slice ${shown} skipped (accepted, but its contract has no approval)`,
				},
};

/** Whether the approval of the earlier slice `s` lets it own proofs: `{ owner: path }`,
    `{ diagnostic }` or `{}` (see the header); throws when it cannot be told. */
const ownership = (s) => {
	const { state, reason } = inspectApproval(s.path);
	const judge = OWNERSHIP[state];
	if (!judge) throw new Error(`earlier slice ${s.shown}: ${reason}`);
	return judge(s);
};

/** The slice `s` with a lower number: an owner unless nothing shows it was built. */
const byNumber = (s, artifact) => {
	const judged = ownership(s);
	const isAccepted = s.record !== null;
	if (!judged.owner || isAccepted) return judged;
	if (s.path === artifact || showsBuild(s.path)) return judged;
	return {
		diagnostic: `earlier slice ${s.shown} is not built or accepted yet: its tests are not guarded`,
	};
};

/** The slice `s` with no lower number: an owner when --base holds its accepted commit. */
const byAcceptance = (s, root, base) => {
	if (s.record === null) return {};
	if (isAncestor(root, s.record.commit, base)) return ownership(s);
	return {
		diagnostic: `slice ${s.shown} was accepted at ${s.record.commit.slice(0, 7)}, which is not in the history of --base: its tests are not guarded`,
	};
};

/** The slice files of `dir` by number, each with its acceptance record (null for none);
    throws when one is broken. */
const slicesIn = (dir, root) =>
	readdirSync(dir)
		.map((name) => ({ path: join(dir, name), m: SLICE_NAME.exec(name) }))
		.filter(({ m }) => m)
		.map(({ path, m }) => {
			const shown = relative(root, path).replaceAll("\\", "/");
			try {
				const record = latestAcceptance(path);
				return { path, shown, number: Number(m[1]), record };
			} catch (error) {
				throw new Error(`slice ${shown}: ${error.message}`);
			}
		})
		.sort((a, b) => a.number - b.number);

/** The slice files that come before `artifact` and own proofs: `{ owners: [path],
    diagnostics }`. `slice` is the preflight's --slice, `base` its base commit. */
export const earlierSlices = ({ artifact, slice, root, base }) => {
	const current = SLICE_NAME.exec(basename(artifact));
	if (!current || basename(dirname(artifact)) !== "slices")
		return {
			owners: [],
			diagnostics: [
				"earlier proofs: no feature slices (not a slices/NN-*.md file)",
			],
		};
	const limit = Number(current[1]) + (FIX_ROUND.test(slice) ? 1 : 0);
	const judged = slicesIn(dirname(artifact), root).map((s) => {
		if (s.number < limit) return byNumber(s, artifact);
		return s.path === artifact ? {} : byAcceptance(s, root, base);
	});
	return {
		owners: judged.filter((j) => j.owner).map((j) => j.owner),
		diagnostics: judged.filter((j) => j.diagnostic).map((j) => j.diagnostic),
	};
};
