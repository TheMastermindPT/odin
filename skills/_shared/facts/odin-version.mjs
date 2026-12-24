// facts/odin-version.mjs: the version of Odin that wrote a line of the facts log.
//
// Importable: odinVersion.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PLUGIN = join(
	dirname(fileURLToPath(import.meta.url)),
	"../../../.claude-plugin/plugin.json",
);

/** The version in the plugin's manifest, "unknown" when it cannot be read. */
export const odinVersion = () => {
	try {
		return JSON.parse(readFileSync(PLUGIN, "utf-8")).version;
	} catch {
		return "unknown";
	}
};
