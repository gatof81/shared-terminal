// What the agents leave in /tmp, pruned by slot 1 when it starts (#539).
// Apart from runner.mjs so a test can run it (the runner is a process with
// side effects on import).
import { lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";

/** Newest mtime and total bytes of a tree, by lstat: a symlink is the link itself, never its target. */
function measure(p) {
	const st = lstatSync(p);
	let newest = st.mtimeMs;
	let bytes = st.isFile() ? st.size : 0;
	if (st.isDirectory()) {
		for (const name of readdirSync(p)) {
			const sub = measure(path.join(p, name));
			newest = Math.max(newest, sub.newest);
			bytes += sub.bytes;
		}
	}
	return { newest, bytes };
}

/**
 * Removes the first-level entries of `root` with nothing modified for `keepMs`
 * — the newest mtime anywhere inside, not the entry's own: a directory's mtime
 * moves only when its direct children change, and a run that writes deep in it
 * is still using it. `protect` names entries never touched (an open work, a
 * running message). A `root` that is a symlink or not a directory is left
 * alone. Nothing is followed: an entry that is a symlink is removed as a link,
 * and `rmSync` unlinks the symlinks inside a tree without entering them. One
 * entry that fails is counted and skipped. → {entries, bytes, errors}
 */
export function pruneOld(root, { keepMs, protect = new Set(), now = Date.now() }) {
	const out = { entries: 0, bytes: 0, errors: 0 };
	let base;
	try {
		if (!lstatSync(root).isDirectory()) return out;
		base = realpathSync(root);
	} catch {
		return out; // no such directory: nothing to prune
	}
	for (const name of readdirSync(base)) {
		if (protect.has(name)) continue;
		const p = path.join(base, name);
		// A name from readdir has no "/", so this holds by construction; checked
		// anyway because the cost of being wrong is an rm -r outside the folder.
		if (path.dirname(p) !== base) continue;
		try {
			const { newest, bytes } = measure(p);
			if (now - newest <= keepMs) continue;
			rmSync(p, { recursive: true, force: true });
			out.entries++;
			out.bytes += bytes;
		} catch {
			out.errors++;
		}
	}
	return out;
}
