/**
 * scenes.ts — mock states shared by the visual baselines (visual.spec.ts)
 * and the README's screenshots (readme/shots.spec.ts). A spec file cannot
 * import another spec (its tests would register twice), so what both stage
 * lives here.
 */

import { CONV_IDS, type MockBackend, PROJECT_IDS, PROJECT_SESSION_IDS } from "./mockBackend.js";

const at = (sec: number) => new Date(Date.parse("2026-10-31T10:00:00Z") + sec * 1000).toISOString();

/**
 * «Mejoras del backend» with what a topic shows (3B F2): a post to the
 * whole team with one row per recipient in three states, a consult whose
 * answer came late (nested, and only referred to at the end), and an
 * interrupted message (unless `interrupted: false`); @qa joins the project
 * for a team of three.
 */
export function topicStates(backend: MockBackend, { interrupted = true } = {}): void {
	backend.enableConversations();
	const dev = backend.acpAgents.find((a) => a.name === "dev")!;
	backend.acpAgents.push({
		...dev,
		name: "qa",
		sessionId: PROJECT_SESSION_IDS.designer,
		running: [],
		pending: 0,
		runningIn: [],
		queue: [],
	});
	const c = CONV_IDS.backend;
	const web = PROJECT_IDS.web;
	const consult = backend.addAcpMessage({
		from_id: "arq",
		to_id: "dev",
		body: "¿El esquema de sesiones admite una por tema?",
		project_id: web,
		conversation_id: c,
		depth: 1,
		state: "done",
		result_text: "Sí: la clave pasa a ser (agente, tema); los trabajos no cambian.",
		created_at: at(1000),
		finished_at: at(1400),
	});
	for (const [to, state, result] of [
		["arq", "running", null],
		["dev", "pending", null],
		["qa", "done", "Corrí la suite 3 veces: verde."],
	] as const)
		backend.addAcpMessage({
			to_id: to,
			body: "Mañana reviso el prototipo con ustedes: anoten acá lo que los bloquea.",
			client_id: "team-post",
			team: 1,
			project_id: web,
			conversation_id: c,
			state,
			result_text: result,
			created_at: at(1100),
			finished_at: result ? at(1300) : null,
		});
	backend.addAcpMessage({
		from_id: "dev",
		to_id: "arq",
		kind: "reply",
		reply_to: consult.id,
		body: "Sí: la clave pasa a ser (agente, tema); los trabajos no cambian.",
		project_id: web,
		conversation_id: c,
		depth: 1,
		created_at: at(1400),
	});
	if (interrupted) {
		const cut = backend.addAcpMessage({
			to_id: "qa",
			body: "@qa medí también la variante sin shards.",
			project_id: web,
			conversation_id: c,
			state: "uncertain",
			note: "se reinició el runner de @qa",
			created_at: at(1500),
			finished_at: at(1550),
		});
		// What the review shows besides the cut: its last activity and the report.
		backend.acpActivity = {
			qa: [
				{
					seq: 1,
					at: at(1540),
					messageId: cut.id,
					kind: "tool",
					toolCallId: "t1",
					title: "Bash",
					detail: "npm run test:e2e -- --shard=1/1",
					status: "in_progress",
				},
			],
		};
		backend.addAcpMessage({
			from_id: "system",
			to_id: "qa",
			body: "Tu ejecución anterior se interrumpió: informá de solo lectura qué quedó hecho.",
			project_id: web,
			conversation_id: c,
			recovery_of: cut.id,
			state: "done",
			result_text: "Llegué a lanzar 1 corrida sin shards; no hice commits ni cambié archivos.",
			created_at: at(1560),
			finished_at: at(1580),
		});
	}
	const conv = backend.acpConversations.find((x) => x.id === c)!;
	conv.readAt = at(1799);
	conv.recipients = { team: true };
}
