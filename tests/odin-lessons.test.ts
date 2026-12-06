// odin-lessons.test.ts: `odin lessons check|list` (Graduate-to-Rule S2, D2, R5, the Tech
// Lead's verdicts). Each `.odin/lessons/<id>.md` in the working tree is read strictly
// (lesson-file.ts). `check`, first match wins:
//   broken (exit 2)            a malformed or unreadable lesson, a link on the way to a
//                              lesson, a guidance link that dangles, loops or leaves
//                              the repository (one inside it is followed, G17), a bad
//                              config, a bad graduated_to
//   changes-required (exit 1)  an active lesson past expires, an active lesson with no
//                              marker note in a closed block of its guidance file (or no
//                              guidance file), a graduated lesson whose graduated_to
//                              names no configured rule ratchet
//   uncertain (exit 0)         a subfolder guidance file of an active lesson over 100
//                              non-conditional lines (the root guide is exempt)
//   acceptable (exit 0)        all clean, no lessons included
// `list` is acceptable when every lesson parses and broken otherwise; it never reads the
// config. Seams: runCli in-process on temp git repositories.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	type TestContext,
} from "vitest";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { checkUniqueIds } from "../src/lesson-read.ts";
import { lessonsCommand, makeLessonsCommand } from "../src/lessons.ts";
import { cleanupEvidenceFixtures, evidenceRepo } from "./helpers/evidence.ts";
import { validate } from "./helpers/json-schema.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(30_000);

afterEach(cleanupEvidenceFixtures);

const DAY = 86_400_000;
/** The clock every fixture date is told against, read once, so a run that crosses
    midnight still gets one `day(80)` (G7). */
const BASE = Date.now();
/** The UTC date `days` from BASE, YYYY-MM-DD. */
const day = (days: number): string =>
	new Date(BASE + days * DAY).toISOString().slice(0, 10);

type Fields = Record<string, string | undefined>;

const lessonText = (fields: Fields) =>
	`---\n${Object.entries(fields)
		.filter(([, value]) => value !== undefined)
		.map(([key, value]) => `${key}: ${value}`)
		.join("\n")}\n---\nNotes.\n`;

const LESSON = (id: string, change: Fields = {}): Fields => ({
	id,
	rule: "Handlers never call fs directly.",
	folder: "src/handlers",
	why: "A handler wrote a half file.",
	source: "fp:4f2a9c1e",
	created: day(-10),
	expires: day(80),
	status: "active",
	...change,
});

const OPEN = '<important if="you add a handler">';
const noteFor = (id: string) =>
	`${OPEN}\n<!-- odin-lesson: ${id} -->\nGo through the store.\n</important>\n`;

const RULE_RATCHET = { id: "no-fs", rule: ".odin/rules/no-fs.yml" };

/** A repository with `config` (none when undefined) and the given files. */
const repoWith = (
	files: Record<string, string>,
	config: object | undefined = { version: 1 },
) => {
	const r = evidenceRepo();
	if (config !== undefined) r.put(".odin/config.json", JSON.stringify(config));
	for (const [path, text] of Object.entries(files)) r.put(path, text);
	return r;
};

const lessonFiles = (...lessons: Fields[]) =>
	Object.fromEntries(
		lessons.map((fields) => [
			`.odin/lessons/${fields.id}.md`,
			lessonText(fields),
		]),
	);

const lessons = (cwd: string, sub: string, ...rest: string[]) => {
	const out = runCli(["lessons", sub, ...rest], { cwd });
	const env = JSON.parse(out.text);
	expect(validate(env, envelopeSchema(lessonsCommand))).toEqual([]);
	return { exitCode: out.exitCode, env };
};

/** A link at `path` to the folder `target`: a junction on Windows. */
const link = (ctx: TestContext, target: string, path: string): void => {
	try {
		symlinkSync(target, path, "junction");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code === "EPERM" || code === "EACCES")
			ctx.skip(`cannot create a link here (${code})`);
		throw error;
	}
};

const diagnostics = (env: { diagnostics: string[] }) =>
	env.diagnostics.join("\n");

describe("odin lessons check: clean", () => {
	it(
		"no .odin/lessons/ is acceptable, and so is a noted, live lesson",
		() => {
			const none = lessons(repoWith({}).dir, "check");
			expect(none).toMatchObject({
				exitCode: 0,
				env: { verdict: "acceptable", data: { lessons: [], guidance: [] } },
			});
			const r = repoWith({
				...lessonFiles(LESSON("no-fs")),
				"src/handlers/AGENTS.md": `# Handlers\n${noteFor("no-fs")}`,
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.lessons).toEqual([
				{
					id: "no-fs",
					status: "active",
					folder: "src/handlers",
					expires: day(80),
					guidance: "src/handlers/AGENTS.md",
					problems: [],
				},
			]);
			expect(env.data.guidance).toEqual([
				{ path: "src/handlers/AGENTS.md", lines: 1, over_budget: false },
			]);
		},
		TIMEOUT,
	);
});

describe("odin lessons check: case 9, expiry and malformed lessons", () => {
	it(
		"an expired active lesson is changes-required",
		() => {
			const r = repoWith({
				...lessonFiles(LESSON("old", { created: day(-100), expires: day(-1) })),
				"src/handlers/AGENTS.md": noteFor("old"),
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(diagnostics(env)).toContain(`lesson old: expired on ${day(-1)}`);
		},
		TIMEOUT,
	);

	it(
		"a malformed lesson, or expires more than 365 days out, is broken",
		() => {
			const bad = repoWith({
				".odin/lessons/x.md": "---\nid: x\n",
			});
			expect(lessons(bad.dir, "check")).toMatchObject({
				exitCode: 2,
				env: { verdict: "broken" },
			});
			const far = repoWith(
				lessonFiles(LESSON("far", { created: day(0), expires: day(366) })),
			);
			const { exitCode, env } = lessons(far.dir, "check");
			expect(exitCode).toBe(2);
			expect(env.summary).toContain("is more than 365 days after created");
		},
		TIMEOUT,
	);

	it(
		"a status: expired lesson needs no note and never fails expiry",
		() => {
			const r = repoWith(
				lessonFiles(
					LESSON("gone", {
						status: "expired",
						created: day(-100),
						expires: day(-1),
					}),
				),
			);
			expect(lessons(r.dir, "check")).toMatchObject({
				exitCode: 0,
				env: { verdict: "acceptable" },
			});
		},
		TIMEOUT,
	);
});

describe("odin lessons check: today is the injected clock's UTC date (G7)", () => {
	/** A zone 14 hours ahead of UTC: a local-date reading would be a day off. */
	const AHEAD = "Pacific/Kiritimati";
	let zone: string | undefined;
	beforeEach(() => {
		zone = process.env.TZ;
		process.env.TZ = AHEAD;
	});
	afterEach(() => {
		if (zone === undefined) delete process.env.TZ;
		else process.env.TZ = zone;
	});

	const repoExpiring = (expires: string) =>
		repoWith({
			...lessonFiles(LESSON("a", { created: "2027-03-01", expires })),
			"src/handlers/AGENTS.md": noteFor("a"),
		});
	const checkAt = (iso: string, dir: string) =>
		makeLessonsCommand(() => Date.parse(iso)).run(["check"], { cwd: dir });

	it(
		"a lesson whose expires is today is still acceptable",
		() => {
			const r = repoExpiring("2027-03-10");
			expect(checkAt("2027-03-10T12:00:00.000Z", r.dir)).toMatchObject({
				exitCode: 0,
				verdict: "acceptable",
			});
		},
		TIMEOUT,
	);

	it(
		"the expiry turns at UTC midnight, never at local midnight",
		() => {
			const r = repoExpiring("2027-03-10");
			expect(checkAt("2027-03-10T23:59:59.999Z", r.dir)).toMatchObject({
				exitCode: 0,
				verdict: "acceptable",
			});
			const after = checkAt("2027-03-11T00:00:00.000Z", r.dir);
			expect(after).toMatchObject({
				exitCode: 1,
				verdict: "changes-required",
			});
			expect(after.status === "ok" && after.diagnostics).toContain(
				"lesson a: expired on 2027-03-10",
			);
		},
		TIMEOUT,
	);
});

describe("odin lessons check: case 10, the note and the budget", () => {
	it(
		"a missing marker note is changes-required; so is a missing guidance file",
		() => {
			const r = repoWith({
				...lessonFiles(LESSON("a"), LESSON("b", { folder: "src/other" })),
				"src/handlers/AGENTS.md": `${OPEN}\nHandlers never call fs.\n</important>\n`,
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(diagnostics(env)).toContain(
				"lesson a: no <!-- odin-lesson: a --> note inside a closed <important if> block in src/handlers/AGENTS.md",
			);
			expect(diagnostics(env)).toContain(
				"lesson b: no guidance file src/other/AGENTS.md for its note",
			);
		},
		TIMEOUT,
	);

	it(
		"a marker outside a block or in an unclosed one is no note",
		() => {
			const outside = repoWith({
				...lessonFiles(LESSON("a")),
				"src/handlers/AGENTS.md": `<!-- odin-lesson: a -->\n${OPEN}\nx\n</important>\n`,
			});
			expect(lessons(outside.dir, "check").exitCode).toBe(1);
			const unclosed = repoWith({
				...lessonFiles(LESSON("a")),
				"src/handlers/AGENTS.md": `${OPEN}\n<!-- odin-lesson: a -->\nx\n`,
			});
			expect(lessons(unclosed.dir, "check").exitCode).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"a forgotten close is no note, even when a later block closes (G2)",
		() => {
			const r = repoWith({
				...lessonFiles(LESSON("a")),
				"src/handlers/AGENTS.md": `${OPEN}\n<!-- odin-lesson: a -->\nx\n${OPEN}\ny\n</important>\n`,
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(diagnostics(env)).toContain(
				"lesson a: no <!-- odin-lesson: a --> note inside a closed <important if> block in src/handlers/AGENTS.md",
			);
			expect(env.data.guidance).toEqual([
				{ path: "src/handlers/AGENTS.md", lines: 3, over_budget: false },
			]);
		},
		TIMEOUT,
	);

	it(
		"a lesson folder that names a file has no guidance file: changes-required, never broken (G3)",
		() => {
			const r = repoWith({
				...lessonFiles(LESSON("a", { folder: "src/handlers.ts" })),
				"src/handlers.ts": "export {};\n",
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(diagnostics(env)).toContain(
				"lesson a: no guidance file src/handlers.ts/AGENTS.md for its note",
			);
		},
		TIMEOUT,
	);

	it(
		"a note is matched by id: of two root lessons, only the one without its marker is flagged (G4)",
		() => {
			const r = repoWith({
				...lessonFiles(
					LESSON("r", { folder: "." }),
					LESSON("s", { folder: "." }),
				),
				"AGENTS.md": `# Root\n${noteFor("s")}`,
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(env.diagnostics).toEqual([
				"lesson r: no <!-- odin-lesson: r --> note inside a closed <important if> block in AGENTS.md",
			]);
			expect(
				env.data.lessons.map((row: { id: string; problems: string[] }) => [
					row.id,
					row.problems.length,
				]),
			).toEqual([
				["r", 1],
				["s", 0],
			]);
		},
		TIMEOUT,
	);

	it(
		"a subfolder guide over 100 non-conditional lines is uncertain and reported",
		() => {
			const long = Array.from({ length: 101 }, (_, i) => `line ${i}`).join(
				"\n",
			);
			const r = repoWith({
				...lessonFiles(LESSON("a")),
				"src/handlers/AGENTS.md": `${long}\n${noteFor("a")}`,
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(diagnostics(env)).toContain(
				"guidance over budget: src/handlers/AGENTS.md has 101 non-conditional lines (limit 100)",
			);
			expect(env.data.guidance).toEqual([
				{ path: "src/handlers/AGENTS.md", lines: 101, over_budget: true },
			]);
		},
		TIMEOUT,
	);

	it(
		"exactly 100 lines is within budget, and the root guide is exempt",
		() => {
			const lines = (n: number) =>
				Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");
			const r = repoWith({
				...lessonFiles(LESSON("a"), LESSON("r", { folder: "." })),
				"src/handlers/AGENTS.md": `${lines(100)}\n${noteFor("a")}`,
				"AGENTS.md": `${lines(300)}\n${noteFor("r")}`,
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.guidance).toEqual([
				{ path: "src/handlers/AGENTS.md", lines: 100, over_budget: false },
			]);
		},
		TIMEOUT,
	);
});

describe("odin lessons check: precedence (G5)", () => {
	it(
		"a missing note beats an over-budget guide: changes-required, not uncertain",
		() => {
			const long = Array.from({ length: 101 }, (_, i) => `line ${i}`).join(
				"\n",
			);
			const r = repoWith({
				...lessonFiles(LESSON("a")),
				"src/handlers/AGENTS.md": `${long}\n`,
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(diagnostics(env)).toContain(
				"guidance over budget: src/handlers/AGENTS.md has 101 non-conditional lines (limit 100)",
			);
		},
		TIMEOUT,
	);

	it(
		"a malformed lesson beats an expired one: broken",
		() => {
			const r = repoWith({
				...lessonFiles(LESSON("old", { created: day(-100), expires: day(-1) })),
				".odin/lessons/x.md": "---\nid: x\n",
				"src/handlers/AGENTS.md": noteFor("old"),
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toContain(".odin/lessons/x.md");
		},
		TIMEOUT,
	);
});

describe("odin lessons check: both guidance modes", () => {
	it(
		"shadow mode reads .odin/guidance/<folder>/architecture.md, the root's too",
		() => {
			const r = repoWith(
				{
					...lessonFiles(LESSON("a"), LESSON("r", { folder: "." })),
					".odin/guidance/src/handlers/architecture.md": noteFor("a"),
					".odin/guidance/architecture.md": noteFor("r"),
					"src/handlers/AGENTS.md": "# inline, not read in shadow mode\n",
				},
				{ version: 1, guidance: { mode: "shadow" } },
			);
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(0);
			expect(
				env.data.lessons.map((l: { guidance: string }) => l.guidance),
			).toEqual([
				".odin/guidance/src/handlers/architecture.md",
				".odin/guidance/architecture.md",
			]);
		},
		TIMEOUT,
	);

	it(
		"inline mode reads the root AGENTS.md for folder .",
		() => {
			const r = repoWith({
				...lessonFiles(LESSON("r", { folder: "." })),
				"AGENTS.md": `# Root\n${noteFor("r")}`,
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(0);
			expect(env.data.lessons[0].guidance).toBe("AGENTS.md");
		},
		TIMEOUT,
	);
});

describe("odin lessons check: graduated lessons", () => {
	const GRADUATED = (change: Fields = {}) =>
		LESSON("g", {
			status: "graduated",
			graduated_to: "no-fs",
			created: day(-100),
			expires: day(-1),
			...change,
		});

	it(
		"a graduated lesson past expires is not expired and needs no note",
		() => {
			const r = repoWith(lessonFiles(GRADUATED()), {
				version: 1,
				ratchets: [RULE_RATCHET],
			});
			expect(lessons(r.dir, "check")).toMatchObject({
				exitCode: 0,
				env: { verdict: "acceptable" },
			});
		},
		TIMEOUT,
	);

	it(
		"graduated_to naming no configured rule ratchet is changes-required",
		() => {
			const pattern = { id: "no-fs", pattern: "fs.", paths: ["src/**"] };
			const r = repoWith(lessonFiles(GRADUATED()), {
				version: 1,
				ratchets: [pattern],
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(1);
			expect(diagnostics(env)).toContain(
				"lesson g: graduated_to no-fs names no configured rule ratchet",
			);
		},
		TIMEOUT,
	);

	it(
		"a graduated lesson with no graduated_to is broken",
		() => {
			const r = repoWith(lessonFiles(GRADUATED({ graduated_to: undefined })), {
				version: 1,
				ratchets: [RULE_RATCHET],
			});
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(2);
			expect(env.summary).toContain("graduated_to must name");
		},
		TIMEOUT,
	);

	it(
		"a bad config is broken for check, never read by list",
		() => {
			const r = repoWith(lessonFiles(GRADUATED()), { version: 2 });
			expect(lessons(r.dir, "check").exitCode).toBe(2);
			expect(lessons(r.dir, "list")).toMatchObject({
				exitCode: 0,
				env: { verdict: "acceptable" },
			});
		},
		TIMEOUT,
	);
});

describe("odin lessons: path safety", () => {
	it(
		"a lesson folder with .. or an absolute path is broken",
		() => {
			for (const folder of ["../outside", "/etc"]) {
				const r = repoWith(lessonFiles(LESSON("a", { folder })));
				const { exitCode, env } = lessons(r.dir, "check");
				expect(exitCode, folder).toBe(2);
				expect(env.summary).toContain("folder must be");
			}
		},
		TIMEOUT,
	);

	it(
		"a linked .odin/lessons folder is broken for check and list (G11)",
		(ctx) => {
			// The target holds no lesson file, so only the folder-level check sees it.
			const r = repoWith({ "real/notes.txt": "x\n" });
			link(ctx, join(r.dir, "real"), join(r.dir, ".odin", "lessons"));
			for (const sub of ["check", "list"]) {
				const { exitCode, env } = lessons(r.dir, sub);
				expect(exitCode, sub).toBe(2);
				expect(env.summary).toMatch(/lessons is a link, never followed/);
			}
		},
		TIMEOUT,
	);

	it(
		"a lesson file that is itself a link is broken",
		(ctx) => {
			const r = repoWith({ "real/a.md": lessonText(LESSON("a")) });
			mkdirSync(join(r.dir, ".odin", "lessons"), { recursive: true });
			link(ctx, join(r.dir, "real"), join(r.dir, ".odin", "lessons", "a.md"));
			const { exitCode, env } = lessons(r.dir, "list");
			expect(exitCode).toBe(2);
			expect(env.summary).toMatch(/a\.md is a link, never followed/);
		},
		TIMEOUT,
	);
});

describe("odin lessons check: a guidance link inside the repository is followed (G17)", () => {
	const outside: string[] = [];
	afterEach(() => {
		for (const dir of outside.splice(0))
			rmSync(dir, { recursive: true, force: true });
	});

	/** A repository whose src/handlers is a link to `target` (absolute). */
	const handlersLinkedTo = (
		ctx: TestContext,
		target: (dir: string) => string,
	) => {
		const r = repoWith({
			...lessonFiles(LESSON("a")),
			"real/AGENTS.md": noteFor("a"),
		});
		mkdirSync(join(r.dir, "src"), { recursive: true });
		link(ctx, target(r.dir), join(r.dir, "src", "handlers"));
		return r;
	};

	it(
		"a guidance folder linked inside the repository is read, and its note found",
		(ctx) => {
			const r = handlersLinkedTo(ctx, (dir) => join(dir, "real"));
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.lessons[0].problems).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a root AGENTS.md linked to CLAUDE.md is read, and its note found",
		(ctx) => {
			const r = repoWith({
				...lessonFiles(LESSON("r", { folder: "." })),
				"CLAUDE.md": `# Root\n${noteFor("r")}`,
			});
			try {
				symlinkSync("CLAUDE.md", join(r.dir, "AGENTS.md"), "file");
			} catch (error) {
				const code = (error as NodeJS.ErrnoException).code;
				if (code === "EPERM" || code === "EACCES")
					ctx.skip(`cannot create a file symlink here (${code})`);
				throw error;
			}
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
		},
		TIMEOUT,
	);

	it(
		"a guidance folder linked out of the repository is broken",
		(ctx) => {
			const away = mkdtempSync(join(tmpdir(), "odin-lessons-away-"));
			outside.push(away);
			writeFileSync(join(away, "AGENTS.md"), noteFor("a"));
			const r = handlersLinkedTo(ctx, () => away);
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toContain(
				"src/handlers/AGENTS.md: src/handlers is a link out of the repository",
			);
		},
		TIMEOUT,
	);

	it(
		"a dangling guidance link is broken, never a missing guidance file",
		(ctx) => {
			const r = handlersLinkedTo(ctx, (dir) => join(dir, "gone"));
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				"src/handlers/AGENTS.md: src/handlers is a link to a missing target",
			);
		},
		TIMEOUT,
	);

	it(
		"a guidance link loop is broken",
		(ctx) => {
			const r = handlersLinkedTo(ctx, (dir) => join(dir, "loop"));
			link(ctx, join(r.dir, "src", "handlers"), join(r.dir, "loop"));
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				"src/handlers/AGENTS.md: src/handlers is a link loop",
			);
		},
		TIMEOUT,
	);

	it(
		"a guidance file linked to a folder inside the repository is broken",
		(ctx) => {
			const r = repoWith({
				...lessonFiles(LESSON("a")),
				"real/AGENTS.md": noteFor("a"),
			});
			mkdirSync(join(r.dir, "src", "handlers"), { recursive: true });
			link(
				ctx,
				join(r.dir, "real"),
				join(r.dir, "src", "handlers", "AGENTS.md"),
			);
			const { exitCode, env } = lessons(r.dir, "check");
			expect(exitCode).toBe(2);
			expect(env.summary).toContain(
				"src/handlers/AGENTS.md: cannot be read (EISDIR)",
			);
		},
		TIMEOUT,
	);
});

describe("odin lessons: unreadable inputs (G6)", () => {
	it.each(["check", "list"])(
		"%s: a folder named like a lesson file is broken, cannot be read (EISDIR)",
		(sub) => {
			const r = repoWith({});
			mkdirSync(join(r.dir, ".odin", "lessons", "a.md"), { recursive: true });
			const { exitCode, env } = lessons(r.dir, sub);
			expect(exitCode).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toContain(
				".odin/lessons/a.md: cannot be read (EISDIR)",
			);
		},
		TIMEOUT,
	);

	it.each(["check", "list"])(
		"%s: a .odin/lessons that is a regular file is broken, is not a folder",
		(sub) => {
			const r = repoWith({ ".odin/lessons": "not a folder\n" });
			const { exitCode, env } = lessons(r.dir, sub);
			expect(exitCode).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toContain(".odin/lessons is not a folder");
		},
		TIMEOUT,
	);
});

describe("odin lessons list", () => {
	it(
		"lists every lesson as JSON, sorted by id",
		() => {
			const graduated = LESSON("b-grad", {
				status: "graduated",
				graduated_to: "no-fs",
			});
			const r = repoWith(lessonFiles(graduated, LESSON("a-live")));
			const { exitCode, env } = lessons(r.dir, "list");
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.summary).toBe("lessons: 2 listed");
			expect(env.data.lessons).toEqual([
				{ ...LESSON("a-live"), graduated_to: null },
				{ ...graduated },
			]);
		},
		TIMEOUT,
	);

	it(
		"no lessons is acceptable; an id that is not its file name is broken",
		() => {
			expect(lessons(repoWith({}).dir, "list")).toMatchObject({
				exitCode: 0,
				env: { verdict: "acceptable", data: { lessons: [] } },
			});
			const r = repoWith({
				".odin/lessons/a.md": lessonText(LESSON("b")),
			});
			const { exitCode, env } = lessons(r.dir, "list");
			expect(exitCode).toBe(2);
			expect(env.summary).toContain('id "b" does not match the file name a.md');
		},
		TIMEOUT,
	);

	/** `.odin/lessons` holding No-Fs.md and no-fs.md; skipped when the file system
	    ignores case (on Windows the folder is first made case-sensitive, fsutil). */
	const caseTwins = (ctx: TestContext) => {
		const r = repoWith({});
		const dir = join(r.dir, ".odin", "lessons");
		mkdirSync(dir, { recursive: true });
		if (process.platform === "win32")
			spawnSync("fsutil.exe", ["file", "setCaseSensitiveInfo", dir, "enable"]);
		for (const id of ["No-Fs", "no-fs"])
			writeFileSync(join(dir, `${id}.md`), lessonText(LESSON(id)));
		if (readdirSync(dir).length < 2)
			ctx.skip("the file system ignores case: it cannot hold both files");
		return r;
	};

	it.for(["check", "list"])(
		"%s: two lesson files whose ids differ only in case are broken (G9)",
		{ timeout: TIMEOUT },
		(sub, ctx) => {
			const r = caseTwins(ctx);
			const { exitCode, env } = lessons(r.dir, sub);
			expect(exitCode).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.summary).toContain(
				".odin/lessons: lesson ids No-Fs and no-fs differ only in case",
			);
		},
	);

	it("ids that differ only in case are refused", () => {
		expect(() => checkUniqueIds(["No-Fs", "a", "no-fs"])).toThrow(
			".odin/lessons: lesson ids No-Fs and no-fs differ only in case",
		);
		expect(() => checkUniqueIds(["a", "b"])).not.toThrow();
	});

	it(
		"a file that is no .md lesson is reported, never read as one",
		() => {
			const r = repoWith({ ".odin/lessons/notes.txt": "x" });
			const { exitCode, env } = lessons(r.dir, "list");
			expect(exitCode).toBe(0);
			expect(diagnostics(env)).toContain(
				"skipped: .odin/lessons/notes.txt is not a <id>.md lesson file",
			);
		},
		TIMEOUT,
	);
});

describe("odin lessons: the call", () => {
	it(
		"a missing or unknown subcommand is broken with the usage",
		() => {
			const r = repoWith({});
			for (const args of [[], ["show"], ["check", "extra"]]) {
				const out = runCli(["lessons", ...args], { cwd: r.dir });
				expect(out.exitCode, args.join(" ")).toBe(2);
				expect(JSON.parse(out.text).diagnostics).toContain(
					"usage: odin lessons check | odin lessons list",
				);
			}
		},
		TIMEOUT,
	);

	it("--schema and --help know the command", () => {
		const schema = runCli(["lessons", "--schema"], { cwd: "." });
		expect(schema.exitCode).toBe(0);
		const help = JSON.parse(runCli(["--help"], { cwd: "." }).text);
		expect(help.data.commands.map((c: { name: string }) => c.name)).toContain(
			"lessons",
		);
	});
});
