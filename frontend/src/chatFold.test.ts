import { describe, expect, it, vi } from "vitest";
import { foldBody, foldLabel, setFold } from "./chatFold.js";
import { markdownBlock } from "./chatMarkdown.js";

function body(text: string): HTMLElement {
	const box = document.createElement("div");
	box.className = "acp-msg-body acp-md";
	box.append(markdownBlock(text));
	document.body.replaceChildren(box);
	return box;
}

const LONG = "Primero el resumen.\n\nDos.\n\nTres.\n\n```ts\nconst x = 1;\n```\n";

describe("foldLabel", () => {
	it("counts the hidden paragraphs and says when code is among them", () => {
		const box = body(LONG);
		const blocks = [...box.querySelector(".chat-md")!.children].slice(1);
		expect(foldLabel(blocks)).toBe("Ver detalle (2 párrafos, código)");
		expect(foldLabel(blocks.slice(0, 1))).toBe("Ver detalle (1 párrafo)");
		expect(foldLabel(blocks.slice(2))).toBe("Ver detalle (código)");
	});
});

describe("foldBody", () => {
	it("leaves a single block whole: no button", () => {
		const box = foldBody(body("Una sola cosa, aunque sea larga."), "b1", false, () => {});
		expect(box.querySelector(".acp-fold-btn")).toBeNull();
		expect(box.classList.contains("is-folded")).toBe(false);
	});

	it("folds the rest behind a button with aria-expanded, text still in the DOM", () => {
		const box = foldBody(body(LONG), "b1", false, () => {});
		const btn = box.querySelector<HTMLButtonElement>(".acp-fold-btn")!;
		const rest = box.querySelector<HTMLElement>(".acp-fold-rest")!;
		expect(btn.getAttribute("aria-expanded")).toBe("false");
		expect(btn.getAttribute("aria-controls")).toBe(rest.id);
		expect(btn.textContent).toBe("Ver detalle (2 párrafos, código) ▾");
		expect(rest.hidden).toBe(true);
		expect(box.dataset.fold).toBe("b1");
		expect(box.textContent).toContain("const x = 1;");
		// The first block is still the first child (the 4-line clamp's target).
		expect(box.querySelector(".chat-md")!.firstElementChild!.textContent).toBe(
			"Primero el resumen.",
		);
	});

	it("asks the caller to open it; setFold opens and closes", () => {
		const onToggle = vi.fn();
		const box = foldBody(body(LONG), "r2", false, onToggle);
		const btn = box.querySelector<HTMLButtonElement>(".acp-fold-btn")!;
		btn.click();
		expect(onToggle).toHaveBeenCalledWith(box, true);
		setFold(box, true);
		expect(btn.getAttribute("aria-expanded")).toBe("true");
		expect(btn.textContent).toBe("Ocultar detalle ▴");
		expect(box.querySelector<HTMLElement>(".acp-fold-rest")!.hidden).toBe(false);
		btn.click();
		expect(onToggle).toHaveBeenLastCalledWith(box, false);
	});

	it("starts open when asked (a link or a search led to it)", () => {
		const box = foldBody(body(LONG), "b3", true, () => {});
		expect(box.classList.contains("is-folded")).toBe(false);
		expect(box.querySelector<HTMLElement>(".acp-fold-rest")!.hidden).toBe(false);
	});
});
