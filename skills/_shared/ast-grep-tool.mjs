// ast-grep-tool.mjs: what Odin tells a person about ast-grep: the oldest version it can
// use and how to install it. The one source of `odin doctor` and `odin init`
// (src/doctor-ast-grep.ts, src/doctor-tools.ts) and of the message a run without a usable
// ast-grep stops with (facts/js-session.mjs).
//
// AST_GREP_MIN_VERSION was found by running the rules of facts/js-rules.mjs with older
// releases over one sample: 0.23.1 is the first that leaves a comment out when it counts a
// call's arguments. An older one exits 0 with a wrong answer, so facts/js.mjs puts a known
// line in every scan and checks it.
//
// Importable (pure): AST_GREP_MIN_VERSION, AST_GREP_INSTALL, astGrepInstall, isOldAstGrep,
// astGrepNeeded.

export const AST_GREP_MIN_VERSION = "0.23.1";

/** The install command per platform and the page for any other
    (ast-grep.github.io guide/quick-start.md, checked 2026-11-30 through Context7). */
export const AST_GREP_INSTALL = {
	win32: "npm i @ast-grep/cli -g",
	darwin: "brew install ast-grep",
	linux: "npm i @ast-grep/cli -g",
	page: "https://ast-grep.github.io/guide/quick-start.html",
};

/** How to install ast-grep on `platform`: a command, else the page. */
export const astGrepInstall = (platform = process.platform) =>
	AST_GREP_INSTALL[platform] ?? AST_GREP_INSTALL.page;

const numbersOf = (version) =>
	version
		.split(/[.-]/)
		.slice(0, 3)
		.map((part) => Number.parseInt(part, 10) || 0);

/** True when `version` is older than AST_GREP_MIN_VERSION. */
export const isOldAstGrep = (version) => {
	const [have, need] = [version, AST_GREP_MIN_VERSION].map(numbersOf);
	const at = need.findIndex((part, i) => part !== have[i]);
	return at >= 0 && (have[at] ?? 0) < need[at];
};

/** The one line that says ast-grep is needed, `why` none is usable, and what to do. */
export const astGrepNeeded = (why) =>
	`Odin needs ast-grep ${AST_GREP_MIN_VERSION} or newer to read JavaScript and TypeScript tests: ${why}. Install it outside the repository: ${astGrepInstall()}`;
