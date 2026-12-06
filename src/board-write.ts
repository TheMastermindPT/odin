// board-write.ts — where `odin board` puts its HTML page (W3c S4b) and how it opens it.
//   write  `<home>/.odin/board.html`, home being the home of `.odin/` (status-home.ts:
//          the main checkout for a linked worktree). Contained the way evidence-out.ts
//          judges `--out`: the canonical `.odin/` (real-path.mjs realPosix, links and
//          8.3 names resolved) must lie strictly under the canonical home, so a `.odin/`
//          that leads outside through a link is refused, and so is a dangling one.
//          Atomic: the page goes to a unique temp file beside it, renamed over the old
//          one, so a reader never sees half a page and a `board.html` that is a link is
//          replaced, never written through (both odin-dir.ts's).
//   open   the platform's opener (rundll32 on Windows, `open` on macOS, `xdg-open`
//          elsewhere), injectable so a test never starts a browser. A failure is thrown,
//          never swallowed.

import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { odinDirOf, replaceFile } from "./odin-dir.ts";

export type Opener = (path: string) => void;

/** Writes `html` to `<home>/.odin/board.html` atomically; returns its canonical path. */
export const writeBoardFile = (home: string, html: string): string => {
	const dir = odinDirOf(home, "board", "board.html");
	mkdirSync(dir, { recursive: true });
	const target = `${dir}/board.html`;
	replaceFile(target, html);
	return target;
};

const OPENERS: { readonly [platform: string]: (path: string) => string[] } = {
	win32: (path) => ["rundll32", "url.dll,FileProtocolHandler", path],
	darwin: (path) => ["open", path],
};

/** Opens `path` with the platform's default handler; throws when that fails. */
export const platformOpen: Opener = (path) => {
	const [command = "xdg-open", ...args] = (
		OPENERS[process.platform] ?? ((p: string) => ["xdg-open", p])
	)(path);
	const run = spawnSync(command, args, { stdio: "ignore", timeout: 15_000 });
	if (run.error) throw run.error;
	if (run.status !== 0) throw new Error(`${command} exited ${run.status}`);
};
