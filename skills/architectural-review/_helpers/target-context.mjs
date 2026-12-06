// target-context.mjs — single owner of the git-toplevel -> cwd -> resolve-argv-target
// preamble shared byte-for-byte by coverage.mjs and mutation.mjs (and the safeGit/toPosix
// pair by semantic.mjs). Emitted paths relative to invocation cwd — identical to the git
// toplevel on a normal repo, correct when the project is nested. Importable-only.
//
// Importable: toPosix, safeGit, resolveTarget, relOf, underTarget.

import { execFileSync } from "node:child_process";
import { isAbsolute, relative, resolve } from "node:path";
import { findProjectRoot } from "../../_shared/project-root.mjs";
import { realPosix } from "../../_shared/real-path.mjs";

export const toPosix = (p) => p.replaceAll("\\", "/");

export const safeGit = (args, fb = "") => {
	try {
		return execFileSync("git", args, {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
			// ls-files on a large monorepo exceeds Node's 1 MiB default, which would
			// throw, be swallowed by the catch, and read as "no files" (metrics.mjs's
			// own `safe` learned this first — keep the two aligned).
			maxBuffer: 64 * 1024 * 1024,
		}).trim();
	} catch {
		return fb;
	}
};

// The project root (reports/, coverage/ live here) is findProjectRoot's
// (_shared/project-root.mjs): the nearest package.json or pyproject.toml at or above the
// target, bounded by the git toplevel. Consumers go through resolveTarget().

export const relOf = (k, cwd) => {
	const p = toPosix(k);
	return p.startsWith(`${cwd}/`) ? p.slice(cwd.length + 1) : p;
};

export const underTarget = (rp, target) =>
	target === "." || rp === target || rp.startsWith(`${target}/`);

// Resolve a single argv target into the context every consumer needs, with cwd-bound
// relOf/underTarget closures so call sites stay `relOf(k)` / `underTarget(rp)`.
export const resolveTarget = (argv2) => {
	// The cwd and an absolute target are canonical (real-path.mjs), the spelling git
	// prints for the toplevel: a Windows 8.3 short cwd would leave the repository.
	const cwd = realPosix(process.cwd());
	const root = toPosix(safeGit(["rev-parse", "--show-toplevel"])) || cwd;
	const targetArg = toPosix((argv2 ?? ".").replace(/^['"]|['"]$/g, "")) || ".";
	const targetAbs = isAbsolute(targetArg)
		? realPosix(targetArg)
		: toPosix(resolve(cwd, targetArg));
	const target = toPosix(relative(cwd, targetAbs)) || ".";
	const projectRoot = findProjectRoot(targetAbs, root);
	return {
		root,
		cwd,
		targetArg,
		targetAbs,
		target,
		projectRoot,
		relOf: (k) => relOf(k, cwd),
		underTarget: (rp) => underTarget(rp, target),
	};
};

// Resolve EVERY positional argv target (union semantics — dogfooding A: helpers read
// only argv[2] and silently dropped the rest, reviewing the first dir and presenting
// it as the whole scope). Flags (--x) are skipped; an empty tail resolves to ["."];
// duplicates (same targetAbs) collapse.
export const resolveTargets = (argvTail) => {
	const positional = (argvTail ?? []).filter(
		(a) => a && !String(a).startsWith("--"),
	);
	const list = (positional.length ? positional : ["."]).map(resolveTarget);
	const seen = new Set();
	const targets = list.filter((t) =>
		seen.has(t.targetAbs) ? false : seen.add(t.targetAbs),
	);
	const projectRoots = [...new Set(targets.map((t) => t.projectRoot))];
	return {
		targets,
		root: targets[0].root,
		cwd: targets[0].cwd,
		projectRoots,
		projectRoot: projectRoots[0],
		targetLabel: targets.map((t) => t.target).join(" "),
		relOf: targets[0].relOf, // cwd-bound; identical across targets (same process cwd)
		underAny: (rp) => targets.some((t) => t.underTarget(rp)),
	};
};
