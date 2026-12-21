// Sonda descartable de la tarea #862 (7A·12): el recorrido de un presupuesto
// agotado sobre el mock del e2e. No es un test del producto.
import fs from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { PROJECT_IDS } from "./mockBackend.js";

const HZ = PROJECT_IDS.hz;
const OUT = process.env.PROBE_OUT ?? "/tmp/st-tmp/e7-ux/b";

async function sizes(page: Page, sel: string) {
	return page.evaluate((s) => {
		const host = document.querySelector(s) ?? document.body;
		const w = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
		const out: Record<string, number> = {};
		const small: string[] = [];
		while (w.nextNode()) {
			const n = w.currentNode as Text; const t = (n.textContent ?? "").trim(); if (!t) continue;
			const e = n.parentElement!; const r = e.getBoundingClientRect(); if (!r.width) continue;
			const px = Number.parseFloat(getComputedStyle(e).fontSize);
			out[px.toFixed(2)] = (out[px.toFixed(2)] ?? 0) + 1;
			if (px <= 13.1 || (px <= 16.3 && document.documentElement.style.fontSize)) small.push(`${px}px ${t.slice(0, 70)}`);
		}
		return { sizes: out, small, text: (host as HTMLElement).innerText };
	}, sel);
}

for (const size of ["normal", "xlarge"] as const) {
	test(`agotamiento ${size}`, async ({ app, backend, page }, info) => {
		test.setTimeout(120_000);
		if (size !== "normal") await page.addInitScript((s) => localStorage.setItem("st:text-size", s), size);
		backend.enableConversations();
		backend.enableTaskTree();
		backend.enableTaskDetails();
		backend.enableWaits();
		backend.enableDeliveries();
		const tag = `${info.project.name}-${size}`;
		const res: Record<string, unknown> = {};
		const shot = async (name: string, sel: string, full = false) => {
			await page.waitForTimeout(500);
			await page.screenshot({ path: `${OUT}/${tag}-${name}.png`, fullPage: full });
			const s = await sizes(page, sel);
			res[name] = { sizes: s.sizes, small: s.small };
			fs.writeFileSync(`${OUT}/${tag}-${name}.txt`, s.text);
		};
		await app.login("alice", `#/projects/${HZ}/tasks`);
		await page.waitForTimeout(800);
		const more = page.getByText(/^Ver \d+ más$/);
		if (await more.count()) await more.first().click();
		const row = page.locator(".tb-wait-row", { hasText: "se gastaron" }).first();
		await row.scrollIntoViewIfNeeded();
		await shot("tablero-te-esperan", "#project-view");
		await row.getByRole("button", { name: /Ampliar/ }).click();
		await page.waitForTimeout(500);
		await shot("dialogo-vacio", "[role=dialog]");
		await page.getByRole("radio", { name: "+100 pedidos" }).check();
		await shot("dialogo-100", "[role=dialog]");
		await page.keyboard.press("Escape");
		await page.goto(`/#/projects/${HZ}/tasks/30`);
		await page.waitForTimeout(900);
		await shot("detalle-30", "body");
		await page.goto(`/#/projects/${HZ}`);
		await page.waitForTimeout(500);
		await page.locator("#inbox-btn").click();
		const held = page.locator(".acp-ib-item.is-held", { hasText: "checks del PR #416" });
		await held.scrollIntoViewIfNeeded();
		await shot("pendientes-retenido", "[role=dialog]");
		fs.writeFileSync(`${OUT}/${tag}.json`, JSON.stringify(res, null, 1));
	});
}
