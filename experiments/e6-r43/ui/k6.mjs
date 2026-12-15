// Final pass (#7953): the continuity and context screens (#1213, #1215, #1219, #1221, #1224)
// against the lab backend, desktop and phone. Data: the lab DB after `r43.mjs … UIP UIPAUSE`.
import { chromium, S, BASE, login } from "./lib.mjs";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
const OUT = "/tmp/e6q/ui6";
mkdirSync(OUT, { recursive: true });
const q = (sql, ...a) => { const d = new DatabaseSync("/tmp/e6q/db/n.sqlite", { readOnly: true }); try { return d.prepare(sql).all(...a); } finally { d.close(); } };
const PA = S.PA;
// A topic with a continuation (system message whose wait is a continuation) — the latest.
const cont = q("SELECT m.id, m.conversation_id c, m.to_id, w.task_id t FROM agent_messages m JOIN external_waits w ON w.delivered_message_id = m.id WHERE w.kind = 'continuation' AND m.project_id = ? AND m.conversation_id IS NOT NULL ORDER BY m.id DESC LIMIT 1", PA)[0];
// A message whose session got a [st-contexto] block.
const ctx = q("SELECT id, conversation_id c, to_id FROM agent_messages WHERE context_sent = 1 AND project_id = ? AND conversation_id IS NOT NULL ORDER BY id DESC LIMIT 1", PA)[0];
// A task with an agent note and an earlier one in its history.
const note = q("SELECT t.id FROM tasks t WHERE t.project_id = ? AND t.agent_note IS NOT NULL AND (SELECT count(*) FROM task_events e WHERE e.task_id = t.id AND e.kind LIKE '%note%') >= 2 ORDER BY t.id DESC LIMIT 1", PA)[0] ?? q("SELECT id FROM tasks WHERE project_id = ? AND agent_note IS NOT NULL ORDER BY id DESC LIMIT 1", PA)[0];
// A task held by a continuation not yet seen; a task a continuation started.
const held = q("SELECT task_id t, held_reason r FROM external_waits WHERE kind = 'continuation' AND delivery = 'held' AND reviewed_at IS NULL AND project_id = ? ORDER BY id DESC LIMIT 1", PA)[0];
const started = q("SELECT w.task_id t FROM external_waits w JOIN tasks t ON t.id = w.task_id WHERE w.kind = 'continuation' AND w.delivery = 'delivered' AND w.project_id = ? AND t.status IN ('doing','todo') ORDER BY w.id DESC LIMIT 1", PA)[0];
const dep = S.UI_READY ? { t: S.UI_READY.dep } : null;
const data = { cont, ctx, note, held, started, dep, deploy: S.UI_DEPLOY, pauseMsg: S.UI_PAUSE_MSG };
console.log("DATA", JSON.stringify(data));
const txt = async (loc) => ((await loc.count()) ? (await loc.first().innerText()).replace(/\n+/g, " ¶ ").slice(0, 900) : null);
const b = await chromium.launch();
const out = { data };
for (const [name, vp] of [["desktop", { width: 1366, height: 900 }], ["phone", { width: 390, height: 844 }]]) {
	const page = await login(b, vp);
	const errs = [];
	page.on("console", (m) => { if (m.type() === "error") errs.push(m.text().slice(0, 200)); });
	page.on("pageerror", (e) => errs.push(`pageerror ${String(e).slice(0, 200)}`));
	const r = {};
	const shot = (k) => page.screenshot({ path: `${OUT}/${name}-${k}.png` });
	// #1213: the continuation note in its topic.
	if (cont) {
		await page.goto(`${BASE}/#/projects/${PA}/c/${cont.c}`);
		await page.waitForTimeout(2500);
		const n = page.locator(".acp-cont-note").last();
		await n.scrollIntoViewIfNeeded().catch(() => {});
		r.contNote = await txt(n);
		r.contNotes = await page.locator(".acp-cont-note").count();
		const vt = n.getByText("Ver el texto");
		if (await vt.count()) { await vt.first().click(); await page.waitForTimeout(300); r.contNoteOpen = await txt(n); }
		await shot("cont-note");
		const tb = n.getByRole("button", { name: /^Abrir la tarea #\d+$/ });
		r.contTaskBtn = await tb.count();
		if (r.contTaskBtn) { await tb.first().click(); await page.waitForTimeout(800); r.contTaskUrl = page.url().replace(BASE, ""); }
	}
	// #1215: Equipo («N tareas listas», «… · pausa hasta HH:MM») on the project page.
	await page.goto(`${BASE}/#/projects/${PA}`);
	await page.waitForTimeout(2500);
	r.overview = (await page.evaluate(() => document.body.innerText)).replace(/\n+/g, " ¶ ").slice(0, 2500);
	r.readyLabel = await page.getByText(/\d+ tareas? listas?/).count();
	r.pauseLabel = await txt(page.getByText(/en cola · pausa hasta \d\d:\d\d/));
	await shot("overview");
	// #1215: «Ahora» of a task: dependency, held, started by a continuation.
	for (const [k, t] of [["dep", dep?.t], ["held", held?.t], ["started", started?.t]]) {
		if (!t) continue;
		await page.goto(`${BASE}/#/projects/${PA}/tasks/${t}`);
		await page.waitForTimeout(2000);
		r[`now_${k}`] = await txt(page.locator(".tb-now"));
		r[`now_${k}_pend`] = await page.locator(".tb-now").getByRole("button", { name: "Pendientes ›" }).count();
		await shot(`now-${k}`);
	}
	// #1221: the agent's note in the task.
	if (note) {
		await page.goto(`${BASE}/#/projects/${PA}/tasks/${note.id}`);
		await page.waitForTimeout(2000);
		r.note = await txt(page.locator(".tb-note"));
		r.noteOld = await txt(page.locator(".tb-note-old summary"));
		r.noteHistory = await txt(page.locator(".tb-history"));
		await page.locator(".tb-note").first().scrollIntoViewIfNeeded().catch(() => {});
		await shot("task-note");
	}
	// #1221: «Contexto que recibió @x…» in the message's ⋯.
	if (ctx) {
		await page.goto(`${BASE}/#/projects/${PA}/c/${ctx.c}/m/${ctx.id}`);
		await page.waitForTimeout(2500);
		const row = page.locator(`article[data-ids~="${ctx.id}"]`).first();
		r.ctxRow = await row.count();
		if (r.ctxRow) {
			await row.scrollIntoViewIfNeeded();
			await row.hover().catch(() => {});
			if (name === "phone") await row.click().catch(() => {});
			const actions = row.getByRole("button", { name: "Acciones del mensaje" });
			r.ctxActions = await actions.count();
			if (r.ctxActions) {
				await actions.first().click();
				await page.waitForTimeout(400);
				const mi = page.getByRole("menuitem", { name: `Contexto que recibió @${ctx.to_id}…` });
				r.ctxMenu = await mi.count();
				if (r.ctxMenu) {
					await mi.click();
					await page.waitForTimeout(1200);
					const dlg = page.getByRole("dialog", { name: `Contexto que recibió @${ctx.to_id}` });
					r.ctxDialog = await txt(dlg);
					await shot("ctx-dialog");
					await page.keyboard.press("Escape");
				}
			}
		}
		// A message without the block has no such item.
		const other = q("SELECT id FROM agent_messages WHERE context_sent = 0 AND conversation_id = ? AND from_id = 'owner' ORDER BY id DESC LIMIT 1", ctx.c)[0];
		if (other) {
			const row2 = page.locator(`article[data-ids~="${other.id}"]`).first();
			if (await row2.count()) {
				await row2.scrollIntoViewIfNeeded(); await row2.hover().catch(() => {});
				const a2 = row2.getByRole("button", { name: "Acciones del mensaje" });
				if (await a2.count()) { await a2.first().click(); await page.waitForTimeout(300); r.ctxMenuOnOther = await page.getByRole("menuitem", { name: /Contexto que recibió/ }).count(); await page.keyboard.press("Escape"); }
			}
		}
	}
	// #1219 + #1224: Pendientes › Retenidos (held continuations) and the expired deploy.
	await page.goto(`${BASE}/#/projects/${PA}`);
	await page.waitForTimeout(2000);
	await page.locator("#inbox-btn").click();
	await page.waitForTimeout(1500);
	const box = page.getByRole("dialog").first();
	r.inboxHead = await txt(box.getByRole("heading", { name: /^Retenidos · \d+/ }));
	r.heldItems = await box.locator(".acp-ib-item.is-held").count();
	r.heldLoop = await txt(box.locator(".acp-ib-item.is-held", { hasText: "sin avances" }));
	r.heldCap = await txt(box.locator(".acp-ib-item.is-held", { hasText: "tope" }));
	r.deployExpired = await txt(box.locator(".acp-ib-item.is-held", { hasText: /deploy de \w{7} · vencido/ }));
	r.heldButtons = await box.locator(".acp-ib-item.is-held", { hasText: "sin avances" }).first().getByRole("button").allInnerTexts().catch(() => []);
	await shot("inbox");
	const full = await box.evaluate((e) => e.scrollHeight);
	r.inboxScrollH = full;
	r.errs = errs;
	out[name] = r;
	await page.close();
}
await b.close();
console.log(JSON.stringify(out, null, 1));
