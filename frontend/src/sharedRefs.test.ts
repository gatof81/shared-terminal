import { describe, expect, it } from "vitest";
import {
	ACCEPT_ATTR,
	downloadName,
	extOf,
	formatBytes,
	kindOf,
	maxBytesFor,
	openWith,
	parseSharedLine,
	personParts,
	refFor,
	refsAsText,
	sharedIdOf,
	typeLabel,
	withRefs,
} from "./sharedRefs.js";

describe("sharedIdOf", () => {
	it("takes only shared:<positive integer>", () => {
		expect(sharedIdOf("shared:12")).toBe(12);
		expect(sharedIdOf("shared:0")).toBeNull();
		expect(sharedIdOf("shared:01")).toBeNull();
		expect(sharedIdOf("shared:1a")).toBeNull();
		expect(sharedIdOf(" shared:1")).toBeNull();
		expect(sharedIdOf("https://x/shared:1")).toBeNull();
	});
});

describe("parseSharedLine", () => {
	it("reads an image and a file reference on a line of their own", () => {
		expect(parseSharedLine("![login.png](shared:3)")).toEqual({
			id: 3,
			name: "login.png",
			image: true,
		});
		expect(parseSharedLine("  [informe.pdf](shared:4) ")).toEqual({
			id: 4,
			name: "informe.pdf",
			image: false,
		});
	});
	it("refuses a reference inside a sentence", () => {
		expect(parseSharedLine("mirá ![x](shared:3)")).toBeNull();
		expect(parseSharedLine("![x](shared:3) y esto")).toBeNull();
	});
});

describe("personParts", () => {
	it("is null without a reference line (the body as always)", () => {
		expect(personParts("hola ![x](shared:1) chau")).toBeNull();
	});
	it("splits text and files; blank lines between references are one group", () => {
		const body = "Probá con estas\n\n![a.png](shared:1)\n\n![b.png](shared:2)\n[c.pdf](shared:3)";
		expect(personParts(body)).toEqual([
			{ kind: "text", text: "Probá con estas" },
			{
				kind: "refs",
				refs: [
					{ id: 1, name: "a.png", image: true },
					{ id: 2, name: "b.png", image: true },
					{ id: 3, name: "c.pdf", image: false },
				],
			},
		]);
	});
	it("only references (a message of attachments alone)", () => {
		expect(personParts("![a.png](shared:1)")).toEqual([
			{ kind: "refs", refs: [{ id: 1, name: "a.png", image: true }] },
		]);
	});
	it("keeps text after the files, with its own blank lines", () => {
		expect(personParts("[a.txt](shared:1)\n\nfin\n\n  sangría")).toEqual([
			{ kind: "refs", refs: [{ id: 1, name: "a.txt", image: false }] },
			{ kind: "text", text: "fin\n\n  sangría" },
		]);
	});
});

describe("references written by the composer", () => {
	it("an image is ![name], anything else [name]; brackets cannot end it", () => {
		expect(refFor({ id: 5, name: "a.png", mime: "image/png" })).toBe("![a.png](shared:5)");
		expect(refFor({ id: 6, name: "x [1].pdf", mime: "application/pdf" })).toBe(
			"[x (1).pdf](shared:6)",
		);
		expect(parseSharedLine(refFor({ id: 6, name: "x]\n(y).md", mime: "text/markdown" }))).toEqual({
			id: 6,
			name: "x) (y).md",
			image: false,
		});
	});
	it("go after a blank line, one per line; alone without text", () => {
		expect(withRefs("hola  \n", ["![a](shared:1)", "[b](shared:2)"])).toBe(
			"hola\n\n![a](shared:1)\n[b](shared:2)",
		);
		expect(withRefs("  ", ["[b](shared:2)"])).toBe("[b](shared:2)");
		expect(withRefs("hola", [])).toBe("hola");
	});
});

describe("compact text", () => {
	it("a reference reads as a word: «Imagen: alt», «Video: name», «Archivo: name»", () => {
		expect(refsAsText("mirá ![login](shared:1) y [r.pdf](shared:2)")).toBe(
			"mirá Imagen: login y Archivo: r.pdf",
		);
		expect(refsAsText("[grabacion.webm](shared:3) [Demo.MP4](shared:4)")).toBe(
			"Video: grabacion.webm Video: Demo.MP4",
		);
	});
});

describe("types and names", () => {
	it("an extension is 1–8 letters or digits up to the end; a link's sentence has none (#225)", () => {
		const text = "request.txt R33 (R-5A) 20261207T210505Z-767fc034e9fd";
		expect(extOf(text)).toBe("");
		expect(typeLabel(text)).toBe("ARCHIVO");
		expect(kindOf(text)).toBe("other");
		expect(extOf("informe.PDF")).toBe("pdf");
		expect(extOf("backup.tar.gz")).toBe("gz");
		expect(extOf("captura.verylongx")).toBe("");
		expect(extOf(".env")).toBe("");
		expect(extOf("sin-punto")).toBe("");
		expect(extOf("termina.")).toBe("");
	});
	it("kind by extension", () => {
		expect(kindOf("a.PNG")).toBe("image");
		expect(kindOf("a.log")).toBe("text");
		expect(kindOf("a.json")).toBe("json");
		expect(kindOf("a.zip")).toBe("zip");
		expect(kindOf("constructor")).toBe("other");
	});
	it("an iPhone's .mov is a video, with the video's cap, in the picker (#147)", () => {
		expect(kindOf("IMG_0412.MOV")).toBe("video");
		// No type in the name: the content's (#463).
		expect(kindOf("informe final", "text/markdown; charset=utf-8")).toBe("md");
		expect(kindOf("request.txt R33 (R-5A)", "text/plain;charset=utf-8")).toBe("text");
		expect(kindOf("datos", "application/json")).toBe("json");
		expect(kindOf("server.log", "text/markdown")).toBe("text");
		expect(maxBytesFor("IMG_0412.mov")).toBe(95 * 1024 * 1024);
		expect(ACCEPT_ATTR.split(",")).toContain(".mov");
		expect(downloadName({ id: 7, name: "IMG_0412.mov" }, "video/quicktime")).toBe("IMG_0412.mov");
	});
	it("a download keeps a file name, an alt gets compartido-<id>.<ext>", () => {
		expect(downloadName({ id: 3, name: "login.png" }, "image/png")).toBe("login.png");
		expect(downloadName({ id: 3, name: "Pantalla de login" }, "image/png")).toBe(
			"compartido-3.png",
		);
		expect(downloadName({ id: 4, name: "r.md" }, "text/markdown")).toBe("r.md");
		expect(downloadName({ id: 4, name: "../x" }, "text/plain")).toBe("compartido-4");
	});
	it("sizes with a decimal comma", () => {
		expect(formatBytes(340 * 1024)).toBe("340 KB");
		expect(formatBytes(2.3 * 1024 * 1024)).toBe("2,3 MB");
		expect(formatBytes(25 * 1024 * 1024)).toBe("25 MB");
		expect(formatBytes(512)).toBe("512 B");
	});
});

describe("openWith: what «Abrir» does, by the name or else the real type (#598)", () => {
	const IMAGES: Array<[string, string]> = [
		["png", "image/png"],
		["jpg", "image/jpeg"],
		["jpeg", "image/jpeg"],
		["gif", "image/gif"],
		["webp", "image/webp"],
		["avif", "image/avif"],
		["bmp", "image/bmp"],
		["ico", "image/x-icon"],
		["svg", "image/svg+xml"],
	];
	it("every image type the backend accepts: the image viewer, by name and by type", () => {
		for (const [ext, mime] of IMAGES) {
			expect(openWith(`a.${ext.toUpperCase()}`)).toBe("image");
			expect(openWith("captura del login", mime)).toBe("image");
		}
	});
	it("text types: the text viewer; a PDF: its tab; a video: its frame", () => {
		expect(openWith("x", "text/markdown; charset=utf-8")).toBe("text");
		expect(openWith("x", "application/json")).toBe("text");
		expect(openWith("x", "text/csv")).toBe("text");
		expect(openWith("server.log")).toBe("text");
		expect(openWith("x", "application/pdf")).toBe("pdf");
		expect(openWith("x", "video/quicktime")).toBe("video");
	});
	it("a ZIP or an unknown type: none (only «Descargar»); no name and no type: not known yet", () => {
		expect(openWith("export.zip")).toBe("none");
		expect(openWith("x", "application/zip")).toBe("none");
		expect(openWith("x", "application/octet-stream")).toBe("none");
		expect(openWith("informe final")).toBeNull();
		expect(openWith("request.txt R33 (R-5A)")).toBeNull();
	});
});
