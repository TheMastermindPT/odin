// git-path.mjs: the paths git writes in patch headers, read as the file names they
// are. A path with a space, a quote, a control character or a non-ASCII byte is
// quoted, with C escapes and octal bytes inside; a name with a space ends its header
// with a tab. Shared by src/cross-patch.ts and deep-review's net-diff.mjs.

// The C escapes git writes in a quoted path, each to its byte.
const ESCAPES = {
	a: 7,
	b: 8,
	t: 9,
	n: 10,
	v: 11,
	f: 12,
	r: 13,
	'"': 34,
	"\\": 92,
};
const encoder = new TextEncoder();

/** The bytes of one escape (`\t`, `\303`) or plain run of a quoted path. */
const bytesOf = (code, plain) => {
	if (code === undefined) return [...encoder.encode(plain ?? "")];
	if (code.length === 3) return [Number.parseInt(code, 8)];
	return Object.hasOwn(ESCAPES, code)
		? [ESCAPES[code]]
		: [...encoder.encode(code)];
};

/** The body of a path git quoted: each escape to its byte (octal ones too), then the
    bytes read as UTF-8, so a multi-byte name comes back whole. */
export const unescaped = (body) =>
	new TextDecoder().decode(
		Uint8Array.from(
			[...body.matchAll(/\\([0-7]{3}|.)|([^\\]+)/gs)].flatMap(
				([, code, plain]) => bytesOf(code, plain),
			),
		),
	);

/** The `{ path, added, deleted }` records of a `--numstat -z` output (a binary file
    counts 0 lines; a record with no path keeps path ""). */
export const numstatRecords = (out) =>
	out
		.split("\0")
		.filter((record) => record.trim() !== "")
		.map((record) => {
			const [added, deleted, ...path] = record.split("\t");
			return {
				// The path is every part after the second tab: a tab in a name is kept.
				path: path.join("\t"),
				added: Number(added) || 0,
				deleted: Number(deleted) || 0,
			};
		});

// The most paths, and path bytes, one git call names, so a long list never overflows
// the command line (Windows caps it near 32 KB): long paths fill the byte budget before
// the count.
const CHUNK_PATHS = 200;
const CHUNK_BYTES = 24 * 1024;

/** True when a path of `size` bytes does not fit in a `chunk` of `bytes` bytes. */
const chunkIsFull = (chunk, bytes, size) =>
	chunk.length > 0 &&
	(chunk.length >= CHUNK_PATHS || bytes + size > CHUNK_BYTES);

/** `paths` in chunks of at most CHUNK_PATHS paths and CHUNK_BYTES bytes (a single
    longer path is a chunk of its own), one chunk per git call. */
export function pathChunks(paths) {
	const chunks = [];
	let chunk = [];
	let bytes = 0;
	for (const path of paths) {
		const size = Buffer.byteLength(path) + 1;
		if (chunkIsFull(chunk, bytes, size)) {
			chunks.push(chunk);
			chunk = [];
			bytes = 0;
		}
		chunk.push(path);
		bytes += size;
	}
	if (chunk.length > 0) chunks.push(chunk);
	return chunks;
}

/** A header token as the path it names: a trailing tab dropped, a quoted path read
    unquoted. Any `a/` or `b/` prefix is kept. */
export const unquoted = (token) => {
	const bare = token.replace(/\t$/, "");
	return /^".*"$/.test(bare) ? unescaped(bare.slice(1, -1)) : bare;
};
