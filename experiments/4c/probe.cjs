// Preloaded into the backend (`node --require probe.cjs dist/index.js`): event-loop
// delay, CPU, RSS and the container's cgroup, read per phase over a port of its own.
// Nothing in the backend changes. Never in NODE_OPTIONS: `docker exec node …` would
// inherit it (and its port). Worker threads inherit --require: main thread only.
//   GET /   the window since the previous GET (or boot), and starts another
const { isMainThread } = require("node:worker_threads");
if (isMainThread) {
	const { createServer } = require("node:http");
	const { readFileSync } = require("node:fs");
	const { monitorEventLoopDelay } = require("node:perf_hooks");
	// 5 ms, not 1: the sampler itself is work on the loop it measures. The reading
	// includes the resolution, so an idle loop reads ~5 ms, not 0: `delay` subtracts it.
	const RES = 5;
	const h = monitorEventLoopDelay({ resolution: RES });
	h.enable();
	let cpu = process.cpuUsage();
	let at = process.hrtime.bigint();
	const read = (f) => {
		try {
			return readFileSync(`/sys/fs/cgroup/${f}`, "utf8");
		} catch {
			return null;
		}
	};
	const cg = () => ({
		memMiB: read("memory.current") === null ? null : Number(read("memory.current")) / 1048576,
		cpuUs: Number(/usage_usec (\d+)/.exec(read("cpu.stat") ?? "")?.[1] ?? Number.NaN),
	});
	let cg0 = cg();
	let rssPeak = 0;
	setInterval(() => {
		rssPeak = Math.max(rssPeak, process.memoryUsage.rss());
	}, 250).unref();
	const ms = (ns) => Math.max(0, ns / 1e6 - RES);
	createServer((_req, res) => {
		const now = process.hrtime.bigint();
		const wall = Number(now - at) / 1e9;
		const c = process.cpuUsage(cpu);
		const g = cg();
		const body = {
			wallS: wall,
			uptimeMs: process.uptime() * 1000,
			eventLoopDelayMs: { samples: h.count, p50: ms(h.percentile(50)), p95: ms(h.percentile(95)), p99: ms(h.percentile(99)), max: ms(h.max) },
			processCpuPct: ((c.user + c.system) / 1e6 / wall) * 100,
			containerCpuPct: Number.isNaN(g.cpuUs) ? null : ((g.cpuUs - cg0.cpuUs) / 1e6 / wall) * 100,
			rssMiB: process.memoryUsage.rss() / 1048576,
			rssPeakMiB: Math.max(rssPeak, process.memoryUsage.rss()) / 1048576,
			containerMemMiB: g.memMiB,
			node: process.version,
			sqlite: process.versions.sqlite ?? null,
		};
		h.reset();
		cpu = process.cpuUsage();
		at = now;
		cg0 = g;
		rssPeak = 0;
		res.writeHead(200, { "content-type": "application/json" });
		res.end(JSON.stringify(body));
	})
		.listen(Number(process.env.BENCH_PROBE_PORT ?? 3999))
		.unref();
}
