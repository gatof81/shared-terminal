/**
 * acp/runnerFiles.ts — the runner package's files, copied from acp-runtime/ to
 * <runtimeDir>/st (AcpAgents.installRunnerFiles). A module of its own, with no
 * imports, so the image check of CI (`backend-image`) can read it from dist/
 * and prove every one of them reached the image.
 *
 * Each one needs its `!acp-runtime/<file>` line in .dockerignore (an
 * allowlist): a file missing from the image fails the install of every
 * runner at deploy (#519). `runnerFiles.test.ts` ties the two.
 *
 * In this order: a runner restarts when runner.mjs changes, and on restart it
 * imports authWait.mjs, checkout.mjs, header.mjs, manager.mjs and prune.mjs — which must
 * already be the new ones, like reference.sh, which checkout.mjs reads then (#1710); and a Manager's session names manager-hook.mjs,
 * which must exist before the runner that names it.
 */
export const RUNNER_FILES = [
	"authWait.mjs",
	"checkout.mjs",
	"header.mjs",
	"manager-hook.mjs",
	"manager.mjs",
	"prune.mjs",
	"reference.sh",
	"runner.mjs",
	"bin/st",
	"package.json",
] as const;
