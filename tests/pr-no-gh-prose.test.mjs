// tests/pr-no-gh-prose.test.mjs: /odin:pr without gh (O4d), its key lines pinned. When
// odin doctor reports gh absent, the skill asks with only the push command, a compare
// URL built from the origin remote, the title and the body path; it never installs gh
// or reaches GitHub another way, and after the merge it says cleanup needs gh. The
// paragraph sits in step 3, right before step 4. The prose is plain: no em dash.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKILL = "skills/pr/SKILL.md";

const read = () =>
	readFileSync(join(ROOT, SKILL), "utf-8").replace(/\r\n/g, "\n");

const CHECK =
	"**Without `gh`.** Before asking, check that `gh` is installed: in `odin doctor`'s `data.tools`, the `gh` entry must have `present: true`.";
const URL_LINE =
	"The URL is `https://github.com/<owner>/<repo>/compare/<target>...<branch>?expand=1`.";
/** PR24 CR4: the refs are percent-encoded, `/` kept, right after the URL line. */
const ENCODE =
	"Percent-encode `<target>` and `<branch>` first: every reserved character, such as `#`, `?`, `%`, `&`, `+` or a space, becomes its `%XX` form, and `/` stays as it is, so `fix/#123` becomes `fix/%23123`. The `...` and `?expand=1` stay outside the encoded names.";
const NEVER = "Never install `gh` and never call the GitHub API another way.";
const CLOSE =
	"Report the PR URL from `gh` (or, without `gh`, the compare URL the developer opens), the body path, and anything left open.";
const CLEANUP =
	"Without `gh` it cannot tell, so it reports broken. Say that cleanup needs `gh`, and offer nothing.";

describe("/odin:pr without gh (O4d)", () => {
	it("holds each pinned line exactly once", () => {
		const text = read();
		for (const line of [CHECK, URL_LINE, NEVER, CLOSE, CLEANUP])
			expect(text.split(line), line).toHaveLength(2);
	});

	it("PR24 CR4: encodes the refs right after the URL line, once", () => {
		const text = read();
		expect(text.split(ENCODE)).toHaveLength(2);
		expect(text).toContain(`${URL_LINE} ${ENCODE}`);
		expect(ENCODE).not.toContain("—");
	});

	it("puts the no-gh paragraph in step 3, before step 4", () => {
		const text = read();
		const step3 = text.indexOf("## 3. Ask Once, Then Send");
		const step4 = text.indexOf("## 4. Close");
		const check = text.indexOf(CHECK);
		expect(step3).toBeGreaterThan(-1);
		expect(check).toBeGreaterThan(step3);
		expect(check).toBeLessThan(step4);
	});

	it("adds no em dash in the new lines", () => {
		for (const line of [CHECK, URL_LINE, NEVER, CLOSE, CLEANUP])
			expect(line).not.toContain("—");
	});
});
