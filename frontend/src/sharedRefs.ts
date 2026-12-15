/**
 * sharedRefs.ts — the `shared:<id>` references of a message (#894 R-C), pure.
 *
 * A shared file (an agent's `st share`, a person's attachment) reaches a
 * message as Markdown in its text: `![alt](shared:<id>)` for an image,
 * `[name](shared:<id>)` for anything else. The feed carries nothing more,
 * so everything the thread shows of a file comes from that reference: its
 * id, the name or alt written in it, and whether it is an image.
 */

export interface SharedRef {
	id: number;
	/** The alt (image) or the link text (other), as written. */
	name: string;
	image: boolean;
}

/** A whole line that is only one reference (a person's message). */
const LINE_RE = /^(!?)\[([^\]\n]*)\]\(shared:([1-9][0-9]{0,15})\)$/;
/** Any reference inside a text (the compact quotes). */
const ANY_RE = /(!?)\[([^\]\n]*)\]\(shared:[1-9][0-9]{0,15}\)/g;

/** `shared:<id>` → the id; anything else null. */
export function sharedIdOf(url: string): number | null {
	const m = /^shared:([1-9][0-9]{0,15})$/.exec(url);
	if (!m) return null;
	const n = Number(m[1]);
	return Number.isSafeInteger(n) ? n : null;
}

export function parseSharedLine(line: string): SharedRef | null {
	const m = LINE_RE.exec(line.trim());
	if (!m) return null;
	const id = sharedIdOf(`shared:${m[3]}`);
	return id === null ? null : { id, name: m[2] as string, image: m[1] === "!" };
}

export type PersonPart = { kind: "text"; text: string } | { kind: "refs"; refs: SharedRef[] };

/**
 * A person's message as it is drawn: its text is never Markdown, and only a
 * line that is nothing but one reference becomes a file (consecutive ones,
 * blank lines between them included, are one group). A reference inside a
 * sentence stays text. Null when there is no such line: the body as always.
 */
export function personParts(body: string): PersonPart[] | null {
	const lines = body.split("\n");
	if (!lines.some((l) => parseSharedLine(l) !== null)) return null;
	const out: PersonPart[] = [];
	let text: string[] = [];
	let refs: SharedRef[] = [];
	let blanks = 0;
	const flushText = () => {
		const t = text.join("\n").replace(/^\n+|\s+$/g, "");
		if (t !== "") out.push({ kind: "text", text: t });
		text = [];
	};
	for (const line of lines) {
		const ref = parseSharedLine(line);
		if (ref) {
			if (refs.length === 0) flushText();
			refs.push(ref);
			blanks = 0;
		} else if (refs.length > 0 && line.trim() === "") {
			blanks++;
		} else {
			if (refs.length > 0) {
				out.push({ kind: "refs", refs });
				refs = [];
			}
			if (blanks > 0) text.push(...Array<string>(blanks).fill(""));
			blanks = 0;
			text.push(line);
		}
	}
	if (refs.length > 0) out.push({ kind: "refs", refs });
	flushText();
	return out;
}

/**
 * The compact views (Pendientes, clipped quotes): a word, never an icon nor
 * a file — «Imagen: login.png», «Video: grabacion.webm», «Archivo: informe.pdf».
 */
export function refsAsText(text: string): string {
	return text.replace(ANY_RE, (_all, bang: string, name: string) =>
		bang === "!"
			? `Imagen: ${name || "sin nombre"}`
			: VIDEO_EXT.has(extOf(name))
				? `Video: ${name}`
				: `Archivo: ${name || "sin nombre"}`,
	);
}

/** A name as reference text: brackets and line breaks would end the reference. */
function refText(name: string): string {
	return name.replace(/[[\]\n\r]/g, (c) => (c === "[" ? "(" : c === "]" ? ")" : " "));
}

/** The reference a person's attachment adds to the message. */
export function refFor(file: { id: number; name: string; mime: string }): string {
	const t = refText(file.name);
	return file.mime.startsWith("image/")
		? `![${t}](shared:${file.id})`
		: `[${t}](shared:${file.id})`;
}

/** The text sent: what was typed, then a blank line and one reference per line. */
export function withRefs(text: string, refs: readonly string[]): string {
	if (refs.length === 0) return text;
	const t = text.replace(/\s+$/, "");
	return t === "" ? refs.join("\n") : `${t}\n\n${refs.join("\n")}`;
}

// ── Types ────────────────────────────────────────────────────────────────

export type SharedKind = "image" | "video" | "pdf" | "md" | "json" | "text" | "zip" | "other";

const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "ico", "svg"]);
// mov: what an iPhone records (video/quicktime, #147); it may be HEVC, which
// Chrome/Firefox cannot play — the viewer says so (sharedVideo.ts).
const VIDEO_EXT = new Set(["mp4", "webm", "mov"]);
// A Map (the key comes from a file name: `constructor` must miss).
const KIND_BY_EXT = new Map<string, SharedKind>([
	["pdf", "pdf"],
	["md", "md"],
	["json", "json"],
	["txt", "text"],
	["log", "text"],
	["csv", "text"],
	["zip", "zip"],
]);

/**
 * The extension: 1–8 letters or digits after the last dot, up to the end.
 * A reference's text is free (`[request.txt R33 (R-5A) 2026…](shared:254)`):
 * whatever follows a dot is not an extension unless it looks like one, or the
 * card's type chip would carry the whole sentence (#225). None ⇒ "".
 */
export function extOf(name: string): string {
	const m = /^.+\.([A-Za-z0-9]{1,8})$/.exec(name);
	return m ? (m[1] as string).toLowerCase() : "";
}

// The types the backend serves its text files with (acp/shared.ts SHARED_TYPES).
const KIND_BY_MIME = new Map<string, SharedKind>([
	["application/pdf", "pdf"],
	["text/markdown", "md"],
	["application/json", "json"],
	["text/plain", "text"],
	["text/csv", "text"],
	["application/zip", "zip"],
]);

/**
 * A file's kind by its name, else by `mime`. A reference's text is free
 * (`st share --alt "informe final"`, `[request.txt R33 …](shared:254)`), so
 * the name can say nothing; the content's type (a blob's, «text/markdown;
 * charset=utf-8») is the server's, derived from the file's real name (#463).
 */
export function kindOf(name: string, mime?: string): SharedKind {
	const ext = extOf(name);
	const type = mime?.split(";")[0]?.trim().toLowerCase() ?? "";
	if (IMAGE_EXT.has(ext) || type.startsWith("image/")) return "image";
	if (VIDEO_EXT.has(ext) || type.startsWith("video/")) return "video";
	return KIND_BY_EXT.get(ext) ?? KIND_BY_MIME.get(type) ?? "other";
}

/** The type label of a card or a library row: PDF, MD, PNG… (from the extension). */
export function typeLabel(name: string): string {
	const ext = extOf(name);
	return ext ? ext.toUpperCase() : "ARCHIVO";
}

/**
 * What «Abrir» does with a file: the image viewer, the text viewer, the
 * PDF's tab, the video's own frame — or "none", only «Descargar» (a ZIP).
 * Null: the name says no type and the type is not known yet (the card
 * reads the record before it offers «Abrir»).
 */
export type OpenWith = "image" | "text" | "pdf" | "video" | "none";

export function openWith(name: string, mime?: string): OpenWith | null {
	const kind = kindOf(name, mime);
	if (kind === "image" || kind === "pdf" || kind === "video") return kind;
	if (kind === "md" || kind === "json" || kind === "text") return "text";
	if (kind === "zip") return "none";
	return mime ? "none" : null;
}

/** A reference to a video (by the extension of its name: the feed says nothing more). */
export function isVideoRef(ref: { name: string; image: boolean }): boolean {
	return !ref.image && VIDEO_EXT.has(extOf(ref.name));
}

/** Per file (acp/shared.ts): 25 MB, a video 95 MB (under the proxy's 100 MB body: ACP_SHARED_VIDEO_MAX_MB). */
export const MAX_BYTES = 25 * 1024 * 1024;
export const VIDEO_MAX_BYTES = 95 * 1024 * 1024;
export function maxBytesFor(name: string): number {
	return VIDEO_EXT.has(extOf(name)) ? VIDEO_MAX_BYTES : MAX_BYTES;
}

/** What the backend accepts (acp/shared.ts SHARED_TYPES), for the composer's check. */
export const ACCEPTED_EXT: ReadonlySet<string> = new Set([
	...IMAGE_EXT,
	...VIDEO_EXT,
	"pdf",
	"md",
	"txt",
	"log",
	"json",
	"csv",
	"zip",
]);

/** The file picker's `accept`. */
export const ACCEPT_ATTR = [...ACCEPTED_EXT].map((e) => `.${e}`).join(",");

const MIME_EXT = new Map<string, string>([
	["image/png", "png"],
	["image/jpeg", "jpg"],
	["image/gif", "gif"],
	["image/webp", "webp"],
	["image/avif", "avif"],
	["image/bmp", "bmp"],
	["image/x-icon", "ico"],
	["image/svg+xml", "svg"],
	["application/pdf", "pdf"],
	["video/mp4", "mp4"],
	["video/webm", "webm"],
	["video/quicktime", "mov"],
]);

/**
 * The name a download is saved under. A reference's text is an alt for an
 * image (`st share --alt "Pantalla de login"`): used only when it already
 * ends in the type's extension, else `compartido-<id>.<ext>`.
 */
export function downloadName(ref: { id: number; name: string }, mime: string): string {
	const want = MIME_EXT.get(mime.split(";")[0]?.trim() ?? "");
	const ext = extOf(ref.name);
	if (ref.name.trim() !== "" && !/[\\/]/.test(ref.name) && (want === undefined || ext === want))
		return ref.name.trim();
	return `compartido-${ref.id}${want ? `.${want}` : ""}`;
}

/** A name cut in the middle: the start and the extension stay readable. */
export function middleCut(name: string, max = 28): string {
	if (name.length <= max) return name;
	const keep = max - 1;
	const tail = Math.min(Math.ceil(keep / 2), 10);
	return `${name.slice(0, keep - tail)}…${name.slice(-tail)}`;
}

/** «340 KB», «2,3 MB» (es-AR decimal comma). */
export function formatBytes(n: number): string {
	if (n < 1024) return `${n} B`;
	const units = ["KB", "MB", "GB"];
	let v = n / 1024;
	let u = 0;
	while (v >= 1024 && u < units.length - 1) {
		v /= 1024;
		u++;
	}
	const s =
		v >= 100 || u === 0
			? String(Math.round(v))
			: v.toFixed(1).replace(/\.0$/, "").replace(".", ",");
	return `${s} ${units[u]}`;
}
