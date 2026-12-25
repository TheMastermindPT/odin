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
import { checkApproval, recordApproval } from "../skills/_shared/approval.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import {
	contractDoubts,
	contractProblems,
	contractSections,
} from "../skills/_shared/test-contract.mjs";
import { validateArtifact } from "../skills/_shared/validate-artifact.mjs";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(120_000);

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const EXAMPLE = "  - Example: capacity 2, add a third -> refused.";
const B1 = `- **Behavior B1**: A full box refuses another item.\n${EXAMPLE}`;

/** The body of a contract whose first behavior is B1 (lines 2 and 3), then `text`. */
const bodyWith = (text) =>
	contractSections(`### Test Contract: s1\n${B1}\n${text}`)[0].body;
const refusedLines = (text) =>
	contractProblems(bodyWith(text)).map(({ line }) => line);
const doubtedLines = (text) =>
	contractDoubts(bodyWith(text)).map(({ line }) => line);

describe("a behavior ID stands once in a contract", () => {
	it.each([
		["the same ID", "- **Behavior B1**: A full box takes another item."],
		["the short form", "- **B1**: A full box takes another item."],
		["another letter case", "- **Behavior b1**: A full box takes it."],
		["a remark after the ID", "- **Behavior B1 (again)**: It takes it."],
	])("%s is refused, naming both lines", (_, text) => {
		const [found, ...more] = contractProblems(bodyWith(text));
		expect(more).toEqual([]);
		expect(found.line).toBe(4);
		expect(found.problem).toContain("line 2");
		expect(found.problem).toMatch(/repeats the ID/);
	});

	it("each repeat is named, with the line that had the ID first", () => {
		const again = "- **Behavior B1**: Other.";
		const found = contractProblems(bodyWith(`${again}\n${again}`));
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
		for (const { body } of sections) {
			expect(contractProblems(body)).toEqual([]);
			expect(contractDoubts(body)).toEqual([]);
		}
	});
});

describe("an item meant as a behavior that is not read as one", () => {
	it.each([
		"- **Behaviour B4**: An empty box opens.",
		"- **behaviour b4:** An empty box opens.",
		"- **Behavoir B4**: An empty box opens.",
		"- **Behavior B4** An empty box opens.",
		"- **Behavior B4** - An empty box opens.",
		"- **Behavior B4**:",
		"- **Behavior B4** : An empty box opens.",
		"- **Behavior B4**:An empty box opens.",
		"- **Behavior** B4: An empty box opens.",
		"- **Behavior B4 opens an empty box**: always.",
		"- **Behavior B4.1**: An empty box opens.",
		"- **Behavior `B4`**: An empty box opens.",
		"- __Behavior B4__: An empty box opens.",
		"- *Behavior B4*: An empty box opens.",
		"- Behavior B4: An empty box opens.",
		"-  **Behavior B4**: An empty box opens.",
		" - **Behavior B4**: An empty box opens.",
		"* **Behavior B4**: An empty box opens.",
		"+ **Behavior B4**: An empty box opens.",
		"1. **Behavior B4**: An empty box opens.",
		"2) **Behavior B4**: An empty box opens.",
		"- [ ] **Behavior B4**: An empty box opens.",
		"- Boxes:\n  - **Behavior B4**: An empty box opens.",
		"**Behavior B4**: An empty box opens.",
		"#### Behavior B4: An empty box opens.",
		"* **B4**: An empty box opens.",
		"1. **B4**: An empty box opens.",
		`- **B4** An empty box opens.\n${EXAMPLE}`,
		`- B4: An empty box opens.\n${EXAMPLE}`,
		`- B4 An empty box opens.\n${EXAMPLE}`,
	])("is refused: %j", (text) => {
		const found = contractProblems(bodyWith(text));
		expect(found).toHaveLength(1);
		expect(found[0].line).toBe(text.startsWith("- Boxes") ? 5 : 4);
		expect(found[0].problem).toContain("not read as a behavior");
		expect(found[0].problem).toMatch(
			/write it as `- \*\*Behavior B4(-1)?\*\*: /i,
		);
		expect(doubtedLines(text)).toEqual([]);
	});

	it("is refused under an ID that is taken too, asking for a new one", () => {
		const [found] = contractProblems(
			bodyWith("- **Behaviour B1**: A full box takes another item."),
		);
		expect(found.line).toBe(4);
		expect(found.problem).toContain("- **Behavior <new ID>**: ");
	});

	it("follows the ID family that the contract itself uses", () => {
		const own = "- **Behavior S3-A1**: One.";
		expect(refusedLines(`${own}\n* **S3-A2**: Two.`)).toEqual([5]);
		expect(refusedLines("* **S3-A2**: Two.")).toEqual([]);
	});

	it.each([
		"- **B4** moves to the next slice.",
		"- B4: moves to the next slice.",
		"- Behavior B1: its test needs a browser.",
		"- **Behaviour capacity**: A full box refuses.",
		"- **Behavior**: A full box refuses.",
		"- **Behaviours B4 and B5**: share one box.",
		"* **C1**: Boxes stay small.",
		`- **Empty box**: opens.\n${EXAMPLE}`,
		"- Notes:\n  - **B4**: moves to the next slice.",
	])("is only a doubt when it may be something else: %j", (text) => {
		expect(refusedLines(text)).toEqual([]);
		expect(doubtedLines(text)).toEqual([text.startsWith("- Notes") ? 5 : 4]);
	});

	it.each([
		"- **Note:** boxes are square.",
		"- **Constraint**: B1 holds for every box.",
		"- **Non-goal**: a box without a lid.",
		"- **Constraint C1**: boxes stay small.",
		"- **Capacity** is fixed at 2.",
		"- **B1** needs a browser.",
		"- Behavior B1 stays as it was.",
		"- B4 is out of scope.",
		"- Behavior-preserving refactor of the lid.",
		"- **UTF-8** names only.",
		"- **B2B customers** see the same box.",
		"- Node 24: the lowest version.",
		"- **TDD-exempt**: the scaffold file - no behavior.",
		"* **TDD-exempt**: the scaffold file - no behavior.",
		"- ~~**Behavior B4**: An empty box opens.~~",
		"| B4 | empty | opens |",
		"#### Behavior B1",
		"Behavior B4: is described in the brief.",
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
		["an unread behavior", UNREAD, /line 14: not read as a behavior/],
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
			expect.stringMatching(`line ${line}: may be meant as a behavior`),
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
				expect.stringMatching(/line 16: not read as a behavior/),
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
					expect.stringMatching(/^contract line 15: not read as a behavior/),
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
				/has no Behavior entries.*line 3: not read as a behavior/,
			);
		},
		TEST_TIMEOUT,
	);
});
