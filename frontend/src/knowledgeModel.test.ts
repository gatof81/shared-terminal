import { describe, expect, it } from "vitest";
import {
	authorText,
	bytesCounter,
	countText,
	eventText,
	messageSourceLine,
	offeredText,
	offerSentence,
	rowParts,
	titleFromText,
	urlDomain,
	verificationText,
} from "./knowledgeModel.js";

describe("knowledgeModel (ux-detalle §1.2)", () => {
	it("says who wrote and who verified, «vos» apart from an agent", () => {
		expect(authorText({ author: "owner", verifiedBy: "owner" })).toBe("escrita por vos");
		expect(authorText({ author: "dev", verifiedBy: "owner" })).toBe("de @dev · verificada por vos");
		expect(authorText({ author: "dev", verifiedBy: "qa" })).toBe("de @dev · verificada por @qa");
		expect(authorText({ author: "dev", verifiedBy: null })).toBe("de @dev");
	});

	it("builds line 2: category, global only when global, author, external origin", () => {
		expect(
			rowParts({
				category: "known-issue",
				scope: "project",
				author: "arq",
				verifiedBy: null,
				external: true,
			}),
		).toEqual(["problema conocido", "de @arq", "origen externo"]);
		expect(
			rowParts({
				category: "procedure",
				scope: "global",
				author: "qa",
				verifiedBy: "owner",
				external: false,
			}),
		).toEqual(["procedimiento", "global", "de @qa · verificada por vos"]);
		expect(
			rowParts({
				category: "decision",
				scope: "project",
				author: "dev",
				verifiedBy: null,
				external: false,
				supersededBy: { id: 9, ref: "k9", title: "Título nuevo" },
			}),
		).toEqual(["decisión", "de @dev", "reemplazada por «Título nuevo»"]);
	});

	it("counts the inventory, and «N de M» under a filter", () => {
		expect(countText(1, 1, false)).toBe("1 entrada");
		expect(countText(14, 14, false)).toBe("14 entradas");
		expect(countText(3, 14, true)).toBe("3 de 14 entradas");
		expect(countText(14, 14, true)).toBe("14 entradas");
	});
});

describe("knowledgeModel: the detail (ux-detalle §1.3)", () => {
	const ev = (actor: string, kind: string, detail: Record<string, unknown> | null = null) => ({
		at: "2026-12-14T10:00:00Z",
		actor,
		kind,
		detail,
	});

	it("says the history in «vos» for the person; an agent's edit sends it back (P2)", () => {
		expect(eventText(ev("arq", "created"))).toBe("@arq la creó");
		expect(eventText(ev("owner", "edited", { state: ["current", "current"] }))).toBe(
			"vos la editaste",
		);
		expect(eventText(ev("dev", "edited", { state: ["current", "unverified"] }))).toBe(
			"@dev la editó: vuelve a por verificar",
		);
		expect(eventText(ev("dev", "edited", { state: ["unverified", "unverified"] }))).toBe(
			"@dev la editó",
		);
		expect(eventText(ev("qa", "verified"))).toBe("@qa la verificó");
		expect(eventText(ev("owner", "verified"))).toBe("vos la verificaste");
		expect(eventText(ev("owner", "superseded", { supersededBy: 9 }), "Título nuevo")).toBe(
			"vos la reemplazaste por «Título nuevo»",
		);
		expect(eventText(ev("owner", "invalidated", { reason: "Ya no vale." }))).toBe(
			"vos la invalidaste: Ya no vale.",
		);
	});

	it("the offer sentence comes from the backend's code", () => {
		expect(offerSentence("verified-by-owner")).toBe(
			"Se ofrece sola a los agentes cuando empiezan una tarea relacionada.",
		);
		expect(offerSentence("verified-by-agent")).toBe(
			"Los agentes la ven solo si la buscan: no se ofrece sola hasta que la verifiques.",
		);
		expect(offerSentence("superseded")).toBeNull();
	});

	it("verification, offered, a URL's domain, the 4 KB counter", () => {
		expect(verificationText({ verifiedBy: null, verifiedAt: null })).toBe("sin verificar");
		expect(verificationText({ verifiedBy: "owner", verifiedAt: "2026-12-14T10:00:00" })).toBe(
			"verificada por vos · 14 dic",
		);
		expect(offeredText({ count: 0, last: null })).toBe("nunca");
		expect(
			offeredText({
				count: 4,
				last: { agent: "dev", taskId: 22, at: "2026-12-14T10:00:00" },
			}),
		).toBe("4 veces · la última a @dev al empezar #22, 14 dic");
		expect(urlDomain("https://docs.github.com/es/rest")).toBe("docs.github.com");
		expect(urlDomain("http://x.y")).toBeNull();
		expect(bytesCounter(1000)).toBe("");
		expect(bytesCounter(3174)).toBe("3,1 de 4 KB");
	});
});

describe("knowledgeModel: «Guardar como conocimiento…» (ux-detalle §2)", () => {
	it("takes the first line without Markdown as the title, cut at 120 with «…»", () => {
		expect(titleFromText("## El **deploy** se verifica\n\nCon `Este servidor`.")).toBe(
			"El deploy se verifica",
		);
		expect(titleFromText("\n- Ver [la guía](https://x.y/z) antes\n")).toBe("Ver la guía antes");
		const long = "a".repeat(130);
		const t = titleFromText(long);
		expect([...t]).toHaveLength(120);
		expect(t.endsWith("…")).toBe(true);
	});

	it("says the fixed source", () => {
		expect(messageSourceLine("arq", "Deploy R41", "2026-12-14T10:15:00")).toBe(
			"Fuente: mensaje de @arq en «Deploy R41», 14 dic 10:15",
		);
		expect(messageSourceLine("owner", null, null)).toBe("Fuente: mensaje tuyo");
	});
});
