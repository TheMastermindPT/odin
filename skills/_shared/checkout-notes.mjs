// checkout-notes.mjs: what a call has to say about the checkout its settings and files came
// from. The code that finds them (odin-config.mjs, main-checkout.mjs) notes it once, here,
// and `odin` (src/cli.ts) adds the notes to the diagnostics of the call, so no command has
// to remember to. Outside collectNotes (a hook, a helper run by itself) a note is dropped.
//
// Importable: noteCheckout, collectNotes.

/** The notes of the call that runs now, or null for none. */
let current = null;

/** Notes `line` for the call that runs now; the same line counts once. */
export const noteCheckout = (line) => {
	current?.add(line);
};

/** `{ value, notes }`: what `run()` returned and the lines noted while it ran. A call
    inside another leaves its notes to the outer one too. */
export const collectNotes = (run) => {
	const outer = current;
	const own = new Set();
	current = own;
	try {
		return { value: run(), notes: [...own] };
	} finally {
		current = outer;
		for (const line of own) noteCheckout(line);
	}
};
