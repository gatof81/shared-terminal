#!/usr/bin/env node
// qa-8c: a look at the encargos card of PR #1570 (frontend of that branch on vite PORT_BASE+20, proxy to the lab
// backend) in Chromium, desktop and phone, as labowner2 in its T. Not an iPhone.
//   PW=<frontend dir with playwright> OUTDIR=… T=<conversation> node ui8c.mjs
import { createRequire } from "node:module";
const require = createRequire(`${process.env.PW}/package.json`);
const { chromium } = require("playwright");
const URL = process.env.FE ?? "http://localhost:21920";
const b = await chromium.launch();
for (const [name, vp, mobile] of [["desktop", { width: 1280, height: 860 }, false], ["phone", { width: 390, height: 844 }, true]]) {
	const ctx = await b.newContext({ viewport: vp, isMobile: mobile, hasTouch: mobile, deviceScaleFactor: mobile ? 2 : 1 });
	const p = await ctx.newPage();
	const r = await ctx.request.post(`${URL}/api/auth/login`, { data: { username: "labowner2", password: "lab-password-1234" } });
	if (!r.ok()) throw new Error(`login ${r.status()}`);
	await p.goto(`${URL}/#/manager/c/${process.env.T}`);
	await p.waitForTimeout(4000);
	await p.screenshot({ path: `${process.env.OUTDIR}/card-${name}.png` });
	const txt = await p.evaluate(() => document.body.innerText);
	console.log(`== ${name}: Cancelar ${/Cancelar/.test(txt)} · Encargo ${/ncargo/.test(txt)}`);
	console.log(txt.split("\n").filter((l) => /ncargo|Cancelar|Proyecto S|en cola|trabajando|respondi|tarjeta pendiente/i.test(l)).slice(0, 25).join("\n"));
	await ctx.close();
}
await b.close();
