// tests/test-ranges.test.mjs — locateTest (test-ranges.mjs) read directly: only a real
// test-registration call holds a JS/TS title, and a Python test keeps its decorators and
// its body across blank lines, comments and a multi-line header.

import { describe, expect, it } from "vitest";
import {
	locateTest,
	scanTests,
	testFrame,
} from "../skills/_shared/test-ranges.mjs";
import { FAR_HEADS } from "./helpers/far-heads.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TITLE = "B1: parses a line";
const q = JSON.stringify(TITLE);

describe("locateTest: a comment is never part of a call's name", () => {
	const call = `(${q}, () => {});`;
	it.each([
		["a line comment ending in a dot", `// Read before it.\nit${call}`, 2],
		["one ending in ?.", `// Is it?.\nit${call}`, 2],
		["one ending in a bracket", `// (see it)\nit${call}`, 2],
		["a block comment ending in a dot", `/* Read it. */ it${call}`, 1],
		["a doc comment", `/**\n * Read it.\n */\nit${call}`, 4],
		["a name ending in skip", `// Not describe.skip.\nit${call}`, 2],
		["one between the name and its parenthesis", `it // why.\n${call}`, 1],
		["one before a modifier", `it /* a. */ .only${call}`, 1],
		["one after the dot", `it. // only x\nonly${call}`, 1],
		["one after a table", `it.each([1]) // rows.\n${call}`, 1],
		["one after a tagged table", `it.each\`a\` /* rows. */ ${call}`, 1],
		["one before the title", `it(// why.\n${q}, () => {});`, 1],
		["one in type arguments", `it.each</* as is */ Row>([])${call}`, 1],
	])("%s hides no test", (_name, code, first) => {
		expect(locateTest(`foo();\n${code}\n`, TITLE, "a.test.ts")).toMatchObject({
			ok: true,
			found: true,
			lines: [first + 1, code.split("\n").length + 1],
			skipped: false,
		});
	});

	it("a comment after a describe's name keeps its skip", () => {
		const code = `describe.skip // off.\n("g", () => { it${call} });\n`;
		expect(locateTest(code, TITLE, "a.test.ts")).toMatchObject({
			found: true,
			skipped: "unconditional",
		});
	});

	it("a comment before an unbraced loop's body still shows the loop", () => {
		const code = `for (const a of b) // each one.\n\tit${call}\n`;
		expect(testFrame(code, TITLE, "a.test.ts").unseen).toBe(
			"it is made inside a loop or another block",
		);
	});

	it.each([
		["a regular expression", `/x/.test(${q});`],
		["an optional member", `a?.it(${q});`],
		["a member of an element", `a[0].test(${q}, { a: 1 });`],
		["a member after a comment", `a() // c.\n  .test(${q});`],
		["a value in brackets", `a.test(${q}, (b));`],
		["a word that holds no function", `a.test(${q}, null);`],
	])("test on %s with no function is a method, no test", (_name, code) => {
		expect(locateTest(`${code}\n`, TITLE, "a.test.ts")).toMatchObject({
			ok: true,
			found: false,
		});
	});

	it.each([
		...FAR_HEADS,
		`require("node:test") // it.\n\t.test`,
		`(await import("vitest") as Any).it`,
	])(
		"a test on what Odin does not know (%s) is found when a function follows, with its skip",
		(callee) => {
			const at = (code) => locateTest(code, TITLE, "a.test.mts");
			expect(at(`${callee}${call}`)).toMatchObject({
				found: true,
				skipped: false,
			});
			expect(at(`${callee}.skip${call}`)).toMatchObject({
				found: true,
				skipped: "unconditional",
			});
		},
	);

	it.each([
		["a plain name", `a.it(${q}, fn);`],
		["an options object before it", `a.it(${q}, { b: { c: 1 } }, () => {});`],
		["a type", `a.it(${q}, (b: C): void => {});`],
		["a table before the title", `a.it.each([1])(${q}, (b) => {});`],
	])("a function counts as one with %s", (_name, code) => {
		expect(locateTest(code, TITLE, "a.test.ts").found).toBe(true);
	});

	it("a describe on what Odin does not know skips its tests, and is no test", () => {
		const code = `a.describe.skip("g", () => { it${call} });\n`;
		expect(locateTest(code, TITLE, "a.test.ts").skipped).toBe("unconditional");
		expect(locateTest(code, "g", "a.test.ts")).toMatchObject({
			found: false,
			describe: true,
		});
	});

	it.each([
		["a space around its dots", `it . only${call}`, true],
		["a longer name", `submit${call}`, false],
		["a dollar name", `$it${call}`, false],
	])("a name with %s is read whole", (_name, code, found) => {
		expect(locateTest(code, TITLE, "a.test.ts").found).toBe(found);
	});

	it(
		"a file with thousands of tests is scanned in near linear time",
		() => {
			const tests = Array.from(
				{ length: 4000 },
				(_, i) => `it("t${i}", () => { expect(${i}).toBe(${i}); });`,
			);
			const source = `describe("d", () => {\n${tests.join("\n")}\n});\n`;
			const started = performance.now();
			const scan = scanTests(source, "a.test.js");
			const lines = scan.titles().map((title) => scan.locate(title).lines[0]);
			expect(lines).toEqual(tests.map((_, i) => i + 2));
			expect(performance.now() - started).toBeLessThan(scaled(4000));
		},
		scaled(300_000),
	);

	it("a test spread into a list is still one", () => {
		const found = locateTest(`[...it${call.slice(0, -1)}];\n`, TITLE, "a.ts");
		expect(found).toMatchObject({ ok: true, found: true });
	});
});

describe("locateTest: only a test-registration call holds a JS/TS title", () => {
	it.each([
		["console.log", `console.log(${q});`],
		["describe", `describe(${q}, () => {});`],
		["expect().toBe", `expect(x).toBe(${q});`],
		["test.describe", `test.describe(${q}, () => {});`],
		["test.step", `test.step(${q}, async () => {});`],
		["test.beforeEach", `test.beforeEach(${q}, () => {});`],
		["test.use", `test.use(${q});`],
	])(
		"a %s call with the title never masks a skipped real test, nor a deleted one",
		(_name, other) => {
			const skipped = `${other}\nit.skip(${q}, () => {});\n`;
			expect(locateTest(skipped, TITLE, "a.test.mjs")).toMatchObject({
				found: true,
				skipped: "unconditional",
			});
			expect(locateTest(`${other}\n`, TITLE, "a.test.mjs")).toMatchObject({
				ok: true,
				found: false,
			});
		},
	);

	it.each([
		["describe", `describe(${q}, () => {});`],
		["xdescribe", `xdescribe(${q}, () => {});`],
		["describe.each table", `describe.each([[1]])(${q}, () => {});`],
		["suite.skip", `suite.skip(${q}, () => {});`],
		["context", `context(${q}, () => {});`],
		["test.describe.serial", `test.describe.serial(${q}, () => {});`],
		[
			"test.describe.parallel.only",
			`test.describe.parallel.only(${q}, () => {});`,
		],
	])("a %s title is a describe's, never a test (odin#68)", (_name, code) => {
		expect(locateTest(`${code}\n`, TITLE, "a.test.ts")).toEqual({
			ok: true,
			found: false,
			commented: false,
			describe: true,
		});
	});

	it.each([
		["expect().toBe", `expect(x).toBe(${q});`],
		["test.step", `test.step(${q}, async () => {});`],
		["describe.retry", `describe.retry(${q}, () => {});`],
	])("a %s title is neither a test nor a describe's", (_name, code) => {
		expect(locateTest(`${code}\n`, TITLE, "a.test.ts")).toEqual({
			ok: true,
			found: false,
			commented: false,
		});
	});

	it.each([
		["it", `it(${q}, () => {});`, false],
		["test.only", `test.only(${q}, () => {});`, false],
		[
			"it.concurrent.skip",
			`it.concurrent.skip(${q}, () => {});`,
			"unconditional",
		],
		["it.each table", `it.each([[1]])(${q}, () => {});`, false],
		[
			"test.skipIf",
			`test.skipIf(process.env.CI)(${q}, () => {});`,
			"conditional",
		],
		["specify", `specify(${q}, () => {});`, false],
		["xtest", `xtest(${q}, () => {});`, "unconditional"],
		["test.fixme", `test.fixme(${q}, () => {});`, "unconditional"],
	])("a %s call is a test", (_name, source, skipped) => {
		expect(locateTest(`${source}\n`, TITLE, "a.test.mjs")).toMatchObject({
			found: true,
			skipped,
		});
	});

	it("a test inside describe.skip is still skipped by its enclosing call", () => {
		const source = `describe.skip("group", () => {\n\tit(${q}, () => {});\n});\n`;
		expect(locateTest(source, TITLE, "a.test.mjs")).toMatchObject({
			found: true,
			skipped: "unconditional",
		});
	});
});

/** A test file whose middle test, the titled one, holds `body` from its line 3 on. */
const around = (body) => {
	const titled = `it(${q}, () => {\n${body}\n})`;
	return {
		titled,
		source: `it("B0: before", () => {});\n${titled};\nit.skip("B2: after", () => {});\n`,
		last: titled.split("\n").length + 1,
	};
};

/** Expect both the titled test and the test after it at their exact place. */
const expectExact = (body, path) => {
	const { source, titled, last } = around(body);
	expect(locateTest(source, TITLE, path)).toEqual({
		ok: true,
		found: true,
		lines: [2, last],
		text: titled,
		skipped: false,
	});
	expect(locateTest(source, "B2: after", path)).toEqual({
		ok: true,
		found: true,
		lines: [last + 1, last + 1],
		text: 'it.skip("B2: after", () => {})',
		skipped: "unconditional",
	});
};

describe("locateTest: JSX in a test body leaves every test at its exact lines", () => {
	it.each([
		["a self-closing tag", "render(<Foo />);"],
		["a self-closing tag without a space", "render(<Foo/>);"],
		["a string attribute", 'render(<Foo name="x" />);'],
		["a braced last attribute", "render(<Foo name={name} />);"],
		["a braced last attribute, no space", "render(<Foo name={name}/>);"],
		["an element with a closing tag", "render(<Foo a={1}></Foo>);"],
		["spread attributes", "render(<A {...p} />);"],
		["an attribute after a spread", 'render(<A {...p} disabled b="c"/>);'],
		["an apostrophe in text", "render(<p>it's</p>);"],
		["quotes and a backtick in text", 'render(<p>a " b ` c</p>);'],
		["a URL in text", "render(<p>see https://example.com/a</p>);"],
		["comment openers in text", "render(<p>a // b /* c</p>);"],
		["brackets in text", "render(<p>:) (a [b</p>);"],
		["an unclosed dollar brace in text", "render(<p>$ {price}</p>);"],
		[
			"nested elements over lines",
			"render(\n\t<ul>\n\t\t<li>one's</li>\n\t\t<li><b>two</b> x</li>\n\t</ul>,\n);",
		],
		["the same tag nested in itself", "render(<b>a<b>c</b>'</b>);"],
		["fragments", "render(<>it's <></> <A b={1} /></>);"],
		["nested JSX in a container", "render(<A>{ok && <B c={<D />}>'</B>}</A>);"],
		["strings in a container", "render(<A b={\"}'\"}>{'<'}</A>);"],
		[
			"a template in a container",
			"render(<A b={`}${x ? `'` : <i>'</i>}`} />);",
		],
		["an object in a container", "render(<A style={{ a: { b: 1 } }} />);"],
		[
			"a map in a container",
			"render(<A>{xs.map((x) => <B key={x}>'</B>)}</A>);",
		],
		["a JSX comment", "render(<p>{/* it's </p> */}</p>);"],
		["comments inside a tag", "render(<A /* > ' */ b // it's >\n />);"],
		["an attribute string over lines", 'render(<A b="x\n it\'s > { y" c />);'],
		["a single-quoted attribute", "render(<A b='a \" > c' />);"],
		["a backslash ending an attribute", 'render(<A b="c\\" />);'],
		[
			"member and namespaced tags",
			"render(<A.B.C><svg:g xlink:href='#a' />'</A.B.C>);",
		],
		[
			"custom elements and data attributes",
			"render(<my-el data-a={1}>'</my-el>);",
		],
		["a non-ASCII tag", "render(<Été>'</Été>);"],
		["an arrow returning JSX", "const F = () => <p>it's</p>;"],
		["a return of JSX", "const F = () => { return <p>it's</p>; };"],
		[
			"a return with a comment before JSX",
			"const F = () => { return /* x */ <p>'</p>; };",
		],
		["a ternary of elements", "render(a ? <A>'</A> : <B>'</B>);"],
		["elements in an array", "render([<A key='1' />, <p>'</p>]);"],
		["JSX after else", "if (a) b(); else <p>it's</p>;"],
		["JSX after case", "switch (a) { case <p>'</p>: b(); }"],
		["JSX after yield", "const F = function* () { yield <p>it's</p>; };"],
		["JSX after await", "const F = async () => { await <p>it's</p>; };"],
		["JSX after while", "while (a) <p>it's</p>;"],
		["JSX after for", "for (const a of b) <p>it's</p>;"],
		["JSX after a condition", "if (a) <p>it's</p>;"],
		["a division after a braced value", "render(<A b={(a) / 2} c={d / 2} />);"],
		["a regex in a container", "render(<A b={/['<{]/g}>{/'/.test(a)}</A>);"],
		["a division after an element", "const a = <A /> / 2; const b = 'x / y';"],
		["comparisons", "const a = b < c && d <e; if (f() <g || h[0] <i) j();"],
		[
			"a comparison after postfix operators",
			"for (; i++ <n || j-- <m; ) f('x');",
		],
		["a shift", "const a = 1 <<b; const c = 'x';"],
		["a property named as a keyword", "const a = m.default <b; const c = 'x';"],
	])("%s", (_name, body) => {
		expectExact(body, "a.test.tsx");
		expectExact(body, "a.test.jsx");
		expectExact(body, "a.test.js");
	});

	it.each([
		["a generic call", "render<Props>(<A b={1} />); useState<string>();"],
		["a generic call with a string type", "pick<'a' | \"b\">(<p>'</p>);"],
		[
			"a generic call with a function type",
			"f<(a: string) => void>(<p>'</p>);",
		],
		["a generic arrow with a comma", "const f = <T,>(x: T) => <p>it's</p>;"],
		[
			"a generic arrow with a bound",
			"const f = <T extends A<B>>(x: T) => 'x';",
		],
		["a generic arrow with a default", "const f = <T = string,>(x: T) => 'x';"],
		["a const generic arrow", "const f = <const T,>(x: T) => 'x';"],
		["an attribute named extends", "render(<T extends='a'>'</T>);"],
		[
			"a generic function type",
			"type F = <T>(x: T, y: { a: T }) => T; f('x');",
		],
		[
			"a nested generic in a function type",
			"type F = <T>(x: A<B<T>>) => T; f('x');",
		],
		[
			"a generic call signature",
			"interface F { a: 1; <T>(x: A<T>): T }; f('x');",
		],
		[
			"a generic method named as a keyword",
			"class F { delete<T>(x: T) {} }; f('x');",
		],
		[
			"type arguments on a tag",
			"render(<A<B<'x'>, { c: () => D }> e={1}>'</A>);",
		],
		["a non-null comparison", "const a = b! <c; const d = 'x';"],
		["an optional generic call", "f?.<T>('x');"],
	])("TypeScript: %s", (_name, body) => {
		expectExact(body, "a.test.tsx");
	});

	it.each(["a.test.ts", "a.test.mts", "a.test.cts"])(
		"a type assertion in %s is never a tag",
		(path) => {
			expectExact("const a = <T>b; const c = <Foo<D>>(e); f('x');", path);
		},
	);
});

describe("locateTest: a title that JSX only shows is no live test", () => {
	it.each([
		["element text", `<p>it(${q}, {fn})</p>`, false],
		["text of a nested element", `<A><p>'</p> it(${q}) </A>`, false],
		["fragment text", `<>it(${q})</>`, false],
		["text after a container", `<p>{a} it(${q})</p>`, false],
		["text after comment openers", `<p>/* // it(${q})</p>`, false],
		["an attribute string", `<A b='it(${q})' />`, false],
		["an interpolated element", `f\`\${<p>it(${q})</p>}\``, false],
		["a spread element", `...<p>it(${q})</p>`, false],
		["a JSX comment", `<p>{/* it(${q}, () => {}); */}</p>`, true],
		["a comment inside a tag", `<A /* it(${q}) */ />`, true],
	])("a title in %s", (_name, jsx, commented) => {
		const source = `it("B0: before", () => {\n\trender(${jsx});\n});\n`;
		for (const path of ["a.test.tsx", "a.test.jsx", "a.test.js"]) {
			expect(locateTest(source, TITLE, path)).toEqual({
				ok: true,
				found: false,
				commented,
			});
			expect(
				locateTest(`${source}it.skip(${q}, () => {});\n`, TITLE, path),
			).toMatchObject({ lines: [4, 4], skipped: "unconditional" });
		}
	});
});

describe("locateTest: JSX the scan cannot read is never guessed at", () => {
	it.each([
		["an unclosed element", "render(<p>a);"],
		["a wrong closing tag", "render(<p>a</b>);"],
		["a closing tag in the wrong order", "render(<a><b></a></b>);"],
		["a closing tag without an element", "render(</p>);"],
		["an unclosed attribute string", 'render(<A b="c />);'],
		["an unclosed container", "render(<p>{a</p>);"],
		["a raw brace in text", "render(<p>a } b</p>);"],
		["a raw angle bracket in text", "render(<p>a => b</p>);"],
		["a loose character in a tag", "render(<A b; />);"],
		[
			"a comment before a tag name",
			`render(</* c */ div>it(${q}, () => {})<b></b></div>);`,
		],
	])("%s is ok: false", (_name, body) => {
		const { source } = around(body);
		expect(locateTest(source, TITLE, "a.test.tsx")).toEqual({ ok: false });
	});
});

describe("locateTest: a test call with type arguments", () => {
	const TYPED = ["a.test.ts", "a.test.mts", "a.test.tsx"];

	it.each([
		["a name", "it<Ctx>", false],
		["a modifier", "it.skip<Ctx>", "unconditional"],
		["an each table", "it.each<Row>([[1]])", false],
		[
			"an object type",
			"it.each<{ a: number; b?: A<B>; c: (d?: E) => F }>([{ a: 1 }])",
			false,
		],
		["a list after the each table", "it.each([[1]])<Ctx>", false],
		["a list on both calls", "it.each<Row>([[1]])<Ctx>", false],
		["a conditional run", "it.skipIf(a > b)<Ctx>", "conditional"],
		["a plain table", "it.each<Row>`a\n1`", false],
		["a table with values", "it.each<Row>`a | b\n${1} | ${'>'}`", false],
		["an untyped table with values", "it.each`a | b\n${1} | ${2}`", false],
		["nested generics", "it<Map<string, Array<Row>>>", false],
		["function types", "it<(a: A<B>) => void, () => C>", false],
		["string types", "it<'<' | \">\" | '(' | `>`>", false],
		["indexed and array types", "it<Parameters<typeof f>[0][]>", false],
		["comments", "it</* > */ Ctx // <\n>", false],
		["spaces and line breaks", "it.each < \n\tRow,\n\tCol\n> ([[1]]) ", false],
	])("%s", (_name, callee, skipped) => {
		const call = `${callee}(${q}, () => {})`;
		for (const path of TYPED)
			expect(locateTest(`f(a < b);\n${call};\n`, TITLE, path)).toEqual({
				ok: true,
				found: true,
				lines: [2, call.split("\n").length + 1],
				text: call,
				skipped,
			});
	});

	it.each([
		["describe.skip<Ctx>", "unconditional"],
		["describe.skip<A<(a: B) => C>>", "unconditional"],
		["describe.runIf(a)<Ctx>", "conditional"],
		["describe<Ctx>", false],
	])("inside a typed %s call", (outer, skipped) => {
		const source = `${outer}("group", () => {\n\tit(${q}, () => {});\n});\n`;
		for (const path of TYPED)
			expect(locateTest(source, TITLE, path)).toMatchObject({
				lines: [2, 2],
				skipped,
			});
	});

	it.each([
		["a greater-than", `x > (${q});`],
		["an arrow", `const f = () => (${q});`],
		["a shift", `it < a >> (${q});`],
		["comparisons joined by an operator", `f(it < 3 && x > (${q}));`],
		["comparisons in two statements", `const a = it < 3; b = x > (${q});`],
		["comparisons in two calls", `f(it < 3), x > (${q});`],
		["type arguments of another call", `g<Ctx>(${q});`],
	])("%s before the title is no test call", (_name, code) => {
		for (const path of TYPED)
			expect(locateTest(`${code}\n`, TITLE, path)).toEqual({
				ok: true,
				found: false,
				commented: false,
			});
	});

	it("a test call compared with a value is read from its own name", () => {
		for (const path of TYPED)
			expect(
				locateTest(`a < it(${q}, () => {});\n`, TITLE, path),
			).toMatchObject({ found: true, text: `it(${q}, () => {})` });
	});

	it.each([
		["a call between the brackets", `it < f(a) > (${q});`, TYPED],
		["a choice between the brackets", `it < a ? b : c > (${q});`, TYPED],
		["a generic function type", `it<<T>(a: T) => T>(${q}, () => {});`, TYPED],
		["a typed call between the brackets", `it < f<A>(a) > (${q});`, TYPED],
		["a non-null value between the brackets", `it < a! > (${q});`, TYPED],
		[
			"a nested comparison between the brackets",
			`it < (a < b) > (${q});`,
			TYPED,
		],
		["a nested negation between the brackets", `it < (!a) > (${q});`, TYPED],
		["a nested call between the brackets", `it < [f(a)] > (${q});`, TYPED],
		["a regex between the brackets", `it < [/a/] > (${q});`, TYPED],
		["an assertion between the brackets", `it < (a as B) > (${q});`, TYPED],
		["a tagged template between the brackets", `it < f\`a\` > (${q});`, TYPED],
		["a difference between the brackets", `it < a - b > (${q});`, TYPED],
		[
			"an unsure outer skip",
			`describe.skip < f(a) > (() => { it(${q}, () => {}); });`,
			TYPED,
		],
		[
			"a JavaScript file",
			`it<Ctx>(${q}, () => {});`,
			["a.test.js", "a.test.jsx"],
		],
	])("%s is never guessed at", (_name, code, paths) => {
		for (const path of paths)
			expect(locateTest(`${code}\n`, TITLE, path)).toEqual({ ok: false });
	});
});

describe("locateTest: a slash is told from a regular expression", () => {
	const PATHS = ["a.test.ts", "a.test.js", "a.test.mjs", "a.test.tsx"];

	it.each([
		["a postfix increment", "n++ / 2"],
		["a postfix decrement", "n-- / 2"],
		["a property named as a keyword", "a.in / 2"],
		["an optional property named as a keyword", "a?.default / 2"],
		["a regex literal", "/x/ / 2"],
	])(
		"a division after %s leaves a commented-out test commented out",
		(_name, division) => {
			const source = `const h = ${division}; // it(${q}, () => {});\n`;
			for (const path of PATHS)
				expect(locateTest(source, TITLE, path)).toEqual({
					ok: true,
					found: false,
					commented: true,
				});
		},
	);

	it.each(["a.test.ts", "a.test.tsx"])(
		"a division after a non-null value in %s leaves a commented-out test commented out",
		(path) => {
			for (const value of ["n!", "f()!", "a[0]!"])
				expect(
					locateTest(`const h = ${value} / 2; // it(${q});\n`, TITLE, path),
				).toEqual({ ok: true, found: false, commented: true });
		},
	);

	it("a division after a non-null value inside JSX braces", () => {
		expectExact("render(<A w={size! / 2} />);", "a.test.tsx");
	});

	it.each([
		["at the start of an interpolation", "const a = f`${/'/.exec(b)}`;"],
		["in a later interpolation", "const a = `${b}${/`/.exec(b)}`;"],
		["after a spread", "f(.../'/.exec(b));"],
		["after a condition", "if (a) /'/.exec(b);"],
		["after a negated condition without spaces", "if(a)!/'/.test(b);"],
		["after a keyword and a comment", "() => { return /* c */ /'/; };"],
		["after a negated return without spaces", "() => { return!/'/.test(a); };"],
		["after a division", "const a = b / /'/;"],
	])("a regular expression %s", (_name, body) => {
		for (const path of PATHS) expectExact(body, path);
	});
});

describe("locateTest: JSX and type parameters at the top level", () => {
	it("export default of an element keeps its text out of the tests", () => {
		const source = `export default <p>it(${q}) it's</p>;\n`;
		for (const path of ["a.test.tsx", "a.test.js"])
			expect(locateTest(source, TITLE, path)).toEqual({
				ok: true,
				found: false,
				commented: false,
			});
	});

	it.each(["  ", "\n", " \n\t"])(
		"an attribute named extends with %j before its equals sign is no type bound",
		(space) => {
			expectExact(`render(<T extends${space}='a'>it's</T>);`, "a.test.tsx");
		},
	);
});

describe("locateTest: a Python test's decorators and body", () => {
	it.each([
		["a blank line", "@pytest.mark.skip\n\ndef test_x():\n    assert True\n"],
		[
			"a comment",
			"@pytest.mark.skip\n# why it is skipped\ndef test_x():\n    assert True\n",
		],
	])("a skip mark above %s and the def still skips it", (_name, source) => {
		expect(
			locateTest(`import pytest\n\n${source}`, "test_x", "t.py"),
		).toMatchObject({
			found: true,
			skipped: "unconditional",
		});
	});

	it("code between a decorator and the def stops the decorator scan", () => {
		const source =
			"import pytest\n\n@pytest.mark.skip\ndef test_a():\n    pass\nx = 1\n\ndef test_x():\n    assert True\n";
		expect(locateTest(source, "test_x", "t.py")).toMatchObject({
			found: true,
			skipped: false,
		});
	});

	it("a multi-line def header keeps the body in the test's lines and text", () => {
		const source =
			"def test_x(\n    a,\n):\n    assert a == 1\n    assert a != 2\n\n\ndef test_y():\n    pass\n";
		const at = locateTest(source, "test_x", "t.py");
		expect(at).toMatchObject({ found: true, lines: [1, 7] });
		expect(at.text).toContain("assert a != 2");
	});

	it("a multi-line class header keeps its methods inside the class", () => {
		const source =
			"import pytest\n\n@pytest.mark.skip\nclass TestCart(\n    Base,\n):\n    def test_x(self):\n        assert True\n";
		expect(locateTest(source, "TestCart::test_x", "t.py")).toMatchObject({
			found: true,
			skipped: "unconditional",
		});
	});
});
