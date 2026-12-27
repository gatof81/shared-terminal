/**
 * index.ts — Server entry point.
 *
 * Backend-only server.  Frontend is hosted on Cloudflare Pages.
 * Database is a local SQLite file (db.ts).
 */

import { promises as fs } from "node:fs";
import http from "node:http";
import path from "node:path";
import cookieParser from "cookie-parser";
import Dockerode from "dockerode";
import express from "express";
import rateLimit from "express-rate-limit";
import { WebSocketServer } from "ws";
import { AgentDisk } from "./acp/agentDisk.js";
import { AgentSkills } from "./acp/agentSkills.js";
import { AcpAgents, acpConfigFromEnv } from "./acp/agents.js";
import { clearClaimPauseAtBoot } from "./acp/claimPause.js";
import { ContinuationEngine } from "./acp/continuationEngine.js";
import { WaitReader } from "./acp/externalWaits.js";
import { startAcpPush } from "./acp/push.js";
import { SharedStore } from "./acp/shared.js";
import { AcpWorks } from "./acp/works.js";
import { AcpWsHub } from "./acp/ws.js";
import {
	ensureAuthReady,
	originMatches,
	parseCorsOrigins,
	requireAllowedOrigin,
	resolveCookieDomain,
	validateJwtSecret,
	warnIfWildcardCorsInProduction,
} from "./auth.js";
import { BellSweeper } from "./bellSweeper.js";
import { BootstrapBroadcaster, drainInFlightBootstraps } from "./bootstrap.js";
import { onBootstrapReleased } from "./bootstrapHold.js";
import { muxScript, PortForwarder } from "./browser/forward.js";
import {
	BrowserManager,
	browserMaxTotalFromEnv,
	dockerodeBrowserDocker,
} from "./browser/manager.js";
import { BrowserTunnel, dockerExecPipe, execPipe, relayScript } from "./browser/tunnel.js";
import { closeDb, migrateDb, openDb } from "./db.js";
import { DockerManager } from "./dockerManager.js";
import { prepareDrain } from "./httpDrain.js";
import { IdleSweeper, listRunningSessionIds } from "./idleSweeper.js";
import { logger } from "./logger.js";
import {
	corsOriginsCoverDispatcher,
	createPortDispatcher,
	validatePortProxyBaseDomain,
} from "./portDispatcher.js";
import { ProjectDirectory } from "./projects/directory.js";
import { requestIdMiddleware } from "./requestContext.js";
import { buildAcpRouter } from "./routes/acp.js";
import { FS_WRITE_PATH_RE } from "./routes/files.js";
import { buildRouter } from "./routes.js";
import { validateSecretsKey } from "./secrets.js";
import { sessionLifecycleLock } from "./sessionLifecycleLock.js";
import { SessionManager } from "./sessionManager.js";
import { parseTrustProxy, TrustProxyError, warnIfProductionMisconfigured } from "./trustProxy.js";
import { configureWebPush, isPushEnabled, sendToUser } from "./webPush.js";
import { handleWsConnection, startWsHeartbeat } from "./wsHandler.js";
import { createWsUpgradeHandler } from "./wsUpgrade.js";
import { createWsUpgradeRateLimiter } from "./wsUpgradeRateLimit.js";

// ── Configuration ─────────────────────────────────────────────────────────────

const PORT = parseInt(process.env.PORT ?? "3001", 10);
// Trim+filter so that the obvious human-readable format
// `CORS_ORIGINS="https://a, https://b"` doesn't silently fail the
// exact-match check in isAllowedWsOrigin (leading space on the second
// entry would never equal the browser-sent Origin). Also applies to
// the HTTP CORS middleware below — same allowlist, same parse.
const CORS_ORIGINS = parseCorsOrigins(process.env.CORS_ORIGINS);
// TRUST_PROXY: used by req.ip (and therefore auth rate limiting) to pick the
// real client from X-Forwarded-For instead of the tunnel's socket address.
// See trustProxy.ts for the full set of accepted values. "true" is refused
// because Express then picks the leftmost (attacker-controlled) XFF entry.
const TRUST_PROXY_RAW = process.env.TRUST_PROXY;

// ── Unhandled rejections ──────────────────────────────────────────────────────

// Node ends the process on an unhandled rejection, and Express 4 turns every
// async handler that rejects into one (it never reaches the error handler).
// So one request could take the backend down for everybody: on 2026-11-27,
// with the database refusing every call, a GET /auth/status did (#794). Log and go on —
// that request gets no answer, the rest keep working. Not a replacement for
// catching: a handler must still answer its own errors. Failures of the boot
// itself still end the process (`start().catch` below); uncaughtException is
// deliberately left to Node's default.
process.on("unhandledRejection", (reason) => {
	logger.error(
		`[server] unhandled rejection: ${reason instanceof Error ? (reason.stack ?? reason.message) : String(reason)}`,
	);
});

// ── Validate config ───────────────────────────────────────────────────────────

validateJwtSecret();
// Refuse to start without SECRETS_ENCRYPTION_KEY (#186). Mirrors the
// validateJwtSecret pattern: better to crash on
// boot with a clear error than to start, accept a `secret`-typed env
// var via POST /sessions, fail to encrypt at persist time, and either
// store the plaintext (data leak) or 500 the create. Operator runbook
// for key generation + rotation lives in #204.
validateSecretsKey();

// Warn early if NODE_ENV=production but TRUST_PROXY is unset — a likely
// misconfig where per-IP rate limits collapse into a single bucket. Runs
// before the parse so the warning fires even on unset (which is not an
// error, just a smell in production).
warnIfProductionMisconfigured(TRUST_PROXY_RAW, process.env.NODE_ENV);
// Related warning: if CORS_ORIGINS is "*" in production, the HTTP CORS
// layer is happy but the WebSocket upgrade handler below will refuse
// every Origin. Surface this at boot so an operator sees the reason
// for "why won't my WebSocket connect" in the same place they'd look
// for the TRUST_PROXY warning.
warnIfWildcardCorsInProduction(CORS_ORIGINS, process.env.NODE_ENV);

// Parse upfront so a bad value fails the process immediately rather than
// silently serving traffic with req.ip derived from the wrong source.
let trustProxyValue: boolean | number | string | undefined;
try {
	trustProxyValue = parseTrustProxy(TRUST_PROXY_RAW);
} catch (err) {
	if (err instanceof TrustProxyError) {
		logger.error(`[server] ${err.message}`);
		process.exit(1);
	}
	throw err;
}

// ── Singletons ────────────────────────────────────────────────────────────────

const sessions = new SessionManager();
const docker = new DockerManager(sessions);

const WORKSPACE_ROOT = process.env.WORKSPACE_ROOT ?? "/var/shared-terminal/workspaces";
// ACP agents (acp/agents.ts).
const acpAgents = new AcpAgents(acpConfigFromEnv(WORKSPACE_ROOT, PORT), docker);
const acpWorks = new AcpWorks(acpAgents.config, docker);
// The agents' isolated browsers (#576 phase 1). Its own Dockerode, connected
// the way DockerManager's is (DOCKER_HOST when set, else the socket).
const browserDocker = new Dockerode(
	process.env.DOCKER_HOST ? undefined : { socketPath: "/var/run/docker.sock" },
);
const browserExec = execPipe(browserDocker);
const portForwarder = new PortForwarder({
	// The mux reports on stderr a port it could not listen on (muxScript).
	openMux: (id, ports) =>
		browserExec(id, muxScript(ports), (d) =>
			logger.warn(`[browser] forward in ${id.slice(0, 12)}: ${d.toString().slice(0, 500).trim()}`),
		),
	openRelay: (id, port) => browserExec(id, relayScript(port, "localhost")),
});
const browsers = new BrowserManager({
	docker: dockerodeBrowserDocker(browserDocker),
	// The authorised ports reach the agent's OWN container (its session's).
	onReady: async (containerId, view, owner) => {
		if (view.ports.length === 0) return;
		const meta = await sessions.get(owner.sessionId);
		if (meta?.status !== "running" || !meta.containerId)
			throw new Error("the agent's session is not running");
		await portForwarder.start(view.id, containerId, meta.containerId, view.ports);
	},
	maxTotal: browserMaxTotalFromEnv(),
	workActive: async (ownerUserId, work) =>
		(await acpWorks.get(ownerUserId, work))?.state === "active",
	sessionRunning: async (sessionId) => (await sessions.get(sessionId))?.status === "running",
});
const browserTunnel = new BrowserTunnel({
	verifyToken: (token) => acpAgents.verifyToken(token),
	runningIn: async (agent, key) => (await acpAgents.runningIn(agent, key)) !== null,
	browsers,
	openPipe: dockerExecPipe(browserDocker),
});
// Stage 5B: reads GitHub state for the open external waits (acp/externalWaits.ts).
const waitReader = new WaitReader(acpAgents);
docker.setAgentHooks(acpAgents.hooks());
// A runner held back during a creation bootstrap starts when it ends.
onBootstrapReleased((sessionId) => {
	void acpAgents
		.onBootstrapped(sessionId)
		.catch((err) =>
			logger.warn(
				`[acp] runner launch after bootstrap of ${sessionId} failed: ${(err as Error).message}`,
			),
		);
});
// Composer (sending into a tmux pane) is retired: traditional sessions are
// worked from their Terminal; agents talk through ACP (acp/agents.ts).
logger.info("[server] composer disabled (retired)");
// Projects (ACP agents take part in one).
const projectDirectory = new ProjectDirectory();
// Single shared bootstrap broadcaster (PR 185b2b). Owned at the server
// scope so the route's runAsyncBootstrap and the WS handler's
// /ws/bootstrap subscriber see the same per-session listener sets and
// buffered output. Process-local — a load-balanced multi-backend deploy
// would lose live-tail bytes when the WS lands on a different replica
// than the one running the hook; that's documented as a single-replica
// constraint of the hook runner, same as the terminal-attach path.
const bootstrapBroadcaster = new BootstrapBroadcaster();

// Idle-auto-stop sweeper. Bumped by every WS byte / resize and every
// /api/sessions/:id REST hit; sweeps every 60 s and soft-stops sessions
// whose `idle_ttl_seconds` has elapsed. In-memory state only — the
// boot path seeds `now()` for each currently-running session below
// so the first sweep doesn't reap a session whose users haven't
// reconnected yet (the previous backend's bumps are gone). Process-
// local — a load-balanced multi-backend deploy would lose the
// activity signal when traffic lands on a different replica; that's
// the same single-replica constraint the BootstrapBroadcaster has.
const idleSweeper = new IdleSweeper({
	// Lifecycle lock without waiting: a session
	// someone else is starting, stopping or deleting is skipped and
	// retried on the next sweep (its activity entry stays), instead of
	// stalling the sweep for every other session behind it.
	stopContainer: (sessionId) =>
		sessionLifecycleLock.run(sessionId, "stop", () => docker.stopContainer(sessionId), {
			mode: "fail",
		}),
});

// #355 — bell sweeper (Web Push). Module-scoped (like idleSweeper) so
// shutdown() can stop it; assigned in start() only when push is enabled.
let bellSweeper: BellSweeper | null = null;
// The unsubscribes of the ACP continuations and push, for shutdown(); set in
// start() (push only when enabled).
let stopContinuations: (() => void) | null = null;
let stopAcpPush: (() => void) | null = null;

// #190 PR 190c — port-exposure dispatcher. Resolves Host:
// `p<container>-<sessionId>.<base>` to the runtime mapping in
// `sessions_port_mappings` and reverse-proxies to the container by name
// (`http://<containerName>:<containerPort>`) over the shared network.
// Unset PORT_PROXY_BASE_DOMAIN → dispatcher is a no-op middleware so
// dev/local without a Tunnel keeps working. Logged once here so the
// unset case is visible at boot.
const PORT_PROXY_BASE_DOMAIN = validatePortProxyBaseDomain(process.env.PORT_PROXY_BASE_DOMAIN);
const corsCoversDispatcher = corsOriginsCoverDispatcher(CORS_ORIGINS, PORT_PROXY_BASE_DOMAIN);
if (corsCoversDispatcher) {
	logger.error(corsCoversDispatcher);
	process.exit(1);
}
if (PORT_PROXY_BASE_DOMAIN) {
	logger.info(`[server] port dispatcher enabled at *.${PORT_PROXY_BASE_DOMAIN}`);
	// PR #223 round 6 SHOULD-FIX. With port exposure on, the JWT
	// cookie must traverse from the API's hostname to the per-
	// session subdomains; without `COOKIE_DOMAIN` set to a shared
	// parent, RFC 6265 §5.3 host-only scoping makes private-port
	// auth structurally non-functional. Warn (not refuse) because
	// some deployments may share a hostname with the dispatcher
	// (the only topology the cookie's default scoping covers) and
	// don't need this knob.
	//
	// Three states to distinguish so the operator gets actionable
	// signal instead of silent failure (PR #223 round 7 SHOULD-FIX):
	//   - Unset / empty   → "set it" warning.
	//   - Non-empty, malformed (typo) → "your value failed validation"
	//                                   warning, with the offending
	//                                   value echoed back.
	//   - Non-empty, valid → silent (logged via the success path).
	const rawCookieDomain = process.env.COOKIE_DOMAIN?.trim();
	if (!rawCookieDomain) {
		logger.warn(
			"[server] PORT_PROXY_BASE_DOMAIN is set but COOKIE_DOMAIN is unset — private-port auth will fail in any deployment where the API and dispatcher live on different hostnames (host-only cookie won't reach the dispatcher's subdomains). See .env.example.",
		);
	} else if (resolveCookieDomain(rawCookieDomain) === null) {
		logger.warn(
			`[server] COOKIE_DOMAIN=${JSON.stringify(rawCookieDomain)} failed validation — cookie will be set host-only and private-port auth will fail. Expected a parent domain like 'terminal.example.com'. See .env.example.`,
		);
	}
} else {
	logger.info(
		"[server] PORT_PROXY_BASE_DOMAIN unset — port-exposure dispatcher disabled (set to *.<base> to enable)",
	);
}
const portDispatcher = createPortDispatcher({
	baseDomain: PORT_PROXY_BASE_DOMAIN,
	// CSWSH defence on the WS upgrade path mirrors what the
	// /ws/sessions handler below does — same allowlist, same
	// `isAllowedWsOrigin` policy. See `handleUpgrade` in
	// portDispatcher.ts for the rationale.
	corsOrigins: CORS_ORIGINS,
	nodeEnv: process.env.NODE_ENV,
});

// #190 PR 190c — per-IP upgrade rate limiter for the dispatcher's
// WS path. Express's `dispatcherLimiter` only sees HTTP requests;
// upgrade events bypass the middleware chain entirely. Without
// this, a bot sending upgrade frames with no Origin header (which
// `isAllowedWsOrigin` allows for non-browser callers like webhook
// senders) reaches `lookupDispatchTarget` per attempt — uncapped
// database work. 60/min/IP is tighter than the HTTP 300/min
// because each upgrade is more expensive and legitimate clients
// open far fewer. PR #223 round 4 SHOULD-FIX.
const dispatcherWsUpgradeLimiter = createWsUpgradeRateLimiter({
	windowMs: 60 * 1000,
	max: 60,
});

// ── Express app ───────────────────────────────────────────────────────────────

const app = express();
// #376 — correlation id, mounted FIRST so every downstream log line
// (dispatcher limiter 429s, proxy errors, route handlers, the detached
// bootstrap chain a POST /sessions starts) carries the same requestId.
// See requestContext.ts for the ALS + pino-mixin design.
app.use(requestIdMiddleware);
if (trustProxyValue !== undefined) {
	app.set("trust proxy", trustProxyValue);
	// Log the effective value so ops can spot a misconfigured prod
	// (e.g. TRUST_PROXY=0 behind a tunnel would silently collapse
	// per-IP rate limits into one bucket).
	logger.info(`[server] trust proxy = ${JSON.stringify(trustProxyValue)}`);
} else {
	logger.info("[server] trust proxy = unset (req.ip will be the socket address)");
}
// #190 PR 190c — in-process rate limit on the dispatcher namespace.
// The dispatcher costs at minimum one database read per request
// (lookupDispatchTarget) and `public: true` ports are intentionally
// unauthenticated — without a backstop, an attacker who learns the
// host shape can flood the database indefinitely (and hammer the container app
// behind a public port). Cloudflare Tunnel can supply WAF rules at
// the edge, but this is the in-process belt-and-braces for any
// deployment without that layer configured. `skip` short-circuits
// every non-dispatcher request so /api / /health are unaffected;
// `isDispatcherHost` shares the same parser the dispatch decision
// uses so the limiter and the dispatcher stay in lockstep. WS
// upgrades bypass Express middleware entirely (handled in the
// `server.on('upgrade')` event below), so this limiter applies only
// to HTTP — WS rate-limit is a future follow-up if it bites. Mounted
// BEFORE the dispatcher so a 429 short-circuits before any database call.
// PR #223 round 3 SHOULD-FIX.
const dispatcherLimiter = rateLimit({
	windowMs: 60 * 1000,
	limit: 300,
	standardHeaders: "draft-7",
	legacyHeaders: false,
	skip: (req) => !portDispatcher.isDispatcherHost(req.headers.host),
	message: {
		error: "Too many requests to port dispatcher, please slow down.",
		scope: "dispatcher",
	},
});
app.use(dispatcherLimiter);
// #190 PR 190c — dispatcher mounts BEFORE json/cookieParser/CORS so a
// proxied container request reaches `proxy.web()` with its body stream
// intact (express.json would otherwise consume it) and without an
// `Access-Control-Allow-Origin: <our origin>` header overlaying whatever
// CORS the container app wants to set. The dispatcher reads the raw
// `Cookie` header itself for auth gating on `public: false` ports —
// see `extractAuthToken` in portDispatcher.ts.
app.use((req, res, next) => portDispatcher.middleware(req, res, next));
// /api/acp parses its own bodies (messages up to ACP_MESSAGE_MAX_BYTES, not the
// 100 KB default); every other route keeps the global parser unchanged.
const globalJson = express.json();
// So does the Files write route (its body is up to 1 MiB of text, routes/files.ts).
app.use((req, res, next) =>
	req.path.startsWith("/api/acp/") || FS_WRITE_PATH_RE.test(req.path)
		? next()
		: globalJson(req, res, next),
);
// Populates `req.cookies` from the Cookie header. requireAuth reads the
// JWT from `req.cookies.st_token` (#18). No `secret` is passed because we
// don't use signed cookies — the JWT itself is the integrity-protected
// payload, and signing the cookie wrapping it would be redundant.
app.use(cookieParser());

// CORS — allow frontend from Cloudflare Pages (or any configured origin).
//
// Cookie-based auth (#18) requires:
//   - `Access-Control-Allow-Credentials: true`, so the browser is willing
//     to send the cookie cross-origin.
//   - A specific `Access-Control-Allow-Origin` echoing the request's
//     origin — `*` is illegal alongside credentials and the browser
//     refuses the response. We never echo `*` here.
//
// `Authorization` is no longer in `Allow-Headers` because the frontend
// never sends one — auth travels in the cookie and there's no read path
// for the frontend that needs to inspect or set it.
app.use((_req, res, next) => {
	// `Vary: Origin` set unconditionally so an intermediate cache can't
	// serve a same-origin (no-CORS) cached response to a cross-origin
	// client, which would arrive without `Access-Control-Allow-Origin`
	// and trip the browser's same-origin block. No CDN sits in front of
	// the tunnel today; this is hardening for the moment one is added.
	res.setHeader("Vary", "Origin");
	const origin = _req.headers.origin ?? "";
	// `Access-Control-Allow-Credentials: true` is only safe when the
	// caller's origin is in our allowlist (exact or single-label glob —
	// see originMatches). Cookie auth means
	// the browser auto-attaches the cookie on credentialed requests —
	// echoing `Allow-Credentials` for an arbitrary origin would let any
	// page on the internet make authenticated calls and read the
	// responses. Wildcard config (`CORS_ORIGINS=*`) falls back to a
	// plain wildcard, no credentials: cross-origin callers get the
	// cookie dropped by the browser and effectively a 401 from the
	// auth middleware, while the wildcard still answers public reads.
	if (origin && originMatches(origin, CORS_ORIGINS)) {
		res.setHeader("Access-Control-Allow-Origin", origin);
		res.setHeader("Access-Control-Allow-Credentials", "true");
	} else if (CORS_ORIGINS.includes("*")) {
		res.setHeader("Access-Control-Allow-Origin", "*");
	}
	res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,DELETE,PATCH,OPTIONS");
	// X-ST-Upload: the person's file upload (/api/acp/shared) sends it so that
	// the multipart POST is preflighted (routes/acp.ts).
	res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-ST-Upload");
	if (_req.method === "OPTIONS") {
		res.sendStatus(204);
		return;
	}
	next();
});
// CSRF: a write from a browser origin not in CORS_ORIGINS stops here (403
// `bad-origin`), before any route — see `requireAllowedOrigin`. After the
// CORS block so a preflight still gets its answer.
app.use(requireAllowedOrigin(CORS_ORIGINS, process.env.NODE_ENV));

// Threading the broadcaster through as the third positional arg —
// rateLimitConfig defaults to DEFAULT_RATE_LIMIT_CONFIG. Required
// (not optional) on buildRouter so a future caller that omits it
// surfaces as a TypeScript error rather than a silently-dropped
// postCreate hook (PR #208 round 1 review).
app.use(
	"/api/acp",
	buildAcpRouter(
		acpAgents,
		acpWorks,
		SharedStore.fromEnv(WORKSPACE_ROOT),
		new AgentDisk(docker),
		new AgentSkills(docker),
		browsers,
	),
);
app.use(
	"/api",
	buildRouter(sessions, docker, bootstrapBroadcaster, undefined, idleSweeper, {
		projects: projectDirectory,
		acp: acpAgents,
		portProxyBaseDomain: PORT_PROXY_BASE_DOMAIN,
		browsers,
	}),
);
app.get("/health", (_req, res) => res.json({ ok: true }));

// ── HTTP + WebSocket server ───────────────────────────────────────────────────

const server = http.createServer(app);
const startDrain = prepareDrain(server);
// Auth lands via the request's Cookie header (#18) — no protocol selection
// is needed for auth purposes, so handleProtocols is dropped along with
// the `auth.bearer.<jwt>` subprotocol convention.
const wss = new WebSocketServer({ noServer: true });

// The upgrade listener lives in wsUpgrade.ts so `wsUpgrade.test.ts` can mount
// the production entry on a real server (3.1 hotfix: the path filter is
// only testable through it). Order: dispatcher rate limit → dispatcher
// claim → path filter → Origin → handshake → `connection` below.
server.on(
	"upgrade",
	createWsUpgradeHandler({
		wss,
		portDispatcher,
		dispatcherWsUpgradeLimiter,
		trustProxyValue,
		corsOrigins: CORS_ORIGINS,
		nodeEnv: process.env.NODE_ENV,
	}),
);

// Liveness heartbeat (#79). The helper sets the per-connection `pong`
// listener and runs the 30 s interval; we keep the cleanup so the
// shutdown path can stop the timer before `wss.close()` to avoid
// racing teardown.
const stopHeartbeat = startWsHeartbeat(wss, 30_000);

const acpWs = new AcpWsHub(acpAgents);

wss.on("connection", (ws, req) => {
	handleWsConnection(
		ws,
		req,
		sessions,
		docker,
		bootstrapBroadcaster,
		idleSweeper,
		acpWs,
		browserTunnel,
	);
});

// ── Startup ───────────────────────────────────────────────────────────────────

/**
 * The container recreation is gone, but a host may still hold the record of
 * an attempt that never resolved (or that kept the old container under an
 * `-old-` name). Nothing acts on it any more — the operator has to look at
 * that session's containers by hand — so say so once at boot. Read-only.
 */
async function warnLeftoverRecreations(workspaceRoot: string): Promise<void> {
	const controlRoot = path.join(workspaceRoot, ".st-control");
	let sids: string[];
	try {
		sids = await fs.readdir(controlRoot);
	} catch {
		return;
	}
	for (const sid of sids) {
		try {
			const raw = await fs.readFile(path.join(controlRoot, sid, "recreate-attempt.json"), "utf8");
			const r = JSON.parse(raw) as { state?: unknown; retained?: unknown };
			if (r.state !== "resolved" || r.retained) {
				logger.warn(
					`[server] session ${sid} has a leftover container recreation (state=${String(r.state)}${r.retained ? ", a container retained" : ""}): check its containers by hand`,
				);
			}
		} catch (err) {
			const code = (err as NodeJS.ErrnoException).code;
			if (code !== "ENOENT" && code !== "ENOTDIR") {
				logger.warn(`[server] session ${sid}: unreadable recreation record`);
			}
		}
	}
}

async function start() {
	// A new backend starts without a deploy's claim pause (#513): before any claim.
	clearClaimPauseAtBoot();
	await openDb();
	await migrateDb();
	// #355 — configure Web Push from VAPID env (or warn + disable). Must run
	// AFTER migrateDb so the push_subscriptions table exists before any
	// subscribe/send, and before the server accepts requests.
	configureWebPush();
	await warnLeftoverRecreations(WORKSPACE_ROOT);
	await docker.reconcile();
	// No browser outlives the backend that tunnels to it: whatever a previous
	// process left (killed without its shutdown) goes now (#576, design §5).
	await browsers
		.removeAll()
		.catch((err: Error) => logger.warn(`[browser] boot cleanup failed: ${err.message}`));
	browsers.startSweeper();
	try {
		await acpAgents.installRunnerFiles();
		await acpAgents.ensureAllRunning();
		acpAgents.startWatchdog();
		waitReader.start();
		// 6B (#521): continuations on the board's and the runs' events, and E4 (its key: this start).
		const continuations = new ContinuationEngine(acpAgents, () => waitReader.deliverPending());
		stopContinuations = continuations.start();
		// E4 on EVERY start: the deploy kit does not pause the claims yet, and the
		// dead time after a deploy is the start itself (#1207 review).
		void continuations.afterStart(new Date().toISOString());
	} catch (err) {
		logger.warn(`[server] ACP agents boot failed: ${(err as Error).message}`);
	}
	// Wait for the timing-parity dummy bcrypt hash to finish computing
	// before accepting requests. Without this, the first unknown-user
	// login would block on the ~2^BCRYPT_ROUNDS-ms hash computation,
	// producing a latency signal distinguishable from a known-user
	// login (which short-circuits the dummy path) — exactly the
	// timing leak the dummy is supposed to prevent.
	await ensureAuthReady();

	// Seed the idle sweeper with every running session so the first
	// sweep doesn't reap sessions whose users haven't reconnected yet
	// (the prior backend's bumps are gone). Failure here is non-fatal:
	// log and continue; bumps will lazy-init the map on the next /api
	// or WS hit, and the sweep's `last === undefined` branch seeds and
	// skips.
	try {
		const ids = await listRunningSessionIds();
		idleSweeper.init(ids);
		logger.info(`[server] idle sweeper seeded ${ids.length} running session(s)`);
	} catch (err) {
		logger.warn(`[server] idle sweeper init failed: ${(err as Error).message}`);
	}
	idleSweeper.start();

	// #355 — bell-flag sweeper drives Web Push. Only started when push is
	// configured, so a push-disabled deployment pays no per-session exec
	// cost. Wires DockerManager's away/bell probes to webPush.sendToUser.
	if (isPushEnabled()) {
		bellSweeper = new BellSweeper({
			hasLiveListeners: (id) => docker.hasLiveListeners(id),
			readBellFlag: (id) => docker.readSessionBellFlag(id),
			sendToUser,
		});
		bellSweeper.start();
		logger.info("[server] bell sweeper started (Web Push notifications)");
		// #893: what waits for the person in ACP (question, interruption, goal done).
		stopAcpPush = startAcpPush(acpAgents, sendToUser);
	}

	server.listen(PORT, () => {
		logger.info(`[server] listening on http://localhost:${PORT}`);
		logger.info(`[server] WebSocket: ws://localhost:${PORT}/ws/sessions/:id`);
		logger.info(`[server] CORS origins: ${CORS_ORIGINS.join(", ")}`);
	});
}

start().catch((err) => {
	logger.error(`[server] failed to start: ${err}`);
	process.exit(1);
});

// ── Graceful shutdown ─────────────────────────────────────────────────────────

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

// SIGTERM/SIGINT can fire twice (e.g. docker compose down then Ctrl-C). The
// second invocation should skip teardown — wss.close() is idempotent but
// `server.close()` throws ERR_SERVER_NOT_RUNNING on re-entry.
let shuttingDown = false;

function shutdown() {
	if (shuttingDown) return;
	shuttingDown = true;
	logger.info("[server] shutting down…");

	// Stop the heartbeat first so it doesn't try to ping a half-closed
	// client during teardown (would race with the close calls below).
	stopHeartbeat();
	// Stop the idle sweeper so its 60-s timer doesn't fire mid-teardown
	// and try to soft-stop a session via a Docker socket the shutdown
	// path is about to close. Idempotent — `stop()` is safe to call
	// even if `start()` never ran.
	idleSweeper.stop();
	// Same reason: a pending reconcile retry would inspect Docker and write
	// statuses mid-teardown.
	docker.stopReconcileRetry();
	waitReader.stop();
	// #355 — same reason: stop the bell sweeper so a sweep can't fire a
	// docker exec / database query / push mid-teardown. Null when push disabled
	// (never started). PR #417 review SHOULD-FIX.
	bellSweeper?.stop();
	browsers.stopSweeper();
	// Same reason, ACP: a watchdog tick relaunches runners (ensureRunner), and
	// a continuation or a push reacts to an event with database writes, docker
	// execs or a push — all while closeDb runs.
	acpAgents.stopWatchdog();
	stopContinuations?.();
	stopAcpPush?.();

	// Actively close live WS clients. `wss.close()` alone only stops accepting
	// new upgrades — existing connections stay open, which keeps `server.close()`
	// hanging on its keepalive-held sockets until the OS eventually kills the
	// process. Send 1001 ("going away") so the browser surfaces a clean reason
	// rather than "connection error".
	for (const client of wss.clients) {
		try {
			client.close(1001, "server shutting down");
		} catch {
			/* already closed */
		}
	}
	wss.close();
	// Connected runners never stop asking: without this their keep-alive
	// connections outlive server.close() and the watchdog fires before closeDb.
	startDrain();
	// Idle runners' claims held open (long-poll): answer them now, or
	// server.close() would wait up to their 20 s. No claim takes anything after.
	acpAgents.stopWaiting();

	// #348 — abort in-flight bootstraps and await their failure teardown
	// (status → failed, log persisted with the abort reason, container
	// killed) before exiting. Without this, a SIGTERM landing mid-
	// bootstrap — the normal deploy shape — stranded the session
	// half-provisioned at status='running' with bootstrapped_at NULL,
	// a state nothing ever resumes or reports. The drain is a couple of
	// database writes plus a docker kill per run, bounded by the watchdog
	// below. (SIGKILL still strands — no drain can run; documented on
	// drainInFlightBootstraps.)
	const bootstrapsDrained = drainInFlightBootstraps();
	// #576: the browsers go with the backend (a deploy leaves none; the boot
	// pass catches what a SIGKILL leaves).
	const browsersRemoved = browsers.removeAll();
	// Watchdog: if a client stalls its close handshake, the bootstrap
	// drain wedges on Docker or the database, or some other handle keeps the event
	// loop alive, exit anyway after a grace period instead of hanging
	// the orchestrator's stop timeout.
	const watchdog = setTimeout(() => {
		logger.warn("[server] shutdown watchdog fired — forcing exit");
		process.exit(1);
	}, 10_000);
	watchdog.unref();

	server.close(() => {
		// Exit only after BOTH the HTTP server is closed AND the bootstrap
		// drain has settled — server.close alone would exit(0) out from
		// under the drain's in-flight database writes. `finally` (not `then`):
		// drainInFlightBootstraps never rejects today (Promise.allSettled
		// inside), but the exit must not hinge on that staying true.
		void Promise.allSettled([bootstrapsDrained, browsersRemoved])
			.then(closeDb)
			.catch((err: Error) => logger.error(`[db] close failed: ${err.message}`))
			.finally(() => {
				clearTimeout(watchdog);
				process.exit(0);
			});
	});
}
