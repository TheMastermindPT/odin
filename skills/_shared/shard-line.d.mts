// Types of shard-line.mjs, for src/ (allowJs is off).

/** The file calls a shard append makes: a seam, so tests can replay a race. */
export type AppendFs = {
	readonly mkdir: (dir: string) => void;
	readonly openAppend: (shard: string) => number;
	readonly write: (fd: number, bytes: Buffer) => number;
	readonly close: (fd: number) => void;
};

export declare const appendShardLine: (
	shard: string,
	record: object,
	fs?: AppendFs,
) => void;
