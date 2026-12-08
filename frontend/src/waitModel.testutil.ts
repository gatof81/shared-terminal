// A wait as the API answers it, for the tests (waitModel, acpModel).
import type { ExternalWait } from "./api.js";

export function wait(id: number, w: Partial<ExternalWait> = {}): ExternalWait {
	return {
		id,
		projectId: "p",
		agent: "developer",
		context: null,
		conversationId: null,
		taskId: null,
		messageId: null,
		kind: "pr-checks",
		ref: "412",
		state: "open",
		reason: null,
		declaredSha: null,
		headSha: null,
		observed: null,
		checkedAt: null,
		readError: null,
		outcome: null,
		outcomeSha: null,
		outcomeAt: null,
		failed: null,
		total: null,
		result: null,
		delivery: null,
		deliveryNote: null,
		reviewedAt: null,
		createdAt: "2026-12-07T13:00:00.000Z",
		expiresAt: "2026-12-08T13:00:00.000Z",
		closedAt: null,
		...w,
	};
}
