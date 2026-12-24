#!/usr/bin/env node
// 8B.1-a·Q (#1357), plan §6 RB5/RB6: a frontend against a backend of the other version, on a desktop and a
// phone. Pages publishes on every merge to main, BEFORE the backend deploy (R-8B·2), so the candidate's
// frontend over R47's backend is a real window (RB5); R47's frontend over the candidate is the rollback
// of the frontend (RB6). PASS: no pageerror, the Manager's pages open, and what the other side lacks is
// absent or said, never broken.
//   PLAYWRIGHT_MJS=… FE=http://localhost:<vite of one ref> MODE=rb5|rb6 node compat.mjs
const { chromium } = await import(process.env.PLAYWRIGHT_MJS ?? "playwright");
import { mkdirSync } from "node:fs";

const FE = process.env.FE;
const MODE = process.env.MODE;
const OUT = process.env.OUT ?? `/tmp/st-tmp/e8b1a-qa/ui/${MODE}`;
mkdirSync(OUT, { recursive: true });
let fails = 0;
const check = (n, ok, ev) => {
	if (!ok) fails++;
	console.log(`${ok ? "PASS" : "FAIL"} ${MODE} ${n}${ev !== undefined ? ` — ${JSON.stringify(ev).slice(0, 300)}` : ""}`);
};
const b = await chromium.launch();
for (const mobile of [false, true]) {
	const V = mobile ? "teléfono" : "escritorio";
	const ctx = await b.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
	const p = await ctx.newPage();
	const errors = [];
	const bad = [];
	p.on("pageerror", (e) => errors.push(e.message));
	p.on("response", (r) => {
		if (r.url().includes("/api/") && r.status() >= 400) bad.push(`${r.status()} ${new URL(r.url()).pathname}${new URL(r.url()).search}`);
	});
	await p.goto(`${FE}/`);
	await p.locator("#auth-username").fill("labowner");
	await p.locator("#auth-password").fill("lab-password-1234");
	await p.locator("#auth-password").press("Enter");
	await p.waitForTimeout(2500);
	const pages = {};
	for (const [k, hash] of [["home", "#/"], ["manager", "#/manager"], ["settings", "#/manager/settings"], ["memory", "#/manager/memory"]]) {
		await p.goto(`${FE}/${hash}`);
		await p.waitForTimeout(2000);
		pages[k] = await p.locator("body").innerText();
		await p.screenshot({ path: `${OUT}/${V}-${k}.png`, fullPage: true });
	}
	check(`${V} · no pageerror on home, Manager, Ajustes and Memoria`, errors.length === 0, errors);
	check(`${V} · the Manager's page opens`, /Manager|Ada/.test(pages.manager));
	if (MODE === "rb5") {
		check(`${V} · the old backend has no profile: the name falls back to «Manager»`, /\bManager\b/.test(pages.home) && !/\bAda\b/.test(pages.home));
		check(`${V} · Ajustes opens without «Perfil» and without an error message`, !/Perfil del Manager|No se pudo/i.test(pages.settings), pages.settings.slice(0, 300));
		check(`${V} · Memoria opens without «Borrar»`, !/\bBorrar\b/.test(pages.memory), pages.memory.slice(0, 300));
	} else {
		check(`${V} · the old frontend still shows the Manager (as «Manager»)`, /\bManager\b/.test(pages.home));
	}
	// Expected: the board summary of the personal space (no board since 8B, D2), and in RB5 the profile
	// route the old backend does not have.
	check(`${V} · failed API calls: only the expected ones`, bad.every((x) => /\/tasks\/summary\?project=/.test(x) || (MODE === "rb5" && /\/manager\/profile$/.test(x))), bad);
	await ctx.close();
}
await b.close();
console.log(fails ? `${fails} FAIL` : "all PASS");
process.exit(fails ? 1 : 0);
