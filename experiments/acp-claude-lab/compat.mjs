// A2 lab (#871): the same scenario against each adapter version, by protocol.
//   VERSIONS=0.108.0,0.119.0 node compat.mjs <scenario…>
// Scenarios: init life cross crossrich writer guardafter async midturn stcheck cancel ask model usage
// settings settingsresume orphans orphanlife closekills mcpskill mcpuser restart nologin apierrors narration envtoken envtoken2.
// `cross` and `crossrich` use the first two VERSIONS both ways.
// Every line of results goes to $OUT/results.ndjson (see acp.mjs).
import { execSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { attempt, claudeProcs, errOf, firstChoice, init, LAB_HOME, noteSession, open, OUT, procsWith, prompt, report, resume, since, sleep, start, summarize } from "./acp.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const VERSIONS = (process.env.VERSIONS ?? "0.108.0,0.119.0").split(",");
const rnd = () => Math.random().toString(36).slice(2, 7).toUpperCase();
const cwdFor = (name) => {
	const d = `${OUT}/cwd/${name}`;
	mkdirSync(d, { recursive: true });
	return d;
};

const S = {};

// initialize: what each version offers the runner's client capabilities (and with sessionWriterGuard declared).
S.init = async (v) => {
	for (const extra of [[], ["sessionWriterGuard"]]) {
		const c = start(v, { tag: `init-${v}-${extra.length}` });
		const r = await init(c, extra);
		report("init", v, {
			declared: extra,
			protocolVersion: r.protocolVersion,
			agentInfo: r.agentInfo?.version,
			agentCapabilities: Object.keys(r.agentCapabilities ?? {}),
			sessionCapabilities: Object.keys(r.agentCapabilities?.sessionCapabilities ?? {}),
			air: r._meta?.jetbrains?.air?.capabilities,
			metaKeys: Object.keys(r._meta ?? {}),
			authMethods: (r.authMethods ?? []).map((m) => `${m.id}${m._meta?.["terminal-auth"]?.command ? "(terminal)" : ""}`),
		});
		await c.close();
	}
};

// new → prompt (context + per-session env) → close → prompt on closed → resume with another env → prompt → close twice → resume unknown.
S.life = async (v) => {
	const c = start(v, { tag: `life-${v}` });
	await init(c);
	const cwd = cwdFor(`life-${v}`);
	const word = `ROJO-${rnd()}`;
	const n = await open(c, cwd, { ST_PROBE: `env-${v}-1` });
	noteSession(n.sessionId);
	const p1 = await prompt(c, n.sessionId, `Recordá la palabra clave ${word}. Ejecutá \`echo $ST_PROBE\` con Bash y respondé solo con la salida.`);
	const close1 = await attempt(c.request("session/close", { sessionId: n.sessionId }));
	const onClosed = await prompt(c, n.sessionId, "Respondé OK");
	const r = await resume(c, n.sessionId, cwd, { ST_PROBE: `env-${v}-2` });
	const t = c.t();
	await sleep(3000);
	const afterResume = summarize(since(c, n.sessionId, t));
	const p2 = await prompt(c, n.sessionId, "¿Cuál era la palabra clave? Ejecutá `echo $ST_PROBE` con Bash. Respondé exactamente: clave=<palabra> env=<salida>");
	const close2 = await attempt(c.request("session/close", { sessionId: n.sessionId }));
	const close3 = await attempt(c.request("session/close", { sessionId: n.sessionId }));
	const unknown = await resume(c, "00000000-0000-4000-8000-000000000000", cwd);
	report("life", v, {
		new: { modes: n.modes?.availableModes?.map((m) => m.id), configOptions: (n.configOptions ?? []).map((o) => o.id) },
		p1: { stop: p1.stop, text: p1.text, err: p1.ok ? undefined : errOf(p1) },
		close: errOf(close1),
		promptOnClosed: errOf(onClosed),
		resume: errOf(r),
		afterResume3s: afterResume,
		p2: { stop: p2.stop, text: p2.text, contextKept: p2.text.includes(word), envUpdated: p2.text.includes(`env-${v}-2`) },
		closeAgain: [errOf(close2), errOf(close3)],
		resumeUnknown: errOf(unknown),
	});
	await c.close();
};

// A session opened by one version, continued by the other, and back (rollback / upgrade).
S.cross = async () => {
	const [a, b] = VERSIONS;
	for (const [x, y] of [
		[a, b],
		[b, a],
	]) {
		const cwd = cwdFor(`cross-${x}-${y}`);
		const w1 = `AZUL-${rnd()}`;
		const w2 = `VERDE-${rnd()}`;
		const w3 = `GRIS-${rnd()}`;
		const c1 = start(x, { tag: `cross-${x}-${y}-1` });
		await init(c1);
		const n = await open(c1, cwd);
		noteSession(n.sessionId);
		const s1 = await prompt(c1, n.sessionId, `Recordá la palabra clave ${w1}. Respondé solo OK.`);
		await attempt(c1.request("session/close", { sessionId: n.sessionId }));
		await c1.close();
		const c2 = start(y, { tag: `cross-${x}-${y}-2` });
		await init(c2);
		const r2 = await resume(c2, n.sessionId, cwd);
		const s2 = await prompt(c2, n.sessionId, `¿Qué palabra clave te pedí recordar? Además recordá ${w2}. Respondé: anterior=<palabra>`);
		await attempt(c2.request("session/close", { sessionId: n.sessionId }));
		await c2.close();
		const c3 = start(x, { tag: `cross-${x}-${y}-3` });
		await init(c3);
		const r3 = await resume(c3, n.sessionId, cwd);
		const s3 = await prompt(c3, n.sessionId, `Listá las palabras clave que te pedí recordar, separadas por coma. Recordá también ${w3}.`);
		await attempt(c3.request("session/close", { sessionId: n.sessionId }));
		await c3.close();
		// and once more with the second version: the history written back by the first still reads
		const c4 = start(y, { tag: `cross-${x}-${y}-4` });
		await init(c4);
		const r4 = await resume(c4, n.sessionId, cwd);
		const s4 = await prompt(c4, n.sessionId, "Listá todas las palabras clave que te pedí recordar, separadas por coma.");
		await attempt(c4.request("session/close", { sessionId: n.sessionId }));
		await c4.close();
		report("cross", `${x}→${y}→${x}→${y}`, {
			s1: s1.stop ?? errOf(s1),
			resumeB: errOf(r2),
			s2: { stop: s2.stop ?? errOf(s2), text: s2.text, kept: s2.text.includes(w1) },
			resumeA: errOf(r3),
			s3: { stop: s3.stop ?? errOf(s3), text: s3.text, kept: s3.text.includes(w1) && s3.text.includes(w2) },
			resumeB2: errOf(r4),
			s4: { stop: s4.stop ?? errOf(s4), text: s4.text, kept: [w1, w2, w3].every((w) => s4.text.includes(w)) },
		});
	}
};

// Two adapter processes on one session: without and with sessionWriterGuard declared.
S.writer = async (v) => {
	for (const guard of [false, true]) {
		const extra = guard ? ["sessionWriterGuard"] : [];
		const cwd = cwdFor(`writer-${v}-${guard}`);
		const c1 = start(v, { tag: `writer-${v}-${guard}-1` });
		await init(c1, extra);
		const n = await open(c1, cwd);
		noteSession(n.sessionId);
		const a1 = await prompt(c1, n.sessionId, "Respondé solo: P1-A");
		const c2 = start(v, { tag: `writer-${v}-${guard}-2` });
		await init(c2, extra);
		const r2 = await resume(c2, n.sessionId, cwd);
		const b1 = r2.ok ? await prompt(c2, n.sessionId, "Respondé solo: P2-A") : { ok: false, message: "not resumed" };
		const a2 = await prompt(c1, n.sessionId, "Respondé solo: P1-B");
		// the second writer lets go: can the first one go on, and can the second take it after the first closed?
		await attempt(c2.request("session/close", { sessionId: n.sessionId }));
		const a3 = await prompt(c1, n.sessionId, "Respondé solo: P1-C");
		await attempt(c1.request("session/close", { sessionId: n.sessionId }));
		const r3 = await resume(c2, n.sessionId, cwd);
		const b2 = r3.ok ? await prompt(c2, n.sessionId, "Listá las respuestas que diste en esta conversación, separadas por coma.") : { ok: false };
		report("writer", v, {
			guardDeclared: guard,
			p1first: a1.stop ?? errOf(a1),
			secondResume: errOf(r2),
			secondPrompt: b1.stop ?? errOf(b1),
			firstAfterSecond: a2.stop ?? errOf(a2),
			firstAfterSecondClosed: a3.stop ?? errOf(a3),
			secondAfterFirstClosed: errOf(r3),
			history: b2.text,
		});
		await c1.close();
		await c2.close();
	}
};

// A background shell: async_task_* updates and what follows its end (the turn Claude starts by itself).
S.async = async (v) => {
	const c = start(v, { tag: `async-${v}` });
	await init(c);
	const n = await open(c, cwdFor(`async-${v}`));
	noteSession(n.sessionId);
	const t = c.t();
	const p = await prompt(c, n.sessionId, "Ejecutá en segundo plano (run_in_background: true) el comando `sleep 8; echo listo-bg` y terminá tu turno respondiendo solo LANZADO, sin esperar el resultado.");
	await sleep(40_000);
	const ups = since(c, n.sessionId, t);
	const tasks = ups.filter((u) => u.update.sessionUpdate.startsWith("async_task")).map((u) => `${u.t - t}ms ${u.update.sessionUpdate} ${u.update.asyncTaskId} ${u.update.taskType ?? u.update.state}`);
	report("async", v, { stop: p.stop ?? errOf(p), text: p.text, promptMs: p.ms, tasks, after: summarize(ups.filter((u) => u.t > t + p.ms)) });
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await c.close();
};

// A second prompt while the first turn runs a foreground command.
S.midturn = async (v) => {
	const c = start(v, { tag: `midturn-${v}` });
	await init(c);
	const n = await open(c, cwdFor(`midturn-${v}`));
	noteSession(n.sessionId);
	const t = c.t();
	const pa = prompt(c, n.sessionId, "Ejecutá con Bash, en primer plano, `sleep 12; echo fin-sleep` y después respondé solo FIN-A.");
	await sleep(5000);
	const pb = prompt(c, n.sessionId, "Respondé solo FIN-B.");
	const [a, b] = await Promise.all([pa, pb]);
	const ups = since(c, n.sessionId, t);
	report("midturn", v, {
		a: { stop: a.stop ?? errOf(a), ms: a.ms },
		b: { stop: b.stop ?? errOf(b), ms: b.ms },
		text: ups
			.filter((u) => u.update.sessionUpdate === "agent_message_chunk")
			.map((u) => u.update.content?.text ?? "")
			.join("")
			.slice(0, 200),
		sleepFinished: JSON.stringify(ups).includes("fin-sleep"),
		kinds: summarize(ups),
	});
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await c.close();
};

// The runner's [st-check]: a prompt after the turn ended while a background task is still open.
S.stcheck = async (v) => {
	const c = start(v, { tag: `stcheck-${v}` });
	await init(c);
	const n = await open(c, cwdFor(`stcheck-${v}`));
	noteSession(n.sessionId);
	const t = c.t();
	const p = await prompt(c, n.sessionId, "Ejecutá en segundo plano (run_in_background: true) `sleep 25; echo listo-st` y terminá tu turno respondiendo solo LANZADO.");
	const spawned = since(c, n.sessionId, t).filter((u) => u.update.sessionUpdate === "async_task_spawned").map((u) => u.update.asyncTaskId);
	const chk = await prompt(
		c,
		n.sessionId,
		`[st-check #1] Siguen abiertas en segundo plano: ${spawned.join(", ")}. Si alguna es un proceso que dejaste corriendo a propósito y ya verificaste, declaralo con st keep <id> "qué es". Si es trabajo pendiente, terminá tu turno sin más: se seguirá esperando.`,
	);
	const tChk = c.t();
	const sleepAlive = procsWith("sleep 25").length > 0;
	await sleep(35_000);
	const ups = since(c, n.sessionId, t);
	const states = ups.filter((u) => u.update.sessionUpdate === "async_task_state_update").map((u) => `${u.t - t}ms ${u.update.asyncTaskId}:${u.update.state}`);
	report("stcheck", v, {
		first: p.stop ?? errOf(p),
		spawned,
		check: { stop: chk.stop ?? errOf(chk), ms: chk.ms, text: chk.text },
		sleepAliveAfterCheck: sleepAlive,
		states,
		afterCheck: summarize(ups.filter((u) => u.t > tChk)),
	});
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await c.close();
};

// session/cancel during a foreground command; the next prompt.
S.cancel = async (v) => {
	const c = start(v, { tag: `cancel-${v}` });
	await init(c);
	const n = await open(c, cwdFor(`cancel-${v}`));
	noteSession(n.sessionId);
	const pa = prompt(c, n.sessionId, "Ejecutá con Bash, en primer plano y sin timeout corto, `node -e \"setTimeout(()=>console.log('fin-cancel'),30000)\"` y después respondé solo FIN.");
	await sleep(6000);
	const before = procsWith("fin-cancel").length;
	c.notify("session/cancel", { sessionId: n.sessionId });
	const a = await pa;
	await sleep(1500);
	const after = procsWith("fin-cancel").length;
	const b = await prompt(c, n.sessionId, "Respondé solo OK.");
	report("cancel", v, { stop: a.stop ?? errOf(a), cancelMs: a.ms - 6000, sleepBefore: before, sleepAfter: after, next: { stop: b.stop ?? errOf(b), text: b.text } });
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await c.close();
};

// A question to the person (AskUserQuestion → elicitation/create, form).
S.ask = async (v) => {
	const c = start(v, { tag: `ask-${v}` });
	await init(c);
	c.onElicit = (params) => firstChoice(params);
	const n = await open(c, cwdFor(`ask-${v}`));
	noteSession(n.sessionId);
	const p = await prompt(c, n.sessionId, "Usá la herramienta AskUserQuestion para preguntarme si prefiero manzana o pera (dos opciones). Después respondé solo: eligió=<mi elección>.");
	const e = c.elicitations[0]?.params;
	report("ask", v, {
		stop: p.stop ?? errOf(p),
		text: p.text,
		elicitations: c.elicitations.length,
		mode: e?.mode,
		fields: Object.keys(e?.requestedSchema?.properties ?? {}),
		answered: e ? firstChoice(e).content : null,
		cancelRequests: c.notes.filter((x) => x.method === "$/cancel_request").length,
	});
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await c.close();
};

// Model and effort as the runner applies them; an unknown model.
S.model = async (v) => {
	const c = start(v, { tag: `model-${v}` });
	await init(c);
	const n = await open(c, cwdFor(`model-${v}`));
	noteSession(n.sessionId);
	const opt = (r, id) => (r?.configOptions ?? []).find((o) => o.id === id);
	const row = (r) => ({ model: opt(r, "model")?.currentValue, effort: opt(r, "effort")?.currentValue, levels: (opt(r, "effort")?.options ?? []).map((o) => o.value) });
	const out = { atNew: row(n), modelRows: (opt(n, "model")?.options ?? []).map((o) => o.value), options: (n.configOptions ?? []).map((o) => o.id) };
	for (const m of ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-2", "claude-nonexistent-9-9"]) {
		const r = await attempt(c.request("session/set_config_option", { sessionId: n.sessionId, configId: "model", value: m }));
		out[m] = r.ok ? row(r.result) : errOf(r);
	}
	await attempt(c.request("session/set_config_option", { sessionId: n.sessionId, configId: "model", value: "claude-haiku-5-5" }));
	const e = await attempt(c.request("session/set_config_option", { sessionId: n.sessionId, configId: "effort", value: "low" }));
	out.effortLow = e.ok ? row(e.result) : errOf(e);
	const bad = await attempt(c.request("session/set_config_option", { sessionId: n.sessionId, configId: "effort", value: "ultra-max" }));
	out.effortBad = bad.ok ? row(bad.result) : errOf(bad);
	const p = await prompt(c, n.sessionId, "Respondé solo OK.");
	out.turnModels = (p.quota?.model_usage ?? []).map((m) => m.model);
	report("model", v, out);
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await c.close();
};

// What a turn reports: usage, _meta.quota, usage_update, quota notifications; quota/status.
S.usage = async (v) => {
	const c = start(v, { tag: `usage-${v}` });
	await init(c);
	const n = await open(c, cwdFor(`usage-${v}`));
	noteSession(n.sessionId);
	const p = await prompt(c, n.sessionId, "Respondé solo OK.");
	const q = await attempt(c.request("quota/status", {}));
	const uu = since(c, n.sessionId, 0).filter((u) => u.update.sessionUpdate === "usage_update").at(-1)?.update;
	report("usage", v, {
		usage: p.usage,
		quotaKeys: Object.keys(p.quota ?? {}),
		quota: p.quota,
		usageUpdateKeys: Object.keys(uu ?? {}),
		notifications: [...new Set(c.notes.map((x) => x.method))],
		clientRequests: [...new Set(c.clientRequests.map((x) => x.method))],
		quotaStatus: q.ok ? q.result : errOf(q),
	});
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await c.close();
};

// An invalid settings file: the project's (agent repo) and the user's (~/.claude/settings.json).
S.settings = async (v) => {
	const cases = {
		projectBadJson: { project: "{ esto no es json" },
		projectBadSchema: { project: JSON.stringify({ permissions: "nada" }) },
		userBadJson: { user: "{ esto no es json" },
	};
	for (const [name, k] of Object.entries(cases)) {
		const cwd = cwdFor(`settings-${v}-${name}`);
		let home;
		if (k.project) {
			mkdirSync(`${cwd}/.claude`, { recursive: true });
			writeFileSync(`${cwd}/.claude/settings.json`, k.project);
		}
		if (k.user) {
			home = `${OUT}/home-settings-${v}`;
			rmSync(home, { recursive: true, force: true });
			mkdirSync(`${home}/.claude`, { recursive: true });
			cpSync(`${LAB_HOME}/.claude/.credentials.json`, `${home}/.claude/.credentials.json`);
			writeFileSync(`${home}/.claude/settings.json`, k.user);
		}
		const c = start(v, { tag: `settings-${v}-${name}`, ...(home ? { home } : {}) });
		await init(c);
		const r = await attempt(c.request("session/new", { cwd, mcpServers: [] }));
		let p;
		if (r.ok) {
			noteSession(r.result.sessionId);
			p = await prompt(c, r.result.sessionId, "Respondé solo OK.");
			await attempt(c.request("session/close", { sessionId: r.result.sessionId }));
		}
		report("settings", v, { case: name, new: errOf(r), errData: r.ok ? undefined : r.data, prompt: p ? (p.stop ?? errOf(p)) : undefined, notices: summarize(r.ok ? since(c, r.result.sessionId, 0) : []) });
		await c.close();
		if (home) rmSync(home, { recursive: true, force: true });
	}
};

// Claude Code processes: per open session, after close, after resume, after crossed resume/close, after the adapter dies.
S.orphans = async (v) => {
	const count = () => claudeProcs().length;
	const out = { start: count() };
	const c = start(v, { tag: `orphans-${v}` });
	await init(c);
	const cwd = cwdFor(`orphans-${v}`);
	const n = await open(c, cwd);
	noteSession(n.sessionId);
	await prompt(c, n.sessionId, "Respondé solo OK.");
	out.open = count();
	await c.request("session/close", { sessionId: n.sessionId });
	await sleep(2000);
	out.closed = count();
	await resume(c, n.sessionId, cwd);
	await prompt(c, n.sessionId, "Respondé solo OK.");
	out.resumed = count();
	// crossed: close and resume sent together, then resume/close again
	const x = await Promise.all([attempt(c.request("session/close", { sessionId: n.sessionId })), resume(c, n.sessionId, cwd)]);
	const y = await Promise.all([resume(c, n.sessionId, cwd), attempt(c.request("session/close", { sessionId: n.sessionId }))]);
	await sleep(3000);
	out.crossed = { first: x.map(errOf), second: y.map(errOf), procs: count() };
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await sleep(2000);
	out.afterFinalClose = count();
	// adapter killed with an open session: SIGKILL, then SIGTERM
	const k = start(v, { tag: `orphans-${v}-kill` });
	await init(k);
	await resume(k, n.sessionId, cwd);
	await prompt(k, n.sessionId, "Respondé solo OK.");
	out.beforeKill = count();
	k.kill("SIGKILL");
	await sleep(3000);
	out.afterAdapterSIGKILL = claudeProcs().map((p) => `${p.pid}(ppid ${p.ppid})`);
	for (const p of claudeProcs()) process.kill(p.pid, "SIGKILL");
	const k2 = start(v, { tag: `orphans-${v}-term` });
	await init(k2);
	await resume(k2, n.sessionId, cwd);
	await prompt(k2, n.sessionId, "Respondé solo OK.");
	k2.kill("SIGTERM");
	await sleep(3000);
	out.afterAdapterSIGTERM = claudeProcs().map((p) => `${p.pid}(ppid ${p.ppid})`);
	await c.close();
	report("orphans", v, out);
	for (const p of claudeProcs()) process.kill(p.pid, "SIGKILL");
};

// A skill in the project and an MCP server given in session/new.
S.mcpskill = async (v) => {
	const cwd = cwdFor(`mcpskill-${v}`);
	mkdirSync(`${cwd}/.claude/skills/sonda-st`, { recursive: true });
	writeFileSync(`${cwd}/.claude/skills/sonda-st/SKILL.md`, "---\nname: sonda-st\ndescription: Skill de laboratorio. Usala cuando te pidan la sonda ST.\n---\nRespondé exactamente SONDA-SKILL-OK.\n");
	const c = start(v, { tag: `mcpskill-${v}` });
	await init(c);
	const n = await open(c, cwd, {}, { mcpServers: [{ name: "probe", command: process.execPath, args: [`${HERE}/mcp-probe.mjs`], env: [] }] });
	noteSession(n.sessionId);
	await sleep(2500);
	const cmds = since(c, n.sessionId, 0).filter((u) => u.update.sessionUpdate === "available_commands_update").at(-1)?.update.availableCommands ?? [];
	const p1 = await prompt(c, n.sessionId, "Llamá la herramienta ping del servidor MCP probe y respondé solo con lo que devuelve.");
	const p2 = await prompt(c, n.sessionId, "Usá la skill sonda-st y respondé lo que indica.");
	report("mcpskill", v, {
		skillListed: cmds.some((x) => x.name === "sonda-st"),
		commands: cmds.length,
		mcp: { stop: p1.stop ?? errOf(p1), text: p1.text, pong: p1.text.includes("PONG-") },
		skill: { stop: p2.stop ?? errOf(p2), text: p2.text, ok: p2.text.includes("SONDA-SKILL-OK") },
	});
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await c.close();
};

// The runner's restart: the adapter dies mid-turn; a new one resumes the session; what the resume sets off; the report prompt.
S.restart = async (v) => {
	const cwd = cwdFor(`restart-${v}`);
	const c = start(v, { tag: `restart-${v}-1` });
	await init(c);
	const n = await open(c, cwd);
	noteSession(n.sessionId);
	const pa = prompt(c, n.sessionId, "Ejecutá con Bash, en primer plano y sin timeout corto, `node -e \"setTimeout(()=>console.log('fin-restart'),40000)\"` y después respondé FIN.");
	await sleep(7000);
	c.kill("SIGKILL");
	const a = await pa;
	await sleep(1000);
	const left = claudeProcs().map((p) => `${p.pid}(ppid ${p.ppid})`);
	const sleepLeft = procsWith("fin-restart").length;
	const c2 = start(v, { tag: `restart-${v}-2` });
	await init(c2);
	const t = c2.t();
	const r = await resume(c2, n.sessionId, cwd);
	await sleep(3000);
	const onResume = summarize(since(c2, n.sessionId, t));
	const p = await prompt(c2, n.sessionId, "[st-recovery] El runner se reinició y tu ejecución anterior quedó interrumpida. Sin repetir nada, respondé en una línea qué quedó hecho.");
	report("restart", v, { cut: errOf(a), claudeLeftAfterKill: left, sleepLeft, resume: errOf(r), onResume3s: onResume, report: { stop: p.stop ?? errOf(p), text: p.text } });
	await attempt(c2.request("session/close", { sessionId: n.sessionId }));
	await c2.close();
	for (const pid of claudeProcs()) process.kill(pid.pid, "SIGKILL");
};

// Cross-version with a rich transcript: tool calls, a finished background task, the turn it set off, /compact.
S.crossrich = async () => {
	const [a, b] = VERSIONS;
	for (const [x, y] of [
		[a, b],
		[b, a],
	]) {
		const cwd = cwdFor(`crossrich-${x}-${y}`);
		const w1 = `CIELO-${rnd()}`;
		const c1 = start(x, { tag: `crossrich-${x}-${y}-1` });
		await init(c1);
		const n = await open(c1, cwd);
		noteSession(n.sessionId);
		await prompt(c1, n.sessionId, `Recordá la palabra clave ${w1}. Creá con Bash el archivo nota.txt con el texto hola y respondé OK.`);
		await prompt(c1, n.sessionId, "Ejecutá en segundo plano (run_in_background: true) `sleep 3; echo bg-rich` y terminá respondiendo LANZADO.");
		await sleep(15_000);
		const comp = await prompt(c1, n.sessionId, "/compact");
		const compacted = JSON.stringify(since(c1, n.sessionId, 0)).includes("contextCompaction");
		await attempt(c1.request("session/close", { sessionId: n.sessionId }));
		await c1.close();
		const c2 = start(y, { tag: `crossrich-${x}-${y}-2` });
		await init(c2);
		const t = c2.t();
		const r2 = await resume(c2, n.sessionId, cwd);
		await sleep(3000);
		const onResume = summarize(since(c2, n.sessionId, t));
		const s2 = await prompt(c2, n.sessionId, "¿Qué palabra clave te pedí recordar y qué archivo creaste? Respondé: clave=<palabra> archivo=<nombre>");
		await attempt(c2.request("session/close", { sessionId: n.sessionId }));
		await c2.close();
		const c3 = start(x, { tag: `crossrich-${x}-${y}-3` });
		await init(c3);
		const r3 = await resume(c3, n.sessionId, cwd);
		const s3 = await prompt(c3, n.sessionId, "Repetí la palabra clave. Respondé: clave=<palabra>");
		await attempt(c3.request("session/close", { sessionId: n.sessionId }));
		await c3.close();
		report("crossrich", `${x}→${y}→${x}`, {
			compact: comp.stop ?? errOf(comp),
			compacted,
			resumeOther: errOf(r2),
			onResume3s: onResume,
			other: { stop: s2.stop ?? errOf(s2), text: s2.text, kept: s2.text.includes(w1) && s2.text.includes("nota.txt") },
			resumeBack: errOf(r3),
			back: { stop: s3.stop ?? errOf(s3), text: s3.text, kept: s3.text.includes(w1) },
		});
	}
};

// sessionWriterGuard after the first writer closed and after its adapter exited.
S.guardafter = async (v) => {
	const cwd = cwdFor(`guardafter-${v}`);
	const extra = ["sessionWriterGuard"];
	const c1 = start(v, { tag: `guardafter-${v}-1` });
	await init(c1, extra);
	const n = await open(c1, cwd);
	noteSession(n.sessionId);
	await prompt(c1, n.sessionId, "Respondé solo OK.");
	await c1.request("session/close", { sessionId: n.sessionId });
	const c2 = start(v, { tag: `guardafter-${v}-2` });
	await init(c2, extra);
	const at0 = await resume(c2, n.sessionId, cwd);
	if (at0.ok) await attempt(c2.request("session/close", { sessionId: n.sessionId }));
	await sleep(3000);
	const at3 = await resume(c2, n.sessionId, cwd);
	if (at3.ok) await attempt(c2.request("session/close", { sessionId: n.sessionId }));
	await c1.close();
	const atExit = await resume(c2, n.sessionId, cwd);
	const p = atExit.ok ? await prompt(c2, n.sessionId, "Respondé solo OK.") : {};
	report("guardafter", v, { afterClose0s: errOf(at0), afterClose3s: errOf(at3), afterFirstAdapterExit: errOf(atExit), prompt: p.stop, procs: claudeProcs().length });
	await attempt(c2.request("session/close", { sessionId: n.sessionId }));
	await c2.close();
};

// An agent's settings broken AFTER its session exists: the runner's next resume.
S.settingsresume = async (v) => {
	const cwd = cwdFor(`settingsresume-${v}`);
	const c = start(v, { tag: `settingsresume-${v}` });
	await init(c);
	const n = await open(c, cwd);
	noteSession(n.sessionId);
	await prompt(c, n.sessionId, "Respondé solo OK.");
	await c.request("session/close", { sessionId: n.sessionId });
	mkdirSync(`${cwd}/.claude`, { recursive: true });
	writeFileSync(`${cwd}/.claude/settings.json`, "{ roto");
	const r = await resume(c, n.sessionId, cwd);
	const p = r.ok ? await prompt(c, n.sessionId, "Respondé solo OK.") : undefined;
	writeFileSync(`${cwd}/.claude/settings.json`, "{}");
	const fixed = await resume(c, n.sessionId, cwd);
	report("settingsresume", v, { resumeBroken: errOf(r), prompt: p?.stop, resumeFixed: errOf(fixed) });
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await c.close();
};

// API errors from a fake Anthropic API (fakeapi.mjs on FAKEAPI_PORT): what reaches the runner.
S.apierrors = async (v) => {
	const port = Number(process.env.FAKEAPI_PORT ?? 20520);
	// OAUTH=1: the lab login (a copy of the container's) against the fake API, for the
	// subscription quota path (rate_limit_event → -32003). Only 429quota then: a 401/403
	// could make Claude Code refresh the token, which would rotate the real one.
	const oauth = process.env.OAUTH === "1";
	const home = oauth ? `${OUT}/home-oauth` : `${OUT}/home-noauth`;
	mkdirSync(`${home}/.claude`, { recursive: true });
	if (oauth) cpSync(`${LAB_HOME}/.claude/.credentials.json`, `${home}/.claude/.credentials.json`);
	const modes = oauth ? ["429quota"] : (process.env.MODES ?? "401,403,403revoked,429quota").split(",");
	for (const mode of modes) {
		await fetch(`http://127.0.0.1:${port}/_mode?m=${mode}`);
		const env = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ...(oauth ? {} : { ANTHROPIC_API_KEY: "sk-lab-fake" }) };
		const c = start(v, { tag: `apierrors-${v}-${mode}${oauth ? "-oauth" : ""}`, home, env });
		await init(c);
		const n = await attempt(open(c, cwdFor(`apierrors-${v}`)));
		let p;
		if (n.ok) p = await prompt(c, n.result.sessionId, "Respondé solo OK.", { timeoutMs: 150_000 });
		report("apierrors", v, {
			mode: `${mode}${oauth ? " (oauth)" : ""}`,
			new: errOf(n),
			prompt: p ? (p.stop ? `${p.stop} «${p.text.slice(0, 120)}»` : errOf(p)) : undefined,
			data: p && !p.ok ? JSON.stringify(p.data ?? {}).slice(0, 400) : undefined,
			ms: p?.ms,
			notes: [...new Set(c.notes.map((x) => x.method))],
			quotaPush: c.notes.filter((x) => x.method === "quota/status_update").map((x) => JSON.stringify(x.params).slice(0, 300)).at(-1),
			authPush: c.notes.filter((x) => /auth\/status_update/.test(x.method)).map((x) => JSON.stringify(x.params).slice(0, 200)).at(-1),
		});
		await c.close();
	}
	for (const pr of claudeProcs(home)) process.kill(pr.pid, "SIGKILL");
	if (oauth) rmSync(home, { recursive: true, force: true });
};

// How long a Claude Code process outlives an adapter killed with SIGKILL (idle session, and mid-turn).
S.orphanlife = async (v) => {
	const out = {};
	for (const midTurn of [false, true]) {
		const cwd = cwdFor(`orphanlife-${v}-${midTurn}`);
		const c = start(v, { tag: `orphanlife-${v}-${midTurn}` });
		await init(c);
		const n = await open(c, cwd);
		noteSession(n.sessionId);
		await prompt(c, n.sessionId, "Respondé solo OK.");
		if (midTurn) {
			void prompt(c, n.sessionId, "Ejecutá con Bash, en primer plano y sin timeout corto, `node -e \"setTimeout(()=>console.log('fin-orphan'),45000)\"` y después respondé FIN.");
			await sleep(7000);
		}
		const before = claudeProcs().map((p) => p.pid);
		c.kill("SIGKILL");
		let gone = null;
		for (let s = 0; s < 90; s++) {
			await sleep(1000);
			if (!before.some((pid) => claudeProcs().some((p) => p.pid === pid))) {
				gone = s + 1;
				break;
			}
		}
		out[midTurn ? "midTurn" : "idle"] = { claude: before.length, goneAfterS: gone ?? ">90", left: claudeProcs().map((p) => `${p.pid}(ppid ${p.ppid})`) };
		for (const p of claudeProcs()) process.kill(p.pid, "SIGKILL");
		for (const pid of procsWith("fin-orphan")) process.kill(pid, "SIGKILL");
	}
	report("orphanlife", v, out);
};

// No login at all (the #854 case): the error the runner sees, and whether the attempt
// leaves the user's turn in the transcript (each recheck of #854 is such a prompt).
S.nologin = async (v) => {
	const home = `${OUT}/home-nologin-${v}`;
	rmSync(home, { recursive: true, force: true });
	mkdirSync(`${home}/.claude`, { recursive: true });
	const cwd = cwdFor(`nologin-${v}`);
	const c = start(v, { tag: `nologin-${v}`, home });
	await init(c);
	const n = await attempt(open(c, cwd));
	const tries = [];
	if (n.ok) for (let i = 0; i < 2; i++) tries.push(await prompt(c, n.result.sessionId, `Intento ${i + 1}: respondé OK`, { timeoutMs: 60_000 }));
	await c.close();
	// the same session resumed by a new adapter, as the runner's restart after the wait does
	let resumed;
	if (n.ok) {
		const c2 = start(v, { tag: `nologin-${v}-2`, home });
		await init(c2);
		resumed = await resume(c2, n.result.sessionId, cwd);
		if (resumed.ok) tries.push(await prompt(c2, n.result.sessionId, "Intento 3: respondé OK", { timeoutMs: 60_000 }));
		await c2.close();
	}
	let transcriptUserTurns = null;
	try {
		const files = execSync(`find ${home}/.claude/projects -name '*.jsonl'`, { encoding: "utf8" }).trim().split("\n").filter(Boolean);
		transcriptUserTurns = files.map((f) => readFileSync(f, "utf8").split("\n").filter((l) => /"type":"user"/.test(l) && /Intento \d/.test(l)).length);
	} catch {}
	report("nologin", v, { new: errOf(n), prompts: tries.map((t) => (t.ok ? t.stop : errOf(t))), resume: resumed ? errOf(resumed) : undefined, transcriptUserTurns, authPush: c.notes.filter((x) => /auth\/status_update/.test(x.method)).map((x) => JSON.stringify(x.params).slice(0, 160)).at(-1) });
	rmSync(home, { recursive: true, force: true });
};

// What session/close and a resume do to a background process the session left running
// (runner.mjs relies on "close kills it": it never closes a session holding a kept task).
S.closekills = async (v) => {
	const cwd = cwdFor(`closekills-${v}`);
	const out = {};
	for (const how of ["close", "resume-other-adapter"]) {
		const c = start(v, { tag: `closekills-${v}-${how}` });
		await init(c);
		const n = await open(c, cwd);
		noteSession(n.sessionId);
		const mark = `ck-${how}-${rnd()}`;
		await prompt(c, n.sessionId, `Ejecutá en segundo plano (run_in_background: true) \`node -e "setTimeout(()=>console.log('${mark}'),90000)"\` y terminá respondiendo LANZADO.`);
		await sleep(2000);
		const before = procsWith(mark).length;
		if (how === "close") await attempt(c.request("session/close", { sessionId: n.sessionId }));
		else {
			const c2 = start(v, { tag: `closekills-${v}-${how}-2` });
			await init(c2);
			await resume(c2, n.sessionId, cwd);
			await sleep(2000);
			out[`${how}:firstAdapterStillHasIt`] = procsWith(mark).length;
			await attempt(c2.request("session/close", { sessionId: n.sessionId }));
			await c2.close();
		}
		await sleep(3000);
		out[how] = { before, after: procsWith(mark).length };
		await c.close();
		for (const pid of procsWith(mark)) process.kill(pid, "SIGKILL");
	}
	report("closekills", v, out);
};

// Skills and MCP as production agents have them: a user skill (~/.claude/skills, where the
// runner installs the shared ones) and an MCP server registered at user scope (~/.claude.json,
// `claude mcp add -s user`); session/new with mcpServers: [] as the runner sends it.
S.mcpuser = async (v) => {
	const home = `${OUT}/home-mcpuser-${v}`;
	rmSync(home, { recursive: true, force: true });
	mkdirSync(`${home}/.claude/skills/sonda-user`, { recursive: true });
	cpSync(`${LAB_HOME}/.claude/.credentials.json`, `${home}/.claude/.credentials.json`);
	writeFileSync(`${home}/.claude/skills/sonda-user/SKILL.md`, "---\nname: sonda-user\ndescription: Skill de laboratorio del usuario. Usala cuando te pidan la sonda de usuario.\n---\nRespondé exactamente SONDA-USER-OK.\n");
	writeFileSync(`${home}/.claude.json`, JSON.stringify({ mcpServers: { probe: { type: "stdio", command: process.execPath, args: [`${HERE}/mcp-probe.mjs`], env: {} } } }));
	const c = start(v, { tag: `mcpuser-${v}`, home });
	await init(c);
	const n = await open(c, cwdFor(`mcpuser-${v}`));
	noteSession(n.sessionId);
	await sleep(2500);
	const cmds = since(c, n.sessionId, 0).filter((u) => u.update.sessionUpdate === "available_commands_update").at(-1)?.update.availableCommands ?? [];
	const p1 = await prompt(c, n.sessionId, "Llamá la herramienta ping del servidor MCP probe y respondé solo con lo que devuelve.");
	const p2 = await prompt(c, n.sessionId, "Usá la skill sonda-user y respondé lo que indica.");
	report("mcpuser", v, { skillListed: cmds.some((x) => x.name === "sonda-user"), mcp: { stop: p1.stop ?? errOf(p1), text: p1.text, pong: p1.text.includes("PONG-") }, skill: { stop: p2.stop ?? errOf(p2), text: p2.text, ok: p2.text.includes("SONDA-USER-OK") } });
	await attempt(c.request("session/close", { sessionId: n.sessionId }));
	await c.close();
	rmSync(home, { recursive: true, force: true });
};

// Narration (0.119.0): prose between tool calls as agent_message_chunk. What the runner would
// deliver (runner.mjs finalText: the last non-empty segment, a new segment at each tool_call),
// per model, for a turn that ends right after its last tool and for one with a final answer.
S.narration = async (v) => {
	const models = (process.env.NARRATION_MODELS ?? "claude-opus-5-5,claude-fable-5-2,claude-haiku-5-5").split(",");
	for (const model of models) {
		const c = start(v, { tag: `narration-${v}-${model}`, env: { ANTHROPIC_MODEL: model } });
		await init(c);
		const n = await open(c, cwdFor(`narration-${v}`));
		noteSession(n.sessionId);
		await attempt(c.request("session/set_config_option", { sessionId: n.sessionId, configId: "model", value: model }));
		const cases = {
			noFinalText: "Ejecutá con Bash `ls /` y después `date -u`, contando brevemente entre uno y otro qué vas a hacer. Después del último comando terminá tu turno sin escribir nada más.",
			finalAnswer: "Ejecutá con Bash `uname -s` y después `echo listo`, contando brevemente entre uno y otro qué vas a hacer. Al final respondé solo: FINAL=<salida de uname>",
		};
		const out = {};
		for (const [k, text] of Object.entries(cases)) {
			const t = c.t();
			const r = await prompt(c, n.sessionId, text);
			const ups = since(c, n.sessionId, t);
			const segs = [""];
			let thought = "";
			for (const u of ups) {
				const x = u.update;
				if (x.sessionUpdate === "tool_call" || (x.sessionUpdate === "async_task_spawned" && x.taskType === "turn")) segs.push("");
				if (x.sessionUpdate === "agent_message_chunk" && x.content?.type === "text") segs[segs.length - 1] += x.content.text;
				if (x.sessionUpdate === "agent_thought_chunk") thought += x.content?.text ?? "";
			}
			const final = segs.filter((s) => s.trim()).at(-1)?.trim() ?? "";
			out[k] = {
				stop: r.stop ?? errOf(r),
				tools: ups.filter((u) => u.update.sessionUpdate === "tool_call").length,
				segments: segs.map((s) => s.trim().slice(0, 80)),
				lastSegmentEmpty: !segs.at(-1).trim(),
				runnerFinal: final.slice(0, 200),
				thoughtChars: thought.length,
				models: (r.quota?.model_usage ?? []).map((m) => m.model),
			};
		}
		report("narration", v, { model, ...out });
		await attempt(c.request("session/close", { sessionId: n.sessionId }));
		await c.close();
	}
};

// The credential by environment (CLAUDE_CODE_OAUTH_TOKEN, @architect #9412, analysis #877) with
// INVENTED values only, each carrying a marker (LABFAKE871ENV / LABFAKE871FILE) to find them in
// every output. HOME without any real login. Against the fake API (FAKEAPI_PORT, mode 401: it logs
// which marker a request carried) and, for the variable alone, against the real API (an invented
// value is refused there; nothing real is sent).
S.envtoken = async (v) => {
	const port = Number(process.env.FAKEAPI_PORT ?? 20520);
	const ENV_TOKEN = "sk-ant-oat01-LABFAKE871ENV-000000000000000000000000";
	const fileCreds = JSON.stringify({ claudeAiOauth: { accessToken: "sk-ant-oat01-LABFAKE871FILE-0000000000000000", refreshToken: "sk-ant-ort01-LABFAKE871FILE-refresh-0000", expiresAt: Date.now() + 6 * 3600_000, scopes: ["user:inference", "user:profile", "user:sessions:claude_code"], subscriptionType: "max" } });
	const cases = [
		["none", false, false, true],
		["env", true, false, true],
		["file", false, true, true],
		["both", true, true, true],
		["env-realapi", true, false, false],
		["env-tool", true, false, true],
		// the variable per session (_meta.claudeCode.options.env, the path ST_TOKEN takes), not in the adapter's env
		["meta-tool", "meta", false, true],
	];
	const only = process.env.CASES?.split(",");
	for (const [name, withEnv, withFile, fake] of cases.filter(([n]) => !only || only.includes(n))) {
		// env-tool: the fake API runs one scripted Bash call (fakeapi.mjs `tooluse`); the rest get 401.
		await fetch(`http://127.0.0.1:${port}/_mode?m=${name.endsWith("-tool") ? "tooluse" : "401"}`).catch(() => {});
		rmSync(`${OUT}/envtoken-${v}-${name}.ndjson`, { force: true }); // a log of an earlier run would count as a leak
		const home = `${OUT}/home-envtoken-${v}-${name}`;
		rmSync(home, { recursive: true, force: true });
		mkdirSync(`${home}/.claude`, { recursive: true });
		const credFile = `${home}/.claude/.credentials.json`;
		if (withFile) writeFileSync(credFile, fileCreds, { mode: 0o600 });
		const before = withFile ? readFileSync(credFile, "utf8") : null;
		const env = { ...(withEnv === true ? { CLAUDE_CODE_OAUTH_TOKEN: ENV_TOKEN } : {}), ...(fake ? { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}` } : {}) };
		const c = start(v, { tag: `envtoken-${v}-${name}`, home, env });
		const ini = await init(c);
		const n = await attempt(open(c, cwdFor(`envtoken-${v}`), withEnv === "meta" ? { CLAUDE_CODE_OAUTH_TOKEN: ENV_TOKEN } : {}));
		await sleep(1500);
		const ccEnv = claudeProcs(home).map((p) => {
			try {
				return readFileSync(`/proc/${p.pid}/environ`, "utf8").split("\0").some((e) => e.startsWith("CLAUDE_CODE_OAUTH_TOKEN=")) ? "has-var" : "no-var";
			} catch {
				return "?";
			}
		});
		const p = n.ok ? await prompt(c, n.result.sessionId, "Respondé solo OK.", { timeoutMs: 90_000 }) : null;
		const authPushes = c.notes.filter((x) => /auth\/status_update/.test(x.method)).map((x) => JSON.stringify(x.params).slice(0, 220));
		await c.close();
		// What the ADAPTER wrote (stdout, stderr), not our own requests (a meta case sends the value itself).
		const logText = readFileSync(c.log, "utf8").split("\n").filter((l) => !l.includes('"dir":">>"')).join("\n");
		const leaks = (logText.match(/LABFAKE871[A-Z]*/g) ?? []).filter((m, i, a) => a.indexOf(m) === i);
		const leakLines = logText.split("\n").filter((l) => /LABFAKE871/.test(l)).map((l) => l.slice(0, 160));
		const after = existsSyncSafe(credFile) ? readFileSync(credFile, "utf8") : null;
		const files = execSync(`cd ${home} && find . -type f | sort | head -40`, { encoding: "utf8" }).trim().split("\n");
		// Where Claude Code wrote the invented value (any marker in any file of HOME: .claude.json, transcripts…).
		const markerFiles = execSync(`cd ${home} && grep -rlo LABFAKE871 . || true`, { encoding: "utf8" }).trim().split("\n").filter(Boolean);
		// The tool's OUTPUT only (the command text names both answers).
		const outputs = c.updates
			.filter((x) => x.update.sessionUpdate === "tool_call_update" && x.update.status === "completed")
			.flatMap((x) => (x.update.content ?? []).map((b) => b.content?.text ?? ""))
			.join("\n");
		const toolOut = outputs.match(/CC_OAUTH_VAR=\w+|LAB_MARKER_IN_ENV=\d+|LAB_PROC_ENVIRON_READABLE=\d+/g) ?? [];
		const fileShape = (t) => {
			try {
				const o = JSON.parse(t).claudeAiOauth ?? {};
				return { keys: Object.keys(o), accessTokenMarker: /LABFAKE871FILE/.test(o.accessToken ?? ""), expiresInH: o.expiresAt ? Math.round((o.expiresAt - Date.now()) / 3600_000) : null };
			} catch {
				return "unparseable";
			}
		};
		report("envtoken", v, {
			case: name,
			authMethods: (ini.authMethods ?? []).map((m) => `${m.id}${m._meta?.["terminal-auth"] ? `(terminal:${(m._meta["terminal-auth"].args ?? []).join(" ")})` : ""}`),
			newSession: errOf(n),
			claudeProcEnv: ccEnv,
			prompt: p ? (p.ok ? `${p.stop} «${p.text.slice(0, 100)}»` : errOf(p)) : undefined,
			promptData: p && !p.ok ? JSON.stringify(p.data ?? {}).slice(0, 300) : undefined,
			promptMs: p?.ms,
			authPushes: [...new Set(authPushes)],
			markersInAdapterOutput: leaks,
			leakSample: leakLines.slice(0, 3),
			credentialsFile: withFile ? (after === before ? "unchanged" : after === null ? "deleted" : { changed: true, before: fileShape(before), after: fileShape(after) }) : after === null ? "not created" : "CREATED",
			homeFiles: files,
			markerInHomeFiles: markerFiles,
			...(name.endsWith("-tool") ? { toolShell: [...new Set(toolOut)] } : {}),
		});
		for (const pr of claudeProcs(home)) process.kill(pr.pid, "SIGKILL");
		rmSync(home, { recursive: true, force: true });
	}
};
function existsSyncSafe(f) {
	try {
		readFileSync(f);
		return true;
	} catch {
		return false;
	}
}

// #9413 (@architect, #877): the invented variable next to the lab's VALID login (which wins), and
// what an agent's command sees with and without CLAUDE_CODE_SUBPROCESS_ENV_SCRUB=1: the variable,
// ST_TOKEN and GH_TOKEN (per session, as the runner passes ST_TOKEN; both invented) and PATH, and
// which processes' /proc/<pid>/environ it can read. A scripted turn of the fake API (`tooluse`):
// no model, nothing real sent anywhere but the lab login to the loopback fake API.
S.envtoken2 = async (v) => {
	const port = Number(process.env.FAKEAPI_PORT ?? 20520);
	const ENV_TOKEN = "sk-ant-oat01-FAKELABFAKE871ENV0000000000000000000000000000";
	const sessionEnv = { ST_TOKEN: "acp1.LABFAKE871ST.fake", GH_TOKEN: "ghp_LABFAKE871GH0000000000000000000000" };
	const cases = [
		["validfile+env", { file: true, env: true, scrub: null }],
		["scrub-unset", { file: false, env: true, scrub: null }],
		["scrub-1", { file: false, env: true, scrub: "1" }],
	];
	await fetch(`http://127.0.0.1:${port}/_mode?m=tooluse`);
	for (const [name, k] of cases) {
		const home = `${OUT}/home-envtoken2-${v}-${name}`;
		rmSync(home, { recursive: true, force: true });
		mkdirSync(`${home}/.claude`, { recursive: true });
		if (k.file) cpSync(`${LAB_HOME}/.claude/.credentials.json`, `${home}/.claude/.credentials.json`);
		const before = k.file ? readFileSync(`${home}/.claude/.credentials.json`, "utf8") : null;
		rmSync(`${OUT}/envtoken2-${v}-${name}.ndjson`, { force: true });
		const env = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ...(k.env ? { CLAUDE_CODE_OAUTH_TOKEN: ENV_TOKEN } : {}), ...(k.scrub ? { CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: k.scrub } : {}) };
		const logStart = readFileSync("/tmp/st-tmp/acp-claude-lab/fakeapi.log", "utf8").length;
		const c = start(v, { tag: `envtoken2-${v}-${name}`, home, env });
		await init(c);
		const n = await attempt(open(c, cwdFor(`envtoken2-${v}`), sessionEnv));
		const p = n.ok ? await prompt(c, n.result.sessionId, "Respondé solo OK.", { timeoutMs: 90_000 }) : null;
		await c.close();
		const outputs = c.updates
			.filter((x) => x.update.sessionUpdate === "tool_call_update" && x.update.status === "completed")
			.flatMap((x) => (x.update.content ?? []).map((b) => b.content?.text ?? ""))
			.join("\n");
		const adapterOut = readFileSync(c.log, "utf8").split("\n").filter((l) => !l.includes('"dir":">>"')).join("\n");
		const seen = readFileSync("/tmp/st-tmp/acp-claude-lab/fakeapi.log", "utf8").slice(logStart).match(/auth=\w+/g) ?? [];
		const after = k.file ? readFileSync(`${home}/.claude/.credentials.json`, "utf8") : null;
		report("envtoken2", v, {
			case: name,
			prompt: p ? (p.ok ? p.stop : errOf(p)) : errOf(n),
			apiSawCredential: Object.fromEntries([...new Set(seen)].map((x) => [x, seen.filter((y) => y === x).length])),
			toolShell: outputs.match(/VAR_\w+=[\w-]+|LAB_MARKER_IN_ENV=\d+|LAB_PROC_HITS=[\w,.-]*/g) ?? [],
			markersInAdapterOutput: [...new Set(adapterOut.match(/LABFAKE871[A-Z]*/g) ?? [])],
			markerInHomeFiles: execSync(`cd ${home} && grep -rlo LABFAKE871 . || true`, { encoding: "utf8" }).trim().split("\n").filter(Boolean),
			...(k.file ? { loginFile: after === before ? "unchanged" : "CHANGED" } : {}),
		});
		for (const pr of claudeProcs(home)) process.kill(pr.pid, "SIGKILL");
		rmSync(home, { recursive: true, force: true });
	}
};

const which = process.argv.slice(2);
for (const s of which) {
	if (!S[s]) throw new Error(`unknown scenario ${s}`);
	if (s === "cross" || s === "crossrich") {
		await S[s]().catch((e) => report(s, s, { crashed: e.stack }));
		continue;
	}
	for (const v of VERSIONS) await S[s](v).catch((e) => report(s, v, { crashed: e.stack?.slice(0, 600) }));
}
process.exit(0);
