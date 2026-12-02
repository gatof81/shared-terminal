// UX review capture (task #106) — NOT a test: renders the real screens on the
// e2e mock and writes screenshots + a computed-style census per scene.
// Run: copy to frontend/e2e/zz-ux-capture.spec.ts, then E2E_PORT=<port> npx playwright test zz-ux-capture (UX_OUT=dir, UX_TOAST=1 keeps toasts)
import { mkdirSync, writeFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import {
	CONV_IDS,
	type MockBackend,
	PROJECT_IDS,
	PROJECT_SESSION_IDS,
	SESSION_IDS,
} from "./mockBackend.js";

const OUT = process.env.UX_OUT ?? "/tmp/ux-review";
const HZ = PROJECT_IDS.hz;
const at = (sec: number) => new Date(Date.parse("2026-10-31T10:00:00Z") + sec * 1000).toISOString();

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
	const consult = backend.addAcpMessage({
		from_id: "arq",
		to_id: "dev",
		body: "¿El esquema de sesiones admite una por tema?",
		project_id: HZ,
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
			project_id: HZ,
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
		project_id: HZ,
		conversation_id: c,
		depth: 1,
		created_at: at(1400),
	});
	const cut = backend.addAcpMessage({
		to_id: "qa",
		body: "@qa medí también la variante sin shards.",
		project_id: HZ,
		conversation_id: c,
		state: "uncertain",
		note: "se reinició el runner de @qa",
		created_at: at(1500),
		finished_at: at(1550),
	});
	backend.addAcpMessage({
		from_id: "system",
		to_id: "qa",
		body: "Tu ejecución anterior se interrumpió: informá de solo lectura qué quedó hecho.",
		project_id: HZ,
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

/** Computed-style census of what is visible: tap targets, type, radii, colours. */
async function census(page: Page) {
	return page.evaluate(() => {
		const vis = (e: Element) => {
			const r = e.getBoundingClientRect();
			if (r.width === 0 || r.height === 0) return null;
			if (r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) return null;
			const cs = getComputedStyle(e);
			if (cs.visibility === "hidden" || (e as HTMLElement).closest("[inert]")) return null;
			return r;
		};
		const label = (e: Element) => {
			const id = e.id ? `#${e.id}` : "";
			const cls = typeof e.className === "string" && e.className ? `.${e.className.trim().split(/\s+/).join(".")}` : "";
			const txt = (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 30);
			return `${e.tagName.toLowerCase()}${id}${cls} «${txt}»`;
		};
		const small: string[] = [];
		const radii: Record<string, string[]> = {};
		const btnHeights: Record<string, string[]> = {};
		for (const e of document.querySelectorAll(
			'button, a[href], [role="button"], [role="tab"], [role="menuitem"], input, select, textarea, summary',
		)) {
			const r = vis(e);
			if (!r) continue;
			const cs = getComputedStyle(e);
			if (Math.min(r.width, r.height) < 44 && (e as HTMLInputElement).type !== "hidden")
				small.push(`${Math.round(r.width)}×${Math.round(r.height)} ${label(e)}`);
			if (e.tagName === "BUTTON") {
				const k = cs.borderTopLeftRadius;
				(radii[k] ??= []).push(label(e));
				const h = `${Math.round(r.height)}`;
				(btnHeights[h] ??= []).push(label(e));
			}
		}
		const fonts: Record<string, number> = {};
		const colors: Record<string, number> = {};
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		const seen = new Set<Element>();
		while (walker.nextNode()) {
			const p = walker.currentNode.parentElement;
			if (!p || seen.has(p) || !walker.currentNode.textContent?.trim()) continue;
			seen.add(p);
			if (!vis(p)) continue;
			const cs = getComputedStyle(p);
			const f = `${cs.fontSize}/${cs.fontWeight}`;
			fonts[f] = (fonts[f] ?? 0) + 1;
			colors[cs.color] = (colors[cs.color] ?? 0) + 1;
		}
		const overflowX = document.documentElement.scrollWidth > innerWidth;
		return { small, radii, btnHeights, fonts, colors, overflowX };
	});
}

async function snap(page: Page, project: string, name: string) {
	await page.waitForTimeout(350);
	const dir = `${OUT}/${project}`;
	mkdirSync(dir, { recursive: true });
	await page.screenshot({ path: `${dir}/${name}.png`, style: process.env.UX_TOAST ? "" : "#toast{display:none!important}" });
	writeFileSync(`${dir}/${name}.json`, JSON.stringify(await census(page), null, 1));
}

const withDetails = (backend: MockBackend) => {
	backend.enableConversations();
	backend.enableTasks();
	backend.enableWorks();
	backend.enableTaskDetails();
};

test.describe("ux capture", () => {
	test.describe.configure({ mode: "parallel" });

	test("01 login", async ({ page }, ti) => {
		await page.goto("/");
		await expect(page.locator("#auth-view")).toBeVisible();
		await snap(page, ti.project.name, "01-login");
	});

	test("02 home + sidebar", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		await app.login("alice");
		await snap(page, ti.project.name, "02-home");
		if (app.mobile) {
			await page.locator("#session-list").evaluate((e) => e.scrollTo(0, 9999));
			await snap(page, ti.project.name, "02b-home-scrolled");
		}
	});

	test("03 drawer over a session", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		await app.login("alice");
		await app.openSession("my-project");
		await app.expectTerminalReady();
		await snap(page, ti.project.name, "03-terminal");
		if (app.mobile) {
			await app.openSidebar();
			await snap(page, ti.project.name, "03b-drawer");
		}
	});

	test("04 project rail", async ({ app, backend, page }, ti) => {
		withDetails(backend);
		await app.login("alice", `#/projects/${HZ}`);
		await expect(page.locator(".rail-body .rail-agent").first()).toBeVisible();
		await snap(page, ti.project.name, "04-project-rail");
		if (app.mobile) {
			await page.locator(".rail-scroll").evaluate((e) => e.scrollTo(0, 9999));
			await snap(page, ti.project.name, "04b-project-rail-bottom");
		}
	});

	test("05 topic states + composer", async ({ app, backend, page }, ti) => {
		topicStates(backend);
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`);
		await expect(page.locator("#project-view .acp-post .acp-rs")).toHaveCount(4);
		await snap(page, ti.project.name, "05-topic");
		const ta = page.locator("#project-view textarea").first();
		await ta.click();
		await ta.fill("@dev revisá el callback de OAuth y decime si el test de integración cubre el caso de token expirado");
		await snap(page, ti.project.name, "05b-topic-typing");
		if (app.mobile) {
			// Keyboard open, approximated: the layout viewport shrunk to what an
			// iPhone leaves above the keyboard (Chromium; not Safari's visualViewport).
			await page.setViewportSize({ width: 390, height: 470 });
			await snap(page, ti.project.name, "05c-topic-keyboard-sim");
		}
	});

	test("06 topic with tasks chip + goal pill", async ({ app, backend, page }, ti) => {
		withDetails(backend);
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`);
		await expect(page.locator(".acp-task-chip").first()).toBeVisible();
		await snap(page, ti.project.name, "06-topic-tasks");
	});

	test("07 new topic", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${HZ}`);
		const btn = page.getByRole("button", { name: /Nueva conversación|Nuevo tema|^\+$/ }).first();
		if (await btn.isVisible().catch(() => false)) {
			await btn.click();
			await snap(page, ti.project.name, "07-new-topic");
		}
	});

	test("08 Pendientes", async ({ app, backend, page }, ti) => {
		topicStates(backend);
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`);
		await page.locator("#inbox-btn").click();
		await expect(page.locator(".acp-inbox-card .acp-ib-item").first()).toBeVisible();
		await snap(page, ti.project.name, "08-inbox");
	});

	test("09 review interruption", async ({ app, backend, page }, ti) => {
		topicStates(backend);
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`);
		await page.getByRole("button", { name: "Revisar interrupción" }).click();
		await expect(page.locator(".acp-review-card")).toBeVisible();
		await snap(page, ti.project.name, "09-review");
	});

	test("10 board + detail + menu", async ({ app, backend, page }, ti) => {
		withDetails(backend);
		await app.login("alice", `#/projects/${HZ}/tasks`);
		await expect(page.locator(".tb-card").first()).toBeVisible();
		await snap(page, ti.project.name, "10-board");
		await page.getByRole("button", { name: /^Acciones de #21/ }).click();
		await snap(page, ti.project.name, "10b-board-menu");
		await page.keyboard.press("Escape");
		await page.goto(`/#/projects/${HZ}/tasks/21`);
		await expect(page.locator(".tb-history li").first()).toBeVisible();
		await snap(page, ti.project.name, "10c-task-detail");
		await page.goto(`/#/projects/${HZ}/tasks/30`);
		await expect(page.locator(".tb-child").first()).toBeVisible();
		await snap(page, ti.project.name, "10d-goal-detail");
	});

	test("11 tools", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		backend.enableWorks();
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.ci}/tools/dev/~/terminal`);
		await app.expectTerminalReady();
		await snap(page, ti.project.name, "11-tools-terminal");
		await page.goto(`/#/projects/${HZ}/c/${CONV_IDS.ci}/tools/dev/ci-cache/git`);
		await expect(page.locator("#git-list")).toContainText("ci.yml");
		await snap(page, ti.project.name, "11b-tools-git");
		await page.locator("#git-list .git-row", { hasText: "ci.yml" }).click();
		await snap(page, ti.project.name, "11c-tools-git-diff");
		await page.goto(`/#/projects/${HZ}/c/${CONV_IDS.ci}/tools/dev/~/files`);
		await snap(page, ti.project.name, "11d-tools-files");
	});

	test("12 session files + git", async ({ app, page }, ti) => {
		await app.login("alice");
		await app.openSession("my-project");
		await app.switchView("files");
		await snap(page, ti.project.name, "12-files");
		await page.locator("#files-tree .files-row", { hasText: "README.md" }).click();
		await expect(page.locator("#files-preview")).toContainText("sample workspace");
		await snap(page, ti.project.name, "12b-files-preview");
		await app.switchView("git");
		await snap(page, ti.project.name, "12c-git");
		await page.locator("#git-list .git-row", { hasText: "auth.ts" }).click();
		await snap(page, ti.project.name, "12d-git-diff");
	});

	test("13 stopped session", async ({ app, page }, ti) => {
		await app.login("alice");
		await app.openSession("docs");
		await app.switchView("terminal");
		await snap(page, ti.project.name, "13-terminal-stopped");
	});

	test("14 session menu", async ({ app, page }, ti) => {
		await app.login("alice", `#/sessions/${PROJECT_SESSION_IDS.scratch}`);
		await page.locator("#session-menu-btn").click();
		await snap(page, ti.project.name, "14-session-menu");
	});

	test("15 agent settings", async ({ app, backend, page }, ti) => {
		const solo = backend.acpAgents.find((a) => a.name === "solo")!;
		solo.projectId = HZ;
		await app.login("alice", `#/sessions/${PROJECT_SESSION_IDS.scratch}`);
		await app.openAgentSettings();
		await expect(page.locator(".acp-settings-dialog")).toBeVisible();
		await snap(page, ti.project.name, "15-agent-settings");
	});

	test("16 new session form", async ({ app, page }, ti) => {
		await app.login("alice");
		await app.openSidebar();
		await page.click("#new-session-btn");
		await expect(page.locator("#new-session-modal")).toHaveClass(/open/);
		await snap(page, ti.project.name, "16-new-session");
		const body = page.locator("#new-session-modal .modal-body, #new-session-modal form").first();
		await body.evaluate((e) => e.scrollTo(0, 99999)).catch(() => {});
		await snap(page, ti.project.name, "16b-new-session-bottom");
	});

	test("17 user menu", async ({ app, page }, ti) => {
		await app.login("admin");
		await app.openUserMenu();
		await snap(page, ti.project.name, "17-user-menu");
	});

	test("18 admin", async ({ app, page }, ti) => {
		await app.login("admin");
		await app.appMenu("admin");
		await expect(page.locator("#admin-modal")).toHaveClass(/open/);
		await page.waitForTimeout(500);
		await snap(page, ti.project.name, "18-admin");
	});

	test("19 templates + invites", async ({ app, page }, ti) => {
		await app.login("admin");
		await app.appMenu("templates");
		await page.waitForTimeout(400);
		await snap(page, ti.project.name, "19-templates");
		await page.keyboard.press("Escape");
		await app.appMenu("invites");
		await page.waitForTimeout(400);
		await snap(page, ti.project.name, "19b-invites");
	});

	test("20 archive", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		backend.enableArchive();
		await app.login("alice", `#/projects/${HZ}/archive/@arq`);
		await expect(page.locator(".ps-readonly")).toBeVisible();
		await snap(page, ti.project.name, "20-archive-thread");
	});

	test("21 project settings (rail foot)", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${HZ}`);
		const b = page.locator(".rail-foot-btn");
		if (await b.isVisible()) {
			await b.click();
			await snap(page, ti.project.name, "21-rail-ajustes");
		}
	});

	test("22 agent row menu", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		await app.login("alice", `#/projects/${HZ}`);
		const m = page.locator(".rail-agent").first().locator("xpath=..").locator("button").last();
		await m.click().catch(() => {});
		await snap(page, ti.project.name, "22-agent-menu");
	});

	test("23 empty project", async ({ app, backend, page }, ti) => {
		backend.enableConversations();
		await app.login("alice");
		await app.openSidebar();
		const add = page.locator('[aria-label*="Nuevo proyecto"], .ssection-add').first();
		if (await add.isVisible().catch(() => false)) {
			await add.click();
			await snap(page, ti.project.name, "23-new-project");
		}
	});

	test("24 wide 1600", async ({ app, backend, page }, ti) => {
		test.skip(ti.project.name !== "desktop");
		topicStates(backend);
		await page.setViewportSize({ width: 1600, height: 900 });
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`);
		await expect(page.locator("#project-view .acp-post").first()).toBeVisible();
		await snap(page, ti.project.name, "24-topic-1600");
		await page.goto(`/#/sessions/${SESSION_IDS.running}`);
		await snap(page, ti.project.name, "24b-terminal-1600");
	});

	test("25 small phone 360", async ({ app, backend, page }, ti) => {
		test.skip(ti.project.name !== "mobile");
		topicStates(backend);
		await page.setViewportSize({ width: 360, height: 640 });
		await app.login("alice", `#/projects/${HZ}/c/${CONV_IDS.backend}`);
		await snap(page, ti.project.name, "25-topic-360");
		await page.goto(`/#/sessions/${SESSION_IDS.running}`);
		await page.waitForTimeout(500);
		await snap(page, ti.project.name, "25b-terminal-360");
	});
});
