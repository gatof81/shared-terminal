import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchSharedBlob = vi.fn();
vi.mock("./api.js", async (orig) => ({
	...(await orig<typeof import("./api.js")>()),
	fetchSharedBlob: (id: number) => fetchSharedBlob(id),
}));

const { markdownBlock } = await import("./chatMarkdown.js");
const { personBody } = await import("./sharedMedia.js");
const { personParts } = await import("./sharedRefs.js");
const { releaseShared } = await import("./sharedStore.js");

beforeEach(() => {
	releaseShared();
	fetchSharedBlob.mockReset();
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
