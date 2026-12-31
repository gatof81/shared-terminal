import { describe, expect, it } from "vitest";
import { ApiError, errorFromBody } from "./http.js";
import { sessionRefusal, startCause } from "./sessionWords.js";
import { errorText } from "./ui.js";

describe("errorFromBody: the backend's two conventions", () => {
	it("ACP and sessions: `error` is the code, `message` the sentence", () => {
		const e = errorFromBody(409, { error: "stale", message: "It changed", knowledge: 1 }, "x");
		expect(e).toBeInstanceOf(ApiError);
		expect([e.status, e.code, e.message]).toEqual([409, "stale", "It changed"]);
		expect(e.body.knowledge).toBe(1);
		expect(errorFromBody(409, { error: "busy" }, "x").message).toBe("busy");
	});

	it("Files and Git: `error` is the sentence, `code` the code", () => {
		const e = errorFromBody(409, { error: "File changed", code: "stale", sha256: "a" }, "x");
		expect([e.code, e.message, e.body.sha256]).toEqual(["stale", "File changed", "a"]);
	});

	it("an English sentence in `error` is never a code; no body gives the fallback", () => {
		expect(errorFromBody(404, { error: "Session not found" }, "x").code).toBeNull();
		const e = errorFromBody(502, null, "HTTP 502");
		expect([e.code, e.message, e.body]).toEqual([null, "HTTP 502", {}]);
	});
});

describe("errorText", () => {
	const w = { failed: "No se pudo guardar", gone: "Ya no existe." };

	it("the screen's codes first, then what every request shares", () => {
		expect(
			errorText(new ApiError(409, "archived", "archived"), { ...w, codes: { archived: "A" } }),
		).toBe("A");
		expect(errorText(new TypeError("Failed to fetch"), w)).toBe(
			"No se pudo guardar: no hay conexión con el servidor. Volvé a intentar.",
		);
		expect(errorText(new ApiError(0, null, "network"), w)).toMatch(/no hay conexión/);
		expect(errorText(new ApiError(409, "busy", "busy"), w)).toMatch(/otra operación en curso/);
		expect(errorText(new ApiError(503, null, "x"), w)).toMatch(/respondió con un error \(503\)/);
		expect(errorText(new ApiError(409, "odd-code", "odd-code"), w)).toBe(
			"No se pudo guardar (odd-code).",
		);
	});

	it("only the thing's own 404 is «gone»: another resource's 404 is not", () => {
		expect(errorText(new ApiError(404, "not-found", "x"), w)).toBe("Ya no existe.");
		expect(errorText(new ApiError(404, null, "Session not found"), w)).toBe("Ya no existe.");
		expect(errorText(new ApiError(404, "message-not-found", "x"), w)).toBe(
			"No se pudo guardar (message-not-found).",
		);
	});
});

describe("sessionRefusal", () => {
	it("says a teardown failure by its stage and never shows the code", () => {
		const stop = errorFromBody(500, { error: "teardown-failed", stage: "stop" }, "x");
		expect(sessionRefusal(stop, "No se pudo detener «s»")).toMatch(
			/^No se pudo detener «s»: Docker/,
		);
		const purge = errorFromBody(500, { error: "teardown-failed", stage: "purge" }, "x");
		expect(sessionRefusal(purge, "No se pudo eliminar «s»")).toMatch(/sus archivos/);
	});

	it("a start refused after a failed postCreate says what to do", () => {
		const e = errorFromBody(409, { error: "Session failed during postCreate; recreate it" }, "x");
		expect(sessionRefusal(e, "No se pudo poner en marcha «s»")).toMatch(/Creala de nuevo/);
	});
});

describe("startCause (#1654)", () => {
	it("says why in a few words, with no advice of its own", () => {
		expect(startCause(new ApiError(500, null, "x"))).toBe("error del servidor");
		expect(startCause(new ApiError(0, null, "x"))).toBe("sin conexión con el servidor");
		expect(startCause(new Error("x"))).toBe("sin conexión con el servidor");
		expect(startCause(new ApiError(409, null, "x"))).toBe("falló al prepararse (postCreate)");
		expect(startCause(new ApiError(409, "busy", "x"))).toBe(
			"otra operación tiene tomada la sesión",
		);
		expect(startCause(new ApiError(403, "forbidden", "x"))).toBe("forbidden");
	});
});
