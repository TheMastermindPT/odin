// json-schema.ts — the envelope tests' JSON Schema validator: src/json-schema-check.ts,
// the one `odin cross` checks the other model's output with, so the tests and the command read a
// schema the same way (the keywords src/contract.ts emits and nothing else; an unknown
// keyword is an error).

export { validate } from "../../src/json-schema-check.ts";
