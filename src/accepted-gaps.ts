// accepted-gaps.ts: the proofs that an accepted slice stands without, for `odin status`,
// `odin next` once the slices are done and the Evidence Card: how many and which.
//   - Only the acceptance records say it. No accepted slice is judged again: that takes
//     seconds for each in a long history, and the developer accepted it.
//   - `unproven` in a record names the proofs and the reason, and `proofs_checked` means
//     that no other one is missing. A record without that flag is of a slice accepted again
//     after a fix round, of which alone the proofs were asked, or from before the flag: the
//     records before it are read too, the newest first, until one has it.
//   - When no record says anything, neither does this.
// It is told and never asked again. The reason is written text, which the card, being
// public, leaves out: it has the names of the proofs alone.
//
// Importable: bothGaps, unprovenText, acceptedGaps, acceptedLine, cardLine.

import { join } from "node:path";
import {
	type AcceptanceRecord,
	acceptancesOf,
	type Unproven,
} from "../skills/_shared/acceptance.mjs";
import { type FeatureView, stoodCommit } from "./status-artifacts.ts";
import type { StatusRead } from "./status-read.ts";

/** The proofs that the accepted slice `id` stands without. */
type Gap = Unproven & { readonly id: string };

const counted = (n: number): string => `${n} proof${n === 1 ? "" : "s"}`;

/** All that is missing: what an earlier acceptance lacked, and what a later one does. */
export const bothGaps = (earlier: Unproven, later: Unproven): Unproven => ({
	proofs: [...new Set([...earlier.proofs, ...later.proofs])],
	reason: [...new Set([earlier.reason, later.reason])].join("; "),
});

/** What `records`, the newest first, say is missing (see the header). An older gap that a
    later record took over (accept.ts) is in there already. */
const gapIn = (records: readonly AcceptanceRecord[]): Unproven | undefined => {
	let gap: Unproven | undefined;
	for (const { unproven, proofs_checked: isChecked } of records) {
		const isNew = unproven?.proofs.some((name) => !gap?.proofs.includes(name));
		if (unproven !== undefined && isNew)
			gap = gap === undefined ? unproven : bothGaps(unproven, gap);
		if (isChecked === true) break;
	}
	return gap;
};

/** What each accepted slice of `feature`, as `read` shows it, stands without. */
export const acceptedGaps = (
	{ home }: StatusRead,
	feature: FeatureView | null | undefined,
): readonly Gap[] =>
	(feature?.slices ?? []).flatMap((slice) => {
		if (stoodCommit(slice) === null) return [];
		const gap = gapIn(acceptancesOf(join(home, slice.file)).all);
		return gap === undefined ? [] : [{ id: slice.id, ...gap }];
	});

/** A gap in words. */
export const unprovenText = ({ proofs, reason }: Unproven): string =>
	`without proof of ${proofs.join(", ")}: ${reason} (${counted(proofs.length)})`;

/** A gap as `odin next` shows it. */
export const acceptedLine = ({ id, ...gap }: Gap): string =>
	`accepted: ${id} ${unprovenText(gap)}`;

/** A gap as the public card shows it. A name is code there, so that nothing in it is
    markup or a mention. */
export const cardLine = ({ id, proofs }: Gap): string =>
	`accepted: ${id} without ${counted(proofs.length)}: ${proofs.map((name) => `\`${name.replaceAll("`", "'")}\``).join(", ")}`;
