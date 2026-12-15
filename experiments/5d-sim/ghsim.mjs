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
// REST answers carry an ETag; `If-None-Match` with it answers 304 (no quota).
// Every answer carries x-ratelimit-remaining/-reset; a 200 spends one point.
//
// Control side (the test, no auth), under /_sim:
//   POST /_sim/reset                            empty state, log and faults
//   POST /_sim/repo   {repo, tokens[], required?: {branch: [{context, app_id}]}, rules?: {branch: [...]}}
//   POST /_sim/pr     {repo, n, ...fields}      merged into the PR (see newPr)
//   POST /_sim/checks {repo, n, contexts[]}     replaces the head's rollup
//   POST /_sim/run    {repo, id, ...fields}
//   POST /_sim/compare {repo, base, head, status, files?: [{filename}]}
//   POST /_sim/fault  {match, mode, times, repo?} (times -1 = until cleared) mode: timeout|500|reset|401|403|quota|retry-after|graphql-forbidden
//   POST /_sim/quota  {remaining, resetInS}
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
let SEQ = 0;
const held = new Set(); // sockets held open by a `timeout` fault
function reset() {
	S = { repos: {} };
	LOG = [];
	FAULTS = [];
	QUOTA = { remaining: 5000, reset: Math.floor(Date.now() / 1000) + 3600 };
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
		"x-ratelimit-remaining": String(QUOTA.remaining),
		"x-ratelimit-reset": String(QUOTA.reset),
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
		QUOTA.remaining = 0;
		return send(res, 403, { message: "API rate limit exceeded" });
	}
	if (mode === "retry-after") return send(res, 403, { message: "secondary rate limit" }, { "retry-after": "2" });
	if (!tokenKnown(auth)) return send(res, 401, { message: "Bad credentials" });
	if (QUOTA.remaining <= 0) return send(res, 403, { message: "API rate limit exceeded" });

	if (path === "/graphql" && req.method === "POST") {
		QUOTA.remaining--;
		const { owner, name, n } = body?.variables ?? {};
		const repo = `${owner}/${name}`;
		const rateLimit = { remaining: QUOTA.remaining, resetAt: new Date(QUOTA.reset * 1000).toISOString() };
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
		return send(res, 200, {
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
											contexts: { pageInfo: { hasNextPage: pr.hasNextPage }, nodes: pr.contexts.map(graphqlNode) },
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
			commit: { sha: "1".repeat(40) },
			protection: { required_status_checks: { checks: r.required[x[1]] ?? [] } },
		};
	else if ((x = /^rules\/branches\/(.+)$/.exec(rest))) out = r.rules[x[1]] ?? [];
	else if ((x = /^actions\/runs\/(\d+)$/.exec(rest))) out = r.runs[x[1]];
	// What «Probar acceso» (#335) reads: lists the token can see (empty) and the branch head.
	else if (rest === "pulls") out = [];
	else if (rest === "actions/runs") out = { total_count: 0, workflow_runs: [] };
	else if (/^commits\/[0-9a-f]{40}\/check-runs$/.test(rest)) out = { total_count: 0, check_runs: [] };
	else if (/^commits\/[0-9a-f]{40}\/status$/.test(rest)) out = { state: "success", statuses: [] };
	else if ((x = /^issues\/(\d+)\/comments$/.exec(rest))) {
		const since = url.searchParams.get("since");
		out = r.issues?.[x[1]] ? r.issues[x[1]].filter((c) => !since || Date.parse(c.updated_at) >= Date.parse(since)) : undefined;
	}
	else if ((x = /^compare\/([^.]+)\.\.\.(.+)$/.exec(rest))) {
		const st = r.compare[`${x[1]}...${x[2]}`];
		out = st ? (typeof st === "object" ? st : { status: st }) : undefined;
	}
	if (out === undefined) return send(res, 404, { message: "Not Found" });
	const etag = `"${createHash("sha1").update(JSON.stringify(out)).digest("hex")}"`;
	if (req.headers["if-none-match"] === etag) return send(res, 304, undefined, { etag });
	QUOTA.remaining--;
	return send(res, 200, out, { etag });
}

function control(path, body, res) {
	if (path === "/_sim/reset") reset();
	else if (path === "/_sim/repo") {
		S.repos[body.repo] = {
			tokens: body.tokens ?? [],
			required: body.required ?? {},
			rules: body.rules ?? {},
			prs: S.repos[body.repo]?.prs ?? {},
			runs: S.repos[body.repo]?.runs ?? {},
			compare: S.repos[body.repo]?.compare ?? {},
			issues: S.repos[body.repo]?.issues ?? {},
		};
	} else if (path === "/_sim/pr") {
		const r = repoOf(body.repo);
		const { repo: _r, n, ...fields } = body;
		r.prs[n] = { ...(r.prs[n] ?? newPr(n)), ...fields };
	} else if (path === "/_sim/issue") {
		const r = repoOf(body.repo);
		r.issues ??= {};
		r.issues[body.n] ??= [];
	} else if (path === "/_sim/comment") {
		// An issue comment (st wait comment, #522): {repo, n, body, login?, assoc?}.
		const r = repoOf(body.repo);
		r.issues ??= {};
		const list = (r.issues[body.n] ??= []);
		const at = body.at ?? new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
		list.push({ id: 1000 + list.length, body: body.body, user: { login: body.login ?? "owner" }, author_association: body.assoc ?? "OWNER", created_at: at, updated_at: at, html_url: `https://github.com/${body.repo}/issues/${body.n}#issuecomment-${1000 + list.length}` });
	} else if (path === "/_sim/checks") {
		const r = repoOf(body.repo);
		r.prs[body.n] = { ...(r.prs[body.n] ?? newPr(body.n)), contexts: body.contexts };
	} else if (path === "/_sim/run") {
		const r = repoOf(body.repo);
		const { repo: _r, id, ...fields } = body;
		r.runs[id] = { id: Number(id), status: "queued", conclusion: null, head_sha: "0".repeat(40), name: "CI", html_url: null, ...(r.runs[id] ?? {}), ...fields };
	} else if (path === "/_sim/compare") repoOf(body.repo).compare[`${body.base}...${body.head}`] = body.files ? { status: body.status, files: body.files } : body.status;
	else if (path === "/_sim/fault") FAULTS.push({ match: body.match, mode: body.mode, times: body.times ?? 1, repo: body.repo ?? null });
	else if (path === "/_sim/faults/clear") FAULTS = [];
	else if (path === "/_sim/quota") QUOTA = { remaining: body.remaining, reset: Math.floor(Date.now() / 1000) + (body.resetInS ?? 3600) };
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
		if (path === "/_sim/state") return send(res, 200, { S, FAULTS, QUOTA });
		if (path.startsWith("/_sim/")) return control(path, body, res);
		const entry = { seq: ++SEQ, t: Date.now(), method: req.method, path, token: tokenLabel(req.headers.authorization), inm: req.headers["if-none-match"] ? 1 : 0, vars: path === "/graphql" ? body?.variables : undefined, op: path === "/graphql" ? String(body?.query ?? "").trim().split(/[\s({]/)[0] : undefined };
		LOG.push(entry);
		if (LOG.length > 20000) LOG.splice(0, 5000);
		entry.status = read(req, res, body);
	} catch (err) {
		send(res, err.status ?? 500, { error: err.message });
	}
});
server.listen(PORT, "127.0.0.1", () => console.log(`ghsim on ${PORT}`));
