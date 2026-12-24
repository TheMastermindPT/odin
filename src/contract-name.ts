// contract-name.ts: what the proof record (proof-read.ts) is asked for a Test Contract
// by: its feature and id, the hash of what it promises now, and whether another slice of
// the feature has a contract of the same id (then the id alone does not tell whose a
// line is).
//
// Importable: contractNames.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	contractHash,
	contractSections,
} from "../skills/_shared/test-contract.mjs";
import type { ContractName } from "./proof-read.ts";
import type { FeatureView } from "./status-artifacts.ts";
import type { StatusRead } from "./status-read.ts";

/** The Test Contract `contract` of the file at `abs`, in `feature` or in none. */
type Place = {
	readonly feature: string | null;
	readonly contract: string;
	readonly abs: string;
};

const holds = (abs: string, contract: string): boolean => {
	try {
		const sections = contractSections(readFileSync(abs, "utf-8"));
		return sections.some(({ id }) => id === contract);
	} catch {
		// The slice itself is reported where its own contract is read.
		return false;
	}
};

/** A reader of contract names over one status read; each is worked out once. */
export const contractNames = ({
	home,
	parts: { features },
}: {
	readonly home: StatusRead["home"];
	readonly parts: Pick<StatusRead["parts"], "features">;
}) => {
	const known = new Map<string, ContractName>();
	const all: readonly FeatureView[] = Array.isArray(features) ? features : [];
	const filesOf = (feature: string | null): string[] =>
		all
			.filter((f) => f.slug === feature)
			.flatMap((f) => f.slices.map((s) => join(home, s.file)));
	return ({ feature, contract, abs }: Place): ContractName => {
		const key = `${feature}\0${abs}\0${contract}`;
		const name = known.get(key) ?? {
			feature,
			slice: contract,
			hash: contractHash(readFileSync(abs, "utf-8"), contract),
			isShared:
				filesOf(feature).filter((file) => holds(file, contract)).length > 1,
		};
		known.set(key, name);
		return name;
	};
};
