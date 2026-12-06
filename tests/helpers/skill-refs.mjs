// tests/helpers/skill-refs.mjs — W4-T1 and W4-T2 moved blocks verbatim out of a
// skill's SKILL.md into its references/ and templates/. These helpers read one
// skill's instruction corpus, find the context pointers in it, and check that
// each resolves and that no moved text still points up or down into SKILL.md.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
	"skills",
);

/** The absolute folder of one skill. */
const skillDir = (skill) => join(SKILLS, skill);

/** The raw text of one file under a skill, `rel` relative to the skill. */
export const skillFile = (skill, rel) =>
	readFileSync(join(skillDir(skill), rel), "utf-8");

/** The names of every `.md` file in one folder of a skill, sorted; none when
    the folder is absent. */
export const skillMdNames = (skill, folder) => {
	const dir = join(skillDir(skill), folder);
	if (!existsSync(dir)) return [];
	return readdirSync(dir)
		.filter((name) => name.endsWith(".md"))
		.sort();
};

/** A skill's instruction corpus: SKILL.md, then every references/*.md, then
    (with `templates`) every templates/*.md, as `{ file, text }` with `file`
    relative to the skill. */
export const skillCorpus = (skill, { templates = false } = {}) => [
	{ file: "SKILL.md", text: skillFile(skill, "SKILL.md") },
	...["references", ...(templates ? ["templates"] : [])].flatMap((folder) =>
		skillMdNames(skill, folder).map((name) => ({
			file: `${folder}/${name}`,
			text: skillFile(skill, `${folder}/${name}`),
		})),
	),
];

const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A pattern for a SKILL.md pointer: the reference path in backticks, then the
    section name after a `§`, with no full stop between them. */
export const pointerTo = (file, section) =>
	new RegExp(`\`references/${escaped(file)}\`[^.]*§${escaped(section)}`);

/** The section names of one file under a skill (`rel` like
    `references/x.md`): its `## ` headings, each cut at its first " (", and the
    bold labels that open a bullet (`- **Quality** —`), which the older
    references point at the same way. */
export const headingsOf = (skill, rel) => {
	const lines = skillFile(skill, rel).split(/\r?\n/);
	const headings = lines
		.filter((line) => line.startsWith("## "))
		.map((line) => line.slice(3).split(" (")[0].trim());
	const labels = lines
		.map((line) => /^\s*- \*\*([^*]+)\*\*/.exec(line)?.[1])
		.filter(Boolean);
	return [...headings, ...labels];
};

const MENTION = /(references|templates)\/([\w.-]+\.md)/g;
const SECTION = /§([^§]+)/g;
const BARE_MENTION = /`([\w-]+)` (?=§)/g;

/** Every `{ from, line, folder, file, section }` pointer in one corpus text. A
    `§` pairs with the nearest reference mention on its line, before or after
    it; with none on the line it names a section of the file it is written in. */
export function pointersIn({ file: from, text }) {
	const [ownFolder, ownFile] = from.includes("/") ? from.split("/") : [];
	const out = [];
	text.split(/\r?\n/).forEach((line, i) => {
		const mentions = [
			...[...line.matchAll(MENTION)].map((m) => ({
				at: m.index,
				folder: m[1],
				file: m[2],
			})),
			// W4-T2 round 1 P2: a reference named bare in backticks right before
			// its §section (`drift-and-follow-ups` §Drift delta) is references/<name>.md.
			...[...line.matchAll(BARE_MENTION)].map((m) => ({
				at: m.index,
				folder: "references",
				file: `${m[1]}.md`,
			})),
		];
		for (const m of mentions)
			out.push({
				from,
				line: i + 1,
				folder: m.folder,
				file: m.file,
				section: null,
			});
		for (const s of line.matchAll(SECTION)) {
			// the literal "Read §…" warning, and prose like "Each § holds"
			if (s[1].startsWith("…") || s[1].startsWith(" ")) continue;
			const nearest = mentions.toSorted(
				(a, b) => Math.abs(a.at - s.index) - Math.abs(b.at - s.index),
			)[0];
			// W4-T2 T6: a § in SKILL.md with no file mention on its line has no
			// target; it is kept with a null file so it can never resolve.
			const target = nearest ??
				(ownFile && { folder: ownFolder, file: ownFile }) ?? {
					folder: null,
					file: null,
				};
			out.push({
				from,
				line: i + 1,
				folder: target.folder,
				file: target.file,
				section: s[1],
			});
		}
	});
	return out;
}

/** Whether a pointer of `skill` resolves: the file exists and, when a section
    is named, the text after `§` starts with one of that file's headings. */
export function resolves(skill, pointer) {
	return checkPointer(skill, pointer, (rel, section) =>
		headingsOf(skill, rel).some((h) => section.startsWith(h)),
	);
}

/** The shared shape of `resolves` and `resolvesExact`: the file must exist, and
    a named section is then judged by `matchesSection(rel, section)`. */
function checkPointer(skill, { folder, file, section }, matchesSection) {
	if (file === null) return false;
	const rel = `${folder}/${file}`;
	if (!existsSync(join(skillDir(skill), rel))) return false;
	return section === null || matchesSection(rel, section);
}

/** The `## ` heading names of one file under a skill, each cut at its first " (". */
const sectionHeadings = (skill, rel) =>
	skillFile(skill, rel)
		.split(/\r?\n/)
		.filter((line) => line.startsWith("## "))
		.map((line) => line.slice(3).split(" (")[0].trim());

/** W4-T2 T6: the strict form of `resolves` for the skills W4-T2 split. The file
    exists and, when a section is named, the text after `§` is one of the file's
    `## ` headings exactly, then ends or goes on past a word boundary: never a bold
    bullet label, never a heading that is only a prefix of a longer word. */
export function resolvesExact(skill, pointer) {
	return checkPointer(skill, pointer, (rel, section) =>
		sectionHeadings(skill, rel).some((h) => namesHeading(section, h)),
	);
}

/** `section` is heading `h` exactly, or `h` followed by a word boundary. */
const namesHeading = (section, h) =>
	section === h ||
	(section.startsWith(h) && /^[\s,.;:!?)]/.test(section.slice(h.length)));

// W4-T1 P4: a reference or template file is read on its own, so "above" or
// "below" can only mean a place in that same file. These are the shapes that
// point into SKILL.md instead: a numbered Step (Steps live in SKILL.md), a
// block or rule SKILL.md owns, a §section the file does not have, and the old
// "inline in SKILL.md" claim about text that moved out.
export const SKILL_ONLY_ANCHORS = [
	/\bStep\s+\d[\w.]*\s+(?:below|above)\b/i,
	/\bMetadata block\s+(?:below|above)\b/i,
	/\bisolation rule\s+(?:below|above)\b/i,
	/\bthe stop\s+(?:below|above)\b/i,
	/\binline in `?SKILL\.md/i,
	// W4-T2 C3: an agent dispatch or a rule a Step in SKILL.md owns
	/`(?:claim-verifier|interaction-sweeper)`\s+(?:below|above)\b/i,
	/\bprovenance rule\s+(?:below|above)\b/i,
];
export const SECTION_DIRECTION = /§([^§]+?)\s+(?:below|above)\b/g;

/** Every `{ file, line, text }` in a skill's references/*.md and
    templates/*.md that points up or down into another file. */
export function staleDirections(skill) {
	const texts = skillCorpus(skill, { templates: true }).filter(
		(t) => t.file !== "SKILL.md",
	);
	return texts.flatMap(({ file, text }) => {
		const own = headingsOf(skill, file);
		return text.split(/\r?\n/).flatMap((line, i) => {
			const badSection = [...line.matchAll(SECTION_DIRECTION)].some(
				(m) => !own.some((h) => m[1].startsWith(h)),
			);
			const stale =
				badSection || SKILL_ONLY_ANCHORS.some((re) => re.test(line));
			return stale ? [{ file, line: i + 1, text: line.slice(0, 120) }] : [];
		});
	});
}
