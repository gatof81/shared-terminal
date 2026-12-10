#!/usr/bin/env node
// A simulated GitHub for Etapa 5D (#223): the part of the API the wait reader
// (backend/src/acp/externalWaits.ts) reads, with a state the test programs.
// Lab only: it listens on 127.0.0.1 and the backend reaches it through
// ACP_GITHUB_API_URL (#1019, addendum 1). Nothing here talks to GitHub.
//
// Read side (what the backend calls, with `Authorization: Bearer <token>`):
//   POST /graphql                               the PR query (rateLimit + pullRequest + rollup)
//   GET  /repos/:o/:r                           the repo (visibility check)
//   GET  /repos/:o/:r/branches/:b               classic protection's required checks
//   GET  /repos/:o/:r/rules/branches/:b         rulesets' required checks
//   GET  /repos/:o/:r/actions/runs/:id          a workflow run
//   GET  /repos/:o/:r/compare/:a...:b           {status}
//   GET  /repos/:o/:r/actions/runs?head_sha=     the head's workflow runs (#263)
//   GET  /repos/:o/:r/actions/runs/:id/jobs      a run's jobs (latest attempt)
//   GET  /repos/:o/:r/deployments?environment=&sha=   newest first (#338)
//   GET  /repos/:o/:r/deployments/:id/statuses   newest first
//   GET  /repos/:o/:r/pulls, commits/:sha/check-runs (403 with forbidCheckRuns), commits/:sha/status   (#335 diagnosis)
// REST answers carry an ETag; `If-None-Match` with it answers 304 (no quota).
// Every answer carries x-ratelimit-remaining/-reset; a 200 spends one point.
//
// Control side (the test, no auth), under /_sim:
//   POST /_sim/reset                            empty state, log and faults
//   POST /_sim/repo   {repo, tokens[], required?: {branch: [{context, app_id}]}, rules?: {branch: [...]}}
//   POST /_sim/pr     {repo, n, ...fields}      merged into the PR (see newPr)
//   POST /_sim/checks {repo, n, contexts[]}     replaces the head's rollup
//   POST /_sim/run    {repo, id, ...fields}
//   POST /_sim/compare {repo, base, head, status}
//   POST /_sim/actions {repo, head, runs: [{id, jobs: [{id, name, status, conclusion}]}]}  replaces the head's runs
//   POST /_sim/deploy  {repo, id, sha?, environment?, state}  a new deployment (id unseen) or a new latest status
//   /_sim/pr also takes rollupState (the rollup's aggregate: SUCCESS|FAILURE|ERROR|PENDING|EXPECTED)
//   POST /_sim/fault  {match, mode, times, repo?} (times -1 = until cleared) mode: timeout|500|reset|401|403|quota|retry-after|graphql-forbidden
//   POST /_sim/quota  {remaining, resetInS, token?}  a token's quota (GitHub counts per token); none = every token
//   /_sim/repo also takes forbidCheckRuns: true — a fine-grained PAT: 200, each CheckRun node null + FORBIDDEN at its path
//   GET  /_sim/log[?since=<seq>]                every read request: seq, t, method, path, token label, status
//   GET  /_sim/state
//   PORT=20401 node ghsim.mjs
import { createHash } from "node:crypto";
import { createServer } from "node:http";

const PORT = Number(process.env.PORT ?? 20401);
let S;
let LOG;
let FAULTS;
let QUOTA;
let QUOTAS; // token → {remaining, reset}
let CUR; // the quota of the request being answered
let SEQ = 0;
const held = new Set(); // sockets held open by a `timeout` fault
function reset() {
	S = { repos: {} };
	LOG = [];
	FAULTS = [];
	QUOTA = { remaining: 5000, reset: Math.floor(Date.now() / 1000) + 3600 };
	QUOTAS = new Map();
	CUR = QUOTA;
	for (const s of held) s.destroy();
	held.clear();
}
reset();

const newPr = (n) => ({
	n,
	state: "OPEN",
	merged: false,
	head: "0".repeat(40),
	base: "main",
	mergeCommit: null,
	// The rollup's commit; by default the head (a lagging rollup = another oid).
	rollupOid: null,
	rollupState: null,
	hasNextPage: false,
	contexts: [],
});
const repoOf = (name) => {
	const r = S.repos[name];
	if (!r) throw Object.assign(new Error(`no repo ${name}`), { status: 400 });
	return r;
};
const tokenLabel = (auth) => {
	const t = /^Bearer (.+)$/.exec(auth ?? "")?.[1];
	if (!t) return null;
	for (const [name, r] of Object.entries(S.repos)) if (r.tokens.includes(t)) return `${t.slice(0, 6)}…(${name})`;
	return `${t.slice(0, 6)}…(unknown)`;
};
const tokenOk = (auth, repo) => {
	const t = /^Bearer (.+)$/.exec(auth ?? "")?.[1];
	return t && S.repos[repo]?.tokens.includes(t);
};
const tokenKnown = (auth) => {
	const t = /^Bearer (.+)$/.exec(auth ?? "")?.[1];
	return t && Object.values(S.repos).some((r) => r.tokens.includes(t));
};

function graphqlNode(c) {
	if (c.type === "status")
		return {
			__typename: "StatusContext",
			context: c.name,
			state: c.state,
			targetUrl: c.targetUrl ?? null,
			isRequired: Boolean(c.isRequired),
		};
	return {
		__typename: "CheckRun",
		databaseId: c.databaseId ?? null,
		name: c.name,
		status: c.status,
		conclusion: c.conclusion ?? null,
		isRequired: Boolean(c.isRequired),
		checkSuite: { app: { databaseId: c.appId ?? 15368 } },
	};
}

function send(res, status, body, extra = {}) {
	const text = body === undefined ? "" : JSON.stringify(body);
	res.writeHead(status, {
		"content-type": "application/json",
		"x-ratelimit-remaining": String(CUR.remaining),
		"x-ratelimit-reset": String(CUR.reset),
		...extra,
	});
	res.end(text);
	return status;
}

/** A fault matching this request (consumes one use); null = none. */
function fault(path, repo) {
	const i = FAULTS.findIndex((f) => new RegExp(f.match).test(path) && f.times !== 0 && (!f.repo || f.repo === repo));
	if (i < 0) return null;
	const f = FAULTS[i];
	if (f.times > 0) f.times--;
	return f.mode;
}

function read(req, res, body) {
	const url = new URL(req.url, "http://x");
	const path = decodeURIComponent(url.pathname);
	const auth = req.headers.authorization;
	const v = body?.variables;
	const reqRepo = path === "/graphql" ? `${v?.owner}/${v?.name}` : (/^\/repos\/([^/]+\/[^/]+)/.exec(path)?.[1] ?? null);
	const tok = /^Bearer (.+)$/.exec(auth ?? "")?.[1] ?? "-";
	if (!QUOTAS.has(tok)) QUOTAS.set(tok, { remaining: QUOTA.remaining, reset: QUOTA.reset });
	CUR = QUOTAS.get(tok);
	// Like GitHub: past its reset time a token's quota is full again.
	if (CUR.reset * 1000 <= Date.now()) Object.assign(CUR, { remaining: 5000, reset: Math.floor(Date.now() / 1000) + 3600 });
	const mode = fault(path, reqRepo);
	if (mode === "timeout") {
		held.add(req.socket);
		return "timeout";
	}
	if (mode === "reset") {
		req.socket.destroy();
		return "reset";
	}
	if (mode === "500") return send(res, 502, { message: "Server Error" });
	if (mode === "401") return send(res, 401, { message: "Bad credentials" });
	if (mode === "403") return send(res, 403, { message: "Resource not accessible by personal access token" });
	if (mode === "quota") {
		CUR.remaining = 0;
		return send(res, 403, { message: "API rate limit exceeded" });
	}
	if (mode === "retry-after") return send(res, 403, { message: "secondary rate limit" }, { "retry-after": "2" });
	if (!tokenKnown(auth)) return send(res, 401, { message: "Bad credentials" });
	if (CUR.remaining <= 0) return send(res, 403, { message: "API rate limit exceeded" });

	if (path === "/graphql" && req.method === "POST") {
		CUR.remaining--;
		const { owner, name, n } = body?.variables ?? {};
		const repo = `${owner}/${name}`;
		const rateLimit = { remaining: CUR.remaining, resetAt: new Date(CUR.reset * 1000).toISOString() };
		if (mode === "graphql-forbidden")
			return send(res, 200, { data: { rateLimit, repository: null }, errors: [{ type: "FORBIDDEN", path: ["repository"] }] });
		if (!tokenOk(auth, repo) || !S.repos[repo])
			return send(res, 200, {
				data: { rateLimit, repository: null },
				errors: [{ type: "NOT_FOUND", path: ["repository"], message: `Could not resolve to a Repository with the name '${repo}'.` }],
			});
		const pr = S.repos[repo].prs[n];
		if (!pr)
			return send(res, 200, {
				data: { rateLimit, repository: { pullRequest: null } },
				errors: [{ type: "NOT_FOUND", path: ["repository", "pullRequest"] }],
			});
		const forbid = S.repos[repo].forbidCheckRuns;
		const nodes = pr.contexts.map((c) => (forbid && c.type !== "status" ? null : graphqlNode(c)));
		const hidden = nodes.flatMap((x, i) => (x === null ? [{ type: "FORBIDDEN", path: ["repository", "pullRequest", "commits", "nodes", 0, "commit", "statusCheckRollup", "contexts", "nodes", i], message: "Resource not accessible by personal access token" }] : []));
		return send(res, 200, {
			...(hidden.length ? { errors: hidden } : {}),
			data: {
				rateLimit,
				repository: {
					pullRequest: {
						state: pr.state,
						merged: pr.merged,
						url: pr.url ?? `https://github.com/${repo}/pull/${n}`,
						headRefOid: pr.head,
						baseRefName: pr.base,
						mergeCommit: pr.mergeCommit ? { oid: pr.mergeCommit } : null,
						commits: {
							nodes: [
								{
									commit: {
										oid: pr.rollupOid ?? pr.head,
										statusCheckRollup: {
											state: pr.rollupState ?? null,
											contexts: { totalCount: nodes.length, pageInfo: { hasNextPage: pr.hasNextPage }, nodes },
										},
									},
								},
							],
						},
					},
				},
			},
		});
	}

	const m = /^\/repos\/([^/]+)\/([^/]+)(?:\/(.*))?$/.exec(path);
	if (!m || req.method !== "GET") return send(res, 404, { message: "Not Found" });
	const repo = `${m[1]}/${m[2]}`;
	const rest = m[3] ?? "";
	if (!tokenOk(auth, repo) || !S.repos[repo]) return send(res, 404, { message: "Not Found" });
	const r = S.repos[repo];
	let out;
	let x;
	if (rest === "") out = { full_name: repo, private: true, default_branch: "main" };
	else if ((x = /^branches\/(.+)$/.exec(rest)))
		out = {
			name: x[1],
			commit: { sha: r.branchHead ?? "b".repeat(40) },
			protection: { required_status_checks: { checks: r.required[x[1]] ?? [] } },
		};
	else if ((x = /^rules\/branches\/(.+)$/.exec(rest))) out = r.rules[x[1]] ?? [];
	else if ((x = /^actions\/runs\/(\d+)$/.exec(rest))) out = r.runs[x[1]];
	else if (rest === "pulls") out = Object.values(r.prs).slice(0, 1).map((x) => ({ number: Number(x.n) }));
	else if ((x = /^commits\/([0-9a-f]{40})\/check-runs$/.exec(rest))) {
		// A fine-grained PAT has no Checks permission: GitHub answers 403 on check-runs.
		if (r.forbidCheckRuns) return send(res, 403, { message: "Resource not accessible by personal access token" });
		out = { total_count: 0, check_runs: [] };
	} else if ((x = /^commits\/([0-9a-f]{40})\/status$/.exec(rest))) out = { state: "success", sha: x[1], statuses: [] };
	else if (rest === "actions/runs") {
		const head = url.searchParams.get("head_sha");
		const runs = head ? (r.actions[head] ?? []) : Object.values(r.actions).flat();
		out = { total_count: runs.length, workflow_runs: runs.map((w) => ({ id: w.id, head_sha: w.head })) };
	} else if ((x = /^actions\/runs\/(\d+)\/jobs$/.exec(rest))) {
		const w = Object.values(r.actions).flat().find((y) => String(y.id) === x[1]);
		out = w ? { total_count: w.jobs.length, jobs: w.jobs } : undefined;
	} else if (rest === "deployments") {
		const env = url.searchParams.get("environment");
		const sha = url.searchParams.get("sha");
		const per = Number(url.searchParams.get("per_page") ?? 30);
		out = r.deployments
			.filter((d) => (!env || d.environment === env) && (!sha || d.sha === sha))
			.sort((a, b) => b.id - a.id)
			.slice(0, per)
			.map((d) => ({ id: d.id, sha: d.sha, environment: d.environment }));
	} else if ((x = /^deployments\/(\d+)\/statuses$/.exec(rest))) {
		const d = r.deployments.find((y) => String(y.id) === x[1]);
		const per = Number(url.searchParams.get("per_page") ?? 30);
		out = d ? d.statuses.slice(0, per).map((state) => ({ state })) : undefined;
	}
	else if ((x = /^compare\/([^.]+)\.\.\.(.+)$/.exec(rest))) {
		const st = r.compare[`${x[1]}...${x[2]}`];
		out = st ? { status: st } : undefined;
	}
	if (out === undefined) return send(res, 404, { message: "Not Found" });
	const etag = `"${createHash("sha1").update(JSON.stringify(out)).digest("hex")}"`;
	if (req.headers["if-none-match"] === etag) return send(res, 304, undefined, { etag });
	CUR.remaining--;
	return send(res, 200, out, { etag });
}

function control(path, body, res) {
	if (path === "/_sim/reset") reset();
	else if (path === "/_sim/repo") {
		S.repos[body.repo] = {
			tokens: body.tokens ?? [],
			forbidCheckRuns: Boolean(body.forbidCheckRuns),
			required: body.required ?? {},
			rules: body.rules ?? {},
			prs: S.repos[body.repo]?.prs ?? {},
			runs: S.repos[body.repo]?.runs ?? {},
			compare: S.repos[body.repo]?.compare ?? {},
			actions: S.repos[body.repo]?.actions ?? {},
			deployments: S.repos[body.repo]?.deployments ?? [],
		};
	} else if (path === "/_sim/pr") {
		const r = repoOf(body.repo);
		const { repo: _r, n, ...fields } = body;
		r.prs[n] = { ...(r.prs[n] ?? newPr(n)), ...fields };
	} else if (path === "/_sim/checks") {
		const r = repoOf(body.repo);
		r.prs[body.n] = { ...(r.prs[body.n] ?? newPr(body.n)), contexts: body.contexts };
	} else if (path === "/_sim/run") {
		const r = repoOf(body.repo);
		const { repo: _r, id, ...fields } = body;
		r.runs[id] = { id: Number(id), status: "queued", conclusion: null, head_sha: "0".repeat(40), name: "CI", html_url: null, ...(r.runs[id] ?? {}), ...fields };
	} else if (path === "/_sim/actions") repoOf(body.repo).actions[body.head] = (body.runs ?? []).map((w) => ({ id: Number(w.id), head: body.head, jobs: w.jobs ?? [] }));
	else if (path === "/_sim/deploy") {
		const r = repoOf(body.repo);
		let d = r.deployments.find((y) => y.id === Number(body.id));
		if (!d) r.deployments.push((d = { id: Number(body.id), sha: body.sha, environment: body.environment ?? "production", statuses: [] }));
		if (body.state) d.statuses.unshift(body.state);
	} else if (path === "/_sim/compare") repoOf(body.repo).compare[`${body.base}...${body.head}`] = body.status;
	else if (path === "/_sim/fault") FAULTS.push({ match: body.match, mode: body.mode, times: body.times ?? 1, repo: body.repo ?? null });
	else if (path === "/_sim/faults/clear") FAULTS = [];
	else if (path === "/_sim/quota") {
		const q = { remaining: body.remaining, reset: Math.floor(Date.now() / 1000) + (body.resetInS ?? 3600) };
		if (body.token) QUOTAS.set(body.token, q);
		else {
			QUOTA = q;
			for (const k of QUOTAS.keys()) QUOTAS.set(k, { ...q });
		}
	}
	else return send(res, 404, { error: "no such control" });
	return send(res, 200, { ok: true });
}

const server = createServer(async (req, res) => {
	const chunks = [];
	for await (const c of req) chunks.push(c);
	let body = null;
	try {
		body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
	} catch {}
	const path = new URL(req.url, "http://x").pathname;
	try {
		if (path === "/_sim/log") {
			const since = Number(new URL(req.url, "http://x").searchParams.get("since") ?? 0);
			return send(res, 200, LOG.filter((l) => l.seq > since));
		}
		if (path === "/_sim/state") return send(res, 200, { S, FAULTS, QUOTA, QUOTAS: Object.fromEntries([...QUOTAS].map(([k, v]) => [`${k.slice(0, 6)}…`, v])) });
		if (path.startsWith("/_sim/")) return control(path, body, res);
		const entry = { seq: ++SEQ, t: Date.now(), method: req.method, path, query: new URL(req.url, "http://x").search, token: tokenLabel(req.headers.authorization), inm: req.headers["if-none-match"] ? 1 : 0, vars: path === "/graphql" ? body?.variables : undefined, op: path === "/graphql" ? String(body?.query ?? "").trim().split(/[\s({]/)[0] : undefined };
		LOG.push(entry);
		if (LOG.length > 20000) LOG.splice(0, 5000);
		entry.status = read(req, res, body);
		entry.remaining = CUR?.remaining;
	} catch (err) {
		send(res, err.status ?? 500, { error: err.message });
	}
});
server.listen(PORT, "127.0.0.1", () => console.log(`ghsim on ${PORT}`));
