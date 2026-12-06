// tests/odin-status-resolve.test.mjs — `odin status --resolve [<slice>]` (pre-public Q1
// A): names the one feature whose `intent.md` names the current branch, and a slice,
// or says why it cannot (`data.resolved: null` with a one-line `data.why`). It reads
// through readStatus like every mode, writes nothing and never judges: exit 0 either
// way. It resolves only when exactly one feature names the branch, no reconcile is
// pending and a `<slice>` argument matches exactly one slice file (an exact id first,
// then `s<N>` or `<N>` for the `<NN>-` prefix, never a partial match). Without an
// argument the slice is the one the next step names, else it is left out. No choice is
// made by file time: each pin below makes the newer file the wrong answer.

import { existsSync, utimesSync } from "node:fs";
import { isAbsolute, join, resolve as resolvePath } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import {
	FEATURES,
	featureFile,
	git,
	gitDirOf,
	ignoredOdinRepo,
	initRepo,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { gitState, tree } from "./helpers/status-trace.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-status-resolve-");
afterEach(clean);

const repo = () => initRepo(`${temp()}/repo`);

const touch = (path, iso) => utimesSync(path, new Date(iso), new Date(iso));
const OLD = "2026-01-01T00:00:00Z";
const NEW = "2026-06-01T00:00:00Z";

const intentOf = (slug) => `${FEATURES}/${slug}/intent.md`;
const sliceOf = (slug, name) => `${FEATURES}/${slug}/slices/${name}`;

/** `odin status --resolve ...args`: an ok action envelope (no verdict), exit 0. */
const resolve = (cwd, args = []) => {
	const { exitCode, envelope } = status(cwd, ["--resolve", ...args]);
	expect(exitCode).toBe(0);
	expect(envelope.status).toBe("ok");
	expect(envelope).not.toHaveProperty("verdict");
	expect(envelope.data.mode).toBe("resolve");
	return envelope.data;
};

const unresolved = (data, why) => {
	expect(data).toEqual({ mode: "resolve", resolved: null, why });
};

/** A feature `slug` naming `branch`, with slice files named `slices`. */
const feature = (dir, slug, { branch = "main", slices = [] } = {}) => {
	const intent = featureFile(dir, slug, "intent.md", { id: slug, branch });
	const files = slices.map((name) =>
		featureFile(dir, slug, `slices/${name}`, { id: name, branch }),
	);
	return { intent, files };
};

describe("odin status --resolve: the feature", () => {
	it(
		"resolves the one feature naming the branch; a newer feature on another branch is never chosen",
		() => {
			const dir = repo();
			const alpha = feature(dir, "alpha");
			const beta = feature(dir, "beta", {
				branch: "other",
				slices: ["01-s1.md"],
			});
			touch(alpha.intent, OLD);
			touch(beta.intent, NEW);
			for (const file of beta.files) touch(file, NEW);
			expect(resolve(dir).resolved).toEqual({
				feature: "alpha",
				intent: intentOf("alpha"),
			});
		},
		TIMEOUT,
	);

	it(
		"two features naming the branch is null, listed by name, never the newer one",
		() => {
			const dir = repo();
			const alpha = feature(dir, "alpha");
			const beta = feature(dir, "beta");
			touch(alpha.intent, OLD);
			touch(beta.intent, NEW);
			unresolved(resolve(dir), "2 features name branch main: alpha, beta");
		},
		TIMEOUT,
	);

	it(
		"no feature naming the branch is null, even with a newer feature on another branch",
		() => {
			const dir = repo();
			feature(dir, "alpha", { branch: "other" });
			unresolved(resolve(dir), "no feature names branch main");
		},
		TIMEOUT,
	);

	it(
		"a detached HEAD is null",
		() => {
			const dir = repo();
			feature(dir, "alpha", { branch: "main" });
			git(dir, "checkout", "-q", "--detach");
			unresolved(resolve(dir), "HEAD is detached");
		},
		TIMEOUT,
	);

	it(
		"a pending reconcile is null and names what plain status would reconcile",
		() => {
			const dir = repo();
			feature(dir, "alpha");
			put(gitDirOf(dir), "odin/handoff.json", "{");
			const next = status(dir).envelope.data.next;
			expect(next.action).toBe("reconcile");
			const reason = next.reason.slice("reconcile ".length);
			unresolved(resolve(dir), `a reconcile is pending: ${reason}`);
		},
		TIMEOUT,
	);
});

describe("odin status --resolve <slice>", () => {
	const SLICES = ["01-s2.md", "02-alpha.md", "03-beta.md", "03-gamma.md"];

	const sliced = () => {
		const dir = repo();
		const { files } = feature(dir, "feat", { slices: SLICES });
		// The newest slice file is never the answer by its time alone.
		files.forEach((file, i) => {
			touch(file, i === files.length - 1 ? NEW : OLD);
		});
		return dir;
	};

	const resolvedSlice = (slice, name) => ({
		feature: "feat",
		intent: intentOf("feat"),
		slice,
		slice_file: sliceOf("feat", name),
	});

	it(
		"an exact slice id wins over a slice number",
		() => {
			const dir = sliced();
			expect(resolve(dir, ["s2"]).resolved).toEqual(
				resolvedSlice("s2", "01-s2.md"),
			);
			expect(resolve(dir, ["alpha"]).resolved).toEqual(
				resolvedSlice("alpha", "02-alpha.md"),
			);
		},
		TIMEOUT,
	);

	it(
		"s<N> and <N> match slice number N, the <NN>- file prefix",
		() => {
			const dir = sliced();
			expect(resolve(dir, ["s1"]).resolved).toEqual(
				resolvedSlice("s2", "01-s2.md"),
			);
			expect(resolve(dir, ["2"]).resolved).toEqual(
				resolvedSlice("alpha", "02-alpha.md"),
			);
		},
		TIMEOUT,
	);

	it(
		"a partial match is never used, and no match is null",
		() => {
			const dir = sliced();
			unresolved(resolve(dir, ["alph"]), "no slice alph in feat");
			unresolved(resolve(dir, ["s9"]), "no slice s9 in feat");
		},
		TIMEOUT,
	);

	it(
		"a number shared by two slice files is null, never the newer file",
		() => {
			const dir = sliced();
			unresolved(resolve(dir, ["s3"]), "s3 matches 2 slices: beta, gamma");
		},
		TIMEOUT,
	);
});

describe("odin status --resolve: the current slice", () => {
	it(
		"without an argument the slice is the one the next step names, not the newest",
		() => {
			const dir = repo();
			const { intent, files } = feature(dir, "feat", {
				slices: ["01-s1.md", "02-s2.md"],
			});
			expect(recordApproval(intent, [], dir).decision).toBe("recorded");
			touch(files[0], OLD);
			touch(files[1], NEW);
			const next = status(dir).envelope.data.next;
			expect(next.target).toBe(sliceOf("feat", "01-s1.md"));
			expect(resolve(dir).resolved).toEqual({
				feature: "feat",
				intent: intentOf("feat"),
				slice: "s1",
				slice_file: sliceOf("feat", "01-s1.md"),
			});
		},
		TIMEOUT,
	);

	it(
		"when the next step names no slice, the slice is left out",
		() => {
			const dir = repo();
			feature(dir, "feat", { slices: ["01-s1.md"] });
			expect(status(dir).envelope.data.next.target).toBe(intentOf("feat"));
			expect(resolve(dir).resolved).toEqual({
				feature: "feat",
				intent: intentOf("feat"),
			});
		},
		TIMEOUT,
	);
});

describe("odin status --resolve: a linked worktree reading the main checkout", () => {
	it(
		"returns absolute intent and slice_file paths that open from the linked worktree",
		() => {
			const dir = temp();
			const main = ignoredOdinRepo(dir);
			const { intent, files } = feature(main, "feat", {
				branch: "feat/b",
				slices: ["01-s1.md"],
			});
			const b = `${dir}/b`;
			git(main, "worktree", "add", "-q", "-b", "feat/b", b);
			expect(existsSync(join(b, intentOf("feat")))).toBe(false);
			const { resolved } = resolve(b, ["s1"]);
			expect(resolved).toMatchObject({ feature: "feat", slice: "s1" });
			for (const [path, file] of [
				[resolved.intent, intent],
				[resolved.slice_file, files[0]],
			]) {
				expect(isAbsolute(path)).toBe(true);
				const opened = resolvePath(b, path);
				expect(existsSync(opened)).toBe(true);
				expect(realPath(opened)).toBe(realPath(file));
			}
		},
		TIMEOUT,
	);
});

describe("odin status --resolve: calls, schema and writes", () => {
	const expectBroken = ({ exitCode, envelope }, pattern) => {
		expect(exitCode).toBe(2);
		expect(envelope.status).toBe("broken");
		expect(envelope.data).toBeNull();
		expect(envelope.diagnostics[0]).toMatch(pattern);
	};

	it(
		"with --all or --brief, with two slices, a slice without --resolve, or outside a repository, it is broken",
		() => {
			const dir = repo();
			expectBroken(status(dir, ["--resolve", "--all"]), /--resolve/);
			expectBroken(status(dir, ["--resolve", "--brief"]), /--resolve/);
			expectBroken(
				status(dir, ["--resolve", "s1", "s2"]),
				/unexpected argument: s2/,
			);
			expectBroken(status(dir, ["s1"]), /unexpected argument: s1/);
			expectBroken(status(temp(), ["--resolve"]), /not a git repository/);
			expect(
				status(dir, ["--resolve", "--all"]).envelope.diagnostics,
			).toContain("usage: odin status [--all | --brief | --resolve [<slice>]]");
		},
		TIMEOUT,
	);

	it(
		"--schema validates the resolved, null and broken envelopes",
		() => {
			const schema = runOdin(["status", "--schema"]).json();
			const dir = repo();
			feature(dir, "feat", { slices: ["01-s1.md"] });
			const envelopes = [
				status(dir, ["--resolve"]).envelope,
				status(dir, ["--resolve", "s1"]).envelope,
				status(dir, ["--resolve", "s9"]).envelope,
				status(temp(), ["--resolve"]).envelope,
			];
			for (const envelope of envelopes)
				expect(validate(envelope, schema), envelope.summary).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"it writes nothing",
		() => {
			const dir = repo();
			feature(dir, "feat", { slices: ["01-s1.md"] });
			const files = tree(dir);
			const before = gitState(dir);
			resolve(dir, ["s1"]);
			resolve(dir);
			expect(tree(dir)).toEqual(files);
			expect(gitState(dir)).toEqual(before);
		},
		TIMEOUT,
	);
});
