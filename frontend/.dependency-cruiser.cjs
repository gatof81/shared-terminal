// Import cycles (#1518). The graph measured is the one that runs: no
// `import type` (TypeScript erases it) and no tests. An import cycle among
// modules that evaluate code at load only works while nobody reads a
// binding during module evaluation — the 46-module one through main.ts
// did, by luck, until sessionState.ts broke it.
//
// The cycles that existed when the rule landed are frozen in
// .dependency-cruiser-known-violations.json, each with the task that
// removes it; the cut shrinks that file in the same PR. A new cycle is
// cut, not added there — accepting one is @architect's call.
//
//   acpInbox → taskActions/topicActions → taskParts/taskHierActions → acpInbox
//     (5 modules): openInbox to a leaf module, card/warnBox/write out of
//     taskActions — note of #1518, task named by @architect.
//   newSession ↔ sessionCore (openBootstrapLogModal): #1520.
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
		exclude: { path: "\\.test\\.ts$" },
	},
};
