// Import cycles (#1518). The graph measured is the one that runs: no
// `import type` (TypeScript erases it) and no tests. An import cycle only
// works while nobody reads a binding during module evaluation.
//
// The cycles that existed when the rule landed are frozen in
// .dependency-cruiser-known-violations.json, each with the task that
// removes it; the cut shrinks that file in the same PR. A new cycle is
// cut, not added there — accepting one is @architect's call.
//
//   acp/agents → acp/changes → acp/digest → acp/externalWaits: #1515.
//   auth → groups → sessionManager: goes with the multi-user removal (X1).
//   acp/knowledge ↔ acp/search: task to be opened by @architect.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
	forbidden: [
		{
			name: "no-circular",
			severity: "error",
			comment: "Import cycle: cut it (a leaf module, or a callback). See the header of this file.",
			from: {},
			to: { circular: true },
		},
	],
	options: {
		tsPreCompilationDeps: false,
		tsConfig: { fileName: "tsconfig.json" },
		exclude: { path: "\\.(test|testutil|smoke)\\.ts$" },
	},
};
