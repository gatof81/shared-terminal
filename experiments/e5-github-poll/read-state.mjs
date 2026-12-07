#!/usr/bin/env node
// Spike 5B (#1019, task #207) — DISPOSABLE prototype of the GitHub state reader.
// Not product code: no tests, no retries, no backoff. It answers one question:
// can the backend decide an explicit wait ("required checks of PR N on its
// current head", "PR N merged", "run X completed") from a handful of
// conditional GETs, with a read-only token, without admin rights?
//
//   GH_TOKEN=… node read-state.mjs <owner/repo> <pr> [--cache file] [--runs]
//
// The token is read from the environment and never printed. The ETag cache is a
// JSON file (url → {etag, body}); a second run against an unchanged PR answers
// with 304s, and the script prints how much core quota each run spent
// (x-ratelimit-used before/after, read from the first and last answers).

import { existsSync, readFileSync, writeFileSync } from "node:fs";

const [repo, prArg, ...rest] = process.argv.slice(2);
if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^\d+$/.test(prArg ?? "")) {
	console.error("usage: GH_TOKEN=… node read-state.mjs <owner/repo> <pr> [--cache file] [--runs]");
	process.exit(2);
}
const token = process.env.GH_TOKEN;
if (!token) {
	console.error("GH_TOKEN is not set");
	process.exit(2);
}
const cacheFile = rest.includes("--cache") ? rest[rest.indexOf("--cache") + 1] : null;
const withRuns = rest.includes("--runs");
const cache = cacheFile && existsSync(cacheFile) ? JSON.parse(readFileSync(cacheFile, "utf8")) : {};

const calls = [];
async function get(path) {
	const url = `https://api.github.com/${path}`;
	const prior = cache[url];
	const res = await fetch(url, {
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
			...(prior ? { "If-None-Match": prior.etag } : {}),
		},
	});
	calls.push({
		path,
		status: res.status,
		used: Number(res.headers.get("x-ratelimit-used")),
		remaining: Number(res.headers.get("x-ratelimit-remaining")),
		needs: res.headers.get("x-accepted-github-permissions"),
	});
	if (res.status === 304) return prior.body;
	const body = await res.json();
	if (!res.ok) return { error: res.status, message: body.message, needs: res.headers.get("x-accepted-github-permissions") };
	const etag = res.headers.get("etag");
	if (etag) cache[url] = { etag, body };
	return body;
}

const SUCCESS = new Set(["success", "neutral", "skipped"]);

// ── 1. The PR: head (the commit a wait follows), base, merged ───────────────
const pr = await get(`repos/${repo}/pulls/${prArg}`);
if (pr.error) {
	console.log(JSON.stringify({ error: "pull", ...pr }, null, 2));
	process.exit(1);
}
const head = pr.head.sha;
const base = pr.base.ref;

// ── 2. Required checks of the BASE branch, without admin ────────────────────
// GET /branches/<b> (contents=read) carries classic protection's
// required_status_checks; GET /rules/branches/<b> (metadata=read) the active
// rulesets' required checks. /branches/<b>/protection needs administration=read.
const branch = await get(`repos/${repo}/branches/${encodeURIComponent(base)}`);
const rules = await get(`repos/${repo}/rules/branches/${encodeURIComponent(base)}`);
const required = new Map(); // context → app id (null = any)
for (const c of branch.protection?.required_status_checks?.checks ?? [])
	required.set(c.context, c.app_id ?? null);
for (const r of Array.isArray(rules) ? rules : [])
	if (r.type === "required_status_checks")
		for (const c of r.parameters?.required_status_checks ?? [])
			required.set(c.context, c.integration_id ?? null);

// ── 3. What ran on the head: check runs (latest per name) + commit statuses ─
const runs = [];
for (let page = 1; ; page++) {
	const r = await get(`repos/${repo}/commits/${head}/check-runs?filter=latest&per_page=100&page=${page}`);
	if (r.error) break;
	runs.push(...r.check_runs);
	if (runs.length >= r.total_count || r.check_runs.length === 0) break;
}
const status = await get(`repos/${repo}/commits/${head}/status`);

const verdicts = [...required].map(([context, appId]) => {
	const cr = runs.find((x) => x.name === context && (appId === null || x.app?.id === appId));
	if (cr)
		return {
			context,
			source: "check-run",
			state: cr.status !== "completed" ? "pending" : SUCCESS.has(cr.conclusion) ? "success" : "failure",
			detail: cr.conclusion ?? cr.status,
			url: cr.html_url,
		};
	// A commit status carries no app id in this answer: matched by context only.
	const st = status.statuses?.find((s) => s.context === context);
	if (st)
		return {
			context,
			source: "status",
			state: st.state === "pending" ? "pending" : st.state === "success" ? "success" : "failure",
			detail: st.state,
			url: st.target_url,
		};
	return { context, source: null, state: "missing" };
});
const requiredState = verdicts.some((v) => v.state === "failure")
	? "failure"
	: verdicts.every((v) => v.state === "success")
		? "success"
		: "pending";

// ── 4. Optional: workflow runs and deployments of the head ──────────────────
let actions = null;
let deployments = null;
if (withRuns) {
	const wr = await get(`repos/${repo}/actions/runs?head_sha=${head}&per_page=20`);
	actions = wr.error ? wr : wr.workflow_runs.map((w) => ({ id: w.id, name: w.name, event: w.event, status: w.status, conclusion: w.conclusion }));
	const d = await get(`repos/${repo}/deployments?sha=${head}&per_page=10`);
	deployments = d.error ? d : d.map((x) => ({ id: x.id, environment: x.environment }));
}

if (cacheFile) writeFileSync(cacheFile, JSON.stringify(cache));
const first = calls[0];
const last = calls.at(-1);
console.log(
	JSON.stringify(
		{
			pr: { number: pr.number, state: pr.state, merged: pr.merged, mergedAt: pr.merged_at, mergeCommit: pr.merged ? pr.merge_commit_sha : null, head, base },
			required: { state: requiredState, checks: verdicts },
			actions,
			deployments,
			calls: calls.map((c) => `${c.status} ${c.path} (${c.needs})`),
			quota: { requests: calls.length, notModified: calls.filter((c) => c.status === 304).length, coreUsedDelta: last.used - first.used, remaining: last.remaining },
		},
		null,
		2,
	),
);
