#!/usr/bin/env node
// 8B.1-b validation (#1628), medicion-purga-8b1b §7.3: PR 1 to 3 against the lab's REAL backend (not the
// e2e mock), on a desktop (1280 px) and a phone (390 px, touch): the five pages, a draft sent (one
// conversation, one message in the base) and one left (nothing in the base), «Preguntarle a Ada…» on a
// project it reads (present) and one it does not (absent), and the «Reiniciar memoria completa» dialog
// with its new text (V6; cancelled: the reset itself is medicion.mjs memreset). Run with the lab backend
// on PORT_BASE+10 and the frontend of the same ref on vite PORT_BASE+20:
//   PLAYWRIGHT_MJS=<frontend>/node_modules/playwright/index.mjs LAB=… PORT_BASE=… OUT=… node ui.mjs
import { mkdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const { chromium } = await import(process.env.PLAYWRIGHT_MJS ?? "playwright");
const LAB = process.env.LAB ?? "/tmp/st-tmp/e8b1b-medicion/lab";
const PB = Number(process.env.PORT_BASE ?? 21200);
const BE = `http://localhost:${PB + 10}`;
const FE = `http://localhost:${PB + 20}`;
const OUT = process.env.OUT ?? "/tmp/st-tmp/e8b1b-medicion/ui";
mkdirSync(OUT, { recursive: true });
const rc = JSON.parse(readFileSync(`${LAB}/rc-state.json`, "utf8"));
const q = (sql, ...p) => {
	const d = new DatabaseSync(`${LAB}/db/n.sqlite`, { readOnly: true });
	try {
		return d.prepare(sql).all(...p);
	} finally {
		d.close();
	}
};
let fails = 0;
const check = (n, ok, ev) => {
	if (!ok) fails++;
	console.log(`${ok ? "PASS" : "FAIL"} ${n}${ev !== undefined ? ` — ${JSON.stringify(ev).slice(0, 300)}` : ""}`);
};
const r0 = await fetch(`${BE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "labowner", password: "lab-password-1234" }) });
const cookie = r0.headers.get("set-cookie").split(";")[0];
const api = async (method, path, body) => {
	const r = await fetch(BE + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
	return { status: r.status, body: await r.json().catch(() => null) };
};
const prof = await api("GET", "/api/acp/manager/profile");
if (prof.body?.displayName !== "Ada") {
	const r = await api("PUT", "/api/acp/manager/profile", { displayName: "Ada", timezone: "America/Los_Angeles" });
	check("the lab's Manager is called Ada", r.status === 200, r);
}
const convs = () => q("SELECT id, title FROM conversations WHERE project_id = ? ORDER BY created_at", rc.manager.space);
const WORDS = { profile: "Perfil", memory: "Memoria", notices: "Avisos", access: "Acceso", technical: "Técnico" };
const ASK = "Preguntarle a Ada sobre esto";

const b = await chromium.launch();
async function open(mobile, size = null, width = 390) {
	const ctx = await b.newContext(mobile ? { viewport: { width, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, timezoneId: "America/Los_Angeles" } : { viewport: { width: 1280, height: 800 }, timezoneId: "America/Los_Angeles" });
	if (size) await ctx.addInitScript((v) => localStorage.setItem("st:text-size", v), size);
	const p = await ctx.newPage();
	p.errors = [];
	p.posts = [];
	p.on("pageerror", (e) => p.errors.push(e.message));
	p.on("request", (r) => r.method() === "POST" && /\/api\/acp\/(conversations|messages)$/.test(r.url()) && p.posts.push(new URL(r.url()).pathname));
	await p.goto(`${FE}/`);
	await p.locator("#auth-username").fill("labowner");
	await p.locator("#auth-password").fill("lab-password-1234");
	await p.locator("#auth-password").press("Enter");
	await p.waitForSelector("#auth-username", { state: "detached", timeout: 30_000 }).catch(() => {});
	await p.waitForTimeout(1500);
	return p;
}
const go = async (p, hash) => {
	await p.goto(`${FE}/${hash}`);
	await p.waitForTimeout(1200);
};
const shot = (p, vp, name) => p.screenshot({ path: `${OUT}/${vp}-${name}.png` });

for (const mobile of [false, true]) {
	const vp = mobile ? "mobile" : "desktop";
	const p = await open(mobile);
	console.log(`\n## ${vp}`);

	// F1 in the real app: each page by its route, titled by its word; the old Ajustes opens none.
	for (const [to, word] of Object.entries(WORDS)) {
		await go(p, `#/manager/${to}`);
		const page = await p.locator(".mp-page").count();
		const cur = await p.locator('.rail-pages [aria-current="page"]').first().textContent().catch(() => null);
		const title = await p.title();
		check(`${vp} page ${to}: shown, «${word}» current, title`, page === 1 && (mobile || cur?.trim() === word) && (to === "notices" ? /Ada|Manager/.test(title) : title.startsWith(`${word} ·`)), { page, cur, title });
		await shot(p, vp, `page-${to}`);
	}
	await go(p, "#/manager/settings");
	check(`${vp} #/manager/settings opens none of its pages`, (await p.locator(".mp-page").count()) === 0 && !/#\/manager\/settings$/.test(p.url()), p.url());

	// A draft left: nothing on the server.
	await go(p, "#/manager");
	const before = convs().length;
	p.posts.length = 0;
	const openDraft = async () => {
		if (mobile) await p.locator(".rail-foot-new").click();
		else await p.locator(".rail-body").getByRole("button", { name: "Conversación nueva", exact: true }).click();
		await p.waitForTimeout(600);
	};
	await openDraft();
	check(`${vp} «+» opens the draft`, /#\/manager\/new$/.test(p.url()) && (await p.locator(".ps-topic-title").textContent())?.trim() === "Conversación nueva", p.url());
	await shot(p, vp, "draft");
	await p.locator(".ps-topic textarea").fill("Borrador que dejo sin mandar");
	await p.goBack();
	await p.waitForTimeout(1500);
	check(`${vp} a draft left: no POST, no conversation in the base`, p.posts.length === 0 && convs().length === before, { posts: p.posts, before, after: convs().length });

	// A draft sent: one conversation, one message.
	await openDraft();
	const text = `CENTINELA-8B1B-UI-${vp.toUpperCase()} Decime en una línea cuántas tareas tiene abiertas Proyecto A\nGracias`;
	await p.locator(".ps-topic textarea").fill(text);
	await p.locator(".ps-topic .acp-chat-send").click();
	await p.waitForURL(/#\/manager\/c\/[^/]+$/, { timeout: 30_000 }).catch(() => {});
	await p.waitForTimeout(1500);
	const after = convs();
	const cid = decodeURIComponent(p.url().split("/c/")[1] ?? "");
	const msgs = q("SELECT id, body FROM agent_messages WHERE conversation_id = ?", cid);
	check(`${vp} a draft sent: one conversation, titled from its first line, one message`, after.length === before + 1 && after.some((c) => c.id === cid) && msgs.length === 1 && msgs[0].body.includes("Gracias") && p.posts.filter((x) => x.endsWith("/conversations")).length === 1, { posts: p.posts, title: after.find((c) => c.id === cid)?.title, msgs: msgs.length });
	await shot(p, vp, "draft-sent");
	await p.goBack();
	await p.waitForTimeout(800);
	check(`${vp} Back does not return to the draft`, !/#\/manager\/new$/.test(p.url()), p.url());

	// «Preguntarle a Ada sobre esto»: Proyecto A (it reads it) and Proyecto B (it does not).
	const menu = async (projectKey) => {
		await go(p, `#/projects/${rc.P[projectKey]}/tasks`);
		const card = p.locator(`.tb-card[data-task="${rc.tasks[projectKey]}"] .tb-kebab`);
		await card.click();
		await p.waitForTimeout(400);
		return (await p.locator(".action-menu .actions-menu-item-title").allTextContents()).map((t) => t.trim());
	};
	p.posts.length = 0;
	const a = await menu("A");
	check(`${vp} task of Proyecto A: «${ASK}» last`, a.at(-1) === ASK, a);
	await shot(p, vp, "ask-menu-A");
	await p.getByRole("menuitem", { name: new RegExp(`^${ASK}`) }).click();
	await p.waitForTimeout(800);
	const box = await p.locator(".ps-topic textarea").inputValue().catch(() => "");
	check(`${vp} it opens the draft written, unsent, the text not in the address`, /#\/manager\/new$/.test(p.url()) && box.includes(`#${rc.tasks.A}`) && !decodeURIComponent(p.url()).includes("Tarea de ejemplo") && p.posts.length === 0, { url: p.url(), box, posts: p.posts });
	const hs = await p.evaluate(() => JSON.stringify(history.state ?? null));
	check(`${vp} F10 the question is not in history.state`, !hs.includes(`#${rc.tasks.A}`) && !hs.includes("Qué pasa"), hs);
	await shot(p, vp, "ask-draft");
	await p.locator(".ps-topic textarea").fill("");
	const bm = await menu("B");
	check(`${vp} task of Proyecto B: no «Preguntarle» item`, bm.length > 0 && !bm.some((t) => t.startsWith("Preguntarle")), bm);
	await shot(p, vp, "ask-menu-B");
	await p.keyboard.press("Escape");
	for (const [k, has] of [["A", true], ["B", false]]) {
		await go(p, `#/projects/${rc.P[k]}`);
		const kebab = p.locator(".rail-body").getByRole("button", { name: `Más acciones de «Tema de Proyecto ${k}»` });
		if ((await kebab.count()) === 0) {
			check(`${vp} topic of Proyecto ${k}: its ⋯ found`, false, p.url());
			continue;
		}
		await kebab.first().click();
		await p.waitForTimeout(400);
		const t = (await p.locator(".action-menu .actions-menu-item-title").allTextContents()).map((x) => x.trim());
		check(`${vp} topic of Proyecto ${k}: «Preguntarle» ${has ? "present" : "absent"}`, t.includes(ASK) === has, t);
		await p.keyboard.press("Escape");
	}

	// V6: the confirmation, with the number of memories; cancelled.
	await go(p, "#/manager/memory");
	await p.getByRole("button", { name: "Reiniciar memoria completa…" }).click();
	const dialog = p.getByRole("alertdialog", { name: "Reiniciar memoria completa" });
	const said = (await dialog.textContent().catch(() => "")) ?? "";
	const n = Number(said.match(/los (\d+) recuerdos|(1) recuerdo/)?.slice(1).find(Boolean) ?? NaN);
	check(`${vp} V6 the dialog says what goes (with the count) and what stays`, /Se borra su memoria: (los \d+ recuerdos|1 recuerdo) y su índice, y las transcripciones y registros de su sesión/.test(said) && said.includes("Quedan tus conversaciones") && !/olvid|\/tmp/i.test(said), { n, said: said.slice(0, 400) });
	check(`${vp} V6 «Reiniciar memoria» waits for «reiniciar»`, await dialog.getByRole("button", { name: "Reiniciar memoria" }).isDisabled());
	await shot(p, vp, "reset-memory-dialog");
	await p.keyboard.press("Escape");
	check(`${vp} no page error`, p.errors.length === 0, p.errors);
	await p.context().close();
}

// F2 in the real app: the five at the rail's width (desktop) and at 360 px (a phone), text normal and
// «Muy grande»: three over two, no label cut. On the desktop, Tab goes through the five and Enter opens
// one with the focus on its heading.
for (const [mobile, size] of [[false, "normal"], [false, "xlarge"], [true, "normal"], [true, "xlarge"]]) {
	const vp = `${mobile ? "mobile360" : "desktop"}-${size}`;
	const p = await open(mobile, size, 360);
	await go(p, "#/manager/profile");
	if (mobile) await go(p, "#/manager");
	const boxes = await p.locator(".rail-pages a.rail-page:visible").evaluateAll((as) =>
		as.map((a) => {
			const r = a.getBoundingClientRect();
			const l = a.querySelector(".rail-page-label") ?? a;
			return { t: a.textContent.trim(), y: Math.round(r.y), w: Math.round(r.width), cut: l.scrollWidth > l.clientWidth };
		}),
	);
	const railW = await p.locator(".rail-pages").evaluate((e) => Math.round(e.getBoundingClientRect().width)).catch(() => null);
	const rows = [...new Set(boxes.map((x) => x.y))].length;
	check(`F2 ${vp}: five, three over two, none cut (strip ${railW} px)`, boxes.length === 5 && rows === 2 && boxes.every((x) => !x.cut), { railW, boxes });
	await p.locator(".rail-pages").screenshot({ path: `${OUT}/${vp}-strip.png` }).catch(() => {});
	if (!mobile && size === "normal") {
		await p.locator(".rail-pages a.rail-page").first().focus();
		const seen = [await p.evaluate(() => document.activeElement?.textContent?.trim())];
		for (let i = 0; i < 4; i++) {
			await p.keyboard.press("Tab");
			seen.push(await p.evaluate(() => document.activeElement?.textContent?.trim()));
		}
		await p.keyboard.press("Enter");
		await p.waitForTimeout(800);
		const focus = await p.evaluate(() => ({ tag: document.activeElement?.tagName, t: document.activeElement?.textContent?.trim() }));
		check("F2 Tab goes through the five; Enter opens Técnico with the focus on its h2", seen.join("|") === "Perfil|Memoria|Avisos|Acceso|Técnico" && focus.tag === "H2" && /#\/manager\/technical$/.test(p.url()), { seen, focus, url: p.url() });
	}
	await p.context().close();
}
await b.close();
console.log(`\n${fails === 0 ? "ALL PASS" : `${fails} FAIL`}`);
process.exit(fails ? 1 : 0);
