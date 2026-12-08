// Capturas del estudio «dirección minimalista» (pedido del owner #5843).
// No es parte de la suite: corre solo con MINIMAL_CAPTURE=1.
import { mkdirSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
	CONV_IDS,
	type MockBackend,
	PROJECT_IDS,
	PROJECT_SESSION_IDS,
	USERS,
} from "./mockBackend.js";

test.skip(!process.env.MINIMAL_CAPTURE, "capturas del estudio, fuera de la suite");
const DIR = process.env.MINIMAL_DIR ?? "main";
const OUT = `/tmp/md/shots/${DIR}`;
mkdirSync(OUT, { recursive: true });
const HZ = PROJECT_IDS.hz;

const at = (sec: number) => new Date(Date.parse("2026-10-31T10:00:00Z") + sec * 1000).toISOString();

/**
 * «Mejoras del backend» with what a topic shows (3B F2): a post to the
 * whole team with one row per recipient in three states, a consult whose
 * answer came late (nested, and only referred to at the end), and an
 * interrupted message; @qa joins the project for a team of three.
 */
function topicStates(backend: MockBackend): void {
	backend.enableConversations();
	const dev = backend.acpAgents.find((a) => a.name === "dev")!;
	backend.acpAgents.push({
		...dev,
		name: "qa",
		sessionId: PROJECT_SESSION_IDS.designer,
		running: [],
		pending: 0,
		runningIn: [],
		queue: [],
	});
	const c = CONV_IDS.backend;
	const hz = PROJECT_IDS.hz;
	const consult = backend.addAcpMessage({
		from_id: "arq",
		to_id: "dev",
		body: "¿El esquema de sesiones admite una por tema?",
		project_id: hz,
		conversation_id: c,
		depth: 1,
		state: "done",
		result_text: "Sí: la clave pasa a ser (agente, tema); los trabajos no cambian.",
		created_at: at(1000),
		finished_at: at(1400),
	});
	for (const [to, state, result] of [
		["arq", "running", null],
		["dev", "pending", null],
		["qa", "done", "Corrí la suite 3 veces: verde."],
	] as const)
		backend.addAcpMessage({
			to_id: to,
			body: "Mañana reviso el prototipo con ustedes: anoten acá lo que los bloquea.",
			client_id: "team-post",
			team: 1,
			project_id: hz,
			conversation_id: c,
			state,
			result_text: result,
			created_at: at(1100),
			finished_at: result ? at(1300) : null,
		});
	backend.addAcpMessage({
		from_id: "dev",
		to_id: "arq",
		kind: "reply",
		reply_to: consult.id,
		body: "Sí: la clave pasa a ser (agente, tema); los trabajos no cambian.",
		project_id: hz,
		conversation_id: c,
		depth: 1,
		created_at: at(1400),
	});
	const cut = backend.addAcpMessage({
		to_id: "qa",
		body: "@qa medí también la variante sin shards.",
		project_id: hz,
		conversation_id: c,
		state: "uncertain",
		note: "se reinició el runner de @qa",
		created_at: at(1500),
		finished_at: at(1550),
	});
	// What the review shows besides the cut: its last activity and the report.
	backend.acpActivity = {
		qa: [
			{
				seq: 1,
				at: at(1540),
				messageId: cut.id,
				kind: "tool",
				toolCallId: "t1",
				title: "Bash",
				detail: "npm run test:e2e -- --shard=1/1",
				status: "in_progress",
			},
		],
	};
	backend.addAcpMessage({
		from_id: "system",
		to_id: "qa",
		body: "Tu ejecución anterior se interrumpió: informá de solo lectura qué quedó hecho.",
		project_id: hz,
		conversation_id: c,
		recovery_of: cut.id,
		state: "done",
		result_text: "Llegué a lanzar 1 corrida sin shards; no hice commits ni cambié archivos.",
		created_at: at(1560),
		finished_at: at(1580),
	});
	const conv = backend.acpConversations.find((x) => x.id === c)!;
	conv.readAt = at(1799);
	conv.recipients = { team: true };
}


async function shot(page: Page, name: string, mobile: boolean, full = false) {
	await page.addStyleTag({ content: ".toast-container,#toast-container{display:none!important}" }).catch(() => {});
	await page.waitForTimeout(400);
	await page.screenshot({ path: `${OUT}/${mobile ? "m" : "d"}-${name}.png`, fullPage: full });
}

/** Contrast of what is drawn: every visible text node's colour on its painted background, and borders. */
async function measure(page: Page, name: string, mobile: boolean) {
	const r = await page.evaluate(() => {
		const lum = (c: number[]) => {
			const f = (v: number) => {
				v /= 255;
				return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
			};
			return 0.2126 * f(c[0]!) + 0.7152 * f(c[1]!) + 0.0722 * f(c[2]!);
		};
		const parse = (s: string) => {
			const m = s.match(/[\d.]+/g);
			if (!m) return null;
			const n = m.map(Number);
			return [n[0]!, n[1]!, n[2]!, n.length > 3 ? n[3]! : 1];
		};
		const blend = (fg: number[], bg: number[]) => {
			const a = fg[3]!;
			return [0, 1, 2].map((i) => fg[i]! * a + bg[i]! * (1 - a));
		};
		const bgOf = (el: Element | null): number[] => {
			const stack: number[][] = [];
			for (let e = el; e; e = e.parentElement) {
				const c = parse(getComputedStyle(e).backgroundColor);
				if (c && c[3]! > 0) {
					stack.push(c);
					if (c[3] === 1) break;
				}
			}
			let base = [13, 17, 23];
			for (let i = stack.length - 1; i >= 0; i--) base = blend(stack[i]!, base);
			return base;
		};
		const ratio = (a: number[], b: number[]) => {
			const x = lum(a), y = lum(b);
			return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
		};
		const texts: Record<string, { n: number; min: number; px: number; ex: string }> = {};
		let smallest = 99;
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		for (let t = walker.nextNode(); t; t = walker.nextNode()) {
			const el = t.parentElement;
			if (!el || !t.textContent?.trim()) continue;
			const rect = el.getBoundingClientRect();
			if (!rect.width || rect.bottom < 0 || rect.top > innerHeight) continue;
			const cs = getComputedStyle(el);
			if (cs.visibility === "hidden" || Number(cs.opacity) === 0 || el.closest("[inert],.xterm")) continue;
			const fg = parse(cs.color);
			if (!fg) continue;
			const bg = bgOf(el);
			const rr = ratio(blend(fg, bg), bg);
			const px = Number.parseFloat(cs.fontSize);
			smallest = Math.min(smallest, px);
			const key = cs.color;
			const e = texts[key] ?? { n: 0, min: 99, px: 99, ex: "" };
			if (rr < e.min) e.ex = `${el.tagName}.${el.className}`.slice(0, 50) + " «" + (t.textContent ?? "").trim().slice(0, 20) + "»";
			e.n++;
			e.min = Math.min(e.min, rr);
			e.px = Math.min(e.px, px);
			texts[key] = e;
		}
		const borders: Record<string, number> = {};
		for (const el of document.querySelectorAll<HTMLElement>("body *")) {
			const cs = getComputedStyle(el);
			const w = Number.parseFloat(cs.borderTopWidth) || Number.parseFloat(cs.borderBottomWidth) || Number.parseFloat(cs.borderLeftWidth);
			if (!w || cs.borderTopStyle === "none" && cs.borderBottomStyle === "none" && cs.borderLeftStyle === "none") continue;
			const rect = el.getBoundingClientRect();
			if (!rect.width || rect.bottom < 0 || rect.top > innerHeight || el.closest("[inert]")) continue;
			const col = cs.borderTopWidth !== "0px" ? cs.borderTopColor : cs.borderBottomWidth !== "0px" ? cs.borderBottomColor : cs.borderLeftColor;
			const fg = parse(col);
			if (!fg || fg[3] === 0) continue;
			const bg = bgOf(el.parentElement);
			const rr = ratio(blend(fg, bg), bg);
			borders[col] = Math.min(borders[col] ?? 99, rr);
		}
		const lowText = Object.entries(texts).filter(([, v]) => v.min < 4.5).map(([k, v]) => `${k} ${v.min.toFixed(2)}:1 x${v.n} ${v.px}px ${v.ex}`);
		return { smallest, lowText, borders: Object.entries(borders).map(([k, v]) => `${k} ${v.toFixed(2)}`) };
	});
	writeFileSync(`${OUT}/${mobile ? "m" : "d"}-${name}.json`, JSON.stringify(r, null, 1));
}

async function snap(page: Page, name: string, mobile: boolean, full = false) {
	await shot(page, name, mobile, full);
	await measure(page, name, mobile);
}

test.beforeEach(async ({ page }) => {
	if (process.env.MINIMAL_XL)
		await page.addInitScript(() => localStorage.setItem("st:text-size", "xlarge"));
});

test.describe("key", () => {
	test("resumen", async ({ app, page }) => {
		USERS.alice!.isAdmin = true;
		try {
			await app.login("alice");
			if (app.mobile) {
				await snap(page, "01-inicio", true);
				await page.locator("#session-list a.overview-row").click();
			}
			await expect(page.locator(".ov-facts")).toBeVisible();
			await snap(page, "02-resumen", app.mobile);
		} finally {
			USERS.alice!.isAdmin = false;
		}
	});
	test("tema", async ({ app, backend, page }) => {
		topicStates(backend);
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`);
		await expect(page.locator("#project-view .acp-post .acp-rs")).toHaveCount(4);
		await page.locator("#project-view .acp-chat-input").blur();
		await snap(page, "03-tema", app.mobile);
		if (app.mobile) {
			await page.goto(`/#/projects/${HZ}`);
			await expect(page.locator(".rail-body .rail-agent").first()).toBeVisible();
			await snap(page, "04-rail", true);
		}
	});
	test("tablero", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		await app.login("alice", `#/projects/${HZ}/tasks`);
		await expect(page.locator(".tb-card").first()).toBeVisible();
		await snap(page, "05-tablero", app.mobile);
	});
	test("detalle", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		backend.enableWorks();
		backend.enableTaskDetails();
		await app.login("alice", `#/projects/${HZ}/tasks/21`);
		await expect(page.locator(".tb-history li")).toHaveCount(5);
		await snap(page, "06-detalle", app.mobile);
	});
});

test.describe("key2", () => {
	test("menu", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableTasks();
		backend.enableWorks();
		backend.enableTaskDetails();
		await app.login("alice", `#/projects/${HZ}/tasks`);
		await page.getByRole("button", { name: /^Acciones de #21/ }).click();
		await expect(page.locator(".action-menu")).toBeVisible();
		await snap(page, "07-menu", app.mobile);
	});
	test("dialogo", async ({ app, backend, page }) => {
		topicStates(backend);
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`);
		await page.locator("#inbox-btn").click();
		await expect(page.locator(".acp-inbox-card .acp-ib-item")).toHaveCount(1);
		await snap(page, "08-pendientes", app.mobile);
		await page.keyboard.press("Escape");
		await app.login("alice");
		await app.openSidebar();
		await page.click("#new-session-btn");
		await expect(page.locator("#new-session-modal")).toHaveClass(/open/);
		await snap(page, "09-sesion-nueva", app.mobile);
	});
	test("ajustes", async ({ app, backend, page }) => {
		backend.projectSecrets.set(HZ, [
			{ name: "API_TOKEN", createdAt: "2026-10-30T10:00:00Z", updatedAt: "2026-10-31T10:00:00Z" },
			{ name: "DB_PASSWORD", createdAt: "2026-10-30T10:00:00Z", updatedAt: "2026-10-30T10:00:00Z" },
		]);
		await app.login("alice", `#/projects/${HZ}/settings`);
		await expect(page.locator(".pset-row")).toHaveCount(2);
		await snap(page, "10-ajustes", app.mobile);
	});
});

test.describe("audit", () => {
	test.skip(!process.env.MINIMAL_AUDIT, "solo la pasada");
	test("busqueda y guardados", async ({ app, backend, page }) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.ci}`);
		await page.getByRole("button", { name: /^Buscar \((Ctrl\+K|⌘K)\)$/ }).click();
		const d = page.getByRole("dialog");
		await d.getByRole("combobox").or(d.getByRole("searchbox")).or(d.locator("input")).first().fill("CI");
		await page.waitForTimeout(600);
		await snap(page, "10-busqueda", app.mobile);
		await page.keyboard.press("Escape");
		backend.savedMessages.set(987654, "2026-11-01T00:00:00Z");
		await page.goto(`/#/projects/${HZ}/saved`);
		await page.waitForTimeout(800);
		await snap(page, "11-guardados", app.mobile);
	});
	test("admin", async ({ app, page }) => {
		USERS.alice!.isAdmin = true;
		try {
			await app.login("alice");
			await app.appMenu("admin");
			await expect(page.locator("#admin-modal")).toHaveClass(/open/);
			await page.waitForTimeout(600);
			await snap(page, "12-admin", app.mobile);
		} finally {
			USERS.alice!.isAdmin = false;
		}
	});
	test("ajustes agente", async ({ app, backend, page }) => {
		backend.enableAcp();
		await app.login("alice", `#/sessions/${PROJECT_SESSION_IDS.architect}`);
		await app.openAgentSettings();
		await page.waitForTimeout(500);
		await snap(page, "13-ajustes-agente", app.mobile);
	});
	test("files", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableWorks();
		await app.login("alice", `#/projects/${HZ}/tools/dev/~/files/README.md`);
		await page.waitForTimeout(1200);
		await snap(page, "14-files", app.mobile);
	});
	test("metricas", async ({ app, page }) => {
		await app.login("alice", "#/metrics?period=7d");
		await page.waitForTimeout(800);
		await snap(page, "15-metricas", app.mobile);
	});
	test("biblioteca", async ({ app, backend, page }) => {
		backend.enableConversations();
		backend.enableShared();
		await app.login("alice", `#/projects/${HZ}/shared`);
		await page.waitForTimeout(800);
		await snap(page, "16-biblioteca", app.mobile);
	});
	test("pendientes", async ({ app, backend, page }) => {
		topicStates(backend);
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`);
		await page.locator("#inbox-btn").click();
		await page.waitForTimeout(500);
		await snap(page, "17-pendientes", app.mobile);
	});
});
