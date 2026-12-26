// approval-match.mjs: the one answer to "does this document still match its approval?".
// First the hashes it owns equal every formula its callers used to spell themselves, then
// validate-artifact (its CLI and the write hook) and approval.mjs give one answer about
// the same document, in every state an approval can be in.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkApproval } from "../skills/_shared/approval.mjs";
import { approvedCopies } from "../skills/_shared/approval-copies.mjs";
import {
	contentHashOf,
	fileSha256,
	inspectApproval,
	stampOf,
} from "../skills/_shared/approval-match.mjs";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	stampArtifact,
	validateArtifact,
} from "../skills/_shared/validate-artifact.mjs";
import { recordApproval } from "./helpers/said-yes.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const VALIDATOR = join(ROOT, "skills/_shared/validate-artifact.mjs");
const HOOK = join(ROOT, "hooks/validate-on-write.mjs");

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const BRIEF = `---
date: d
author: a
commit: c
branch: b
repository: r
status: ready
---

# Brief

The cap is 2.

## Developer Context

- 2026-11-20: intent agreed.
`;

/** A brief at `<home>/.odin/artifacts/designs/brief.md` holding `text`. */
const brief = (text = BRIEF) => {
	const home = mkdtempSync(join(tmpdir(), "odin-match-"));
	dirs.push(home);
	const path = join(home, ".odin/artifacts/designs/brief.md");
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	return { home, path };
};

/** A brief the developer approved: its stamp and its approved copy are in place. */
const approved = () => {
	const b = brief();
	const { decision, copy } = recordApproval(b.path, [], b.home);
	expect(decision).toBe("recorded");
	return { ...b, copy };
};

const edit = (path, change) => {
	const before = readFileSync(path, "utf-8");
	const after = change(before);
	expect(after).not.toBe(before);
	writeFileSync(path, after);
};

const append = (text) => `${text}- 2026-11-21: a later note.\n`;
const reopen = (text) => text.replace("The cap is 2.", "The cap is 3.");

const sha = (text) => createHash("sha256").update(text).digest("hex");

describe("the hashes approval-match owns", () => {
	const lf = BRIEF;
	const TEXTS = {
		lf,
		crlf: lf.replaceAll("\n", "\r\n"),
		"mixed line ends": lf.replace("# Brief\n", "# Brief\r\n"),
		"trailing blank lines": `${lf}\n \n\t\n`,
		"trailing spaces inside": lf.replace("cap is 2.", "cap is 2.  "),
		"a lone carriage return": lf.replace("cap is", "cap\ris"),
		"no last newline": lf.trimEnd(),
		"no frontmatter": "# Brief\n\nBody.\n",
		"no frontmatter, crlf": "# Brief\r\n\r\nBody.\r\n",
		"unclosed frontmatter": "---\ndate: d\n\n# Brief\n",
		"a rule in the body": `${lf}\n---\n\nmore\n`,
		"byte order mark": `\uFEFF${lf}`,
		"frontmatter only": "---\ndate: d\n---",
		empty: "",
	};

	it.each(Object.entries(TEXTS))(
		"%s: the body hash is the one each caller computed for itself",
		(_, text) => {
			// validate-artifact.mjs: the body, CRLF as LF, trailing whitespace dropped.
			const stamped = sha(
				splitFrontmatter(text).body.replace(/\r\n/g, "\n").trimEnd(),
			);
			// approval.mjs, approved-retirements.mjs and packet-sections.ts read CRLF as LF
			// in the whole file first.
			const normalizedFirst = sha(
				splitFrontmatter(text.replace(/\r\n/g, "\n")).body.trimEnd(),
			);
			expect.soft(contentHashOf(text)).toBe(stamped);
			expect.soft(contentHashOf(text)).toBe(normalizedFirst);
		},
	);

	it("the file hash reads CRLF as LF and keeps every other byte", () => {
		const { path } = brief(TEXTS.crlf);
		expect(fileSha256(path)).toBe(sha(lf));
		writeFileSync(path, `${lf} `);
		expect(fileSha256(path)).not.toBe(sha(lf));
	});

	it("a stamp is none, fresh or stale, and names both hashes", () => {
		const { path } = brief();
		const hash = contentHashOf(BRIEF);
		expect(stampOf(BRIEF)).toEqual({ state: "none", hash });
		stampArtifact(path);
		const text = readFileSync(path, "utf-8");
		expect(stampOf(text)).toEqual({ state: "fresh", recorded: hash, hash });
		expect(stampOf(reopen(text))).toEqual({
			state: "stale",
			recorded: hash,
			hash: contentHashOf(reopen(BRIEF)),
		});
	});
});

const validate = (...args) => {
	const res = spawnSync(process.execPath, [VALIDATOR, ...args], {
		encoding: "utf-8",
	});
	return { status: res.status, stderr: res.stderr };
};

/** What the write hook tells Claude about `path` in the project at `home`. */
const hookSays = ({ home, path }) => {
	const res = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({ tool_input: { file_path: path } }),
		encoding: "utf-8",
		env: { ...process.env, CLAUDE_PROJECT_DIR: home },
	});
	expect(res.status).toBe(0);
	return res.stdout;
};

describe("validate-artifact and the approval check give one answer", () => {
	const errorsOf = ({ path, home }) => validateArtifact(path, home).errors;

	it(
		"an allowed addition keeps the approval, and is no content_hash error",
		() => {
			const b = approved();
			edit(b.path, append);
			expect(inspectApproval(b.path).state).toBe("append-only");

			const cli = validate(b.path, "--root", b.home);
			expect.soft(cli.status, cli.stderr).toBe(0);
			expect.soft(cli.stderr).toMatch(/^WARN .*content_hash is out of date/m);
			expect.soft(cli.stderr).not.toContain("mismatch");
			expect.soft(hookSays(b)).toBe("");
			expect(checkApproval(b.path, b.home).decision).toBe("keep");
			// The check re-stamps, so the warning is gone too.
			expect(validateArtifact(b.path, b.home).warnings).toEqual([]);
		},
		scaled(20_000),
	);

	it(
		"a changed contract is an error in one and a question in the other",
		() => {
			const b = approved();
			edit(b.path, reopen);
			const [error, ...more] = errorsOf(b);
			expect(more).toEqual([]);
			expect.soft(error).toContain("content_hash mismatch: body edited after");
			expect.soft(error).toContain("changes beyond the append-only rule");
			expect.soft(error).toContain(b.copy);
			expect.soft(hookSays(b)).toContain("content_hash mismatch");
			expect(checkApproval(b.path, b.home).decision).toBe("ask");
		},
		scaled(20_000),
	);

	it("the same body under a stamp somebody rewrote still matches its approval", () => {
		const b = approved();
		edit(b.path, (text) =>
			text.replace(/^content_hash: .*$/m, `content_hash: ${"0".repeat(64)}`),
		);
		expect(errorsOf(b)).toEqual([]);
		expect(checkApproval(b.path, b.home).decision).toBe("keep");
	});

	it("without an approved copy a stale stamp stays the plain mismatch", () => {
		const b = brief();
		stampArtifact(b.path);
		edit(b.path, append);
		expect(errorsOf(b)).toEqual([
			"content_hash mismatch: body edited after finalization (re-stamp if intentional)",
		]);
	});

	it("an approval that cannot be told is an error that says so, never a match", () => {
		const b = approved();
		edit(b.path, append);
		writeFileSync(join(dirname(b.copy), "approved-other.md"), BRIEF);
		const [error] = errorsOf(b);
		expect(error).toContain("cannot tell which approved copy is the latest");
		expect(checkApproval(b.path, b.home).decision).toBe("ask");
	});

	it.each([
		[
			"a tampered approved copy",
			({ copy }) => edit(copy, append),
			/file_sha256 mismatch/,
		],
		[
			"an unreadable sidecar",
			({ copy }) => writeFileSync(copy.replace(/\.md$/, ".json"), "{"),
			/unreadable approval sidecar/,
		],
		[
			"the same contract change made in the approved copy, its sidecar deleted,",
			({ path, copy }) => {
				edit(path, reopen);
				edit(copy, reopen);
				rmSync(copy.replace(/\.md$/, ".json"));
			},
			/does not match the content hash in its name/,
		],
	])("%s is broken in both, never a match", (_, breakIt, why) => {
		const b = approved();
		edit(b.path, append);
		breakIt(b);
		const [error, ...more] = errorsOf(b);
		expect(more).toEqual([]);
		expect.soft(error).toMatch(/approval could not be checked/);
		expect.soft(error).toMatch(why);
		expect(() => checkApproval(b.path, b.home)).toThrow(why);
	});

	it("an older copy without a sidecar still governs while its body has the hash in its name", () => {
		const b = approved();
		rmSync(b.copy.replace(/\.md$/, ".json"));
		// A checkout that converts line ends changes no hash.
		edit(b.copy, (text) => text.replaceAll("\n", "\r\n"));
		edit(b.path, append);
		expect(inspectApproval(b.path)).toEqual({
			state: "append-only",
			copy: b.copy,
			provenance: "legacy",
		});
		expect(errorsOf(b)).toEqual([]);
	});

	it("a fresh stamp needs no approval: validation reads no approved copy", () => {
		const b = approved();
		writeFileSync(b.copy.replace(/\.md$/, ".json"), "{");
		expect(errorsOf(b)).toEqual([]);
	});

	it("approved copies are found where the record put them", () => {
		const b = approved();
		expect(existsSync(b.copy)).toBe(true);
		expect(approvedCopies(b.path)).toHaveLength(1);
	});
});
