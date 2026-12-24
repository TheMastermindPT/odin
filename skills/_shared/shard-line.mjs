// shard-line.mjs: the one append rule of odin's records (the proof, suite-run and review
// lines), for the commands in src/ and the hooks alike.
//
// The append is one `writeSync` of `\n<json>\n` on an append-mode handle, never
// read-modify-write and never a read at all. Under O_APPEND each write's range is
// reserved at the end at once, so concurrent writers never split each other's bytes;
// the leading `\n` closes off a line torn by a crashed writer, so it never swallows the
// record. Looking at the last byte first would race (a read can see another write
// still copying in, and a torn line can land between the look and the write), so no
// writer looks. The cost is an empty line between records, which a reader skips. A
// short write is an error, never followed by a second write that could interleave.
//
// Importable: appendShardLine.

import { closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { dirname } from "node:path";

const DISK = {
	mkdir: (dir) => mkdirSync(dir, { recursive: true }),
	openAppend: (shard) => openSync(shard, "a"),
	write: (fd, bytes) => writeSync(fd, bytes),
	close: closeSync,
};

/** Appends `record` to `shard` as `\n<json>\n` in one append-mode write that never
    reads the file first (see the header); a short write throws, never writes again. */
export const appendShardLine = (shard, record, fs = DISK) => {
	fs.mkdir(dirname(shard));
	const bytes = Buffer.from(`\n${JSON.stringify(record)}\n`, "utf-8");
	const fd = fs.openAppend(shard);
	try {
		const written = fs.write(fd, bytes);
		if (written !== bytes.length)
			throw new Error(`wrote ${written} of ${bytes.length} bytes`);
	} finally {
		fs.close(fd);
	}
};
