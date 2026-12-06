// lesson-file.test.ts: src/lesson-file.ts, the strict reader of one Defect Memory lesson,
// `.odin/lessons/<id>.md` (Graduate-to-Rule S2, D1, D6). Its frontmatter is read by the
// strict core of frontmatter.mjs and checked field by field: a closed field set, `id`
// equal to the file name, one-line `rule` and `why`, a repo-relative `folder` (no `..`,
// no absolute path), a hex `source`, real `created` and `expires` dates with `expires`
// at or after `created` and at most 365 days later, a known `status`, and `graduated_to`
// exactly when the lesson is graduated. Every problem is an error naming the file.
// Seams: the pure functions.

import { describe, expect, it } from "vitest";
import { isExpired, parseLessonFile } from "../src/lesson-file.ts";

const PATH = ".odin/lessons/no-fs-in-handlers.md";
const FIELDS: Record<string, string> = {
	id: "no-fs-in-handlers",
	rule: "Handlers never call fs directly; go through the store.",
	folder: "src/handlers",
	why: "Two outages came from a handler writing a half file.",
	source: "fp:4f2a9c1e",
	created: "2026-12-06",
	expires: "2027-03-06",
	status: "active",
};
const textOf = (fields: Record<string, string | undefined>, body = "") =>
	`---\n${Object.entries(fields)
		.filter(([, value]) => value !== undefined)
		.map(([key, value]) => `${key}: ${value}`)
		.join("\n")}\n---\n${body}`;
const read = (fields: Record<string, string | undefined>, path = PATH) =>
	parseLessonFile(textOf(fields), path);
const errorOf = (
	change: Record<string, string | undefined>,
	path = PATH,
): string => {
	try {
		read({ ...FIELDS, ...change }, path);
	} catch (error) {
		return (error as Error).message;
	}
	throw new Error("expected the lesson to be rejected");
};

describe("parseLessonFile: a well-formed lesson", () => {
	it("reads every field, graduated_to null for an active lesson", () => {
		expect(read(FIELDS)).toEqual({ ...FIELDS, graduated_to: null });
	});

	it("reads a quoted value and keeps the body out", () => {
		const lesson = parseLessonFile(
			textOf({ ...FIELDS, why: '"Two: outages"' }, "# Notes\nfree text\n"),
			PATH,
		);
		expect(lesson.why).toBe("Two: outages");
	});

	it("reads the root folder . and a graduated lesson with its rule id", () => {
		expect(read({ ...FIELDS, folder: "." }).folder).toBe(".");
		expect(
			read({ ...FIELDS, status: "graduated", graduated_to: "no-fs" }),
		).toMatchObject({ status: "graduated", graduated_to: "no-fs" });
	});

	it("D6: expires on created, or exactly 365 days later, is accepted", () => {
		expect(read({ ...FIELDS, expires: "2026-12-06" }).expires).toBe(
			"2026-12-06",
		);
		expect(read({ ...FIELDS, expires: "2027-12-06" }).expires).toBe(
			"2027-12-06",
		);
	});
});

describe("parseLessonFile: D6 counts days, not calendar years (G8)", () => {
	const leap = { created: "2027-12-06" };
	it("across 2028-02-29, 2028-12-05 is 365 days: accepted", () => {
		expect(read({ ...FIELDS, ...leap, expires: "2028-12-05" }).expires).toBe(
			"2028-12-05",
		);
	});

	it("across 2028-02-29, 2028-12-06 is 366 days: refused", () => {
		expect(errorOf({ ...leap, expires: "2028-12-06" })).toBe(
			`${PATH}: expires 2028-12-06 is more than 365 days after created 2027-12-06`,
		);
	});
});

describe("parseLessonFile: case 9, a malformed lesson is refused", () => {
	it.each([
		["a missing expires", { expires: undefined }, "missing field expires"],
		[
			"a malformed expires",
			{ expires: "2027-02-30" },
			"expires must be a date (YYYY-MM-DD)",
		],
		[
			"expires before created",
			{ expires: "2026-12-05" },
			"expires 2026-12-05 is before created 2026-12-06",
		],
		[
			"expires more than 365 days after created",
			{ expires: "2027-12-07" },
			"expires 2027-12-07 is more than 365 days after created 2026-12-06",
		],
		[
			"a malformed created",
			{ created: "06-12-2026" },
			"created must be a date (YYYY-MM-DD)",
		],
		["an unknown field", { owner: "me" }, 'unknown field "owner"'],
		[
			"a __proto__ field (G13)",
			{ ["__proto__"]: "x" },
			'unknown field "__proto__"',
		],
		["a missing rule", { rule: undefined }, "missing field rule"],
		["an empty why", { why: '""' }, "why must be one non-empty line"],
		[
			"a source that is no hex",
			{ source: "PR-12" },
			"source must be a commit SHA or a finding fingerprint (fp), in hex",
		],
		[
			"an unknown status",
			{ status: "paused" },
			"status must be one of active, expired, graduated",
		],
		[
			"an id that is no short name",
			{ id: "-x" },
			"id must be a short name (letters, digits, ., _ and -, at most 64, starting with a letter or digit)",
		],
		[
			"an id that is not the file name",
			{ id: "other" },
			'id "other" does not match the file name no-fs-in-handlers.md',
		],
	])("%s", (_, change, problem) => {
		expect(errorOf(change)).toBe(`${PATH}: ${problem}`);
	});

	it("a file with no frontmatter or a broken line names the problem", () => {
		expect(() => parseLessonFile("# just notes\n", PATH)).toThrow(
			`${PATH}: no frontmatter: the file must start with a --- line`,
		);
		expect(() =>
			parseLessonFile(`${textOf(FIELDS)}`.replace("rule:", "rule"), PATH),
		).toThrow(`${PATH}: frontmatter line 3 is not a "key: value" field`);
	});
});

describe("parseLessonFile: every status gets the date checks (G10)", () => {
	const statuses = [
		["expired", { status: "expired" }],
		["graduated", { status: "graduated", graduated_to: "no-fs" }],
	] as const;
	it.each(statuses)("%s: expires before created is refused", (_, status) => {
		expect(errorOf({ ...status, expires: "2026-12-05" })).toBe(
			`${PATH}: expires 2026-12-05 is before created 2026-12-06`,
		);
	});

	it.each(statuses)("%s: 366 days after created is refused", (_, status) => {
		expect(errorOf({ ...status, expires: "2027-12-07" })).toBe(
			`${PATH}: expires 2027-12-07 is more than 365 days after created 2026-12-06`,
		);
	});
});

describe("parseLessonFile: folder path safety", () => {
	const FOLDER =
		'folder must be "." or a folder path from the repository root (no .., no . part, no absolute path)';
	it.each([
		["a climb out with ..", "../outside"],
		["a .. inside", "src/../.."],
		["an absolute path", "/etc"],
		["a drive path", "C:/x"],
		["a backslash", "src\\handlers"],
		["a . part", "./src"],
		["a trailing slash", "src/"],
	])("refuses %s", (_, folder) => {
		expect(errorOf({ folder })).toBe(`${PATH}: ${FOLDER}`);
	});
});

describe("parseLessonFile: graduated_to", () => {
	it("is required on a graduated lesson", () => {
		expect(errorOf({ status: "graduated" })).toBe(
			`${PATH}: graduated_to must name the rule ratchet id a graduated lesson became`,
		);
	});

	it("must be a ratchet id", () => {
		expect(errorOf({ status: "graduated", graduated_to: "no fs" })).toBe(
			`${PATH}: graduated_to must be a ratchet id (letters, digits, ., _ and -, at most 64, starting with a letter or digit)`,
		);
	});

	it.each(["active", "expired"])("is refused on an %s lesson", (status) => {
		expect(errorOf({ status, graduated_to: "no-fs" })).toBe(
			`${PATH}: graduated_to is only for a graduated lesson`,
		);
	});
});

describe("isExpired", () => {
	const lesson = read(FIELDS);
	it("an active lesson is expired only after its expires day", () => {
		expect(isExpired(lesson, "2027-03-06")).toBe(false);
		expect(isExpired(lesson, "2027-03-07")).toBe(true);
	});

	it("a graduated lesson past expires is not expired; neither is an expired one", () => {
		const graduated = read({
			...FIELDS,
			status: "graduated",
			graduated_to: "no-fs",
		});
		expect(isExpired(graduated, "2030-01-01")).toBe(false);
		expect(
			isExpired(read({ ...FIELDS, status: "expired" }), "2030-01-01"),
		).toBe(false);
	});
});
