// st-echo.mjs — R38 acceptance (#293): what a proxied port receives in its Cookie header.
// Shows cookie NAMES only, never values. HTTP on GET /, WebSocket on /ws (minimal handshake, no deps).
// Usage inside a lab session: node st-echo.mjs 8081 8082   (one server per port)
import http from "node:http";
import crypto from "node:crypto";
const names = (c) => (c ? c.split(";").map((p) => p.trim().split("=")[0]).filter(Boolean) : []);
const page = (port, seen) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>st-echo ${port}</title><body style="font:16px system-ui;margin:1.5em">
<h2>st-echo · puerto ${port}</h2>
<p>HTTP · cookies recibidas: <b id="h">${seen.length ? seen.join(", ") : "(ninguna)"}</b></p>
<p>HTTP · ¿llegó st_token? <b>${seen.includes("st_token") ? "SÍ ✗ (FALLA)" : "no ✓"}</b></p>
<p>WebSocket · <b id="w">conectando…</b></p>
<p><button onclick="document.cookie='st_echo_probe=1; path=/; max-age=600';location.reload()">Poner la cookie de prueba y recargar</button></p>
<script>
const ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
ws.onmessage = (e) => { const n = JSON.parse(e.data); document.getElementById("w").textContent =
  "cookies recibidas: " + (n.length ? n.join(", ") : "(ninguna)") + " · ¿st_token? " + (n.includes("st_token") ? "SÍ ✗ (FALLA)" : "no ✓"); };
ws.onerror = () => { document.getElementById("w").textContent = "error al conectar"; };
</script>`;
function frame(text) {
  const b = Buffer.from(text);
  return Buffer.concat([Buffer.from([0x81, b.length]), b]); // text frame, < 126 bytes
}
for (const port of process.argv.slice(2).map(Number)) {
  const s = http.createServer((req, res) => {
    const seen = names(req.headers.cookie);
    console.log(new Date().toISOString(), port, "HTTP", req.url, "cookies:", seen.join(",") || "-");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    res.end(page(port, seen));
  });
  s.on("upgrade", (req, socket) => {
    const seen = names(req.headers.cookie);
    console.log(new Date().toISOString(), port, "WS", req.url, "cookies:", seen.join(",") || "-");
    const accept = crypto.createHash("sha1").update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.write(frame(JSON.stringify(seen).slice(0, 120)));
    socket.on("error", () => {});
  });
  s.listen(port, "0.0.0.0", () => console.log("st-echo listening on", port));
}
