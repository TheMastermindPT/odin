// Types of spawn-tree.mjs, for src/ (allowJs is off).

import type { KillTree } from "./spawn-tool.mjs";

/** Stops the process `pid` and everything under it, while `pid` still runs. */
export declare function killTreeAt(pid: number): KillTree;
