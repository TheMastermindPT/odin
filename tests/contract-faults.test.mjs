// tests/contract-faults.test.mjs: a Test Contract that repeats a behavior ID, or holds an
// item meant as a behavior that the parser does not read (skills/_shared/contract-faults.mjs),
// is never fine: contractProblems names the line, `odin approve check|record` and
// validate-artifact.mjs --finalizing refuse it, `odin preflight` is never clean on it, and
// text already approved is only warned about.

import { execFileSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { checkApproval } from "../skills/_shared/approval.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import {
	contractDoubts,
	contractProblems,
	contractSections,
} from "../skills/_shared/test-contract.mjs";
import { validateArtifact } from "../skills/_shared/validate-artifact.mjs";
import { runOdin } from "./helpers/odin.ts";
import { recordApproval } from "./helpers/said-yes.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(120_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const EXAMPLE = "  - Example: capacity 2, add a third -> refused.";
const B1 = `- **Behavior B1**: A full box refuses another item.\n${EXAMPLE}`;

/** A contract whose first behavior is B1 (lines 2 and 3), then `text`. */
const sectionWith = (text) =>
	contractSections(`### Test Contract: s1\n${B1}\n${text}`)[0];
const refusedLines = (text) =>
	contractProblems(sectionWith(text)).map(({ line }) => line);
const doubtedLines = (text) =>
	contractDoubts(sectionWith(text)).map(({ line }) => line);

const AS_NOTE = "if it is a note, take the bold ID away";

describe("a behavior ID stands once in a contract", () => {
	it.each([
		["the same ID", "- **Behavior B1**: A full box takes another item."],
		["the short form", "- **B1**: A full box takes another item."],
		["another letter case", "- **Behavior b1**: A full box takes it."],
		["a remark after the word and the ID", "- **Behavior B1 (X-2):** It fits."],
	])("%s is refused, naming both lines", (_, text) => {
		const [found, ...more] = contractProblems(sectionWith(text));
		expect(more).toEqual([]);
		expect(found.line).toBe(4);
		expect(found.problem).toContain("line 2");
		expect(found.problem).toMatch(/repeats the ID/);
		expect(found.problem).toContain(AS_NOTE);
	});

	it("an ID alone with a remark is a doubt, and an HTML comment is no behavior", () => {
		const noted = "- **B1 (note)**: it needs a browser.";
		expect([refusedLines(noted), doubtedLines(noted)]).toEqual([[], [4]]);
		const hidden = "<!--\n- **Behavior B1**: the old text.\n-->";
		expect([refusedLines(hidden), doubtedLines(hidden)]).toEqual([[], []]);
	});

	it("each repeat is named, with the line that had the ID first", () => {
		const again = "- **Behavior B1**: Other.";
		const found = contractProblems(sectionWith(`${again}\n${again}`));
		expect(found.map(({ line }) => line)).toEqual([4, 5]);
		for (const { problem } of found) expect(problem).toContain("line 2");
	});

	it("the same ID in another contract of the document, or on a line about an earlier slice, is no repeat", () => {
		const text = [
			"### Test Contract: s1",
			B1,
			"- Retires s0: tests/box.test.mjs :: B1: a box is full -- the box is gone",
			"- Touches s0: tests/box.test.mjs :: B1: old -> B1: new -- renamed",
			"### Test Contract: s2",
			B1,
			"## Developer Context",
			"#### Test Contract: fix1",
			B1,
		].join("\n");
		const sections = contractSections(text);
		expect(sections).toHaveLength(3);
		for (const section of sections) {
			expect(contractProblems(section)).toEqual([]);
			expect(contractDoubts(section)).toEqual([]);
		}
	});
});

describe("a contract with nothing in it that is read", () => {
	const only = (text) =>
		contractSections(`### Test Contract: s1\n${text}\n`)[0];
	const HASH = "a".repeat(64);

	it.each([
		["no text", ""],
		["prose", "The box opens."],
		["another language", "- **Comportamento B1**: A caixa abre."],
		["behaviors by an ID in another form", "* **B1**: The box opens."],
	])("%s is refused at its heading", (_, text) => {
		const found = contractProblems(only(text));
		expect(found.map(({ line }) => line)).toEqual([1]);
		expect(found[0].problem).toMatch(/^no behavior is read in this contract/);
	});

	it("an unread behavior is named instead, and one TDD-exempt item is enough", () => {
		const [found, ...more] = contractProblems(
			only("- **Behaviour B1**: The box opens."),
		);
		expect([found.line, more]).toEqual([2, []]);
		expect(contractProblems(only("- **TDD-exempt**: a guide - text"))).toEqual(
			[],
		);
	});

	it("a pointer to the contract of another file by its hash is only a doubt", () => {
		const section = only(`See \`slices/01-s1.md\`, content_hash ${HASH}.`);
		expect(contractProblems(section)).toEqual([]);
		expect(contractDoubts(section)).toHaveLength(1);
	});
});

describe("an item meant as a behavior that is not read as one", () => {
	it.each([
		"- **Behaviour B4**: An empty box opens.",
		"- **behaviour b4:** An empty box opens.",
		"- **Behavoir B4**: An empty box opens.",
		`- **Behavior B4** An empty box opens.\n${EXAMPLE}`,
		`- **Behavior B4** - An empty box opens.\n${EXAMPLE}`,
		"- **Behavior B4**:",
		"- **Behavior B4** : An empty box opens.",
		"- **Behavior B4**:An empty box opens.",
		"- **Behavior B4.1**: An empty box opens.",
		"- **Behavior `B4`**: An empty box opens.",
		"- __Behavior B4__: An empty box opens.",
		"-  **Behavior B4**: An empty box opens.",
		"* **Behavior B4**: An empty box opens.",
		"+ **Behavior B4**: An empty box opens.",
		"1. **Behavior B4**: An empty box opens.",
		"2) **Behavior B4**: An empty box opens.",
		"- [ ] **Behavior B4**: An empty box opens.",
		"- **Behaviour B4**: A deferred payment is charged.",
		"- **Behaviour B4**: The lid\u2028opens.",
	])("is refused: %j", (text) => {
		const found = contractProblems(sectionWith(text));
		expect(found).toHaveLength(1);
		expect(found[0].line).toBe(4);
		expect(found[0].problem).toContain("not read as a behavior");
		expect(found[0].problem).toContain(AS_NOTE);
		expect(found[0].problem).toMatch(
			/write it on one line as `- \*\*Behavior B4(-1)?\*\*: /i,
		);
		expect(doubtedLines(text)).toEqual([]);
	});

	it("is refused under an ID that is taken too, asking for a new one", () => {
		const [found] = contractProblems(
			sectionWith("- **Behaviour B1**: A full box takes another item."),
		);
		expect(found.line).toBe(4);
		expect(found.problem).toContain("- **Behavior <new ID>**: ");
	});

	it.each(["\r", "\u2028", "\u2029"])(
		"a line break that is no newline (%j) in any line is no crash",
		(br) => {
			const own = `- **Behavior B2**: The lid${br}opens.`;
			const [found] = contractProblems(sectionWith(own));
			expect(found.line).toBe(4);
			expect(found.problem).toContain("on one line");
			for (const text of [`A note${br}goes on.`, br, `- **B4${br}B5**: x`])
				expect(refusedLines(text)).toEqual([]);
		},
	);

	it.each([
		"- **B4** moves to the next slice.",
		"- B4: moves to the next slice.",
		"* **B4**: An empty box opens.",
		"1. **B4**: An empty box opens.",
		"- **B1 and B2**: share one fixture.",
		"- **B1, B3**: run in the browser.",
		"- **B1 note**: it needs a browser.",
		"- **B4 deferred**: it opens in slice 2.",
		"- **S3 bucket**: holds the boxes.",
		"- **Behaviour B4 (deferred)**: An empty box opens.",
		"- **Behavior B4 opens an empty box**: always.",
		"- **Behavior** B4: An empty box opens.",
		"- **Behavior B4** moves to the next slice.",
		`- **Behavior B1** takes another item.\n${EXAMPLE}`,
		"- *Behavior B4*: An empty box opens.",
		"- Behavior B4: An empty box opens.",
		"- Behavior B4 is out of scope.",
		" - **Behavior B4**: An empty box opens.",
		"- Boxes:\n  - **Behavior B4**: An empty box opens.",
		"**Behavior B4**: An empty box opens.",
		"\nBehavior B4: An empty box opens.",
		"- **Behaviour capacity**: A full box refuses.",
		"- **Behavior**: A full box refuses.",
		"- **Behaviours B4 and B5**: share one box.",
		"#### Behavior B4: An empty box opens.",
		`- **Empty box**: opens.\n${EXAMPLE}`,
		`- **B1** takes another item.\n${EXAMPLE}`,
		`- B4 An empty box opens.\n${EXAMPLE}`,
		"A full box takes another item.\n- Example: capacity 2 -> taken.",
		"- Notes:\n  - **B4**: moves to the next slice.",
		"- Deferred:\n  - **Behavior B4**: opens in slice 2.",
		"\n- An empty box:\n  - It opens.\n    - Example: [] -> open.",
	])("is only a doubt when it may be something else: %j", (text) => {
		expect(refusedLines(text)).toEqual([]);
		const [found, ...more] = contractDoubts(sectionWith(text));
		expect(more).toEqual([]);
		expect(found.line).toBe(
			/^(?:\n|- (?:Notes|Deferred|Boxes):)/.test(text) ? 5 : 4,
		);
		expect(found.problem).toContain(AS_NOTE);
	});

	it.each([
		"- **Note:** boxes are square.",
		"- **Constraint**: B1 holds for every box.",
		"- **Non-goal**: a box without a lid.",
		"- **Constraint C1**: boxes stay small.",
		"- **Capacity** is fixed at 2.",
		"- **B1** needs a browser.",
		"- **Behavior B1** needs a browser.",
		"- Behavior B1 stays as it was.",
		"- B4 is out of scope.",
		"- Behavior-preserving refactor of the lid.",
		"- **UTF-8** names only.",
		"- **404 pages**: stay as they are.",
		"- Node 24: the lowest version.",
		"  - Cases:\n    - Example: capacity 3, add a fourth -> refused.",
		"This slice builds on\nBehavior B4 of the last one.",
		"<!-- - **Behaviour B4**: An empty box opens. -->",
		"<!--\n- **Behaviour B4**: An empty box opens.\n-->",
		"- **TDD-exempt**: the scaffold file - no behavior.",
		"* **TDD-exempt**: the scaffold file - no behavior.",
		"- ~~**Behavior B4**: An empty box opens.~~",
		"| B4 | empty | opens |",
		"#### Behavior B1",
		"  - Oracle: `B4: opens` is printed.",
		"```\n- **Behaviour B4**: only an example\n```",
	])("ordinary text is neither: %j", (text) => {
		expect(refusedLines(text)).toEqual([]);
		expect(doubtedLines(text)).toEqual([]);
	});
});

const FM =
	"---\ndate: d\nauthor: a\ncommit: c\nbranch: b\nrepository: r\nstatus: in-review\n---\n";
const REPEATED = "- **Behavior B1**: A full box takes another item.\n";
const UNREAD = "- **Behaviour B4**: An empty box opens.\n";
const DOUBTED = "- **B4** moves to the next slice.\n";

const docOf = (extra = "", id = "s1") =>
	`${FM}\n### Test Contract: ${id}\n\n${B1}\n${extra}\n## Developer Context\n\n- intent agreed.\n`;

/** A slice file holding `text` in a new folder, outside git. */
const sliceFile = (text) => {
	const home = realPath(mkdtempSync(join(tmpdir(), "odin-faults-")));
	dirs.push(home);
	const path = join(home, ".odin/artifacts/features/box/slices/01-s1.md");
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	return {
		home,
		path,
		read: () => readFileSync(path, "utf-8"),
		write: (next) => writeFileSync(path, next),
		check: (...slices) => checkApproval(path, home, slices),
		record: (...slices) => recordApproval(path, slices, home),
	};
};

/** A slice file approved with `text` by an odin that did not look for these faults: the
    copy is written as one recorded before sidecars. */
const approvedBefore = (text) => {
	const f = sliceFile(text);
	const copy = join(
		f.home,
		".odin/evidence/features/box/slices/01-s1/approved-0.md",
	);
	mkdirSync(dirname(copy), { recursive: true });
	writeFileSync(copy, text);
	return f;
};

describe("approving a contract with a fault", () => {
	it.each([
		["a repeated ID", REPEATED, /line 14: .*repeats the ID.*line 12/],
		["an unread behavior", UNREAD, /line 14: .* not read as a behavior/],
	])(
		"%s is refused by record, by validate and by check before the question",
		(_, extra, why) => {
			const f = sliceFile(docOf(extra));
			const text = f.read();
			for (const slices of [[], ["s1"]]) {
				const refused = {
					decision: "invalid",
					errors: [expect.stringMatching(why)],
				};
				expect(f.check(...slices)).toMatchObject(refused);
				expect(f.record(...slices)).toMatchObject(refused);
				const { errors } = validateArtifact(f.path, f.home, {
					finalizing: true,
					slices,
				});
				expect(errors).toEqual(refused.errors);
			}
			expect(f.read()).toBe(text);
		},
	);

	it("a doubt is told with the question and with the record, and stops neither", () => {
		const f = sliceFile(docOf(DOUBTED));
		const told = (line) => [
			expect.stringMatching(`line ${line}: .* may be meant as a behavior`),
		];
		expect(f.check()).toMatchObject({ decision: "ask", warnings: told(14) });
		// The stamp adds a line to the frontmatter.
		expect(f.record("s1")).toMatchObject({
			decision: "recorded",
			warnings: told(15),
		});
		expect(f.read().split("\n")[14]).toBe(DOUBTED.trim());
	});

	it("check refuses before the question whatever record would refuse after it", () => {
		const f = sliceFile(`${docOf()}\nTODO finish this\n`);
		const refused = {
			decision: "invalid",
			errors: ["placeholder left in prose: TODO"],
		};
		expect(f.check()).toMatchObject(refused);
		expect(f.record()).toMatchObject(refused);
	});

	it("check --slice judges the named slices only, as record does", () => {
		const later = `\n### Test Contract: s2\n\n${UNREAD}`;
		const f = sliceFile(`${docOf()}${later}`);
		expect(f.check().decision).toBe("invalid");
		expect(f.check("s1").decision).toBe("ask");
		expect(f.check("s2").decision).toBe("invalid");
		expect(f.record("s1").decision).toBe("recorded");
	});
});

describe("a contract approved before these checks", () => {
	it("keeps its approval after an added note, with the fault as a warning", () => {
		const f = approvedBefore(docOf(REPEATED + UNREAD));
		f.write(`${f.read()}- another note.\n`);
		expect(f.check()).toMatchObject({
			decision: "keep",
			warnings: [
				expect.stringMatching(/line 15: .*repeats the ID/),
				expect.stringMatching(/line 16: .* not read as a behavior/),
			],
		});
	});

	it("only warns in validate, and is refused again once the contract itself changes", () => {
		const f = approvedBefore(docOf(REPEATED));
		const gate = () => validateArtifact(f.path, f.home, { finalizing: true });
		expect(gate()).toEqual({
			errors: [],
			warnings: [expect.stringMatching(/repeats the ID/)],
		});
		f.write(f.read().replace("A full box takes", "A full box always takes"));
		expect(gate().errors).toEqual([expect.stringMatching(/repeats the ID/)]);
		expect(f.check().decision).toBe("invalid");
	});

	it.each([
		["a repeated ID", REPEATED, /repeats the ID/],
		[
			"an unreadable Test clause",
			"  - Test: the unit tests cover it\n",
			/unreadable Test clause/,
		],
	])(
		"%s is recorded again, --slice named too, when only another line of the file changes",
		(_, extra, why) => {
			const f = approvedBefore(docOf(extra));
			f.write(f.read().replace("repository: r", "repository: other"));
			const warnings = [expect.stringMatching(why)];
			expect(f.check("s1")).toMatchObject({ decision: "ask", warnings });
			expect(f.record("s1")).toMatchObject({ decision: "recorded", warnings });
		},
	);

	it("a fix round's contract only warns, in a check without --slice and with it", () => {
		const fix = `\n#### Test Contract: fix1\n\n${REPEATED}${REPEATED}- **Behavior F1**: x.\n  - Test: the old suite\n`;
		const f = approvedBefore(docOf());
		f.write(`${f.read()}${fix}`.replace("repository: r", "repository: other"));
		const asked = f.check();
		expect(asked.decision).toBe("ask");
		expect(asked.warnings.join("\n")).toMatch(
			/fix1 line \d+: .*repeats the ID[\s\S]*fix1 line \d+: F1 unreadable/,
		);
		expect(f.check("s1").decision).toBe("ask");
	});

	it("is saved and told as recorded beside an older copy that cannot be read whole", () => {
		const f = approvedBefore(`${docOf()}\n~~~js\nnever closed\n`);
		f.write(docOf());
		expect(f.record("s1").decision).toBe("recorded");
		f.write(f.read().replace("repository: r", "repository: other"));
		expect(f.record().decision).toBe("recorded");
	});
});

describe("the record itself", () => {
	it("is no broken call when the file it saved has a fence that is never closed", () => {
		const f = sliceFile(docOf());
		const plain = join(f.home, ".odin/artifacts/research/r.md");
		mkdirSync(dirname(plain), { recursive: true });
		writeFileSync(plain, `${FM}\n# Notes\n\n~~~js\nconst a = 1;\n`);
		const record = () => recordApproval(plain, [], f.home);
		expect(record().decision).toBe("recorded");
		expect(record().decision).toBe("recorded");
	});
});

describe("odin approve prints them", () => {
	it("as diagnostics of a question that may be asked, and takes --slice in check", () => {
		const f = sliceFile(docOf(DOUBTED));
		const res = runOdin(["approve", "check", f.path, "--slice", "s1"], f.home);
		expect(res.status).toBe(1);
		const { data, diagnostics } = res.json();
		expect(data.decision).toBe("ask");
		expect(diagnostics).toContainEqual(
			expect.stringMatching(/^warning: .*line 14: /),
		);
	});
});

/** A repository whose candidate adds a test titled by B1, and the preflight of a slice
    file holding `text` there. */
const preflightOf = (text) => {
	const dir = realPath(mkdtempSync(join(tmpdir(), "odin-faults-git-")));
	dirs.push(dir);
	const git = (...args) =>
		execFileSync("git", args, { cwd: dir, encoding: "utf-8" }).trim();
	const commit = (file, content) => {
		writeFileSync(join(dir, file), content);
		git("add", file);
		git("commit", "-q", "-m", file);
		return git("rev-parse", "HEAD");
	};
	git("init", "-q", "-b", "main");
	git("config", "user.email", "p@example.invalid");
	git("config", "user.name", "p");
	const base = commit("README.md", "base\n");
	const candidate = commit(
		"box.test.mjs",
		'it("B1: a full box refuses", () => {});\n',
	);
	const artifact = join(dir, "slice.md");
	writeFileSync(artifact, text);
	return runPreflight({ artifact, slice: "s1", base, candidate, cwd: dir });
};

describe("the preflight of a contract with a fault", () => {
	it(
		"is never clean: the fault is unchecked, and a doubt is a diagnostic",
		() => {
			expect(preflightOf(docOf())).toMatchObject({
				outcome: "clean",
				unchecked: [],
			});
			expect(preflightOf(docOf(REPEATED + UNREAD))).toMatchObject({
				outcome: "partial",
				findings: [],
				unchecked: [
					expect.stringMatching(/^contract line 14: .*repeats the ID.*line 12/),
					expect.stringMatching(/^contract line 15: .* not read as a behavior/),
				],
			});
			const doubted = preflightOf(docOf(DOUBTED));
			expect(doubted.outcome).toBe("clean");
			expect(doubted.diagnostics).toContainEqual(
				expect.stringMatching(
					/^contract line 14: .*may be meant as a behavior/,
				),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"names the unread items when the contract has no behavior at all",
		() => {
			const text = `### Test Contract: s1\n\n${UNREAD}`;
			expect(() => preflightOf(text)).toThrow(
				/has no Behavior entries.*line 3: .* not read as a behavior/,
			);
		},
		TEST_TIMEOUT,
	);
});
