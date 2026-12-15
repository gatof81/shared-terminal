import { chromium, S, BASE, login } from "./lib.mjs";
const b = await chromium.launch();
const out = {};
for (const [name, vp] of [["desktop", { width: 1366, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
	const page = await login(b, vp);
	const errs = [];
	page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
	const r = {};
	for (const [k, h] of [["project", `#/projects/${S.PA}`], ["list", `#/projects/${S.PA}/knowledge`], ["k14", `#/projects/${S.PA}/knowledge/14`], ["k19", `#/projects/${S.PA}/knowledge/19`], ["k21", `#/projects/${S.PA}/knowledge/21`], ["k22", `#/projects/${S.PA}/knowledge/22`], ["k23", `#/projects/${S.PA}/knowledge/23`], ["k15", `#/projects/${S.PA}/knowledge/15`]]) {
		await page.goto(`${BASE}/${h}`);
		await page.waitForTimeout(2000);
		r[k] = (await page.evaluate(() => document.querySelector("main")?.innerText ?? document.body.innerText)).replace(/\n+/g, " ¶ ").slice(0, name === "desktop" ? 1600 : 600);
		await page.screenshot({ path: `/tmp/e6q/ui/${name}-${k}.png` });
	}
	r.errs = errs;
	out[name] = r;
}
await b.close();
console.log(JSON.stringify(out, null, 1));
