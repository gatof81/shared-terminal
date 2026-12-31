/**
 * acp/managerSend.ts — the Manager asks a project for work (Etapa 8C §4.1).
 *
 * POST /messages with the Manager's credential comes here instead of the
 * common path. The Manager writes to ONE agent of a project on its list whose
 * asking the person turned on, and only from a turn born of a message of the
 * person: the request lives in a topic of that project (X, one per root and
 * project) and its reply goes back to the person's conversation with the
 * Manager (T, `reply_conversation_id`), where the reply trigger writes it.
 * Nothing of the person's message travels with it, and no authority: no task,
 * work, attachment, team or second recipient.
 *
 * The checks go in the order of the spec's table, each answering before
 * anything is written; what a concurrent change can invalidate (the list, the
 * recipient's project, X, one request per root and project, the cap) is
 * checked again IN the INSERT (AcpAgents.managerSend).
 */

import { type AcpAgents, type AgentRow, MANAGER_REQUESTS_MAX, type MessageRow } from "./agents.js";
import type { AcpConversations } from "./conversations.js";
import { redactSecrets } from "./projectSecrets.js";

export interface ManagerSendInput {
	to: unknown;
	project: unknown;
	body: string;
	notice: boolean;
	again: boolean;
	/** The client's key (`st send`: a hash of what it sends), still unscoped. */
	clientId: string | null;
}

type Answer = { status: number; body: Record<string, unknown> };

/** Fields the Manager's send never takes: what would carry authority or another place (8C §4.1, N3). */
const PLAIN_ONLY = ["task", "work", "conversationId", "team", "projectId", "attachments"];

/** 403 `manager-plain-send` when the body is not one plain message to one agent or one project. */
export function managerShapeRefusal(raw: Record<string, unknown>): Answer | null {
	const has = (k: string) => raw[k] !== undefined && raw[k] !== null;
	const one = has("to") !== has("project");
	if (PLAIN_ONLY.some(has) || Array.isArray(raw.to) || !one)
		return {
			status: 403,
			body: {
				error: "manager-plain-send",
				message:
					"el Manager encarga un mensaje a un agente (@nombre) o al responsable de un proyecto (--project), sin tarea, trabajo, adjuntos ni tema",
			},
		};
	return null;
}

const stateOf = (m: MessageRow) => (m.cancelled_at ? "cancelled" : m.state);

export async function managerSend(
	deps: { acp: AcpAgents; conversations: AcpConversations },
	agent: AgentRow,
	key: string,
	input: ManagerSendInput,
): Promise<Answer> {
	const { acp, conversations } = deps;
	const owner = agent.owner_user_id;
	const cur = await acp.runningIn(agent, key);
	if (!cur)
		return {
			status: 409,
			body: {
				error: "execution-ended",
				message: "the message this process was started for is no longer running: nothing was sent",
			},
		};
	// Only a turn whose root is the person's own message, in a conversation: a
	// digest, a reminder or anything else Shared Terminal starts is no request
	// of hers (8D), and the request's mark must be true. A reply or a recovery
	// report of such a turn carries its root, so it may send — only `again` to a
	// project already asked under that root (manager-not-person-turn below).
	const rootId = cur.root_id ?? cur.id;
	const root = rootId === cur.id ? cur : await acp.message(owner, rootId);
	if (!root || root.from_id !== "owner" || !root.conversation_id || !cur.conversation_id)
		return {
			status: 403,
			body: {
				error: "manager-no-request",
				message:
					"solo encargás en un turno que nació de un mensaje de la persona: no se envió nada",
			},
		};

	// The recipient: an agent of a project on the list, by name, or that
	// project's lead. Every miss is the same 400, with the names it may use.
	const listed = await acp.managerProjects(owner);
	const all = await acp.list(owner);
	const allowed = new Set(listed.map((p) => p.projectId));
	const usable = all
		.filter(
			(a) => a.agent_id !== agent.agent_id && a.project_id !== null && allowed.has(a.project_id),
		)
		.map((a) => a.name);
	const unknown = (name: string): Answer => ({
		status: 400,
		body: { error: "unknown-recipient", name, agents: usable },
	});
	let target: AgentRow | undefined;
	if (input.project !== undefined && input.project !== null) {
		const want = String(input.project);
		const p = listed.find((x) => x.projectId === want) ?? listed.find((x) => x.name === want);
		if (!p) return unknown(want);
		const lead = await acp.projectLead(owner, p.projectId);
		target = all.find((a) => a.name === lead && a.project_id === p.projectId);
		if (!target)
			return {
				status: 409,
				body: {
					error: "no-lead",
					project: p.name,
					agents: all.filter((a) => a.project_id === p.projectId).map((a) => a.name),
					message: `el proyecto «${p.name}» no tiene responsable: encargale a un agente por su nombre`,
				},
			};
	} else {
		const name = String(input.to ?? "").replace(/^@/, "");
		target = all.find((a) => a.name === name);
		if (
			!target ||
			target.agent_id === agent.agent_id ||
			target.project_id === null ||
			!allowed.has(target.project_id)
		)
			return unknown(name);
	}
	const projectId = target.project_id as string;
	const project = listed.find((p) => p.projectId === projectId);
	if (!project?.canSend)
		return {
			status: 403,
			body: {
				error: "manager-send-off",
				project: project?.name ?? projectId,
				message: `la persona no te habilitó encargarle trabajo a «${project?.name ?? projectId}»: podés leerlo, no escribirle`,
			},
		};

	// The same command repeated in this turn gets its first row back, before
	// the rule of one request per root and project would answer it 409.
	const scoped = input.clientId === null ? null : `x${cur.id}-${input.clientId}`;
	const replay = async (): Promise<Answer | null> => {
		if (scoped === null) return null;
		const p = await acp.byClientId(owner, scoped, target.name);
		if (!p) return null;
		const same =
			p.from_id === agent.name &&
			p.project_id === projectId &&
			p.reply_conversation_id === cur.conversation_id &&
			Boolean(p.notice) === input.notice &&
			p.body === (await redactSecrets(owner, input.body));
		return same
			? { status: 200, body: { ...p, replayed: true } }
			: { status: 409, body: { error: "client-id-reused", id: p.id } };
	};
	const replayed = await replay();
	if (replayed) return replayed;

	const already = (last: MessageRow): Answer => ({
		status: 409,
		body: {
			error: "manager-already-sent",
			id: last.id,
			to: last.to_id,
			conversationId: last.conversation_id,
			state: stateOf(last),
			message: `ya le encargaste esto a «${project.name}» por este pedido de la persona (#${last.id} a @${last.to_id}, ${stateOf(last)}): no se envió otro`,
		},
	});
	const tooMany: Answer = {
		status: 409,
		body: {
			error: "manager-too-many",
			project: project.name,
			message: `ya hay ${MANAGER_REQUESTS_MAX} encargos a «${project.name}» por este pedido de la persona: no se envió nada. Contale a la persona cómo quedó.`,
		},
	};
	const prior = (await acp.managerRequestsOf(owner, agent.name, rootId)).filter(
		(m) => m.project_id === projectId,
	);
	const last = prior.at(-1);
	// A reply of A or a recovery report runs under the person's root, but it is
	// not her asking: what a project wrote must not open a request to another
	// one (8C §4.1). From such a turn the Manager only insists (`--again`) where
	// the person's message already sent it.
	if (!last && cur.from_id !== "owner")
		return {
			status: 403,
			body: {
				error: "manager-not-person-turn",
				project: project.name,
				message: `este turno no es un mensaje de la persona: no podés encargarle algo nuevo a «${project.name}». Proponéselo a la persona; si te lo pide, lo encargás en ese turno. No se envió nada.`,
			},
		};
	if (last && !input.again) return already(last);
	if (prior.length >= MANAGER_REQUESTS_MAX) return tooMany;

	const depth = cur.depth + 1;
	if (depth > acp.config.maxDepth)
		return {
			status: 409,
			body: {
				error: "depth-limit",
				message: `chain of agent requests longer than ${acp.config.maxDepth}: answer with what you have instead of asking further`,
			},
		};
	if ((await acp.chainRequests(owner, rootId)) >= acp.config.maxChain)
		return {
			status: 409,
			body: {
				error: "chain-budget",
				message: `ya hay ${acp.config.maxChain} pedidos entre agentes para un mismo mensaje de la persona: no se envió nada. Informá el estado y esperá a la persona.`,
			},
		};

	const topic = await conversations.originTopic(owner, rootId, projectId, input.body);
	const sent = {
		ownerUserId: owner,
		from: agent.name,
		to: target.name,
		projectId,
		rootId,
		conversationId: topic.id,
		again: input.again,
	};
	const m = await acp.managerSend({
		...sent,
		body: input.body,
		depth,
		clientId: scoped,
		replyConversationId: cur.conversation_id,
		notice: input.notice,
	});
	if (!m) {
		// Two identical sends at once: the other one wrote the row.
		const again = await replay();
		if (again) return again;
		const why = await acp.managerSendRefusal(sent);
		if (why.reason === "gone") return unknown(target.name);
		if (why.reason === "send-off")
			return { status: 403, body: { error: "manager-send-off", project: project.name } };
		if (why.reason === "already") return already(why.last);
		if (why.reason === "too-many") return tooMany;
		return { status: 409, body: { error: "conversation-archived" } };
	}
	// The person, writing in X, speaks to the agent that got the request.
	await conversations.setRecipients(owner, topic.id, { agents: [target.name] });
	return { status: 201, body: { ...m, replayed: false } };
}
