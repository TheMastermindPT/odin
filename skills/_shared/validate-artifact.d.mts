// Types of validate-artifact.mjs's hashing and approved-copy lookup, for src/ (allowJs
// is off).

export declare const contentHashOf: (text: string) => string;
export declare function approvedCopies(artifactPath: string): string[];
export declare function evidenceDirs(artifactPath: string): string[];
