// tests/map-board-prose.test.mjs — W3c Slice 4a prose: the `odin map check` / `odin
// board` paragraph in skills/_shared/candidate-workflow.md, verbatim (byte for byte) as a
// blank-line-separated block right after the S2 `odin decide` paragraph, immediately
// before `## Intent And Brief`.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel) =>
	readFileSync(new URL(`../${rel}`, import.meta.url), "utf-8").replace(
		/\r\n/g,
		"\n",
	);

const MAP_AND_BOARD =
	"`odin map check [<effort>]` validates tracked Wayfinder effort maps at `docs/maps/<effort>.md` (or every `docs/maps/*.md` when `<effort>` is omitted). Each map holds prose plus exactly one fenced ```` ```odin-map ```` JSON block (`schema_version: 1`, `effort` matching the filename, `title`, ISO `updated`, and `items` with `id`, `title`, `kind: epic|slice|task`, `status: todo|doing|review|blocked|done`, `depends_on`, and optional `ref`, `issue`, and `owner: human|lead|worker`). It is a judging command: exit 2 (`broken`) flags missing, duplicate, or unterminated blocks, invalid JSON or schema violations, unknown keys, duplicate ids or issue numbers, dependency cycles (named), missing or repo-escaping `ref` paths, or an unreadable `docs/maps/` folder; exit 0 with `uncertain` flags any `done` item that depends on a non-`done` item; exit 0 with `acceptable` means every checked map is valid. With no `<effort>`, a Markdown file there without an `odin-map` block (a README) is no map: it is skipped and named in the diagnostics. One that may be a damaged map (empty, saved as UTF-16, holding the keys of a map item, or ending inside a code block) also makes `odin map check` `uncertain` and leaves `odin overlap` `unknown`, never `clear`; an example inside a closed `markdown` or `md` block does not count. `odin board [--map <effort>] [--text]` composes every worktree's plain `odin status`, the selected map, and per-worktree branch commits (`<base>..HEAD` via `git --no-optional-locks log`, or `null` with a diagnostic when no base ref exists, never borrowing `main`'s commits) deterministically inside a contract-1 JSON envelope (`data.board`, `data.lines`, `data.text`), never inventing fields and never overriding hand-set map statuses (slice or worktree disagreements surface as drift notes). With 0 maps it renders the feature and slice view, with 1 map it picks that map automatically, and with more than 1 map and no `--map` it lists them without guessing. When a map has linked GitHub `issue` numbers, it reads `.odin/maps/<effort>.snapshot.json` offline (`snapshot from <time>`), or notes `run odin map sync <effort>` when absent.";

const DECIDE_END =
	"`odin packet --mode scout` never reads `.odin/decisions/log/` so mechanism scouts stay unanchored.";

const BOARD_HTML =
	"By default `odin board` writes a self-contained, zero-JS, CSP-locked HTML board (`default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:`, one `<details>` fold, `color-scheme: light`) to `.odin/board.html` on explicit runs only; `--stdout` returns the HTML without fonts and picture in `data.html` (for inline T3 `html_render`), writing nothing, `--text` skips writing the file and returns plain text only, and `--open` opens `.odin/board.html` in the default browser (`--open`, `--stdout`, and `--text` are mutually exclusive, exit 2).";

describe("W3c Slice 4a prose, verbatim at its anchor", () => {
	it("odin-commands.md ends Diagnostics with odin decide, and maps-and-guidance.md starts Wayfinder with map/board", () => {
		const commands = read("skills/_shared/odin-commands.md");
		expect(commands).toContain(`${DECIDE_END}\n\n## odin Problems`);
		const maps = read("skills/_shared/maps-and-guidance.md");
		expect(maps).toContain(`## Wayfinder Maps And Board\n\n${MAP_AND_BOARD}`);
		expect(maps.split(MAP_AND_BOARD)).toHaveLength(2);
	});

	it("the key rules are stated: judging exits, no guessing, drift never overrides, the offline snapshot", () => {
		for (const rule of [
			"It is a judging command: exit 2 (`broken`)",
			"dependency cycles (named)",
			"exit 0 with `uncertain` flags any `done` item that depends on a non-`done` item",
			"never inventing fields and never overriding hand-set map statuses",
			"with more than 1 map and no `--map` it lists them without guessing",
			"`.odin/maps/<effort>.snapshot.json` offline (`snapshot from <time>`)",
			"`run odin map sync <effort>` when absent",
			"per-worktree branch commits (`<base>..HEAD` via `git --no-optional-locks log`, or `null` with a diagnostic when no base ref exists, never borrowing `main`'s commits)",
		])
			expect(MAP_AND_BOARD).toContain(rule);
		expect(MAP_AND_BOARD).not.toContain("—");
	});
});

describe("W3c Slice 4b prose, verbatim at its anchor", () => {
	it("maps-and-guidance.md: the HTML sentence ends the S4a map/board paragraph, one space after it (the S4c paragraph follows, map-github-prose.test.mjs)", () => {
		const text = read("skills/_shared/maps-and-guidance.md");
		expect(text).toContain(
			`## Wayfinder Maps And Board\n\n${MAP_AND_BOARD} ${BOARD_HTML}\n\n\`odin map sync <effort>\` is read-only`,
		);
		expect(text.split(BOARD_HTML)).toHaveLength(2);
	});

	it("the key rules are stated: zero JS, the CSP, the file, the three exclusive flags", () => {
		for (const rule of [
			"zero-JS, CSP-locked HTML board (`default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:`",
			"`color-scheme: light`",
			"to `.odin/board.html` on explicit runs only",
			"`--stdout` returns the HTML without fonts and picture in `data.html`",
			"`--text` skips writing the file and returns plain text only",
			"`--open` opens `.odin/board.html` in the default browser",
			"(`--open`, `--stdout`, and `--text` are mutually exclusive, exit 2)",
		])
			expect(BOARD_HTML).toContain(rule);
		expect(BOARD_HTML).not.toContain("—");
	});
});
