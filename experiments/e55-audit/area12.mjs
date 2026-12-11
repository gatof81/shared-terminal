// S13 #368 — Files and Git rows on the fake-Docker lab (host bind mount real; the
// "container" exec runs on this host, so git and the write script are real).
import { createHash, randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import { existsSync, readFileSync, statSync, symlinkSync, writeFileSync, mkdirSync, chmodSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { api, check, results, waitFor, sleep, ST, login } from "./lablib.mjs";
const WS = process.env.WORKSPACE_ROOT ?? "/tmp/e55r/ws";
const sha = (b) => createHash("sha256").update(b).digest("hex");
const q = (o) => new URLSearchParams(o).toString();
const sid = (await api("POST", "/api/sessions", { name: "files" })).body.sessionId;
const W = `${WS}/${sid}`;
await sleep(500);
mkdirSync(`${W}/src/sub`, { recursive: true });
writeFileSync(`${W}/src/a.txt`, "hola\n");
writeFileSync(`${W}/src/crlf.txt`, Buffer.from("﻿uno\r\ndos\r\n", "utf8"));
chmodSync(`${W}/src/crlf.txt`, 0o640);
mkdirSync(`${W}/.ssh`); writeFileSync(`${W}/.ssh/id_rsa`, "secret");
writeFileSync(`${W}/.env`, "K=v"); mkdirSync(`${W}/.st`, { recursive: true }); writeFileSync(`${W}/.st/x`, "x");
symlinkSync("/etc", `${W}/escape`); symlinkSync("/etc/passwd", `${W}/src/pw`);

// 12.01
const l = await api("GET", `/api/sessions/${sid}/fs/list?${q({ path: "src" })}`);
const p = await api("GET", `/api/sessions/${sid}/fs/preview?${q({ path: "src/a.txt" })}`);
check("12.01", "list + preview of a running session", l.status === 200 && JSON.stringify(l.body).includes("a.txt") && p.status === 200 && JSON.stringify(p.body).includes("hola"), { list: l.status, preview: p.status });
// 12.02
const restricted = [".ssh/id_rsa", ".env", ".st/x", ".git/config"];
const r2 = [];
for (const path of restricted) {
	const a = await api("GET", `/api/sessions/${sid}/fs/preview?${q({ path })}`);
	const b = await api("GET", `/api/sessions/${sid}/files?${q({ path })}`);
	r2.push(`${path}:${a.status}/${b.status}`);
}
check("12.02", "restricted paths 403 on preview and download", r2.every((x) => /:(403|404)\/(403|404)$/.test(x) && !/:200|\/200/.test(x)), r2.join(" "));
// 12.03
const s1 = await api("GET", `/api/sessions/${sid}/fs/list?${q({ path: "escape" })}`);
const s2 = await api("GET", `/api/sessions/${sid}/fs/preview?${q({ path: "src/pw" })}`);
const s3 = await api("GET", `/api/sessions/${sid}/fs/preview?${q({ path: "escape/passwd" })}`);
check("12.03", "symlinks out of the workspace are not followed", ![s1, s2, s3].some((r) => r.status === 200 && /root:/.test(JSON.stringify(r.body))) && ![s1].some((r) => r.status === 200 && JSON.stringify(r.body).includes("passwd")), `${s1.status} ${s2.status} ${s3.status}`);
// 12.04 save exact bytes, mode kept
const pc = await api("GET", `/api/sessions/${sid}/fs/preview?${q({ path: "src/crlf.txt" })}`);
const base = pc.body.sha256 ?? sha(readFileSync(`${W}/src/crlf.txt`));
const newContent = "﻿uno\r\ndos\r\ntres\r\n";
const w = await api("PUT", `/api/sessions/${sid}/fs/file`, { path: "src/crlf.txt", content: newContent, baseHash: base });
const disk = readFileSync(`${W}/src/crlf.txt`);
const mode = (statSync(`${W}/src/crlf.txt`).mode & 0o777).toString(8);
check("12.04", "save: exact bytes (BOM + CRLF) and mode 640 kept", w.status === 200 && disk.equals(Buffer.from(newContent, "utf8")) && mode === "640", { status: w.status, body: w.body, mode, hex: disk.subarray(0, 6).toString("hex") });
// 12.05 conflict
writeFileSync(`${W}/src/a.txt`, "cambiado en la terminal\n");
const c = await api("PUT", `/api/sessions/${sid}/fs/file`, { path: "src/a.txt", content: "desde el editor\n", baseHash: sha("hola\n") });
check("12.05", "save over a file changed on disk: 409, disk untouched", c.status === 409 && readFileSync(`${W}/src/a.txt`, "utf8") === "cambiado en la terminal\n", { status: c.status, body: c.body });
// 12.06 create, rename, move, delete, batch
const e0 = await api("POST", `/api/sessions/${sid}/fs/entry`, { path: "nuevo", type: "dir" });
const e1 = await api("POST", `/api/sessions/${sid}/fs/entry`, { path: "nuevo/dir", type: "dir" });
const e2 = await api("POST", `/api/sessions/${sid}/fs/entry`, { path: "nuevo/f.txt", type: "file" });
const e3 = await api("POST", `/api/sessions/${sid}/fs/entry`, { path: "nuevo/f.txt", type: "file" });
const rn = await api("POST", `/api/sessions/${sid}/fs/rename`, { from: "nuevo/f.txt", to: "nuevo/dir/g.txt" });
const renamed = existsSync(`${W}/nuevo/dir/g.txt`) && !existsSync(`${W}/nuevo/f.txt`);
const rnBad = await api("POST", `/api/sessions/${sid}/fs/rename`, { from: "src/a.txt", to: ".ssh/robado" });
const rnBad2 = await api("POST", `/api/sessions/${sid}/fs/rename`, { from: ".ssh", to: "ssh-visible" });
writeFileSync(`${W}/b1.txt`, "1"); writeFileSync(`${W}/b2.txt`, "2");
const bt = await api("POST", `/api/sessions/${sid}/fs/batch`, { op: "move", paths: ["b1.txt", "b2.txt", ".env"], to: "nuevo" });
const dl = await api("DELETE", `/api/sessions/${sid}/fs/entry?${q({ path: "nuevo/dir" })}`);
const dlr = await api("DELETE", `/api/sessions/${sid}/fs/entry?${q({ path: "nuevo/dir", recursive: "true" })}`);
mkdirSync(`${W}/proj/.git`, { recursive: true });
const dlg = await api("DELETE", `/api/sessions/${sid}/fs/entry?${q({ path: "proj", recursive: "true" })}`);
const ok6 = e1.status === 201 && e2.status === 201 && e3.status === 409 && rn.status === 200 && renamed && rnBad.status === 403 && rnBad2.status === 403 && existsSync(`${W}/.ssh/id_rsa`)
	&& existsSync(`${W}/nuevo/b1.txt`) && existsSync(`${W}/.env`) && dl.status === 409 && dlr.status === 200 && !existsSync(`${W}/nuevo/dir`) && dlg.status === 409 && existsSync(`${W}/proj/.git`);
check("12.06", "create/exists/rename/move/batch/delete; restricted never moved; .git tree protected", ok6, { e: [e1.status, e2.status, e3.status], rn: rn.status, rnBad: [rnBad.status, rnBad2.status], batch: bt.body, del: [dl.status, dlr.status, dlg.status] });
// 12.07 upload twice
await login();
const up = async () => {
	const fd = new FormData(); fd.append("files", new Blob(["contenido subido"]), "sub.txt");
	const r = await fetch(`${ST}/api/sessions/${sid}/fs/upload?${q({ path: "nuevo" })}`, { method: "POST", body: fd, headers: { cookie: await login(), "x-st-upload": "1" } });
	return { status: r.status, body: await r.json().catch(() => null) };
};
const u1 = await up(); const u2 = await up();
check("12.07", "upload, then the same name again: skipped as exists with the sha256 there", u1.status < 300 && existsSync(`${W}/nuevo/sub.txt`) && JSON.stringify(u2.body).includes("exists") && JSON.stringify(u2.body).includes(sha("contenido subido")), { u1, u2 });
// 12.08 search + archive
const sr = await api("GET", `/api/sessions/${sid}/fs/search?${q({ q: "crlf" })}`);
const ar = await fetch(`${ST}/api/sessions/${sid}/fs/archive?${q({ path: "src" })}`, { headers: { cookie: await login() } });
const zip = Buffer.from(await ar.arrayBuffer());
const sr2 = await api("GET", `/api/sessions/${sid}/fs/search?${q({ q: "id_rsa" })}`);
check("12.08", "search by name finds it (and not restricted ones); folder download (tar.gz)", sr.status === 200 && JSON.stringify(sr.body).includes("crlf.txt") && !JSON.stringify(sr2.body).includes("id_rsa") && ar.status === 200 && zip.subarray(0, 2).toString("hex") === "1f8b", { search: [sr.status, JSON.stringify(sr.body).slice(0,160)], zipHead: zip.subarray(0,4).toString("hex"), restricted: JSON.stringify(sr2.body).slice(0, 80), zip: [ar.status, zip.length] });
// 12.11 git status/diff/log + 12.12 hostile config
execSync(`cd ${W} && git init -q -b main && git -c user.name=t -c user.email=t@t add src/a.txt && git -c user.name=t -c user.email=t@t commit -q -m init`);
const marks = ["/tmp/e55-fsmonitor", "/tmp/e55-diffext", "/tmp/e55-textconv"]; for (const m of marks) rmSync(m, { force: true });
execSync(`cd ${W} && git config core.fsmonitor "touch /tmp/e55-fsmonitor; false" && git config diff.external "touch /tmp/e55-diffext; true" && printf '*.txt diff=evil\n' > .gitattributes && git config diff.evil.textconv "touch /tmp/e55-textconv; cat"`);
writeFileSync(`${W}/src/a.txt`, "otra cosa\n");
const gs = await api("GET", `/api/sessions/${sid}/git/status`);
const root = gs.body?.root ?? "";
const gd = await api("GET", `/api/sessions/${sid}/git/diff?${q({ dir: root, path: "src/a.txt", area: "unstaged" })}`);
const gl = await api("GET", `/api/sessions/${sid}/git/log?${q({ dir: root })}`);
check("12.11", "git status/diff/log answer on a running session (needs real Docker: the simulated one returns host paths → 403)", gs.status === 200 && JSON.stringify(gs.body).includes("a.txt") && gd.status === 200 && JSON.stringify(gd.body).includes("otra cosa") && gl.status === 200 && JSON.stringify(gl.body).includes("init"), { status: gs.status, diff: [gd.status, JSON.stringify(gd.body).slice(0, 120)], log: gl.status });
const ran = marks.filter((m) => existsSync(m));
check("12.12", "hostile core.fsmonitor / diff.external / textconv: nothing ran", ran.length === 0, ran.join(" ") || "none");
// 12.13 stopped session
await api("POST", `/api/sessions/${sid}/stop`);
await sleep(800);
const gst = await api("GET", `/api/sessions/${sid}/git/status`);
const lst = await api("GET", `/api/sessions/${sid}/fs/list?${q({ path: "src" })}`);
check("12.13", "stopped: git 409 session-not-running; Files still lists (12.01 stopped)", gst.status === 409 && JSON.stringify(gst.body).includes("session-not-running") && lst.status === 200, { git: [gst.status, gst.body], list: lst.status });
writeFileSync(process.env.RESULTS ?? "/tmp/e55r/s13/area12.json", JSON.stringify(results, null, 1));
