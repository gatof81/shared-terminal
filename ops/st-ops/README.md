# ops/st-ops — operar el kit de deploy del host sin root general

`st-ops` no construye, no hace backup ni reinicia: **solo valida, registra y llama a los scripts fijos del kit**
de deploy instalado en el host (`<kit>`: privado del host, no está en este repo).

Los valores de la instalación real — nombre del host, ruta del kit (`<kit>`) y de sus LOG (`<log-root>`), subred de
`sessions-net` (`<sessions-subnet>`), ventana del backup nocturno (`<backup-window>`), el agente operador — no están en
este repo: viven en el `host.conf` del kit privado.

## Modelo

```
operador ──ssh st-ops──▶ sshd (Match User st-ops: ForceCommand, sin TTY ni forwarding, ExposeAuthInfo)
                          └─▶ st-ops-dispatch   (como st-ops: ≤ 4 palabras [A-Za-z0-9._:-], huella de la clave)
                               └─▶ sudo -n st-ops-root <huella> <palabras>   (única línea de sudoers)
                                    └─▶ verbo ─▶ <kit>/bin/0N-*.sh (argv por elementos, nunca un shell)
```

| Pieza | Propiedad |
| --- | --- |
| Cuenta `st-ops` | sistema, sin contraseña, sin home, **fuera de `docker`/`sudo`/`adm`** (install.sh se detiene si no) |
| `/etc/st-ops/authorized_keys` | root 0644: la cuenta no puede añadir claves |
| `/etc/st-ops/identities` | `<nombre> <SHA256:huella> [<agente ACP>]`: una clave no listada no ejecuta nada |
| `/etc/st-ops/st-ops.conf` | repo, workflow y checks de CI requeridos, vencimiento, `WRITE_VERBS=off\|on` |
| Programas | root 0755 en `/usr/local/lib/st-ops/`; `st-ops-root` fija todas las rutas (el kit incluido) y revalida cada palabra |
| Estado | `/var/lib/st-ops/` root 0700: espejo git propio, pedidos (`requests/<id>/`) |
| Auditoría | `journalctl -t st-ops`: identidad, verbo, argumentos, código de salida y de error, por cada verbo |

## Verbos

| Verbo | Efecto | Aprobación |
| --- | --- | --- |
| `help`, `status` | commit del kit, `app` desplegado, último pedido y su estado | no |
| `release-data` | el bloque `CLAVE=valor` de los datos de una release, leído del host (ver abajo); no escribe nada | no |
| `propose` (stdin: datos de la release, ≤ 16 KiB, sin bytes de control salvo `\n`) | UN pedido: guarda los datos en `requests/<id>/r<RELEASE>.conf` (archivo 0600, directorio 0700, de root; nunca en el kit), lee por regex y sin evaluar `RELEASE` (1-4 dígitos), `FROM`/`TARGET` (sha40) y `P_DIST_FILE` (solo `<LOG del kit>/new-image-dist-all.txt`), una línea cada una; TARGET en la cadena first-parent de `main` y descendiente de FROM, CI verde; imprime el pedido y su código de aprobación `r<RELEASE>-<sha7 del TARGET>` | no |
| `request-text <id>` | los bytes exactos del pedido | no |
| `preflight <id> [<mensaje>]` | `01 --release-file <ruta absoluta de esos datos>`, una vez; registra su `LOG` | no |
| `approve <id> <mensaje>` | el mensaje de Chat del owner al agente operador que es exactamente `OK <código>`, escrito después del `propose`, sin vencer, una sola vez | **es la aprobación** |
| `step <id> <paso> [<mensaje>]` | el siguiente paso, en orden y una vez: `backup` (02), `offhost` (02b `--detach`), `rollback-proof` (03), `deploy` (04 `--detach`), `acceptance` (06) | tras `approve` |
| `verify <id>` | 05 (solo lectura), después de `deploy` OK; repetible mientras el pedido siga abierto (vale el último), obligatorio antes de `acceptance`. Con el pedido cerrado (`closed …` o `cancelled`) no corre: `ERROR closed: pedido cerrado (…): … resultado registrado: …`, exit 2, sin tocar lo registrado (06 pudo quitar del host el backup que 05 compara) | no |
| `chain <id>` | lo que `step <id> deploy` arranca solo en una unidad `st-ops-chain-<id>` (`systemd-run`): espera el `.result` de 04 (hasta 2 h), corre `verify` y, solo si dio OK, `acceptance`; corta en el primer resultado que no sea OK y no reintenta, no cancela ni hace rollback. Repetible a mano (solo hace lo que falta, en orden) | tras `approve` |
| `result <id> [<paso>]` | estado del pedido y de cada paso, y la línea `chain:` (dónde está o dónde paró la cadena); con `verify` o `acceptance`, la salida que imprimió el kit (`steps/<paso>.out`, solo lectura); con un paso desacoplado, su `.result` | no |
| `cancel <id>` | cierra un pedido activo, también después de pasos que escriben (no deshace nada; solo deja de aceptar pasos); se niega mientras un paso esté `RUNNING` | no |

Un pedido activo a la vez. Termina con su primer paso fallido (`closed failed <paso>`), con `acceptance` OK
(`closed done`), con `cancel` o cuando vence su aprobación (`expired (approval)`, salvo que un paso siga en `RUNNING`); un paso
desacoplado se juzga por su `<LOG>/<nombre>.result` (`RESULT=OK` y `RC=0`). **BUSY** (exit 3, `RESULT … BUSY`, o
`RESULT=BUSY` en el `.result`) significa "el gate del kit no cambió nada": el paso no se consume y se puede volver a
pedir (su salida queda en `steps/<paso>.busy-<epoch>.out`). Un resultado desconocido nunca se reintenta. La salida de
cada paso llega tal cual (más la línea `RESULT`) y el código de salida del verbo es el del kit; un paso sin línea
`RESULT` es FAIL. `07-mint-ui-token.sh`, rollback, `.env`, flags, imagen de sesión, recreaciones y cambios del kit
no tienen verbo.

### `release-data`: los datos de la release, sin pedírselos a nadie

`ssh st-ops release-data` (sin argumentos; corre también con `WRITE_VERBS=off`) imprime un bloque que se pega
tal cual en `rNN.conf`: primero las claves de los datos de la release (las de r30/r31.conf: `FROM`, `FROM_IMAGE`,
`P_DIST_FILE`, `P_DIST_LINES`, `P_DIST_SHA256`, `LEDGER_VERSION`, `PINS_GATE`, `PINS_PROTECTION`, `PINS_EXCEPTED`,
`PINS_STALE`, `PINS_EXCEPTIONS_SHA256`, en ese orden), después el resto como comentarios (`# KIT_HEAD=…`,
`# LOCAL_BACKUPS=…`), que son para el operador y ningún parser de datos lee. Un dato que no se pudo leer sale
`CLAVE=unknown` (o `# CLAVE=unknown`) con el motivo en stderr (`release-data: CLAVE: …`), y cualquiera de los dos
grupos deja el verbo en exit 1; nunca se completa ni se adivina. Cada método es el del kit (respuesta de quien lo mantiene en [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282)), con menos permiso donde
da lo mismo.

Del `host.conf` del kit (`<kit>/host.conf`) se leen `ST_DIR` y `APP_CONTAINER`, como `st-ops.conf`:
por regex, nunca con `source`, y solo valores simples (ruta absoluta; nombre de contenedor).

| Clave | Cómo se obtiene | Confirmado por quien mantiene el kit |
| --- | --- | --- |
| `KIT_HEAD` | `git rev-parse HEAD` de `<kit>` | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `FROM_IMAGE` | `docker inspect APP_CONTAINER` → `.Image` (y que esté corriendo) | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `P_DIST_FILE`, `P_DIST_LINES`, `P_DIST_SHA256` | `<LOG>/new-image-dist-all.txt` del último pedido `closed done` (el LOG que st-ops registró en su `log`): ruta, líneas, sha256. Cuenta el `closed` ya escrito: `release-data` no hace `settle`, así que un pedido cuya aceptación terminó pero que nadie consultó después todavía no cuenta — correr `status` (o `result <id>`) antes | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `P_DIST_MATCHES_RUNNING` | `yes`/`no`: `cd /app && find dist -type f \| LC_ALL=C sort \| xargs sha256sum` (el comando de 04 y 01) sobre la raíz del contenedor en `/proc/<pid>/root`, sin exec, comparado byte a byte con ese archivo | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `FROM` | `git rev-parse HEAD` de `ST_DIR` (`-c safe.directory=…`), solo si `HEAD` es el `target` de ese pedido `closed done` y `P_DIST_MATCHES_RUNNING=yes`: eso prueba qué corre. Sin `git status`: en el host el 04 del kit deja `.git/index` de root 0600 y el dueño no lo puede leer | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `LEDGER_VERSION` | `max(version)` de `schema_migrations` por el backend que corre (ve el WAL): `docker exec <app> node -e …` con `node:sqlite` en `readOnly`, solo `.all()`, sin PRAGMA (el kit usa el `dbQuery` del backend, una conexión que escribe: misma respuesta). Como 01, exige máximo == cantidad de filas | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `DB_BYTES`, `DB_WAL_BYTES` | `stat` de `docker exec <app> printenv DB_PATH` (misma ruta dentro y fuera del contenedor) y su `-wal`. Nunca el `Env` de `docker inspect`: trae secretos | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `PINS_GATE`, `PINS_PROTECTION`, `PINS_EXCEPTED`, `PINS_STALE` | `docker exec <app> node dist/imagePinsCli.js status` = `npm run images:pins -- status` (el gate, solo lectura, con el modo nombrado: nunca `pin` ni `prune`); armado como `pins_summary` del kit: `PINS_STALE` = los 12 primeros caracteres del `containerId` de cada excepción obsoleta, ordenados, o `none`. NO-GO es un dato | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `PINS_EXCEPTIONS_SHA256` | sha256 de `$WR/.st-image-pins/exceptions.json` | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `WORKSPACE_ROOT_FREE_BYTES`, `WORKSPACE_ROOT_SIZE_BYTES` | `df` de `$WR` = origen del montaje del contenedor en `/var/shared-terminal/workspaces` | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `LOCAL_BACKUPS` | `<nombre>:v<schemaVersion>` de cada `$WR/.backups/<nombre>/manifest.json` (sin `st-control-*`, que no son backups); `no-manifest` = sin terminar; ninguno = `none` | sí, [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282) |
| `GITHUB_AUTH`, `GITHUB_QUOTA_REMAINING`, `GITHUB_QUOTA_LIMIT`, `GITHUB_QUOTA_RESET` | `/rate_limit` (no gasta cuota) por la vía que usa st-ops: `token` o `public` | — |

Solo lectura: no escribe en `/var/lib/st-ops` (lee el `closed` de cada pedido tal como está, sin `settle`), no crea
pedidos, no cambia contenedores ni imágenes, no construye nada (`db:migrate-check` no está). Docker: un `inspect`
del contenedor y tres `exec` fijos (`printenv DB_PATH`, el gate, el ledger). git en `ST_DIR`: sin locks opcionales
(un solo comando, `rev-parse HEAD`, que no lee el índice), sin configuración de sistema ni global, `core.fsmonitor=false`, entorno limpio
(`env -i`), y **con el uid/gid del dueño de `ST_DIR`** (`setpriv --reuid --regid --clear-groups`; es el usuario
del host): lo que su `.git/config` pueda ejecutar corre con sus privilegios, nunca como root. `ST_DIR`, `.git` y
`.git/config` no son enlaces y tienen el mismo dueño; si ese dueño es root, además nadie más puede escribirlos. Sin
`setpriv`, o si no logra bajar, `FROM=unknown`: nunca se cae a correr git como root.

### El token de GitHub (opcional)

Sin token, `propose` y `release-data` usan la API pública: 60 pedidos por hora por IP, compartidos con todo el host.
Si existe `/etc/st-ops/github-token`, st-ops manda `Authorization: Bearer …` (5000/h). El operador lo instala, una
vez y a mano (`install.sh` no lo crea ni lo pisa):

```
sudo install -o root -g root -m 0600 /dev/null /etc/st-ops/github-token
sudoedit /etc/st-ops/github-token     # una sola línea: el token (fine-grained, solo lectura, sin permisos)
```

- Tiene que ser un archivo regular (no un enlace) de root con permisos `0600` o `0400`, de una línea; si no, st-ops
  se niega con `github: … rechazado: …` y no consulta GitHub (tampoco sin token).
- El token llega a curl como archivo de cabeceras (`-H @/dev/fd/N`): nunca está en un argv (`ps`), en una variable
  (`set -x`), en la salida, en el log ni en el estado de un pedido.
- Un 401/403 con token es `github: token rechazado (HTTP …)`, distinto de `github: cuota agotada (…, se repone …)`;
  no se reintenta sin token. La cuota se lee de las cabeceras `x-ratelimit-*` de la respuesta (`-D -`), no de
  `-w %header{…}`: funciona con cualquier curl (`-H @archivo` pide ≥ 7.55, de 2017).
- Para volver a la cuota pública: borrar el archivo. Para cambiarlo: reescribirlo (efecto en el siguiente verbo).

### Lo que se verifica antes de cada paso (preflight, approve, step y verify)

1. `git -C <kit> rev-parse HEAD` == `kit-head` del pedido (la ruta es una constante de `st-ops-root`).
2. sha256 de los datos guardados == `release-conf-sha256` del pedido; y, una vez que preflight los congeló, también
   `<LOG>/release.conf` y que `<LOG>/run.conf` diga `KIT_HEAD=<kit-head>` y `RELEASE_CONF_SHA256=<el del pedido>`.
3. Orden, un solo uso y aprobación: `approve` se consume una vez; cada paso corre a lo sumo una vez (`mkdir`
   atómico antes de llamar al kit); un rechazo no consume el paso.
4. `--exclude-message <id>` solo en `preflight` y `deploy` (01 y 04, los únicos pasos con gate), y solo si la identidad
   tiene agente en `identities` y `bin/message-info.sh <id>` del kit (solo lectura, ya con el kit en el commit del pedido)
   responde con rc 0, última línea `RESULT message-info OK rc=0` y exactamente una línea de cada una de:
   `MESSAGE_ID=<id>`, `TO=<ese agente>`, `STATE=running`, `AGENT_EXISTS=yes`, `OWNER_IS_TOKEN_OWNER=yes`. Cualquier
   otra respuesta ⇒ rechazo, sin consumir el paso.

### La aprobación del owner (decisión del owner, 2026-11-23)

El host y la app tienen un solo usuario: la aprobación es un mensaje de Chat del owner, no una firma. `approve <id>
<mensaje>` pide al kit `bin/owner-approval.sh <mensaje> <agente> <código>` (solo lectura, una SELECT; el texto se
compara dentro de la base y nunca se lee ni se imprime) y acepta solo rc 0, última línea `RESULT owner-approval OK rc=0` y
exactamente una línea de cada una de: `MESSAGE_ID=<mensaje>`, `FROM=owner`, `TO=<agente de la identidad>`,
`KIND=request`, `AGENT_EXISTS=yes`, `OWNER_IS_TOKEN_OWNER=yes`, `APPROVES_CODE=yes` (el texto es **exactamente**
`ok <código>` o `@<agente> ok <código>` —la mención inicial que agrega Project Chat—, sin importar mayúsculas ni
espacios alrededor; nunca una subcadena: "todavía no le des OK r16-…" o una cita de la pregunta del agente no
aprueban) y `CREATED_EPOCH` no anterior al `created-epoch` del pedido (con 120 s de margen entre el
reloj del backend y el del host). Además, un mensaje aprueba un solo pedido (`approved/message`).

Por qué prueba que fue el owner: el backend escribe `from_id = owner` solo para un mensaje enviado con el login del
owner (`routes/acp.ts`); el `st send` de un agente queda con el nombre del agente, y `owner` es un nombre de agente
reservado. El código nombra la release y el commit exacto: un "OK" para R16 no aprueba otra cosa, y uno escrito antes
del `propose` no aprueba nada.

El `LOG` de preflight se acepta solo si es `<log-root>/st-deploy-r<RELEASE>-<sha7 del TARGET>-<UTC>`, un directorio (no un
enlace) de root, y contiene los datos y el kit del pedido; si no, el pedido se cierra.

## El pedido

```
st-ops kit request v1
id: 20261119T120000Z-0123456789ab
host: <host>
requested-by: <operador>
release: r13
release-conf-sha256: <sha256 de los datos>
from: <sha40>
target: <sha40>
kit-head: <commit de <kit>>
compare: https://github.com/gatof81/shared-terminal/compare/<from>...<target>
commits (first-parent, N):
  <sha7> <asunto, solo imprimibles>
ci:
  ci: run <id> of .github/workflows/ci.yml: completed/success
  ci: ok <cada check requerido> (completed/success)
runs-as: root (kit <kit> at kit-head: preflight backup offhost rollback-proof deploy verify acceptance)
release-conf:
  <los datos, línea por línea>
approval-valid-for: 86400s
approval-code: r13-<sha7 del target>
created: … / created-epoch: … / expires: … / expires-epoch: …
```

Todo texto del operador (asuntos de commits, datos) va indentado: nunca puede ser una línea `clave: `. Los datos
de una release son **ASCII** (sin bytes de control ni caracteres bidi o parecidos): `propose` rechaza otro byte
indicando la línea. El CI se lee como en #517: solo la corrida `push` de `ci.yml` en `main` para ese SHA y los
check-runs de **su** suite (el nombre de un check-run no es identidad: cualquier workflow con `checks: write` puede
publicar uno).

```
operador: ssh st-ops propose < rNN.conf ; ssh st-ops preflight <id> <msg>
owner:    en Chat, al operador: OK rNN-<sha7>
operador: ssh st-ops approve <id> <msg del owner> ; ssh st-ops step <id> backup ; … ; ssh st-ops result <id>
```

## Un deploy, paso a paso

Flujo del owner desde 2026-11-23 (reemplaza al de R14 con firma). El operador es un agente ACP; `<msg>`
es el id del mensaje en el que el operador está trabajando **en ese momento**. Solo `preflight` y `deploy` aceptan
`<msg>` (`STEP_EXCLUDABLE`: son los únicos pasos con gate de operaciones); con cualquier otro paso es `ERROR usage`
sin consumir nada. Mientras el operador trabaja nadie le escribe: un mensaje nuevo para él es una operación abierta
y el gate da BUSY. En el tablero hay una sola tarea de aprobación por release, que se reusa para cada pedido nuevo (skill `coordinar` → Operación).

1. **Preparar** (el owner le pide el deploy al operador): el operador arma `rNN.conf`, corre `propose` y
   `preflight <id> <msg>`, y responde con un resumen corto — release, `compare`, commits, si trae migración, la
   última línea del preflight — y el código: "para aprobar, escribime `OK rNN-<sha7>`". Sin `approve` ni ningún
   `step`.
2. **Aprobar** (el owner, en Chat, al operador): un mensaje que sea solo `OK rNN-<sha7>`. Ese mensaje ES la
   aprobación; el owner no descarga ni firma nada; cualquier otro texto en el mismo mensaje lo invalida. Plazo: `REQUEST_TTL` (24 h) desde el `propose`.
3. **Desplegar** (el operador, trabajando en ESE mensaje, `<msg>` = su id): `approve <id> <msg>`; `step <id>
   backup`; `step <id> offhost` y `result <id> offhost` hasta `RESULT=OK`; `step <id> rollback-proof`; y solo si
   los tres dieron OK, `step <id> deploy <msg>` — y termina el turno: el deploy reinicia el backend. `step deploy`
   deja corriendo la cadena (`chain`): cuando 04 termina OK, `verify` y después `acceptance` corren solos, sin otro
   mensaje del owner y aunque el reinicio corte el turno del operador. Si la release trae una migración, en la
   respuesta incluye la línea `PASS migration step` de `<LOG>/migrate-check.txt` y las tablas del backup. Plazo:
   `APPROVAL_TTL` (24 h) desde el `approve`.
4. **Informar** (el operador, en su próximo mensaje, o cuando el owner pregunte): `result <id>` muestra deploy,
   verify, acceptance y la línea `chain:`; con `chain: done` el pedido queda `closed done`. Si la cadena paró
   (`chain: stopped: …`), el operador informa con la salida (`result <id> verify`, `result <id> acceptance`) y no
   repite nada sin que el owner lo decida; `verify` y `step acceptance` a mano siguen existiendo para ese caso.

**BUSY** no cambió nada: se repite el mismo paso, con a lo sumo **3 intentos por paso** (contando todos los
mensajes) y 5 minutos entre intentos; después el operador se detiene e informa (por ejemplo durante la ventana
del backup nocturno, `<backup-window>`). El gate del deploy corre dentro de la unidad desacoplada, así que su BUSY
aparece recién en `result` (paso 4, `chain: stopped: deploy BUSY`): el operador relanza `step <id> deploy <msg del
mensaje actual>`, que arranca otra cadena, y termina el turno. **FAIL** cierra el camino: el operador no sigue e informa con la
salida. **Si el operador se interrumpe** a mitad de un mensaje, no se reenvía ese mensaje: se le pide `result <id>`
en uno nuevo y se sigue desde el paso que falte (el despachador no deja repetir uno ya corrido). **Un pedido que
quedó a medias** (por ejemplo deployado y con un verify que falló por un error del kit, ya juzgado por el owner) se
cierra con `cancel <id>`: no deshace nada y deja proponer el siguiente.

## Instalación (owner, como root, en dos etapas)

1. **Solo lectura.** Desde un checkout revisado de `main`: `sudo bash ops/st-ops/install.sh`. No concede nada:
   `authorized_keys` e `identities` quedan vacíos (y nunca se sobrescriben), y `st-ops.conf` nace con
   `WRITE_VERBS=off`: solo `help`, `status`, `propose`, `request-text`, `preflight`, `verify`, `result` y `cancel`.
   El owner añade la clave pública del operador (generada dentro de su sesión; la privada no sale):
   - `/etc/st-ops/authorized_keys`: `restrict,from="<sessions-subnet>" ssh-ed25519 AAAA… st-ops@<operador>`
   - `/etc/st-ops/identities`: `<operador> SHA256:… <operador>`
2. **Escritura**, tras probar la etapa 1: `WRITE_VERBS=on` en `/etc/st-ops/st-ops.conf`. La identidad del operador
   tiene que nombrar su agente (`<operador> SHA256:… <operador>`): la aprobación es un mensaje del owner a ESE agente. El kit
   instalado tiene que traer `bin/owner-approval.sh`.

**Desde la firma (antes del 2026-11-23):** reinstalar con `install.sh` (no toca `st-ops.conf` ni las claves; avisa
que `allowed_signers` ya no se usa, y se puede borrar). En `/etc/st-ops/st-ops.conf`: renombrar `SIGNED_VERBS` a
`WRITE_VERBS` (st-ops rechaza la clave vieja) y subir `REQUEST_TTL` y `APPROVAL_TTL` a `86400`. Un pedido propuesto antes no tiene `created-epoch` ni código: se
cierra con `cancel` y se propone de nuevo.

**Revocación**: borrar la línea de `authorized_keys` (efecto en el siguiente login); `WRITE_VERBS=off` (corta
`approve`/`step` al instante); o `sudo bash ops/st-ops/uninstall.sh` (quita todo acceso, conserva `/var/lib/st-ops`).

## Interfaz del kit

Todo está en `lib/st-ops-lib.sh`, sección "The kit's interface". Los pasos corren como root desde `<kit>`
(`bash bin/0N-….sh`), con stdin `/dev/null`, `PATH` fijo y `LC_ALL=C`.

| Paso | argv | Resultado |
| --- | --- | --- |
| preflight | `01-preflight.sh --release-file <requests/<id>/r<RELEASE>.conf> [--exclude-message <id>]` | `LOG=<log-root>/st-deploy-r<RELEASE>-<sha7 TARGET>-<UTC>`; `release.conf` y `run.conf` (`KIT_HEAD=<sha40>`, `RELEASE_CONF_SHA256=<64 hex>`) |
| backup | `02-backup.sh <LOG>` | línea `RESULT` |
| offhost | `02b-offhost.sh --detach <LOG>` | `<LOG>/02b-offhost.result` |
| rollback-proof | `03-rollback-proof.sh <LOG>` | línea `RESULT` |
| deploy | `04-deploy.sh --detach <LOG> [--exclude-message <id>]` | `<LOG>/04-deploy.result` |
| verify | `05-verify.sh <LOG>` | línea `RESULT` |
| acceptance | `06-acp-acceptance.sh <LOG>` | línea `RESULT` |

Contrastado con el kit real (por quien lo mantiene):
- Los argv de la tabla.
- `--exclude-message` lo aceptan solo 01 y 04.
- Formatos de `run.conf` y del nombre del LOG.
- Un `.result` en OK tiene exactamente `RESULT=OK` y `RC=0`.
- `--detach` se puede relanzar sobre el mismo LOG solo si el `.result` anterior fue `RESULT=BUSY` (el viejo pasa a `.result.busy-<fecha>`).
- No hay modo "solo validar datos": la validación completa ocurre en 01.

`message-info.sh <id>` sigue el contrato revisado. Existe una forma alternativa declarada,
`message-info.sh <id> <agente>`, con exit 0 solo para un mensaje `running` a ese agente existente; todavía no está revisada.

### Pausa de claims (#513): definida, no adoptada

El backend tiene una pausa de claims para los deploys (spec v2 §7.3): mientras dura, ningún claim de ningún agente
toma nada; lo que corre termina; lo que espera queda `pending`, sin cancelarse. Vence sola a los 30 min de la última
orden (tope fijo) y un backend que arranca la borra: el nuevo arranca sin ella. **Ni la puerta ni el kit la usan
todavía**: adoptarla (que 01 y 04 la ordenen y que la puerta pase de «nada pendiente» a «nada corriendo» con un tope
de espera, y BUSY si no se cumple) es decisión del operador y de la persona, después de los escenarios 19.13 y 19.14
en el laboratorio.

Cómo la ordenaría el kit: el mismo `docker exec` fijo que ya usa `release-data` contra `APP_CONTAINER`, sin red ni
cookie, una línea de salida:

```
docker exec <APP_CONTAINER> node dist/claimPauseCli.js pause    # CLAIM_PAUSE=on until=<ISO> by=kit (renueva 30 min)
docker exec <APP_CONTAINER> node dist/claimPauseCli.js status   # CLAIM_PAUSE=on … | CLAIM_PAUSE=off
docker exec <APP_CONTAINER> node dist/claimPauseCli.js resume   # CLAIM_PAUSE=off
```

La orden es un archivo en el `/tmp` del contenedor del backend (`/tmp/st-claim-pause.json`; nunca un volumen ni la
base) que el backend lee en cada claim. Un backend anterior a #513 no lo lee: ordenarla ahí no hace nada (la puerta
actual sigue siendo la garantía). Un `trap` de salida del kit que la levante es opcional: si el deploy se corta antes
del reinicio, vence sola; si el backend se reinicia, no queda. Una persona admin la ve y la levanta desde
`/api/admin/claims/pause|resume` (`claimPause` en `/admin/stats`).

## Límites conocidos

- **El mensaje del owner es el único control que el operador no puede producir.** El operador escribe el código,
  puede mergearlo (actúa en GitHub como el owner) y redacta los datos y el resumen que el owner lee; el kit corre como
  root. Lo que el owner aprueba es el código `rNN-<sha7>`: release y commit exactos de `main` con CI verde. Quien
  tenga el login del owner (o root en el host) puede aprobar: con un solo usuario, es el mismo límite que antes tenía
  la clave de firma en su máquina.
- Un pedido se aprueba antes de `expires` y sus pasos que escriben corren dentro de `approval-valid-for` desde la
  aprobación (`APPROVAL_TTL`). Un paso que murió sin registrar su resultado (`RUNNING`) bloquea nuevos pedidos
  aunque la aprobación venza, hasta que root lo revise y lo cierre a mano
  (`echo "<motivo>" > /var/lib/st-ops/requests/<id>/closed`): st-ops nunca reintenta un resultado incierto.
- Un corte de SSH no mata un paso: `st-ops-root` ignora SIGHUP y el kit lo hereda **ignorado** (una señal ignorada
  al entrar a bash no se puede re-atrapar, así que el `trap … HUP` del kit no actúa); la salida sigue en
  `requests/<id>/steps/<paso>.out`. Un reinicio del host sí lo mata: queda `RUNNING`.
- El kit hereda `LC_ALL=C` y el `PATH` fijo de `st-ops-root`.
- La integridad del kit (repo limpio + `SHA256SUMS`) la verifica cada script del kit; st-ops solo ata el commit.
- El kit no tiene un modo "solo validar datos": `propose` lee solo `RELEASE`, `FROM`, `TARGET` y `P_DIST_FILE`, y la
  validación completa de los datos ocurre en `preflight` (01). Un dato inválido cierra el pedido allí.
- `from="<sessions-subnet>"` admite cualquier contenedor de `sessions-net`: identifica la clave, no la IP.

## Tests

`bash ops/st-ops/test/run.sh` — sin root, sin Docker, sin red: repos git reales, un kit falso (repo git con scripts
que imprimen `RESULT … rc=`; su `message-info.sh` y su `owner-approval.sh` responden desde archivos del test), API de
GitHub simulada. Cubre: dispatcher (metacaracteres, palabras, login sin clave), identidad desconocida, verbo y
palabras inválidas, `propose` (fuera de main, no descendiente, CI rojo, check falsificado de otra suite, datos
sin/duplicado TARGET, bytes de control, tamaño, código de aprobación), etapa 1, la aprobación (mensaje de un agente,
a otro agente, una respuesta, sin `OK <código>`, anterior al pedido, de otro dueño, agente borrado, rc ≠ 0, salida
alterada, identidad sin agente o de otro agente, mensaje ya usado por otro pedido, pedido vencido o anterior a la
aprobación por chat), orden y un solo uso, datos y kit cambiados después de aprobar (copia propia y la congelada en
el LOG), `--exclude-message` (ajeno, de otro agente, identidad sin agente, paso que no lo admite), 07 inalcanzable,
código de salida del kit, cierre por fallo (también desacoplado y sin línea `RESULT`), `cancel` después de pasos
que escriben y su rechazo con un paso `RUNNING`, `verify` sobre un pedido cerrado o cancelado, la clave vieja `SIGNED_VERBS` rechazada, e `install.sh` que no concede nada.
El token con un curl simulado: sin archivo (sin cabecera), con archivo (cabecera, fuera del argv, de la salida y de
`set -x`), permisos abiertos, dos líneas o enlace (rechazo sin llamar a curl), token rechazado (un solo intento) y
cuota pública agotada. `release-data` con un host simulado (docker falso, `/proc`, `host.conf`, checkout de git, base con la última
migración solo en el WAL; el script del ledger corre de verdad con `node:sqlite` si la máquina lo tiene): el bloque
completo, que no escribe nada (estado, host, LOGs, etc y kit idénticos; ni `-shm` junto a la base; solo el `inspect`
y los tres exec; nunca el `Env`), que el script del ledger es de solo lectura, `PINS_STALE=none`, el dist `yes`/`no`,
y cada dato ilegible ⇒ `unknown` con motivo y exit 1 (excepciones, checkout adelante
del último pedido o escribible por otros, dist ilegible, ledger con huecos o ilegible, gate roto, app detenida, sin
`host.conf` o con un valor que no es simple, token rechazado o mal instalado).
