import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchSharedBlob = vi.fn();
const fetchSharedProgress = vi.fn();
const acpSharedMeta = vi.fn();
vi.mock("./api.js", async (orig) => ({
	...(await orig<typeof import("./api.js")>()),
	fetchSharedBlob: (id: number) => fetchSharedBlob(id),
	fetchSharedProgress: (...a: unknown[]) => fetchSharedProgress(...a),
	acpSharedMeta: (id: number) => acpSharedMeta(id),
}));
const saveBlob = vi.fn();
vi.mock("./saveBlob.js", () => ({ saveBlob: (...a: unknown[]) => saveBlob(...a) }));

const { markdownBlock } = await import("./chatMarkdown.js");
const { personBody } = await import("./sharedMedia.js");
const { personParts } = await import("./sharedRefs.js");
const { releaseShared } = await import("./sharedStore.js");

beforeEach(() => {
	releaseShared();
	fetchSharedBlob.mockReset();
	saveBlob.mockReset();
	// A read that never ends would hold one of the 3 places for the next tests.
	fetchSharedBlob.mockImplementation(() => Promise.reject(new Error("offline")));
	globalThis.URL.createObjectURL ??= () => "blob:x";
	globalThis.URL.revokeObjectURL ??= () => {};
});

describe("an agent's answer", () => {
	it("one image: a frame with its caption; a file: a card", () => {
		const md = markdownBlock("Listo:\n\n![Login](shared:1)\n\nY el [informe.pdf](shared:2).");
		expect(md.querySelectorAll(".md-media")).toHaveLength(1);
		expect(md.querySelector(".md-media-open")?.getAttribute("aria-label")).toBe(
			"Ver imagen: Login",
		);
		expect(md.querySelector(".md-media-cap")?.textContent).toBe("Login");
		const card = md.querySelector(".shared-card");
		expect(card?.querySelector(".shared-card-type")?.textContent).toBe("PDF");
		expect(
			[...(card?.querySelectorAll("button") ?? [])].map((b) => b.getAttribute("aria-label")),
		).toEqual(["Abrir informe.pdf", "Descargar informe.pdf"]);
	});
	it("images in a row (one paragraph or image-only paragraphs) are one strip; +N past 4", () => {
		const refs = [1, 2, 3, 4, 5, 6, 7].map((i) => `![i${i}](shared:${i})`);
		const md = markdownBlock(`${refs.slice(0, 3).join(" ")}\n\n${refs.slice(3).join("\n\n")}`);
		const tiles = [...md.querySelectorAll(".md-tile")];
		expect(md.querySelectorAll(".md-strip")).toHaveLength(1);
		expect(tiles).toHaveLength(4);
		expect(tiles[1]?.getAttribute("aria-label")).toBe("Ver imagen 2 de 7: i2");
		expect(md.querySelector(".md-tile-more")?.textContent).toBe("+4");
	});
	it("a link whose text is a sentence: ARCHIVO, the whole text as the name (#225)", () => {
		const text = "request.txt R33 (R-5A) 20261207T210505Z-767fc034e9fd";
		const md = markdownBlock(`- [${text}](shared:254)`);
		const card = md.querySelector("li .shared-card");
		expect(card?.querySelector(".shared-card-type")?.textContent).toBe("ARCHIVO");
		expect(card?.querySelector(".shared-card-name")?.textContent).toBe(text);
		expect(card?.querySelector(".file-icon")).not.toBeNull();
	});
	it("a ZIP has no «Abrir»", () => {
		const md = markdownBlock("[x.zip](shared:9)");
		expect([...md.querySelectorAll(".shared-card button")].map((b) => b.textContent)).toEqual([
			"Descargar",
		]);
	});
	it("an image is read once by id: a re-render of a loaded one does not read it again", async () => {
		fetchSharedBlob.mockResolvedValue(new Blob(["x"], { type: "image/png" }));
		document.body.append(markdownBlock("![a](shared:3)"));
		await vi.waitFor(() => expect(fetchSharedBlob).toHaveBeenCalledTimes(1));
		await new Promise((r) => setTimeout(r, 0));
		const again = markdownBlock("![a](shared:3)");
		expect(again.querySelector<HTMLImageElement>(".md-media-img")?.hidden).toBe(false);
		expect(fetchSharedBlob).toHaveBeenCalledTimes(1);
		document.body.replaceChildren();
	});
	it("404 is «ya no está disponible» in the same frame", async () => {
		fetchSharedBlob.mockRejectedValue(Object.assign(new Error("x"), { status: 404 }));
		const md = markdownBlock("![a.png](shared:4)");
		document.body.append(md);
		await vi.waitFor(() =>
			expect(md.querySelector(".md-media-msg")?.textContent).toBe("a.png ya no está disponible"),
		);
		expect(md.querySelector<HTMLElement>(".md-media")?.dataset.state).toBe("gone");
		document.body.replaceChildren();
	});
	it("at most 3 reads at once", async () => {
		const pending: Array<(b: Blob) => void> = [];
		fetchSharedBlob.mockImplementation(() => new Promise<Blob>((r) => pending.push(r)));
		const refs = [11, 12, 13, 14, 15].map((i) => `![i${i}](shared:${i})`).join("\n\nx\n\n");
		document.body.append(markdownBlock(refs));
		await new Promise((r) => setTimeout(r, 0));
		expect(fetchSharedBlob).toHaveBeenCalledTimes(3);
		pending.shift()?.(new Blob(["x"]));
		await vi.waitFor(() => expect(fetchSharedBlob).toHaveBeenCalledTimes(4));
		for (const r of pending.splice(0)) r(new Blob(["x"]));
		await vi.waitFor(() => expect(fetchSharedBlob).toHaveBeenCalledTimes(5));
		for (const r of pending.splice(0)) r(new Blob(["x"]));
		document.body.replaceChildren();
	});
});

describe("a person's message", () => {
	it("text stays text; only a line that is one reference is a file", () => {
		const parts = personParts(
			"Mirá **esto** ![x](shared:1)\n\n![a.png](shared:2)\n[b.log](shared:3)",
		);
		const body = personBody(parts ?? []);
		expect(body.querySelector("pre.acp-msg-text")?.textContent).toBe(
			"Mirá **esto** ![x](shared:1)",
		);
		expect(body.querySelectorAll(".md-media")).toHaveLength(1);
		expect(body.querySelector(".shared-card-name")?.textContent).toBe("b.log");
	});
});

const { ApiCodeError } = await import("./api.js");

describe("a video (Adjuntos II)", () => {
	const tick = () => new Promise((r) => setTimeout(r, 0));
	beforeEach(() => {
		fetchSharedProgress.mockReset();
		acpSharedMeta.mockReset();
		acpSharedMeta.mockImplementation((id: number) =>
			Promise.resolve({ id, size: 13 * 1024 * 1024 }),
		);
		HTMLMediaElement.prototype.play = () => Promise.resolve();
	});
	const thread = (md: string) => {
		const root = markdownBlock(md);
		document.body.replaceChildren(root);
		return root;
	};
	const frame = (root: HTMLElement, i = 0) =>
		root.querySelectorAll<HTMLElement>(".md-video-frame")[i] as HTMLElement;

	it("a link to an mp4 / webm is a frame with «Cargar video · size» — nothing downloaded", async () => {
		const root = thread("Mirá [grabacion-login.webm](shared:31)");
		await tick();
		expect(acpSharedMeta).toHaveBeenCalledWith(31);
		const f = frame(root);
		expect(f.dataset.state).toBe("idle");
		const b = f.querySelector("button") as HTMLButtonElement;
		expect(b.textContent).toBe("Cargar video · 13 MB");
		expect(b.getAttribute("aria-label")).toBe("Cargar video grabacion-login.webm, 13 MB");
		expect(fetchSharedProgress).not.toHaveBeenCalled();
	});

	it("loads with progress, then plays; a second video releases the first", async () => {
		fetchSharedProgress.mockImplementation(
			async (_id: number, _s: AbortSignal, on: (l: number, t: number) => void) => {
				on(4 * 1024 * 1024, 13 * 1024 * 1024);
				return new Blob(["v"], { type: "video/webm" });
			},
		);
		const root = thread("[a.webm](shared:1)\n\n[b.mp4](shared:2)");
		await tick();
		frame(root, 0).querySelector("button")?.click();
		await tick();
		expect(frame(root, 0).dataset.state).toBe("ready");
		expect(frame(root, 0).querySelector("video")?.getAttribute("src")).toBe("blob:x");
		frame(root, 1).querySelector("button")?.click();
		await tick();
		expect(frame(root, 1).dataset.state).toBe("ready");
		expect(frame(root, 0).dataset.state).toBe("idle");
	});

	it("Cancelar goes back; a failure offers Reintentar; a 404 says it is gone", async () => {
		let signal: AbortSignal | null = null;
		fetchSharedProgress.mockImplementation(
			(_id: number, s: AbortSignal) =>
				new Promise((_r, reject) => {
					signal = s;
					s.addEventListener("abort", () => reject(new DOMException("abort", "AbortError")));
				}),
		);
		const root = thread("[a.webm](shared:5)");
		await tick();
		frame(root).querySelector("button")?.click();
		await tick();
		expect(frame(root).dataset.state).toBe("loading");
		expect(frame(root).querySelector("[role=progressbar]")).not.toBeNull();
		[...frame(root).querySelectorAll("button")].find((b) => b.textContent === "Cancelar")?.click();
		await tick();
		expect((signal as AbortSignal | null)?.aborted).toBe(true);
		expect(frame(root).dataset.state).toBe("idle");

		fetchSharedProgress.mockRejectedValueOnce(new ApiCodeError("HTTP 502", null, 502));
		frame(root).querySelector("button")?.click();
		await tick();
		expect(frame(root).dataset.state).toBe("error");
		expect(frame(root).textContent).toContain("No se pudo cargar a.webm.");
		fetchSharedProgress.mockRejectedValueOnce(new ApiCodeError("HTTP 404", "not-found", 404));
		[...frame(root).querySelectorAll("button")]
			.find((b) => b.textContent === "Reintentar")
			?.click();
		await tick();
		expect(frame(root).dataset.state).toBe("gone");
		expect(frame(root).textContent).toBe("a.webm ya no está disponible");
	});
});

describe("«Abrir» of a link whose text names no type (#463)", () => {
	const blob = (text: string, type: string) => new Blob([text], { type });
	const openCard = async (markdown: string) => {
		const md = markdownBlock(markdown);
		document.body.append(md);
		md.querySelector<HTMLButtonElement>(".shared-card-open")?.click();
		await vi.waitFor(() => expect(fetchSharedBlob).toHaveBeenCalled());
		return md;
	};
	beforeEach(() => {
		document.body.replaceChildren();
	});

	it("a Markdown file: the text viewer, rendered, from the one read", async () => {
		fetchSharedBlob.mockResolvedValue(blob("# Informe\n\nhola", "text/markdown; charset=utf-8"));
		await openCard("[informe final](shared:31)");
		await vi.waitFor(() =>
			expect(document.querySelector(".shared-text .st-body h1")?.textContent).toBe("Informe"),
		);
		expect(document.querySelector(".shared-text .st-title")?.textContent).toBe("informe final");
		expect(fetchSharedBlob).toHaveBeenCalledTimes(1);
		expect(saveBlob).not.toHaveBeenCalled();
	});
	it("a TXT behind a sentence with a dot: the text viewer, in mono", async () => {
		fetchSharedBlob.mockResolvedValue(blob("línea 1\nlínea 2\n", "text/plain;charset=utf-8"));
		await openCard("[request.txt R33 (R-5A) 20261207T210505Z](shared:32)");
		await vi.waitFor(() =>
			expect(document.querySelector(".shared-text .st-pre")?.textContent).toBe(
				"línea 1\nlínea 2\n",
			),
		);
		expect(saveBlob).not.toHaveBeenCalled();
	});
	it("anything else is saved, as «Descargar» would", async () => {
		fetchSharedBlob.mockResolvedValue(blob("PK", "application/zip"));
		await openCard("[el export](shared:33)");
		await vi.waitFor(() => expect(saveBlob).toHaveBeenCalledTimes(1));
		expect(saveBlob.mock.calls[0]?.[1]).toBe("el export");
		expect(document.querySelector(".shared-text")).toBeNull();
	});
});
