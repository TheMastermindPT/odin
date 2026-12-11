// folder-order.mjs: the one order for every list of folders recon prints.
//
// Importable: byFolder.

const folderKey = (dir) => (dir === "." ? "" : `${dir}/`);

/** Compares folders as `<dir>/` (the root "." first), so each folder sits right before
    its subfolders. */
export const byFolder = (a, b) => {
	const [x, y] = [folderKey(a), folderKey(b)];
	if (x === y) return 0;
	return x < y ? -1 : 1;
};
