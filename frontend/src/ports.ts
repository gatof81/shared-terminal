/**
 * ports.ts — exposed-ports editor modal (#190): live-edit the declared
 * config.ports[] of an existing session. Extracted from main.ts (#312).
 *
 * Same circular-import-safe pattern as admin.ts: DOM re-queried locally;
 * main.ts imports used only inside functions.
 */

import { acpEntry } from "./acpRegistry.js";
import {
	type AcpWork,
	acpWorks,
	getSessionPorts,
	type PortSpec,
	updateSessionPorts,
} from "./api.js";
import { createDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { type ExposedPort, openLink, ownerOf } from "./previewPorts.js";
import { sessions } from "./sessionState.js";

// ── DOM (re-queried locally; see header) ─────────────────────────────────
const portsModal = document.getElementById("ports-modal")!;
const portsModalTableBody = document.getElementById(
	"ports-modal-table-body",
) as HTMLTableSectionElement;
const portsModalAddRowBtn = document.getElementById("ports-modal-add-row") as HTMLButtonElement;
const portsModalSaveBtn = document.getElementById("ports-modal-save") as HTMLButtonElement;
const portsModalErrorEl = document.getElementById("ports-modal-error") as HTMLParagraphElement;
const portsModalTitle = document.getElementById("ports-modal-title") as HTMLElement;
const portsModalMoreBtn = document.getElementById("ports-modal-more") as HTMLButtonElement;
const portsModalHelpMore = document.getElementById("ports-modal-help-more") as HTMLElement;
// #149: the works' ranges and, without a base domain, why nothing opens.
const portsModalWorksNote = document.getElementById("ports-modal-works") as HTMLParagraphElement;
const portsModalNoDomain = document.getElementById("ports-modal-no-domain") as HTMLParagraphElement;

// ── Exposed-ports editor (#190) ────────────────────────────────────────────
//
// Per-session live edit of `config.ports[]`. Opened from the terminal
// toolbar; loads the declared set (GET /sessions/:id/ports), lets the owner
// add/remove rows + toggle public, and PATCHes the whole set. Changes apply
// immediately on a running session — the dispatcher proxies the container by
// name over the shared network, so there's no recycle. The privileged-port
// rule is enforced server-side (the cap is fixed at create time); we surface
// its rejection inline rather than pre-validating against a stale toggle.

interface PortsModalRow {
	id: string;
	container: string; // raw input value; parsed on save
	public: boolean;
	// #198 — raw readiness inputs. Empty path = no readiness (the field
	// is omitted entirely on save; an empty path is never sent).
	readinessPath: string;
	readinessTimeout: string;
	/** A card (a narrow screen) shows «Disponibilidad ▸» folded until opened. */
	readinessOpen: boolean;
	/** As saved (#149): only a saved row opens; an edited one says «sin guardar». */
	saved: ExposedPort | null;
}

// Default probe budget when a path is set but the timeout input is left
// blank (mirrors the input's placeholder so what-you-see-is-what-you-get).
const READINESS_TIMEOUT_DEFAULT_S = 60;

let portsModalRows: PortsModalRow[] = [];
let portsModalSessionId: string | null = null;
let portsModalPrivilegedAllowed = false;
let portsModalRowSeq = 0;
/** The session's agent's works: which work a port belongs to (#149, «Trabajo»). */
let portsModalWorks: AcpWork[] = [];

const portsDialog = createDialog(portsModal, {
	onClose: () => {
		portsModalSessionId = null;
	},
});

function newPortsModalRowId(): string {
	portsModalRowSeq += 1;
	return `pm-${portsModalRowSeq}`;
}

/**
 * A readiness mistake: a card keeps Disponibilidad folded, so the row opens
 * first — the message names a field the person can then see.
 */
function readinessError(row: PortsModalRow, message: string): void {
	if (!row.readinessOpen) {
		row.readinessOpen = true;
		renderPortsModalRows();
	}
	setPortsModalError(message);
}

function setPortsModalError(message: string | null): void {
	if (message) {
		portsModalErrorEl.textContent = message;
		portsModalErrorEl.hidden = false;
	} else {
		portsModalErrorEl.textContent = "";
		portsModalErrorEl.hidden = true;
	}
}

// Pull current input values out of the DOM into `portsModalRows` before any
// re-render or save, so in-progress edits aren't lost (mirrors the create
// form's `syncPortRowsFromDom`).
function syncPortsModalRowsFromDom(): void {
	const trs = portsModalTableBody.querySelectorAll<HTMLTableRowElement>(".ports-modal-row");
	for (const tr of trs) {
		const id = tr.dataset.rowId;
		const row = portsModalRows.find((r) => r.id === id);
		if (!row) continue;
		const input = tr.querySelector<HTMLInputElement>(".ports-modal-port-input");
		const checkbox = tr.querySelector<HTMLInputElement>(".ports-modal-public-input");
		const pathInput = tr.querySelector<HTMLInputElement>(".ports-modal-readiness-path-input");
		const timeoutInput = tr.querySelector<HTMLInputElement>(".ports-modal-readiness-timeout-input");
		if (input) row.container = input.value;
		if (checkbox) row.public = checkbox.checked;
		if (pathInput) row.readinessPath = pathInput.value;
		if (timeoutInput) row.readinessTimeout = timeoutInput.value;
	}
}

function renderPortsModalRows(): void {
	portsModalTableBody.textContent = "";
	if (portsModalRows.length === 0) {
		const tr = document.createElement("tr");
		const td = document.createElement("td");
		td.colSpan = 7;
		td.className = "modal-hint";
		td.textContent = "No hay puertos expuestos. Agregá uno para poder llegar a él.";
		tr.appendChild(td);
		portsModalTableBody.appendChild(tr);
		return;
	}
	for (const row of portsModalRows) {
		const tr = document.createElement("tr");
		tr.className = "ports-modal-row";
		tr.dataset.rowId = row.id;

		const portTd = document.createElement("td");
		const input = document.createElement("input");
		input.type = "number";
		input.min = "1";
		input.max = "65535";
		input.placeholder = "p. ej. 3000";
		input.className = "ports-modal-port-input";
		input.value = row.container;
		const note = document.createElement("span");
		note.className = "modal-field-error ports-modal-row-error";
		note.id = `${row.id}-err`;
		input.setAttribute("aria-describedby", note.id);
		portTd.append(input, note);

		const publicTd = document.createElement("td");
		publicTd.className = "ports-modal-public";
		const publicLabel = document.createElement("label");
		const checkbox = document.createElement("input");
		checkbox.type = "checkbox";
		checkbox.className = "ports-modal-public-input";
		checkbox.checked = row.public;
		checkbox.setAttribute("aria-label", "Público (sin autenticación)");
		// The table has the column's header; a card (narrow) has only this word.
		const publicText = document.createElement("span");
		publicText.className = "ports-modal-card-only";
		publicText.setAttribute("aria-hidden", "true");
		publicText.textContent = "Público";
		publicLabel.append(checkbox, publicText);
		publicTd.appendChild(publicLabel);

		// #198 — optional readiness probe inputs. Compact widths (see
		// styles/session-form.css) so the row still fits the modal card.
		const readinessPathTd = document.createElement("td");
		readinessPathTd.className = "ports-modal-readiness";
		const pathInput = document.createElement("input");
		pathInput.type = "text";
		pathInput.placeholder = "/health";
		pathInput.spellcheck = false;
		pathInput.autocomplete = "off";
		pathInput.className = "ports-modal-readiness-path-input";
		pathInput.value = row.readinessPath;
		pathInput.setAttribute("aria-label", "Ruta de disponibilidad (opcional)");
		readinessPathTd.append(cardLabel("Ruta"), pathInput);

		const readinessTimeoutTd = document.createElement("td");
		readinessTimeoutTd.className = "ports-modal-readiness";
		const timeoutInput = document.createElement("input");
		timeoutInput.type = "number";
		timeoutInput.min = "1";
		timeoutInput.max = "600";
		timeoutInput.placeholder = String(READINESS_TIMEOUT_DEFAULT_S);
		timeoutInput.className = "ports-modal-readiness-timeout-input";
		timeoutInput.value = row.readinessTimeout;
		timeoutInput.setAttribute("aria-label", "Tiempo de espera de disponibilidad, en segundos");
		readinessTimeoutTd.append(cardLabel("Espera (s)"), timeoutInput);

		// Only a card shows it (CSS): the table always has both columns.
		const toggleTd = document.createElement("td");
		toggleTd.className = "ports-modal-readiness-toggle";
		const toggle = document.createElement("button");
		toggle.type = "button";
		toggle.className = "acp-link";
		toggle.setAttribute("aria-expanded", String(row.readinessOpen));
		toggle.textContent = row.readinessPath.trim()
			? `Disponibilidad: ${row.readinessPath.trim()} ${row.readinessOpen ? "▾" : "▸"}`
			: `Disponibilidad ${row.readinessOpen ? "▾" : "▸"}`;
		toggleTd.appendChild(toggle);
		tr.classList.toggle("readiness-open", row.readinessOpen);

		const removeTd = document.createElement("td");
		const removeBtn = document.createElement("button");
		removeBtn.type = "button";
		removeBtn.className = "ports-modal-remove";
		removeTd.className = "ports-modal-remove-cell";
		removeBtn.setAttribute("aria-label", "Quitar el puerto");
		removeBtn.dataset.rowId = row.id;
		removeBtn.textContent = "×";
		removeTd.appendChild(removeBtn);

		const workTd = document.createElement("td");
		workTd.className = "ports-modal-work";
		const openTd = document.createElement("td");
		openTd.className = "ports-modal-open";

		tr.appendChild(portTd);
		tr.appendChild(workTd);
		// Before the readiness fields: on a phone the table scrolls sideways,
		// and «Abrir ↗» must be in the part that shows.
		tr.appendChild(openTd);
		tr.appendChild(publicTd);
		tr.appendChild(readinessPathTd);
		tr.appendChild(readinessTimeoutTd);
		tr.appendChild(toggleTd);
		tr.appendChild(removeTd);
		portsModalTableBody.appendChild(tr);
		paintRowPreview(tr, row);
		paintPrivilegedNote(tr, row);
	}
}

/** A field's visible name in a card; the table says it in its header. */
function cardLabel(text: string): HTMLSpanElement {
	const span = document.createElement("span");
	span.className = "ports-modal-card-only";
	span.setAttribute("aria-hidden", "true");
	span.textContent = text;
	return span;
}

const PRIVILEGED_NOTE =
	"Un puerto menor a 1024 necesita una sesión creada con los puertos privilegiados permitidos.";

/**
 * The < 1024 rule is said only where a row asks for one, under its field
 * (CMP-3): before that it is a paragraph about something nobody is doing.
 */
function paintPrivilegedNote(tr: HTMLTableRowElement, row: PortsModalRow): void {
	const note = tr.querySelector<HTMLElement>(".ports-modal-row-error");
	const input = tr.querySelector<HTMLInputElement>(".ports-modal-port-input");
	if (!note || !input) return;
	const n = Number(row.container.trim());
	const asks =
		!portsModalPrivilegedAllowed &&
		row.container.trim() !== "" &&
		Number.isInteger(n) &&
		n >= 1 &&
		n < 1024;
	note.textContent = asks ? PRIVILEGED_NOTE : "";
	if (asks) input.setAttribute("aria-invalid", "true");
	else input.removeAttribute("aria-invalid");
}

/**
 * A row's «Trabajo» (from the port typed: the work whose range holds it, or
 * «principal») and its «Abrir ↗» — only as saved: an edited row would open
 * the old port, so it says «sin guardar». A public one says so, as a fact.
 */
function paintRowPreview(tr: HTMLTableRowElement, row: PortsModalRow): void {
	const workTd = tr.querySelector<HTMLElement>(".ports-modal-work");
	const openTd = tr.querySelector<HTMLElement>(".ports-modal-open");
	if (!workTd || !openTd) return;
	const n = Number(row.container.trim());
	const valid = row.container.trim() !== "" && Number.isInteger(n) && n >= 1 && n <= 65535;
	const work = valid ? ownerOf(portsModalWorks, n) : null;
	workTd.replaceChildren();
	if (valid) {
		const w = document.createElement("span");
		w.textContent = work ? work.id : "principal";
		if (work) w.className = "ports-modal-mono";
		workTd.append(w);
	}
	openTd.replaceChildren();
	const saved = row.saved;
	const unchanged = saved !== null && saved.container === n && saved.public === row.public;
	if (saved && unchanged) {
		if (saved.url) openTd.append(openLink(saved, work ? work.id : "principal"));
		if (saved.public) {
			const p = document.createElement("span");
			p.className = "ports-modal-public-note";
			p.textContent = "público";
			openTd.append(p);
		}
	} else if (valid || saved) {
		const u = document.createElement("span");
		u.className = "ports-modal-unsaved";
		u.textContent = "sin guardar";
		openTd.append(u);
	}
}

/**
 * The editor for one session — from the bar's ⋯, a sidebar row's menu, or
 * Herramientas' «Exponer un puerto…» (`addRow`: a new row, focused).
 */
export function openPortsModalFor(sessionId: string, opts: { addRow?: boolean } = {}): void {
	portsModalSessionId = sessionId;
	portsModalRows = [];
	portsModalWorks = [];
	const name = sessions.find((s) => s.sessionId === sessionId)?.name;
	portsModalTitle.textContent = name ? `Puertos expuestos de «${name}»` : "Puertos expuestos";
	portsModalWorksNote.hidden = true;
	portsModalNoDomain.hidden = true;
	// Reset the privileged flag too: a failed/aborted load must not leave a
	// previous session's `allowPrivilegedPorts=true` in scope (the client-side
	// privileged-port check reads it). The server still enforces the cap.
	portsModalPrivilegedAllowed = false;
	setPortsModalError(null);
	portsModalHelpMore.hidden = true;
	portsModalMoreBtn.setAttribute("aria-expanded", "false");
	portsModalMoreBtn.textContent = "Más ▸";
	// Re-enable the action buttons each open — the error path below disables
	// them so an unloaded (empty-rows) modal can't be Saved, which would PATCH
	// `ports: []` and wipe the session's configured ports.
	portsModalSaveBtn.disabled = false;
	portsModalAddRowBtn.disabled = false;
	portsModalTableBody.textContent = "";
	const loading = document.createElement("tr");
	const loadingCell = document.createElement("td");
	loadingCell.colSpan = 7;
	loadingCell.className = "modal-hint";
	loadingCell.textContent = "Cargando…";
	loading.appendChild(loadingCell);
	portsModalTableBody.appendChild(loading);
	portsDialog.open(document.activeElement);
	void (async () => {
		try {
			const agent = acpEntry(sessionId)?.name ?? null;
			const [data, works] = await Promise.all([
				getSessionPorts(sessionId),
				// Only an agent's session has works; a failed read only loses «Trabajo».
				agent ? acpWorks().catch(() => [] as AcpWork[]) : Promise.resolve([] as AcpWork[]),
			]);
			// The session may have changed under us while the fetch was in
			// flight (user clicked another session); bail if so.
			if (portsModalSessionId !== sessionId) return;
			portsModalPrivilegedAllowed = data.allowPrivilegedPorts;
			portsModalWorks = works.filter((w) => w.agent === agent && w.state !== "cleaned");
			const ranges = portsModalWorks.filter((w) => typeof w.portBase === "number");
			portsModalWorksNote.hidden = ranges.length === 0;
			portsModalWorksNote.textContent = ranges.length
				? `Puertos de cada trabajo: ${ranges.map((w) => `${w.id} ${w.portBase}–${(w.portBase as number) + 99}`).join(" · ")}. Fuera de esos rangos, el principal.`
				: "";
			portsModalNoDomain.hidden = data.ports.length === 0 || data.ports.some((p) => p.url);
			portsModalRows = data.ports.map((p) => ({
				id: newPortsModalRowId(),
				container: String(p.container),
				public: p.public,
				readinessPath: p.readiness?.path ?? "",
				readinessTimeout: p.readiness ? String(p.readiness.timeoutSec) : "",
				readinessOpen: false,
				saved: { container: p.container, public: p.public, url: p.url ?? null },
			}));
			renderPortsModalRows();
			if (opts.addRow) portsModalAddRowBtn.click();
		} catch (err) {
			// Same stale-session guard as the success branch above: if the
			// user already reopened Ports for a different session while this
			// fetch was in flight, don't touch the now-current modal.
			if (portsModalSessionId !== sessionId) return;
			// Keep the modal OPEN and surface the error inline (mirrors the
			// admin dashboard) instead of closing. Closing made the dialog
			// "vanish the instant it opened" on any transient GET /ports
			// failure and hid the reason; an inline message stays readable
			// and lets the user retry by reopening. Clear the "Loading…" row
			// first so the table doesn't read as an empty port set.
			//
			// CRITICAL: disable Save + Add Row. The load failed, so
			// `portsModalRows` is still []; a Save here would PATCH the whole
			// set to [] and silently wipe every configured port. The buttons
			// are re-enabled on the next openPortsModalFor().
			portsModalTableBody.textContent = "";
			setPortsModalError((err as Error).message);
			portsModalSaveBtn.disabled = true;
			portsModalAddRowBtn.disabled = true;
		}
	})();
}

function closePortsModal(): void {
	portsDialog.close();
}

async function savePortsModal(): Promise<void> {
	if (!portsModalSessionId) return;
	syncPortsModalRowsFromDom();
	setPortsModalError(null);

	// Client-side validation mirrors the server schema so the common
	// mistakes get an instant, row-specific message instead of a round-trip.
	const ports: PortSpec[] = [];
	const seen = new Set<number>();
	for (const row of portsModalRows) {
		const trimmed = row.container.trim();
		if (trimmed === "") {
			setPortsModalError("Cada fila necesita un número de puerto (o quitá la fila vacía).");
			return;
		}
		const n = Number(trimmed);
		if (!Number.isInteger(n) || n < 1 || n > 65535) {
			setPortsModalError(`«${trimmed}» no es un puerto válido (1–65535).`);
			return;
		}
		if (seen.has(n)) {
			setPortsModalError(`El puerto ${n} está más de una vez.`);
			return;
		}
		if (n < 1024 && !portsModalPrivilegedAllowed) {
			setPortsModalError(
				`El puerto ${n} es privilegiado (< 1024). Para exponerlo, creá la sesión de nuevo con los puertos privilegiados permitidos.`,
			);
			return;
		}
		// #198 — readiness. Empty path = no probe: the field is OMITTED
		// from the wire entry entirely (the backend rejects an empty
		// path, and `readiness: undefined` would fail `.strict()` if
		// serialised — JSON.stringify drops undefined properties, so
		// spreading conditionally keeps the wire shape clean).
		const path = row.readinessPath.trim();
		let readiness: { path: string; timeoutSec: number } | undefined;
		if (path !== "") {
			// Mirror the backend pattern (leading "/", no whitespace /
			// control chars, ≤ 512) so typos get an instant message.
			// biome-ignore lint/suspicious/noControlCharactersInRegex: mirrors the backend schema — control bytes would corrupt the probe request line.
			if (path.length > 512 || !/^\/[^\s\x00-\x1f]*$/.test(path)) {
				readinessError(
					row,
					`La ruta de disponibilidad del puerto ${n} tiene que empezar con «/» y no tener espacios (máximo 512 caracteres).`,
				);
				return;
			}
			const rawTimeout = row.readinessTimeout.trim();
			const timeoutSec = rawTimeout === "" ? READINESS_TIMEOUT_DEFAULT_S : Number(rawTimeout);
			if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 600) {
				readinessError(
					row,
					`El tiempo de espera del puerto ${n} tiene que ser un número entero de segundos (1–600).`,
				);
				return;
			}
			readiness = { path, timeoutSec };
		} else if (row.readinessTimeout.trim() !== "") {
			readinessError(
				row,
				`El puerto ${n} tiene tiempo de espera pero no ruta. Agregá una ruta (p. ej. /health) o borrá el tiempo de espera.`,
			);
			return;
		}
		seen.add(n);
		ports.push({ container: n, public: row.public, ...(readiness ? { readiness } : {}) });
	}

	const sessionId = portsModalSessionId;
	portsModalSaveBtn.disabled = true;
	try {
		await updateSessionPorts(sessionId, ports);
		// Herramientas, the rail and Resumen read the set again (their «Abrir ↗»).
		window.dispatchEvent(new CustomEvent("st:ports-changed", { detail: { sessionId } }));
		showToast("Puertos actualizados");
		closePortsModal();
	} catch (err) {
		// Surface the backend message inline (e.g. the privileged-port
		// rejection if the client-side check was bypassed).
		setPortsModalError((err as Error).message);
	} finally {
		portsModalSaveBtn.disabled = false;
	}
}

portsModalAddRowBtn.addEventListener("click", () => {
	syncPortsModalRowsFromDom();
	setPortsModalError(null);
	portsModalRows.push({
		id: newPortsModalRowId(),
		container: "",
		public: false,
		readinessPath: "",
		readinessTimeout: "",
		readinessOpen: false,
		saved: null,
	});
	renderPortsModalRows();
	const last = portsModalTableBody.querySelector<HTMLTableRowElement>(
		".ports-modal-row:last-child",
	);
	last?.querySelector<HTMLInputElement>(".ports-modal-port-input")?.focus();
});

portsModalTableBody.addEventListener("click", (e) => {
	const target = e.target as HTMLElement;
	const toggle = target.closest<HTMLButtonElement>(".ports-modal-readiness-toggle button");
	if (toggle) {
		const tr = toggle.closest<HTMLTableRowElement>(".ports-modal-row");
		syncPortsModalRowsFromDom();
		const row = portsModalRows.find((r) => r.id === tr?.dataset.rowId);
		if (!row) return;
		row.readinessOpen = !row.readinessOpen;
		renderPortsModalRows();
		const again = portsModalTableBody.querySelector<HTMLTableRowElement>(
			`.ports-modal-row[data-row-id="${row.id}"]`,
		);
		again?.querySelector<HTMLButtonElement>(".ports-modal-readiness-toggle button")?.focus();
		return;
	}
	const removeBtn = target.closest<HTMLButtonElement>(".ports-modal-remove");
	if (!removeBtn) return;
	const id = removeBtn.dataset.rowId;
	syncPortsModalRowsFromDom();
	portsModalRows = portsModalRows.filter((r) => r.id !== id);
	renderPortsModalRows();
});

// The row's «Trabajo» and «Abrir ↗ / sin guardar» follow what is typed.
portsModalTableBody.addEventListener("input", (e) => {
	const tr = (e.target as HTMLElement).closest<HTMLTableRowElement>(".ports-modal-row");
	if (!tr) return;
	syncPortsModalRowsFromDom();
	const row = portsModalRows.find((r) => r.id === tr.dataset.rowId);
	if (row) {
		paintRowPreview(tr, row);
		paintPrivilegedNote(tr, row);
	}
});

portsModalMoreBtn.addEventListener("click", () => {
	const open = portsModalHelpMore.hidden;
	portsModalHelpMore.hidden = !open;
	portsModalMoreBtn.setAttribute("aria-expanded", String(open));
	portsModalMoreBtn.textContent = open ? "Menos ▾" : "Más ▸";
});

portsModalSaveBtn.addEventListener("click", () => void savePortsModal());

export { closePortsModal };
