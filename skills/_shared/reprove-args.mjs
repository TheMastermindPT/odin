// reprove-args.mjs — reads a reprove-red.mjs call (the arguments before `--` as options,
// the rest as the command), and the report placeholders the command may hold. A call the
// parser rejects throws ReproveUsageError, so a caller can print its usage.
//
// Importable: parseArgs, ReproveUsageError, fillReport (a word with the report's path
// filled in) and GIT_LOCATION (the variables that point git at a repository, which the
// runner never gets, in any case).

import { repeatCount } from "./reprove-repeat.mjs";

// The variables that point git at a repository. The runner runs in the scratch copy, so a
// test that runs git there must find the scratch repository, never the caller's (a git
// hook sets GIT_INDEX_FILE and GIT_DIR). The one list: the fixture zoo's git scrubs it too.
export const GIT_LOCATION = new Set([
	"GIT_DIR",
	"GIT_WORK_TREE",
	"GIT_INDEX_FILE",
	"GIT_COMMON_DIR",
	"GIT_OBJECT_DIRECTORY",
	"GIT_ALTERNATE_OBJECT_DIRECTORIES",
	"GIT_PREFIX",
	"GIT_NAMESPACE",
]);

const DEFAULT_TIMEOUT_SECONDS = 600;

/** Where the command writes its report: `{report}`, or `{junit}`, its earlier name,
    still filled in so a call written before the rename keeps working. */
const REPORT_PLACEHOLDERS = ["{report}", "{junit}"];

/** True when `arg` names the report file. */
const namesReport = (arg) =>
	REPORT_PLACEHOLDERS.some((placeholder) => arg.includes(placeholder));

/** `arg` with every report placeholder replaced by the report's path. */
export const fillReport = (arg, path) =>
	REPORT_PLACEHOLDERS.reduce(
		(filled, placeholder) => filled.split(placeholder).join(path),
		arg,
	);

/** A call the argument parser rejects (an unknown option, a missing or bad value, a
    missing commit or command): broken like any other broken call, named so a caller can
    print its usage. */
export class ReproveUsageError extends Error {
	name = "ReproveUsageError";
}

/** One `--test <path>::<name>` value as `{ path, name, id }`. */
const parseTest = (value) => {
	const at = value.indexOf("::");
	if (at <= 0 || at + 2 >= value.length) {
		throw new ReproveUsageError(`--test needs <path>::<name>, got: ${value}`);
	}
	return {
		path: value.slice(0, at).replace(/\\/g, "/"),
		name: value.slice(at + 2),
		id: value,
	};
};

/** One `--env <NAME>=<value>` value, kept as given; a name that is not a variable name,
    or one that points git at a repository (the runner never gets those), is broken. */
const parseEnv = (value) => {
	const name = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(value)?.[1];
	if (name === undefined)
		throw new ReproveUsageError(`--env needs <NAME>=<value>, got: ${value}`);
	if (GIT_LOCATION.has(name.toUpperCase()))
		throw new ReproveUsageError(
			`--env cannot set ${name}: the runner never sees the caller's repository`,
		);
	return value;
};

/** A `--timeout` value as whole seconds; anything but a positive whole number is broken. */
const parseTimeout = (value) => {
	if (!/^[1-9]\d*$/.test(value)) {
		throw new ReproveUsageError(
			`--timeout needs a positive whole number of seconds, got: ${value}`,
		);
	}
	return Number(value);
};

/** A `--repeat` value as a whole number from 1 to 5; anything else, or a second
    `--repeat`, is broken. */
const parseRepeat = (parsed, value) => {
	if (parsed.repeat !== undefined)
		throw new ReproveUsageError("--repeat given more than once");
	const count = repeatCount(value);
	if (count === undefined)
		throw new ReproveUsageError(
			`--repeat needs a whole number from 1 to 5, got: ${value}`,
		);
	return count;
};

/** An `--expect` value, `red` or `green`; anything else, or a second `--expect`, is
    broken. */
const parseExpect = (parsed, value) => {
	if (parsed.expect !== undefined)
		throw new ReproveUsageError("--expect given more than once");
	if (value !== "red" && value !== "green")
		throw new ReproveUsageError(`--expect needs red or green, got: ${value}`);
	return value;
};

/** A `--language` value, `python` or `other`; anything else, or a second `--language`,
    is broken. */
const parseLanguage = (parsed, value) => {
	if (parsed.language !== undefined)
		throw new ReproveUsageError("--language given more than once");
	if (value !== "python" && value !== "other")
		throw new ReproveUsageError("--language must be python or other");
	return value;
};

/** A `--shadow` value, `two-sided` (reprove-shadow.mjs); anything else, or a second
    `--shadow`, is broken. */
const parseShadow = (parsed, value) => {
	if (parsed.shadow !== undefined)
		throw new ReproveUsageError("--shadow given more than once");
	if (value !== "two-sided")
		throw new ReproveUsageError(`--shadow needs two-sided, got: ${value}`);
	return value;
};

/** How each option stores its value. */
const OPTIONS = {
	"--shadow": (parsed, value) => {
		parsed.shadow = parseShadow(parsed, value);
	},
	"--expect": (parsed, value) => {
		parsed.expect = parseExpect(parsed, value);
	},
	"--language": (parsed, value) => {
		parsed.language = parseLanguage(parsed, value);
	},
	"--commit": (parsed, value) => {
		parsed.commit = value;
	},
	"--base": (parsed, value) => {
		parsed.base = value;
	},
	"--test": (parsed, value) => {
		parsed.tests.push(parseTest(value));
	},
	"--link": (parsed, value) => {
		parsed.links.push(value);
	},
	"--support": (parsed, value) => {
		parsed.supports.push(value.replace(/\\/g, "/"));
	},
	"--timeout": (parsed, value) => {
		parsed.timeout = parseTimeout(value);
	},
	"--in": (parsed, value) => {
		parsed.in = value;
	},
	"--env": (parsed, value) => {
		parsed.env.push(parseEnv(value));
	},
	"--repeat": (parsed, value) => {
		parsed.repeat = parseRepeat(parsed, value);
	},
};

/** A call that shadows a refactor pin is broken: the shadow judges a red. */
const refuseShadowedPin = ({ shadow, expect }) => {
	if (shadow !== undefined && expect === "green")
		throw new ReproveUsageError(
			"--shadow two-sided re-proves a red, not with --expect green",
		);
};

/** A parsed call missing its commit or command, or naming tests with no report, is broken. */
const requireComplete = ({ commit, tests, command, promisesReport }) => {
	if (commit === undefined)
		throw new ReproveUsageError("missing --commit <rev>");
	if (command.length === 0)
		throw new ReproveUsageError("missing command after --");
	if (tests.length > 0 && !promisesReport) {
		throw new ReproveUsageError("--test needs {report} in the command");
	}
};

/** The arguments before `--` as options, the rest as the command. Every option takes
    a value; an unknown option, a missing value or a bad value is broken. */
export const parseArgs = (argv) => {
	const split = argv.indexOf("--");
	const options = split === -1 ? argv : argv.slice(0, split);
	const parsed = {
		commit: undefined,
		base: undefined,
		tests: [],
		links: [],
		supports: [],
		env: [],
		timeout: DEFAULT_TIMEOUT_SECONDS,
		command: split === -1 ? [] : argv.slice(split + 1),
	};
	for (let i = 0; i < options.length; i += 2) {
		const [name, value] = [options[i], options[i + 1]];
		const store = Object.hasOwn(OPTIONS, name) ? OPTIONS[name] : undefined;
		if (!store) throw new ReproveUsageError(`unknown option: ${name}`);
		if (value === undefined)
			throw new ReproveUsageError(`${name} needs a value`);
		store(parsed, value);
	}
	// One answer to "does the command promise a report": `--test` needs it, and a Python
	// run's exit 1 is red only when it is kept (D8).
	parsed.promisesReport = [...parsed.command, ...parsed.env].some(namesReport);
	requireComplete(parsed);
	refuseShadowedPin(parsed);
	return parsed;
};
