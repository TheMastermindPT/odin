// Types of import-guard.mjs's venv reader and path test, for src/ (allowJs is off).

/** One path a venv's site-packages file puts on Python's path, both absolute. */
export type EditablePath = { readonly file: string; readonly target: string };

export type EditableInstalls =
	| {
			readonly entries: readonly EditablePath[];
			/** `<file>: <why>` for each file whose paths cannot be told. */
			readonly unreadable: readonly string[];
	  }
	| { readonly unknown: string };

export declare const within: (folder: string, path: string) => boolean;
export declare const venvSitePackages: (venv: string) => string[];
export declare const editableInstalls: (venv: string) => EditableInstalls;
