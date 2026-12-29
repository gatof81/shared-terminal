/**
 * acp/refusal.ts — what a service of acp/ answers when it refuses: the HTTP
 * status, the code and its detail. Every refusal class of acp/ extends it, and
 * routes/acp.ts's `wrap` is its one mapper to `{ error: code, ...detail }`: a
 * new class needs no `catch` of its own, and none can turn a 4xx into a 500.
 */
export class AcpRefusal extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		readonly detail: Record<string, unknown> = {},
	) {
		super(code);
	}
}
