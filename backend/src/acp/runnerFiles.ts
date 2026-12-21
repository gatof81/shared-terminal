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
 * imports authWait.mjs, header.mjs and prune.mjs — which must already be the new ones.
 */
export const RUNNER_FILES = [
	"authWait.mjs",
	"header.mjs",
	"prune.mjs",
	"runner.mjs",
	"bin/st",
	"package.json",
] as const;
