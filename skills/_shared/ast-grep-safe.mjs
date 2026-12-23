// ast-grep-safe.mjs: the rules every ast-grep scan of Odin keeps, shared by the ratchet
// rules (src/ast-grep-run.ts, src/rule-export.ts) and the JS/TS facts (facts/js.mjs):
//
//   checkReadOnly   a mutate flag (`-U`, `--update-all`, `-i`, `--interactive`, `-r`,
//                   `--rewrite`) is refused before anything runs, and so is an argument
//                   holding a newline, which cmd.exe would cut
//   withoutIgnores  every `ast-grep-ignore` in a source is overwritten by a same-length
//                   inert word, so no comment hides code and every byte stays in place
//   NO_IGNORE       the arguments that turn every ignore file off
//
// Importable (pure): checkReadOnly, withoutIgnores, NO_IGNORE.

const MUTATE_FLAGS = new Set([
	"-U",
	"--update-all",
	"-i",
	"--interactive",
	"-r",
	"--rewrite",
]);

/** Throws when `args` holds a mutate flag or a newline. */
export const checkReadOnly = (args) => {
	const bad = args.find((arg) => MUTATE_FLAGS.has(arg) || arg.includes("\n"));
	if (bad !== undefined)
		throw new Error(`ast-grep is never run with ${JSON.stringify(bad)}`);
};

const IGNORE_TOKEN = Buffer.from("ast-grep-ignore");
const INERT_TOKEN = Buffer.from("odin-no-ignore!");

/** A copy of `bytes` with every `ast-grep-ignore` overwritten by the inert word. */
export const withoutIgnores = (bytes) => {
	const out = Buffer.from(bytes);
	for (
		let at = out.indexOf(IGNORE_TOKEN);
		at >= 0;
		at = out.indexOf(IGNORE_TOKEN, at)
	)
		INERT_TOKEN.copy(out, at);
	return out;
};

export const NO_IGNORE = [
	"hidden",
	"dot",
	"exclude",
	"global",
	"parent",
	"vcs",
].flatMap((kind) => ["--no-ignore", kind]);
