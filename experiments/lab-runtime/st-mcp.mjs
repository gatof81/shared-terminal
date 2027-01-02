#!/usr/bin/env node
// Lab only (#1857, arms A1, C′ and C of lab-runtime-diseno.md): `st` as a
// typed MCP server over stdio, for a Manager without Bash. Dependency-free:
// newline-delimited JSON-RPC 2.0 by hand, like acp-runtime/runner.mjs.
//
// One tool per command the Manager's hook allows (ALLOWED in
// acp-runtime/manager-hook.mjs), `page` excepted. Each call RUNS the real
// bin/st — execFile, argv as an array, never a shell — with ST_URL, ST_TOKEN,
// ST_AGENT, ST_PROFILE and ST_TZ of this process's env. So the routes, the
// refusals, the send's idempotent key (clientId, a hash of what it sends) and
// every line of the output are st's own by construction: nothing here
// formats or calls the API, and a change to st reaches this arm too.
//
// The same limits as the hook: no --work, --task, -f, --all, know add only
// with its text — here by schema (the tools have no such field) and by
// refusing a value st would read as an option (`-f=/etc/x` as a text would be
// taken as -f by st's option parser).
import { execFile } from "node:child_process";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const ST = fileURLToPath(new URL("../../acp-runtime/bin/st", import.meta.url));
const TIMEOUT_MS = 60_000;

const str = (description) => ({ type: "string", description });
const int = (description) => ({ type: "integer", minimum: 1, description });
const bool = (description) => ({ type: "boolean", description });
const obj = (properties = {}, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const PROJECT = str("Un proyecto autorizado, por id o nombre exacto");

// name → [description, inputSchema, argv of st]. The descriptions are st's usage lines.
export const TOOLS = {
	changes: [
		"Qué cambió en un proyecto autorizado; por defecto desde tu última consulta",
		obj({ project: PROJECT, since: str("last, ayer, hoy, <N>d, <N>h o <desde>..<hasta>") }, ["project"]),
		(a) => ["changes", a.project, ...opt("--since", a.since)],
	],
	overview: ["En qué está cada proyecto autorizado: cuentas y tareas bloqueadas", obj(), () => ["overview"]],
	agents: ["Los agentes que ves, su proyecto y a quién podés encargar", obj(), () => ["agents"]],
	status: ["Qué corre cada sesión tuya y del proyecto: tarea, trabajo, PRs, cola, esperas", obj(), () => ["status"]],
	get: ["Un mensaje entero", obj({ id: int("El id del mensaje"), project: PROJECT }, ["id"]), (a) => ["get", String(a.id), ...opt("--project", a.project)]],
	list: ["Tus mensajes", obj(), () => ["list"]],
	send: [
		"Un encargo al responsable de un proyecto (project) o un pedido a un agente (to); una sola de las dos",
		obj(
			{
				to: str("@agente"),
				project: PROJECT,
				text: str("El texto del pedido"),
				notice: bool("Un aviso: no se espera respuesta"),
				again: bool("El mismo envío otra vez, a propósito"),
				type: { type: "string", enum: ["consulta", "propuesta", "ejecucion"], description: "Por defecto consulta; ejecucion queda como borrador que confirma la persona" },
				joint: bool("Una sola respuesta con todos los encargos del pedido"),
				within: str("El plazo de la espera conjunta: 30m, 2h (solo con joint)"),
			},
			["text"],
		),
		(a) => {
			if ((a.to === undefined) === (a.project === undefined)) throw new Refusal("send lleva to o project, uno solo");
			return [
				"send",
				...(a.project !== undefined ? ["--project", a.project] : [a.to]),
				...flag("--notice", a.notice),
				...flag("--again", a.again),
				...opt("--type", a.type),
				...flag("--joint", a.joint),
				...opt("--within", a.within),
				a.text,
			];
		},
	],
	encargos: [
		"Lo que encargaste y cómo quedó; stats: las cuentas desde una fecha",
		obj({
			state: { type: "string", enum: ["abiertos", "hechos", "fallidos", "cancelados"] },
			project: PROJECT,
			stats: bool("Las cuentas del piloto, sin texto"),
			since: str("Con stats: desde esa fecha (AAAA-MM-DD)"),
		}),
		(a) => (a.stats ? ["encargos", "--stats", ...opt("--since", a.since)] : ["encargos", ...(a.state ? [`--${a.state}`] : []), ...opt("--project", a.project)]),
	],
	task_show: [
		"Una tarea con su ruta, hijos, bloqueos, relaciones y sus últimos 10 eventos",
		obj({ id: int("El id de la tarea"), project: PROJECT }, ["id"]),
		(a) => ["task", "show", String(a.id), ...opt("--project", a.project)],
	],
	task_tree: [
		"El árbol del proyecto o de un elemento, con tipo, estado, responsable y progreso",
		obj({ id: int("El id de la tarea raíz; sin él, el tablero"), project: PROJECT }),
		(a) => ["task", "tree", ...(a.id !== undefined ? [String(a.id)] : []), ...opt("--project", a.project)],
	],
	know_search: [
		"Buscar en el conocimiento de tu espacio o de un proyecto autorizado",
		obj({ text: str("Lo que se busca"), project: PROJECT }, ["text"]),
		(a) => ["know", "search", a.text, ...opt("--project", a.project)],
	],
	know_show: ["Una entrada entera del conocimiento", obj({ id: str("k<N>"), project: PROJECT }, ["id"]), (a) => ["know", "show", a.id, ...opt("--project", a.project)]],
	know_add: [
		"Una entrada nueva en el conocimiento de tu espacio (nace por verificar)",
		obj(
			{
				title: str("El título"),
				category: { type: "string", enum: ["decision", "procedure", "fact", "constraint", "known-issue", "preference"] },
				text: str("El texto"),
				source: str("task:<id>, pr:<n|url>, file:<ruta>, url:<https://…> o message:<id>"),
				external: bool("Origen externo"),
				distinct: bool("Confirmar que es distinta de las parecidas"),
			},
			["title", "category", "text"],
		),
		(a) => ["know", "add", a.title, "--category", a.category, "-t", a.text, ...opt("--source", a.source), ...flag("--external", a.external), ...flag("--distinct", a.distinct)],
	],
	wait_at: [
		"Un recordatorio a esa hora (sin Z: la zona de tu perfil)",
		obj({ at: str("AAAA-MM-DDTHH:MM"), text: str("El texto del recordatorio") }, ["at", "text"]),
		(a) => ["wait", "at", a.at, a.text],
	],
	wait_list: ["Tus esperas y recordatorios", obj(), () => ["wait", "list"]],
	wait_cancel: ["Cancelar un recordatorio", obj({ id: int("El id de la espera") }, ["id"]), (a) => ["wait", "cancel", String(a.id)]],
};

export class Refusal extends Error {}
const opt = (name, v) => (v === undefined ? [] : [name, v]);
const flag = (name, v) => (v === true ? [name] : []);

/** st's argv for a call, or a Refusal: the arguments are checked against the schema first. */
export function argvOf(name, args = {}) {
	const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : null;
	if (!tool) throw new Refusal(`${name} no es una herramienta`);
	const { properties, required } = tool[1];
	if (typeof args !== "object" || args === null || Array.isArray(args)) throw new Refusal("los argumentos van en un objeto");
	for (const k of required) if (args[k] === undefined) throw new Refusal(`falta ${k}`);
	for (const [k, v] of Object.entries(args)) {
		const p = properties[k];
		if (!p) throw new Refusal(`${k} no es un argumento de ${name}`);
		if (p.type === "integer" && !(Number.isSafeInteger(v) && v >= 1)) throw new Refusal(`${k} es un entero positivo`);
		if (p.type === "boolean" && typeof v !== "boolean") throw new Refusal(`${k} es true o false`);
		if (p.type === "string") {
			if (typeof v !== "string" || !v.trim()) throw new Refusal(`${k} es un texto no vacío`);
			if (p.enum && !p.enum.includes(v)) throw new Refusal(`${k}: ${p.enum.join(", ")}`);
			// st reads `-x…`/`--x…` as an option wherever it is: -f=<file> would send a file.
			if (/^--?[A-Za-z]/.test(v)) throw new Refusal(`${k} no puede empezar como una opción («${v.split(/[\s=]/)[0]}»)`);
		}
	}
	return tool[2](args);
}

const PART = /\n— parte (\d+) de (\d+): (?:sigue con st page ([0-9a-f]{16}) \d+|fin) —\n?$/;

function st(argv) {
	return new Promise((ok) =>
		execFile(process.execPath, [ST, ...argv], { timeout: TIMEOUT_MS, maxBuffer: 16 << 20 }, (err, stdout, stderr) =>
			ok({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr }),
		),
	);
}

/**
 * A tool call → MCP result. Stdout, then stderr, as the Bash tool shows them.
 * With ST_PROFILE=manager st cuts a long read in parts (pageOutput); MCP has no
 * such limit, so the server reads the other parts itself with `st page` and
 * gives the read whole: «page no hace falta».
 */
export async function call(name, args) {
	let argv;
	try {
		argv = argvOf(name, args);
	} catch (err) {
		if (err instanceof Refusal) return { content: [{ type: "text", text: `Rechazado: ${err.message}` }], isError: true };
		throw err;
	}
	const r = await st(argv);
	let out = r.stdout;
	const first = PART.exec(out);
	if (r.code === 0 && first?.[3]) {
		const parts = [out.slice(0, first.index)];
		for (let n = 2; n <= Number(first[2]); n++) {
			const p = await st(["page", first[3], String(n)]);
			const m = PART.exec(p.stdout);
			if (p.code !== 0 || !m) return { content: [{ type: "text", text: `${parts.join("\n")}\n${p.stdout}${p.stderr}` }], isError: true };
			parts.push(p.stdout.slice(0, m.index));
		}
		out = `${parts.join("\n")}\n`;
	}
	const text = `${out}${r.stderr}`.replace(/\n$/, "") || "(sin salida)";
	return { content: [{ type: "text", text: r.code === 0 ? text : `${text}\nExit code ${r.code}` }], isError: r.code !== 0 };
}

// ── MCP over stdio ────────────────────────────────────────────────────────
// Claude Code reads a tool with `_meta["anthropic/alwaysLoad"]` as never
// deferred behind ToolSearch (claude-agent-sdk sdk.d.ts, McpStdioServerConfig).
// The adapter (claude-agent-acp 0.108.0, mcp-servers.js) drops `alwaysLoad`
// from an ACP `mcpServers` entry, so it goes on each tool here. Measured with
// probe.mjs on 0.108.0: with ToolSearch among the session's tools, the 16 went
// deferred without it and loaded with it. A1's tools (Read, Write, Edit) have
// no ToolSearch — nothing was deferred there either way — and the hook refuses
// it; this keeps the §5 equality from resting on that.
export const listed = () =>
	Object.entries(TOOLS).map(([name, [description, inputSchema]]) => ({ name, description, inputSchema, _meta: { "anthropic/alwaysLoad": true } }));

export async function handle(msg) {
	const { id, method, params } = msg;
	if (id === undefined || id === null) return null; // a notification (initialized, cancelled): nothing to answer
	const result = (r) => ({ jsonrpc: "2.0", id, result: r });
	if (method === "initialize")
		return result({ protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "st", version: "lab-1857" } });
	if (method === "ping") return result({});
	if (method === "tools/list") return result({ tools: listed() });
	if (method === "tools/call") return result(await call(params?.name, params?.arguments ?? {}));
	return { jsonrpc: "2.0", id, error: { code: -32601, message: `método desconocido: ${method}` } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
	const send = (m) => m && process.stdout.write(`${JSON.stringify(m)}\n`);
	for await (const line of createInterface({ input: process.stdin })) {
		if (!line.trim()) continue;
		let msg;
		try {
			msg = JSON.parse(line);
		} catch {
			send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } });
			continue;
		}
		// Calls run concurrently; each answer carries its id.
		handle(msg).then(send, (err) => send({ jsonrpc: "2.0", id: msg.id ?? null, error: { code: -32603, message: err.message } }));
	}
}
