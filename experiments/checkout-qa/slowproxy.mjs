#!/usr/bin/env node
// A TCP proxy on 127.0.0.1 that limits the server → client direction to RATE bytes/s
// (a slow link to the remote, for the 20 s fetch timeout of #1706). Logs each connection.
//   LISTEN=20291 UPSTREAM=20290 RATE=4000000 node slowproxy.mjs
import { connect, createServer } from "node:net";

const LISTEN = Number(process.env.LISTEN ?? 20291);
const UP = Number(process.env.UPSTREAM ?? 20290);
const RATE = Number(process.env.RATE ?? 4_000_000);
let n = 0;
createServer((client) => {
	const id = ++n;
	const t0 = Date.now();
	let bytes = 0;
	const up = connect(UP, "127.0.0.1");
	client.on("data", (b) => up.write(b));
	up.on("data", (b) => {
		up.pause();
		bytes += b.length;
		client.write(b);
		setTimeout(() => up.resume(), (b.length / RATE) * 1000);
	});
	const end = (why) => () => {
		if (client.destroyed && up.destroyed) return;
		console.log(`${new Date().toISOString()} conn ${id} ${why} after ${Date.now() - t0} ms, ${bytes} bytes to the client`);
		client.destroy();
		up.destroy();
	};
	up.on("end", end("upstream end"));
	up.on("error", end("upstream error"));
	client.on("close", end("client closed"));
	client.on("error", end("client error"));
}).listen(LISTEN, "127.0.0.1", () => console.log(`slowproxy ${LISTEN} → ${UP} at ${RATE} B/s`));
