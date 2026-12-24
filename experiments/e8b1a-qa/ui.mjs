#!/usr/bin/env node
// 8B.1-a·Q (#1357), plan §5 UI10: Perfil, Memoria and identity against the lab's REAL backend (not the
// e2e mock), on a desktop (1280 px) and a phone (390 px, touch). What the mock cannot show: the name
// stored in NFC and its initial (UI2), the room counted in bytes by the real cap, «Borrar» deleting a
// real file in the Manager's container (and «Deshacer» not), and a real answer's «Mi lectura» drawn as
// opinion (UI4). Run with the lab backend on PORT_BASE+10 and the frontend of the same ref on vite
// PORT_BASE+20 (VITE_API_URL=http://localhost:<backend>):
//   PLAYWRIGHT_MJS=<frontend>/node_modules/playwright/index.mjs LAB=… node ui.mjs
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const { chromium } = await import(process.env.PLAYWRIGHT_MJS ?? "playwright");
const LAB = process.env.LAB ?? "/tmp/st-tmp/e8b1a-qa/lab";
const PB = Number(process.env.PORT_BASE ?? 21700);
const BE = `http://localhost:${PB + 10}`;
const FE = `http://localhost:${PB + 20}`;
const OUT = process.env.OUT ?? "/tmp/st-tmp/e8b1a-qa/ui";
mkdirSync(OUT, { recursive: true });
const state = JSON.parse(readFileSync(`${LAB}/rc-state.json`, "utf8"));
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
const login = async () => {
	const r = await fetch(`${BE}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "labowner", password: "lab-password-1234" }) });
	return r.headers.get("set-cookie").split(";")[0];
};
const cookie = await login();
const api = async (method, path, body) => {
	const r = await fetch(BE + path, { method, headers: { "content-type": "application/json", cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
	return { status: r.status, body: await r.json().catch(() => null) };
};
const memDir = () => {
	const root = `${LAB}/ws/${state.manager.sid}/.st/claude-state/projects`;
	return readdirSync(root).map((x) => `${root}/${x}/memory`).find((x) => existsSync(x));
};
const plant = (file, text) =>
	execFileSync("sh", ["-c", `cd "${memDir()}" && printf -- '---\\nname: ${file}\\ndescription: ${text}\\nmetadata:\\n  type: user\\n---\\n\\n${text}\\n' > ${file}.md && printf -- '- [${file}](${file}.md) — ${text}\\n' >> MEMORY.md`]);
const restore = { displayName: "Ada" };

const b = await chromium.launch();
async function page(mobile) {
	const ctx = await b.newContext(mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true, timezoneId: "America/Los_Angeles" } : { viewport: { width: 1280, height: 800 }, timezoneId: "America/Los_Angeles" });
	const p = await ctx.newPage();
	p.errors = [];
	p.on("pageerror", (e) => p.errors.push(e.message));
	await p.goto(`${FE}/`);
	await p.locator("#auth-username").fill("labowner");
	await p.locator("#auth-password").fill("lab-password-1234");
	await p.locator("#auth-password").press("Enter");
	await p.waitForTimeout(2500);
	return p;
}
const field = (p, label) => p.locator(".mp-page .mp-profile .mp-field", { has: p.locator(".mp-label", { hasText: label }) });

// A real answer with «Mi lectura», asked once, drawn on both devices.
const made = (await api("POST", "/api/acp/conversations", { projectId: state.manager.space, title: "UI10 Mi lectura", clientRequestId: crypto.randomUUID() })).body;
const conv = made.id ?? made.conversation?.id;
if (!conv) throw new Error(`no conversation: ${JSON.stringify(made)}`);
const sent = await api("POST", "/api/acp/messages", { to: "manager", body: "¿Cómo viene Proyecto A? Cerrá con tu lectura.", clientId: crypto.randomUUID(), conversationId: conv });
const mid = (Array.isArray(sent.body) ? sent.body[0] : (sent.body.message ?? sent.body)).id;
for (let i = 0; i < 400 && q("SELECT state FROM agent_messages WHERE id = ?", mid)[0].state !== "done"; i++) await new Promise((ok) => setTimeout(ok, 500));
const answer = q("SELECT result_text FROM agent_messages WHERE id = ?", mid)[0].result_text ?? "";
check("the real answer has a «Mi lectura» with [opinión]", /\[opini[oó]n\]/.test(answer), answer.slice(-300));

for (const mobile of [false, true]) {
	const V = mobile ? "teléfono" : "escritorio";
	const p = await page(mobile);
	// UI1: the name on the home / sidebar; the technical id not shown there.
	await p.goto(`${FE}/#/`);
	await p.waitForTimeout(1500);
	const home = await p.locator("body").innerText();
	check(`${V} · UI1 the home names «Ada»`, /\bAda\b/.test(home));
	check(`${V} · UI1 «@manager» is not shown on the home`, !/@manager\b/.test(home));
	await p.screenshot({ path: `${OUT}/${V}-home.png` });

	// UI2 / UI5: Perfil, the name in NFD is stored in NFC; the initial is a whole glyph.
	await p.goto(`${FE}/#/manager/settings`);
	await p.waitForTimeout(1500);
	const name = p.getByRole("textbox", { name: "Nombre" });
	check(`${V} · UI5 Perfil opens with the stored name`, (await name.inputValue()) === "Ada");
	await name.fill("Ñandú");
	await check(`${V} · UI2 the preview initial of «Ñandú» typed in NFD is «Ñ»`, (await field(p, "Nombre").locator(".mp-face").innerText()).normalize("NFC") === "Ñ", await field(p, "Nombre").locator(".mp-face").innerText());
	await name.press("Enter");
	await p.waitForTimeout(1200);
	const stored = q("SELECT display_name FROM manager_profile")[0]?.display_name;
	check(`${V} · UI2/BK1 stored in NFC`, stored === "Ñandú", { stored, nfc: stored === stored?.normalize("NFC") });
	check(`${V} · UI5 «Guardado · rige desde su próximo mensaje»`, /rige desde su próximo mensaje/.test(await field(p, "Nombre").innerText()));
	await name.fill("🦊 Zorro");
	const face = await field(p, "Nombre").locator(".mp-face").innerText();
	check(`${V} · UI2 a name that starts with an emoji: the initial is its first letter («Z», ux-8b1a-detalle: first grapheme that is a letter or a number), never half a surrogate pair`, face === "Z" && !/[\ud800-\udbff](?![\udc00-\udfff])/.test(face), { face, units: face.length });
	await name.fill("Ada");
	await name.press("Enter");
	await p.waitForTimeout(1000);
	// UI5: the room is counted in bytes (the 1 500-byte cap of the backend).
	const box = p.getByRole("textbox", { name: "Instrucciones" });
	const before = await box.inputValue();
	await box.fill("ñ".repeat(700));
	const roomN = await field(p, "Instrucciones").locator(".mp-room").innerText();
	await box.fill("a".repeat(700));
	const roomA = await field(p, "Instrucciones").locator(".mp-room").innerText();
	check(`${V} · UI5 the room is counted in bytes: 700 «ñ» leave less than 700 «a»`, roomN !== roomA, { roomN, roomA });
	await box.fill(before);
	check(`${V} · UI5 «Orientan cómo te habla; no le dan permisos»`, /no le dan permisos/.test(await p.locator(".mp-page").innerText()));
	await p.screenshot({ path: `${OUT}/${V}-perfil.png`, fullPage: true });

	// UI8: Memoria, «Borrar» + «Deshacer» keeps the file; left alone it deletes it (real container file).
	const f = mobile ? "ui-telefono" : "ui-escritorio";
	plant(f, `prueba ${V}`);
	await p.goto(`${FE}/#/manager/memory`);
	await p.waitForTimeout(1500);
	const row = p.locator(".mp-page .mp-memline", { hasText: `prueba ${V}` });
	check(`${V} · UI8 the planted memory shows, «sin origen»`, (await row.count()) === 1 && /sin origen/.test(await row.innerText()), (await row.count()) ? await row.innerText() : null);
	await row.getByRole("button", { name: "Borrar" }).click();
	await p.getByRole("button", { name: "Deshacer" }).click();
	await p.waitForTimeout(1500);
	check(`${V} · UI8 «Deshacer»: the file is still there`, existsSync(`${memDir()}/${f}.md`));
	await row.getByRole("button", { name: "Borrar" }).click();
	await p.waitForTimeout(12_500);
	check(`${V} · UI8 left alone: the file is gone and its index line too`, !existsSync(`${memDir()}/${f}.md`) && !readFileSync(`${memDir()}/MEMORY.md`, "utf8").includes(`(${f}.md)`));
	const note = await p.locator(".mp-page").innerText();
	check(`${V} · UI8 the note offers «Reiniciar contexto» and says an open conversation may keep it`, /Reiniciar contexto/.test(note) && /conversaci[oó]n abierta/i.test(note), note.slice(0, 400));
	await p.screenshot({ path: `${OUT}/${V}-memoria.png`, fullPage: true });

	// UI4: the real «Mi lectura» drawn as opinion, as text.
	await p.goto(`${FE}/#/manager/c/${conv}`);
	await p.locator(".mgr-line .mgr-mark").first().waitFor({ timeout: 15_000 }).catch(() => {});
	const thread = await p.locator("body").innerText();
	const op = p.locator(".mgr-line", { has: p.locator(".mgr-mark", { hasText: "opinión" }) });
	const prov = (await op.count()) ? await op.last().locator(".mgr-prov").innerText() : null;
	const nameNow = q("SELECT display_name FROM manager_profile")[0]?.display_name;
	check(`${V} · UI4 the real answer's opinion is drawn marked, with whose it is (the name in force)`, (await op.count()) === 1 && prov === ` — opinión de ${nameNow}, no un dato registrado`, { lines: await op.count(), prov, nameNow });
	check(`${V} · UI4 no raw HTML from the answer`, !/<[a-z]+[ >]/i.test(await p.locator(".mgr-answer").last().innerText().catch(() => "")));
	await p.screenshot({ path: `${OUT}/${V}-hilo.png`, fullPage: true });
	check(`${V} · no pageerror`, p.errors.length === 0, p.errors);
	await p.context().close();
}
await api("PUT", "/api/acp/manager/profile", restore);
await b.close();
console.log(fails ? `${fails} FAIL` : "all PASS");
process.exit(fails ? 1 : 0);
