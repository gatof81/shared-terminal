/**
 * filesGit.ts — Git status marks in Files' tree (#895 R-D, fase 2,
 * @designer's design §3). One letter per file (M modified, A added, U
 * untracked, ! in conflict; one letter only, by that priority: ! > M > A >
 * U), and a folder shows «•» when it holds a change at any depth, «!» when
 * a conflict. Neutral letters (COL-6), only the conflict in red; the colour
 * is never the only signal — the accessible name says it.
 *
 * The status is the root repository's, read through Git view's queue
 * (gitView.ts `refreshRootGitStatus`: never a request of Files' own beside
 * the view's). A nested repository is not marked. No polling: it is read
 * when Files is shown, on ↻, 1 s after Files' own writes; a mark that may
 * be wrong (a failed read) is not shown, and the line at the tree's foot
 * says how fresh what is shown is.
 */

import type { GitArea, GitStatus } from "./api.js";
import { refreshRootGitStatus, rootGitStatus } from "./gitView.js";

export type MarkLetter = "!" | "M" | "A" | "U";

export interface FileMark {
	letter: MarkLetter;
	/** In words, for the accessible name and the title. */
	word: string;
	/** The area «Ver cambios ›» opens: conflict > unstaged > staged > untracked. */
	area: GitArea;
}

const RANK: Record<MarkLetter, number> = { "!": 4, M: 3, A: 2, U: 1 };
const WORD: Record<MarkLetter, string> = {
	"!": "en conflicto",
	M: "modificado",
	A: "agregado",
	U: "sin seguimiento",
};
const AREA_RANK: Record<GitArea, number> = { conflict: 4, unstaged: 3, staged: 2, untracked: 1 };

let computedFrom: GitStatus | null = null;
let files = new Map<string, FileMark>();
let folders = new Map<string, "•" | "!">();

/** The change's letter, or null when it only counts for its folder (a deletion). */
export function letterOf(area: GitArea, status: string): MarkLetter | null {
	if (area === "conflict") return "!";
	if (area === "untracked") return "U";
	if (status === "D") return null;
	if (area === "staged" && status === "A") return "A";
	// M, R, C, T (staged or not): modified.
	return "M";
}

/** The marks of a status (pure; exported for tests). */
export function marksOf(data: GitStatus): {
	files: Map<string, FileMark>;
	folders: Map<string, "•" | "!">;
} {
	const f = new Map<string, FileMark>();
	const d = new Map<string, "•" | "!">();
	if (!data.repo || data.root !== "") return { files: f, folders: d };
	for (const c of data.changes) {
		const path = c.path.replace(/\/$/, "");
		const letter = letterOf(c.area, c.status);
		if (letter !== null) {
			const prev = f.get(path);
			const area = prev && AREA_RANK[prev.area] >= AREA_RANK[c.area] ? prev.area : c.area;
			const best = prev && RANK[prev.letter] >= RANK[letter] ? prev.letter : letter;
			f.set(path, { letter: best, word: WORD[best], area });
		}
		const parts = path.split("/");
		for (let i = 1; i < parts.length; i++) {
			const dir = parts.slice(0, i).join("/");
			if (c.area === "conflict") d.set(dir, "!");
			else if (!d.has(dir)) d.set(dir, "•");
		}
	}
	return { files: f, folders: d };
}

/** What can be shown now: the loaded status, or while re-reading the previous one. */
function shown(): GitStatus | null {
	const s = rootGitStatus();
	if (s.status === "loaded") return s.data;
	if (s.status === "loading") return s.prev?.data ?? null;
	return null;
}

function sync(): void {
	const data = shown();
	if (data === computedFrom) return;
	computedFrom = data;
	const m = data ? marksOf(data) : { files: new Map(), folders: new Map() };
	files = m.files;
	folders = m.folders;
}

export function fileMark(path: string): FileMark | null {
	sync();
	return files.get(path) ?? null;
}

export function folderMark(path: string): "•" | "!" | null {
	sync();
	return folders.get(path) ?? null;
}

/** The line at the tree's foot (null: nothing — not a repository, or not read yet). */
export function gitLine(running: boolean): { text: string; retry: boolean } | null {
	if (!running) return { text: "Sin estado de Git: la sesión está detenida", retry: false };
	const s = rootGitStatus();
	const at = (d: Date) => d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	if (s.status === "idle") return null;
	if (s.status === "error") {
		if (s.code === "session-not-running")
			return { text: "Sin estado de Git: la sesión está detenida", retry: false };
		return { text: "No se pudo leer el estado de Git.", retry: true };
	}
	if (s.status === "loading") {
		if (!s.prev) return { text: "Leyendo el estado de Git…", retry: false };
		return s.prev.data.repo && s.prev.data.root === ""
			? { text: `Estado de Git de las ${at(s.prev.at)}`, retry: false }
			: null;
	}
	if (!s.data.repo || s.data.root !== "") return null;
	if (s.data.truncated)
		return {
			text: "Estado de Git incompleto: hay demasiados cambios para marcarlos todos.",
			retry: false,
		};
	return { text: `Estado de Git de las ${at(s.at)}`, retry: false };
}

/** The root repository's branch as last read (null: unknown or not a repository). */
export function rootBranch(): { branch: string | null; detached: boolean } | null {
	const data = shown();
	if (!data?.repo || data.root !== "") return null;
	return { branch: data.branch, detached: data.detached };
}

let soon: ReturnType<typeof setTimeout> | null = null;

/** Read again 1 s after a write from Files (save, create, rename, move, delete, upload). */
export function refreshSoon(): void {
	if (soon !== null) clearTimeout(soon);
	soon = setTimeout(() => {
		soon = null;
		refreshRootGitStatus();
	}, 1000);
}

export { refreshRootGitStatus as refreshGit };
