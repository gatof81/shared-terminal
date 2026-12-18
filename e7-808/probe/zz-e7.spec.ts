// Sonda descartable de la tarea #808 (7A·5): recorre Resumen, Métricas,
// Pendientes, Tablero y el detalle de una tarea sobre el mock del e2e y mide
// tamaño de letra y contraste del texto visible. No es un test del producto.
import fs from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { PROJECT_IDS } from "./mockBackend.js";

const HZ = PROJECT_IDS.hz;
const OUT = process.env.PROBE_OUT ?? "/tmp/st-tmp/e7-ux/shots";

async function scan(page: Page, root: string) {
	return page.evaluate((sel) => {
		const lum = (c: number[]) => {
			const f = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
			return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]);
		};
		const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).map(Number);
		const bgOf = (e: Element | null): number[] => {
			while (e) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length >= 3 && (c[3] ?? 1) > 0.5) return c; e = e.parentElement; }
			return [0, 0, 0];
		};
		const host = document.querySelector(sel) ?? document.body;
		const w = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
		const rows: Array<{ t: string; px: number; cr: number; w: string }> = [];
		while (w.nextNode()) {
			const n = w.currentNode as Text; const t = (n.textContent ?? "").trim(); if (!t) continue;
			const e = n.parentElement!; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e);
			if (!r.width || !r.height || cs.visibility === "hidden" || e.closest("[hidden],[inert],.xterm")) continue;
			const fg = rgb(cs.color); const bg = bgOf(e); const a = fg[3] ?? 1;
			const mix = fg.slice(0, 3).map((v, i) => v * a + bg[i] * (1 - a) * Number(cs.opacity));
			const L1 = lum(mix), L2 = lum(bg);
			rows.push({ t: t.slice(0, 50), px: Number.parseFloat(cs.fontSize), cr: (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05), w: cs.fontWeight });
		}
		const px = rows.map((r) => r.px);
		const sizes: Record<string, number> = {};
		for (const p of px) sizes[p.toFixed(1)] = (sizes[p.toFixed(1)] ?? 0) + 1;
		return { n: rows.length, minPx: Math.min(...px), sizes, lowContrast: rows.filter((r) => r.cr < 4.5), small: rows.filter((r) => r.px < 13).map((r) => `${r.px}px ${r.t}`), text: (host as HTMLElement).innerText };
	}, root);
}

function seed(backend: import("./mockBackend.js").MockBackend) {
	backend.enableConversations();
	backend.enableTaskTree();
	backend.enableTaskDetails();
	backend.enableWaits();
	backend.enableDeliveries();
	backend.enableContinuity();
	const asking = backend.addAcpMessage({ to_id: "arq", body: "@arq elegí el proveedor", project_id: HZ, state: "running" });
	backend.acpQuestions = [{ id: 1, agent: "arq", message_id: asking.id, request: JSON.stringify({ message: "¿Aprobás el alcance de la Etapa?", requestedSchema: { type: "object", properties: { p: { type: "string", title: "Alcance", enum: ["Aprobar (Recomendado)", "Ajustar"] } }, required: ["p"] } }), state: "open", answer: null, created_at: "2026-10-31T10:29:30Z", answered_at: null, delivered_at: null, note: null }];
	backend.addAcpMessage({ to_id: "dev", body: "@dev corré los tests", project_id: HZ, state: "uncertain", note: "El runner se reinició." });
}

for (const size of ["normal", "xlarge"] as const) {
	test(`recorrido ${size}`, async ({ app, backend, page }, info) => {
		test.setTimeout(120_000);
		if (size !== "normal") await page.addInitScript((s) => localStorage.setItem("st:text-size", s), size);
		seed(backend);
		const tag = `${info.project.name}-${size}`;
		const res: Record<string, unknown> = {};
		const shot = async (name: string, root: string) => {
			await page.waitForTimeout(600);
			await page.screenshot({ path: `${OUT}/${tag}-${name}.png`, fullPage: false });
			const s = await scan(page, root);
			res[name] = s;
			fs.writeFileSync(`${OUT}/${tag}-${name}.txt`, s.text);
		};
		await app.login("alice", "#/overview");
		await expect(page.locator(".ov-title").first()).toBeVisible();
		await shot("resumen", "#overview-view");
		await page.goto(`/#/metrics?period=7d&project=${HZ}`);
		await expect(page.locator("#metrics-view .mx-page")).toBeVisible();
		await shot("metricas", "#metrics-view");
		await page.goto(`/#/projects/${HZ}/tasks`);
		await page.waitForTimeout(800);
		await shot("tablero", "#project-view");
		await page.goto(`/#/projects/${HZ}/tasks/21`);
		await page.waitForTimeout(800);
		await shot("tarea21", "body");
		await page.goto(`/#/projects/${HZ}`);
		await page.waitForTimeout(500);
		await page.locator("#inbox-btn").click();
		await expect(page.locator(".acp-inbox-card")).toBeVisible();
		await shot("pendientes", ".acp-inbox-card");
		const aria = await page.locator("#inbox-btn").getAttribute("aria-label");
		res.inboxAria = aria;
		fs.writeFileSync(`${OUT}/${tag}.json`, JSON.stringify(res, (k, v) => (k === "text" ? undefined : v), 1));
	});
}
