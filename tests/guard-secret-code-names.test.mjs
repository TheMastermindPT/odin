// guard-secret-code-names.test.mjs: the secret-read guard (hooks/guard-secret-reads.mjs)
// on names of code that look like secret files (`runner.env`, `event.key`). Such a name
// counts only when that file exists, when a program fed to python or node writes it only
// as code, or in text written by cat or tee. In quotes, on its own line, after another
// word, in a shell body and on the command line it is still judged by name.
//
//   npx vitest run tests/guard-secret-code-names.test.mjs

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { decide } from "../hooks/guard-secret-reads.mjs";
import { scaled } from "./helpers/timeout.mjs";

const deps = { repoRoot: () => null, isTracked: () => false };
let base;
let empty;
let full;
beforeAll(() => {
	base = mkdtempSync(join(tmpdir(), "odin-code-names-"));
	empty = join(base, "empty");
	full = join(base, "full");
	mkdirSync(join(empty, "sub"), { recursive: true });
	mkdirSync(join(full, "sub"), { recursive: true });
	for (const name of ["runner.env", "process.env", "sub/item.key"])
		writeFileSync(join(full, name), "x");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

const run = (command, cwd = empty, tool_name = "Bash") =>
	decide({ tool_name, tool_input: { command }, cwd }, deps);
const python = (line) => `cd sub && python - <<'EOF'\n${line}\nEOF`;
const node = (line) => `node --input-type=module - <<'EOF'\n${line}\nEOF`;

describe("names of code in a program or a written text", () => {
	it.each([
		[
			"an attribute in python",
			python("env = os.environ if run.env is None else run.env"),
		],
		[
			"an index before the name",
			python("if flagged and flagged[0].key is not None:"),
		],
		[
			"code inside a python patch string",
			python("new = '''\n  if (event.key !== \"F6\") return;\n'''"),
		],
		[
			"a private field and ?.",
			python("s = '''\n if (this.#last?.key === plan.key) {\n'''"),
		],
		["a spread", node("const o = { ...process.env, ...runner.env };")],
		["a spread of a plain name", node("const o = { ...process.env, ...env };")],
		["no argument at all", "python3 <<'EOF'\nprint(player.key )\nEOF"],
		["flags only", "python -I -u <<'EOF'\nprint(player.key )\nEOF"],
		["arguments after the -", "node - a b <<'EOF'\nuse( player.key )\nEOF"],
		["piped output", "python3 - <<'EOF' | head -5\nprint(player.key )\nEOF"],
		[
			"after a substitution",
			"T=$(mktemp -d); node - <<'EOF'\nuse(a.env )\nEOF",
		],
		[
			"a backtick template under a quoted marker",
			node("const s = `x`; go( runner.env );"),
		],
		[
			"errors joined to a pipe",
			"python3 <<'EOF' 2>&1 | head\nprint(player.key )\nEOF",
		],
		[
			"backticks around a name in a text written after a cd",
			"cd sub && cat > a.md <<'EOF'\nit's the text `player.key` here\nEOF",
		],
		[
			"a file written after a cd",
			"cd sub && cat > a.mjs <<'EOF'\nif (event.key !== \"Escape\") return;\nEOF",
		],
		[
			"a ?. in a file written with no cd",
			"cat > a.mjs <<'EOF'\nuse( this.#last?.key )\nEOF",
		],
	])("no decision: %s", (_name, command) => {
		expect(run(command)).toBe(null);
	});

	it.each([
		["a keyword argument in python", python("print(dict(env=g.env))")],
		["an assignment in python", python("k=s.key\nprint(k)")],
		["an assignment in node", node("x=g.env;")],
	])("no decision: %s", (_name, command) => {
		expect(run(command)).toBe(null);
	});

	it("an assigned name is denied when a file of that name is really there", () => {
		expect(run(node("x=runner.env;"), full)).not.toBe(null);
		expect(run(python("k=item.key"), full)).not.toBe(null);
	});

	it("is denied when a file of that name is really there", () => {
		expect(run(node("use( runner.env )"), full)).not.toBe(null);
	});

	it("is denied when the file is in the folder the cd names", () => {
		expect(run(python("use( item.key )"), full)).not.toBe(null);
	});
});

describe("what is still denied by name, with no such file there", () => {
	it.each([
		["a quoted name in python", python("print(open('server.key').read())")],
		["a quoted name in node", node('readFileSync("prod.env")')],
		[
			"a quoted name after an apostrophe in a comment",
			python("# don't\nopen('server.key')"),
		],
		[
			"a quoted name between backticks in a program",
			node("const s = `x ${read('server.key')} y`;"),
		],
		["a path in a program", python("x = certs/server.key")],
		["a name with a dash", python("x = my-server.key")],
		["a bare .env in a program", python("# see .env")],
		["a shell body", "bash <<'EOF'\ngit show HEAD -- server.key\nEOF"],
		["an unknown command's body", "$CMD <<'EOF'\ncat server.key\nEOF"],
		[
			"a shell fed by another command too",
			"cat x | bash <<'EOF'\ncat server.key\nEOF",
		],
		[
			"a shell after a pipe from python",
			"python gen.py | bash <<'EOF'\ncat server.key\nEOF",
		],
		[
			"a shell in a substitution of node's arguments",
			"node show.mjs $(bash <<'EOF'\ncat server.key\nEOF\n)",
		],
		[
			"a shell in a process substitution",
			"python show.py <(bash <<'EOF'\ncat server.key\nEOF\n)",
		],
		[
			"a heredoc before its command's name",
			"python gen.py | <<'EOF' bash\ncat server.key\nEOF",
		],
		[
			"a shell script in a python string",
			python(
				'import subprocess\nsubprocess.run("""\ngit show HEAD -- server.key\n""", shell=True)',
			),
		],
		[
			"a shell command given to os.system",
			python('os.system("echo $(cat server.key)")'),
		],
		[
			"a shell command given to child_process",
			node(
				"import { execSync } from 'node:child_process';\nexecSync(`\ncat server.key\n`)",
			),
		],
		[
			"names on their own lines of a python string",
			python('for f in """\nserver.key\nprod.env\n""".split():\n    show(f)'),
		],
		[
			"names on their own lines of a JavaScript string",
			node(
				"for (const f of `\nserver.key\nprod.env\n`.trim().split('\\n')) show(f);",
			),
		],
		[
			"a shell script given to popen",
			python('from os import popen\npopen("""\ncat server.key\n""")'),
		],
		[
			"a shell script for another machine",
			python('ssh.exec_command("""\ncd /srv && cat server.key\n""")'),
		],
		["a shell template", node("await $`cd certs && cat server.key`;")],
		[
			"a program whose output is a shell script",
			"python - <<'EOF' | bash\nprint('''\ncat server.key\n''')\nEOF",
		],
		[
			"a name used as code and once as a file",
			python("if server.key is None:\n  sh('''\ncat server.key\n''')"),
		],
		["a setting in a text", python("s = '''\nkeyfile = server.key\n'''")],
		["a name in a comment", python("# then read server.key")],
		[
			"a name in backticks in a patch string",
			python("new = '''a `runner.env` here'''"),
		],
		[
			"a JavaScript string in backticks",
			node("readFileSync(join(dir, `server.key`))"),
		],
		[
			"data for a python script",
			"python show.py --root certs <<'EOF'\nserver.key\nEOF",
		],
		[
			"data for an inline program",
			"python -c 'import sys' <<'EOF'\nserver.key\nEOF",
		],
		["data for node --eval", "node --eval=x <<'EOF'\nserver.key\nEOF"],
		["a heredoc on another fd", "python - 3<<'EOF'\nserver.key\nEOF"],
		[
			"a program after a joined line",
			"echo a \\\n b; node - <<'EOF'\nuse( server.key )\nEOF",
		],
		[
			"a body line joined to its marker",
			"node - <<EOF\nuse( server.key ) \\\nEOF\nEOF",
		],
		[
			"backticks in a shell argument",
			'bash -c "echo `git show HEAD -- server.key`"',
		],
		[
			"an unquoted marker with a substitution",
			"node - <<EOF\n$(cat server.key)\nEOF",
		],
		[
			"an unquoted marker with a backtick",
			"node - <<EOF\n`cat server.key`\nEOF",
		],
		["a body with no end marker", "node - <<'EOF'\nuse( server.key )"],
		[
			"a written body piped to a shell",
			"cat <<'EOF' | bash\ngit show HEAD -- server.key\nEOF",
		],
		["a command after the program", "node - <<'EOF'\n1\nEOF\ncat server.key"],
		["a command line", "git show HEAD -- server.key"],
		["a search in history", "git log -p -- runner.env"],
	])("denied: %s", (_name, command) => {
		expect(run(command)).not.toBe(null);
	});
});

// Until 0.3.0 this was denied by name with no such file there.
it("the command line of a program counts when the file it names is there", () => {
	const command = "node --env-file=runner.env - <<'EOF'\n1\nEOF";
	expect(run(command)).toBe(null);
	expect(run(command, full)).not.toBe(null);
});

describe("the environment object of a program", () => {
	it.each([
		["a quoted search", 'cd sub && rg -n "process.env" tests | head', "Bash"],
		["a bare search", "rg import.meta.env src", "Bash"],
		["PowerShell", "Select-String process.env a.ts", "PowerShell"],
	])("no decision: %s", (_name, command, tool) => {
		expect(run(command, empty, tool)).toBe(null);
	});

	it.each([
		["a file of that name", "cat process.env", "Bash"],
		[
			"a file of that name, PowerShell",
			"Get-Content process.env",
			"PowerShell",
		],
	])("denied: %s", (_name, command, tool) => {
		expect(run(command, full, tool)).not.toBe(null);
	});

	it("is looked for in every folder a cd names", () => {
		expect(
			run("cd sub && cat process.env; cd ../full && cat process.env", base),
		).not.toBe(null);
	});

	it("a path ending in that name is judged by name", () => {
		expect(run("cat conf/process.env")).not.toBe(null);
	});
});

it("a large program is read quickly", () => {
	const line = "const a = `x ${get(item.key )} y`; use(runner.env );\n";
	const command = node(line.repeat(8000));
	const started = performance.now();
	expect(run(command)).toBe(null);
	expect(performance.now() - started).toBeLessThan(scaled(5000));
});
