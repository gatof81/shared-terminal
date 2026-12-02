// UX audit (task #118) — NOT a test: extreme data (break-ui), keyboard,
// errors/reconnection, layout shift and mobile-native checks on the e2e mock.
// Run: copy to frontend/e2e/, then E2E_PORT=<port> npx playwright test zz-ux-audit
// (UX_OUT=dir). Writes PNGs + JSON measurements; asserts nothing on purpose.
import { mkdirSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, type MockBackend, PROJECT_IDS, SESSION_IDS } from "./mockBackend.js";

const OUT = process.env.UX_OUT ?? "/tmp/ux-audit";
const HZ = PROJECT_IDS.hz;
const T0 = Date.parse("2026-10-31T10:00:00Z");
const at = (sec: number) => new Date(T0 + sec * 1000).toISOString();
const uuid = (n: number, k = "e") => `${k.repeat(8)}-${String(n).padStart(4, "0")}-4000-8000-${String(n).padStart(12, "0")}`;

// ── Worst-case data (plausible or at the backend's limits) ──────────────
// Agent name: ^[a-z][a-z0-9-]{1,31}$ (acp/agents.ts:129) → 32 chars max.
// Project name ≤ 80 (projects/directory.ts:21), topic title ≤ 120
// (acp/conversations.ts:27), task title ≤ 200 (acp/tasks.ts:47), session ≤ 64.
const AGENTS = [
	"arq",
	"dev",
	"qa",
	"ux",
	"plataforma-infraestructura-prod1", // 32
	"frontend-mobile-responsive-ux-01",
	"backend-api",
	"docs",
	"seguridad-y-cumplimiento-normas",
	"datos",
	"ml-evaluacion-modelos",
	"soporte-n2",
	"release-manager",
	"ia",
];
const PROJECT_LONG = "Plataforma de Formación Docente — Ministerio de Educación de la Provincia de BA"; // 80
const TOPICS = [
	"Migración del esquema de sesiones a la clave (agente, tema) sin perder el historial ni las colas de los trabajos activos", // 120
	"refactor/sessionManager.assertOwnedByOr404-cache-invalidation-on-hard-delete", // no spaces
	"🚀 Lanzamiento v2 🎉",
	"東京オフィスのデプロイ手順の見直し",
	"مراجعة واجهة المستخدم",
	"X",
	"Optimización de CI",
	"Rediseño de UI/UX",
	"Mejoras del backend",
];

export function extreme(b: MockBackend): void {
	b.enableConversations();
	const hz = b.projects.find((p) => p.projectId === HZ)!;
	hz.name = PROJECT_LONG;
	for (const [i, name] of ["🚀 Lanzamiento Q1", "東京オフィス移行プロジェクト", "X", "Investigación de mercado para la expansión regional LATAM 2027"].entries())
		b.projects.push({ projectId: uuid(i + 1, "f"), ownerUserId: "u-alice", name, createdAt: at(-3000 + i) });
	// 14 agents in the project, each on a session of its own.
	const base = b.acpAgents.find((a) => a.name === "arq")!;
	for (const [i, name] of AGENTS.entries()) {
		if (b.acpAgents.some((a) => a.name === name)) continue;
		const sessionId = uuid(i + 1);
		b.sessions.push({
			sessionId,
			ownerUserId: "u-alice",
			name: `${name}-session`,
			status: i % 5 === 4 ? "stopped" : "running",
			tabs: [{ tabId: "tab-1", label: "Tab 1", createdAt: T0 }],
			createdAt: at(-1000),
		});
		b.acpAgents.push({ ...base, name, sessionId, running: [], pending: 0, runningIn: [], queue: [], projectId: HZ });
	}
	// 30 plain sessions, names up to 64.
	for (let i = 0; i < 30; i++)
		b.sessions.push({
			sessionId: uuid(i + 100, "c"),
			ownerUserId: "u-alice",
			name: i === 0 ? "investigacion-rendimiento-websocket-terminal-reconexion-movil-01" : i === 1 ? "🧪 pruebas" : `sesion-${i}`,
			status: i % 3 ? "running" : "stopped",
			tabs: i % 3 ? [{ tabId: "tab-1", label: "Tab 1", createdAt: T0 }] : [],
			createdAt: at(-2000 + i),
		});
	// 40 topics.
	for (let i = 0; i < 40; i++) {
		const title = TOPICS[i] ?? `Tema ${i + 1}: seguimiento semanal del equipo`;
		if (b.acpConversations.some((c) => c.title === title)) continue;
		b.acpConversations.push({
			id: uuid(i + 1, "a"),
			projectId: HZ,
			title,
			createdAt: at(100 + i),
			archivedAt: null,
			readAt: i % 4 ? at(3000) : null,
			recipients: null,
		});
	}
	// One topic with 300 messages: mixed shapes and senders.
	const big = uuid(1, "a");
	const LONG_URL =
		"https://github.com/gatof81/shared-terminal/actions/runs/123456789012/job/987654321098?pr=907&check_suite_focus=true#step:12:345";
	for (let i = 0; i < 300; i++) {
		const to = AGENTS[i % AGENTS.length]!;
		const kind = i % 7;
		b.addAcpMessage({
			to_id: to,
			body:
				kind === 0
					? `@${to} mirá ${LONG_URL}`
					: kind === 1
						? `@${to} ${"Revisá también el flujo de reconexión cuando el teléfono pasa a segundo plano. ".repeat(4)}`
						: kind === 2
							? `@${to} 👍🏽🔥 東京の手順を確認して`
							: `@${to} paso ${i}`,
			project_id: HZ,
			conversation_id: big,
			state: i > 296 ? "running" : i > 292 ? "pending" : i % 41 === 0 ? "uncertain" : i % 37 === 0 ? "failed" : "done",
			result_text:
				i % 5 === 0
					? `Listo. Corrí \`npm run test:e2e -- --project=mobile --grep=@any-viewport --workers=4\` y quedó verde. Ver ${LONG_URL}`
					: "Hecho.",
			note: i % 37 === 0 ? "El adaptador devolvió un error: ECONNRESET while reading the stream from the runner" : null,
			created_at: at(200 + i * 5),
			finished_at: i > 292 ? null : at(202 + i * 5),
		});
	}
	// Agents' states for the rail and the topic.
	for (const a of b.acpAgents)
		if (a.projectId === HZ && a.name.length > 20) {
			a.runningIn = [{ id: 1, conversationId: big, work: null }];
			a.running = [1];
			a.pending = 3;
		}
	// 60 tasks, long titles.
	for (let i = 0; i < 60; i++)
		b.addTask({
			id: 100 + i,
			title:
				i === 0
					? "Unificar la reconexión del socket de la terminal y del canal ACP para que un teléfono que vuelve del segundo plano no pierda mensajes ni deje la terminal en un tamaño equivocado después de rotar"
					: i === 1
						? "fix/acpThread.syncChildren-preserva-seleccion-y-foco-en-rerender"
						: `Tarea ${i}: ${["revisar", "medir", "documentar", "migrar"][i % 4]} ${["el tablero", "Pendientes", "la tira de Herramientas", "el compositor"][i % 4]}`,
			status: (["todo", "doing", "review", "done", "blocked"] as const)[i % 5] === "blocked" ? "todo" : (["todo", "doing", "review", "done"] as const)[i % 4],
			assignee: AGENTS[i % AGENTS.length],
			priority: i % 6 === 0 ? "high" : "normal",
			conversationId: CONV_IDS.backend,
		});
	// 200 items in Pendientes: 120 open questions + 80 interruptions.
	const ids: number[] = [];
	for (let i = 0; i < 200; i++) {
		const m = b.addAcpMessage({
			to_id: AGENTS[i % AGENTS.length]!,
			body: `Pedido ${i} — ${i % 9 === 0 ? TOPICS[0] : "revisá el estado del despliegue"}`,
			project_id: HZ,
			conversation_id: uuid((i % 40) + 1, "a"),
			state: i < 120 ? "running" : "uncertain",
			note: i >= 120 ? "se reinició el runner" : null,
			created_at: at(2000 + i),
			finished_at: i >= 120 ? at(2001 + i) : null,
		});
		ids.push(m.id);
		if (i < 120)
			b.acpQuestions.push({
				id: 5000 + i,
				agent: AGENTS[i % AGENTS.length],
				message_id: m.id,
				request: JSON.stringify({
					message:
						i % 10 === 0
							? `¿Uso la cuenta de la organización o creo una nueva para ${LONG_URL}? Necesito saberlo antes de seguir con la migración de las sesiones.`
							: `¿Sigo con el paso ${i}?`,
				}),
				state: "open",
				answer: null,
				created_at: at(2000 + i),
				answered_at: null,
				delivered_at: null,
				note: null,
			});
	}
}

// ── Measurement ─────────────────────────────────────────────────────────
async function measure(page: Page) {
	return page.evaluate(() => {
		const vis = (e: Element) => {
			const r = e.getBoundingClientRect();
			if (r.width === 0 || r.height === 0) return null;
			if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return null;
			if (getComputedStyle(e).visibility === "hidden" || (e as HTMLElement).closest("[inert]")) return null;
			return r;
		};
		const label = (e: Element) =>
			`${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}${typeof e.className === "string" && e.className ? `.${e.className.trim().split(/\s+/).join(".")}` : ""} «${(e.getAttribute("aria-label") || (e as HTMLElement).innerText || "").trim().slice(0, 40)}»`;
		const zoomInputs: string[] = [];
		for (const e of document.querySelectorAll("input, textarea, select")) {
			if ((e as HTMLInputElement).type === "hidden" || !vis(e)) continue;
			const fs = Number.parseFloat(getComputedStyle(e).fontSize);
			if (fs < 16) zoomInputs.push(`${fs}px ${label(e)}`);
		}
		// Text that overflows its own box horizontally (clipped or spilling).
		const spill: string[] = [];
		for (const e of document.querySelectorAll("body *")) {
			const r = vis(e);
			if (!r || e.children.length > 0) continue;
			const el = e as HTMLElement;
			if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== "ellipsis" && getComputedStyle(el).overflowX !== "auto" && getComputedStyle(el).overflowX !== "scroll")
				spill.push(`${el.scrollWidth}>${el.clientWidth} ${label(e)}`);
			if (r.right > innerWidth + 1) spill.push(`off-right ${Math.round(r.right)} ${label(e)}`);
		}
		const cls = (window as unknown as { __cls?: number }).__cls ?? 0;
		return {
			zoomInputs,
			spill: spill.slice(0, 40),
			overflowX: document.documentElement.scrollWidth > innerWidth,
			cls: Math.round(cls * 1000) / 1000,
			domNodes: document.getElementsByTagName("*").length,
		};
	});
}

async function snap(page: Page, project: string, name: string, extra: Record<string, unknown> = {}) {
	await page.waitForTimeout(300);
	const dir = `${OUT}/${project}`;
	mkdirSync(dir, { recursive: true });
	await page.screenshot({ path: `${dir}/${name}.png`, style: "#toast{display:none!important}" });
	writeFileSync(`${dir}/${name}.json`, JSON.stringify({ ...(await measure(page)), ...extra }, null, 1));
}

test.beforeEach(async ({ page }) => {
	await page.addInitScript(() => {
		const w = window as unknown as { __cls: number; __shifts: string[] };
		w.__cls = 0;
		w.__shifts = [];
		try {
			new PerformanceObserver((list) => {
				for (const e of list.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean; sources?: Array<{ node?: Node }> }>) {
					if (e.hadRecentInput) continue;
					w.__cls += e.value;
					for (const s of e.sources ?? []) {
						const n = s.node as HTMLElement | undefined;
						if (n?.tagName) w.__shifts.push(`${e.value.toFixed(3)} ${n.tagName.toLowerCase()}${n.id ? `#${n.id}` : ""}.${(n.className || "").toString().split(" ")[0]}`);
					}
				}
			}).observe({ type: "layout-shift", buffered: true });
		} catch {}
	});
});

const shifts = (page: Page) => page.evaluate(() => (window as unknown as { __shifts: string[] }).__shifts.slice(0, 20));

test.describe("ux audit", () => {
	test.describe.configure({ mode: "parallel" });

	// ── Volume / extreme data ───────────────────────────────────────────
	test("X1 sidebar", async ({ app, backend, page }, ti) => {
		extreme(backend);
		await app.login("alice");
		await app.openSidebar();
		await snap(page, ti.project.name, "X1-sidebar", { shifts: await shifts(page) });
		await page.locator("#session-list").evaluate((e) => e.scrollTo(0, 99999));
		await snap(page, ti.project.name, "X1b-sidebar-bottom");
	});

	test("X2 rail", async ({ app, backend, page }, ti) => {
		extreme(backend);
		await app.login("alice", `#/projects/${HZ}`);
		await expect(page.locator(".rail-body .rail-agent").first()).toBeVisible();
		await snap(page, ti.project.name, "X2-rail", { shifts: await shifts(page) });
		await page.locator(".rail-scroll").evaluate((e) => e.scrollTo(0, 1400));
		await snap(page, ti.project.name, "X2b-rail-team");
	});

	test("X3 topic 300", async ({ app, backend, page }, ti) => {
		extreme(backend);
		const t0 = Date.now();
		await app.login("alice", `#/projects/${HZ}/c/${uuid(1, "a")}`);
		await expect(page.locator("#project-view .acp-post").first()).toBeVisible();
		const ms = Date.now() - t0;
		await snap(page, ti.project.name, "X3-topic-300", { loadMs: ms, shifts: await shifts(page) });
		await page.locator("#project-view .acp-thread, #project-view [class*='scroll']").first().evaluate((e) => e.scrollTo(0, 0)).catch(() => {});
		await page.waitForTimeout(800);
		await snap(page, ti.project.name, "X3b-topic-300-top");
	});

	test("X4 composer", async ({ app, backend, page }, ti) => {
		extreme(backend);
		await app.login("alice", `#/projects/${HZ}/c/${uuid(3, "a")}`);
		const ta = page.locator("#project-view textarea").first();
		await ta.click();
		await ta.fill("@");
		await page.waitForTimeout(300);
		await snap(page, ti.project.name, "X4-mention-menu");
		await ta.fill("");
		await page.getByRole("button", { name: /Agregar destinatario|^\+$/ }).first().click().catch(() => {});
		await snap(page, ti.project.name, "X4b-recipients-menu");
		await page.keyboard.press("Escape");
		for (const n of AGENTS.slice(4, 10)) {
			await ta.fill(`@${n} `);
		}
		await ta.fill(`@${AGENTS[4]} @${AGENTS[5]} @${AGENTS[8]} https://github.com/gatof81/shared-terminal/actions/runs/123456789012/job/987654321098?pr=907 👍🏽 東京`);
		await snap(page, ti.project.name, "X4c-composer-long");
	});

	test("X5 Pendientes 200", async ({ app, backend, page }, ti) => {
		extreme(backend);
		await app.login("alice", `#/projects/${HZ}`);
		await page.locator("#inbox-btn").click();
		await page.waitForTimeout(600);
		await snap(page, ti.project.name, "X5-inbox-200", { shifts: await shifts(page) });
	});

	test("X6 board 60", async ({ app, backend, page }, ti) => {
		extreme(backend);
		backend.enableWorks();
		await app.login("alice", `#/projects/${HZ}/tasks`);
		await expect(page.locator(".tb-card").first()).toBeVisible();
		await snap(page, ti.project.name, "X6-board-60", { shifts: await shifts(page) });
		await page.goto(`/#/projects/${HZ}/tasks/100`);
		await page.waitForTimeout(600);
		await snap(page, ti.project.name, "X6b-task-long");
	});

	test("X7 tools long names", async ({ app, backend, page }, ti) => {
		extreme(backend);
		await app.login("alice", `#/projects/${HZ}/tools/plataforma-infraestructura-prod1/~/files`);
		await page.waitForTimeout(800);
		await snap(page, ti.project.name, "X7-tools-long-agent");
	});

	test("X8 session long name", async ({ app, backend, page }, ti) => {
		extreme(backend);
		await app.login("alice", `#/sessions/${uuid(100, "c")}`);
		await page.waitForTimeout(800);
		await snap(page, ti.project.name, "X8-session-long-name");
	});

	// ── Errors / reconnection ───────────────────────────────────────────
	test("E1 terminal socket lost", async ({ app, backend, page }, ti) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		backend.dropTerminalSockets(SESSION_IDS.running, 1006, "");
		await page.waitForTimeout(1500);
		await snap(page, ti.project.name, "E1-terminal-dropped");
		await page.waitForTimeout(6000);
		await snap(page, ti.project.name, "E1b-terminal-dropped-later");
	});

	test("E2 acp socket lost", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.ui}`);
		await expect(page.locator("#project-view .acp-post").first()).toBeVisible();
		await page.routeWebSocket((u) => u.pathname.startsWith("/ws/acp"), (ws) => ws.close({ code: 1011 }));
		backend.dropAcpSockets();
		await page.waitForTimeout(3000);
		await snap(page, ti.project.name, "E2-acp-dropped");
	});

	test("E3 backend 502 on topic", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		await page.route(/\/api\/acp\/.*conversations\/.*\/messages|\/api\/acp\/projects\/.*\/feed/, (r) =>
			r.fulfill({ status: 502, contentType: "text/html", body: "<html>Bad gateway</html>" }),
		);
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.ui}`);
		await page.waitForTimeout(1500);
		await snap(page, ti.project.name, "E3-topic-502");
	});

	test("E4 backend 502 everywhere after load", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.ui}`);
		await expect(page.locator("#project-view .acp-post").first()).toBeVisible();
		await page.route((u) => u.pathname.startsWith("/api/"), (r) => r.fulfill({ status: 502, body: "" }));
		await page.locator("#project-view textarea").first().fill("@arq ¿seguís?");
		await page.keyboard.press("Enter");
		await page.waitForTimeout(1500);
		await snap(page, ti.project.name, "E4-send-502");
		await page.waitForTimeout(16000);
		await snap(page, ti.project.name, "E4b-502-after-polls");
	});

	test("E5 board 502", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		backend.enableTasks();
		await page.route(/\/api\/acp\/tasks/, (r) => r.fulfill({ status: 502, body: "" }));
		await app.login("alice", `#/projects/${HZ}/tasks`);
		await page.waitForTimeout(1500);
		await snap(page, ti.project.name, "E5-board-502");
	});

	test("E6 git 502 + files 502", async ({ app, page }, ti) => {
		await page.route(/\/git\/status|\/fs\/list/, (r) => r.fulfill({ status: 502, body: "" }));
		await app.login("alice");
		await app.openSession("my-project");
		await app.switchView("git");
		await page.waitForTimeout(800);
		await snap(page, ti.project.name, "E6-git-502");
		await app.switchView("files");
		await page.waitForTimeout(800);
		await snap(page, ti.project.name, "E6b-files-502");
	});

	test("E7 empty project", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		backend.projects.push({ projectId: uuid(9, "f"), ownerUserId: "u-alice", name: "Proyecto vacío", createdAt: at(0) });
		await app.login("alice", `#/projects/${uuid(9, "f")}`);
		await page.waitForTimeout(800);
		await snap(page, ti.project.name, "E7-empty-project");
		await page.goto(`/#/projects/${uuid(9, "f")}/tasks`);
		await page.waitForTimeout(800);
		await snap(page, ti.project.name, "E7b-empty-board");
	});

	test("E8 slow git", async ({ app, backend, page }, ti) => {
		backend.delays.gitStatus = 4000;
		backend.delays.gitLog = 4000;
		await app.login("alice");
		await app.openSession("my-project");
		await app.switchView("git");
		await page.waitForTimeout(600);
		await snap(page, ti.project.name, "E8-git-loading");
	});

	// ── Keyboard ───────────────────────────────────────────────────────
	test("K1 tab order on a topic", async ({ app, backend, page }, ti) => {
		test.skip(ti.project.name !== "desktop");
		topicSetup(backend);
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.ui}`);
		await expect(page.locator("#project-view .acp-post").first()).toBeVisible();
		await page.locator("body").click({ position: { x: 700, y: 400 } });
		const order: string[] = [];
		for (let i = 0; i < 45; i++) {
			await page.keyboard.press("Tab");
			order.push(
				await page.evaluate(() => {
					const e = document.activeElement as HTMLElement | null;
					if (!e) return "(none)";
					const cs = getComputedStyle(e);
					const ring = cs.outlineStyle !== "none" && Number.parseFloat(cs.outlineWidth) > 0 ? `ring ${cs.outlineWidth} ${cs.outlineColor}` : cs.boxShadow !== "none" ? "shadow" : "NO-RING";
					const name = (e.getAttribute("aria-label") || e.innerText || (e as HTMLInputElement).placeholder || "").trim().slice(0, 40).replace(/\s+/g, " ");
					const r = e.getBoundingClientRect();
					return `${e.tagName.toLowerCase()}${e.id ? `#${e.id}` : ""}.${(e.className || "").toString().split(" ")[0]} «${name}» [${ring}] @${Math.round(r.x)},${Math.round(r.y)}`;
				}),
			);
			if (i === 6 || i === 20) await snap(page, ti.project.name, `K1-focus-${i}`);
		}
		writeFileSync(`${OUT}/${ti.project.name}/K1-tab-order.txt`, order.join("\n"));
	});

	test("K2 keyboard: Escape and focus return in dialogs", async ({ app, page }, ti) => {
		test.skip(ti.project.name !== "desktop");
		await app.login("alice");
		const log: string[] = [];
		const active = () => page.evaluate(() => { const e = document.activeElement as HTMLElement; return `${e.tagName.toLowerCase()}#${e.id}.${(e.className || "").toString().split(" ")[0]}`; });
		await page.locator("#new-session-btn").focus();
		await page.keyboard.press("Enter");
		log.push(`new-session open → focus ${await active()}`);
		await page.keyboard.press("Escape");
		log.push(`new-session Esc → focus ${await active()}`);
		await page.locator("#user-menu-btn").focus();
		await page.keyboard.press("Enter");
		log.push(`user menu open → focus ${await active()}`);
		await page.keyboard.press("ArrowDown");
		log.push(`user menu ArrowDown → focus ${await active()}`);
		await page.keyboard.press("Escape");
		log.push(`user menu Esc → focus ${await active()}`);
		await page.locator("#inbox-btn").focus();
		await page.keyboard.press("Enter");
		log.push(`inbox open → focus ${await active()}`);
		await page.keyboard.press("Escape");
		log.push(`inbox Esc → focus ${await active()}`);
		writeFileSync(`${OUT}/${ti.project.name}/K2-dialog-focus.txt`, log.join("\n"));
	});

	test("K3 screen-reader names of the main surfaces", async ({ app, backend, page }, ti) => {
		test.skip(ti.project.name !== "desktop");
		topicSetup(backend);
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.ui}`);
		await expect(page.locator("#project-view .acp-post").first()).toBeVisible();
		const tree = await page.locator("body").ariaSnapshot();
		writeFileSync(`${OUT}/${ti.project.name}/K3-aria-topic.yml`, tree);
		await page.goto(`/#/projects/${HZ}/tasks`);
		await page.waitForTimeout(800);
		writeFileSync(`${OUT}/${ti.project.name}/K3b-aria-board.yml`, await page.locator("main").ariaSnapshot());
	});

	// ── Mobile native ──────────────────────────────────────────────────
	test("M1 inputs and hover/tap on phone", async ({ app, backend, page }, ti) => {
		test.skip(ti.project.name !== "mobile");
		backend.enableConversations();
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.ui}`);
		const ta = page.locator("#project-view textarea").first();
		await ta.click();
		const res: Record<string, unknown> = {};
		res.composer = await ta.evaluate((e) => getComputedStyle(e).fontSize);
		res.tapHighlight = await page.evaluate(() => getComputedStyle(document.querySelector("button")!).getPropertyValue("-webkit-tap-highlight-color"));
		res.overscrollBody = await page.evaluate(() => getComputedStyle(document.body).overscrollBehaviorY + " / html " + getComputedStyle(document.documentElement).overscrollBehaviorY);
		// Sticky hover: tap a rail row then read its background.
		await page.goto(`/#/projects/${HZ}`);
		await page.waitForTimeout(500);
		const row = page.locator(".rail-conv").nth(1);
		const before = await row.evaluate((e) => getComputedStyle(e).backgroundColor);
		await page.goto(`/#/projects/${HZ}`);
		res.railRowBg = before;
		writeFileSync(`${OUT}/${ti.project.name}/M1-native.json`, JSON.stringify(res, null, 1));
		await page.goto("/#/");
		await page.waitForTimeout(500);
		await page.click("#new-session-btn", { timeout: 5000 }).catch(() => {});
		await page.waitForTimeout(300);
		await snap(page, ti.project.name, "M1-new-session-inputs");
	});

	test("M2 scroll position kept topic ⇄ tools ⇄ back", async ({ app, backend, page }, ti) => {
		extreme(backend);
		await app.login("alice", `#/projects/${HZ}/c/${uuid(1, "a")}`);
		await expect(page.locator("#project-view .acp-post").first()).toBeVisible();
		const sc = page.locator("#project-view .acp-scroll, #project-view .acp-thread-scroll, #project-view .ps-thread").first();
		const scroller = await page.evaluate(() => {
			const all = [...document.querySelectorAll("#project-view *")].filter((e) => e.scrollHeight > e.clientHeight + 50 && /auto|scroll/.test(getComputedStyle(e).overflowY));
			return all.map((e) => `${e.tagName}.${(e.className || "").toString().split(" ")[0]}`);
		});
		void sc;
		const sel = `#project-view .${scroller[0]?.split(".")[1]}`;
		await page.locator(sel).evaluate((e) => e.scrollTo(0, e.scrollHeight / 3));
		const y0 = await page.locator(sel).evaluate((e) => e.scrollTop);
		await page.goto(`/#/projects/${HZ}/tasks`);
		await page.waitForTimeout(500);
		await page.goBack();
		await page.waitForTimeout(800);
		const y1 = await page.locator(sel).evaluate((e) => e.scrollTop).catch(() => -1);
		await page.goto(`/#/projects/${HZ}/c/${uuid(1, "a")}/tools/dev/~/files`);
		await page.waitForTimeout(500);
		await page.goBack();
		await page.waitForTimeout(800);
		const y2 = await page.locator(sel).evaluate((e) => e.scrollTop).catch(() => -1);
		writeFileSync(`${OUT}/${ti.project.name}/M2-scroll.json`, JSON.stringify({ scroller, y0, afterBoardBack: y1, afterToolsBack: y2 }, null, 1));
	});

	test("M3 drawer motion frames", async ({ app, page }, ti) => {
		test.skip(ti.project.name !== "mobile");
		await app.login("alice");
		await app.openSession("my-project");
		await page.click("#sidebar-toggle");
		const frames: string[] = [];
		for (let i = 0; i < 6; i++) {
			frames.push(await page.locator("#sidebar").evaluate((e) => getComputedStyle(e).transform));
			await page.waitForTimeout(40);
		}
		const dir = `${OUT}/${ti.project.name}`;
		writeFileSync(`${dir}/M3-drawer-frames.json`, JSON.stringify(frames, null, 1));
	});
});

function topicSetup(b: MockBackend) {
	b.enableConversations();
}

test("K4 focus rings, close-up", async ({ app, backend, page }, ti) => {
	test.skip(ti.project.name !== "desktop");
	backend.enableConversations();
	await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.ui}`);
	await expect(page.locator("#project-view .acp-post").first()).toBeVisible();
	const dir = `${OUT}/${ti.project.name}`;
	for (const [n, sel] of [
		["rs-check", "#project-view .acp-rs-check"],
		["acp-link", "#project-view .acp-link"],
		["sidebar-toggle", "#sidebar-toggle"],
		["pick-btn", "#project-view .acp-pick-btn"],
		["textarea", "#project-view textarea"],
	] as const) {
		const el = page.locator(sel).first();
		await page.keyboard.press("Escape");
		await el.focus();
		await page.keyboard.press("Shift+Tab");
		await page.keyboard.press("Tab");
		const box = await el.boundingBox();
		if (box)
			await page.screenshot({
				path: `${dir}/K4-focus-${n}.png`,
				clip: { x: Math.max(0, box.x - 40), y: Math.max(0, box.y - 20), width: Math.min(box.width + 80, 1280 - Math.max(0, box.x - 40)), height: box.height + 40 },
			});
	}
});
