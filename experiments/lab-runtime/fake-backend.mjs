// Lab only (#1857): a stand-in for /api/acp with just what the st server's
// tools read, in the shapes bin/st prints. Records every request (method,
// path with its query, body, bearer) in `requests`. `big: true` makes
// /changes?project= long enough for st to cut it in parts (PAGE_BYTES).
import { createServer } from "node:http";

const task = { id: 7, type: "task", status: "doing", priority: "normal", title: "Tarea de prueba", version: 3, parentId: null, assignee: "dev" };
const entry = { id: 3, state: "current", category: "fact", projectId: null, title: "Un hecho", author: "owner", text: "texto\nde dos líneas", version: 1, source: { kind: "none" } };
const reminder = { id: 11, kind: "at", ref: "2027-01-03T09:00:00.000Z", label: "llamar", state: "open" };
const project = { id: "p1", name: "Proyecto", lead: "dev", canSend: true, mode: 2, lastEventAt: "2027-01-02T10:00:00.000Z", pending: { questions: 1 }, unseenTopics: 0, blocked: { total: 1, tasks: [{ id: 7, title: "Tarea de prueba", assignee: "dev", reason: "espera a la persona" }] } };

export function fakeBackend() {
	const state = { requests: [], big: false, clientIds: new Set() };
	const routes = {
		"GET /agents": () => [
			{ name: "ada", projectId: null, runningIn: [], queue: [], waitingFor: [], questions: [], externalWaits: [] },
			{ name: "dev", projectId: "p1" },
		],
		"GET /changes": (q) =>
			q.get("project")
				? {
						project: { name: "Proyecto" },
						since: { kind: "marker", at: "2027-01-01T10:00:00.000Z", conversationTitle: "Etapa 8" },
						until: "2027-01-02T10:00:00.000Z",
						lines: Array.from({ length: state.big ? 400 : 2 }, (_, i) => ({ section: "tasks", label: "hecho", at: "2027-01-02T09:00:00.000Z", text: `línea ${i} ${"ñ".repeat(60)}`, events: 1 })),
						pending: {},
						unseenTopics: 0,
					}
				: { projects: [project] },
		"GET /works": () => [],
		"GET /tasks": () => ({ open: [task], done: [] }),
		"GET /messages": () => [{ id: 1, kind: "request", from_id: "owner", to_id: "ada", state: "done", body: "hola" }],
		"GET /messages/5": () => ({ id: 5, kind: "request", from_id: "owner", to_id: "ada", state: "done", body: "hola", project_id: null }),
		"POST /messages": (_, b) => {
			const replayed = state.clientIds.has(b.clientId);
			state.clientIds.add(b.clientId);
			return replayed ? { replayed: true, id: 9, to_id: "dev", state: "pending", notice: b.notice } : { id: 9, to_id: "dev", state: "pending", notice: b.notice, project_id: "p1", request_type: b.type ?? "consulta" };
		},
		"GET /manager/encargos": () => ({
			encargos: [{ id: 9, to: "dev", projectName: "Proyecto", projectId: "p1", state: "done", rootId: 1, origin: { title: "Etapa 8", at: "2027-01-02T09:00:00.000Z" }, type: "consulta", body: "¿en qué está?", resultText: "en review" }],
			more: false,
			drafts: [],
			waits: [],
		}),
		"GET /manager/encargos/stats": () => ({ encargos: { consulta: 1 }, drafts: { confirmed: 0, confirmSecondsMedian: null, discarded: 0, replaced: 0, expired: 0, live: 0 }, waits: { all: 0, deadline: 0, owner: 0, cancelled: 0, open: 0 }, held: 0, apart: 0, woke: 0, avoided: 0 }),
		"GET /tasks/7": () => ({ task, ancestors: [], children: [], events: [{ at: "2027-01-02T09:00:00.000Z", actor: "dev", kind: "moved", data: { to: "doing" } }] }),
		"GET /tasks/7/tree": () => ({ tasks: [task], ancestors: [] }),
		"GET /knowledge": () => ({ entries: [entry] }),
		"GET /knowledge/k3": () => entry,
		"POST /knowledge": (_, b) => ({ ...entry, id: 4, state: "unverified", title: b.title, category: b.category, author: "ada" }),
		"POST /manager/reminders": (_, b) => ({ id: 11, local: "2027-01-03 09:00", timezone: "UTC", text: b.text }),
		"GET /waits": () => [reminder],
		"POST /waits/11/cancel": () => ({ ...reminder, state: "cancelled" }),
	};
	const server = createServer((req, res) => {
		let body = "";
		req.on("data", (d) => (body += d));
		req.on("end", () => {
			const url = new URL(req.url, "http://x");
			const path = url.pathname.replace(/^\/api\/acp/, "");
			const parsed = body ? JSON.parse(body) : null;
			state.requests.push({ method: req.method, path: `${path}${url.search}`, body: parsed, auth: req.headers.authorization });
			const route = routes[`${req.method} ${path}`];
			res.writeHead(route ? 200 : 404, { "content-type": "application/json" });
			res.end(JSON.stringify(route ? route(url.searchParams, parsed) : { error: "not-found" }));
		});
	});
	return { server, state };
}
