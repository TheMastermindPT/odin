// ast-grep-langs.mjs: the file extensions ast-grep's built-in languages read with no
// --lang (it picks a file's language by these, and skips any other file without a word).
// Checked against ast-grep 0.44.0 by running it with no --lang over one file per
// extension: it reads dart, scss, tf and tfvars, and never reads zig, md, markdown or
// a `.sh.in` file. tests/ast-grep-langs.test.mjs repeats that check against the
// installed binary and fails when the table disagrees.

import { extname } from "node:path";

/** The ast-grep version the table was last checked against. */
export const AST_GREP_CHECKED_VERSION = "0.44.0";

/** Every extension ast-grep reads with no --lang, lower case, no dot. */
export const AST_GREP_ALL_EXTS = new Set(
	[
		"bash bats cgi command env fcgi ksh sh tmux tool zsh",
		"c h cc hpp cpp c++ hh cxx cu ino cs css scss dart ex exs go hs hcl tf tfvars",
		"html htm xhtml java cjs js mjs jsx json kt ktm kts lua nix php py py3 pyi bzl",
		"rb rbw gemspec rs scala sc sbt sol swift ts cts mts tsx yml yaml",
	]
		.join(" ")
		.split(" "),
);

/** True when ast-grep has a built-in language for `file`'s extension. */
export const hasAstGrepLang = (file) =>
	AST_GREP_ALL_EXTS.has(extname(file).slice(1).toLowerCase());
