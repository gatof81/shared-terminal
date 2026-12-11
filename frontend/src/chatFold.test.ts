import { describe, expect, it, vi } from "vitest";
import { foldBody, foldLabel, foldRefs, forYouNew, namesOwner, setFold } from "./chatFold.js";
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
	it("a single block: its button waits for measureFolds (shown only past 4 lines)", () => {
		const box = foldBody(body("Una sola cosa."), "b1", false, () => {});
		const btn = box.querySelector<HTMLElement>(".acp-fold-btn")!;
		expect(btn.hidden).toBe(true);
		expect(btn.hasAttribute("aria-controls")).toBe(false);
		expect(box.hasAttribute("data-single")).toBe(true);
	});

	it("folds the rest behind a button with aria-expanded, text still in the DOM", () => {
		const box = foldBody(body(LONG), "b1", false, () => {});
		const btn = box.querySelector<HTMLButtonElement>(".acp-fold-btn")!;
		const rest = [...box.querySelectorAll<HTMLElement>(".acp-fold-rest")];
		expect(rest).toHaveLength(3);
		expect(btn.getAttribute("aria-expanded")).toBe("false");
		expect(btn.getAttribute("aria-controls")).toBe(rest.map((r) => r.id).join(" "));
		expect(btn.textContent).toBe("Ver detalle (2 párrafos, código) ▾");
		expect(rest.every((r) => r.hidden)).toBe(true);
		expect(box.dataset.fold).toBe("b1");
		expect(box.textContent).toContain("const x = 1;");
		// The first block: the 4-line clamp's target.
		expect(box.querySelector(".acp-fold-head")!.textContent).toBe("Primero el resumen.");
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

	it("never folds a shared file: only the text blocks around it", () => {
		const box = foldBody(
			body("Mirá la captura.\n\n![la pantalla](shared:12)\n\nEl detalle técnico."),
			"r4",
			false,
			() => {},
		);
		expect(box.querySelectorAll(".acp-fold-rest")).toHaveLength(1);
		expect(box.querySelector(".acp-fold-rest")!.textContent).toBe("El detalle técnico.");
		expect(box.querySelector(".acp-fold-btn")!.textContent).toBe("Ver detalle (1 párrafo) ▾");
		const order = () =>
			[...box.querySelector(".chat-md")!.children].map((c) =>
				c.classList.contains("acp-fold-btn")
					? "control"
					: c.matches(".md-figure, .md-media-group")
						? "imagen"
						: c.textContent,
			);
		expect(order()).toEqual(["Mirá la captura.", "control", "imagen", "El detalle técnico."]);
		const between = foldBody(
			body("Uno.\n\nDos.\n\n![la pantalla](shared:12)\n\nTres."),
			"r7",
			false,
			() => {},
		);
		const shown = [...between.querySelector(".chat-md")!.children]
			.filter((c) => !(c as HTMLElement).hidden)
			.map((c) =>
				c.classList.contains("acp-fold-btn") ? "control" : c.textContent ? c.textContent : "imagen",
			);
		expect(shown[0]).toBe("Uno.");
		expect(shown[1]).toBe("control");
		const only = foldBody(
			body("Mirá la captura.\n\n![la pantalla](shared:12)"),
			"r5",
			false,
			() => {},
		);
		expect(only.querySelector<HTMLElement>(".acp-fold-btn")!.hidden).toBe(true);
		const picture = foldBody(body("![la pantalla](shared:12)"), "r6", false, () => {});
		expect(picture.querySelector(".acp-fold-btn")).toBeNull();
	});

	it("«Para @owner:» never folds: under the 1st paragraph, in order, in its own words", () => {
		const box = foldBody(
			body(
				"Le pido a @arq la revisión.\n\nDetalle técnico.\n\n**Para @owner:** se publica hoy.\n\nMás detalle.\n\nPara @owner: y mañana otro.",
			),
			"b8",
			false,
			() => {},
		);
		const md = box.querySelector(".chat-md")!;
		const kids = [...md.children].map((c) =>
			c.classList.contains("acp-for-owner")
				? `vos:${c.textContent}`
				: c.classList.contains("acp-fold-btn")
					? "control"
					: c.textContent,
		);
		expect(kids).toEqual([
			"Le pido a @arq la revisión.",
			"vos:Para vos se publica hoy.",
			"vos:Para vos y mañana otro.",
			"control",
			"Detalle técnico.",
			"Más detalle.",
		]);
		expect(box.querySelector(".acp-fold-btn")!.textContent).toBe("Ver detalle (2 párrafos) ▾");
		// «Para vos» in place of the prefix (#419) — in bold too, whose empty
		// <strong> goes — then the author's words; the label is the first child.
		const marked = [...md.querySelectorAll(".acp-for-owner")];
		for (const p of marked) {
			expect(p.firstElementChild?.className).toBe("acp-for-you-tag");
			expect(p.querySelector("strong")).toBeNull();
		}
		forYouNew(box, true);
		expect(marked.map((p) => p.firstElementChild?.textContent)).toEqual([
			"Para vos · nuevo",
			"Para vos · nuevo",
		]);
		forYouNew(box, false);
		expect(marked[0]!.firstElementChild?.textContent).toBe("Para vos");
		// The first paragraph marked: its rule, no line cap.
		const first = foldBody(body("Para @owner: va hoy.\n\nDetalle."), "b10", false, () => {});
		const head = first.querySelector(".chat-md > :first-child")!;
		expect(head.classList.contains("acp-for-owner")).toBe(true);
		expect(head.classList.contains("acp-fold-head")).toBe(false);
		// Only at the start: a mention in the middle is not a mark.
		const mid = foldBody(
			body("Uno.\n\nLe dije Para @owner: algo.\n\nTres."),
			"b9",
			false,
			() => {},
		);
		expect(mid.querySelector(".acp-for-owner")).toBeNull();
	});

	it("starts open when asked (a link or a search led to it)", () => {
		const box = foldBody(body(LONG), "b3", true, () => {});
		expect(box.classList.contains("is-folded")).toBe(false);
		expect(box.querySelector<HTMLElement>(".acp-fold-rest")!.hidden).toBe(false);
	});
});

describe("foldRefs", () => {
	const known = new Set([21, 406, 1083]);
	const refs = (t: string) => foldRefs(t, (n) => known.has(n));

	it("a #N the board has is a task; named as a PR, it is GitHub's even if the board has it", () => {
		expect(refs("Mergeé el PR #1083 (tarea #21); sigo con #406. Otra vez #21.")).toEqual([
			{ kind: "num", n: 1083, url: null },
			{ kind: "task", n: 21 },
			{ kind: "task", n: 406 },
		]);
	});

	it("any other number is GitHub's, never called PR; a URL keeps its link", () => {
		expect(refs("Ver #1155, pull request #13 y https://github.com/o/r/issues/1067")).toEqual([
			{ kind: "num", n: 1155, url: null },
			{ kind: "num", n: 13, url: null },
			{ kind: "num", n: 1067, url: "https://github.com/o/r/issues/1067" },
		]);
	});

	it("no paths, anchors, entities or commits", () => {
		expect(refs("Ver docs/API.md#12, &#35; y commit b93e7862.")).toEqual([]);
	});
});

describe("namesOwner", () => {
	it("a line that starts «Para @owner:», bold or not; never a mention in the middle", () => {
		expect(namesOwner("Te aviso.\n\nPara @owner: va hoy.")).toBe(true);
		expect(namesOwner("**Para @owner:** va hoy.")).toBe(true);
		expect(namesOwner("Uno.\n\nLe dije Para @owner: algo.")).toBe(false);
	});
});
