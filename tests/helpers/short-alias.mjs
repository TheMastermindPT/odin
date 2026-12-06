// short-alias.mjs — the Windows 8.3 short alias of a folder, for tests that check a path
// named two ways (`C:\Users\RUNNER~1\...` and its long name) still compares as one.
// Windows only: it runs cmd.exe.

import { execFileSync } from "node:child_process";

/** The 8.3 short alias of the existing folder `long` (cmd's `%~s`), or `long` itself
    when the volume makes no short names. */
export const shortAliasOf = (long) =>
	execFileSync(
		"cmd.exe",
		["/d", "/s", "/c", `"for %I in ("${long}") do @echo %~sI"`],
		{ encoding: "utf-8", windowsVerbatimArguments: true },
	).trim();
