// board.ts — `odin board [--map <effort>] [--text | --stdout | --open]` (W3c S4a M3,
// S4b): always one contract-1 envelope, `data = { mode, board, lines, text, path, html }`,
// an action command (no verdict). Which view:
//   no map under `docs/maps/`   `features`: the feature and slice view of the status
//                               pipeline (board-read.ts);
//   one map                     `map`: that map, picked by itself;
//   several, no `--map`         `map-list`: every map listed, never a guess;
//   `--map <effort>`            `map`: that map; a missing or broken one is a broken
//                               call (exit 2), and so is a lone map that is broken.
// An unlistable `docs/maps/` is broken, never "no maps", and a file there that is no map
// is a diagnostic when no map is named. Where it goes:
//   default    the HTML page (board-html.ts) written to `.odin/board.html` under the
//              home of `.odin/` (board-write.ts), its path in `data.path`;
//   --stdout   nothing written, the page in `data.html` without its fonts and picture;
//   --open     written as by default, then opened by the opener (injectable:
//              boardCommandWith; the default is the platform's);
//   --text     nothing written, the plain lines in `data.text`.
// The last three are mutually exclusive: more than one is a broken call (exit 2),
// refused before anything is read or written. Before any output the board's reasons
// and diagnostics are redacted (board-redact.ts: the repository root to `.`, the home
// folder to `~`), so the page, `--text` and `data` show the same shareable strings.

import { homedir } from "node:os";
import { parseCall, requirePositionals } from "./args.ts";
import { type BoardView, renderBoardHtml } from "./board-html.ts";
import { linesOf } from "./board-lines.ts";
import { plansOf } from "./board-plans.ts";
import {
	type BoardInput,
	featuresBoard,
	listBoard,
	mapBoard,
	rowsOf,
} from "./board-read.ts";
import { pathRedactor, redactView } from "./board-redact.ts";
import { BOARD_DATA_SCHEMA } from "./board-schema.ts";
import { type Opener, platformOpen, writeBoardFile } from "./board-write.ts";
import { type Command, type CommandResult, UsageError } from "./contract.ts";
import { requireEffort } from "./map.ts";
import { listEfforts, readMap } from "./map-read.ts";
import { fleetOf } from "./status-fleet.ts";
import { readStatus } from "./status-read.ts";

const USAGE = "odin board [--map <effort>] [--text | --stdout | --open]";

type View = BoardView & { readonly summary: string };

const inputOf = (cwd: string): BoardInput => {
	const self = readStatus(cwd);
	return {
		self,
		fleet: fleetOf(cwd),
		roots: { root: self.repo.root, home: self.home },
	};
};

/** The map view of `effort`, or the broken result when its map is missing or broken. */
const mapView = (
	input: BoardInput,
	effort: string,
	diagnostics: string[],
): View | CommandResult => {
	const read = readMap(input.roots, effort);
	if (read.map === null)
		return {
			status: "broken",
			summary: `board: map ${effort} is broken`,
			diagnostics: read.problems,
		};
	diagnostics.push(...read.notes);
	const board = mapBoard(
		input,
		{ ...read, map: read.map },
		rowsOf(input, diagnostics),
		diagnostics,
	);
	return {
		mode: "map",
		board,
		plans: plansOf(input),
		summary: `board: map ${effort}, ${board.items.length} item(s), ${board.drift.length} drift note(s)`,
	};
};

const viewOf = (
	input: BoardInput,
	wanted: string | undefined,
	diagnostics: string[],
): View | CommandResult => {
	const { efforts, skipped } = listEfforts(input.roots.root);
	const [only] = efforts;
	if (wanted !== undefined) return mapView(input, wanted, diagnostics);
	const notes = skipped.map((s) => s.note);
	diagnostics.push(...notes);
	if (only !== undefined && efforts.length === 1) {
		const view = mapView(input, only, diagnostics);
		return "status" in view
			? { ...view, diagnostics: [...(view.diagnostics ?? []), ...notes] }
			: view;
	}
	const rows = rowsOf(input, diagnostics);
	if (only === undefined) {
		const board = featuresBoard(input, rows);
		return {
			mode: "features",
			board,
			plans: plansOf(input),
			summary: `board: features, ${rows.length} worktree(s)`,
		};
	}
	const board = listBoard(input, efforts, rows, diagnostics);
	return {
		mode: "map-list",
		board,
		plans: plansOf(input),
		summary: `board: ${efforts.length} maps; pick one with --map <effort>`,
	};
};

const OUTPUTS = ["text", "stdout", "open"] as const;
type Output = (typeof OUTPUTS)[number] | "file";

/** The one output asked for (`file` by default); a UsageError for more than one. */
const outputOf = (values: { readonly [flag: string]: unknown }): Output => {
	const asked = OUTPUTS.filter((flag) => values[flag] === true);
	if (asked.length > 1)
		throw new UsageError(
			`${asked.map((f) => `--${f}`).join(", ")}: --text, --stdout and --open are mutually exclusive`,
		);
	return asked[0] ?? "file";
};

type Delivered = {
	readonly text: string | null;
	readonly path: string | null;
	readonly html: string | null;
};

/** Where the page goes for `output`: the text, the HTML, or the written (and opened) file. */
const deliver = (
	view: BoardView,
	output: Output,
	home: string,
	{ open, now }: { readonly open: Opener; readonly now: number },
): Delivered => {
	if (output === "text")
		return { text: linesOf(view).join("\n"), path: null, html: null };
	const html = renderBoardHtml(view, now, { inline: output === "stdout" });
	if (output === "stdout") return { text: null, path: null, html };
	const path = writeBoardFile(home, html);
	if (output === "open") {
		try {
			open(path);
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			throw new Error(`board: wrote ${path} but could not open it: ${why}`);
		}
	}
	return { text: null, path, html: null };
};

export const BOARD_OPTIONS = {
	map: { type: "string" },
	text: { type: "boolean" },
	stdout: { type: "boolean" },
	open: { type: "boolean" },
} as const;

/** What `odin board` reaches outside the repository: the opener, the home folder its
    reasons are redacted against and the clock (tests inject them). */
type BoardHost = {
	readonly open: Opener;
	readonly homeDir?: string;
	readonly clock?: () => number;
};

/** `odin board` with `open` as its opener (tests inject a fake one). */
export const boardCommandWith = ({
	open,
	homeDir = homedir(),
	clock = Date.now,
}: BoardHost): Command => ({
	name: "board",
	summary:
		"Show the work as a board: the effort map (or the features) with every worktree, its last commits and drift between map and work, as an HTML page at .odin/board.html (or --stdout, --open, --text).",
	usage: USAGE,
	judges: false,
	dataSchema: BOARD_DATA_SCHEMA,
	run: (args, { cwd }): CommandResult => {
		const { values, positionals } = parseCall(args, BOARD_OPTIONS);
		requirePositionals(positionals, 0, "nothing");
		const output = outputOf(values);
		const wanted =
			values.map === undefined ? undefined : requireEffort(values.map);
		const input = inputOf(cwd);
		const diagnostics = [...input.fleet.diagnostics];
		const view = viewOf(input, wanted, diagnostics);
		if ("status" in view) return view;
		const redact = pathRedactor({ root: input.roots.root, home: homeDir });
		const shown = redactView(view, redact);
		const delivered = deliver(shown, output, input.roots.home, {
			open,
			now: clock(),
		});
		return {
			status: "ok",
			exitCode: 0,
			summary:
				delivered.path === null
					? view.summary
					: `${view.summary}; wrote ${delivered.path}`,
			data: {
				mode: shown.mode,
				board: shown.board,
				lines: linesOf(shown),
				...delivered,
			},
			diagnostics: [...new Set(diagnostics.map(redact))],
		};
	},
});

export const boardCommand: Command = boardCommandWith({ open: platformOpen });
