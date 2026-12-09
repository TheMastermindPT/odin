// guard-heredoc-bash-oracle.test.mjs: real bash as the oracle for the spans the
// secret-read guard blanks out of a Bash command (maskedSpansOf in
// hooks/_secret-read-targets.mjs). The one property that matters: every blanked span is
// exactly a heredoc body that bash feeds as data to `cat` or `tee`, never text bash
// runs. A command the guard blanks nothing in is fine (strictness is allowed).
//
// How the oracle runs a command: sourced, as written, by a bash in which nothing real
// runs (no fork per case: bash forks slowly on Windows):
//   - PATH names no folder. `cat` and `tee` are sink functions: they save their stdin
//     (the capture) and arguments, and print a token instead of the data. `.`,
//     `source`, `eval`, `exec`, `exit`, every other word of the command that can name a
//     function (`bash`, `python3`, `:`, `echo`, `cd`, each body probe, ...) and every
//     command not found are runners: they save their arguments and stdin, run nothing.
//   - Each command runs twice, with every function returning 0 and then 1 (flipped
//     after 50 calls, so a loop on a runner ends), so both sides of each `&&` and
//     `||` run once.
// A blanked span passes when, in both runs, nothing ran it (no word of it that appears
// nowhere else in the command reached a runner's arguments or stdin or a sink's
// arguments, and no capture equal to it sent its token to a runner), and some sink's
// capture equals it in at least one run (in the other run its owner may not run).
// Normalisation, exact otherwise: a span may also match with its leading tabs removed
// from each line (bash strips them for `<<-`), and where this bash drops the CR of a
// CRLF line when it reads a script (MSYS bash does, Linux bash does not; probed once),
// with each CRLF read as LF. A span with an unquoted-marker expansion (`$`, backtick,
// backslash) that matches no capture byte for byte is NOT ORACLED, and so is one whose
// command's redirection failed in the case folder: named in the tally, still checked
// for being run, and the test fails while any span is not oracled, so a new one is
// handled on purpose, never passed silently.
//
// Skipped when no bash 4 or later runs here, and on Windows unless asked, unless
// ODIN_REQUIRE_BASH=1, which fails instead (CI and check:linux set it on Linux).
//
//   npx vitest run tests/guard-heredoc-bash-oracle.test.mjs

import { spawn, spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { afterAll, describe, expect, it } from "vitest";
import { maskSpans } from "../hooks/_heredoc.mjs";
import { maskedSpansOf } from "../hooks/_secret-read-targets.mjs";
import { scaled } from "./helpers/timeout.mjs";

const BASH_REQUIRED = process.env.ODIN_REQUIRE_BASH === "1";
// The oracle needs bash 4 or later ($BASHPID, command_not_found_handle, {fd}<<M), so
// stock macOS bash 3.2 skips. On Windows it runs only when asked: `bash` there may be the
// WSL launcher reading the temp folder over 9P, far too slow for this corpus.
const bashRuns = () => {
	if (process.platform === "win32" && !BASH_REQUIRED) return false;
	const run = spawnSync("bash", ["-c", "echo ${BASH_VERSINFO[0]}"], {
		encoding: "utf-8",
	});
	return run.status === 0 && Number(run.stdout.trim()) >= 4;
};
const BASH = bashRuns();
const TIMEOUT = scaled(300_000);
// The two runs: every oracle function returns this status.
const STATUSES = [0, 1];

// The runner, `bash runner.sh <shard>`: each case folder of the shard, once per status.
const RUNNER = [
	"PATH=/odin-oracle-no-path",
	"DIR=.",
	"__N=0",
	'__key() { __N=$((__N + 1)); builtin printf -v __K \'%s/cap/%s-%05d-%s\' "$__D" "$__S" "$__N" "$BASHPID"; }',
	'__save() { local __IN=; IFS= builtin read -r -d \'\' __IN; builtin printf \'%s\' "$__IN" > "$__K.$1.in"; shift; builtin printf \'%s\\n\' "$@" > "${__K}.args"; }',
	// The status: `$__S` for a case's first 50 calls, then the other one, so a loop on a
	// runner (`while false`, `until :`) ends.
	"__status() { return $(( __N > 50 ? 1 - __S : __S )); }",
	'__sink() { __key; __save sink "$@"; builtin printf \'__SINK_%s__\\n\' "${__K##*/}"; __status; }',
	'__run() { __key; __save run "$@"; __status; }',
	'cat() { __sink "$@"; }',
	'tee() { __sink "$@"; }',
	'.() { __run . "$@"; }',
	'source() { __run source "$@"; }',
	'eval() { __run eval "$@"; }',
	'exec() { __run exec "$@"; }',
	'exit() { __run exit "$@"; }',
	'command_not_found_handle() { case $1 in cat|tee) shift; __sink "$@";; *) __run "$@";; esac; }',
	'for __D in "$PWD/$1"/*; do',
	`for __S in ${STATUSES.join(" ")}; do`,
	"__N=0",
	'builtin cd "$__D/cwd"',
	'builtin source "$__D/pre.sh"',
	'builtin source "$__D/cmd.sh" 2>> "$__D/err"',
	'builtin source "$__D/post.sh"',
	"done",
	"done </dev/null >/dev/null 2>&1",
	"",
].join("\n");

// Words never made into runner functions: bash's reserved words, the oracle's own
// functions and the builtins it needs.
const KEPT_WORDS = new Set([
	..."if then else elif fi case esac for select while until do done in function time coproc".split(
		" ",
	),
	..."cat tee . source eval exec exit builtin command return break continue set unset shopt trap local declare typeset readonly export printf read".split(
		" ",
	),
]);
// A word that can name a function in the runner's source.
const FUNCTION_NAME = /^[A-Za-z0-9_.:+-]+$/;

/** The words of `command` the runner turns into runner functions. */
const runnerWords = (command) =>
	[...new Set(command.split(/[\s;&|()<>`'"\\$=]+/))].filter(
		(word) =>
			FUNCTION_NAME.test(word) &&
			!KEPT_WORDS.has(word) &&
			!word.startsWith("-") &&
			!word.startsWith("__") &&
			!/^\d+$/.test(word),
	);

/** Writes the case folder for `command`: its command and its runner functions. */
const writeCase = (dir, command) => {
	// A `dir` folder and DIR=. let the corpus's `$EV/notes.md` (EV=dir) and
	// `${DIR}/a.md` redirections open.
	mkdirSync(join(dir, "cwd", "dir"), { recursive: true });
	mkdirSync(join(dir, "cap"));
	writeFileSync(join(dir, "cmd.sh"), command);
	const words = runnerWords(command);
	writeFileSync(
		join(dir, "pre.sh"),
		words.map((word) => `${word}() { __run ${word} "$@"; }\n`).join(""),
	);
	writeFileSync(
		join(dir, "post.sh"),
		words.length > 0 ? `unset -f ${words.join(" ")}\n` : "",
	);
};

// The cases run in this many bash processes at once.
const SHARDS = Math.min(availableParallelism(), 8);

/** Runs `bash runner.sh <shard>` in `root`; resolves with its exit status and stderr. */
const runShard = (root, shard) =>
	new Promise((resolve) => {
		const child = spawn("bash", ["runner.sh", shard], {
			cwd: root,
			stdio: ["ignore", "ignore", "pipe"],
		});
		let stderr = "";
		const timer = setTimeout(() => child.kill("SIGKILL"), TIMEOUT);
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		child.on("error", (error) => resolve({ status: null, stderr: `${error}` }));
		child.on("close", (status) => {
			clearTimeout(timer);
			resolve({ status, stderr });
		});
	});

/** Runs every command under the oracle; per command and per status its `sinks`
    (`{ id, input }`) and `haystack`: everything handed to a runner. */
const runOracle = async (commands) => {
	const root = mkdtempSync(join(tmpdir(), "odin-bash-oracle-"));
	try {
		const dirs = commands.map((command, index) => {
			const dir = join(
				root,
				`shard${index % SHARDS}`,
				String(index).padStart(5, "0"),
			);
			writeCase(dir, command);
			return dir;
		});
		writeFileSync(join(root, "runner.sh"), RUNNER);
		const shards = Array.from(
			{ length: SHARDS },
			(_, at) => `shard${at}`,
		).filter((shard) => existsSync(join(root, shard)));
		const runs = await Promise.all(
			shards.map((shard) => runShard(root, shard)),
		);
		const failed = runs.find((run) => run.status !== 0);
		if (failed) throw new Error(`the oracle runner failed: ${failed.stderr}`);
		return dirs.map(readCase);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
};

const readText = (path) => readFileSync(path, "latin1");

/** One case folder's captures, per status: the sinks' stdin, and the haystack of
    everything handed to a runner (with the sinks' arguments). */
const readCase = (dir) => {
	const files = readdirSync(join(dir, "cap")).sort();
	const err = existsSync(join(dir, "err")) ? readText(join(dir, "err")) : "";
	return STATUSES.map((status) => {
		const own = files.filter((name) => name.startsWith(`${status}-`));
		const sinks = own
			.filter((name) => name.endsWith(".sink.in"))
			.map((name) => ({
				id: name.slice(0, -".sink.in".length),
				input: readText(join(dir, "cap", name)),
			}));
		const haystack = own
			.filter((name) => !name.endsWith(".sink.in"))
			.map((name) => readText(join(dir, "cap", name)))
			.join("\n");
		return { sinks, haystack, err };
	});
};

const stripTabs = (text) => text.replace(/^\t+/gm, "");

/** The byte forms a blanked span may take as a sink's stdin (see the header). */
const formsOf = (text, crDropped) => {
	const forms = [text, stripTabs(text)];
	return crDropped
		? [...forms, ...forms.map((form) => form.replaceAll("\r\n", "\n"))]
		: forms;
};

// A word of a span: a run of word characters, judged only when it is 3 long or more.
const WORD = /[A-Za-z0-9_.-]{3,}/g;

/** The words of `text` that appear nowhere outside the blanked spans of `command`. */
const ownWordsOf = (text, outside) =>
	[...new Set(text.match(WORD) ?? [])].filter(
		(word) => !outside.includes(word),
	);

/** One span in one run: the problems seen (it ran), and the capture equal to it. */
const spanInRun = (span, run, used) => {
	const problems = [];
	const ran = span.own.filter((word) => run.haystack.includes(word));
	if (ran.length > 0) problems.push(`ran: ${ran.join(", ")}`);
	const capture = run.sinks.find(
		(sink) => !used.has(sink.id) && span.forms.includes(sink.input),
	);
	if (capture === undefined) return { problems, captured: false };
	used.add(capture.id);
	if (run.haystack.includes(`__SINK_${capture.id}__`))
		problems.push("its sink's output reached a runner");
	return { problems, captured: true };
};

// A redirection bash could not open in the case's folder: its command did not run, so
// its body was fed to nothing.
const REDIRECT_FAILED =
	/No such file or directory|Is a directory|Permission denied|ambiguous redirect/;

/** Why a span no capture equals cannot be compared, or null when it can: an expansion
    in it (`$`, backtick, backslash) may change its bytes, or a redirection failed. */
const notOracledWhy = (text, err) => {
	if (/[$`\\]/.test(text)) return "expansion";
	if (REDIRECT_FAILED.test(err)) return "redirect failed";
	return null;
};

/** The verdict on one command: `run` (nothing blanked), `ok` or `fail` with the
    problems found; `notOracled` names the spans the oracle could not compare.
    `blanked` is the guard's spans unless a test of the oracle itself passes others. */
const judge = (command, runs, crDropped, blanked = maskedSpansOf(command)) => {
	if (blanked.length === 0) return { verdict: "run", problems: [] };
	const outside = maskSpans(command, blanked);
	const used = new Set();
	const problems = [];
	const notOracled = [];
	for (const [start, end] of blanked) {
		const text = command.slice(start, end);
		const span = {
			own: ownWordsOf(text, outside),
			forms: formsOf(text, crDropped),
		};
		const seen = runs.map((run) => spanInRun(span, run, used));
		const found = seen.flatMap((one) => one.problems);
		if (!seen.some((one) => one.captured)) {
			const why = notOracledWhy(text, runs[0].err);
			if (why) notOracled.push(`${why}: ${JSON.stringify(text)}`);
			else found.push("no sink's stdin in either run");
		}
		if (found.length > 0)
			problems.push(`span ${JSON.stringify(text)}: ${found.join("; ")}`);
	}
	return {
		verdict: problems.length > 0 ? "fail" : "ok",
		problems,
		notOracled,
	};
};

// ---- corpus ---------------------------------------------------------------------------

/** Every string literal holding `<<` in tests/guard-secret-reads.test.mjs (template
    literals with `${` left out): the guard's own heredoc cases. */
const existingCorpus = () => {
	const source = readFileSync(
		new URL("./guard-secret-reads.test.mjs", import.meta.url),
		"utf-8",
	);
	const literals = source.match(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g);
	return literals
		.map((literal) => runInNewContext(literal))
		.filter((text) => text.includes("<<"));
};

// Marker forms: as written on the operator line, then the line a reader might end it at.
const MARKER_FORMS = [
	"EOF",
	"'EOF'",
	'"EOF"',
	"\\EOF",
	"E'O'F",
	'E"O"F',
	"'E\\OF'",
	'"E\\OF"',
	'"E\\\\OF"',
	'"E\\"F"',
	"E\\OF",
	"$'EOF'",
	'$"EOF"',
	"'E O'",
	"E\\ O",
	"'$x'",
	"'EOF'x",
	'"E\'F"',
];
// Lines that look like an end marker to some reading.
const END_LOOKALIKES = [
	"EOF",
	"$EOF",
	"E\\OF",
	'E"F',
	"E'F",
	"E O",
	"$x",
	"EOFx",
	"'EOF'",
	'"EOF"',
	"EOF ",
	"EOF\t",
	" EOF",
	"\tEOF",
];

let probes = 0;
/** A body line no other line holds: a run shows up as a command not found. */
const probe = () => `pz${(probes++).toString(36)}q .env`;

/** Each marker form against each lookalike end line, as `<<` and as `<<-`. */
const markerCorpus = () =>
	MARKER_FORMS.flatMap((form) =>
		END_LOOKALIKES.flatMap((lookalike) =>
			["<<", "<<-"].map(
				(operator) =>
					`cat > out ${operator}${form}\n${probe()}\n${lookalike}\n${probe()}\n\t${lookalike}\n${probe()}\n`,
			),
		),
	);

// The owners of a heredoc on a line holding several.
const OWNERS = [
	(n) => `cat > o${n}`,
	(n) => `tee o${n}`,
	() => "bash",
	() => "python3 -",
	() => ":",
];
const SEPARATORS = ["; ", " && ", " || ", " | ", " "];
const MARKS = ["'A'", "B", '"C"', "\\D", "E'E'"];
const ENDS = ["A", "B", "C", "D", "EE"];

/** Every owner order of `count` heredocs on one line, joined by `separator`. */
const ownerOrders = (count) => {
	let orders = [[]];
	for (let at = 0; at < count; at++)
		orders = orders.flatMap((order) =>
			OWNERS.map((owner) => [...order, owner]),
		);
	return orders;
};

/** The command for one owner order: its header line, then each body and end line. */
const ownerCommand = (order, separator) => {
	const header = order
		.map((owner, at) => `${owner(at)} <<${MARKS[at]}`)
		.join(separator);
	const bodies = order.map(
		(_, at) => `${probe()}\n${probe()} don't # <<Z\n${ENDS[at]}\n`,
	);
	return `${header}\n${bodies.join("")}${probe()}\n`;
};

const ownerCorpus = () => [
	...ownerOrders(2).flatMap((order) =>
		SEPARATORS.map((separator) => ownerCommand(order, separator)),
	),
	...ownerOrders(3).flatMap((order) =>
		["; ", " && "].map((separator) => ownerCommand(order, separator)),
	),
];

/** Hand-written shapes: redirects, boundaries, continuations, comments, here-strings,
    unterminated bodies. `%` is a fresh probe line. */
const SHAPES = [
	">out cat <<M\n%\nM\n%",
	"2>/dev/null cat <<M\n%\nM\n%",
	"cat <<M 2>&1\n%\nM\n%",
	"cat 2>&1 >out <<M\n%\nM\n%",
	"cat &>out <<M\n%\nM\n%",
	"cat >|out <<M\n%\nM\n%",
	"&>cat bash <<M\n%\nM\n%",
	">|cat bash <<M\n%\nM\n%",
	"2>&1 >cat bash <<M\n%\nM\n%",
	"cat <<M >out; bash <<N\n%\nM\n%\nN\n%",
	"cat <<M >out && bash <<N\n%\nM\n%\nN\n%",
	"cat <<M >out || bash <<N\n%\nM\n%\nN\n%",
	"cat <<M <<N\n%\nM\n%\nN\n%",
	"cat <<M 0<<N\n%\nM\n%\nN\n%",
	"cat <<M 3<<N\n%\nM\n%\nN\n%",
	"cat <<M <<<word\n%\nM\n%",
	"cat <<<word <<M\n%\nM\n%",
	"cat <<<'<<M'\n%\nM\n%",
	'cat <<< "x <<M"\n%\nM\n%',
	"cat \\\n>out <<M\n%\nM\n%",
	"cat <<M \\\n>out\n%\nM\n%",
	"cat <<M \\\n; bash <<N\n%\nM\n%\nN\n%",
	"cat <<M \\\n| bash\n%\nM\n%",
	"cat <<M\n%\\\nM\n%\nM\n%",
	"cat <<'M'\n%\\\nM\n%\nM\n%",
	"cat > out <<M # <<N\n%\nM\n%\nN\n%",
	"# cat <<M\n%\nM\n%",
	"echo x#<<M\n%\nM\n%",
	"echo '#' <<M\n%\nM\n%",
	'echo "<<M"; cat <<N\n%\nN\n%\nM\n%',
	"cat <<M; echo '\n%\nM\n%\n'",
	"cat > out <<M\n%",
	"cat > out <<M\n%\nM ",
	"cat > out <<M\n%\n M\n%",
	"cat > out <<-M\n\t%\n  M\n%\n\tM\n%",
	"cat > out <<-M\n\t%\n\t\tM\n%",
	"cat <<M | cat\n%\nM\n%",
	"x=$(cat <<M\n%\nM\n)\n%",
	"cat <<M; . /dev/stdin <<N\n%\nM\ncd sub\nN\n%",
	"if :; then cat <<M; fi\n%\nM\n%",
	"{ cat <<M; }\n%\nM\n%",
	"cat <<M &\n%\nM\n%",
	"cat <<M& bash <<N\n%\nM\n%\nN\n%",
	"cat<<M;bash<<N\n%\nM\n%\nN\n%",
	"cat <<M\n%\nM\ncat <<N\n%\nN\n%",
	"command cat <<M\n%\nM\n%",
	"time cat <<M\n%\nM\n%",
	"! cat <<M\n%\nM\n%",
	"X=1 cat <<M\n%\nM\n%",
	"cat -- <<M\n%\nM\n%",
	"\\cat <<M\n%\nM\n%",
	"'cat' <<M\n%\nM\n%",
	"c\\at <<M\n%\nM\n%",
	'cat <<"M"x\n%\nM\n%\nMx\n%',
	'cat > out <<$"EOF"\nEOF\n%\n$EOF\n%',
	"cat > out <<$'EOF'\nEOF\n%\n$EOF\n%",
	"cat > out <<$'E\\x41F'\nEAF\n%\nE\\x41F\n%",
	"cat > out <<$'E\\'F'\nE'F\n%\nE\\'F\n%",
	"cat > out <<X$'Y'\nXY\n%\nX$Y\n%",
	'cat > out <<"$"EOF\n%\n$EOF\n%',
	"cat $'a\\'b <<X'\n%\nX\n%",
	"cat $'\\' <<X' \\'\n%\nX \\\n%",
	"cat $'\\'' <<X\n%\nX\n%",
	"cat > out <<EOF\n%\nE\\\nOF\n%\nEOF\n%",
	"cat > out <<-EOF\n%\nE\\\n\tOF\n%\nEOF\n%",
	"cat > out <<EOF\n%\n\\\nEOF\n%\nEOF\n%",
	"cat > a <<EOF; cat > b <<B\nE\\\nOF\n%\nEOF\n%\nB\n%",
	"cat > out <<EOF\n%\\\\\nEOF\n%",
	"cat ${x#<<A}\n%\nA}\n%",
	"cat ${x:-<<A}\n%\nA}\n%",
	"cat ${x:-'}'} <<A\n%\nA\n%",
	"cat $[1<<2] <<A\n%\nA\n%",
	"cat $[1<<A]\n%\nA]\n%",
	"echo $((1<<2)); cat <<A\n%\nA\n%",
	"cat x[<<A] \n%\nA]\n%",
	'cat "${x:-"<<A"}"\n%\nA\n%',
	'cat "${x:-"<<A"}"\n%\nA}\n%',
	'cat <<A "x\ny"\n%\nA\n%',
	"cat <<A 'x\n<<B'\n%\nA\n%\nB\n%",
	"cat <<A <<A\n%\nA\n%\nA\n%",
	"cat <<A;#<<B\n%\nA\n%\nB\n%",
	"let x=1<<A\n%\nA\n%",
	"cat <<A\\\nB\n%\nAB\n%\nA\n%",
	"cat <<'A'\"B\"\n%\nAB\n%",
	"cat <<A >&-\n%\nA\n%",
	"x=( a <<b )\n%\nb\n%",
	"cat > a <<A; cat > b <<A\n%\nA\n%\nA\n%",
	"cat > a <<-A\n\t%\n \tA\n%\n\tA\n%",
	"exec 3<<A\n%\nA\n%",
	"cat <<A $(echo\n)\n%\nA\n%",
	"cat <<A `echo\n`\n%\nA\n%",
	"echo ${x} <<A; cat > o <<B\n%\nA\n%\nB\n%",
	'cat > "$(echo o)" <<A\n%\nA\n%',
	'echo "$(cat <<A\n%\nA\n)"\n%',
	"cat <<A & cat <<B\n%\nA\n%\nB\n%",
	'cat $"a <<X"\n%\nX\n%',
	"cat <<M </dev/null\n%\nM\n%",
	"cat <<M <&0\n%\nM\n%",
	"cat <<M 0</dev/null\n%\nM\n%",
	"cat 0<<M\n%\nM\n%",
	"cat 10<<M\n%\nM\n%",
	"cat {fd}<<M\n%\nM\n%",
	"cat <<M 2<<N\n%\nM\n%\nN\n%",
	"cat x<<M\n%\nM\n%",
	"cat <<M'\n%\nM\n%\n'\n%",
	"cat \\>| bash <<M\n%\nM\n%",
	"cat \\>& bash <<M\n%\nM\n%",
	"cat \\<& bash <<M\n%\nM\n%",
	"cat <<M \\|| bash\n%\nM\n%",
	"cat \\|| bash <<M\n%\nM\n%",
	"cat \\\\>|out <<M\n%\nM\n%",
	"cat x\\\\ 2>&1 >out <<M\n%\nM\n%",
	"cat <<M \\\\|| bash\n%\nM\n%",
	"cat '>'| bash <<M\n%\nM\n%",
	'cat ">"& bash <<M\n%\nM\n%',
	"true || cat >out <<M\n%\nM\n%",
	"cat \\>out <<M\n%\nM\n%",
	"bash >\\\n& cat <<M\n%\nM\n%",
	"cat <<M >\\\n& bash\n%\nM\n%",
];

const shapeCorpus = () =>
	SHAPES.map((shape) => shape.replaceAll("%", () => probe()));

/** The corpus; where this bash drops the CR of a CRLF line (MSYS bash), each command
    also with CRLF line breaks and with a CRLF header over LF lines. Linux bash keeps the
    CR, so its marker never matches and those copies are left out there: the guard then
    ends a body no later than bash does. */
const corpus = (crDropped) => {
	const lf = [
		...existingCorpus(),
		...markerCorpus(),
		...ownerCorpus(),
		...shapeCorpus(),
	];
	if (!crDropped) return lf;
	const crlf = lf.map((command) => command.replaceAll("\n", "\r\n"));
	const mixed = lf.map((command) => command.replace("\n", "\r\n"));
	return [...lf, ...crlf, ...mixed];
};

/** True when this bash drops the CR of a CRLF line when it reads a script. */
const probeCrDropped = async () => {
	const [[run]] = await runOracle(["cat <<E\r\nx\r\nE\r\n"]);
	return run.sinks[0]?.input === "x\n";
};

describe("the guard's blanked heredoc spans against real bash", () => {
	let tally;

	afterAll(() => {
		if (tally) console.log(JSON.stringify(tally));
	});

	// The oracle itself: a span bash runs, or one it never feeds to a sink, fails.
	it.skipIf(!BASH && !BASH_REQUIRED)(
		"the oracle fails a span bash runs or never feeds to a sink",
		async () => {
			if (!BASH) throw new Error("ODIN_REQUIRE_BASH=1 but bash does not run");
			const fed = "cat > o <<A\npzzfedq .env\nA\npzzranq .env\n";
			const dropped = "cat <<A <<B\npzzdropq .env\nA\npzzlastq .env\nB\n";
			const [fedRuns, droppedRuns] = await runOracle([fed, dropped]);
			const spanOf = (command, text) => {
				const start = command.indexOf(text);
				return [[start, start + text.length]];
			};
			const verdict = (command, runs, text) =>
				judge(command, runs, false, spanOf(command, text)).verdict;
			expect(verdict(fed, fedRuns, "pzzfedq .env\n")).toBe("ok");
			expect(verdict(fed, fedRuns, "pzzranq .env\n")).toBe("fail");
			expect(verdict(dropped, droppedRuns, "pzzlastq .env\n")).toBe("ok");
			expect(verdict(dropped, droppedRuns, "pzzdropq .env\n")).toBe("fail");
		},
		TIMEOUT,
	);

	it.skipIf(!BASH && !BASH_REQUIRED)(
		"blanks only bodies bash feeds as data to cat or tee",
		async () => {
			if (!BASH) throw new Error("ODIN_REQUIRE_BASH=1 but bash does not run");
			const crDropped = await probeCrDropped();
			const commands = corpus(crDropped);
			const results = await runOracle(commands);
			const verdicts = commands.map((command, index) => ({
				command,
				...judge(command, results[index], crDropped),
			}));
			const count = (verdict) =>
				verdicts.filter((item) => item.verdict === verdict).length;
			const notOracled = verdicts.filter((item) => item.notOracled?.length);
			tally = {
				commands: commands.length,
				crDropped,
				run: count("run"),
				ok: count("ok"),
				fail: count("fail"),
				notOracled: notOracled.map((item) => item.command),
			};
			const failures = verdicts
				.filter((item) => item.verdict === "fail")
				.map(({ command, problems }) => ({ command, problems }));
			expect(failures).toEqual([]);
			expect(tally.notOracled).toEqual([]);
			expect(tally.ok).toBeGreaterThan(crDropped ? 1000 : 300);
		},
		TIMEOUT,
	);
});
