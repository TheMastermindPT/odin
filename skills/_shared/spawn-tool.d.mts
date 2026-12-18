// Types of spawn-tool.mjs, for src/ (allowJs is off).

import type { SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";

/** error.code for an argument with a newline that would have to pass through cmd.exe. */
export declare const NEWLINE_THROUGH_CMD: "ECMDNEWLINE";
/** Windows only: the file cmd.exe would run for `bin`, or "" when there is none. */
export declare function resolveCommand(
	bin: string,
	options?: { env?: NodeJS.ProcessEnv; cwd?: string },
): string;
/** The file `bin` names on every OS (PATH lookup only), or "" when there is none. */
export declare function findCommand(
	bin: string,
	options?: { env?: NodeJS.ProcessEnv; cwd?: string },
): string;
/** The stop of a timed call's process tree (taskkill on Windows, a process-table walk
    elsewhere) after a timeout or output over maxBuffer: `detail` null when it worked,
    else why not. */
export type KillTree = {
	readonly pid: number;
	readonly ok: boolean;
	readonly detail: string | null;
};
/** spawnSync for an external tool, never through a raw shell. */
export declare function spawnToolSync(
	bin: string,
	args: readonly string[],
	options: SpawnSyncOptions & { encoding: BufferEncoding },
): SpawnSyncReturns<string> & { readonly killTree?: KillTree };
