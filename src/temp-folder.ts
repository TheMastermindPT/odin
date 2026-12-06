// temp-folder.ts: a temp folder for one run (rule ratchets, Graduate-to-Rule S1), removed
// after it with retries (rmSync's maxRetries, for a file a virus scanner or indexer
// still holds on Windows). A removal that still fails never replaces the run's result:
// it is a `cleanup:` diagnostic beside it, and `odin clean` removes the folder later. A
// run that throws is rethrown after the removal is tried.
//
// Importable: inTempFolder.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The cleanup diagnostics for `dir`: none when it is gone. */
const removed = (dir: string): string[] => {
	try {
		rmSync(dir, {
			recursive: true,
			force: true,
			maxRetries: 3,
			retryDelay: 100,
		});
		return [];
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return [`cleanup: ${dir} kept: ${why}; odin clean removes it`];
	}
};

/** `body`'s value in a fresh temp folder whose name starts with `prefix`, and the
    diagnostics of removing it. */
export const inTempFolder = <T>(
	prefix: string,
	body: (dir: string) => T,
): { readonly value: T; readonly cleanup: string[] } => {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	let value: T;
	try {
		value = body(dir);
	} catch (error) {
		removed(dir);
		throw error;
	}
	return { value, cleanup: removed(dir) };
};
