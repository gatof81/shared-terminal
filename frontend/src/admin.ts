/**
 * admin.ts — admin dashboard (#241e): stats, cross-user sessions, force
 * stop/delete, edit caps; admin Groups CRUD (#201e-2); admin observe-log;
 * per-session Observers modal. Extracted from main.ts (#312).
 *
 * DOM elements are re-queried locally via getElementById (elements are
 * singletons by id) so this module has NO module-top dependency on
 * main.ts — that avoids the circular-import TDZ trap. The only main.ts
 * import (showToast) is used inside functions, so it resolves at call time
 * after both modules have finished loading.
 */

import {
	type AdminGroupDetail,
	type AdminGroupSummary,
	type AdminObserveLogEntry,
	type AdminSession,
	type AdminStats,
	type AdminUser,
	addAdminGroupMember,
	adminForceDelete,
	adminForceStop,
	adminUpdateResources,
	adminUpdateUserQuotas,
	createAdminGroup,
	deleteAdminGroup,
	fetchAdminGroup,
	fetchAdminGroups,
	fetchAdminObserveLog,
	fetchAdminSessions,
	fetchAdminStats,
	fetchAdminUsers,
	fetchSessionObserveLog,
	type ObserveLogEntry,
	removeAdminGroupMember,
	updateAdminGroup,
} from "./api.js";
import { openActionMenu } from "./components/actionMenu.js";
import { confirmDialog, createDialog } from "./components/dialog.js";
import { showToast } from "./components/toast.js";
import { formatBytes, formatCpuCores, formatCpuPercent, libraryDate } from "./format.js";
import { openObserveModalFor } from "./observeModal.js";
import { type CapsForm, capsPatch } from "./resourceCaps.js";
import { sessionRefusal } from "./sessionWords.js";
import { errorText } from "./ui.js";

// ── DOM (re-queried locally; see header) ─────────────────────────────────
const adminModal = document.getElementById("admin-modal")!;
const adminStatsEl = document.getElementById("admin-stats")!;
const adminSessionsListEl = document.getElementById("admin-sessions-list")!;
const adminRefreshBtn = document.getElementById("admin-refresh-btn") as HTMLButtonElement;
const adminUptimeEl = document.getElementById("admin-uptime")!;
// #201e-2 — admin Groups CRUD (in admin dashboard) + admin observe-log
// + per-session Observers button. Visibility for the Groups + observe-log
// sections is the parent admin modal (admin-only). Observers button is
// shown for everyone; the backend returns 403 if the caller can't
// observe the session.
const adminGroupsListEl = document.getElementById("admin-groups-list")!;
const adminGroupCreateBtn = document.getElementById("admin-group-create-btn") as HTMLButtonElement;
const adminObserveLogEl = document.getElementById("admin-observe-log")!;
const adminGroupModal = document.getElementById("admin-group-modal")!;
const adminGroupModalTitle = document.getElementById("admin-group-modal-title")!;
const adminGroupForm = document.getElementById("admin-group-form") as HTMLFormElement;
const adminGroupNameInput = document.getElementById("admin-group-name") as HTMLInputElement;
const adminGroupDescriptionInput = document.getElementById(
	"admin-group-description",
) as HTMLInputElement;
const adminGroupLeadUserIdInput = document.getElementById(
	"admin-group-lead-user-id",
) as HTMLInputElement;
const adminGroupSubmitBtn = document.getElementById("admin-group-submit-btn") as HTMLButtonElement;
const adminGroupMembersModal = document.getElementById("admin-group-members-modal")!;
const adminGroupMembersModalTitle = document.getElementById("admin-group-members-modal-title")!;
const adminGroupMembersModalHint = document.getElementById("admin-group-members-modal-hint")!;
const adminGroupAddMemberForm = document.getElementById(
	"admin-group-add-member-form",
) as HTMLFormElement;
const adminGroupAddMemberInput = document.getElementById(
	"admin-group-add-member-input",
) as HTMLInputElement;
const adminGroupMembersListEl = document.getElementById("admin-group-members-list")!;
const observersModal = document.getElementById("observers-modal")!;
const observersModalListEl = document.getElementById("observers-modal-list")!;

// ── Admin dashboard (#241e) ─────────────────────────────────────────────────
//
// Visible only to is_admin=1 users via `applyAdminVisibility()`. Pulls
// `/api/admin/stats` and `/api/admin/sessions` on open + on refresh.
// No auto-polling — keeps the shared `adminStatsIp` (240/h) bucket
// available for operator-initiated refreshes and pairs naturally with
// the dashboard's "did my force-action take effect" mental model
// (refresh, see new state, act, refresh).

const adminDialog = createDialog(adminModal, { initialFocus: () => adminRefreshBtn });

export function openAdminModal(opener: HTMLElement) {
	adminDialog.open(opener);
	void refreshAdmin();
}

function closeAdminModal() {
	adminDialog.close();
}

adminRefreshBtn.addEventListener("click", () => {
	void refreshAdmin();
});

async function refreshAdmin(): Promise<void> {
	// Fetch all four endpoints in parallel — independent reads gated
	// by the same admin token. Sequential awaits would multiply the
	// dashboard latency without any safety upside. `Promise.allSettled`
	// rather than `all` so a transient on one endpoint doesn't wipe
	// the other three panels — each section renders or shows its own
	// per-section error.
	adminRefreshBtn.disabled = true;
	try {
		const [statsR, sessionsR, usersR, groupsR, observeLogR] = await Promise.allSettled([
			fetchAdminStats(),
			fetchAdminSessions(),
			fetchAdminUsers(),
			fetchAdminGroups(),
			fetchAdminObserveLog(),
		]);
		if (statsR.status === "fulfilled") renderAdminStats(statsR.value);
		else showToast(`Estadísticas: ${statsR.reason.message}`, true);
		if (sessionsR.status === "fulfilled") renderAdminSessions(sessionsR.value);
		else showToast(`Sesiones: ${sessionsR.reason.message}`, true);
		if (usersR.status === "fulfilled") renderAdminUsers(usersR.value);
		else showToast(`Usuarios: ${usersR.reason.message}`, true);
		if (groupsR.status === "fulfilled") renderAdminGroups(groupsR.value);
		else showToast(`Grupos: ${groupsR.reason.message}`, true);
		if (observeLogR.status === "fulfilled") renderAdminObserveLog(observeLogR.value);
		else showToast(`Registro de observación: ${observeLogR.reason.message}`, true);
	} finally {
		adminRefreshBtn.disabled = false;
	}
}

function formatRelativeTime(ts: number | null): string {
	if (ts === null) return "nunca";
	const ageSec = Math.round((Date.now() - ts) / 1000);
	if (ageSec < 60) return `hace ${ageSec} s`;
	if (ageSec < 3600) return `hace ${Math.round(ageSec / 60)} min`;
	return `hace ${Math.round(ageSec / 3600)} h`;
}

function formatUptime(seconds: number): string {
	if (seconds < 60) return `${seconds} s`;
	if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
	if (seconds < 86_400) return `${Math.round(seconds / 3600)} h`;
	return `${Math.round(seconds / 86_400)} d`;
}

/** A session's state in the rows; the state itself stays the server's. */
const STATE_WORD = new Map([
	["running", "en marcha"],
	["stopped", "detenida"],
	["terminated", "terminada"],
	["failed", "falló"],
]);

// #270 — caching the limits block from the last `/admin/stats` so the
// per-row "Edit caps" form has the live max/default/min to validate
// against without a second round trip. `renderAdminStats` is always
// called before `renderAdminSessions` inside `refreshAdmin` (the
// Promise.allSettled fan-in below resolves stats first), so by the time
// a row's edit button can be clicked the limits are populated. Falls
// back to null when stats failed to load — the form disables itself.
let adminResourceLimits: AdminStats["resources"]["limits"] | null = null;

function renderAdminStats(stats: AdminStats): void {
	adminUptimeEl.textContent = `En marcha hace ${formatUptime(stats.uptimeSeconds)} · arrancó el ${libraryDate(stats.bootedAt)}`;
	adminResourceLimits = stats.resources.limits;
	adminStatsEl.textContent = "";

	const panel = (title: string, rows: Array<[string, string]>) => {
		const card = document.createElement("div");
		card.className = "admin-stat-card";
		const h = document.createElement("h4");
		h.textContent = title;
		card.appendChild(h);
		for (const [k, v] of rows) {
			const row = document.createElement("div");
			row.className = "admin-stat-row";
			const ks = document.createElement("span");
			ks.className = "admin-stat-key";
			ks.textContent = k;
			const vs = document.createElement("span");
			vs.className = "admin-stat-value";
			vs.textContent = v;
			row.appendChild(ks);
			row.appendChild(vs);
			card.appendChild(row);
		}
		adminStatsEl.appendChild(card);
	};

	const s = stats.sessions.byStatus;
	panel("Sesiones", [
		["En marcha", String(s.running)],
		["Detenidas", String(s.stopped)],
		["Terminadas", String(s.terminated)],
		["Fallaron", String(s.failed)],
	]);

	const sw = stats.idleSweeper;
	panel("Detención por inactividad", [
		["Última pasada", formatRelativeTime(sw?.lastSweepAt ?? null)],
		["Detenidas desde el arranque", String(sw?.sweptSinceBoot ?? 0)],
		["Sesiones seguidas", String(sw?.currentMapSize ?? 0)],
	]);

	const r = stats.reconcile;
	panel("Reconciliación", [
		["Última pasada", formatRelativeTime(r.lastRunAt)],
		["Sesiones revisadas", String(r.sessionsCheckedSinceBoot)],
		["Errores", String(r.errorsSinceBoot)],
	]);

	const d = stats.dispatcher;
	panel("Proxy de puertos", [
		["Pedidos", String(d.requestsSinceBoot)],
		["2xx", String(d.responses2xxSinceBoot)],
		["3xx", String(d.responses3xxSinceBoot)],
		["4xx", String(d.responses4xxSinceBoot)],
		["5xx", String(d.responses5xxSinceBoot)],
	]);

	const dbBytes = stats.db.fileBytes;
	panel("Base de datos", [
		["Tamaño", dbBytes === null ? "—" : formatBytes(dbBytes)],
		["Sentencias desde el arranque", String(stats.db.callsSinceBoot)],
	]);

	// #270 — host resource saturation card. Renders against running
	// sessions only; if there are none, the row collapses to "no live
	// sessions" so the dashboard doesn't show six zeros that look like
	// stuck counters.
	const r270 = stats.resources;
	const totalCpuLimitCores = r270.totalCpuLimitNanos / 1_000_000_000;
	const cpuUsePctOfAlloc =
		r270.totalCpuLimitNanos > 0 ? (r270.totalCpuPercent / (totalCpuLimitCores * 100)) * 100 : 0;
	const memUsePctOfAlloc =
		r270.totalMemLimitBytes > 0 ? (r270.totalMemBytes / r270.totalMemLimitBytes) * 100 : 0;
	panel("Recursos (en marcha)", [
		[
			"Sesiones",
			r270.runningCount === 0
				? "0 (ninguna en marcha)"
				: `${r270.runningCount} (con estadísticas: ${r270.statsAvailable}/${r270.runningCount})`,
		],
		[
			"CPU en uso",
			r270.runningCount === 0
				? "—"
				: `${formatCpuPercent(r270.totalCpuPercent)} / ${formatCpuCores(totalCpuLimitCores)} núcleos (${cpuUsePctOfAlloc.toFixed(0)}%)`,
		],
		[
			"Memoria en uso",
			r270.runningCount === 0
				? "—"
				: `${formatBytes(r270.totalMemBytes)} / ${formatBytes(r270.totalMemLimitBytes)} (${memUsePctOfAlloc.toFixed(0)}%)`,
		],
	]);
}

// #270 — formatters shared by the stats card and the per-row display.
// `cpuPercent` is a Docker-style percentage where 100 = 1 fully busy
// core; a 4-core saturated container reports ~400. The bare-number
// shape would be confusing in a UI ("200%? Of what?"), so we hand
// users "cores" as the human unit and translate at display time.

/** Open the shared observe modal for a foreign session, admin-flavoured
 *  (#admin-operate 4/4): read-only observe first, with `canOperate` so
 *  the modal offers a "Take control" escalation to full write (audited
 *  as mode='operate'). The reconnect probe re-derives "still running?"
 *  from the admin session list because getSession is owner-scoped (403
 *  for an admin on a foreign session). */
function openAdminObserve(s: AdminSession): void {
	void openObserveModalFor({
		sessionId: s.sessionId,
		name: s.name,
		ownerUsername: s.ownerUsername,
		canOperate: true,
		canReconnect: async () =>
			(await fetchAdminSessions()).some(
				(x) => x.sessionId === s.sessionId && x.status === "running",
			),
	});
}

function renderAdminSessions(sessions: AdminSession[]): void {
	adminSessionsListEl.textContent = "";
	if (sessions.length === 0) {
		const empty = document.createElement("p");
		empty.className = "modal-hint";
		empty.textContent = "No hay sesiones.";
		adminSessionsListEl.appendChild(empty);
		return;
	}
	for (const s of sessions) {
		// #270 — each row is now a wrapper that may contain the inline
		// edit form below the header. The header keeps the original
		// flex layout; the form appears underneath when the admin
		// clicks "Edit caps".
		const row = document.createElement("div");
		row.className = "admin-session-row admin-session-row--stacked";

		const header = document.createElement("div");
		header.className = "admin-session-header";

		const meta = document.createElement("div");
		meta.className = "admin-session-meta";
		const name = document.createElement("strong");
		name.textContent = s.name;
		const sub = document.createElement("span");
		sub.className = "admin-session-sub";
		sub.textContent = `${s.ownerUsername} · ${STATE_WORD.get(s.status) ?? s.status} · ${libraryDate(s.createdAt)}`;
		meta.appendChild(name);
		meta.appendChild(sub);

		// #270 — per-row caps + live usage. Always render the caps
		// (so admin can audit a stopped session's allocation); render
		// usage only when running AND the stats fetch succeeded.
		// Rendering an "—" placeholder on running-without-stats is the
		// signal that a container is alive but its stats sample failed
		// — different state from "stopped" (which has no usage line).
		const resourcesLine = document.createElement("span");
		resourcesLine.className = "admin-session-sub admin-session-resources";
		resourcesLine.textContent = formatRowResources(s);
		meta.appendChild(resourcesLine);

		const actions = document.createElement("div");
		actions.className = "admin-session-actions";

		// Open (observe → optional take-control) only for running
		// sessions: the WS attach 1008-closes on a non-running status,
		// so a button that always errors is worse UX than no button —
		// same rationale as the lead-side Observe rows.
		if (s.status === "running") {
			const openBtn = document.createElement("button");
			openBtn.type = "button";
			openBtn.className = "btn sm";
			openBtn.textContent = "Abrir";
			openBtn.addEventListener("click", () => openAdminObserve(s));
			actions.appendChild(openBtn);
		}

		// Force-stop only enabled for running sessions — the backend
		// returns 204 on a no-op stop, but the button label would be
		// misleading on a stopped/terminated session.
		const stopBtn = document.createElement("button");
		stopBtn.type = "button";
		stopBtn.className = "btn sm";
		stopBtn.textContent = "Detener";
		stopBtn.disabled = s.status !== "running";
		stopBtn.addEventListener("click", () =>
			confirmAndAct(
				{
					title: "Detener la sesión",
					message: `¿Detener «${s.name}» (${s.ownerUsername})? Se detiene el contenedor del dueño; sus archivos se conservan.`,
					confirmLabel: "Detener",
				},
				stopBtn,
				async () => {
					await adminForceStop(s.sessionId);
					showToast(`«${s.name}» detenida`);
				},
				(err) => sessionRefusal(err, `No se pudo detener «${s.name}»`),
			),
		);

		// The rest behind a ⋯ (CMP-5): «Editar límites», then the two
		// destructive verbs at the end, each with its own confirmation.
		const more = document.createElement("button");
		more.type = "button";
		more.className = "btn btn-icon sm admin-session-more";
		more.textContent = "⋯";
		more.setAttribute("aria-label", `Más acciones de ${s.name}`);
		more.setAttribute("aria-haspopup", "menu");

		const terminate = (): Promise<void> =>
			confirmAndAct(
				{
					title: "Terminar la sesión",
					message: `¿Terminar «${s.name}» (${s.ownerUsername})?\n\nEl contenedor se detiene y la sesión queda terminada; los archivos se conservan y el dueño puede restaurarla.`,
					confirmLabel: "Terminar",
				},
				more,
				async () => {
					await adminForceDelete(s.sessionId, false);
					showToast(`«${s.name}» terminada`);
				},
				(err) => sessionRefusal(err, `No se pudo terminar «${s.name}»`),
			);
		const purge = (): Promise<void> =>
			confirmAndAct(
				{
					title: "Eliminar definitivamente",
					message: `¿Eliminar definitivamente «${s.name}» (${s.ownerUsername})?\n\nBorra del disco los archivos del workspace y los datos de la sesión. No se puede deshacer.`,
					confirmLabel: "Eliminar definitivamente",
					requireText: {
						expected: s.name,
						label: `Escribí el nombre de la sesión (${s.name}) para confirmar`,
					},
				},
				more,
				async () => {
					await adminForceDelete(s.sessionId, true);
					showToast(`«${s.name}» eliminada`);
				},
				(err) => sessionRefusal(err, `No se pudo eliminar «${s.name}»`),
			);

		actions.appendChild(stopBtn);
		actions.appendChild(more);
		header.appendChild(meta);
		header.appendChild(actions);
		row.appendChild(header);

		// #270 — Edit caps. Built lazily the first time it is asked for, then
		// toggled: most of a 500-row list never has its caps edited. Not
		// offered while the limits haven't loaded (they bound the inputs).
		let editForm: HTMLElement | null = null;
		const toggleEdit = (): void => {
			if (adminResourceLimits === null) return;
			if (editForm === null) {
				editForm = buildEditCapsForm(s, adminResourceLimits);
				row.appendChild(editForm);
			} else {
				editForm.hidden = !editForm.hidden;
			}
			// After the menu has given the focus back to the ⋯.
			if (!editForm.hidden) {
				const form = editForm;
				requestAnimationFrame(() => form.querySelector<HTMLElement>("input")?.focus());
			}
		};

		more.addEventListener("click", () =>
			openActionMenu({
				title: s.name,
				opener: more,
				anchor: more,
				anchorAlign: "end",
				items: [
					{
						id: "edit",
						label: "Editar límites",
						enabled: adminResourceLimits !== null,
						reason: "No se pudieron leer los límites del servidor",
					},
					{ id: "terminate", label: "Terminar…", kind: "danger", sepBefore: true },
					{ id: "purge", label: "Eliminar definitivamente…", kind: "danger" },
				],
				onPick: (id) => {
					if (id === "edit") toggleEdit();
					else if (id === "terminate") void terminate();
					else if (id === "purge") void purge();
				},
			}),
		);

		adminSessionsListEl.appendChild(row);
	}
}

// ── Users & quotas (#202) ────────────────────────────────────────────────

const adminUsersListEl = document.getElementById("admin-users-list")!;

/** "override" vs "default" is the load-bearing distinction for the
 *  operator: an override survives env-var changes, a default follows
 *  them. Budgets additionally have the null-effective = unlimited case. */
function formatQuotaValue(
	override: number | null,
	effective: number | null,
	fmt: (n: number) => string,
): string {
	if (override !== null) return fmt(override);
	return effective === null ? "sin límite (por defecto)" : `${fmt(effective)} (por defecto)`;
}

function renderAdminUsers(users: AdminUser[]): void {
	adminUsersListEl.textContent = "";
	if (users.length === 0) {
		const empty = document.createElement("p");
		empty.className = "modal-hint";
		empty.textContent = "No hay usuarios.";
		adminUsersListEl.appendChild(empty);
		return;
	}
	for (const u of users) {
		const row = document.createElement("div");
		row.className = "admin-session-row admin-session-row--stacked";

		const header = document.createElement("div");
		header.className = "admin-session-header";

		const meta = document.createElement("div");
		meta.className = "admin-session-meta";
		const name = document.createElement("strong");
		name.textContent = u.isAdmin ? `${u.username} (admin)` : u.username;
		const sub = document.createElement("span");
		sub.className = "admin-session-sub";
		sub.textContent = `desde el ${libraryDate(u.createdAt, false)}`;
		const quotaLine = document.createElement("span");
		quotaLine.className = "admin-session-sub admin-session-resources";
		quotaLine.textContent =
			`sesiones: ${u.usage.activeSessions}/${u.effective.maxSessions}` +
			` · cpu: ${formatCpuCores(u.usage.cpuNanos / 1e9)} de ${formatQuotaValue(
				u.quotas.maxTotalCpu,
				u.effective.maxTotalCpu,
				(n) => `${formatCpuCores(n / 1e9)} núcleos`,
			)}` +
			` · memoria: ${formatBytes(u.usage.memBytes)} de ${formatQuotaValue(
				u.quotas.maxTotalMem,
				u.effective.maxTotalMem,
				formatBytes,
			)}`;
		meta.appendChild(name);
		meta.appendChild(sub);
		meta.appendChild(quotaLine);

		const actions = document.createElement("div");
		actions.className = "admin-session-actions";
		const editBtn = document.createElement("button");
		editBtn.type = "button";
		editBtn.textContent = "Editar cuotas";
		actions.appendChild(editBtn);

		header.appendChild(meta);
		header.appendChild(actions);
		row.appendChild(header);

		// Lazy inline form, same pattern as the session rows' Edit caps.
		let editForm: HTMLElement | null = null;
		editBtn.addEventListener("click", () => {
			if (editForm === null) {
				editForm = buildEditQuotasForm(u);
				row.appendChild(editForm);
			} else {
				editForm.hidden = !editForm.hidden;
			}
		});

		adminUsersListEl.appendChild(row);
	}
}

/** Inline quota editor. Empty input = "no override" (deployment
 *  default) and is sent as null — clearing a field is a first-class
 *  action, unlike the session caps form where a value always exists. */
function buildEditQuotasForm(u: AdminUser): HTMLElement {
	const form = document.createElement("form");
	form.className = "admin-session-edit-caps";

	const mkInput = (
		labelText: string,
		value: number | null,
		step: string,
		placeholder: string,
	): { label: HTMLLabelElement; input: HTMLInputElement } => {
		const label = document.createElement("label");
		label.textContent = labelText;
		const input = document.createElement("input");
		input.type = "number";
		input.step = step;
		input.min = step; // floors: 1 session / 0.25 cores / 256 MiB
		input.placeholder = placeholder;
		if (value !== null) input.value = String(value);
		label.appendChild(input);
		return { label, input };
	};

	// Prefill with the OVERRIDE only — an empty field visibly means
	// "following the deployment default", which is what Save preserves.
	const sessionsField = mkInput("Máximo de sesiones", u.quotas.maxSessions, "1", "por defecto");
	const cpuField = mkInput(
		"CPU total (núcleos)",
		u.quotas.maxTotalCpu === null ? null : u.quotas.maxTotalCpu / 1e9,
		"0.25",
		"por defecto",
	);
	const memField = mkInput(
		"Memoria total (MiB)",
		u.quotas.maxTotalMem === null ? null : u.quotas.maxTotalMem / (1024 * 1024),
		"256",
		"por defecto",
	);

	const saveBtn = document.createElement("button");
	saveBtn.type = "submit";
	saveBtn.textContent = "Guardar";
	const cancelBtn = document.createElement("button");
	cancelBtn.type = "button";
	cancelBtn.textContent = "Cancelar";
	cancelBtn.addEventListener("click", () => {
		form.hidden = true;
	});

	form.appendChild(sessionsField.label);
	form.appendChild(cpuField.label);
	form.appendChild(memField.label);
	form.appendChild(saveBtn);
	form.appendChild(cancelBtn);

	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		// Empty string → null (clear the override). Anything else must
		// parse; reject NaN early with a toast instead of a 400 round-trip.
		const parse = (raw: string): number | null | undefined => {
			if (raw.trim() === "") return null;
			const n = Number(raw);
			return Number.isFinite(n) ? n : undefined;
		};
		const sessionsV = parse(sessionsField.input.value);
		const cpuV = parse(cpuField.input.value);
		const memV = parse(memField.input.value);
		if (sessionsV === undefined || cpuV === undefined || memV === undefined) {
			showToast("Escribí cuotas válidas (o dejá vacío para usar el valor por defecto)", true);
			return;
		}
		saveBtn.disabled = true;
		cancelBtn.disabled = true;
		try {
			await adminUpdateUserQuotas(u.userId, {
				maxSessions: sessionsV === null ? null : Math.round(sessionsV),
				maxTotalCpu: cpuV === null ? null : Math.round(cpuV * 1e9),
				maxTotalMem: memV === null ? null : Math.round(memV) * 1024 * 1024,
			});
			showToast(`Cuotas de ${u.username} actualizadas`);
			await refreshAdmin();
		} catch (err) {
			showToast((err as Error).message, true);
		} finally {
			saveBtn.disabled = false;
			cancelBtn.disabled = false;
		}
	});

	return form;
}

/** Per-row resources line. Always shows the configured caps (or
 *  "default" when null); appends live usage when the session is
 *  running AND the stats fetch succeeded; renders "—" on running-
 *  without-stats to signal "alive but sample missing" rather than
 *  "stopped". */
function formatRowResources(s: AdminSession): string {
	const limits = adminResourceLimits;
	// Effective cap shown to the user: configured value wins, else
	// fall back to the spawn default (which we got from `limits`).
	// Without `limits` (stats fetch failed), render "—" for the cap
	// so the row doesn't pretend it knows the default.
	const cpuNanos = s.cpuLimit ?? limits?.defaultCpuNanos ?? null;
	const memBytes = s.memLimit ?? limits?.defaultMemBytes ?? null;
	const cpuLabel =
		cpuNanos === null
			? "?"
			: `${formatCpuCores(cpuNanos / 1_000_000_000)} núcleos${s.cpuLimit === null ? " (por defecto)" : ""}`;
	const memLabel =
		memBytes === null
			? "?"
			: `${formatBytes(memBytes)}${s.memLimit === null ? " (por defecto)" : ""}`;
	const pids = s.pidsLimit ?? limits?.defaultPidsLimit ?? null;
	const pidsLabel =
		pids === null ? "?" : `${pids} procesos${s.pidsLimit === null ? " (por defecto)" : ""}`;
	const caps = `límite: ${cpuLabel} · ${memLabel} · ${pidsLabel}`;
	if (s.status !== "running") {
		return caps;
	}
	// Truthy check covers both null (intentional "no stats") and
	// undefined (a SessionInfo that came back from a non-list endpoint
	// before #271's serializeMeta defaults landed); without this the
	// `.cpuPercent` access on the next line throws on undefined.
	if (!s.usage) {
		return `${caps} · uso: —`;
	}
	const cpuUsedCores = s.usage.cpuPercent / 100;
	return (
		caps +
		` · cpu: ${formatCpuCores(cpuUsedCores)} núcleos (${formatCpuPercent(s.usage.cpuPercent)})` +
		` · memoria: ${formatBytes(s.usage.memBytes)} (${s.usage.memPercent.toFixed(0)}%)`
	);
}

/** Build the inline "Edit caps" form for one row. Three inputs (CPU
 *  cores, memory MiB, processes) with min/max wired from the server-supplied
 *  limits. Save → PATCH → on 409, the cgroup-rejected branch surfaces
 *  the backend's "free memory first" message. */
function buildEditCapsForm(
	s: AdminSession,
	limits: AdminStats["resources"]["limits"],
): HTMLElement {
	const form = document.createElement("form");
	form.className = "admin-session-edit-caps";

	// Default the inputs to the CURRENT effective cap so a single-
	// field edit is intuitive. If the field is null on the row (uses
	// spawn default), prefill with that default; an unedited field is
	// never sent (capsPatch), so Save does not pin it.
	const cpuCoresInitial = (s.cpuLimit ?? limits.defaultCpuNanos) / 1_000_000_000;
	const memMibInitial = (s.memLimit ?? limits.defaultMemBytes) / (1024 * 1024);

	const cpuLabel = document.createElement("label");
	cpuLabel.textContent = "CPU (núcleos)";
	const cpuInput = document.createElement("input");
	cpuInput.type = "number";
	cpuInput.step = "0.25";
	cpuInput.min = String(limits.minCpuNanos / 1_000_000_000);
	cpuInput.max = String(limits.maxCpuNanos / 1_000_000_000);
	cpuInput.value = String(cpuCoresInitial);
	cpuLabel.appendChild(cpuInput);

	const memLabel = document.createElement("label");
	memLabel.textContent = "Memoria (MiB)";
	const memInput = document.createElement("input");
	memInput.type = "number";
	memInput.step = "256";
	memInput.min = String(limits.minMemBytes / (1024 * 1024));
	memInput.max = String(limits.maxMemBytes / (1024 * 1024));
	memInput.value = String(memMibInitial);
	memLabel.appendChild(memInput);

	const pidsLabel = document.createElement("label");
	pidsLabel.textContent = "Procesos (PIDs)";
	const pidsInput = document.createElement("input");
	pidsInput.type = "number";
	pidsInput.step = "1";
	pidsInput.min = String(limits.minPidsLimit);
	pidsInput.max = String(limits.maxPidsLimit);
	pidsInput.value = String(s.pidsLimit ?? limits.defaultPidsLimit);
	pidsLabel.appendChild(pidsInput);

	const read = (): CapsForm => ({
		cpuCores: cpuInput.value,
		memMib: memInput.value,
		pids: pidsInput.value,
	});
	// Read back from the inputs: the browser normalises what it is given.
	const initial = read();

	const saveBtn = document.createElement("button");
	saveBtn.type = "submit";
	saveBtn.textContent = "Guardar";

	const cancelBtn = document.createElement("button");
	cancelBtn.type = "button";
	cancelBtn.textContent = "Cancelar";
	cancelBtn.addEventListener("click", () => {
		form.hidden = true;
	});

	form.appendChild(cpuLabel);
	form.appendChild(memLabel);
	form.appendChild(pidsLabel);
	form.appendChild(saveBtn);
	form.appendChild(cancelBtn);

	form.addEventListener("submit", async (e) => {
		e.preventDefault();
		const patch = capsPatch(initial, read(), limits);
		if ("error" in patch) {
			showToast(patch.error, true);
			return;
		}
		if (Object.keys(patch).length === 0) {
			form.hidden = true;
			return;
		}
		saveBtn.disabled = true;
		cancelBtn.disabled = true;
		try {
			await adminUpdateResources(s.sessionId, patch);
			showToast(`Límites de «${s.name}» actualizados`);
			await refreshAdmin();
		} catch (err) {
			// 409 from the cgroup-rejection branch surfaces a clear
			// "free memory first" message verbatim from the backend; let
			// the admin see it instead of "Update failed".
			const message = (err as Error).message;
			showToast(message, true);
		} finally {
			saveBtn.disabled = false;
			cancelBtn.disabled = false;
		}
	});

	return form;
}

/** Confirm + run an admin action. Disables the trigger button across
 *  the in-flight window so a double-click can't fire two destructive
 *  requests; refreshes the dashboard on success so the row reflects
 *  the new state without the operator clicking Refresh. */
async function confirmAndAct(
	question: {
		title: string;
		message: string;
		confirmLabel: string;
		requireText?: { expected: string; label?: string };
	},
	btn: HTMLButtonElement,
	action: () => Promise<void>,
	/** A refusal in words (`sessionRefusal`, `errorText`). */
	refusal: (err: unknown) => string,
): Promise<void> {
	if (!(await confirmDialog({ ...question, danger: true }))) return;
	btn.disabled = true;
	try {
		await action();
		await refreshAdmin();
	} catch (err) {
		showToast(refusal(err), true);
	} finally {
		// `refreshAdmin` swallows its own errors and toasts, so this
		// `catch` only fires on `action()` itself throwing. If the
		// action succeeded but refresh failed AFTER, the DOM hasn't
		// been rebuilt and the original `btn` is still mounted —
		// re-enable it unconditionally here so the operator isn't
		// stuck with a permanently-disabled button until the next
		// manual Refresh. (When refresh DID rebuild the rows, this
		// runs on an orphaned button object — a harmless no-op.)
		btn.disabled = false;
	}
}

// ── Admin Groups CRUD (#201e-2) ────────────────────────────────────────────
//
// New section in the admin dashboard. List + create + edit + delete
// + add/remove members. Backend routes are gated by `requireAdmin`;
// these handlers run only inside the admin modal which is itself
// admin-gated. The create/edit dialog (`adminGroupModal`) and the
// members-management dialog (`adminGroupMembersModal`) open ON TOP
// of the admin dashboard — same nested-dialog pattern the
// save-template dialog uses on top of the new-session modal.

let editingGroupId: string | null = null;
let membersGroupId: string | null = null;

// Both open ON TOP of the admin dashboard; the dialog stack keeps Escape
// and the backdrop on the topmost one and cascades when the dashboard closes.
const adminGroupDialog = createDialog(adminGroupModal, {
	initialFocus: () => adminGroupNameInput,
	onClose: () => {
		editingGroupId = null;
	},
});
const adminGroupMembersDialog = createDialog(adminGroupMembersModal, {
	initialFocus: () => adminGroupAddMemberInput,
	onClose: () => {
		membersGroupId = null;
	},
});

function renderAdminGroups(groups: AdminGroupSummary[]): void {
	adminGroupsListEl.textContent = "";
	if (groups.length === 0) {
		const empty = document.createElement("p");
		empty.className = "modal-hint";
		empty.textContent = "Todavía no hay grupos: creá uno con «+ Grupo nuevo».";
		adminGroupsListEl.appendChild(empty);
		return;
	}
	for (const g of groups) {
		const row = document.createElement("div");
		row.className = "admin-session-row";

		const meta = document.createElement("div");
		meta.className = "admin-session-meta";
		const name = document.createElement("strong");
		name.textContent = g.description ? `${g.name} — ${g.description}` : g.name;
		const sub = document.createElement("span");
		sub.className = "admin-session-sub";
		sub.textContent = `líder: ${g.leadUsername} · ${g.memberCount} miembro${g.memberCount === 1 ? "" : "s"}`;
		meta.appendChild(name);
		meta.appendChild(sub);

		const actions = document.createElement("div");
		actions.className = "admin-session-actions";

		const editBtn = document.createElement("button");
		editBtn.type = "button";
		editBtn.textContent = "Editar";
		editBtn.addEventListener("click", () => {
			void openAdminGroupModalForEdit(g);
		});

		const membersBtn = document.createElement("button");
		membersBtn.type = "button";
		membersBtn.textContent = "Miembros";
		membersBtn.addEventListener("click", () => {
			void openAdminGroupMembersModal(g);
		});

		const deleteBtn = document.createElement("button");
		deleteBtn.type = "button";
		deleteBtn.textContent = "Eliminar";
		deleteBtn.className = "admin-session-delete";
		deleteBtn.addEventListener("click", () =>
			confirmAndAct(
				{
					title: "Eliminar el grupo",
					message: `¿Eliminar el grupo «${g.name}»?\n\nSus miembros dejan de pertenecer a él. El usuario líder NO se elimina.`,
					confirmLabel: "Eliminar el grupo",
				},
				deleteBtn,
				async () => {
					await deleteAdminGroup(g.id);
					showToast(`Grupo «${g.name}» eliminado`);
				},
				(err) =>
					errorText(err, {
						failed: `No se pudo eliminar el grupo «${g.name}»`,
						gone: `El grupo «${g.name}» ya no existe.`,
					}),
			),
		);

		actions.appendChild(editBtn);
		actions.appendChild(membersBtn);
		actions.appendChild(deleteBtn);
		row.appendChild(meta);
		row.appendChild(actions);
		adminGroupsListEl.appendChild(row);
	}
}

function openAdminGroupModalForCreate(): void {
	editingGroupId = null;
	adminGroupModalTitle.textContent = "Grupo nuevo";
	adminGroupNameInput.value = "";
	adminGroupDescriptionInput.value = "";
	adminGroupLeadUserIdInput.value = "";
	adminGroupSubmitBtn.textContent = "Crear";
	adminGroupDialog.open(adminGroupCreateBtn);
}

function openAdminGroupModalForEdit(g: AdminGroupSummary): void {
	editingGroupId = g.id;
	adminGroupModalTitle.textContent = `Editar el grupo «${g.name}»`;
	adminGroupNameInput.value = g.name;
	adminGroupDescriptionInput.value = g.description ?? "";
	adminGroupLeadUserIdInput.value = g.leadUserId;
	adminGroupSubmitBtn.textContent = "Guardar";
	adminGroupDialog.open(document.activeElement);
}

function closeAdminGroupModal(): void {
	adminGroupDialog.close();
}

adminGroupCreateBtn.addEventListener("click", () => openAdminGroupModalForCreate());

adminGroupForm.addEventListener("submit", async (e) => {
	e.preventDefault();
	const name = adminGroupNameInput.value.trim();
	const description = adminGroupDescriptionInput.value.trim() || null;
	const leadUserId = adminGroupLeadUserIdInput.value.trim();
	if (!name) {
		showToast("Falta el nombre", true);
		return;
	}
	if (!leadUserId) {
		showToast("Falta el id del usuario líder", true);
		return;
	}
	adminGroupSubmitBtn.disabled = true;
	try {
		if (editingGroupId === null) {
			await createAdminGroup({ name, description, leadUserId });
			showToast(`Grupo «${name}» creado`);
		} else {
			await updateAdminGroup(editingGroupId, { name, description, leadUserId });
			showToast(`Grupo «${name}» guardado`);
		}
		closeAdminGroupModal();
		await refreshAdmin();
	} catch (err) {
		showToast((err as Error).message, true);
	} finally {
		adminGroupSubmitBtn.disabled = false;
	}
});

async function openAdminGroupMembersModal(g: AdminGroupSummary): Promise<void> {
	membersGroupId = g.id;
	adminGroupMembersModalTitle.textContent = `Miembros de «${g.name}»`;
	adminGroupMembersModalHint.textContent = `El líder es «${g.leadUsername}» y no se puede quitar (primero cambialo con Editar).`;
	adminGroupAddMemberInput.value = "";
	adminGroupMembersListEl.textContent = "";
	const loading = document.createElement("p");
	loading.className = "modal-hint";
	loading.textContent = "Cargando los miembros…";
	adminGroupMembersListEl.appendChild(loading);
	adminGroupMembersDialog.open(document.activeElement);
	await refreshAdminGroupMembers(g.id, g.leadUserId);
}

function closeAdminGroupMembersModal(): void {
	adminGroupMembersDialog.close();
}

async function refreshAdminGroupMembers(groupId: string, leadUserId: string): Promise<void> {
	let detail: AdminGroupDetail;
	try {
		detail = await fetchAdminGroup(groupId);
	} catch (err) {
		showToast((err as Error).message, true);
		return;
	}
	adminGroupMembersListEl.textContent = "";
	if (detail.members.length === 0) {
		const empty = document.createElement("p");
		empty.className = "modal-hint";
		empty.textContent = "No hay miembros.";
		adminGroupMembersListEl.appendChild(empty);
		return;
	}
	for (const m of detail.members) {
		const row = document.createElement("div");
		row.className = "admin-session-row";
		const meta = document.createElement("div");
		meta.className = "admin-session-meta";
		const name = document.createElement("strong");
		name.textContent = m.username;
		meta.appendChild(name);
		const sub = document.createElement("span");
		sub.className = "admin-session-sub";
		sub.textContent =
			m.userId === leadUserId
				? `líder · agregado el ${libraryDate(m.addedAt)}`
				: `agregado el ${libraryDate(m.addedAt)}`;
		meta.appendChild(sub);
		row.appendChild(meta);

		const actions = document.createElement("div");
		actions.className = "admin-session-actions";
		const removeBtn = document.createElement("button");
		removeBtn.type = "button";
		removeBtn.textContent = "Quitar";
		removeBtn.className = "admin-session-delete";
		// Lead can't be removed without reassignment — disable the
		// button rather than letting the click 409 from the backend.
		// Same shape as `Stop` being disabled on a non-running session.
		removeBtn.disabled = m.userId === leadUserId;
		removeBtn.addEventListener("click", async () => {
			const ok = await confirmDialog({
				title: "Quitar del grupo",
				message: `¿Quitar a ${m.username} de este grupo? El líder del grupo deja de poder observar sus sesiones.`,
				confirmLabel: "Quitar",
				danger: true,
			});
			if (!ok) return;
			removeBtn.disabled = true;
			try {
				await removeAdminGroupMember(groupId, m.userId);
				showToast(`${m.username} quitado del grupo`);
				await refreshAdminGroupMembers(groupId, leadUserId);
				await refreshAdmin();
			} catch (err) {
				showToast((err as Error).message, true);
				removeBtn.disabled = false;
			}
		});
		actions.appendChild(removeBtn);
		row.appendChild(actions);
		adminGroupMembersListEl.appendChild(row);
	}
}

adminGroupAddMemberForm.addEventListener("submit", async (e) => {
	e.preventDefault();
	const userId = adminGroupAddMemberInput.value.trim();
	if (!userId) {
		showToast("Falta el id del usuario", true);
		return;
	}
	if (membersGroupId === null) return;
	const groupId = membersGroupId;
	// Disable the submit button across the in-flight window so a
	// double-click or fast second Enter doesn't fire a duplicate
	// POST. The backend's composite PK on (group_id, user_id) would
	// 409 the second call (caught + toasted), but keeping the noise
	// out is cheaper than handling it. Same shape as
	// `adminGroupSubmitBtn.disabled` on the create/edit handler.
	const submitBtn =
		adminGroupAddMemberForm.querySelector<HTMLButtonElement>("button[type='submit']");
	if (submitBtn) submitBtn.disabled = true;
	try {
		await addAdminGroupMember(groupId, userId);
		showToast("Miembro agregado");
		adminGroupAddMemberInput.value = "";
		// Refresh the members list — re-fetch the current group's
		// detail to render the new row, and refresh the parent admin
		// dashboard so the member-count chip on the row updates.
		// `editingGroupId` is for the create/edit modal; this path
		// keeps `membersGroupId` intact so subsequent operations on
		// the same dialog still target the right group.
		const meta = await fetchAdminGroup(groupId);
		await refreshAdminGroupMembers(groupId, meta.leadUserId);
		await refreshAdmin();
	} catch (err) {
		showToast((err as Error).message, true);
	} finally {
		if (submitBtn) submitBtn.disabled = false;
	}
});

// ── Admin observe-log (#201e-2) ────────────────────────────────────────────

/** Small pill distinguishing a read-only watch from an admin who
 *  took control. `operate` is accented so an operator scanning the log
 *  instantly sees who DROVE vs merely watched. */
function observeModePill(mode: "observe" | "operate"): HTMLSpanElement {
	const pill = document.createElement("span");
	pill.className = `observe-mode-pill observe-mode-pill--${mode}`;
	pill.textContent = mode === "operate" ? "operó" : "observó";
	return pill;
}

function renderAdminObserveLog(entries: AdminObserveLogEntry[]): void {
	adminObserveLogEl.textContent = "";
	if (entries.length === 0) {
		const empty = document.createElement("p");
		empty.className = "modal-hint";
		empty.textContent = "Todavía nadie observó una sesión.";
		adminObserveLogEl.appendChild(empty);
		return;
	}
	for (const e of entries) {
		const row = document.createElement("div");
		row.className = "admin-session-row";
		const meta = document.createElement("div");
		meta.className = "admin-session-meta";
		const name = document.createElement("strong");
		name.textContent = `${e.observerUsername} → ${e.ownerUsername}`;
		const nameLine = document.createElement("div");
		nameLine.className = "admin-observe-name-line";
		nameLine.appendChild(name);
		nameLine.appendChild(observeModePill(e.mode));
		const sub = document.createElement("span");
		sub.className = "admin-session-sub";
		const started = libraryDate(e.startedAt);
		const ended = e.endedAt ? libraryDate(e.endedAt) : "sigue observando";
		sub.textContent = `sesión ${e.sessionId.slice(0, 8)}… · ${started} → ${ended}`;
		meta.appendChild(nameLine);
		meta.appendChild(sub);
		row.appendChild(meta);
		adminObserveLogEl.appendChild(row);
	}
}

// ── Per-session Observers button (#201e-2) ─────────────────────────────────
// Surfaces the per-session observe history. Owner / admin / lead-of-
// group-containing-owner can read; the backend `assertCanObserve`
// gate handles auth and surfaces the right 403/404 to the toast on
// fail. The button is shown for every authenticated user — gating it
// on isLead/isAdmin would hide it from owners, who are the primary
// audience ("who has been watching me?"). A non-authorised viewer
// just sees a toast.

const observersDialog = createDialog(observersModal);

/** The per-session observe log — from the bar's ⋯ or a sidebar row's menu. */
export function openObserversModalFor(sessionId: string): void {
	observersModalListEl.textContent = "";
	const loading = document.createElement("p");
	loading.className = "modal-hint";
	loading.textContent = "Cargando…";
	observersModalListEl.appendChild(loading);
	observersDialog.open(document.activeElement);
	void refreshObserversModal(sessionId);
}

function closeObserversModal(): void {
	observersDialog.close();
}

async function refreshObserversModal(sessionId: string): Promise<void> {
	let entries: ObserveLogEntry[];
	try {
		entries = await fetchSessionObserveLog(sessionId);
	} catch (err) {
		showToast((err as Error).message, true);
		closeObserversModal();
		return;
	}
	observersModalListEl.textContent = "";
	if (entries.length === 0) {
		const empty = document.createElement("p");
		empty.className = "modal-hint";
		empty.textContent = "Todavía nadie observó esta sesión.";
		observersModalListEl.appendChild(empty);
		return;
	}
	for (const e of entries) {
		const row = document.createElement("div");
		row.className = "admin-session-row";
		const meta = document.createElement("div");
		meta.className = "admin-session-meta";
		const name = document.createElement("strong");
		name.textContent = e.observerUsername;
		const nameLine = document.createElement("div");
		nameLine.className = "admin-observe-name-line";
		nameLine.appendChild(name);
		nameLine.appendChild(observeModePill(e.mode));
		const sub = document.createElement("span");
		sub.className = "admin-session-sub";
		const started = libraryDate(e.startedAt);
		const ended = e.endedAt ? libraryDate(e.endedAt) : "sigue observando";
		sub.textContent = `${started} → ${ended}`;
		meta.appendChild(nameLine);
		meta.appendChild(sub);
		row.appendChild(meta);
		observersModalListEl.appendChild(row);
	}
}

export { closeAdminGroupMembersModal, closeAdminGroupModal, closeAdminModal, closeObserversModal };
