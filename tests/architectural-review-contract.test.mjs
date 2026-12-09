import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, root), "utf8");
const skill = "skills/architectural-review/";

// Prompt regressions: these inspect instructions, not runtime agent compliance.
describe("architectural-review instructions", () => {
	it("detects shallow modules by the deletion test with evidence and rescues", () => {
		for (const path of [
			`${skill}references/wave2-lenses.md`,
			`${skill}references/dimension-sweep.md`,
		]) {
			const text = read(path);
			expect(text).toMatch(/\*\*deletion test\*\*/);
			expect(text).toMatch(
				/complexity to its callers unchanged|complexity would move to the callers unchanged/,
			);
			expect(text).toMatch(/verbatim signature/);
			expect(text).toMatch(/>= 2 implementations or a test substitute/);
		}
		// W4-T2 C3: the Step 7.4 triage options moved verbatim to
		// triage-and-store.md, behind a pointer read before the first triage call.
		expect(read(`${skill}references/triage-and-store.md`)).toMatch(
			/shallow \(deletion-test\) candidates/,
		);
		expect(read(`${skill}SKILL.md`)).toMatch(
			/Before the first triage call, apply `references\/triage-and-store\.md` §Triage options/,
		);
	});

	it("loads, suppresses, and records standing decisions without silent drops", () => {
		const main = read(`${skill}SKILL.md`);
		expect(main).toMatch(/`references\/standing-decisions\.md` \(Step 2\.4/);
		expect(main).toMatch(/\*\*Load standing decisions\.\*\*/);
		// W4-T2 C3 pass 2: the Step 6 suppression moved verbatim behind an
		// unconditional pointer read right after the verifier returns.
		expect(read(`${skill}references/triage-and-store.md`)).toMatch(
			/every suppressed candidate is recorded, never silently dropped/,
		);
		expect(main).toMatch(
			/Read `references\/triage-and-store\.md` once in full now \(hold all sections through Step 7; re-read only if lost after compaction\) and apply §Applying Step-6 verdicts\./,
		);
		expect(read(`${skill}references/triage-and-store.md`)).toMatch(
			/\*\*Durable rejection:\*\*/,
		);

		const reference = read(`${skill}references/standing-decisions.md`);
		expect(reference).toMatch(/`status: accepted`/);
		expect(reference).toMatch(/unreadable: <path> — <diagnostic>/);
		expect(reference).toMatch(/premise no longer holds/);
		expect(reference).toMatch(/Keep local to this review \(Recommended\)/);
		expect(reference).toMatch(
			/skills\/_shared\/decision-ledger\.md` Steps 2-3/,
		);
		expect(reference).toMatch(/regen-decisions-index\.mjs/);
		expect(read(`${skill}references/slop-map.md`)).toMatch(
			/^Standing decisions:/m,
		);
		expect(read("agents/lens-analyst.md")).toMatch(/`Standing decisions` row/);
	});

	it("keeps remediation test strategy on real seams", () => {
		// W4-T2 C3: the seam rule moved verbatim with the Step 7.5 finding
		// shape, behind a pointer read before the first `store add`.
		expect(read(`${skill}references/triage-and-store.md`)).toMatch(
			/one adapter is a hypothetical seam, two adapters make a real one/,
		);
		expect(read(`${skill}SKILL.md`)).toMatch(
			/Before the first `store add`, apply `references\/triage-and-store\.md` §Finding JSON/,
		);
	});
});
