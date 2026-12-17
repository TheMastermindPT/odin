// _credential-printers.mjs — the cloud and system CLIs that print a saved token or
// password, for the outward-action hook (approve-outward-actions.mjs), which asks
// before one runs. Each test reads the words after the command word, lower-cased.
//
// Importable: SHOW_TOKEN, isCredentialPrinter, printsCredential.

// `--show-token` (not `=false`) or a short cluster holding `-t`.
export const SHOW_TOKEN =
	/^(--show-token(=(?!false$).*)?|-[A-Za-z]*t[A-Za-z]*)$/;

const hasWord = (args, ...names) => args.some((v) => names.includes(v));
const CREDENTIAL_PRINTERS = {
	aws: (args) => args[0] === "configure" && args[1] === "export-credentials",
	gcloud: (args) => hasWord(args, "print-access-token", "print-identity-token"),
	az: (args) => args[0] === "account" && args[1] === "get-access-token",
	kubectl: (args) =>
		args[0] === "config" && args[1] === "view" && hasWord(args, "--raw"),
	security: (args) =>
		/^find-(generic|internet)-password$/.test(args[0] ?? "") &&
		hasWord(args, "-w", "-g"),
	glab: (args) =>
		args[0] === "auth" &&
		args[1] === "status" &&
		args.some((v) => SHOW_TOKEN.test(v)),
};

/** Is `name` a credential printer at all? */
export const isCredentialPrinter = (name) =>
	Object.hasOwn(CREDENTIAL_PRINTERS, name) ||
	name.startsWith("docker-credential-");

/** Does the command `name` with the words `args` (lower-cased) print a saved
    credential? A docker credential helper always may. */
export const printsCredential = (name, args) =>
	!Object.hasOwn(CREDENTIAL_PRINTERS, name) || CREDENTIAL_PRINTERS[name](args);
