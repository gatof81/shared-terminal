// Métricas de los agentes (#148, r4-design §3): a page read on demand, the
// period and the project in the address, «sin dato» never 0, «pocos datos»
// under five messages, tokens with «en X de Y», by model only with two or more.

import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { type MockBackend, PROJECT_IDS } from "./mockBackend.js";

const WEB = PROJECT_IDS.web;
const SHOTS = process.env.ACP_SHOTS;

const reads = (backend: MockBackend) =>
	backend.requests.filter((r) => r.method === "GET" && r.path.startsWith("/acp/metrics"));

/** The agent's row (a table row wide, a card on a phone). */
const agentRow = (page: Page, mobile: boolean, name: string) =>
	page.locator(mobile ? ".mx-card" : ".mx-table tbody tr:not(.mx-models-row)", {
		has: page.locator(".mx-agent", { hasText: new RegExp(`^@${name}$`) }),
	});

test.describe("Métricas", () => {
	test("from Resumen, filtered by project; the numbers' rules", async ({
		app,
		backend,
		page,
	}, info) => {
		await app.login("alice");
		if (app.mobile) await page.locator("#session-list a.overview-row").click();
		await page.locator(`.ov-group[data-project-id="${WEB}"] a`, { hasText: "Métricas ›" }).click();
		await expect(page).toHaveURL(new RegExp(`#/metrics\\?period=7d&project=${WEB}$`));
		await expect(page.locator("#metrics-view .mx-page")).toBeVisible();
		await expect(page.locator(".mx-project")).toHaveValue(WEB);
		await expect(page.locator(".mx-seg [aria-pressed=true]")).toHaveText("7 días");
		const q = new URL(`http://x${reads(backend).at(-1)!.path}`).searchParams;
		expect(q.get("window")).toBe("7d");
		expect(q.get("project")).toBe(WEB);
		expect(q.get("tz")).toBe("0");
		const arq = agentRow(page, app.mobile, "arq");
		await expect(arq).toContainText("186");
		await expect(arq).toContainText("hasta 1 a la vez");
		await expect(arq).toContainText("2 interrumpidos");
		await expect(arq).toContainText("8,2 M · 410 k");
		await expect(arq).toContainText("en 180 de 186 mensajes");
		const dev = agentRow(page, app.mobile, "dev");
		await expect(dev).toContainText("pocos datos");
		// No usage: «sin dato», never 0 tokens.
		await expect(dev).toContainText("sin dato");
		await expect(dev).toContainText("el adaptador no lo informó");
		// Agents of another project are not here.
		await expect(agentRow(page, app.mobile, "solo")).toHaveCount(0);
		// The chart, one bar per day.
		// Every day the rolling window touches: 8, the first and last partial,
		// with the scale and a summary for a screen reader.
		await expect(page.locator(".mx-day")).toHaveCount(8);
		await expect(page.locator(".mx-days-scale")).toHaveText(/^hasta \d+ por día$/);
		await expect(page.locator(".mx-days-bars")).toHaveAttribute(
			"aria-label",
			/^Mensajes terminados por día, del 24 oct \(desde 10:30\) al 31 oct \(hasta 10:30\): entre \d+ y \d+ por día, \d+ con error$/,
		);
		await expect(page.locator(".mx-day").last()).toHaveAttribute(
			"title",
			/^31 oct \(hasta 10:30\): \d+ terminados/,
		);
		await expect(page.locator(".mx-note")).toContainText("No es el límite de tu suscripción");
		if (SHOTS)
			await page.screenshot({ path: `${SHOTS}/${info.project.name}-metrics.png`, fullPage: true });
		// By model: two models ⇒ the button; it opens a line per model, by input.
		const toggle = arq.locator(".mx-models-btn");
		await expect(toggle).toHaveAttribute("aria-expanded", "false");
		await expect(dev.locator(".mx-models-btn")).toHaveCount(0);
		await toggle.click();
		await expect(page.locator(".mx-models-btn")).toHaveAttribute("aria-expanded", "true");
		await expect(page.locator(".mx-models li")).toHaveText([
			/^claude-sonnet-5-5 entrada 6,1\sM · salida 300\sk · caché 50\sM leída · 2\sM escrita$/,
			/^claude-haiku-4-5 entrada 2,1\sM · salida sin dato · caché sin dato$/,
		]);
		if (SHOTS)
			await page.screenshot({
				path: `${SHOTS}/${info.project.name}-metrics-models.png`,
				fullPage: true,
			});
	});

	test("the period is in the address; nothing in 24 h says so, with the way to 7 days", async ({
		app,
		backend,
		page,
	}) => {
		await app.login("alice", "#/metrics?period=24h");
		await expect(page.locator(".mx-empty")).toHaveText(
			"Ningún mensaje terminó en las últimas 24 h. Ver 7 días",
		);
		// Every agent with its zeros (its absence is a fact); no chart with 24 h.
		await expect(agentRow(page, app.mobile, "solo")).toContainText("0");
		await expect(page.locator(".mx-day")).toHaveCount(0);
		const n = reads(backend).length;
		// A change of period: what was there stays dimmed while it is read.
		backend.metricsDelayMs = 800;
		await page.locator(".mx-empty a").click();
		await expect(page).toHaveURL(/#\/metrics\?period=7d$/);
		await expect(page.locator(".mx-range")).toHaveText("Leyendo 7 días…");
		await expect(page.locator(".mx-body")).toHaveClass(/is-stale/);
		await expect(page.locator(".mx-body")).not.toHaveClass(/is-stale/);
		await expect(page.locator(".mx-range")).toContainText("Mensajes terminados del ");
		expect(reads(backend).length).toBe(n + 1);
		// In place: Back leaves the page, it does not walk the periods.
		await page.goBack();
		await expect(page.locator("#metrics-view")).toBeHidden();
	});

	test("a failed first read: the one error with «Reintentar»; a failed change keeps the data", async ({
		app,
		backend,
		page,
	}) => {
		await page.route(/\/api\/acp\/metrics/, (r) => r.fulfill({ status: 502, body: "{}" }));
		await app.login("alice", "#/metrics?period=7d");
		await expect(page.locator(".mx-body")).toContainText("No se pudieron calcular las métricas.");
		await page.unroute(/\/api\/acp\/metrics/);
		await page.locator(".mx-body").getByRole("button", { name: "Reintentar" }).click();
		await expect(agentRow(page, app.mobile, "arq")).toContainText("186");
		await page.route(/\/api\/acp\/metrics/, (r) => r.fulfill({ status: 502, body: "{}" }));
		await page.locator(".mx-seg button", { hasText: "30 días" }).click();
		await expect(page.locator(".mx-range")).toContainText("Sin actualizar");
		await expect(agentRow(page, app.mobile, "arq")).toContainText("186");
		await expect(page.locator(".mx-body")).toHaveClass(/is-stale/);
		void backend;
	});

	test("a larger text size on a desktop turns the table into cards; each bar has its day under it", async ({
		app,
		page,
	}) => {
		test.skip(app.mobile, "the wide screen's cut");
		await app.login("alice", "#/metrics?period=7d");
		await expect(page.locator(".mx-table")).toBeVisible();
		await expect(page.locator(".mx-sort-field")).toBeHidden();
		const ticks = page.locator(".mx-days-ticks > span");
		await expect(ticks).toHaveCount(await page.locator(".mx-day").count());
		await expect(ticks.first()).not.toHaveText("");
		// «Muy grande» (125 %): the same window, measured in rem, no longer fits.
		// Through the account menu: the same width, only the rem changes (st:text-size).
		await app.openUserMenu();
		await page.getByRole("menuitemradio", { name: "Muy grande" }).click();
		await app.escape();
		await expect(page.locator(".mx-cards")).toBeVisible();
		await expect(page.locator(".mx-table")).toHaveCount(0);
		await expect(page.locator(".mx-sort-field")).toBeVisible();
		await app.openUserMenu();
		await page.getByRole("menuitemradio", { name: "Normal" }).click();
		await app.escape();
		await expect(page.locator(".mx-table")).toBeVisible();
	});

	test("sorting by a header, with the keyboard", async ({ app, page }) => {
		test.skip(app.mobile, "the table's headers (a phone sorts with «Ordenar»)");
		await app.login("alice", "#/metrics?period=7d");
		await expect(page.locator(".mx-table tbody .mx-agent")).toHaveText(["@arq", "@dev", "@solo"]);
		await expect(page.locator("th", { hasText: "Terminados" })).toHaveAttribute(
			"aria-sort",
			"descending",
		);
		await page.locator(".mx-sort-btn", { hasText: "Agente" }).focus();
		await page.keyboard.press("Enter");
		await expect(page.locator("th", { hasText: "Agente" })).toHaveAttribute(
			"aria-sort",
			"ascending",
		);
		await expect(page.locator(".mx-sort-btn", { hasText: "Agente" })).toBeFocused();
		await page.keyboard.press("Enter");
		await expect(page.locator(".mx-table tbody .mx-agent")).toHaveText(["@solo", "@dev", "@arq"]);
	});

	test("the rail's project menu leads here too", async ({ app, page }) => {
		await app.login("alice", `#/projects/${WEB}`);
		await page.locator(app.mobile ? "#header-project .rail-project" : ".rail-project").click();
		await page.getByRole("menuitem", { name: "Métricas de los agentes" }).click();
		await expect(page).toHaveURL(new RegExp(`#/metrics\\?period=7d&project=${WEB}$`));
		await expect(page.locator(".mx-page")).toBeVisible();
	});
});
