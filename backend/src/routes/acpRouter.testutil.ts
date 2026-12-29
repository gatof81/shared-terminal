/**
 * routes/acpRouter.testutil.ts — the /api/acp router's dependencies for a
 * test, all of them as production has them: the real classes, over a Docker
 * that refuses every call and a shared store whose files live where no test
 * writes (its rows are the test database's). A test that needs one for real
 * passes it in `over`.
 *
 * Import it dynamically, after the test's mocks and env, as the router itself.
 */
import { AgentDisk } from "../acp/agentDisk.js";
import { AgentSkills } from "../acp/agentSkills.js";
import type { AcpAgents } from "../acp/agents.js";
import { SharedStore } from "../acp/shared.js";
import type { AcpWorks } from "../acp/works.js";
import type { AcpRouterDeps } from "./acp.js";

const noDocker = {
	runningContainerId: async () => null,
	execCapture: async () => {
		throw new Error("no docker in this harness");
	},
} as never;

export function acpRouterDeps(
	acp: AcpAgents,
	works: AcpWorks,
	over: Partial<Omit<AcpRouterDeps, "acp" | "works">> = {},
): AcpRouterDeps {
	return {
		acp,
		works,
		shared: new SharedStore("/nonexistent", 10 * 1024 * 1024),
		disk: new AgentDisk(noDocker),
		skills: new AgentSkills(noDocker),
		// Its routes are registered; no test of this router calls them.
		browsers: {} as never,
		...over,
	};
}
