// slice-order.mjs: which slices of a feature come before the slice under preflight, so
// their approved tests are kept (earlier-proofs.mjs judges the tests).
//
// A slice file beside `slices/NN-*.md` comes before it when either holds:
//   - its number is lower (MM < NN; MM <= NN in a deep-review fix round, `--slice fix<N>`,
//     so the owning slice's own tests are kept);
//   - the developer accepted it (acceptance.mjs) at a commit that is --base or an ancestor
//     of it: a slice inserted later, with a lower number, is built on top of it. Any of
//     its records counts: accepted again after a fix, it still came first.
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
// Three cases own nothing and say so in a diagnostic, never in silence:
//   - a lower slice that shows no sign of being built: no acceptance record, no line in
//     its TDD Evidence, no preflight log;
//   - a higher slice accepted only at commits --base does not hold;
//   - a higher slice that shows such a sign but has no acceptance record.
// Any file that is no slice is a flat brief: one diagnostic, nothing owned.
//
// A slice accepted at a commit the candidate holds and --base does not was built inside
// the checked range (`later`): an old preflight run again through a newer commit reads its
// lines about earlier tests (proof-acks.mjs, later-slices.mjs).
//
// Importable: earlierSlices, evidenceSection, once, sliceNames.

import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { acceptancesOf, hasPreflightLog, isAncestor } from "./acceptance.mjs";
import { inspectApproval } from "./approval.mjs";

const SLICE_NAME = /^(\d+)-(.*)\.md$/;
const FIX_ROUND = /^fix\d+$/;

/** The names a written line may use for the contract `id` of the slice file at `path`: the
    id, the file name, and the file name after its number. */
export const sliceNames = (id, path) => {
	const stem = basename(path, ".md");
	return [id, stem, stem.replace(/^\d+-/, "")];
};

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
	none: ({ shown, commits }) =>
		commits.length === 0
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
	const isAccepted = s.commits.length > 0;
	if (!judged.owner || isAccepted) return judged;
	if (s.path === artifact || showsBuild(s.path)) return judged;
	return {
		diagnostic: `earlier slice ${s.shown} is not built or accepted yet: its tests are not guarded`,
	};
};

/** The slice `s` with no lower number: an owner when --base holds a commit it was accepted
    at. */
const byAcceptance = (s, root, base) => {
	const [latest] = s.commits;
	if (latest === undefined)
		return showsBuild(s.path)
			? {
					diagnostic: `slice ${s.shown} is built but not accepted yet: its tests are not guarded`,
				}
			: {};
	if (s.commits.some((commit) => isAncestor(root, commit, base)))
		return ownership(s);
	return {
		diagnostic: `slice ${s.shown} was accepted at ${latest.slice(0, 7)}, which is not in the history of --base: its tests are not guarded`,
	};
};

/** The slice files of `dir` by number, each with the commits it was accepted at, the
    latest first; throws when a record is broken. */
const slicesIn = (dir, root) =>
	readdirSync(dir)
		.map((name) => ({ path: join(dir, name), m: SLICE_NAME.exec(name) }))
		.filter(({ m }) => m)
		.map(({ path, m }) => {
			const shown = relative(root, path).replaceAll("\\", "/");
			try {
				const commits = acceptancesOf(path).all.map((r) => r.commit);
				return { path, shown, number: Number(m[1]), commits };
			} catch (error) {
				throw new Error(`slice ${shown}: ${error.message}`);
			}
		})
		.sort((a, b) => a.number - b.number);

/** `make`, called on first use only, its value kept. */
export const once = (make) => {
	let value;
	let made = false;
	return () => {
		if (!made) [value, made] = [make(), true];
		return value;
	};
};

/** The slices other than `artifact` accepted at a commit `candidate` holds and `base` does
    not. */
const acceptedBetween = (slices, { artifact, root, base, candidate }) =>
	slices.filter(
		(s) =>
			s.path !== artifact &&
			s.commits.some(
				(commit) =>
					isAncestor(root, commit, candidate) &&
					!isAncestor(root, commit, base),
			),
	);

/** The slice files that come before `artifact` and own proofs: `{ owners: [path],
    diagnostics, files, later }`. `slice` is the preflight's --slice, `base` and
    `candidate` its commits. `files` is every slice file of the feature, and `later()` the
    slices built between the two commits (see the header), each `{ path, shown }`, read on
    first use: only an altered test needs them. */
export const earlierSlices = ({ artifact, slice, root, base, candidate }) => {
	const current = SLICE_NAME.exec(basename(artifact));
	if (!current || basename(dirname(artifact)) !== "slices")
		return {
			owners: [],
			diagnostics: [
				"earlier proofs: no feature slices (not a slices/NN-*.md file)",
			],
			files: [],
			later: () => [],
		};
	const limit = Number(current[1]) + (FIX_ROUND.test(slice) ? 1 : 0);
	const slices = slicesIn(dirname(artifact), root);
	const judged = slices.map((s) => {
		if (s.number < limit) return byNumber(s, artifact);
		return s.path === artifact ? {} : byAcceptance(s, root, base);
	});
	return {
		owners: judged.filter((j) => j.owner).map((j) => j.owner),
		diagnostics: judged.filter((j) => j.diagnostic).map((j) => j.diagnostic),
		files: slices.map((s) => s.path),
		later: once(() =>
			acceptedBetween(slices, { artifact, root, base, candidate }),
		),
	};
};
