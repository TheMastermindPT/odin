// surface-names.test.ts: the light parsers of `odin surface` (src/surface-names.ts,
// src/surface-python.ts): the exported names of a JS/TS module and the public names
// of a Python module, read from text only (the module is never run).

import { describe, expect, it } from "vitest";
import { jsExports, jsReexports } from "../src/surface-names.ts";
import { pyExports, pyReexports } from "../src/surface-python.ts";

/** The names jsExports reads, after checking it guessed none. */
const readNames = (text: string): string[] => {
	const read = jsExports(text);
	expect(read.guessed).toBe(false);
	return read.names;
};

describe("jsExports: every binding of an exported declaration", () => {
	it("reads each declarator of one statement, on one line or several", () => {
		const text = [
			"export const a = 1, b = 2;",
			"export let x = f(1, 2),",
			"\ty = [3, 4],",
			"\tz = { k: 5, m: 6 };",
			"export var p, q;",
		].join("\n");
		expect(readNames(text)).toEqual(["a", "b", "p", "q", "x", "y", "z"]);
	});

	it("reads object and array destructuring, with renames, defaults, holes, rests and nesting", () => {
		const text = [
			"export const { a, b: c, d = 1, ...rest } = o;",
			"export const [x, , y = 2, ...more] = arr;",
			"export const { p: { q }, r: [s], 'k-ey': t } = o;",
		].join("\n");
		expect(readNames(text)).toEqual([
			"a",
			"c",
			"d",
			"more",
			"q",
			"rest",
			"s",
			"t",
			"x",
			"y",
		]);
	});

	it("reads past type annotations, arrows, generics and strings holding commas", () => {
		const text = [
			"export const m: Map<string, number> = new Map(), n = 1;",
			"export const f = (a: number, b: number): number => a + b, g = 1;",
			"export declare const d: number, e: (x: string) => void;",
			'export const s = "a, b", t = `c, ${u, v}`, w = /,/g;',
		].join("\n");
		expect(readNames(text)).toEqual([
			"d",
			"e",
			"f",
			"g",
			"m",
			"n",
			"s",
			"t",
			"w",
		]);
	});

	it("stops at the end of the statement, with or without a semicolon", () => {
		const text = [
			"export const a = 1",
			"const hidden = 2, other = 3",
			"export const b = a",
			"\t+ 1, c = 2",
			"let after = 4, more = 5;",
		].join("\n");
		expect(readNames(text)).toEqual(["a", "b", "c"]);
	});

	it("a binding it cannot read (a computed key) is guessed, never silently no name", () => {
		const read = jsExports(
			"export const { [key]: v, w } = o;\nexport const k = 1;\n",
		);
		expect(read.guessed).toBe(true);
		expect(read.names).toEqual(expect.arrayContaining(["k", "w"]));
	});

	it("`export const enum` is one name, never a binding list", () => {
		expect(readNames("export const enum E { A, B }\n")).toEqual(["E"]);
	});
});

describe("jsExports: a comma inside type arguments, generics or JSX starts no declarator (M1)", () => {
	it.each([
		["export const cache = new Map<string, number>();", ["cache"]],
		["export const cache = new Map<\n\tstring,\n\tnumber\n>();", ["cache"]],
		["export const h = new Map<string, () => void>();", ["h"]],
		["export const routes = {} satisfies Record<string, Route>;", ["routes"]],
		[
			"export const pick = <T, K extends keyof T>(o: T, k: K) => o[k];",
			["pick"],
		],
		["export const id = <T,>(x: T) => x", ["id"]],
		["export const tiny = n<3;", ["tiny"]],
		["export const a = 1, b: Map<string, number> = new Map();", ["a", "b"]],
		["export const h2 = new Map<() => void, string>();", ["h2"]],
	])("%j gives %j, not guessed", (text, names) => {
		expect(readNames(text)).toEqual(names);
	});

	it("multi-line JSX text holding a comma never yields a phantom name", () => {
		const read = jsExports(
			"export const Hi = () => <p>\n\tHello, world\n</p>;\nexport const after = 1;\n",
		);
		expect(read.names).not.toContain("world");
		expect(read.names).toEqual(expect.arrayContaining(["Hi", "after"]));
	});

	it("a later const declarator with no initializer is guessed and named nowhere", () => {
		const read = jsExports("export const a = 1, ghost;\n");
		expect(read).toEqual({ names: ["a"], guessed: true });
	});

	it("a `<` that may be a comparison never drops the next declarator silently", () => {
		const read = jsExports("export let x = a<b, y = 2;\n");
		expect(read.guessed || read.names.includes("y")).toBe(true);
	});
});

describe("jsExports: JSX text (P4)", () => {
	it("an apostrophe in JSX text is text, never an open string", () => {
		const text =
			"export function Empty() {\n\treturn <p>You don't have items.</p>;\n}";
		expect(readNames(text)).toEqual(["Empty"]);
	});

	it.each([
		["export const Hi = () => <p>Hello, world</p>;\n", ["Hi"]],
		["export const W = () => <p>Don't worry.</p>;\n", ["W"]],
		[
			"export const N = () => <div><b>a, b</b> and <br /> c, d</div>;\nexport const z = 1;\n",
			["N", "z"],
		],
		["export const F = () => <p><Foo bar={x} /> one, two</p>;\n", ["F"]],
	])(
		"JSX text in an exported const arrow (%j) is read, not guessed",
		(text, names) => {
			expect(readNames(text)).toEqual(names);
		},
	);

	it("a backtick in JSX text never silently hides a later export", () => {
		const text = [
			"export const K = () => <kbd>`</kbd>;",
			"export function Gone() {}",
			"export const O = () => <p>Press ` here</p>;",
		].join("\n");
		const read = jsExports(text);
		expect(read.guessed || read.names.includes("Gone")).toBe(true);
	});
});

describe("jsExports: regex literals (M8, N7)", () => {
	it("a regex literal ending a line never joins the next statement to the export", () => {
		expect(readNames("export const re = /x/\nlet p, q;\n")).toEqual(["re"]);
	});

	it("a regex holding a backtick, or `/*` in a class, hides no export after it", () => {
		const text = [
			"export const TICK = /`([^`]+)`/g;",
			"export function kept() {}",
			'export const CLOSE = "`";',
			"export const CLS = /[/*]/;",
			"export function kept2() {}",
			'export const END = "*/";',
		].join("\n");
		expect(readNames(text)).toEqual([
			"CLOSE",
			"CLS",
			"END",
			"TICK",
			"kept",
			"kept2",
		]);
	});

	it("a `/` and a backtick in a regex class hide no export after it", () => {
		const text = [
			"export const CLS2 = /[/`]/;",
			"export function kept3() {}",
			"export const T = `x`;",
		].join("\n");
		expect(readNames(text)).toEqual(["CLS2", "T", "kept3"]);
	});

	it("a regex after `export default` holding a backtick hides no export after it", () => {
		const text = ["export default /`/;", "export function kept4() {}"].join(
			"\n",
		);
		expect(readNames(text)).toEqual(["default", "kept4"]);
	});

	it("a regex after an `if (...)` condition holding a backtick hides no export after it", () => {
		const text = ["if (ok) /`/.test(s);", "export function kept5() {}"].join(
			"\n",
		);
		expect(readNames(text)).toEqual(["kept5"]);
	});

	it("lists both a default regex export and a later named export", () => {
		expect(readNames("export default /re/;\nexport const x = 1;\n")).toEqual([
			"default",
			"x",
		]);
	});

	it("a quote in a regex after an `if (...)` condition hides no export after it", () => {
		const text = ['if (x) /"/.test(s);', "export const y = 1;"].join("\n");
		expect(readNames(text)).toEqual(["y"]);
	});

	it("a backtick in a regex after a commented `if /* c */ (...)` hides no export after it", () => {
		const text = ["if /* c */ (x) /`/.test(s);", "export const z = 1;"].join(
			"\n",
		);
		expect(readNames(text)).toEqual(["z"]);
	});

	it("a division after `a++` never hides an export as a regex body", () => {
		const text = [
			"export const half = a++ / 2; // `",
			"export const b = 1;",
		].join("\n");
		expect(readNames(text)).toEqual(["b", "half"]);
	});
});

describe("jsExports: export forms it cannot read are guessed (M5)", () => {
	it.each([
		["module.exports = { a, b };\n"],
		["exports.a = 1;\nexports.b = 2;\n"],
		['exports["a"] = 1;\n'],
		["class Foo {}\nexport = Foo;\n"],
		["export const a = 1;\n/* an open comment\nexport const b = 2;\n"],
		["export const a = 1;\nexport const t = `open\nexport const b = 2;\n"],
	])("%j is guessed", (text) => {
		expect(jsExports(text).guessed).toBe(true);
	});

	it("a quote left open at its line's end is guessed, or every export is read", () => {
		const read = jsExports('export const a = "open\nexport const b = 2;\n');
		expect(
			read.guessed || ["a", "b"].every((n) => read.names.includes(n)),
		).toBe(true);
	});

	it("JSX text holding `/*` before a later doc comment is guessed, or every export is read", () => {
		const text = [
			"export const Help = () => <code>src/*.ts</code>;",
			"export function kept() {}",
			"/** doc */",
			"export const last = 1;",
		].join("\n");
		const read = jsExports(text);
		expect(
			read.guessed ||
				["Help", "kept", "last"].every((n) => read.names.includes(n)),
		).toBe(true);
	});

	it("two export statements on one line give both names, or a guess", () => {
		const read = jsExports("export const a = 1; export const b = 2;\n");
		expect(read.guessed || read.names.includes("b")).toBe(true);
		expect(read.names).toContain("a");
	});

	it("a normal .tsx module with JSX and comments is not guessed", () => {
		const text = [
			"// A greeting card.",
			'import { useState } from "react";',
			"",
			"/** The card. */",
			"export function Card({ name }: { name: string }) {",
			"\tconst [open, setOpen] = useState(false);",
			"\treturn (",
			'\t\t<div className="card">',
			"\t\t\t{/* the title */}",
			"\t\t\t<h1>Hello {name}</h1>",
			"\t\t\t<button onClick={() => setOpen(!open)}>Toggle</button>",
			"\t\t</div>",
			"\t);",
			"}",
			"",
			"export const Small = () => <span>small</span>;",
		].join("\n");
		expect(readNames(text)).toEqual(["Card", "Small"]);
	});
});

describe("jsExports", () => {
	it("reads every declaration form, the export list with renames, and the default", () => {
		const text = [
			"export function f() {}",
			"export async function g() {}",
			"export function* gen() {}",
			"export const c = 1;",
			"export let l = 2;",
			"export var v = 3;",
			"export class K {}",
			"const a = 1, b = 2;",
			"export { a, b as c2 };",
			"export default function () {}",
		].join("\n");
		expect(readNames(text)).toEqual([
			"K",
			"a",
			"c",
			"c2",
			"default",
			"f",
			"g",
			"gen",
			"l",
			"v",
		]);
	});

	it("names `export *` by its source, never following it; `export * as ns` is ns", () => {
		const text = [
			'export * from "./x";',
			"export * from './y.js';",
			'export * as ns from "./z";',
			'export { q, r as s } from "./w";',
		].join("\n");
		expect(readNames(text)).toEqual([
			"* from ./x",
			"* from ./y.js",
			"ns",
			"q",
			"s",
		]);
	});

	it("reads TypeScript type exports", () => {
		const text = [
			"export type T = string;",
			"export interface I { a: number }",
			"export enum E { A }",
			"export const enum CE { B }",
			"export declare const d: number;",
			"export abstract class A {}",
			"export namespace N {}",
			'export type { U } from "./u";',
			'export { type V, W as default } from "./v";',
		].join("\n");
		expect(readNames(text)).toEqual([
			"A",
			"CE",
			"E",
			"I",
			"N",
			"T",
			"U",
			"V",
			"d",
			"default",
		]);
	});

	it("leaves out exports inside comments", () => {
		const text = [
			"// export const gone = 1;",
			"/* export function alsoGone() {}",
			"   export class Nope {} */",
			"export const kept = 1;",
		].join("\n");
		expect(readNames(text)).toEqual(["kept"]);
	});

	it("never reads a comment inside a string: `/*` and `*/` in strings keep the export between", () => {
		const text = [
			'export const open = "/*";',
			"export function run() {}",
			'export const close = "*/";',
		].join("\n");
		expect(readNames(text)).toEqual(["close", "open", "run"]);
	});

	it("glob strings never erase the exports between them", () => {
		const text = [
			"export const SRC = 'src/*.ts';",
			"export function between() {}",
			'export const ALL = "**/*.js";',
		].join("\n");
		expect(readNames(text)).toEqual(["ALL", "SRC", "between"]);
	});

	it("reads `//` inside a template literal, or a regex holding quotes and comment marks, as code", () => {
		const text = [
			"export const url = `http://x/${'a'}/*`;",
			"export const first = 1;",
			"export const RE = /\\/\\*[\\s\\S]*?\\*\\/|[\"'`]/g;",
			"export const second = 2;",
			"export const half = 4 / 2; // a division, then a comment",
			"export const third = 3;",
		].join("\n");
		expect(readNames(text)).toEqual([
			"RE",
			"first",
			"half",
			"second",
			"third",
			"url",
		]);
	});

	it("an export written inside a multi-line template literal is text, not an export; the read is guessed (P4)", () => {
		const text = [
			"export const fixture = `",
			"export const fake = 1;",
			"`;",
			"export const real = 1;",
		].join("\n");
		expect(jsExports(text)).toEqual({
			names: ["fixture", "real"],
			guessed: true,
		});
	});

	it("a commented-out re-export is no source; one inside a string never hides the next", () => {
		const text = [
			'export const pattern = "/*";',
			'export * from "./kept";',
			'// export * from "./gone";',
			'export const end = "*/";',
		].join("\n");
		expect(jsReexports(text)).toEqual(["./kept"]);
	});

	it("lists the sources a module re-exports from", () => {
		const text = [
			'export * from "./x";',
			'export { a } from "../y";',
			'export type { T } from "./t";',
			'import { z } from "./z";',
			'export * from "lodash";',
		].join("\n");
		expect(jsReexports(text)).toEqual(["./x", "../y", "./t", "lodash"]);
	});

	it("P6: follows a namespace import re-exported in a later statement", () => {
		const text = [
			'import * as fmt from "./fmt";',
			'import * as io from "./io";',
			'import * as kept from "./kept";',
			'import * as quiet from "./quiet";',
			"export { fmt, io as files };",
			"export default kept;",
			"const local = quiet;",
		].join("\n");
		expect(jsReexports(text)).toEqual(["./fmt", "./io", "./kept"]);
	});
});

describe("pyExports", () => {
	it("reads a literal __all__ and is not a guess", () => {
		const text = [
			"__all__ = [\"run\", 'Thing']",
			"def run(): pass",
			"def other(): pass",
			"class Thing: pass",
		].join("\n");
		expect(pyExports(text)).toEqual({
			names: ["Thing", "run"],
			guessed: false,
		});
	});

	it("reads a literal __all__ tuple over several lines", () => {
		const text = ["__all__ = (", '    "a",', '    "b",', ")"].join("\n");
		expect(pyExports(text)).toEqual({ names: ["a", "b"], guessed: false });
	});

	it.each([
		['__all__ = [\n    # models\n    "User",\n]\nclass User: pass\n', ["User"]],
		[
			'__all__ = [\n    "a",  # the a [x]\n    # "b",\n    "c",\n]\n',
			["a", "c"],
		],
	])(
		"P5: a literal __all__ with # comments (%j) is read, not guessed",
		(text, names) => {
			expect(pyExports(text)).toEqual({ names, guessed: false });
		},
	);

	it("M6: without __all__ or a star import, reads the top-level def, class and assignment names with no _ prefix, not guessed", () => {
		const text = [
			'"""A module.',
			"def in_docstring(): pass",
			'"""',
			"from flask import Flask",
			"def run(): pass",
			"async def fetch(): pass",
			"def _private(): pass",
			"class Thing:",
			"    def method(self): pass",
			"    inner = 1",
			"class _Hidden: pass",
			"VALUE = 1",
			"typed: int = 2",
			"_hidden = 3",
			"VALUE == 1",
		].join("\n");
		expect(pyExports(text)).toEqual({
			names: ["Thing", "VALUE", "fetch", "run", "typed"],
			guessed: false,
		});
	});

	it.each([
		["a top-level star import", "from .impl import *\ndef run(): pass\n"],
		["a tuple assignment", "a, b = 1, 2\ndef run(): pass\n"],
		["a chained assignment", "a = b = 1\n"],
		["a write through globals()", 'globals()["x"] = 1\n'],
		["an unterminated docstring", '"""open\ndef run(): pass\n'],
		[
			"a def indented under a module-level try:",
			"try:\n    import fast\n    def run(): pass\nexcept ImportError:\n    def run(): pass\n",
		],
		[
			"a class indented under a module-level if",
			"import sys\nif sys.version_info >= (3, 11):\n    # new\n    class Box: pass\n",
		],
	])("M6: without __all__, %s is guessed", (_, text) => {
		expect(pyExports(text).guessed).toBe(true);
	});

	it("M6: a def nested in a class or a def, or an import under `if`, is no guess", () => {
		const text = [
			"if TYPE_CHECKING:",
			"    from typing import Any",
			"class Thing:",
			"    def method(self): pass",
			"def run():",
			"    def inner(): pass",
		].join("\n");
		expect(pyExports(text)).toEqual({
			names: ["Thing", "run"],
			guessed: false,
		});
	});

	it("M6: a literal __all__ wins over a star import", () => {
		expect(pyExports('__all__ = ["a"]\nfrom .impl import *\n')).toEqual({
			names: ["a"],
			guessed: false,
		});
	});

	it.each([
		['__all__ = ["a"]\n__all__.extend(["b"])\ndef a(): pass\ndef b(): pass\n'],
		['__all__ = ["a"]\n__all__.append("b")\ndef a(): pass\ndef b(): pass\n'],
		['__all__ = ["a"]\n__all__ += ["b"]\ndef a(): pass\ndef b(): pass\n'],
		[
			'__all__ = ["a"]\nif x:\n    __all__.append("b")\ndef a(): pass\ndef b(): pass\n',
		],
		['__all__ = ["a"]\n__all__ = ["a", "b"]\ndef a(): pass\ndef b(): pass\n'],
		[
			'__all__ = ["a", "b"]\n__all__.remove("b")\ndef a(): pass\ndef b(): pass\n',
		],
		['__all__ = ["a"]\n__all__[0] = "x"\ndef a(): pass\ndef x(): pass\n'],
	])("M5: a mutated __all__ (%j) is a guess", (text) => {
		expect(pyExports(text).guessed).toBe(true);
	});

	it("an __all__ that is not a literal list is a guess", () => {
		const text = [
			"__all__ = base.__all__ + ['x']",
			"def x(): pass",
			"def y(): pass",
		].join("\n");
		expect(pyExports(text)).toEqual({ names: ["x", "y"], guessed: true });
	});

	it("P1: a barrel __init__.py with no literal __all__ also reads its top-level relative imports' bound names", () => {
		const text = [
			"from .core import run, stop as halt",
			"from . import (",
			"    tools,  # the tools",
			"    _private,",
			")",
			"from .impl import _hidden",
			"from pkg.abs import absolute",
			"if x:",
			"    from .cond import conditional",
			"def main(): pass",
		].join("\n");
		expect(pyExports(text, { barrel: true })).toEqual({
			names: ["halt", "main", "run", "tools"],
			guessed: false,
		});
	});

	it("P1: an ordinary module, or a barrel with a literal __all__, reads no import names", () => {
		const text = "from .core import run\ndef main(): pass\n";
		expect(pyExports(text).names).toEqual(["main"]);
		expect(
			pyExports(`__all__ = ["main"]\n${text}`, { barrel: true }).names,
		).toEqual(["main"]);
	});

	it("lists the modules a package re-exports from, relative and absolute", () => {
		const text = [
			"from .core import run",
			"from . import helpers",
			"from .sub.deep import *",
			"from pkg.api import call",
			"import os",
		].join("\n");
		expect(pyReexports(text)).toEqual([
			".core",
			".core.run",
			".helpers",
			".sub.deep",
			"pkg.api",
			"pkg.api.call",
		]);
	});

	it("reads a parenthesised import across lines, comments and a trailing comma", () => {
		const text = [
			"from . import (",
			"    core,  # the core",
			"    extra as e,",
			")",
			"from .sub import (one, two)",
			"from .single import run",
		].join("\n");
		expect(pyReexports(text)).toEqual([
			".core",
			".extra",
			".sub",
			".sub.one",
			".sub.two",
			".single",
			".single.run",
		]);
	});

	it("keeps each imported name as a possible child module of its source", () => {
		const text = [
			"from .subpkg import api",
			"from pkg.sub import tool as t, Thing",
			"from ..up import *",
		].join("\n");
		expect(pyReexports(text)).toEqual([
			".subpkg",
			".subpkg.api",
			"pkg.sub",
			"pkg.sub.tool",
			"pkg.sub.Thing",
			"..up",
		]);
	});
});
