// S9 #365 — the board in a real browser against the lab's real backend: what each
// column shows = what the API says, and a change made through the API (as an agent's
// st would) reaches the open board live, without a reload.
import { randomUUID } from "node:crypto";
import { api, check, chromium, browserLogin, BASE, waitFor, sleep } from "./lablib.mjs";
const tag = randomUUID().slice(0, 4);
const pid = (await api("POST", "/api/projects", { name: `Tablero ${tag}`, clientRequestId: randomUUID() })).body.projectId;
const mk = async (b) => { const r = await api("POST", "/api/acp/tasks", b); return r.body.task ?? r.body; };
const show = async (id) => { const r = (await api("GET", `/api/acp/tasks/${id}`)).body; return r.task ?? r; };
const E = await mk({ projectId: pid, title: `Épica ${tag}`, type: "epic" });
const S = await mk({ parentId: E.id, title: `Historia ${tag}`, type: "story" });
const tasks = [];
for (const [st, n] of [["todo", 2], ["doing", 2], ["review", 1]]) for (let i = 0; i < n; i++) {
	const t = await mk({ parentId: S.id, title: `t-${st}-${i}-${tag}`, type: "task" });
	if (st !== "todo") { await api("PATCH", `/api/acp/tasks/${t.id}`, { version: t.version, status: "doing" }); if (st === "review") { const c = await show(t.id); await api("PATCH", `/api/acp/tasks/${t.id}`, { version: c.version, status: "review" }); } }
	tasks.push({ ...t, want: st });
}
const b = await chromium.launch(); const page = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
const errs = []; page.on("pageerror", (e) => errs.push(e.message));
await browserLogin(page);
await page.goto(`${BASE}/#/projects/${pid}/tasks`);
await sleep(3000);
const col = async (label) => (await page.locator(`[role=group][aria-label="${label}"]`).allInnerTexts()).join("\n");
const cols = { todo: await col("Por hacer"), doing: await col("En progreso"), review: await col("En revisión") };
const misplaced = tasks.filter((t) => !cols[t.want].includes(t.title)).map((t) => `${t.title}→?`);
check("9.3", "each task in the column of its API status", misplaced.length === 0, misplaced.join(" ") || Object.fromEntries(Object.entries(cols).map(([k, v]) => [k, v.split("\n").filter((l) => l.startsWith("t-")).length])));
await page.screenshot({ path: "/tmp/e55r/s13/board-0.png" });
// a change through the API reaches the open board live
const mv = tasks[0]; const cur = await show(mv.id);
await api("PATCH", `/api/acp/tasks/${mv.id}`, { version: cur.version, status: "doing" });
const live = await waitFor(async () => (await col("En progreso")).includes(mv.title) && !(await col("Por hacer")).includes(mv.title) || null, 15000);
check("9.3", "a status change made through the API moves the card live (no reload)", !!live);
// a new child through the API appears live; progress text agrees with the API
const nt = await mk({ parentId: S.id, title: `nueva-${tag}`, type: "task" });
const appears = await waitFor(async () => (await col("Por hacer")).includes(nt.title) || null, 15000);
check("9.3", "a task created through the API appears live", !!appears);
const tree = (await api("GET", `/api/acp/tasks/${E.id}`)).body;
const prog = (tree.task ?? tree).progress;
// the progress line is refreshed by the task frames: give it a few seconds
const shown = await waitFor(async () => (await page.locator("body").innerText()).includes(`${prog.done} de ${prog.total}`) || null, 10000);
check("9.3", "the epic's progress on screen = the API's (live)", !!shown, { api: prog });
await page.screenshot({ path: "/tmp/e55r/s13/board-1.png" });
check("9.3", "no page errors", errs.length === 0, errs.join(" | "));
await b.close();
