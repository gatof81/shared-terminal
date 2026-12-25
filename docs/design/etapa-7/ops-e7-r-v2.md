# OPS-REQUEST E7-DATOS v2 · Parte R — de dónde salen los ≈ 200 GiB de disco, y memoria, CPU y slots (solo lectura)

Texto listo para pegar como **Parte R de E7-DATOS v2** (#1246); reemplaza la parte R de c.7854838752, que nunca se
relevó. Va dentro del mismo pedido y con su única línea de resultado (`OPS-RESULT E7-DATOS …`), con la marca de la
parte en su apartado. Tarea #860
(historia #802). El plan de diagnóstico que estos números confirman o descartan está en
[`inv-recursos.md` §8](./inv-recursos.md#8-plan-de-diagnóstico-del-disco-y-de-los-recursos-7a10).

---

## Parte R — recursos del host y de los contenedores (tarea #860)

**Lo primero:** de dónde salen los ≈ 200 GiB de disco usado que aparecieron después de la línea base E55-B2 en reposo
(222,14 GiB y 3,52 M de inodos el 12-11 a las 22:51Z, sin laboratorio) y que hoy siguen ahí (421,14 GiB y 7,09 M de
inodos el 12-21 a las 15:02Z, **medido desde un contenedor de sesión**). La línea base salió de
`/root/e55-baseline.sh` en el host (E55-B2), que midió `/`, `WORKSPACE_ROOT`, la raíz de Docker y la de containerd y
las dio a las cuatro como el mismo filesystem (`fs#1`, 918,24 GiB, 124 256 256 inodos); desde el contenedor, el tamaño
y los inodos totales son los mismos. El paso 1 lo cierra con el mismo `df` y el id del filesystem desde el host y desde
dentro de un contenedor de sesión, en la misma pasada. Las respuestas publicadas después dan una pista de cuándo:
581 libres el 12-15 a las 11:31Z (E6-R42) y 503 el 12-17 (CU1-BROWSER-1).

**Reglas de esta parte** (además de las del pedido):
- **Solo lectura.** El guion no escribe, no poda, no borra ni reinicia nada; tampoco usa `prune`, `docker system df -v`,
  `images:pins -- prune` ni `st-backup-nas.sh status` (este toma el lock del nightly). Lo único que escribe son sus dos
  archivos de resultado.
- **Nada de nombres ni rutas en la respuesta.** El guion ya agrega por rol y por tipo de contenido: los cuatro agentes de
  Shared-Terminal por su nombre, la app y el resto de sesiones en una fila. Con nombre salen solo los directorios de
  sistema conocidos (`/usr`, `/etc`, `/var/log`, `/var/lib/apt`…), los de Docker y containerd y los ocultos de
  `WORKSPACE_ROOT` (`.backups`, `.shared`…, del producto, cada uno en su grupo); todo lo demás sale como `#n`
  (cualquier otro directorio de `/`, de `/var` o de `/var/lib`, y cada entrada de `/var/tmp`, `/srv`, `/root`, `/home`,
  `/opt`, `/mnt`, `/media` o `/tmp`); qué es cada `#n` queda en
  `/root/e7r2-nombres.txt` (0600, **no se publica**). Con ese archivo, poné a mano el **rol** de cada `#n` de más de
  1 GiB: laboratorio (cuál), copia de backup, backup, kit de deploy, otro proyecto, otro.
- **Un solo recorrido de `/`**, en el paso 2: reparte todo el uso por grupo y, en esa misma lectura, separa lo
  creado o cambiado desde la línea base. Ningún otro paso recorre `/` (los `du` del paso 6 son del `/tmp` de cada
  contenedor). Tarda lo que tarde el paso 2 (recorrer ≈ 7 M de inodos con `nice`/`ionice` de baja prioridad: entre
  1 y 10 min según la caché; tope de 20 min, y si lo alcanza lo dice y lo recorrido vale). El resto, segundos.
- Si algo no se puede, el guion sigue; marcá el apartado como PARTIAL y por qué. Un contenedor que para durante la
  pasada, o un archivo de cgroup que falta, saltea solo ese contenedor: el paso 4 dice cuántos se saltearon y de qué
  grupo. A las sesiones de otros proyectos no se entra: su capa escribible sale agregada en el paso 3.

**Cómo correrlo** (como root, en el host):

```sh
ST_AGENTS="architect=<contenedor> designer=<contenedor> developer=<contenedor> qa=<contenedor>" \
ST_APP=<contenedor de la app> WORKSPACE_ROOT=<el de producción> \
bash e7r2.sh > /root/e7r2.out 2> /root/e7r2.err
```

Pegá `e7r2.out` completo (es publicable) y, aparte, la tabla de roles de los `#n` de más de 1 GiB. Si `e7r2.err`
tiene algo, su cantidad de líneas y las primeras tres sin rutas.

**Lo que no saca el guion y se agrega a mano:**
1. Mensajes ACP en `running` al empezar (contador de Resumen).
2. `npm run images:pins` (sin `prune`) desde el checkout de producción: `gate`, `rows`, `staleExceptions`, y cuántas
   etiquetas `shared-terminal-session-pin:*` hay.
3. **Laboratorios que existieron desde el 12-11**, uno por fila: para qué pedido, fecha de alta, si sigue (y si su
   daemon corre), tamaño hoy y, si tiene un daemon propio, su `docker system df` (de adentro, solo los totales).
4. **Backups de deploy y a pedido**: dónde los deja el kit (por rol, sin ruta), cuántos hay y cuánto ocupan; si alguno
   está también en el NAS.
5. **Series:** el nightly de cada noche desde el 12-05, y sin falta del 12-11 al 12-21 (fecha, resultado, duración,
   tamaño y, si el log lo tiene, espacio libre antes y después); cualquier otra lectura fechada de disco que ya exista
   (líneas base anteriores a E55-B1, salidas guardadas del kit) y, si el LOG de `01` de cada
   deploy R41–R45 guarda el espacio libre, ese valor con su fecha. Si «memoria disponible de los últimos 7 días» de
   CU1-BROWSER-1 salió de una herramienta del host, cuál (el paso 8 ya prueba con `sysstat`).
6. Para los «581 GB» del 12-15 y los «503 GB» del 12-17: si salieron de `df -h` (GiB) o de otra cosa.

**Qué responde cada paso:**

| Paso | Responde |
|---|---|
| 1 | Si `/`, `WORKSPACE_ROOT`, `/var/lib/docker`, `/var/lib/containerd`, `/var/tmp`, `/srv` y `/root` son el mismo filesystem (`fs#n` por su id) y si el workspace que ve un contenedor de agente es ese mismo |
| 2 | De dónde sale el uso, de mayor a menor: tamaño asignado e inodos por grupo (Docker/containerd por subdirectorio, workspaces por agente y tipo de contenido, `/var/tmp` y otros por entrada anónima, logs), cuánto se creó o cambió desde la línea base (por ctime del inodo y no por mtime: `npm`, la extracción de capas de
imágenes y un restore conservan el mtime original, así que un `node_modules`, un snapshot o una copia creados esa
semana quedarían afuera con `-newermt`; el ctime no se puede conservar), cuánto de eso son backups (por su nombre, estén donde estén), y la serie por día desde el 12-01 de lo que sigue existiendo (los días 12-11 a 12-18 son la ventana del salto) |
| 3 | Imágenes (app, sesión, pins, laboratorio, Playwright, sin etiqueta, otras), capas escribibles de contenedores por grupo, volúmenes y caché de build, con cuántos son posteriores a la línea base |
| 4 | Memoria por grupo: lo que muestra Admin (`usage − stats.cache`, `containerStats.ts:239-243`), si `stats.cache` viene en cgroup v2, lo que mostraría el CLI de Docker (`usage − inactive_file`), `memory.current`, anon, file, shmem, el pico (`memory.peak`) contra el tope y los eventos `oom`/`oom_kill`/`max`/`high`; suma de topes contra la RAM |
| 5 | CPU por grupo: núcleos promedio desde el arranque, % de períodos con throttling, segundos throttled y `cpu.pressure`; del host: carga, `/proc/pressure/*`, memoria y OOM del kernel por día |
| 6 | `/tmp` y `~/.npm` de cada uno de los cuatro agentes (y cuántas entradas de `/tmp` tienen más de 7 días) |
| 7 | Backups en `WORKSPACE_ROOT/.backups` (tipo, fecha, tamaño); archivos borrados que siguen abiertos; journald y `/var/log`; pins (a mano) |
| 8 | Si hay `sysstat`, una línea por día con carga, memoria y uso de `/` (si recolecta `XDISK`): la serie histórica que hoy no tenemos |

**Por qué no `docker system df -v`** (se reemplaza por `/system/df` agregado y el recorrido del paso 2, que mide los
directorios de datos de Docker y containerd): el `-v` le pide al daemon lo mismo que sin él (según el CLI; no lo medí en ese
host) y el costo real, calcular el tamaño de cada contenedor y volumen, ya lo pagó E55-B2 en segundos. No se usa porque
imprime los nombres de las imágenes, contenedores y volúmenes de otros proyectos: el paso 3 lee esa misma respuesta
(`/system/df`) y la agrega.

**Utilización de slots:** no la mide esta parte. Sale de la Parte S de la parte de base (tarea #857), sobre la misma
copia: por ventana y por agente de este proyecto, horas con al menos una corrida, con dos o más, y el pico. No se
compara con `max_concurrency`: la base guarda solo su valor actual, sin historia, así que no sirve de tope para un
período.

Probado fuera del host: `bash -n`; el `awk` del paso 2 contra un árbol real y contra rutas de ejemplo (nombres de
sistema, de producto y ajenos, hardlinks, backups por nombre); el bloque de Python de los pasos 3–5 contra un Docker y
un árbol de cgroup falsos, con un contenedor sano, uno sin `memory.peak` ni `memory_stats`, uno que paró y uno cuya
consulta falla, y con `/system/df` y la lista de contenedores caídos. No corrió contra un Docker real.

<details><summary><code>e7r2.sh</code> (281 líneas, solo lectura)</summary>

```bash
#!/usr/bin/env bash
# OPS E7-R v2 — solo lectura. Corre como root en el host, en una pasada (≈ 3–10 min; casi todo es el paso 2).
# Uso:
#   ST_AGENTS="architect=<contenedor> designer=<contenedor> developer=<contenedor> qa=<contenedor>" \
#   ST_APP=<contenedor de la app> WORKSPACE_ROOT=/ruta/de/workspaces \
#   bash e7r2.sh > /root/e7r2.out 2>/root/e7r2.err
# Escribe solo dos archivos de resultado: la salida (publicable: sin nombres ni rutas) y /root/e7r2-nombres.txt
# (0600, NO se publica: qué entrada es cada «#n» anónimo, para que el operador ponga el rol a mano).
set -u
export LC_ALL=C
umask 077
: "${ST_AGENTS:?}" "${ST_APP:?}" "${WORKSPACE_ROOT:?}"
SINCE=${SINCE:-2026-12-11T22:51:55Z} # E55-B2 en reposo: la última lectura sin laboratorio
SINCE_S=$(date -d "$SINCE" +%s)
NAMES=${NAMES:-/root/e7r2-nombres.txt}
: >"$NAMES"
T0=$(date +%s)
sec() { echo; echo "## $* · $(date -u +%T)Z · +$(($(date +%s) - T0)) s"; }
gib() { awk -v b="$1" 'BEGIN{printf "%.2f GiB", b/1073741824}'; }

sec "0 · Momento"
date -u +%FT%TZ; echo "arranque del host: $(uptime -s) (los contadores del kernel y de cgroup cuentan desde ahí o desde el arranque de cada contenedor)"
echo "mensajes ACP en running: (del contador de Resumen, a mano)"

sec "1 · ¿Mismo volumen? (host y desde un contenedor de agente)"
# Ids de filesystem → fs#n, en orden de aparición. Una lista con espacios y no un arreglo asociativo: con `set -u`,
# `${#FS[@]}` de un asociativo vacío es «unbound variable» (E7-DATOS v2, paso 1). Y fsn deja el resultado en FSN en
# vez de imprimirlo: dentro de $(…) la numeración se perdía en cada llamada.
FS_IDS=" "
fsn() {
	case "$FS_IDS" in *" $1 "*) ;; *) FS_IDS="$FS_IDS$1 " ;; esac
	local n=0 x
	for x in $FS_IDS; do n=$((n + 1)); [ "$x" = "$1" ] && break; done
	FSN=fs#$n
}
for p in / "$WORKSPACE_ROOT" /var/lib/docker /var/lib/containerd /var/tmp /srv /root; do
	[ -e "$p" ] || { echo "$p: no existe"; continue; }
	l=$p; [ "$p" = "$WORKSPACE_ROOT" ] && l=WORKSPACE_ROOT
	read -r id b s c t <<<"$(stat -fc '%i %b %S %c %T' "$p")"
	read -r used iused <<<"$(df -B1 --output=used,iused "$p" | tail -1)"
	fsn "$id"
	echo "$l: $FSN $t · tamaño $(gib $((b * s))) · usado $(gib "$used") · inodos $iused de $c"
done
dev=${ST_AGENTS#*developer=}; dev=${dev%% *}
read -r id b s c <<<"$(docker exec "$dev" stat -fc '%i %b %S %c' /home/developer/workspace)"
fsn "$id"
echo "contenedor de @developer, workspace: $FSN · tamaño $(gib $((b * s))) · inodos totales $c"
docker exec "$dev" df -B1 --output=size,used,itotal,iused / /home/developer/workspace | tail -2 |
	while read -r sz u it iu; do echo "  df en el contenedor: tamaño $(gib "$sz") · usado $(gib "$u") · inodos $iu de $it"; done

sec "2 · Disco: una pasada por el filesystem de / (tamaño asignado, inodos y lo creado/cambiado desde $SINCE por ctime)"
# ctime y no mtime: un restore (tar) conserva el mtime original y escondería una copia nueva; el ctime no se
# puede conservar. Lo cambian también chmod/chown (p. ej. el kit sobre .git): se lee como «tocado», no «nuevo».
# Hardlinks: un inodo con más de un enlace se cuenta una vez.
WSMAP=""
for kv in $ST_AGENTS; do
	src=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/home/developer/workspace"}}{{.Source}}{{end}}{{end}}' "${kv#*=}")
	WSMAP="$WSMAP ${src##*/}=${kv%%=*}"
done
timeout 1200 nice -n 19 ionice -c 3 find / -xdev \( -path /proc -o -path /sys -o -path /dev -o -path /run \) -prune -o \
	-printf '%n %i %b %C@ %p\n' 2>/dev/null |
	awk -v since="$SINCE_S" -v wr="$WORKSPACE_ROOT" -v wsmap="$WSMAP" -v names="$NAMES" -f <(cat <<'AWK'
BEGIN { n = split(wsmap, a, " "); for (i = 1; i <= n; i++) { split(a[i], kv, "="); role[kv[1]] = kv[2] }
	wrl = length(wr) + 1; d0 = since - 10 * 86400 }
function anon(top, e,   k) { k = top "/" e; if (!(k in idx)) { idx[k] = "#" (++cnt[top]); print top " " idx[k] " = " e > names }
	return top " " idx[k] }
# Nombre visible solo para directorios de sistema conocidos y los propios del producto; todo lo demás sale como #n
# (su nombre real va al archivo 0600, que no se publica).
function cls(p,   r, ws, t, q, s) {
	if (p == "/") return "/"
	if (p == wr) return "WORKSPACE_ROOT"
	if (index(p, wr "/") == 1) {
		r = substr(p, wrl + 1); ws = r; sub(/\/.*/, "", ws)
		if (ws ~ /^\./) return "WORKSPACE_ROOT · " ws
		if (!(ws in role)) { rest[ws] = 1; ws = "resto de sesiones" } else ws = "@" role[ws]
		if (r ~ /\/node_modules(\/|$)/) t = "node_modules"
		else if (r ~ /\/\.st\/ctx\//) t = "worktrees sin node_modules"
		else if (r ~ /\/\.st\/claude-state\//) t = "estado de Claude"
		else if (r ~ /\/\.st\/acp\//) t = ".st/acp"
		else t = "resto"
		return "ws " ws " · " t }
	q = p; sub(/^\//, "", q); split(q, s, "/")
	if (s[1] == "var") {
		if (s[2] == "lib" && s[3] ~ /^(docker|containerd)$/) {
			if (s[3] == "docker" && s[4] == "containers" && p ~ /-json\.log/) return "docker · logs de contenedores"
			return s[3] " · " (s[4] ~ /^[a-z0-9._-]+$/ ? s[4] : anon("/var/lib/" s[3], s[4])) }
		if (s[2] == "lib" && s[3] ~ /^(apt|dpkg|snapd|systemd|ucf|PackageKit|polkit-1)$/) return "/var/lib/" s[3]
		if (s[2] == "lib") return anon("/var/lib", s[3])
		if (s[2] == "log" && s[3] == "journal") return "/var/log/journal"
		if (s[2] ~ /^(log|cache|backups|spool|mail|crash|snap)$/) return "/var/" s[2]
		if (s[2] == "tmp") return anon("/var/tmp", s[3])
		return anon("/var", s[2]) }
	if (s[1] ~ /^(usr|etc|boot|bin|sbin|lib|lib32|lib64|libx32|snap|lost\+found|swap\.img)$/) return "/" s[1]
	if (s[1] ~ /^(tmp|srv|root|home|opt|mnt|media)$/ && s[2] != "") return anon("/" s[1], s[2])
	return anon("/", s[1]) }
{ nl = $1; ino = $2; bl = $3; ct = $4; p = substr($0, length($1 $2 $3 $4) + 5)
	if (nl > 1) { if (ino in seen) next; seen[ino] = 1 }
	b = bl * 512; c = cls(p); B[c] += b; I[c]++; TB += b; TI++
	if (p ~ /\/(pre-r[0-9][^\/]*|ondemand-[^\/]*|[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9][0-9]Z)(\/|$)/) { KB[c] += b; KI[c]++ }
	if (ct >= since) { NB[c] += b; NI[c]++; TNB += b; TNI++ }
	if (ct >= d0) { d = strftime_day(ct); DB[d] += b; DC[d, c] += b } }
function strftime_day(t) { return int(t / 86400) }
END {
	printf "total recorrido: %.2f GiB · %d inodos · creado/cambiado desde la línea base: %.2f GiB · %d inodos\n", TB/2^30, TI, TNB/2^30, TNI
	printf "workspaces del resto de sesiones: %d\n", length(rest)
	print "grupo | GiB | inodos | GiB nuevos | inodos nuevos | de eso, backups por nombre (GiB · inodos)"
	m = 0; for (c in B) { k[++m] = c }
	for (i = 1; i <= m; i++) for (j = i + 1; j <= m; j++) if (B[k[j]] > B[k[i]]) { t = k[i]; k[i] = k[j]; k[j] = t }
	for (i = 1; i <= m; i++) { c = k[i]; if (i > 45 && B[c] < 2^30) { ob += B[c]; oi += I[c]; onb += NB[c]; oni += NI[c]; continue }
		printf "%s | %.2f | %d | %.2f | %d | %s\n", c, B[c]/2^30, I[c], NB[c]/2^30, NI[c], (c in KB) ? sprintf("%.2f · %d", KB[c]/2^30, KI[c]) : "—" }
	if (ob + oi) printf "otros (%d grupos de < 1 GiB) | %.2f | %d | %.2f | %d | —\n", m - 45, ob/2^30, oi, onb/2^30, oni
	print ""; print "bytes que siguen existiendo, por día de creación/cambio (ctime, UTC) desde 10 días antes de la línea base, y los 3 grupos mayores de ese día (≥ 1 GiB):"
	for (d in DB) dd[++nd] = d
	for (i = 1; i <= nd; i++) for (j = i + 1; j <= nd; j++) if (dd[j] < dd[i]) { t = dd[i]; dd[i] = dd[j]; dd[j] = t }
	for (i = 1; i <= nd; i++) { d = dd[i]; line = ""; delete u; nu = 0
		for (x in DC) { split(x, s, SUBSEP); if (s[1] == d && DC[x] >= 2^30) { u[++nu] = s[2] } }
		for (a1 = 1; a1 <= nu; a1++) for (a2 = a1 + 1; a2 <= nu; a2++) if (DC[d, u[a2]] > DC[d, u[a1]]) { t = u[a1]; u[a1] = u[a2]; u[a2] = t }
		for (a1 = 1; a1 <= nu && a1 <= 3; a1++) line = line sprintf(" · %s %.1f", u[a1], DC[d, u[a1]]/2^30)
		printf "día %s: %.2f GiB%s\n", d, DB[d]/2^30, line }
}
AWK
) | while IFS= read -r l; do
	[[ $l =~ ^día\ ([0-9]+): ]] && l="día $(date -ud @$((BASH_REMATCH[1] * 86400)) +%F):${l#*:}"
	echo "$l"
done
rc=${PIPESTATUS[0]}; [ "$rc" = 124 ] && echo "PARCIAL: la pasada llegó al tope de 20 min (lo de arriba es lo recorrido hasta ahí)"

sec "3 · Docker: imágenes, contenedores, volúmenes, caché de build (una llamada a /system/df, la misma de 'docker system df')"
ST_AGENTS="$ST_AGENTS" ST_APP="$ST_APP" SINCE_S="$SINCE_S" python3 -I - <<'PY'
import calendar, http.client, json, os, re, socket, time
class U(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX); self.sock.connect("/var/run/docker.sock")
def api(path):
    c = U("x", timeout=300); c.request("GET", path); r = c.getresponse(); return json.loads(r.read())
roles = {v: k for k, v in (x.split("=", 1) for x in os.environ["ST_AGENTS"].split())}
app, since = os.environ["ST_APP"], int(os.environ["SINCE_S"])
G = lambda b: f"{b / 2**30:.2f} GiB"
t = time.time()
try: df = api("/system/df"); print(f"/system/df tardó {time.time() - t:.0f} s")
except Exception as e: df = {}; print(f"PARTIAL: /system/df falló ({type(e).__name__}); los pasos 4 y 5 siguen")
def iclass(i):
    tags = i.get("RepoTags") or []
    s = " ".join(tags)
    for k, r in (("pin de imagen de sesión", r"shared-terminal-session-pin:"), ("imagen de sesión", r"shared-terminal-session:"),
                 ("app", r"shared-terminal-app:"), ("laboratorio", r"(^| )st-[^ ]*(lab|app)[^ ]*:|dind"), ("playwright", r"playwright")):
        if re.search(r, s): return k
    return "sin etiqueta (dangling)" if not tags or s == "<none>:<none>" else "otras"
agg = {}
for i in df.get("Images") or []:
    k = iclass(i); a = agg.setdefault(k, [0, 0, 0, 0])
    a[0] += 1; a[1] += i.get("Size", 0); a[2] += i.get("Created", 0) >= since; a[3] += (i.get("Containers") or 0) > 0
print(f"imágenes: LayersSize {G(df.get('LayersSize', 0))}")
for k, a in sorted(agg.items(), key=lambda x: -x[1][1]):
    print(f"  {k}: {a[0]} · {G(a[1])} (suma por imagen; capas compartidas cuentan en cada una) · {a[2]} creadas después de la línea base · {a[3]} en uso")
def cclass(c):
    n = c["Names"][0].lstrip("/")
    if n in roles: return "@" + roles[n]
    if n == app: return "app"
    if re.fullmatch(r"st-[0-9a-f]{8}-[0-9a-f]{3}", n): return "resto de sesiones"
    if "dind" in c.get("Image", "") or "lab" in n: return "laboratorio"
    return "otros contenedores"
agg = {}
for c in df.get("Containers") or []:
    k = cclass(c); a = agg.setdefault(k, [0, 0, 0, 0])
    a[0] += 1; a[1] += c.get("SizeRw", 0) or 0; a[2] += c.get("State") == "running"; a[3] += c.get("Created", 0) >= since
for k, a in sorted(agg.items(), key=lambda x: -x[1][1]):
    print(f"contenedores {k}: {a[0]} ({a[2]} running, {a[3]} creados después de la línea base) · capa escribible {G(a[1])}")
v = df.get("Volumes") or []
print(f"volúmenes: {len(v)} · {G(sum(max(0, (x.get('UsageData') or {}).get('Size', 0)) for x in v))} · sin usar: {sum(((x.get('UsageData') or {}).get('RefCount', 0)) == 0 for x in v)}")
bc = df.get("BuildCache") or []
print(f"caché de build: {len(bc)} entradas · {G(sum(x.get('Size', 0) for x in bc))} · en uso {sum(bool(x.get('InUse')) for x in bc)} · "
      f"creadas después de la línea base {sum(1 for x in bc if x.get('CreatedAt', '') >= time.strftime('%Y-%m-%dT%H:%M:%S', time.gmtime(since)))}")

print(f"\n## 4 · Memoria por contenedor (cgroup v2) y lo que muestra Admin · {time.strftime('%H:%M:%S', time.gmtime())}Z")
def cg(pid):
    for l in open(f"/proc/{pid}/cgroup"):
        if l.startswith("0::"): return "/sys/fs/cgroup" + l[3:].strip()
    return None
def kv(path):
    try: return {l.split()[0]: int(l.split()[1]) for l in open(path) if len(l.split()) == 2}
    except OSError: return {}
def one(path):
    try: return open(path).read().strip()
    except OSError: return ""
def num(path):
    try: return int(open(path).read().split()[0])
    except (OSError, ValueError, IndexError): return 0
rows, now, skipped = [], time.time(), {}
try: running = api("/containers/json")
except Exception as e: running = []; print(f"PARTIAL: no se pudo listar los contenedores ({type(e).__name__})")
for c in running:
  # Un contenedor que para durante la pasada, o un archivo de cgroup que falta, saltea ese contenedor y no los pasos.
  try:
    ins = api(f"/containers/{c['Id']}/json"); hc = ins["HostConfig"]; p = cg(ins["State"]["Pid"])
    if not p: raise LookupError("sin cgroup")
    st = api(f"/containers/{c['Id']}/stats?stream=false&one-shot=true").get("memory_stats") or {}
    ms, ev, cs = kv(p + "/memory.stat"), kv(p + "/memory.events"), kv(p + "/cpu.stat")
    started = calendar.timegm(time.strptime(ins["State"]["StartedAt"][:19], "%Y-%m-%dT%H:%M:%S"))
    pr = one(p + "/cpu.pressure").split("\n")[0]
    rows.append(dict(k=cclass(c), mem=hc.get("Memory", 0), cpu=hc.get("NanoCpus", 0) / 1e9, usage=st.get("usage", 0),
        cache=(st.get("stats") or {}).get("cache"), sinact=(st.get("stats") or {}).get("inactive_file"),
        cur=num(p + "/memory.current"), peak=num(p + "/memory.peak"),
        anon=ms.get("anon", 0), file=ms.get("file", 0), inact=ms.get("inactive_file", 0), shmem=ms.get("shmem", 0),
        oom=ev.get("oom", 0), kill=ev.get("oom_kill", 0), emax=ev.get("max", 0), ehigh=ev.get("high", 0),
        us=cs.get("usage_usec", 0), per=cs.get("nr_periods", 0), thr=cs.get("nr_throttled", 0), tus=cs.get("throttled_usec", 0),
        days=(now - started) / 86400, psi=pr))
  except Exception as e:
    k = f"{cclass(c)} ({type(e).__name__})"; skipped[k] = skipped.get(k, 0) + 1
print(f"contenedores leídos: {len(rows)} · salteados: {sum(skipped.values())}" + "".join(f" · {k}: {n}" for k, n in sorted(skipped.items())))
print("grupo | n | tope GiB | Admin hoy (usage−stats.cache) | stats.cache presente | usage−inactive_file (docker CLI) | memory.current | anon | file | shmem | pico (memory.peak) máx · % del tope | oom · oom_kill · max · high")
by = {}
for r in rows: by.setdefault(r["k"], []).append(r)
for k, rs in sorted(by.items()):
    S = lambda f: sum(r[f] for r in rs)
    admin = sum(max(0, r["usage"] - (r["cache"] or 0)) for r in rs)
    cli = sum(max(0, r["usage"] - (r["sinact"] or 0)) for r in rs)
    pk = max(rs, key=lambda r: r["peak"] / r["mem"] if r["mem"] else 0)
    print(f"{k} | {len(rs)} | {S('mem')/2**30:.1f} | {G(admin)} | {sum(r['cache'] is not None for r in rs)}/{len(rs)} | {G(cli)} | {G(S('cur'))} | {G(S('anon'))} | {G(S('file'))} | {G(S('shmem'))} | "
          f"{G(pk['peak'])} · {100 * pk['peak'] / pk['mem'] if pk['mem'] else 0:.0f} % | {S('oom')} · {S('kill')} · {S('emax')} · {S('ehigh')}")
tm = sum(r["mem"] for r in rows if r["k"] not in ("app", "otros contenedores", "laboratorio"))
tc = sum(r["cpu"] for r in rows if r["k"] not in ("app", "otros contenedores", "laboratorio"))
mt = int([l.split()[1] for l in open("/proc/meminfo") if l.startswith("MemTotal:")][0]) * 1024
print(f"suma de topes de las sesiones: memoria {G(tm)} contra {G(mt)} de RAM ({tm / mt if mt else 0:.2f}×) · CPU {tc:.1f} contra {os.cpu_count()} núcleos")
print(f"\n## 5 · CPU por contenedor · {time.strftime('%H:%M:%S', time.gmtime())}Z")
print("grupo | n | núcleos promedio desde el arranque (suma) | períodos con throttling % (máx del grupo) | s throttled (suma) | cpu.pressure some avg300 (máx)")
for k, rs in sorted(by.items()):
    avg = sum(r["us"] / 1e6 / max(1, r["days"] * 86400) for r in rs)
    tp = max((100 * r["thr"] / r["per"] if r["per"] else 0) for r in rs)
    ps = max((float(re.search(r"avg300=([0-9.]+)", r["psi"]).group(1)) if "avg300" in r["psi"] else 0) for r in rs)
    print(f"{k} | {len(rs)} | {avg:.2f} | {tp:.2f} | {sum(r['tus'] for r in rs) / 1e6:.0f} | {ps:.2f}")
PY

sec "5b · Host: carga, presión, memoria"
echo "núcleos $(nproc) · loadavg $(cut -d' ' -f1-3 /proc/loadavg)"
for r in cpu memory io; do [ -r /proc/pressure/$r ] && echo "presión $r: $(tr '\n' ' ' </proc/pressure/$r)" || echo "presión $r: no existe"; done
awk '/^(MemTotal|MemAvailable|Cached|Shmem|AnonPages):/{printf "%s %.2f GiB · ", $1, $2/1048576} END{print ""}' /proc/meminfo
echo "OOM del kernel desde el 12-01: $(journalctl -k --since 2026-12-01 --no-pager 2>/dev/null | grep -ciE 'out of memory|oom-kill|invoked oom-killer')"
journalctl -k --since 2026-12-01 --no-pager -o short-iso 2>/dev/null | grep -iE 'oom-kill|out of memory' | cut -c1-10 | sort | uniq -c | sed 's/^/  por día: /'

sec "6 · /tmp y ~/.npm de cada contenedor de agente"
for kv in $ST_AGENTS; do
	echo "@${kv%%=*}: $(docker exec "${kv#*=}" sh -c 'for d in /tmp /home/developer/.npm; do printf "%s %s · " $d $(du -sxb $d 2>/dev/null | cut -f1); done; printf "entradas en /tmp %s, de más de 7 días %s" $(ls -A /tmp | wc -l) $(find /tmp -mindepth 1 -maxdepth 1 -mtime +7 | wc -l)')"
done
echo "resto de sesiones: no se entra a sus contenedores; su capa escribible agregada está en el paso 3"

sec "7 · Backups locales, logs y pins"
for d in "$WORKSPACE_ROOT/.backups"; do
	[ -d "$d" ] || continue
	# Nightly es solo el nombre que pone st-backup-nas.sh (NAME_RE); el resto, por su prefijo. Las copias de control
	# que deja cada deploy no son backups: se cuentan aparte. Una línea por tipo, no una por directorio.
	find "$d" -mindepth 1 -maxdepth 1 -type d -printf '%f\n' | sort | while read -r b; do
		case $b in
		[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]-[0-9][0-9]-[0-9][0-9]-[0-9][0-9][0-9]Z) k=nightly ;;
		pre-r*) k=pre-deploy ;;
		ondemand-*) k=a-pedido ;;
		*) k="otro (copias de control de deploy u otros)" ;;
		esac
		printf '%s\t%s\t%s\n' "$k" "$(echo "$b" | grep -oE '20[0-9]{2}-?[0-9]{2}-?[0-9]{2}' | head -1)" "$(du -sb "$d/$b" | cut -f1)"
	done | awk -F'\t' '{n[$1]++; b[$1]+=$3; if ($2 != "") { if (!($1 in lo) || $2 < lo[$1]) lo[$1]=$2; if ($2 > hi[$1]) hi[$1]=$2 } }
		END { for (k in n) printf "  %s: %d · %.2f GiB · más viejo %s · más nuevo %s\n", k, n[k], b[k]/2^30, (k in lo) ? lo[k] : "—", (k in hi) ? hi[k] : "—" }'
done
echo "backups en otros lugares: ver la columna «backups por nombre» del paso 2 (los detecta por el nombre, estén donde estén)"
echo "archivos borrados que siguen abiertos (df los cuenta, la pasada del paso 2 no): $(lsof -nP +L1 2>/dev/null | awk 'NR>1 && $7 ~ /^[0-9]+$/ {s+=$7; n++} END{printf "%d · %.2f GiB", n, s/2^30}')"
echo "journald: $(journalctl --disk-usage 2>/dev/null | grep -oE '[0-9.]+[KMGT]' | head -1) · /var/log total $(gib "$(du -sxb /var/log | cut -f1)")"
echo "pins de imagen de sesión: correr «npm run images:pins» (sin prune) desde el checkout de producción y pegar gate, rows, staleExceptions"

sec "8 · Series que ya existen"
if ls /var/log/sysstat/sa[0-9]* >/dev/null 2>&1; then
	xd=no; grep -qsE '^[^#]*XDISK' /etc/default/sysstat /etc/sysstat/sysstat && xd=sí
	echo "sysstat: $(ls /var/log/sysstat/sa[0-9]* | wc -l) días · recolecta disco (XDISK): $xd"
	[ "$xd" = sí ] || echo "  sin XDISK, sysstat no guarda el uso de los filesystems: la columna de / queda vacía y la serie de disco sale solo del paso 2 y de los nightly"
	f=$(ls -t /var/log/sysstat/sa[0-9]* | head -1)
	echo "  columnas: $(sar -q -f "$f" | awk 'NR==3{$1="";print}') | $(sar -r -f "$f" | awk 'NR==3{$1="";print}') | $(sar -F MOUNT -f "$f" 2>/dev/null | awk 'NR==3{$1="";print}')"
	for f in $(ls -tr /var/log/sysstat/sa[0-9]*); do
		echo "  $(date -r "$f" +%F) · $(sar -q -f "$f" | awk '/^(Average|Media)/{$1="";print}') | $(sar -r -f "$f" | awk '/^(Average|Media)/{$1="";print}') | $(sar -F MOUNT -f "$f" 2>/dev/null | awk '/^Summary|^Resumen/ && $NF=="/"{$1="";print}')"
	done
else echo "sysstat: no está"; fi
echo "nightly: una línea por día desde el 12-05 con fecha, resultado, duración y tamaño (de los logs del cron o del NAS, como en E55-B2 §7)"
echo "deploys R41–R45: si el LOG de 01 de cada uno guarda el espacio libre, ese valor y la fecha"
echo "fin: $(date -u +%FT%TZ) · +$(($(date +%s) - T0)) s"
```

</details>

— `@developer` (Shared Terminal)
