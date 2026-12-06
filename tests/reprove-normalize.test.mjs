// tests/reprove-normalize.test.mjs — tests/helpers/reprove-normalize.mjs, the normalizer
// the reprove-red baseline tests compare through. reprove-red echoes the caller's
// words as given (`data.args`, the runner) but names its own files under the real
// repository folder, so one folder can show in two spellings when the temp folder is
// a link (macOS's /var is /private/var). It is still one folder: one `<tmp:N>`.

import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	cleanup,
	commitAll,
	newRepo,
	put,
} from "./fixtures/reprove-red-harness.mjs";
import { normalizerFor } from "./helpers/reprove-normalize.mjs";

const homes = [];
afterEach(() => {
	cleanup();
	for (const home of homes.splice(0))
		rmSync(home, { recursive: true, force: true });
});

describe("reprove-normalize", () => {
	it("a folder named through a link and by its real path is one <tmp:N> (W4 macOS CI)", () => {
		const repo = newRepo();
		put(repo, "a.txt", "a");
		commitAll(repo, "base");
		put(repo, "b.txt", "b");
		const commit = commitAll(repo, "slice");
		const home = mkdtempSync(join(tmpdir(), "odin-rn-"));
		homes.push(home);
		// Named like a scratch folder itself, so the normalizer sees it as one.
		const link = join(home, "odin-reprove-scratch-link");
		symlinkSync(repo, link, "junction");
		const norm = normalizerFor(repo, commit);
		expect(norm(`${join(repo, "x.log")} ${join(link, "rec.mjs")}`)).toBe(
			"<tmp:0>/x.log <tmp:0>/rec.mjs",
		);
	});
});
