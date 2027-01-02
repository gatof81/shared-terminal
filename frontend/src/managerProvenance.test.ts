import { describe, expect, it } from "vitest";
import { lineLook, parseLabel, provenanceBlock, shortDate } from "./managerProvenance.js";

describe("parseLabel", () => {
	it("reads each label only as a literal prefix", () => {
		expect(parseLabel("[hecho] PR #41")).toEqual({ kind: "hecho", length: 8 });
		expect(parseLabel("[declarado @arq-a] dijo")).toEqual({
			kind: "declarado",
			agent: "arq-a",
			length: 19,
		});
		expect(parseLabel("[viejo, desde 2026-12-12] caído")).toEqual({
			kind: "viejo",
			since: "2026-12-12",
			length: 26,
		});
		for (const k of ["persona", "inferencia", "contradicción", "incierto", "opinión"] as const)
			expect(parseLabel(`[${k}] x`)?.kind).toBe(k);
		// Not at the start, unknown, or malformed: text.
		for (const t of [" [hecho] x", "x [hecho]", "[Hecho] x", "[hecho x", "[declarado] x", "[ ] x"])
			expect(parseLabel(t)).toBeNull();
	});

	it("dates a stale line the app's short way", () => {
		expect(shortDate("2026-12-12")).toBe("12-12");
		expect(shortDate("ayer")).toBe("ayer");
	});

	it("marks only what needs care; a [hecho] without a reference is unconfirmed", () => {
		expect(lineLook({ kind: "hecho", length: 0 }, true).mark).toBeNull();
		expect(lineLook({ kind: "hecho", length: 0 }, false).mark).toBe("sin confirmar");
		expect(lineLook({ kind: "persona", length: 0 }, false).mark).toBeNull();
		expect(lineLook({ kind: "declarado", agent: "x", length: 0 }, false)).toEqual({
			mark: null,
			prov: "según @x",
		});
		expect(lineLook({ kind: "inferencia", length: 0 }, true).mark).toBe("inferencia");
		expect(lineLook({ kind: "contradicción", length: 0 }, true).mark).toBe("no coincide");
		expect(lineLook({ kind: "incierto", length: 0 }, true).mark).toBe("sin confirmar");
		expect(lineLook({ kind: "viejo", since: "2026-12-12", length: 0 }, true).mark).toBe(
			"dato del 12-12",
		);
	});
});

describe("provenanceBlock", () => {
	it("draws the marks, trims the labels and folds the provenance", () => {
		const box = provenanceBlock(
			"Intro [hecho] no es lista.\n\n- [hecho] PR #41 mergeado\n- [inferencia] falta tu respuesta\n- sin etiqueta",
		);
		document.body.replaceChildren(box);
		const items = [...box.querySelectorAll("li")];
		expect(items[0]!.textContent).toBe("PR #41 mergeado — comprobado en el tablero");
		expect(items[1]!.querySelector(".mgr-mark")?.textContent).toBe("inferencia");
		expect(items[2]!.classList.contains("mgr-line")).toBe(false);
		// Outside a list a label is the conversation's text.
		expect(box.querySelector("p")?.textContent).toBe("Intro [hecho] no es lista.");
		const btn = box.querySelector<HTMLButtonElement>(".mgr-prov-btn")!;
		const block = box.querySelector<HTMLElement>(".mgr-prov-block")!;
		expect(btn.getAttribute("aria-expanded")).toBe("false");
		expect(block.hidden).toBe(true);
		expect(btn.textContent).toBe("Leyó 1 fuente ▾");
		btn.click();
		expect(btn.getAttribute("aria-expanded")).toBe("true");
		expect(block.hidden).toBe(false);
		expect(block.textContent).toBe("Fuentes: PR #41");
	});

	it("keeps untrusted text as text, and adds nothing without labels", () => {
		const box = provenanceBlock("- [incierto] <img src=x onerror=alert(1)>");
		expect(box.querySelector("img")).toBeNull();
		expect(box.querySelector("li")?.textContent).toContain("<img src=x onerror=alert(1)>");
		expect(provenanceBlock("- uno\n- dos").querySelector(".mgr-prov-foot")).toBeNull();
	});

	it("one foot (8C.1): «Le escribió a …» with the requests it answered, even without labels; their list inside", () => {
		const e = { createdAt: "2026-11-01T10:04:00.000Z", projectName: "Proyecto A" };
		const box = provenanceBlock("Le pedí a Proyecto A que lo destrabe.", {
			encargos: [e as never],
			list: () => {
				const ul = document.createElement("ul");
				ul.textContent = "la lista";
				return ul;
			},
		});
		const btn = box.querySelector<HTMLButtonElement>(".mgr-prov-btn")!;
		expect(btn.textContent).toMatch(/^Le escribió a Proyecto A · \d\d:\d\d ▾$/);
		expect(btn.querySelector("strong")?.textContent).toBe("Proyecto A");
		const block = box.querySelector<HTMLElement>(".mgr-prov-block")!;
		expect(block.hidden).toBe(true);
		btn.click();
		expect(block.textContent).toBe("la lista");
		expect(box.querySelector(".mgr-prov-sources")).toBeNull();
	});
});
