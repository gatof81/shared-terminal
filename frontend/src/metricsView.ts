// metricsView.ts — the agents' metrics (#148, r4-design §3): how a period
// went, per agent, read on demand (never live: DEC-30). `#/metrics?period=…
// &project=…`, a page over the session like Resumen (`#metrics-view`): the
// terminal keeps its box (INV-1).
//
// Data: GET /api/acp/metrics (one read per period/project and with ↻) and
// «hasta N a la vez» from the tab's agents list (`maxConcurrency` today —
// rotulado así because it is not historical, O-3). The words and numbers are
// metricsModel.ts'. A change of period keeps what was on screen at 60 % with
// «Leyendo …» (STA-6, no layout jump); a failed re-read keeps it marked
// «sin actualizar» (STA-8).

import { acpAgentsList, onAcpAgentsRead, readAcpAgents } from "./acpStatusFeed.js";
import { type AcpMetrics, acpMetrics } from "./api.js";
import { clockTime, libraryDate } from "./format.js";
import {
	dayLabel,
	duration,
	few,
	type MetricsRow,
	median,
	modelLine,
	models,
	PERIOD_WORDS,
	type SortKey,
	sortRows,
	tokenLine,
} from "./metricsModel.js";
import { projectName, projects, projectsLoaded } from "./projectDirectory.js";
import {
	depth,
	METRICS_PERIODS,
	type MetricsPeriod,
	type MetricsRoute,
	navigateMetrics,
	navigateOverview,
	onAddressWrite,
	parseMetricsRoute,
	pushSessionAddress,
} from "./router.js";
import { setTitlePage } from "./tabTitle.js";
import { TEXT_SIZE_EVENT } from "./textSize.js";
import { button, el, serverErrorText, stateBox, syncChildren } from "./ui.js";

const TOKENS_NOTE =
	"Tokens procesados: lo que informó el adaptador de cada agente por turno. No es el límite de tu suscripción, ni un costo, ni la ocupación del contexto. «Sin dato» = el adaptador no lo informó; nunca se cuenta como 0.";

const host = document.getElementById("metrics-view");
const terminalArea = document.getElementById("terminal-area");
const phoneMq = typeof window !== "undefined" ? window.matchMedia?.("(max-width: 768px)") : null;
const isPhone = () => phoneMq?.matches === true;
/**
 * The table needs about this many rem (min-content + the page's padding
 * measured at 55.2: 54 overflowed between ~1160 and 1178 px); narrower — a phone, or a larger
 * «Tamaño del texto» on a desktop (1280 at 125 % lost «Tokens») — the agents
 * are cards. Measured on the page in rem, not as a media query: a media
 * query's rem is the browser's 16 px, never the app's root size.
 */
const TABLE_MIN_REM = 56;
function asCards(): boolean {
	if (isPhone()) return true;
	const w = pageEl.clientWidth;
	if (w === 0) return false;
	const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
	// A margin between the two ways: switching can add or drop a classic
	// scrollbar (~15 px), which would flip the choice back, again and again.
	const cut = cardsShown ? TABLE_MIN_REM + 1 : TABLE_MIN_REM;
	return w / rem < cut;
}

// ── Elements ────────────────────────────────────────────────────────────────

const pageEl = el("div", "ov-page mx-page");
const title = el("h1", "ov-title", "Métricas de los agentes");
title.tabIndex = -1;
const controls = el("div", "mx-controls");
const seg = el("div", "acp-inbox-tabs mx-seg");
seg.setAttribute("role", "group");
seg.setAttribute("aria-label", "Período");
const segBtns = new Map<MetricsPeriod, HTMLButtonElement>();
for (const p of METRICS_PERIODS) {
	const b = button(PERIOD_WORDS[p].label, "acp-inbox-tab", () => setRoute({ period: p }));
	b.setAttribute("aria-pressed", "false");
	segBtns.set(p, b);
	seg.append(b);
}
// ←→ move the choice (CMP-9).
seg.addEventListener("keydown", (e) => {
	if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
	const i = METRICS_PERIODS.indexOf(route.period);
	const next = METRICS_PERIODS[i + (e.key === "ArrowRight" ? 1 : -1)];
	if (!next) return;
	e.preventDefault();
	setRoute({ period: next });
	segBtns.get(next)?.focus();
});
const projectLabel = el("label", "mx-field");
projectLabel.append(el("span", "mx-field-label", "Proyecto"));
const projectSel = el("select", "mx-project");
projectSel.addEventListener("change", () => setRoute({ project: projectSel.value || null }));
projectLabel.append(projectSel);
const sortLabel = el("label", "mx-field mx-sort-field");
sortLabel.append(el("span", "mx-field-label", "Ordenar"));
const sortSel = el("select", "mx-sort");
const SORT_WORDS: Array<[SortKey, string]> = [
	["finished", "Terminados"],
	["errors", "Con error"],
	["wait", "Espera en cola"],
	["duration", "Duración"],
	["busy", "Tiempo trabajando"],
	["tokens", "Tokens procesados"],
	["agent", "Nombre"],
];
for (const [k, w] of SORT_WORDS) {
	const o = el("option", undefined, w);
	o.value = k;
	sortSel.append(o);
}
sortSel.addEventListener("change", () => {
	sortKey = sortSel.value as SortKey;
	sortDir = sortKey === "agent" ? "asc" : "desc";
	paint();
});
sortLabel.append(sortSel);
controls.append(seg, projectLabel, sortLabel);
const rangeLine = el("p", "mx-range");
rangeLine.setAttribute("role", "status");
const emptyLine = el("p", "mx-empty");
const body = el("div", "mx-body");
const note = el("p", "mx-note", TOKENS_NOTE);
pageEl.append(title, controls, rangeLine, emptyLine, body, note);

const phoneHead = el("div", "pv-header ov-phone-head");
const back = el("button", "btn btn-icon ps-back", "‹");
back.type = "button";
back.setAttribute("aria-label", "Volver");
back.title = "Volver";
back.addEventListener("click", () => {
	if (depth() > 0) history.back();
	else navigateOverview();
});
phoneHead.append(back, el("span", "pv-title", "Métricas"));

// ── State ───────────────────────────────────────────────────────────────────

let active = false;
let shown = false;
let route: MetricsRoute = { period: "7d", project: null };
let data: AcpMetrics | null = null;
/** What `data` answers (a change of period shows it dimmed until the new one lands). */
let dataFor: string | null = null;
let readAt: Date | null = null;
let reading: string | null = null;
let failed: { key: string; detail: string; status: number } | null = null;
let gen = 0;
let sortKey: SortKey = "finished";
let sortDir: "asc" | "desc" = "desc";
const openModels = new Set<string>();

const keyOf = (r: MetricsRoute) => `${r.period}|${r.project ?? ""}`;

function setRoute(patch: Partial<MetricsRoute>): void {
	navigateMetrics({ ...route, ...patch }, { replace: true });
}

function sync(): void {
	const r = active ? parseMetricsRoute(window.location.hash) : null;
	if (!r) {
		if (shown) hide();
		return;
	}
	if (!shown) show();
	route = r;
	if (keyOf(r) !== dataFor && keyOf(r) !== reading) read();
	paint();
}

function show(): void {
	shown = true;
	if (!host) return;
	if (pageEl.parentElement !== host) host.replaceChildren(pageEl);
	host.hidden = false;
	document.body.classList.add("metrics-on");
	placeHead();
	setTitlePage("Métricas");
	const focused = document.activeElement;
	if (focused instanceof HTMLElement && terminalArea?.contains(focused) && !host.contains(focused))
		focused.blur();
	// «hasta N a la vez» needs the agents' list.
	if (!acpAgentsList()) void readAcpAgents();
	requestAnimationFrame(() => {
		if (shown && title.offsetParent) title.focus({ preventScroll: true });
	});
}

function hide(): void {
	shown = false;
	gen++;
	reading = null;
	document.body.classList.remove("metrics-on");
	if (host) host.hidden = true;
	phoneHead.remove();
	const slot = document.getElementById("header-project");
	if (slot && slot.childElementCount === 0) slot.hidden = true;
	setTitlePage(null);
}

function placeHead(): void {
	const slot = document.getElementById("header-project");
	if (!slot) return;
	if (isPhone()) {
		if (slot.firstChild !== phoneHead || slot.childNodes.length !== 1)
			slot.replaceChildren(phoneHead);
		slot.hidden = false;
	} else if (phoneHead.parentElement === slot) {
		phoneHead.remove();
		slot.hidden = true;
	}
}

function read(): void {
	const r = { ...route };
	const key = keyOf(r);
	const g = ++gen;
	reading = key;
	failed = null;
	paint();
	acpMetrics(r.period, r.project).then(
		(m) => {
			if (g !== gen) return;
			data = m;
			dataFor = key;
			readAt = new Date();
			reading = null;
			paint();
		},
		(err: unknown) => {
			if (g !== gen) return;
			reading = null;
			const e = err as { status?: number; message?: string };
			failed = { key, detail: e.message ?? "", status: e.status ?? 0 };
			paint();
		},
	);
}

// ── Painting ────────────────────────────────────────────────────────────────

let paintQueued = false;
/** What the last paint chose, so a resize repaints only when it flips. */
let cardsShown: boolean | null = null;
function paint(): void {
	if (paintQueued || !shown) return;
	paintQueued = true;
	requestAnimationFrame(() => {
		paintQueued = false;
		if (shown) paintNow();
	});
}

function paintNow(): void {
	placeHead();
	for (const [p, b] of segBtns) b.setAttribute("aria-pressed", String(p === route.period));
	paintProjects();
	sortSel.value = sortKey;
	const cardsNow = asCards();
	cardsShown = cardsNow;
	// Cards have no column heads to sort by: the selector does it.
	sortLabel.hidden = !cardsNow;
	const key = keyOf(route);
	const words = PERIOD_WORDS[route.period];
	// First read (nothing to show yet).
	if (!data) {
		rangeLine.replaceChildren();
		emptyLine.hidden = true;
		if (failed)
			body.replaceChildren(
				stateBox(
					"error",
					"No se pudieron calcular las métricas.",
					button("Reintentar", "btn sm", () => read()),
				),
			);
		else body.replaceChildren(stateBox("loading", "Calculando métricas…"));
		if (failed) body.firstElementChild?.setAttribute("title", failed.detail);
		return;
	}
	const stale = dataFor !== key;
	body.classList.toggle("is-stale", stale);
	pageEl.classList.toggle("mx-reading", reading !== null);
	// The range: what the numbers are, and how fresh.
	const parts: Array<string | Node> = [];
	if (reading !== null) parts.push(`Leyendo ${words.label}…`);
	else if (failed && stale) {
		parts.push(
			el("span", "mx-stale", `Sin actualizar: no se pudieron leer ${words.label}. `),
			button("Reintentar", "btn sm", () => read()),
		);
		if (failed.status) rangeLine.title = serverErrorText(failed.status);
	} else {
		rangeLine.removeAttribute("title");
		const from = libraryDate(data.from);
		const to = libraryDate(data.to);
		// Items, like Resumen's foot: wide on one line («·» by CSS), on a phone
		// the facts on theirs and «↻ Volver a leer» as an action below.
		parts.push(
			el(
				"span",
				"mx-range-text",
				`Mensajes terminados del ${from} al ${to}${data.truncated ? " (los más recientes)" : ""}${readAt ? ` · leído a las ${clockTime(readAt)}` : ""}`,
			),
		);
		const again = el("button", "ov-link mx-reread", "↻ Volver a leer");
		again.type = "button";
		again.addEventListener("click", () => read());
		parts.push(again);
	}
	rangeLine.replaceChildren(...parts);
	// Nothing finished in the period: the table says its 0s, and a way out.
	const none = data.agents.every((a) => a.finished === 0);
	emptyLine.hidden = !none || stale;
	if (none && !stale) {
		const lastWords = PERIOD_WORDS[data.window].last;
		const wider = METRICS_PERIODS[METRICS_PERIODS.indexOf(data.window) + 1];
		emptyLine.replaceChildren(`Ningún mensaje terminó en ${lastWords}. `);
		if (wider) {
			const a = el("a", "ov-link", `Ver ${PERIOD_WORDS[wider].label}`);
			a.href = "#/metrics";
			a.addEventListener("click", (e) => {
				e.preventDefault();
				setRoute({ period: wider });
			});
			emptyLine.append(a);
		}
	}
	const rows = sortRows(data.agents, sortKey, sortDir);
	const chart =
		data.days && data.window !== "24h" ? daysChart(data.days, data.from, data.to) : null;
	const list = cardsNow ? cards(rows) : table(rows);
	syncChildren(body, chart ? [chart, list] : [list]);
}

function paintProjects(): void {
	const list = projects();
	const want = ["", ...list.map((p) => p.projectId)];
	const have = [...projectSel.options].map((o) => o.value);
	if (want.join("\n") !== have.join("\n") || projectSel.options[1]?.text !== list[0]?.name) {
		const all = el("option", undefined, "Todos los proyectos");
		all.value = "";
		projectSel.replaceChildren(
			all,
			...list.map((p) => {
				const o = el("option", undefined, p.name);
				o.value = p.projectId;
				return o;
			}),
		);
	}
	// A project not in the list (archived, a link from elsewhere): named as it is.
	if (route.project && !want.includes(route.project) && projectsLoaded()) {
		const o = el("option", undefined, projectName(route.project) ?? "Proyecto no encontrado");
		o.value = route.project;
		projectSel.append(o);
	}
	projectSel.value = route.project ?? "";
}

/** «hasta 2 a la vez» — today's value, said as such (it is not the period's). */
function concurrency(agent: string): string {
	const a = acpAgentsList()?.find((x) => x.name === agent);
	return a ? `hasta ${a.maxConcurrency ?? 1} a la vez` : "";
}

function noData(why: string): HTMLElement {
	const s = el("span", "mx-nodata", "sin dato");
	s.title = why;
	return s;
}

function timeCell(s: MetricsRow["waitMs"], why: string): { main: Node; sub: Node | null } {
	const m = median(s);
	if (m === null) return { main: noData(why), sub: null };
	const sub = few(s)
		? el("span", "mx-sub", "pocos datos")
		: s.max !== null
			? el("span", "mx-sub mx-nowrap", `máx. ${duration(s.max)}`)
			: null;
	const main = el("span", undefined, duration(m));
	if (s.max !== null)
		main.title = `mediana ${duration(m)} · máx. ${duration(s.max)} · ${s.n} ${s.n === 1 ? "mensaje" : "mensajes"}`;
	return { main, sub };
}

const NO_FINISHED = "Ningún mensaje terminó en el período";
const NO_WAIT = "Ningún mensaje del período tiene una espera sin reintentos";

function tokensCell(r: MetricsRow): HTMLElement[] {
	const t = tokenLine(r.tokens);
	if (t.main === null) {
		const main = noData("El adaptador no informó tokens en ningún mensaje del período");
		return r.finished > 0 ? [main, el("span", "mx-sub", "el adaptador no lo informó")] : [main];
	}
	const out: HTMLElement[] = [el("span", undefined, t.main)];
	if (t.cache) out.push(el("span", "mx-sub", t.cache));
	if (t.partial) out.push(el("span", "mx-sub", t.partial));
	if (models(r).length > 1) out.push(modelsToggle(r.agent));
	return out;
}

function modelsToggle(agent: string): HTMLButtonElement {
	const open = openModels.has(agent);
	const b = el("button", "ov-link mx-models-btn", open ? "por modelo ▾" : "por modelo ▸");
	b.type = "button";
	b.setAttribute("aria-expanded", String(open));
	b.setAttribute("aria-controls", `mx-models-${agent}`);
	b.addEventListener("click", () => {
		if (openModels.has(agent)) openModels.delete(agent);
		else openModels.add(agent);
		paintNow();
		document
			.querySelector<HTMLElement>(`.mx-models-btn[aria-controls="mx-models-${CSS.escape(agent)}"]`)
			?.focus();
	});
	return b;
}

function modelsList(r: MetricsRow): HTMLElement {
	const ul = el("ul", "mx-models");
	ul.id = `mx-models-${r.agent}`;
	for (const m of models(r)) {
		const li = el("li");
		li.append(el("span", "mx-model-mono", m.model), " ", el("span", "mx-model-line", modelLine(m)));
		ul.append(li);
	}
	return ul;
}

const COLUMNS: Array<{ key: SortKey; label: string; num: boolean; title?: string }> = [
	{ key: "agent", label: "Agente", num: false },
	{ key: "finished", label: "Terminados", num: true },
	{ key: "errors", label: "Con error", num: true },
	{
		key: "wait",
		label: "Espera en cola",
		num: true,
		title: "Mediana de lo que esperó cada mensaje",
	},
	{ key: "duration", label: "Duración", num: true, title: "Mediana de lo que tardó cada mensaje" },
	{ key: "busy", label: "Tiempo trabajando", num: true },
	{ key: "tokens", label: "Tokens procesados", num: true, title: TOKENS_NOTE },
];

function table(rows: readonly MetricsRow[]): HTMLElement {
	const wrap = el("div", "mx-table-wrap");
	const t = el("table", "mx-table");
	const head = el("tr");
	for (const c of COLUMNS) {
		const th = el("th");
		th.scope = "col";
		if (c.num) th.className = "num";
		const on = sortKey === c.key;
		th.setAttribute("aria-sort", on ? (sortDir === "asc" ? "ascending" : "descending") : "none");
		const b = el("button", "mx-sort-btn", c.label);
		b.type = "button";
		if (c.title) b.title = c.title;
		if (on) b.append(el("span", "mx-sort-mark", sortDir === "asc" ? " ↑" : " ↓"));
		b.addEventListener("click", () => {
			if (sortKey === c.key) sortDir = sortDir === "asc" ? "desc" : "asc";
			else {
				sortKey = c.key;
				sortDir = c.key === "agent" ? "asc" : "desc";
			}
			paintNow();
			// The table is rebuilt: the same header takes the focus again.
			document
				.querySelectorAll<HTMLElement>(".mx-sort-btn")
				[COLUMNS.findIndex((x) => x.key === c.key)]?.focus();
		});
		th.append(b);
		head.append(th);
	}
	const thead = el("thead");
	thead.append(head);
	const tbody = el("tbody");
	const most = Math.max(0, ...rows.map((r) => r.busyMs));
	for (const r of rows) {
		const tr = el("tr");
		const name = el("th");
		name.scope = "row";
		name.append(el("span", "mx-agent", `@${r.agent}`));
		const conc = concurrency(r.agent);
		if (conc) name.append(el("span", "mx-sub mx-nowrap", conc));
		tr.append(name);
		tr.append(numCell([el("span", undefined, String(r.finished))]));
		const errs = r.failed + r.uncertain;
		tr.append(
			numCell([
				el("span", undefined, String(errs)),
				...(r.uncertain > 0
					? [
							el(
								"span",
								"mx-sub",
								`${r.uncertain}\u00a0${r.uncertain === 1 ? "interrumpido" : "interrumpidos"}`,
							),
						]
					: []),
			]),
		);
		const wait = timeCell(r.waitMs, r.finished ? NO_WAIT : NO_FINISHED);
		tr.append(numCell([wait.main, ...(wait.sub ? [wait.sub] : [])]));
		const dur = timeCell(r.durationMs, NO_FINISHED);
		tr.append(numCell([dur.main, ...(dur.sub ? [dur.sub] : [])]));
		tr.append(numCell([busyCell(r.busyMs, most)]));
		tr.append(numCell(tokensCell(r)));
		tbody.append(tr);
		if (openModels.has(r.agent) && models(r).length > 1) {
			const sub = el("tr", "mx-models-row");
			const td = el("td");
			td.colSpan = COLUMNS.length;
			td.append(modelsList(r));
			sub.append(td);
			tbody.append(sub);
		}
	}
	t.append(thead, tbody);
	wrap.append(t);
	return wrap;
}

function numCell(parts: Node[]): HTMLTableCellElement {
	const td = el("td", "num");
	const box = el("div", "mx-cell");
	box.append(...parts);
	td.append(box);
	return td;
}

/** The time and a bar relative to the agent that worked most (0 is a fact: «0 s»). */
function busyCell(ms: number, most: number): HTMLElement {
	const box = el("div", "mx-busy");
	box.append(el("span", undefined, ms > 0 ? duration(ms) : "0\u00a0s"));
	const bar = el("span", "mx-bar");
	bar.setAttribute("aria-hidden", "true");
	const fill = el("span", "mx-bar-fill");
	fill.style.width = most > 0 ? `${Math.round((ms / most) * 100)}%` : "0%";
	bar.append(fill);
	box.append(bar);
	return box;
}

function cards(rows: readonly MetricsRow[]): HTMLElement {
	const ul = el("ul", "mx-cards");
	for (const r of rows) {
		const li = el("li", "mx-card");
		const head = el("div", "mx-card-head");
		head.append(el("span", "mx-agent", `@${r.agent}`));
		const conc = concurrency(r.agent);
		if (conc) head.append(el("span", "mx-sub mx-nowrap", conc));
		const dl = el("dl", "mx-pairs");
		const pair = (term: string, value: Array<Node | string>) => {
			const dt = el("dt", undefined, term);
			const dd = el("dd");
			dd.append(...value);
			dl.append(dt, dd);
		};
		pair("Terminados", [document.createTextNode(String(r.finished))]);
		const errs = r.failed + r.uncertain;
		pair("Con error", [
			document.createTextNode(String(errs)),
			...(r.uncertain
				? [
						" ",
						el(
							"span",
							"mx-nowrap",
							`(${r.uncertain}\u00a0${r.uncertain === 1 ? "interrumpido" : "interrumpidos"})`,
						),
					]
				: []),
		]);
		const wait = timeCell(r.waitMs, r.finished ? NO_WAIT : NO_FINISHED);
		pair("Espera en cola (mediana)", [wait.main, ...(wait.sub ? [wait.sub] : [])]);
		const dur = timeCell(r.durationMs, NO_FINISHED);
		pair("Duración (mediana)", [dur.main, ...(dur.sub ? [dur.sub] : [])]);
		pair("Tiempo trabajando", [
			document.createTextNode(r.busyMs > 0 ? duration(r.busyMs) : "0\u00a0s"),
		]);
		pair("Tokens procesados", tokensCell(r));
		li.append(head, dl);
		if (openModels.has(r.agent) && models(r).length > 1) li.append(modelsList(r));
		ul.append(li);
	}
	return ul;
}

/** «HH:MM» when the instant is not the start of its day, else null. */
function partialAt(iso: string): string | null {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return null;
	return d.getHours() === 0 && d.getMinutes() === 0 ? null : clockTime(d);
}

/** The browser's `YYYY-MM-DD` of an instant (the zone `days` is cut in, `tz`). */
function localDate(iso: string): string {
	const d = new Date(iso);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Messages per day: CSS bars with their scale («hasta N por día») and, for
 * a screen reader or a finger, a summary of the period (`role="img"`) and
 * each day's numbers in its title. The window is rolling, so its first and
 * last days are partial: said («24 oct (desde 10:30)»), never hidden.
 */
function daysChart(days: NonNullable<AcpMetrics["days"]>, from: string, to: string): HTMLElement {
	const fig = el("figure", "mx-days");
	const cap = el("figcaption", "mx-days-cap", "Mensajes terminados por día");
	const most = Math.max(0, ...days.map((d) => d.finished));
	const scale = el("p", "mx-days-scale", `hasta ${most} por día`);
	scale.setAttribute("aria-hidden", "true");
	// A div, not a list: as one image (role="img") its bars are not items.
	const ol = el("div", "mx-days-bars");
	const first = days[0];
	const last = days[days.length - 1];
	const since = first && localDate(from) === first.date ? partialAt(from) : null;
	const until = last && localDate(to) === last.date ? partialAt(to) : null;
	const name = (d: (typeof days)[number]) =>
		`${dayLabel(d.date)}${d === first && since ? ` (desde ${since})` : ""}${d === last && until ? ` (hasta ${until})` : ""}`;
	for (const d of days) {
		const li = el("span", "mx-day");
		const col = el("span", "mx-day-col");
		col.style.height = most > 0 ? `${(d.finished / most) * 100}%` : "0";
		const err = el("span", "mx-day-err");
		err.style.height =
			d.finished > 0 ? `${(Math.min(d.failed, d.finished) / d.finished) * 100}%` : "0";
		col.append(err);
		li.title = `${name(d)}: ${d.finished} ${d.finished === 1 ? "terminado" : "terminados"}${d.failed ? `, ${d.failed} con error` : ""}`;
		li.append(col);
		ol.append(li);
	}
	const counts = days.map((d) => d.finished);
	const errors = days.reduce((n, d) => n + d.failed, 0);
	ol.setAttribute("role", "img");
	ol.setAttribute(
		"aria-label",
		`Mensajes terminados por día, del ${first ? name(first) : ""} al ${last ? name(last) : ""}: entre ${Math.min(...counts)} y ${most} por día, ${errors} con error`,
	);
	// The day under each bar (its number; every few on 30 days, so they fit).
	const every = days.length > 10 ? 5 : 1;
	const ticks = el("div", "mx-days-ticks");
	ticks.setAttribute("aria-hidden", "true");
	days.forEach((d, i) => {
		const n = /-(\d{2})$/.exec(d.date)?.[1];
		ticks.append(el("span", undefined, i % every === 0 && n ? String(Number(n)) : ""));
	});
	const axis = el("div", "mx-days-axis");
	axis.setAttribute("aria-hidden", "true");
	axis.append(
		el("span", undefined, first ? name(first) : ""),
		el("span", undefined, last ? name(last) : ""),
	);
	const legend = el("p", "mx-days-legend");
	legend.setAttribute("aria-hidden", "true");
	legend.append(
		el("span", "mx-key mx-key-ok"),
		" terminados · ",
		el("span", "mx-key mx-key-err"),
		" con error",
	);
	fig.append(cap, scale, ol, ticks, axis, legend);
	return fig;
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

let wired = false;
function wire(): void {
	if (wired) return;
	wired = true;
	onAddressWrite(sync);
	window.addEventListener("popstate", sync);
	window.addEventListener("hashchange", sync);
	phoneMq?.addEventListener?.("change", () => paint());
	// The window moved the page across the table's width; or the text size
	// changed the rem with the same width (no resize to observe).
	const recheck = () => {
		if (shown && cardsShown !== null && asCards() !== cardsShown) paint();
	};
	if (typeof ResizeObserver === "function") new ResizeObserver(recheck).observe(pageEl);
	window.addEventListener(TEXT_SIZE_EVENT, recheck);
	onAcpAgentsRead(() => paint());
	document.getElementById("session-list")?.addEventListener(
		"click",
		(e) => {
			if (!shown) return;
			const t = e.target;
			if (!(t instanceof Element)) return;
			if (t.closest(".session-actions, a.project-row, .sgroup-head")) return;
			if (!t.closest(".session-item")) return;
			pushSessionAddress();
		},
		true,
	);
}

/** The app is shown for a signed-in account. */
export function startMetrics(): void {
	wire();
	active = true;
	sync();
}

/** Logout: nothing of this account stays. */
export function resetMetrics(): void {
	active = false;
	sync();
	data = null;
	dataFor = null;
	readAt = null;
	failed = null;
	openModels.clear();
	body.replaceChildren();
}

/** The projects' list changed: the selector follows. */
export function repaintMetrics(): void {
	if (shown) paint();
}
