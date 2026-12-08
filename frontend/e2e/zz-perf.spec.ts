// Costo del desenfoque (estudio minimalista II). Fuera de la suite.
import { appendFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures.js";
import { CONV_IDS, PROJECT_IDS } from "./mockBackend.js";
test.skip(!process.env.MINIMAL_CAPTURE, "medición");
const OUT = "/tmp/md/perf.txt";

/** Frame deltas for `ms` while `tick` runs each frame. */
async function frames(page: Page, tick: string, ms: number) {
	return page.evaluate(
		({ tick, ms }) =>
			new Promise<{ p50: number; p95: number; long: number; n: number }>((res) => {
				const f = new Function("i", tick) as (i: number) => void;
				const d: number[] = [];
				let last = performance.now();
				const t0 = last;
				let i = 0;
				const step = (now: number) => {
					d.push(now - last);
					last = now;
					f(i++);
					if (now - t0 < ms) requestAnimationFrame(step);
					else {
						d.shift();
						d.sort((a, b) => a - b);
						res({ p50: d[Math.floor(d.length * 0.5)]!, p95: d[Math.floor(d.length * 0.95)]!, long: d.filter((x) => x > 33.4).length, n: d.length });
					}
				};
				requestAnimationFrame(step);
			}),
		{ tick, ms },
	);
}
async function run(page: Page, label: string, tick: string, mobile: boolean) {
	for (const blur of [true, false]) {
		await page.evaluate((b) => {
			document.getElementById("zz-noblur")?.remove();
			if (!b) {
				const s = document.createElement("style");
				s.id = "zz-noblur";
				s.textContent = "*{backdrop-filter:none!important;-webkit-backdrop-filter:none!important}";
				document.head.append(s);
			}
		}, blur);
		const cdp = await page.context().newCDPSession(page);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: mobile ? 4 : 1 });
		await frames(page, tick, 600);
		const events: { name: string; dur?: number; ph: string }[] = [];
		cdp.on("Tracing.dataCollected", (e) => events.push(...(e.value as typeof events)));
		const done = new Promise((r) => cdp.once("Tracing.tracingComplete", r));
		await cdp.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline,cc,viz", transferMode: "ReportEvents" });
		const r = await frames(page, tick, 4000);
		await cdp.send("Tracing.end");
		await done;
		const sum = (re: RegExp) => events.filter((e) => re.test(e.name) && e.dur).reduce((a, e) => a + e.dur! / 1000, 0);
		const raster = sum(/^(RasterTask|Paint|PaintImage)$/);
		const comp = sum(/^(CompositeLayers|UpdateLayerTree|Layerize|Commit|PrepareToDraw|DrawFrame|Display::DrawAndSwap)$/);
		await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
		appendFileSync(OUT, `${mobile ? "phone CPU×4" : "desktop CPU×1"} | ${label} | blur ${blur ? "on " : "off"} | p50 ${r.p50.toFixed(1)} ms p95 ${r.p95.toFixed(1)} ms | frames>33ms ${r.long}/${r.n} | pintura+raster ${raster.toFixed(0)} ms, composición ${comp.toFixed(0)} ms en 4 s\n`);
	}
}
test("thread scroll under the bar", async ({ app, backend, page }) => {
	backend.enableConversations();
	for (let k = 0; k < 60; k++)
		backend.addAcpMessage({ from_id: "dev", to_id: "arq", body: `Mensaje ${k}: ${"texto de relleno para que el hilo tenga altura ".repeat(4)}`, project_id: PROJECT_IDS.hz, conversation_id: CONV_IDS.ci });
	await app.login("alice", `#/projects/${PROJECT_IDS.hz}/c/${CONV_IDS.ci}`);
	await page.waitForTimeout(1500);
	await run(page, "scroll del hilo (bajo la barra del tema)", `const t=document.querySelector('#project-view .acp-chat-thread'); t.scrollTop = (i*12) % Math.max(1,(t.scrollHeight - t.clientHeight));`, app.mobile);
});
test("terminal repaint under an open menu", async ({ app, page }) => {
	await app.login("alice");
	await app.openSession("my-project");
	await app.expectTerminalReady();
	await page.evaluate(() => {
		const c = document.querySelector("#terminal-container") as HTMLElement;
		const d = document.createElement("pre");
		d.id = "zz-fake";
		d.style.cssText = "position:absolute;inset:0;margin:0;color:#ddd;font:13px monospace;overflow:hidden;z-index:5";
		c.append(d);
	});
	await page.locator("#session-menu-btn").click();
	await expect(page.locator(".action-menu")).toBeVisible();
	await run(page, "terminal escribiendo bajo un menú abierto", `const d=document.getElementById('zz-fake'); d.textContent = Array.from({length:60},(_,k)=>'linea '+(i+k)+' '+'x'.repeat(100)).join('\\n');`, app.mobile);
});
