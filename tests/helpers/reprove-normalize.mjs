// reprove-normalize.mjs — a reprove-red output with its per-run parts (temporary
// folders, commit SHAs, the node executable) replaced by fixed names, so two runs in
// different throwaway repositories compare byte for byte.

import { execFileSync } from "node:child_process";
import { realPosix } from "../../skills/_shared/real-path.mjs";

const SCRATCH = /[^\s"'=]*?odin-reprove-scratch-[A-Za-z0-9]+/g;

// A rerun tail shell-quotes a word only when it needs quotes: a Windows path (with
// backslashes) does, a POSIX one does not. Once the path is a placeholder the quotes
// carry nothing, so they are dropped and both systems compare alike.
const QUOTED_PLACEHOLDER = /'(<(?:node|tmp:\d+)>[^'\s]*)'/g;

/** `value` with the shell quotes around a placeholder word dropped. */
export const unquotePlaceholders = (value) =>
	value.replace(QUOTED_PLACEHOLDER, "$1");

/** A normalizer for outputs of `repo`: each throwaway folder becomes `<tmp:N>` in the
    order first seen (one N however the folder is spelled), its commit `<commit>` (its first 12 characters `<short>`) and
    that commit's parent `<base>`, `node`
    `<node>`, and every backslash a slash. */
export const normalizerFor = (repo, commit) => {
	const base = execFileSync("git", ["rev-parse", `${commit}^`], {
		cwd: repo,
		encoding: "utf-8",
	}).trim();
	const folders = new Map();
	const text = (value) =>
		unquotePlaceholders(
			value
				.replaceAll(process.execPath, "<node>")
				.replace(SCRATCH, (folder) => {
					// By its real path: a folder named through a link (macOS's /var) and
					// by its real one is still one folder.
					const key = realPosix(folder).toLowerCase();
					if (!folders.has(key)) folders.set(key, `<tmp:${folders.size}>`);
					return folders.get(key);
				})
				.replace(/\\/g, "/")
				.replaceAll(commit, "<commit>")
				.replaceAll(base, "<base>")
				.replaceAll(commit.slice(0, 12), "<short>"),
		);
	const deep = (value) => {
		if (typeof value === "string") return text(value);
		if (Array.isArray(value)) return value.map(deep);
		if (value && typeof value === "object")
			return Object.fromEntries(
				Object.entries(value).map(([key, item]) => [key, deep(item)]),
			);
		return value;
	};
	return deep;
};
