// Fake GitHub for the wait reader (lab only): an open PR whose checks stay pending. Counts requests.
import { createServer } from "node:http";
const counts = {};
const head = "a".repeat(40);
const pr = { data: { rateLimit: { remaining: 4999, resetAt: new Date(Date.now() + 3600e3).toISOString() }, repository: { pullRequest: { state: "OPEN", merged: false, headRefOid: head, baseRefName: "main", mergeCommit: null, commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: "PENDING", contexts: { pageInfo: { hasNextPage: false }, nodes: [{ __typename: "CheckRun", name: "ci", status: "IN_PROGRESS", conclusion: null, isRequired: true, databaseId: 1 }] } } } }] } } } } };
createServer((q, r) => {
	const k = `${q.method} ${q.url.replace(/\?.*/, "").replace(/\/\d+(\/|$)/g, "/N$1")}`;
	counts[k] = (counts[k] ?? 0) + 1;
	const etag = '"e1"';
	if (q.headers["if-none-match"] === etag) { r.writeHead(304, { etag }); return r.end(); }
	const body = q.url.startsWith("/graphql") ? pr : q.url.includes("/branches/main") && !q.url.includes("rules") ? { protection: { required_status_checks: { checks: [{ context: "ci", app_id: null }] } } } : q.url.includes("rules/branches") ? [] : {};
	r.writeHead(200, { "content-type": "application/json", etag, "x-ratelimit-remaining": "4999", "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 3600) });
	r.end(JSON.stringify(body));
}).listen(20430, "127.0.0.1");
setInterval(() => console.log(new Date().toISOString(), JSON.stringify(counts)), 60_000);
