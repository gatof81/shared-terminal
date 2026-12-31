// sessionWords.ts — what a refused session start, stop or delete says, for
// the session menu (sessionCore.ts) and the admin dashboard (admin.ts).

import { ApiError } from "./http.js";
import { errorText } from "./ui.js";

/**
 * `failed` names the action («No se pudo detener «x»»). The backend's codes
 * here: `busy` (another lifecycle operation holds the session; errorText's
 * own words), `teardown-failed` with its `stage`, and the start of a session
 * whose postCreate failed — a 409 with no code.
 */
export function sessionRefusal(err: unknown, failed: string): string {
	const stage = (err as { body?: { stage?: unknown } }).body?.stage;
	const text = errorText(err, {
		failed,
		gone: `${failed}: la sesión ya no existe.`,
		codes: {
			"teardown-failed":
				stage === "purge"
					? `${failed}: no se pudieron borrar sus archivos. La sesión quedó terminada; volvé a intentar eliminarla.`
					: `${failed}: Docker no confirmó que se detuvo el contenedor y puede haber quedado a medias. La sesión no cambió; volvé a intentar.`,
		},
	});
	const e = err as { status?: unknown; code?: unknown };
	return e.status === 409 && e.code === null
		? `${failed}: falló al prepararse (postCreate). Creala de nuevo para reintentar; el registro de arranque sigue disponible.`
		: text;
}

/**
 * Why a start failed, in a few words for a sentence that already says what to
 * do next («Recrear», #1654): sessionRefusal's own advice («Volvé a intentar…»)
 * would contradict it.
 */
export function startCause(err: unknown): string {
	if (!(err instanceof ApiError) || err.status === 0) return "sin conexión con el servidor";
	if (err.status >= 500) return "error del servidor";
	if (err.status === 409 && err.code === null) return "falló al prepararse (postCreate)";
	if (err.code === "busy") return "otra operación tiene tomada la sesión";
	return `${err.code ?? err.status}`;
}
