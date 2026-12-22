// CU1-F1 lab: a real Playwright 1.52 client through st's local CDP port.
const { chromium } = require(process.env.PW_CORE ?? "playwright-core");
(async () => {
	const out = process.argv[3];
	const b = await chromium.connectOverCDP(`http://127.0.0.1:${process.argv[2]}`);
	const ctx = b.contexts()[0] ?? (await b.newContext());
	const p = await ctx.newPage();
	await p.setContent(`<main style="font:24px sans-serif;padding:40px"><h1>CU1-F1 lab</h1><p id=x>render ok</p></main>`);
	const txt = await p.textContent("#x");
	await p.screenshot({ path: `${out}/shot.png` });
	const pdf = await p.pdf();
	require("node:fs").writeFileSync(`${out}/page.pdf`, pdf);
	const ua = await p.evaluate(() => navigator.userAgent);
	console.log(JSON.stringify({ version: b.version(), txt, pdf: pdf.length, ua }));
	await b.close();
})().catch((e) => { console.log(JSON.stringify({ error: String(e) })); process.exit(1); });
