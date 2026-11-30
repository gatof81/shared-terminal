import type http from "node:http";

/**
 * Lets `server.close()` finish while keep-alive clients are still talking.
 * `close()` ends only the connections that are idle at that instant: a client
 * that keeps sending requests on its connection (an ACP runner: claims, one
 * activity POST per second) holds the server open until the shutdown watchdog
 * kills the process before `closeDb()`.
 *
 * The returned function starts the drain: from then on every answer — those
 * already open included, e.g. a claim held for work — carries
 * `Connection: close`, so each connection ends with its next answer and
 * nothing that was sent is cut.
 */
export function prepareDrain(server: http.Server): () => void {
	const open = new Set<http.ServerResponse>();
	let draining = false;
	// Before the app's own listener: it may answer synchronously.
	server.prependListener("request", (_req, res) => {
		if (draining) return void res.setHeader("Connection", "close");
		open.add(res);
		res.once("close", () => open.delete(res));
	});
	return () => {
		draining = true;
		for (const res of open) if (!res.headersSent) res.setHeader("Connection", "close");
	};
}
