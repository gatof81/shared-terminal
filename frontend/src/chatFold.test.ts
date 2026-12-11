import { describe, expect, it, vi } from "vitest";
import { foldBody, foldLabel, foldRefs, setFold } from "./chatFold.js";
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

	it("starts open when asked (a link or a search led to it)", () => {
		const box = foldBody(body(LONG), "b3", true, () => {});
		expect(box.classList.contains("is-folded")).toBe(false);
		expect(box.querySelector<HTMLElement>(".acp-fold-rest")!.hidden).toBe(false);
	});
});

describe("foldRefs", () => {
	const known = new Set([21, 406]);
	const refs = (t: string) => foldRefs(t, (n) => known.has(n));

	it("PRs, tasks and commits by what names them, once each, in order", () => {
		expect(
			refs(
				"Mergeé el PR #1083 (tarea #21), commit b93e7862abc. Ver https://github.com/o/r/pull/1083 y bug #77; otra vez PR #1083.",
			),
		).toEqual([
			{ kind: "pr", n: 1083, url: null },
			{ kind: "task", n: 21 },
			{ kind: "commit", sha: "b93e7862abc" },
			{ kind: "task", n: 77 },
		]);
	});

	it("a bare #N is a task only when the project knows it; else nothing", () => {
		expect(refs("Sigo con #406 y con #999.")).toEqual([{ kind: "task", n: 406 }]);
	});

	it("a PR URL alone gives its link; «pull request», «épica» and «historia» count", () => {
		expect(
			refs("https://github.com/o/r/pull/12 · pull request #13 · épica #268 · historia #275"),
		).toEqual([
			{ kind: "pr", n: 12, url: "https://github.com/o/r/pull/12" },
			{ kind: "pr", n: 13, url: null },
			{ kind: "task", n: 268 },
			{ kind: "task", n: 275 },
		]);
	});

	it("no paths, no anchors, no hex without «commit»", () => {
		expect(refs("Ver docs/API.md#12, color &#35; y el hash b93e7862 suelto.")).toEqual([]);
	});
});
