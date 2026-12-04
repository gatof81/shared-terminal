import { describe, expect, it } from "vitest";
import { pastedName, uploadError } from "./acpAttach.js";
import { ApiCodeError } from "./api.js";
import { middleCut } from "./sharedRefs.js";

describe("attachments' words", () => {
	it("a pasted image's name", () => {
		expect(pastedName("image/png", new Date(2026, 11, 2, 14, 32))).toBe(
			"pegado-2026-12-02-1432.png",
		);
		expect(pastedName("image/jpeg", new Date(2026, 0, 5, 9, 7))).toBe("pegado-2026-01-05-0907.jpg");
	});
	it("a long name is cut in the middle, the extension stays", () => {
		expect(middleCut("corto.png")).toBe("corto.png");
		const cut = middleCut("una-captura-de-pantalla-muy-larga-del-login.png", 20);
		expect(cut).toHaveLength(20);
		expect(cut.endsWith("login.png")).toBe(true);
		expect(cut).toContain("…");
	});
	it("each refusal in the design's words, with what can be done", () => {
		const e = (status: number, code: string | null, body: Record<string, unknown> = {}) =>
			Object.assign(new ApiCodeError("x", code, status), { body });
		expect(uploadError(e(415, "unsupported-type"), 1).text).toMatch(
			/^No se puede adjuntar este tipo/,
		);
		// The refused type by name, and what is accepted (#147: the owner saw only «no funcionó»).
		expect(uploadError(e(415, "unsupported-type"), 1, "dump.sql").text).toBe(
			"No se puede adjuntar .sql. Se aceptan imágenes, video (mp4, webm, mov), PDF, Markdown, texto, JSON, CSV y ZIP.",
		);
		// The proxy's own 413 (no JSON body, no code): the same «too large».
		expect(uploadError(e(413, null), 26 * 1024 * 1024, "a.zip").text).toBe(
			"Pesa 26 MB; el máximo es 25 MB.",
		);
		expect(uploadError(e(413, "too-large"), 131 * 1024 * 1024, "rec.webm").text).toBe(
			"Pesa 131 MB; el máximo para video es 95 MB.",
		);
		expect(uploadError(e(413, "too-large"), 31.2 * 1024 * 1024)).toEqual({
			text: "Pesa 31,2 MB; el máximo es 25 MB.",
			actions: [],
		});
		expect(
			uploadError(
				e(413, "quota-exceeded", { usedBytes: 1.98 * 1024 ** 3, quotaBytes: 2 * 1024 ** 3 }),
				1,
			),
		).toEqual({
			text: "El proyecto se quedó sin espacio (usa 1,98 de 2 GB).",
			actions: ["library"],
		});
		expect(uploadError(e(422, "contains-secret"), 1).text).toMatch(
			/^Contiene el valor de un secreto/,
		);
		expect(uploadError(e(429, null), 1)).toEqual({
			text: "Demasiadas subidas seguidas; probá en un minuto.",
			actions: ["retry"],
		});
		expect(uploadError(new Error("network"), 1)).toEqual({
			text: "No se pudo subir.",
			actions: ["retry"],
		});
		expect(uploadError(e(503, null), 1).actions).toEqual(["retry"]);
	});
});
