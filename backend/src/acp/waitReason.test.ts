import { describe, expect, it } from "vitest";
import { type WaitMessage, type WaitState, waitReasons } from "./waitReason.js";

const msg = (id: number, where: string): WaitMessage => ({
	id,
	key: where,
	conversationId: where.startsWith("c:") ? where.slice(2) : null,
	work: where.startsWith("w:") ? where.slice(2) : null,
});
const run = (id: number, where: string, slot: number, questionId: number | null = null) => ({
	...msg(id, where),
	slot,
	questionId,
});
const held = (slot: number, where: string): [number, WaitMessage] => [slot, msg(0, where)];
const by = (id: number, where: string) => {
	const { conversationId, work } = msg(id, where);
	return { messageId: id, conversationId, work };
};

type Case = [string, Partial<WaitState>, Array<[number, string]>, Array<string | [string, object]>];
const cases: Case[] = [
	["idle: the oldest starts", {}, [[5, "c:a"]], ["starting"]],
	[
		"down comes first, then the login",
		{ runnerDown: true, loginNeeded: true, running: [run(1, "c:a", 1, 9)] },
		[[5, "c:a"]],
		["runner-down"],
	],
	[
		"a claim pause (#513): everything waits for it, behind only down and login",
		{ claimsPaused: true, maxConcurrency: 2, running: [run(1, "c:a", 1, 9)] },
		[
			[5, "c:a"],
			[6, "w:x"],
		],
		["claims-paused", "claims-paused"],
	],
	[
		"down before the pause",
		{ claimsPaused: true, runnerDown: true },
		[[5, "c:a"]],
		["runner-down"],
	],
	[
		"the login before anything the queue waits for",
		{ loginNeeded: true, running: [run(1, "c:a", 1, 9)] },
		[[5, "c:a"]],
		["login-needed"],
	],
	[
		"its session asks the person (also behind an older one of it)",
		{ running: [run(1, "c:a", 1, 9)] },
		[
			[5, "c:a"],
			[6, "c:a"],
		],
		[
			["waiting-owner", { ...by(1, "c:a"), questionId: 9 }],
			["waiting-owner", { ...by(1, "c:a"), questionId: 9 }],
		],
	],
	[
		"another conversation asks, in the one checkout",
		{ maxConcurrency: 2, running: [run(1, "c:a", 1, 9)] },
		[
			[5, "c:b"],
			[6, "w:x"],
		],
		[["waiting-owner", { ...by(1, "c:a"), questionId: 9 }], "starting"],
	],
	[
		"a question that does not hold it back does not count",
		{ maxConcurrency: 2, parallelConversations: true, running: [run(1, "c:a", 1, 9)] },
		[[5, "c:b"]],
		["starting"],
	],
	[
		"its session runs; the nearest one ahead of it",
		{ running: [run(1, "c:a", 1)] },
		[
			[5, "c:a"],
			[6, "c:a"],
			[7, "c:a"],
		],
		[
			["session-busy", by(1, "c:a")],
			["session-busy", by(5, "c:a")],
			["session-busy", by(6, "c:a")],
		],
	],
	[
		"a requeued message, older than the run of its session",
		{ running: [run(8, "w:x", 1)] },
		[[5, "w:x"]],
		[["session-busy", by(8, "w:x")]],
	],
	[
		"a work runs in its own session whatever its conversation",
		{ maxConcurrency: 2, running: [run(1, "w:x", 1)] },
		[
			[5, "c:a"],
			[6, "w:x"],
		],
		["starting", ["session-busy", by(1, "w:x")]],
	],
	[
		"the checkout: what runs there, and what is about to",
		{ maxConcurrency: 3, running: [run(1, "c:a", 1)] },
		[[5, "c:b"]],
		[["checkout-busy", by(1, "c:a")]],
	],
	[
		"the checkout taken by the older message about to start",
		{ maxConcurrency: 3 },
		[
			[5, "c:a"],
			[6, "c:b"],
		],
		["starting", ["checkout-busy", by(5, "c:a")]],
	],
	[
		"conversations in parallel share it",
		{ maxConcurrency: 3, parallelConversations: true, running: [run(1, "c:a", 1)] },
		[
			[5, "c:b"],
			[6, "c:b"],
			[7, "c:c"],
			[8, "c:d"],
		],
		["starting", ["session-busy", by(5, "c:b")], "starting", "agent-full"],
	],
	[
		"a run in a slot past a lowered cap counts",
		{ maxConcurrency: 1, running: [run(1, "w:x", 3)] },
		[[5, "c:a"]],
		["agent-full"],
	],
	["the backend is full", { globalFree: 0 }, [[5, "c:a"]], ["global-full"]],
	[
		"the backend's last place",
		{ maxConcurrency: 3, globalFree: 1 },
		[
			[5, "w:x"],
			[6, "w:y"],
		],
		["starting", "global-full"],
	],
	[
		"the only free slot is held: its own session starts, another waits for it",
		{ maxConcurrency: 2, running: [run(1, "w:x", 1)], held: new Map([held(2, "c:b")]) },
		[
			[5, "c:a"],
			[6, "c:b"],
		],
		[["slot-held", { conversationId: "b", work: null }], "starting"],
	],
	[
		"a held slot leaves the others free; its own session takes it, not another's slot",
		{ maxConcurrency: 2, held: new Map([held(1, "w:x")]) },
		[
			[5, "w:x"],
			[6, "c:a"],
			[7, "w:y"],
		],
		["starting", "starting", "agent-full"],
	],
];

describe("waitReasons", () => {
	it.each(cases)("%s", (_name, state, queue, want) => {
		expect(
			waitReasons(
				queue.map(([id, where]) => msg(id, where)),
				{
					claimsPaused: false,
					runnerDown: false,
					loginNeeded: false,
					parallelConversations: false,
					maxConcurrency: 1,
					globalFree: 6,
					running: [],
					held: new Map(),
					...state,
				},
			),
		).toEqual(
			want.map((w) => (typeof w === "string" ? { reason: w } : { reason: w[0], by: w[1] })),
		);
	});
});
