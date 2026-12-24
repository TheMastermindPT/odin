// decision-id.mjs: the id of a decision of `odin run` that no session asked, `<8 hex>.d`,
// which is the header of its panel (src/run-decision.ts). approval.mjs has to know one: an
// answer under such a header says what it proves only once `odin run --answer-to` kept it.
//
// Importable: isDecisionId.

const DECISION_ID = /^[0-9a-f]{8}\.d$/;

/** Whether `text` is the id of a decision of `odin run`. */
export const isDecisionId = (text) =>
	typeof text === "string" && DECISION_ID.test(text);
