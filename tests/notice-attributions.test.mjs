// tests/notice-attributions.test.mjs — NOTICE keeps every third-party attribution Odin
// owes: rpiv-mono (the code Odin was derived from), cross-spawn (the Windows launch
// port) and mattpocock/skills (adapted skill guidance). Each comes with its source
// link, its copyright line and the MIT permission text.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const NOTICE = readFileSync(new URL("../NOTICE", import.meta.url), "utf-8");

const ATTRIBUTIONS = [
	{
		source: "https://github.com/juicesharp/rpiv-mono",
		copyright: "Copyright (c) 2026 juicesharp",
	},
	{
		source: "https://github.com/moxystudio/node-cross-spawn",
		copyright: "Copyright (c) 2018 Made With MOXY Lda <hello@moxy.studio>",
	},
	{
		source: "https://github.com/mattpocock/skills",
		copyright: "Copyright (c) 2026 Matt Pocock",
	},
];

const PERMISSION = "Permission is hereby granted, free of charge";

describe("NOTICE attributions", () => {
	it.each(ATTRIBUTIONS)("credits $source", ({ source, copyright }) => {
		expect(NOTICE).toContain(source);
		expect(NOTICE).toContain(copyright);
	});

	it("carries the MIT permission text once per attribution", () => {
		expect(NOTICE.split(PERMISSION)).toHaveLength(ATTRIBUTIONS.length + 1);
	});

	it("names what was adapted from mattpocock/skills, and the version", () => {
		expect(NOTICE).toMatch(/mattpocock\/skills v1\.3\.1/);
		for (const part of [
			"/odin:diagnose",
			"/odin:wayfinder",
			"domain-modeling",
			"prototype",
		])
			expect(NOTICE).toContain(part);
	});
});
