/**
 * bootstrapLog.ts — a session's bootstrap output: the live tail inside the
 * create-session modal (PR 185b2b) and the modal with the persisted log
 * (#274). A leaf: the modal's reactions come in through BootstrapTailHost,
 * so sessionCore can open the log without importing newSession (#1520).
 */

import { fetchBootstrapLog, openBootstrapWs, type SessionInfo } from "./api.js";
import { createDialog, dialogShell } from "./components/dialog.js";

/**
 * PR 185b2b live-tail state. While a bootstrap WS is open we hold onto
 * the close thunk + the rendered `<pre>` so:
 *   - cancelling the modal (Esc, X, backdrop) closes the WS and the
 *     hook keeps running server-side; the user can re-open the
 *     session later from the sidebar to attach to its terminal.
 *   - submitting again while a previous WS is still draining
 *     (shouldn't happen, modal disables the button, but defensive)
 *     tears the old one down first.
 */
let activeBootstrap: { close: () => void } | null = null;

/** What the create-session modal does when the tail ends; the tail itself
 * knows nothing of the modal, the session list or the toast. */
export interface BootstrapTailHost {
	/** The bootstrap finished well: close the modal and open the session. */
	onSuccess(): void;
	/** It failed: the panel already shows why; refresh and re-enable submit. */
	onFailure(): void;
}

export function startBootstrapLiveTail(session: SessionInfo, host: BootstrapTailHost) {
	clearBootstrapError();
	const panel = document.createElement("div");
	panel.className = "bootstrap-tail";
	panel.id = "bootstrap-error-panel"; // reused id so clearBootstrapError() removes either kind
	const heading = document.createElement("strong");
	heading.textContent = "Bootstrap de la sesión en curso…";
	panel.appendChild(heading);
	const hint = document.createElement("p");
	hint.className = "bootstrap-error-hint";
	hint.textContent =
		"Salida en vivo del bootstrap de la sesión (clon, dotfiles, configuración del agente, postCreate). El diálogo se cierra cuando termina bien.";
	panel.appendChild(hint);
	const pre = document.createElement("pre");
	pre.className = "bootstrap-error-output";
	pre.textContent = "";
	panel.appendChild(pre);
	document.getElementById("session-tab-basics")?.appendChild(panel);

	activeBootstrap = openBootstrapWs(session.sessionId, {
		onOutput: (chunk) => {
			// Append a text node rather than `pre.textContent += chunk`
			// (#308): the `+=` form re-reads and re-serialises the entire
			// accumulated log on every frame, so a verbose hook (npm install
			// can emit hundreds of KB over the 10-min bootstrap cap) makes
			// the modal quadratic and janky. Appending a node is O(chunk).
			pre.appendChild(document.createTextNode(chunk));
			// Auto-scroll to the bottom so the latest line is visible
			// — `npm install`-style hooks emit hundreds of lines and
			// the user expects the tail, not the head.
			pre.scrollTop = pre.scrollHeight;
		},
		onDone: (success, exitCode, error, stage) => {
			activeBootstrap = null;
			if (success) {
				host.onSuccess();
				return;
			}
			// Hard fail: server already flipped row to `failed` and
			// killed the container. Switch panel into the error
			// styling, refresh sidebar so the failed row appears,
			// re-enable the submit button so the user can fix the
			// hook + try again.
			//
			// `stage` (#252) names the pipeline step that failed
			// (gitIdentity / clone / dotfiles / agentSeed /
			// postCreate). Without it, this UI used to hardcode
			// "postCreate hook failed" — confusing for a user whose
			// failure was actually in clone or dotfiles AND who
			// hadn't configured a postCreate at all.
			panel.classList.add("bootstrap-error");
			// Fall back to "bootstrap" (the generic), NOT "postCreate" —
			// the no-stage case (config-fetch failure before any stage
			// runs) would otherwise recreate the exact misleading
			// "postCreate hook failed" label this PR is fixing.
			const stageLabel = stage ?? "bootstrap";
			heading.textContent = error
				? `Falló la etapa «${stageLabel}» del bootstrap (${error})`
				: `Falló la etapa «${stageLabel}» del bootstrap (código de salida ${exitCode ?? "?"})`;
			hint.textContent =
				stage === "postCreate"
					? "El comando postCreate terminó con un código distinto de cero, así que el contenedor se eliminó y la sesión quedó marcada como fallida. La salida capturada está arriba: corregí el comando y creá una sesión nueva."
					: `Falló la etapa «${stageLabel}» del bootstrap, así que el contenedor se eliminó y la sesión quedó marcada como fallida. La salida capturada está arriba: corregí la configuración de ${stageLabel} y creá una sesión nueva.`;
			host.onFailure();
		},
	});
}

export function teardownBootstrapTail() {
	if (activeBootstrap) {
		activeBootstrap.close();
		activeBootstrap = null;
	}
	// Clear any rendered tail / error panel too. Without this, a
	// cancelled-mid-bootstrap close left the error-styled panel in
	// the DOM; the next time the modal opened it briefly flashed a
	// "postCreate hook failed" message that didn't apply to the new
	// session (PR #208 round 3).
	clearBootstrapError();
}

export function clearBootstrapError() {
	document.getElementById("bootstrap-error-panel")?.remove();
}

/**
 * #274 — Open a modal showing the persisted bootstrap output for a
 * failed (or successful) session. Built programmatically rather than
 * declared in index.html because it's a leaf utility used only when
 * the user clicks a failed row; pulling the markup into HTML would
 * add weight everyone else pays for. Reuses the global `.modal` /
 * `.modal-backdrop` / `.modal-card` styles so the visual matches
 * other modals.
 */
// #274 — single-modal invariant. A rapid double-click on a failed
// row would otherwise register two `escHandler` closures on document
// (the second open removes the stale DOM element but the prior
// listener is still attached). Calling the prior `close()` first
// unregisters its handler cleanly. Module-level so an in-flight
// log fetch from the first open can still resolve into the closed
// modal harmlessly — `pre.textContent =` on an orphaned node is a
// no-op.
let activeBootstrapLogClose: (() => void) | null = null;

export async function openBootstrapLogModal(session: SessionInfo): Promise<void> {
	// Close any previous viewer cleanly (removes its escHandler) before
	// stacking a new one. Falls through to a defensive DOM-remove for
	// the case where activeBootstrapLogClose is null but a stale
	// element somehow survived (shouldn't happen post-fix, but cheap).
	activeBootstrapLogClose?.();
	document.getElementById("bootstrap-log-modal")?.remove();

	const { root: modal, card } = dialogShell({
		title: `Registro del bootstrap — ${session.name}`,
		cardClass: "bootstrap-log-card",
	});
	modal.id = "bootstrap-log-modal";

	const hint = document.createElement("p");
	hint.className = "modal-hint";
	hint.textContent =
		session.status === "failed"
			? "Salida capturada del bootstrap que falló (gitIdentity / clone / dotfiles / agentSeed / writeEnvFile / postCreate). Corregí la causa y creá una sesión nueva."
			: "Salida capturada del último bootstrap.";
	card.appendChild(hint);

	const pre = document.createElement("pre");
	pre.className = "bootstrap-error-output";
	pre.textContent = "Cargando…";
	card.appendChild(pre);

	document.body.appendChild(modal);

	// Escape / backdrop / × and focus handling come from the shared
	// dialog; onClose removes the node and clears the module-level
	// reference only if it still points at this close — a second open
	// before this one closed would have already swapped it.
	const dialog = createDialog(modal, {
		onClose: () => {
			modal.remove();
			if (activeBootstrapLogClose === close) activeBootstrapLogClose = null;
		},
	});
	const close = () => dialog.close();
	activeBootstrapLogClose = close;
	dialog.open(document.activeElement);

	try {
		const log = await fetchBootstrapLog(session.sessionId);
		if (log === null || log === "") {
			pre.textContent =
				"(sin salida capturada: la sesión puede ser anterior al registro del bootstrap, o nunca corrió un bootstrap)";
		} else {
			pre.textContent = log;
			// Auto-scroll to the bottom so the user sees the tail —
			// failure messages are at the END of the log, not the
			// start.
			pre.scrollTop = pre.scrollHeight;
		}
	} catch (err) {
		pre.textContent = `No se pudo cargar el registro: ${(err as Error).message}`;
	}
}
