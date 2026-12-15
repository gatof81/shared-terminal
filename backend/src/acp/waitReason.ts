/**
 * acp/waitReason.ts — why a message waits (4.5), worked out on read from the
 * facts the claim judges (AcpAgents.claim); nothing is stored and nothing is
 * decided here: if the two ever differ, the claim is right
 * (`queue.sqlite.test.ts` compares them).
 *
 * The queue is walked in id order, the claim's, with what its older messages
 * will take: an eligible one occupies its session, the checkout and a slot for
 * those behind it. Affinity (which of the free slots takes a key) is not
 * here: it never decides whether a message may run, only where.
 */

export type WaitReason =
	| "claims-paused"
	| "runner-down"
	| "login-needed"
	| "waiting-owner"
	| "session-busy"
	| "checkout-busy"
	| "agent-full"
	| "global-full"
	| "slot-held"
	| "starting";

/** What it waits for, as far as it is known. */
export interface WaitBy {
	messageId?: number;
	questionId?: number;
	conversationId?: string | null;
	work?: string | null;
}

export interface Wait {
	reason: WaitReason;
	by?: WaitBy;
}

/** A message by its place: `key` is its session key (`sessionKey`). */
export interface WaitMessage {
	id: number;
	key: string;
	conversationId: string | null;
	work: string | null;
}

export interface WaitState {
	/** The deploy's claim pause holds (#513): no claim takes anything. */
	claimsPaused: boolean;
	/** The agent's session is stopped, or no runner has given a sign of life. */
	runnerDown: boolean;
	loginNeeded: boolean;
	parallelConversations: boolean;
	maxConcurrency: number;
	/** Messages the whole backend may still start (ACP_MAX_RUNNING − running). */
	globalFree: number;
	running: Array<WaitMessage & { slot: number | null; questionId: number | null }>;
	/** By slot: the session it cannot leave (a process left running there). */
	held: Map<number, { key: string; conversationId: string | null; work: string | null }>;
}

/** Why each message of one agent's queue (in id order) waits. */
export function waitReasons(queue: WaitMessage[], s: WaitState): Wait[] {
	// What runs, then what older messages of the queue are about to take.
	const taken: WaitMessage[] = [...s.running];
	const busySlots = new Set(s.running.map((r) => r.slot));
	const free = Array.from({ length: s.maxConcurrency }, (_, i) => i + 1).filter(
		(n) => !busySlots.has(n),
	);
	let globalFree = s.globalFree;

	const reason = (m: WaitMessage, at: number): Wait => {
		if (s.runnerDown) return { reason: "runner-down" };
		if (s.loginNeeded) return { reason: "login-needed" };
		if (s.claimsPaused) return { reason: "claims-paused" };
		const by = (x: WaitMessage): WaitBy => ({
			messageId: x.id,
			conversationId: x.conversationId,
			work: x.work,
		});
		const inCheckout = (x: WaitMessage) => x.work === null && m.work === null;
		const stops = (x: WaitMessage) =>
			x.key === m.key || (inCheckout(x) && !s.parallelConversations);
		// Its own session's run before another in the checkout.
		const asking =
			s.running.find((r) => r.questionId !== null && r.key === m.key) ??
			s.running.find((r) => r.questionId !== null && stops(r));
		if (asking)
			return {
				reason: "waiting-owner",
				by: { ...by(asking), questionId: asking.questionId as number },
			};
		const ahead =
			queue
				.slice(0, at)
				.reverse()
				.find((x) => x.key === m.key) ?? s.running.find((r) => r.key === m.key);
		if (ahead) return { reason: "session-busy", by: by(ahead) };
		const there = taken.find(stops);
		if (there) return { reason: "checkout-busy", by: by(there) };
		if (taken.length >= s.maxConcurrency) return { reason: "agent-full" };
		if (globalFree <= 0) return { reason: "global-full" };
		const slot = free.find((n) => s.held.get(n)?.key === m.key) ?? free.find((n) => !s.held.has(n));
		if (slot === undefined) {
			const h = s.held.get(free[0]);
			return {
				reason: "slot-held",
				...(h ? { by: { conversationId: h.conversationId, work: h.work } } : {}),
			};
		}
		free.splice(free.indexOf(slot), 1);
		taken.push(m);
		globalFree--;
		return { reason: "starting" };
	};
	return queue.map(reason);
}
