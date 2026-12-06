// host-env.ts — the few host keys a spawned node, git and cmd need to start, for tests
// that build a child's environment from scratch (never a spread of process.env).

const HOST_KEYS = [
	"SYSTEMROOT",
	"WINDIR",
	"COMSPEC",
	"PATHEXT",
	"TEMP",
	"TMP",
	"TMPDIR",
	"HOME",
	"USERPROFILE",
	"NODE_V8_COVERAGE",
];

/** `HOST_KEYS` as this process spells them (Windows keeps `SystemRoot`), set ones only. */
export const hostBasics = (): NodeJS.ProcessEnv => {
	const out: NodeJS.ProcessEnv = {};
	for (const name of HOST_KEYS) {
		const key = Object.keys(process.env).find((k) => k.toUpperCase() === name);
		if (key !== undefined) out[key] = process.env[key];
	}
	return out;
};
