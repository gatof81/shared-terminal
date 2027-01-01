# ops/st-ops — operar el kit de deploy del host sin root general

`st-ops` no construye, no hace backup ni reinicia: **solo valida, registra y llama a los scripts fijos del kit**
de deploy del host. El kit es [`ops/kit`](../kit/README.md) de un clon de este repo que tiene root en el host
(`<kit>` = `<clon>/ops/kit`; `<clon>` es `KIT_CLONE` de `st-ops.conf`).

Los valores de la instalación real — nombre del host, ruta del clon (`<clon>`) y de los LOG (`<log-root>`), subred de
`sessions-net` (`<sessions-subnet>`), ventana del backup nocturno (`<backup-window>`), el agente operador — no están en
este repo: viven en `st-ops.conf` y en el `host.conf` del kit, en su directorio de datos fuera del árbol
(`/etc/st-deploy-kit`, el `KIT_ETC` del kit).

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
| `/etc/st-ops/identities` | `<nombre> <SHA256:huella> [<agente ACP>] [read]`: una clave no listada no ejecuta nada; con `read` al final, solo los verbos de lectura (abajo) |
| `/etc/st-ops/st-ops.conf` | repo, clon del kit (`KIT_CLONE`), workflow y checks de CI requeridos, vencimiento, `WRITE_VERBS=off\|on`; los valores de los verbos de lectura (`DIAG_MAX_LINES`, `NIGHTLY_*`) |
| Programas | root 0755 en `/usr/local/lib/st-ops/`; `st-ops-root` fija las rutas (salvo el clon, de `st-ops.conf`) y revalida cada palabra |
| Datos del kit | `/etc/st-deploy-kit/` (`host.conf`…): `st-ops-root` lo fija igual que el valor por defecto del kit y se lo pasa a cada paso como `ST_KIT_ETC`, así st-ops y el kit leen el mismo |
| Estado | `/var/lib/st-ops/` root 0700: espejo git propio, pedidos (`requests/<id>/`), el laboratorio abierto (`labs/<nombre>/`) |
| Auditoría | `journalctl -t st-ops`: identidad, verbo, argumentos, código de salida y de error, por cada verbo |

## Verbos

| Verbo | Efecto | Aprobación |
| --- | --- | --- |
| `help`, `status` | commit del kit, qué st-ops corre (`st-ops-version`, abajo), `app` desplegado, el laboratorio abierto (`lab:`), último pedido y su estado, y la última release desplegada (`last-deployed: <id> open\|closed\|rolled-back`, o `none`: si todavía tiene vuelta atrás, como la lee `kit-update`) | no |
| `release-data` | el bloque `CLAVE=valor` de los datos de una release, leído del host (ver abajo); no escribe nada | no |
| `propose` (stdin: datos de la release, ≤ 16 KiB, sin bytes de control salvo `\n`) | UN pedido: guarda los datos en `requests/<id>/r<RELEASE>.conf` (archivo 0600, directorio 0700, de root; nunca en el kit), lee por regex y sin evaluar `RELEASE` (1-4 dígitos), `FROM`/`TARGET` (sha40) y `P_DIST_FILE` (solo `<LOG del kit>/new-image-dist-all.txt`), una línea cada una; después todos los datos con el parser y las reglas del kit en el `kit-head` (`lib/conf.sh`: `RELEASE_SCHEMA` y `release_rules`, lo mismo que 01 aplica a los datos solos; `ERROR data: <clave> missing`, o la línea y el motivo); TARGET en la cadena first-parent de `main` y descendiente de FROM, CI verde; el commit del kit (`kit-head`) también en la cadena first-parent de `main` y con CI verde (si no, `ERROR kit`); imprime el pedido y su código de aprobación `r<RELEASE>-<sha7 del TARGET>` | no |
| `request-text <id>` | los bytes exactos del pedido | no |
| `preflight <id> [<mensaje>]` | `01 --release-file <ruta absoluta de esos datos>`, una vez; registra su `LOG` | no |
| `approve <id> <mensaje>` | el mensaje de Chat del owner al agente operador que es exactamente `OK <código>`, escrito después del `propose`, sin vencer, una sola vez | **es la aprobación** |
| `step <id> <paso> [<mensaje>]` | el siguiente paso, en orden y una vez: `backup` (02), `offhost` (02b `--detach`), `rollback-proof` (03), `deploy` (04 `--detach`; si la release migra —`MIGRATION` distinto de `none`—, solo con el `restore-test` de ese pedido en OK), `acceptance` (06) | tras `approve` |
| `verify <id>` | 05 (solo lectura), después de `deploy` OK; repetible mientras el pedido siga abierto (vale el último), obligatorio antes de `acceptance`. Con el pedido cerrado (`closed …` o `cancelled`) no corre: `ERROR closed: pedido cerrado (…): … resultado registrado: …`, exit 2, sin tocar lo registrado (06 pudo quitar del host el backup que 05 compara) | no |
| `accept-request <id> <bug>` (bug: 1 a 6 dígitos; stdin: motivo, ASCII, 30–4096 bytes) | ante un `acceptance` en `FAIL` después de `deploy` y `verify` OK (el pedido ya cerrado `failed acceptance`): guarda la solicitud e imprime las líneas de 06 con FAIL, el motivo y el código `r<NN>-<sha7>-acceptance-fail-<12 hex>-bug<N>` ([abajo](#aceptar-un-acceptance-en-fail-1788)). Ante un `verify` en `FAIL`: clasifica `steps/verify.out` contra la lista del kit (abajo); si todo lo que falló es aceptable, guarda la solicitud (`requests/<id>/accept-request/`: motivo, bug, sha256 de la salida, ids) e imprime las líneas en FAIL, el motivo y el código `r<NN>-<sha7>-verify-fail-<12 hex>-bug<N>`. No cambia nada del deploy; repetible hasta la firma (vale la última); un `verify` nuevo la descarta | tras `approve` |
| `accept <id> <mensaje>` | el mensaje de Chat del owner al agente operador que es exactamente `OK <ese código>`, posterior a la solicitud, nunca usado (ni por un `approve`); vuelve a clasificar y exige la misma salida, motivo y bug. Escribe una vez `requests/<id>/accepted/` y habilita `step <id> acceptance`. `verify` ya no corre en ese pedido. Con un `acceptance` en `FAIL` no habilita nada: el pedido queda `closed accepted-with-failure acceptance` y `release-data` lo toma como origen | **es la aceptación** |
| `chain <id>` | lo que `step <id> deploy` arranca solo en una unidad `st-ops-chain-<id>` (`systemd-run`): espera el `.result` de 04 (hasta 2 h), corre `verify` y, solo si dio OK, `acceptance`; corta en el primer resultado que no sea OK y no reintenta ni cancela. Hace un rollback en un solo caso: el backend no volvió del deploy y la persona habilitó la vuelta automática de esa release (`auto-rollback`, abajo). Al terminar o detenerse manda el aviso externo (abajo). Repetible a mano (solo hace lo que falta, en orden) | tras `approve` |
| `result <id> [<paso>\|accept]` | estado del pedido y de cada paso, y la línea `chain:` (dónde está o dónde paró la cadena), y `accepted:` o `accept-request:` si los hay; con `verify` o `acceptance`, la salida que imprimió el kit (`steps/<paso>.out`, solo lectura); con un paso desacoplado, su `.result`; con `accept`, el registro de la aceptación (o la solicitud pendiente) | no |
| `cancel <id>` | cierra un pedido activo, también después de pasos que escriben (no deshace nada; solo deja de aceptar pasos); se niega mientras un paso esté `RUNNING` | no |
| `diag <tema>` | lectura acotada de una lista cerrada de temas (abajo), a lo sumo `DIAG_MAX_LINES` líneas y con el filtro de secretos | no |
| `nightly-status` | el último estado del backup nocturno (su `status.json`) y si el script instalado es el `ops/backup/st-backup-nas.sh` de `main`; `NIGHTLY=OK` y exit 0, o `NIGHTLY=FAIL (<motivos>)` y exit 1 | no |
| `rollback-check <id> [<mensaje>]` | `bin/rollback.sh --check <LOG del pedido> [--exclude-message <id>]` del kit, bajo el lock de st-ops: las puertas del rollback, sin mover nada. Siempre `--check`; el kit tiene que estar en el `kit-head` del pedido (`ERROR kit`); el mensaje, como en `preflight`, solo el propio y `running` | no |
| `rollback <id> <mensaje>` | el mensaje de Chat del owner al agente operador que es exactamente `OK r<RELEASE>-<sha7>-rollback`, posterior al `propose` y nunca usado; entonces `bin/rollback.sh <LOG del pedido>` del kit (nunca `--check`), bajo el lock y con el kit en el `kit-head` del pedido. También con el backend caído (abajo). Una vez por pedido | **es la aprobación del rollback** |
| `close <id> <mensaje>` | el `OK r<RELEASE>-<sha7>-close` del owner: «ya no vuelvo atrás». Un pedido que ya no está activo y cuyo deploy corrió, una vez; después no hay `rollback` de esa release y el kit se puede mover | **es el cierre de la release** |
| `kit-update <sha> <mensaje>` | el `OK kit-<sha7>` del owner: el clon del kit avanza a ese commit de `main` (primer padre, CI verde con «Kit checks»), solo hacia adelante, sin pedido activo y **solo con la última release cerrada** | **es la aprobación** |
| `session-image <sha> <mensaje>` | el `OK img-<sha7>` del owner: `bin/session-image.sh <sha>` del kit (el `scripts/build-session-image.sh` de ese commit de `main`, con la puerta de pins), sin pedido activo | **es la aprobación** |
| `settle <id> <mensaje>` | el `OK r<RELEASE>-<sha7>-settle` del owner: un paso `RUNNING` que el host comprueba muerto (bajo el lock, sin proceso de un paso del kit, su unidad no activa) queda `FAIL`; el pedido cierra `failed <paso>` | **es la aprobación** |
| `cleanup-plan` | `bin/cleanup.sh plan` del kit: los restos con su tamaño y el código del plan (`clean-<12 hex>` del sha256 de la lista); sin pedido activo | no |
| `cleanup <plan> <mensaje>` | el `OK clean-<plan>` del owner, posterior al plan: `bin/cleanup.sh apply <plan>`, que vuelve a calcular la lista, se niega si cambió, borra exactamente esa y después corre el control «sesiones de la base ⊆ carpetas en disco» | **es la aprobación** |
| `restore-test <id>` | `bin/restore-test.sh <LOG del pedido>` del kit: el backup previo al deploy restaurado de verdad en un directorio aparte, con la migración del TARGET dos veces, los invariantes ACP y la imagen anterior levantada sobre esa copia (su `/health`). Si deja la evidencia de la vuelta automática, la registra y ofrece su código. Con el pedido activo, después de `backup` OK y antes de `acceptance`; repetible (vale el último, también para la evidencia) | no (no escribe en producción) |
| `auto-rollback <id> <mensaje>` | el `OK r<RELEASE>-<sha7>-auto-rollback` del owner, antes del `deploy` y solo si la release tiene la evidencia de `restore-test`: habilita que la cadena vuelva sola a la imagen anterior si el backend no vuelve del deploy. Sin evidencia, `ERROR evidence` (no se ofrece). Una vez por pedido | **es la habilitación** |
| `lab up\|run\|down <nombre> [<sha>]` | el laboratorio en el mismo host (abajo): un backup restaurado aparte con un backend de la imagen que corre; el ensayo de migración, vuelta atrás y restauración de `<sha>`; su borrado. Uno a la vez, nunca con un pedido activo, y `propose`/`step` se niegan mientras haya uno abierto | no |

### Verbos de lectura e identidades de solo lectura

Una identidad con `read` al final de su línea (`qa SHA256:… read`, o `qa SHA256:… qa read` si además necesita
excluir su propio mensaje en `rollback-check`) solo puede `help`, `status`, `release-data`, `request-text`, `result`,
`diag`, `nightly-status` y `rollback-check`. Lo impone st-ops-root antes de leer la configuración: cualquier otro verbo
es `ERROR denied: identity <nombre> is read-only: …`, sin efecto y con su línea de auditoría. `read` nunca es un nombre
de agente, y cualquier otra palabra después de la huella es un rechazo (`ERROR denied: bad identities line`).

`diag <tema>` (`DIAG_MAX_LINES` en `st-ops.conf`; sin ella, `ERROR conf`):

| Tema | Qué lee |
| --- | --- |
| `containers` | `docker ps -a` con nombre, imagen y estado (nunca `inspect`: ni `Env` ni montajes) |
| `units` | `systemctl list-units --all` de `st-ops-chain-*` (la cadena) y `st-kit-*` (los pasos desacoplados del kit) |
| `disk` | `df -B1` de `/`, el estado de st-ops, la raíz de los LOG, `WORKSPACE_ROOT` (del montaje del `app`) y la raíz de Docker; una línea por sistema de archivos |
| `backend-log [<n>]` | `docker logs --tail <n> --timestamps <APP_CONTAINER>` (`host.conf` del kit), `n` ≤ `DIAG_MAX_LINES` |
| `log <id> <archivo>` | las últimas `DIAG_MAX_LINES` líneas de un archivo de una lista cerrada (`DIAG_LOG_FILES`: salidas y `.result` de 02b y 04, `build.log`, `up.log`, los logs del `app` alrededor del reinicio y del rollback, `ROLLBACK.md`…) en el LOG que st-ops registró para ese pedido. Nunca `host.conf`, `release.conf`, `run.conf`, los `env-*`/`compose-env-*` ni los árboles de fuente; un enlace es un rechazo |
| `lab-log <archivo>` | igual, en el laboratorio abierto (solo con uno abierto): `up-restore.log` y `up-boot.log` de su `up`, o un log de su `run` más nuevo (`backup.log`, `build.log`, `target-boot.log`, `invariants.txt`, `rollback-boot.log`, `restore.log`, `restored-boot.log`; `DIAG_LAB_UP_FILES`/`DIAG_LAB_RUN_FILES`). Nunca la copia (`db/`, `ws/`) ni el manifiesto, las instantáneas o los esquemas de un `run`; el directorio tiene que ser el del kit (de root, 0700, marcado `.stlab`); un enlace es un rechazo |
| `lab-result` | el registro de st-ops del `lab run` más nuevo del laboratorio abierto (`labs/<nombre>/<UTC>-run/`, el mismo criterio de «más nuevo» que `lab-log`): su `outcome` entero (o que el run no terminó) y las últimas `DIAG_MAX_LINES` líneas de su `out`, lo que imprimió el kit. Sirve si la conexión se cortó durante el run; un enlace es un rechazo |

Todo texto que `diag` y `nightly-status` no componen (un log, un estado, el mensaje del backup) pasa por el filtro
(`FILTER_PY`): tope de líneas, 400 caracteres por línea, solo caracteres imprimibles (ni control ni bidi) y secretos
reemplazados por `[redacted]` según su forma: el valor junto a una clave que nombra un secreto (`…SECRET…=`, `token:`,
`password`…), las cabeceras `Authorization`/`Cookie`, credenciales en una URL, los formatos de token de los servicios
del proyecto (JWT, GitHub, Anthropic…), un bloque de clave privada y toda tira larga que mezcla mayúsculas, minúsculas y
dígitos como un token aleatorio (el hex —commits, ids de imagen, sha256— no tiene mayúsculas y queda).

`nightly-status` lee `NIGHTLY_STATUS` (el `status.json` del backup), el sha256 de `NIGHTLY_SCRIPT` y el del
`ops/backup/st-backup-nas.sh` de `main` (trae `main` al espejo de st-ops, como `propose`, y como él con el lock de
st-ops, solo alrededor del fetch: dos fetch a la vez fallan; si otra operación lo tiene, no espera y lo dice:
`another st-ops operation holds the lock`); un backup publicado hace más de `NIGHTLY_MAX_AGE` segundos no está fresco. No lee la configuración del backup (tiene el destino en el NAS) ni el NAS.
Cada dato ilegible es `unknown`, nunca `yes`.

`st-ops-version` en `status`: los tres programas instalados (`st-ops-dispatch`, `st-ops-root`, `st-ops-lib.sh`) como
blobs de git, buscados en el espejo de `main` tal como quedó en su último fetch (`status` no hace fetch): el commit más
nuevo de la cadena first-parent cuyos tres archivos son exactamente esos, y si `main` ya tiene uno más nuevo. Sin espejo,
con un archivo que falta o con archivos que no son de ningún commit: `unknown (<motivo>)`.

Un pedido activo a la vez. Termina con su primer paso fallido (`closed failed <paso>`), con `acceptance` OK
(`closed done`; `closed accepted-with-failure verify` si el owner aceptó el FAIL de `verify`: nunca `done`), con
`acceptance` FAIL (`closed failed acceptance`; `closed accepted-with-failure acceptance` si después el owner lo aceptó), con `cancel` o cuando vence su aprobación (`expired (approval)`, salvo que un paso siga en `RUNNING`); un paso
desacoplado se juzga por su `<LOG>/<nombre>.result` (`RESULT=OK` y `RC=0`). **BUSY** (exit 3, `RESULT … BUSY`, o
`RESULT=BUSY` en el `.result`) significa "el gate del kit no cambió nada": el paso no se consume y se puede volver a
pedir (su salida queda en `steps/<paso>.busy-<epoch>.out`). Un resultado desconocido nunca se reintenta. La salida de
cada paso llega tal cual (más la línea `RESULT`) y el código de salida del verbo es el del kit; un paso sin línea
`RESULT` es FAIL. `07-mint-ui-token.sh`, `.env`, flags, recreaciones y reinstalar st-ops (el guardián: un comando del owner como root)
no tienen verbo. Ningún verbo acepta un comando libre ni tiene modo de ensayo.

### `rollback` y `restore-test`

**El código nombra qué aprueba.** El de un rollback es `r<RELEASE>-<sha7 del TARGET>-rollback`: el `OK` que aprobó el
deploy (`r<RELEASE>-<sha7>`), el de una aceptación (`…-verify-fail-…`) o el rollback de otra release no lo aprueban,
porque `owner-approval.sh` exige que el texto sea exactamente `ok <código>` (y `approval_code_ok` del kit admite cada
forma y ninguna otra). Un mensaje firma una sola cosa: el que aprobó un pedido, una aceptación o un intento de
rollback ya no sirve para otro (`message_used`: todo registro de una firma guarda su mensaje en un archivo `message`).

**`rollback <id> <mensaje>`**, bajo el lock, en este orden y sin correr nada si algo falla: `WRITE_VERBS=on`, una
identidad con agente, el pedido existe y no tiene ya un `rollback/`, ningún **otro** pedido activo (volver atrás una
release por debajo de otra en curso), ningún paso `RUNNING`, `deploy` corrió (`OK` o `FAIL`: un 04 que reinició la app
y después falló también se vuelve atrás), el LOG del pedido es válido, el kit está en el `kit-head` del pedido
(**no hay rollback con un kit distinto al del LOG**: el kit además rechaza un LOG de otro commit), y la firma del
owner. El mensaje del owner es el que el operador está trabajando: si `message-info.sh` prueba que es su mensaje
`running`, va como `--exclude-message`; si no, el gate lo espera como a cualquier otro. Después:

- El kit corre con la salida a `requests/<id>/rollback-attempts/<epoch>-<mensaje>/out` (y al operador), con su
  `message`, `by`, `outcome` y `at`.
- Si el kit movió algo (`<LOG>/rollback-started.txt`: reinició la app), el intento pasa a ser `requests/<id>/rollback/`,
  el registro único del pedido: un pedido activo queda `closed rolled-back`; uno ya cerrado conserva su cierre, y
  `release-data` (y el `from-accepted` de `propose`) ya no lo cuentan como el que dice qué corre.
- Si no movió nada (BUSY, o una puerta lo negó), el intento queda como intento, el mensaje queda usado y otro intento
  pide otro `OK` del owner. `result <id>` dice `rollback: OK · firmado por la persona (mensaje <m>) · <UTC>` o cuántos
  intentos no movieron nada; `result <id> rollback`, la salida del registro o del último intento.

**Con el backend caído** (su `/health` no responde: lo que deja un deploy cuyo backend nuevo nunca vuelve), el kit lee
sus puertas de la base detenida: el gate de operaciones (mensajes y bootstrap) y las dos lecturas del control del
Manager abren el archivo de la base en modo solo lectura, en un contenedor descartable de la imagen del `app`, sin red y
sin su entorno (`KIT_DB=stopped`, `ops/kit/lib/common.sh`); después del `up` vuelve a leer por el backend viejo. Los
mensajes abiertos se listan y no se esperan (nada los puede drenar con el backend caído); el resto del gate y el control
del Manager siguen bloqueando.
`owner-approval.sh` y `message-info.sh` hacen lo mismo cuando el contenedor del `app` no está corriendo: una
aprobación escrita antes de la caída sigue en la base. Con el backend caído ningún agente recibe mensajes ni el owner
tiene la web: este camino sirve para una aprobación ya escrita; si no, el rollback lo corre root en el host.

**`restore-test <id>`** (`WRITE_VERBS=on`, bajo el lock, el pedido activo, `backup` OK, `acceptance` sin correr, el kit
y los datos como en el pedido): `bin/restore-test.sh <LOG>`. Su piso de disco es `RESTORE_TEST_MIN_FREE_GIB` del
`host.conf` del kit, medido antes de escribir nada (`ops/kit/README.md`). Registra `steps/restore-test` (`OK` o
`FAIL rc=<n>`; sin línea `RESULT`, FAIL) y `steps/restore-test.out`; no es un paso del orden, pero una release que migra
(`MIGRATION` en sus datos distinto de exactamente `none`, también si falta o no se lee) no pasa `step <id> deploy` sin
que el último `restore-test` de ESE pedido haya dado OK (`ERROR order: the release migrates and restore-test has not
finished OK for this request (<not run|FAIL rc=n>)`); el de otro pedido no cuenta. `result <id>`
muestra `restore-test: …` y `result <id> restore-test`, la salida. Si esa corrida pasó y su salida trae la línea de
evidencia del kit, también `rollback-evidence: yes · image=… ledger=… manager-gate=not-needed` (abajo); si no,
`rollback-evidence: none`.

### La vuelta automática y el aviso externo (paso 4 de la propuesta)

**La evidencia** la deja un comando del host, no la palabra de un agente: el último paso de `bin/restore-test.sh` levanta
la imagen anterior (`FROM_IMAGE`, a la que vuelve un rollback) sobre la copia ya migrada dos veces, sin red ni socket de
Docker, y pide su `/health` desde adentro de su contenedor. Si todo el ensayo pasó, esa imagen respondió y el control
del Manager no aplica a ese rollback (la imagen anterior ya conoce el Manager: sus migraciones llegan a
`MANAGER_SCHEMA`), el kit imprime `ROLLBACK_EVIDENCE=yes image=<FROM_IMAGE> ledger=<v> manager-gate=not-needed`.
`restore-test` la registra (`steps/rollback-evidence`) solo si es exactamente una línea, de una corrida OK, con el
`FROM_IMAGE` de los datos del pedido y el ledger que deja la release (`MIGRATION`, o `LEDGER_VERSION` si no migra); la
corrida siguiente la reemplaza o la borra. Si el control del Manager aplica, no hay evidencia: la vuelta la decide la
persona.

**La habilitación** es aparte del OK del deploy, porque la evidencia existe recién después del backup (que viene
después del `approve`): `restore-test` imprime el código `r<RELEASE>-<sha7>-auto-rollback` y `auto-rollback <id>
<mensaje>` acepta solo ese código, escrito después de registrada la evidencia, antes del `deploy` y una vez
(`auto-rollback/`: `message`, `by`, `at` y la `evidence` sobre la que se habilitó). El OK del deploy, el de un rollback
o el de otra release no la habilitan (`approval_code_ok` del kit admite la forma y ninguna otra).

**La vuelta.** Si 04 reinició el backend y este no respondió (04 deja `<LOG>/backend-down.txt` antes de su FAIL), la
cadena corre `bin/rollback.sh --auto <LOG>` solo si se cumple todo: `auto-rollback/` existe, la evidencia vigente del
pedido es la misma con que se habilitó, no hubo ya un rollback ni un intento en ese pedido, y el kit sigue en el
`kit-head` del pedido. `--auto` espera hasta `AUTO_ROLLBACK_DOWN_SECONDS` (del `host.conf` del kit) desde el reinicio
de 04 y se niega sin mover nada en cuanto `/health` responde: un backend arriba con un check en FAIL lo decide la
persona. Después, las mismas puertas que el rollback a mano (leídas del archivo de la base) y los mismos checks. El
intento queda como el de `rollback` (`rollback-attempts/<epoch>-auto/`, o `rollback/` si movió algo, con `auto`), firmado
por el mensaje que la habilitó; `result` dice `rollback: OK · automática (backend caído) · …`. Un deploy que falló sin
reiniciar, o con el backend arriba, no se vuelve atrás solo.

**El aviso.** Al terminar o detenerse, la cadena manda un POST HTTP a la URL que la persona guarda en
`/etc/st-ops/notify-url` (por ejemplo un tema de ntfy). El texto es mínimo y fijo: `Shared Terminal r<N>: <qué pasó>`
(`deploy terminado`, `verify FAIL: decide la persona`, `el backend no volvió; vuelta automática hecha`, `el backend no
volvió; sin vuelta automática (no habilitada): decide la persona`…), sin datos del host. La URL es un secreto (quien la
tiene puede publicar en el tema): llega a curl como su archivo de configuración por un descriptor (`-K /dev/fd/N`),
nunca en un argv, la salida, la auditoría ni el estado de un pedido, y curl corre en silencio (`-s` sin `-S`: ningún
mensaje de error suyo, que puede nombrar el host). `result <id>` muestra `notify: sent (HTTP <código>) …`, `not sent:
curl rc=<n>, HTTP <código>` o `not sent: notify-url rejected (<motivo>)`; sin archivo, `not sent: no notify-url on this
host`. La persona lo instala, una vez y a mano, como el token de GitHub:

```
sudo install -o root -g root -m 0600 /dev/null /etc/st-ops/notify-url
sudoedit /etc/st-ops/notify-url     # una sola línea: la URL http(s) del servicio, sin comillas ni espacios
```

Archivo regular (no un enlace) de root, `0600` o `0400`, una línea, una URL `http(s)://` con caracteres de URL y nada
más; si no, no se manda nada y `result` dice por qué (sin la URL).

### `close`, `kit-update`, `session-image`, `settle` y `cleanup`

Los cinco: `WRITE_VERBS=on`, una identidad con agente, bajo el lock, y la firma del owner con **su** código
(`approval_code_ok` del kit: un `OK` de un acto no aprueba otro). Los que no son de un pedido guardan su registro en
`/var/lib/st-ops/ops/<UTC>-<verbo>/` (`message`, `by`, `out`, `outcome`), donde `message_used` también encuentra su
mensaje; su `OK` vale si no tiene más de `REQUEST_TTL` segundos (el de `cleanup`, si es posterior al plan).

- **`close`** deja `requests/<id>/release-closed/`. Es la única forma de mover el kit después de un deploy: un LOG queda
  atado al commit del kit con que se hizo (`load_run` del kit), y no hay camino para un rollback con otro kit. Una release
  vuelta atrás (`rollback/`) ya cuenta como cerrada.
- **`kit-update`**: sin pedido activo; la última release cuyo deploy corrió, cerrada (si no, `ERROR open` con el pedido
  y su código de cierre); el commit en el primer padre de `main`, con CI verde y descendiente del commit actual del kit.
  git trae `main` del espejo de st-ops al clon (de root y de nadie más, `load_conf`), hace `checkout --detach` y
  comprueba que el kit quedó en ese commit y `ops/` limpio; si no, `ERROR kit` y lo revisa root. No reinstala st-ops ni
  corre los tests del kit.
- **`session-image`**: sin pedido activo (01 y 05 comparan la imagen de sesión de un deploy); el commit de `main` con CI
  verde y, además, la prueba de la imagen: la corrida `push` en `main` de `.github/workflows/session-image.yml` para ese
  commit con «Session image gate» en `success` en **su** suite (la misma regla que `ci.yml`; ese gate es verde si el smoke
  pasó o si sus entradas no cambiaron desde el commit anterior). El kit corre el script del repo de ese commit, con su puerta de pins antes del build y antes de mover la
  etiqueta; nunca borra una imagen. Piso de disco: `SESSION_IMAGE_MIN_FREE_GIB` del `host.conf` del kit.
- **`settle`** reemplaza el `echo … > closed` a mano de root para un paso que murió sin resultado (un reinicio del host,
  una unidad matada): solo si el host prueba que no corre. Escribe `FAIL settled by the owner (message <m>)` en ese paso
  y `requests/<id>/settled/`; nunca reintenta.
- **`cleanup`**: la lista solo puede tener los contenedores de la imagen anterior que dejó `restore-test` (nombre exacto
  `st-restore-test-prev-r<n>-<UTC>`; quitarlos lo comprueba después, y uno que queda es FAIL), las imágenes descartables del kit sin contenedor, sus directorios de
  `/var/tmp`, las copias del árbol (`src`, `src.git`) de cada LOG menos el más nuevo (el LOG en sí nunca), y los
  workspaces con nombre de sesión **sin fila en `sessions`** (se vuelve a comprobar justo antes de borrar cada uno; cada
  línea lleva su último cambio). **Un workspace sin fila no está en ningún backup**: borrarlo es definitivo. El plan dice
  `WORKSPACES_WITH_ROW` y `WORKSPACES_WITHOUT_ROW`, y se niega si la tabla no tiene ninguna fila y hay carpetas de
  sesión (un backend sobre otra base, no huérfanos). Con una unidad `st-kit-*` activa se niega. El control posterior «sesiones ⊆ carpetas» es un FAIL si no se cumple.

### El laboratorio: `lab up|run|down <nombre> [<sha>]` (paso 5 de la propuesta)

Para probar sobre las filas reales de producción lo que una release tiene que probar antes de su deploy —la migración,
la vuelta a la imagen anterior sobre el esquema nuevo y la restauración—, en el mismo host y sin tocar producción. No
llega a GitHub ni ensaya `propose`/`approve`: esa primera prueba completa es en producción (decisión de la persona). Los
tres verbos: `WRITE_VERBS=on`, una identidad que no sea `read`, bajo el lock de st-ops y **sin OK de la persona** (no
escriben nada de producción). Llaman a `bin/lab.sh` del kit ([`ops/kit/README.md`](../kit/README.md)).

| Verbo | Qué hace |
| --- | --- |
| `lab up <nombre>` | se niega con un pedido de producción activo o con otro laboratorio abierto. Registra `labs/<nombre>/` y el kit restaura el backup más nuevo del host en `/var/tmp/stlab-<nombre>/` (0700) y levanta un backend de la imagen que corre sobre esa copia |
| `lab run <nombre> <sha40>` | el commit en el primer padre de `main` con CI verde (como `kit-update`), el laboratorio abierto y ningún pedido activo. El kit vuelve a medir el disco, hace el backup del laboratorio con su backend, construye la imagen del commit y la arranca sobre la copia (migra), comprueba ledger, integridad, claves foráneas y `acp:invariants`, arranca la imagen anterior sobre el esquema nuevo (la misma comprobación que el último paso de `restore-test`) y restaura el backup con `--force` (cada tabla con sus filas). Repetible |
| `lab down <nombre>` | el kit borra exactamente lo que tiene el nombre y la etiqueta del laboratorio, también después de un `up` o un `run` que fallaron; con OK, el registro pasa a `labs-closed/` |

- **Uno a la vez y nunca junto a producción.** Mientras haya un laboratorio registrado, `propose` y `step` se niegan con
  `ERROR lab: lab <nombre> · open since <UTC> (<h> h) · <tamaño> … is open: close it first (lab down <nombre>)`: un
  laboratorio en este host ya hizo fallar una verificación de producción. `status` muestra la línea `lab:` (el abierto,
  su antigüedad y lo que ocupa, o `none`).
- **Solo toca lo suyo.** Todo lo que crea se llama `stlab-<nombre>…` y lleva la etiqueta `st-ops.lab=<nombre>`: el
  directorio, los contenedores `stlab-<nombre>-app` y `stlab-<nombre>-tool`, las imágenes `stlab-<nombre>:<12 hex>`.
  Sin red ni volúmenes propios (`--network none`: su backend arranca con la base real y sus tokens, y no puede llamar a
  GitHub ni mandar avisos). Nunca un nombre que empiece con `st-`: así reconocen las sesiones el kit y el backend.
  `lab down` deja, y da FAIL, todo lo que tenga una marca sin la otra.
- **Disco**: `LAB_MIN_FREE_GIB` del `host.conf` del kit, medido en `up` antes de escribir y en `run` antes de su
  backup (que duplica los workspaces); si no alcanza, FAIL sin escribir.
- Cada corrida queda en `labs/<nombre>/<UTC>-<verbo>/` (`by`, `out`, `outcome`, `at`); `down` con FAIL deja el
  laboratorio abierto.

### `release-data`: los datos de la release, sin pedírselos a nadie

`ssh st-ops release-data` (sin argumentos; corre también con `WRITE_VERBS=off`) imprime un bloque que se pega
tal cual en `rNN.conf`: primero las claves de los datos de la release (las de r30/r31.conf: `FROM`, `FROM_IMAGE`,
`P_DIST_FILE`, `P_DIST_LINES`, `P_DIST_SHA256`, `LEDGER_VERSION`, `PINS_GATE`, `PINS_PROTECTION`, `PINS_EXCEPTED`,
`PINS_STALE`, `PINS_EXCEPTIONS_SHA256`, en ese orden), después el resto como comentarios (`# KIT_HEAD=…`,
`# LOCAL_BACKUPS=…`), que son para el operador y ningún parser de datos lee. Un dato que no se pudo leer sale
`CLAVE=unknown` (o `# CLAVE=unknown`) con el motivo en stderr (`release-data: CLAVE: …`), y cualquiera de los dos
grupos deja el verbo en exit 1; nunca se completa ni se adivina. Cada método es el del kit (respuesta de quien lo mantiene en [#896](https://github.com/gatof81/shared-terminal/issues/896#issuecomment-7424272282)), con menos permiso donde
da lo mismo.

Del `host.conf` del kit (`/etc/st-deploy-kit/host.conf`, nunca uno dentro del árbol) se leen `ST_DIR` y `APP_CONTAINER`, como `st-ops.conf`:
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

1. `git -C <kit> rev-parse HEAD` == `kit-head` del pedido (`<kit>` = `KIT_CLONE/ops/kit`).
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
kit-ci:
  ci: run <id> of .github/workflows/ci.yml: completed/success   (el CI del commit del kit)
  ci: ok <cada check requerido> (completed/success)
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
   los tres dieron OK, `step <id> deploy <msg>` — y termina el turno: el deploy reinicia el backend. Antes del deploy,
   `restore-test <id>`: obligatorio si la release migra (sin su OK, `deploy` se niega), opcional si no; si deja la evidencia, la persona puede habilitar la vuelta automática con su propio
   `OK rNN-<sha7>-auto-rollback` y el operador corre `auto-rollback <id> <msg>`. `step deploy`
   deja corriendo la cadena (`chain`): cuando 04 termina OK, `verify` y después `acceptance` corren solos, sin otro
   mensaje del owner y aunque el reinicio corte el turno del operador. Si la release trae una migración, en la
   respuesta incluye la línea `PASS migration step` de `<LOG>/migrate-check.txt` y las tablas del backup. Plazo:
   `APPROVAL_TTL` (24 h) desde el `approve`.
4. **Informar** (el operador, en su próximo mensaje, o cuando el owner pregunte; la persona ya recibió el aviso externo
   de la cadena): `result <id>` muestra deploy, verify, acceptance y las líneas `chain:` y `notify:`; con `chain: done` el pedido queda `closed done`. Si la cadena paró
   (`chain: stopped: …`), el operador informa con la salida (`result <id> verify`, `result <id> acceptance`) y no
   repite nada sin que el owner lo decida; `verify` y `step acceptance` a mano siguen existiendo para ese caso.
   La línea `chain:` lleva la hora en que la cadena la escribió (`· at …`); tras un stop, los pasos corridos a mano
   después aparecen con su resultado actual (`· later by hand: verify OK, acceptance OK`), sin reescribir el stop.

**BUSY** no cambió nada: se repite el mismo paso, con a lo sumo **3 intentos por paso** (contando todos los
mensajes) y 5 minutos entre intentos; después el operador se detiene e informa (por ejemplo durante la ventana
del backup nocturno, `<backup-window>`). El gate del deploy corre dentro de la unidad desacoplada, así que su BUSY
aparece recién en `result` (paso 4, `chain: stopped: deploy BUSY`): el operador relanza `step <id> deploy <msg del
mensaje actual>`, que arranca otra cadena, y termina el turno. **FAIL** cierra el camino: el operador no sigue e informa con la
salida. **Si el operador se interrumpe** a mitad de un mensaje, no se reenvía ese mensaje: se le pide `result <id>`
en uno nuevo y se sigue desde el paso que falte (el despachador no deja repetir uno ya corrido). **Un `verify` en FAIL** tiene tres salidas y decide el owner: repetir `verify` (falla
transitoria), rollback (`rollback <id> <mensaje>` con su propio `OK r<NN>-<sha7>-rollback`) o aceptarlo (abajo). **Un pedido que
quedó a medias** (por ejemplo deployado y con un verify que falló por un error del kit, ya juzgado por el owner) se
cierra con `cancel <id>`: no deshace nada y deja proponer el siguiente.

### Aceptar un `verify` en FAIL (7P·2, #1246)

Solo si **todo** lo que falló está en una lista cerrada que el kit versiona junto a 05, y lo decide el código, no el
motivo: el motivo explica, no habilita. Fuera de eso quedan repetir `verify`, rollback o un release nuevo.

```
operador: result <id> verify                         → lee la salida
operador: accept-request <id> <bug> < motivo.txt     → código; le escribe al owner las líneas en FAIL, el motivo,
                                                        el bug, el código y que el backup previo queda solo en el NAS
owner:    en Chat, al operador, solo: OK r45-0a1b2c3-verify-fail-3f9a1c2d9e01-bug901
operador: accept <id> <mensaje del owner> ; step <id> acceptance ; result <id>
```

- **El código** ata release y commit (como el de `approve`) y 12 hex de sha256(`sha256 de verify.out`, bug, `sha256
  del motivo`): si cambia la salida, el motivo o el bug, cambia el código. `verify-fail` y el bug quedan a la vista:
  no se confunde con una aprobación de deploy (`owner-approval.sh` del kit admite esta forma larga).
- **La clasificación** (`classify_verify`, en `accept-request` y otra vez en `accept`): la última línea es
  `RESULT 05-verify FAIL rc=<n>` con `n` = el código registrado; hay al menos una línea `FAIL[<id>@<marca>]`; toda
  línea de falla lleva id y ese id está en la lista (es línea de falla toda línea anterior a `RESULT` que contenga
  `FAIL` en cualquier lugar, como `  WS: FAIL` o `12:00 FAIL: …`, y una `ok[…]` con `FAIL` en el valor se rechaza); cada respaldo (`requires`) de cada falla está como
  `ok[<id>@<marca>]` en esa misma salida; cada id aparece exactamente una vez; toda línea con forma de id lleva la
  marca de esa corrida; la línea de cierre de 05, `ok[verify-fail-count@<marca>]` (las líneas FAIL que `chk`
  imprimió contra las veces que se marcó FAIL, `chk_tally`, #1442), está en `ok`. Se rechaza (`ERROR not-acceptable: <id o motivo>: <línea>`, exit 2, sin tocar nada) una falla
  sin id, un id fuera de la lista, una falla no aceptable entre varias, un `STOP:`, ninguna línea de falla, un
  respaldo ausente o en FAIL, un id repetido, otra marca o ninguna, un `verify` corrido antes de la marca, y la lista
  ausente, que no sea un archivo, con una línea mal formada (también un comentario no ASCII o un CRLF), un id
  repetido o un respaldo que también es entrada. La línea de cierre ausente o en FAIL (una falla que no dejó línea
  o que se marcó a mano) es rechazo, y una lista que nombra `verify-fail-count` como entrada es inválida: nunca es
  aceptable.
- **La marca de la corrida**: `verify` (a mano o en la cadena) sortea 32 hex por corrida, los pasa al kit como
  `ST_CHECK_MARK` y los guarda en `steps/verify.mark`. `chk <etiqueta> <obtenido> <esperado> <id>`
  (`ops/lib/checks.sh`) los imprime dentro del id y en ningún otro lado, y con id reemplaza todo byte de control de
  la etiqueta y los valores por `?`: un valor (una línea de log, el nombre de un contenedor) no puede empezar una
  línea propia con forma de `ok[<id>@<marca>]`. Los demás pasos reciben `ST_CHECK_MARK` vacío.
- **La lista** es `ops/kit/bin/verify-acceptable.txt` del clon **en el commit del pedido** (`kit-head`, leída con
  `git cat-file` desde la raíz del clon; el árbol de trabajo no cuenta y nunca se ejecuta): una línea por comprobación aceptable,
  `<id> requires=<id>[,<id>…]`; ids `[a-z0-9][a-z0-9._-]{0,63}`; se admiten líneas vacías y comentarios `#` ASCII.
  Vacía (solo comentarios) no acepta nada. Qué puede entrar: #1246, agregado de clases aceptables (c.7924288794 y
  su corrección c.7924469737).
- **Congelado**: después de `accept`, `verify` se rechaza (`ERROR closed: aceptado por la persona: vale el resultado
  registrado: FAIL rc=<n>`), y `chain` no lo repite: solo corre `acceptance`. `steps/verify` y `steps/verify.out`
  no cambian nunca.
- **Dónde se ve**: `result` (`accepted: verify FAIL rc=<n> · firmado por la persona (mensaje <m>) · <UTC> · bug
  #<N>`), `result <id> accept` (el registro: código, ids aceptados y sus respaldos, líneas en FAIL, motivo, quién y
  cuándo pidió y firmó, la nota del backup), `status` (`last-request: <id> closed accepted-with-failure verify (bug
  #<N>)`), `release-data` (lo toma como origen de FROM y `P_DIST` con las mismas pruebas, y agrega
  `# FROM_ACCEPTED=<id> verify-fail bug=<N>`) y el `propose` siguiente (`from-accepted: <id> verify FAIL, bug #<N>`
  en el texto que el owner aprueba, solo si su `FROM` es el `TARGET` del pedido aceptado).
- Con `acceptance` FAIL el pedido cierra `closed failed acceptance`; con `cancel` o la aprobación vencida, como
  siempre. El registro `accepted/` se conserva y `release-data` no cuenta esos pedidos: ese `acceptance` FAIL ya no se
  puede aceptar (la aceptación de abajo pide `verify` OK).

**Lo que trae el kit para esto** (ya en `main`; en el host, con su revisión y el OK de la persona, aparte de
reinstalar st-ops: un kit instalado sin la lista no acepta nada):
1. `bin/verify-acceptable.txt` con la entrada inicial: `runner-log requires=runner-hash` (la línea informativa del
   log del runner, respaldada por «runner del host = paquete de la imagen»; dos comprobaciones separadas de 05).
2. En `05-verify.sh`, el id como cuarto argumento de `chk`: lo lleva cada comprobación de 05 (#1442; la lista fija
   de ids está en `ops/kit/tests/verify.test.sh`), con el `ops/lib/checks.sh` de este repo.
3. `owner-approval.sh` admite esas formas del código y nada más (`approval_code_ok`, `ops/kit/lib/common.sh`):
   `r<NN>-<7 hex>`, `r<NN>-<7 hex>-verify-fail-<12 hex>-bug<N>` y (#1788) `r<NN>-<7 hex>-acceptance-fail-<12 hex>-bug<N>`.
4. `ops/kit/tests/acceptable.test.sh`: cada id de la lista aparece exactamente una vez en 05 (como cuarto argumento
   de `chk`); cada respaldo existe; ids únicos; ningún respaldo es también entrada; la lista completa comparada
   contra una copia fija en el test (agregar una entrada obliga a tocar el test); `owner-approval.sh` admite las
   formas del código y rechaza cualquier otra. Que `verify-fail-count` nunca esté en la lista lo comprueba
   `verify.test.sh`.

### Aceptar un `acceptance` en FAIL (#1788)

Para quedarse en una release cuyo 06 falló con `deploy` y `verify` OK (el caso de R53): sin eso `release-data` no la
reconoce como lo desplegado y da `FROM` unknown. Los mismos dos verbos, sobre el pedido ya cerrado `failed acceptance`:

```
operador: result <id> acceptance                     → lee la salida de 06
operador: accept-request <id> <bug> < motivo.txt     → código; le escribe al owner las líneas con FAIL, el motivo y el bug
owner:    en Chat, al operador, solo: OK r53-0a1b2c3-acceptance-fail-3f9a1c2d9e01-bug1787
operador: accept <id> <mensaje del owner> ; result <id> ; release-data
```

- **Solo** con `deploy` OK, `verify` OK y `acceptance` en `FAIL rc=<n>` tal como lo imprimió 06 (su salida termina en
  `RESULT 06-acp-acceptance FAIL rc=<n>`): un paso que la persona cerró con `settle` (nunca se supo su resultado) no
  cuenta. Se rechaza sin tocar nada un pedido cancelado, con rollback, con un paso en `RUNNING`, con `deploy` o
  `verify` que no dieron OK (también uno con un `verify` FAIL aceptado: `already accepted`), sin bug o sin motivo.
- **El código** es el de arriba con `acceptance-fail`: release, commit y 12 hex de sha256(`sha256 de acceptance.out`,
  bug, `sha256 del motivo`). Se firma toda la salida de 06 (06 no marca ids: no hay lista).
- **No corre nada**: ni 06 ni el kit. Por eso no se exige que la aprobación del deploy siga vigente ni que el kit esté
  en el commit del pedido (las dos cosas existen para que un paso corra con lo aprobado; el kit suele haberse movido
  con `kit-update` antes del release siguiente). La firma sí pasa por el `owner-approval.sh` del kit instalado: un kit
  anterior a #1788 no admite esta forma del código (`kit-update` primero, que pide la release anterior cerrada).
- **El cierre no se reescribe**: `closed` sigue diciendo `failed acceptance` (lo que hizo 06) y el estado se lee con el
  registro encima: `closed accepted-with-failure acceptance`, nunca `done` ni `acceptance OK` en `result`, `status` ni
  `request-text`. `steps/` no cambia.
- **Dónde se ve**: `result` (`accepted: acceptance FAIL rc=<n> · firmado por la persona (mensaje <m>) · <UTC> · bug
  #<N>`), `result <id> accept` (`step: acceptance`, código, líneas, motivo, quién y cuándo), `status`
  (`last-request: <id> closed accepted-with-failure acceptance (bug #<N>)`), `release-data` (lo toma como origen con
  las mismas pruebas: `HEAD` del checkout = `TARGET` del pedido y dist en ejecución = el del LOG; agrega
  `# FROM_ACCEPTED=<id> acceptance-fail bug=<N>`) y el `propose` siguiente (`from-accepted: <id> acceptance FAIL, bug
  #<N>`, solo si su `FROM` es el `TARGET` de ese pedido).

## Instalación (owner, como root, en dos etapas)

1. **Solo lectura.** Desde un checkout revisado de `main`: `sudo bash ops/st-ops/install.sh`. En
   `/etc/st-ops/st-ops.conf`, `KIT_CLONE=<ruta absoluta del clon de root>` (sin valor por defecto: es de este host;
   sin ella, o con una ruta relativa o con `.`/`..`, todo verbo responde `ERROR conf` e `install.sh` lo avisa). El
   clon, su `.git`, `ops` y `ops/kit` tienen que ser directorios (no enlaces) de root sin escritura de grupo ni otros:
   si no, `ERROR conf` antes de cualquier `git` sobre el clon (`.git/config` no lo cubren ni `kit-head` ni el control
   de árbol limpio del kit, y el kit corre `git` como root). Un laboratorio usa su propia copia de `st-ops-root` con
   las rutas fijas cambiadas (`ST_OPS_ETC`, `ST_OPS_STATE`, `ST_OPS_LIB`, `ST_OPS_KIT_ETC`).
   El `host.conf` del kit va en `/etc/st-deploy-kit/host.conf` (`ops/kit/README.md`). No concede nada:
   `authorized_keys` e `identities` quedan vacíos (y nunca se sobrescriben), y `st-ops.conf` nace con
   `WRITE_VERBS=off`: solo `help`, `status`, `propose`, `request-text`, `preflight`, `verify`, `result`, `cancel` y los de lectura (`release-data`, `diag`, `nightly-status`, `rollback-check`); `approve`, `step`, `accept-request`, `accept`, `chain`, `rollback`, `restore-test`, `auto-rollback`, `lab`, `close`, `kit-update`,
   `session-image`, `settle`, `cleanup-plan` y `cleanup` se niegan.
   El owner añade la clave pública del operador (generada dentro de su sesión; la privada no sale):
   - `/etc/st-ops/authorized_keys`: `restrict,from="<sessions-subnet>" ssh-ed25519 AAAA… st-ops@<operador>`
   - `/etc/st-ops/identities`: `<operador> SHA256:… <operador>`
   - una identidad que solo lee (valida, no opera): `<nombre> SHA256:… read`
2. **Escritura**, tras probar la etapa 1: `WRITE_VERBS=on` en `/etc/st-ops/st-ops.conf`. La identidad del operador
   tiene que nombrar su agente (`<operador> SHA256:… <operador>`): la aprobación es un mensaje del owner a ESE agente. El kit
   instalado tiene que traer `bin/owner-approval.sh`.

**Antes de `release_rules` (#1742):** este st-ops valida los datos de `propose` con `release_rules` del kit en `kit-head`.
El orden es `kit-update` y después reinstalar st-ops. Al revés, `propose` se niega (`ERROR data: the kit at kit-head
predates release_rules: kit-update first`) hasta el `kit-update`.

**Desde el kit privado (antes de 7P·1, fuera de este repo):** reinstalar con `install.sh` y agregar `KIT_CLONE` a
`st-ops.conf`; el `host.conf` pasa a `/etc/st-deploy-kit/`. Un pedido abierto con el kit viejo no pasa la comprobación
de `kit-head`: se cierra con `cancel` y se propone de nuevo.

**Desde la firma (antes del 2026-11-23):** reinstalar con `install.sh` (no toca `st-ops.conf` ni las claves; avisa
que `allowed_signers` ya no se usa, y se puede borrar). En `/etc/st-ops/st-ops.conf`: renombrar `SIGNED_VERBS` a
`WRITE_VERBS` (st-ops rechaza la clave vieja) y subir `REQUEST_TTL` y `APPROVAL_TTL` a `86400`. Un pedido propuesto antes no tiene `created-epoch` ni código: se
cierra con `cancel` y se propone de nuevo.

**Revocación**: borrar la línea de `authorized_keys` (efecto en el siguiente login); `WRITE_VERBS=off` (corta
`approve`/`step` al instante); o `sudo bash ops/st-ops/uninstall.sh` (quita todo acceso, conserva `/var/lib/st-ops`).

## Emergencia: lo que la persona corre en el host (paso 5 de la propuesta)

Cuando Shared Terminal no responde no hay backend, agentes ni chat: la persona entra por SSH al host y corre
`st-ops-emergency`, un programa aparte que `install.sh` deja en `/usr/local/lib/st-ops/` junto a st-ops. No es un verbo
de la cuenta `st-ops` ni usa una clave: lo corre la persona con `sudo`, por **su propia línea de sudoers**, que ni
`install.sh` ni este repo escriben. Una sola palabra, de cuatro, y nada más: ningún comando libre ni ruta del que lo
llama (otra cosa es `ERROR usage`, sin efecto y con su línea de auditoría). Las rutas son las fijas de `st-ops-root`.

```
sudo /usr/local/lib/st-ops/st-ops-emergency estado
```

| Orden | Qué hace | Confirmación |
| --- | --- | --- |
| `estado` | el contenedor del `app` y su imagen, si `/health` responde (exit 1 si no), el último pedido, si `volver` es posible y a qué imagen, el último backup verificado que sigue en el host, el último publicado en el NAS (`NIGHTLY_STATUS`), y el disco. No cambia nada | no |
| `reiniciar` | `docker restart -t 30` del contenedor del `app` (`APP_CONTAINER` del `host.conf` del kit), nada más, y espera su `/health` hasta 120 s | no |
| `volver` | el `bin/rollback.sh <LOG>` del kit de la release más nueva que st-ops desplegó y que no volvió ni se cerró: el mismo rollback que el verbo `rollback`, con sus mismas comprobaciones antes (ningún otro pedido activo, ningún paso `RUNNING`, el kit en el `kit-head` del pedido) y sus mismas puertas (con el backend caído, leídas del archivo de la base). Queda como el `rollback/` del pedido, con `emergency` y `by=emergency:<usuario>`; `result <id>` dice `rollback: OK · por la persona en el host …`. No migra ni restaura datos, y no agrega ni quita puertas. Si la release se cerró, ya volvió o el kit se movió, se niega con el motivo y remite a `restaurar` | escribir el código `r<N>-<sha7>-rollback` que muestra |
| `restaurar` | el backup verificado más nuevo que sigue en el host — el último que el backup nocturno publicó en el NAS (su `status.json`) o el previo a un deploy que verificó 02 (`backup-verified` en su LOG) — y los pasos exactos de [docs/DEPLOYMENT.md → Backup & restore](../../docs/DEPLOYMENT.md#backup--restore-240): `compose stop app`, `compose run --rm --no-deps app npm run restore -- <backup> --force`, `compose up -d app`. Los corre así, en ese orden, y se detiene en el primero que falla; el restore del backend comprueba todo (manifiesto, integridad, esquema, clave) antes de escribir. Antes de pedir el nombre dice qué se pierde (todo lo escrito después del backup, con su fecha) y que mientras dura el backend está detenido (las sesiones y los agentes no responden). Reemplaza la base entera; la anterior queda al lado (`db.sqlite.replaced-<fecha>`). Sin un backup verificado en el host no improvisa: imprime el paso de la hoja para traerlo del NAS (abajo) y no hace nada | escribir `restaurar <nombre del backup>` |

- `reiniciar`, `volver` y `restaurar` toman el lock de st-ops y se niegan (`ERROR busy`, sin tocar nada) si otra
  operación lo tiene (un paso, un verbo, la cadena), si hay una unidad de deploy activa (`st-kit-*`, `st-ops-chain-*`;
  sin poder leerlo, también) o si un paso de un pedido sigue `RUNNING`.
- La confirmación se escribe en la terminal: sin TTY (desde un pipe, un script) se niegan; un texto distinto no toca nada.
- Cada uno queda en `journalctl -t st-ops` (`ident=emergency:<usuario> verb=emergency-<orden>`); `reiniciar` y
  `restaurar` dejan además su registro en `/var/lib/st-ops/ops/<UTC>-emergency-<orden>/` (`by`, `out`, `outcome`, `at`).
- Lee el `host.conf` del kit (`ST_DIR`, `APP_CONTAINER`, `COMPOSE_PROJECT`, `APP_SERVICE`) y `st-ops.conf`, como los
  verbos; no lee `.env` ni el `Env` de un contenedor.

**La línea de sudo** no la instala nada de este repo: es un cambio de permisos de producción y va en el pedido único a
Claude A (paso 6), con la aprobación de la persona. Es esta, una sola vez (`<usuario>` es su usuario del host; sin `NOPASSWD`, sudo
le pide su contraseña: quien solo tenga su clave SSH no la corre):

```
sudo visudo -f /etc/sudoers.d/st-ops-emergency
```
```
<usuario> ALL=(root) /usr/local/lib/st-ops/st-ops-emergency estado, /usr/local/lib/st-ops/st-ops-emergency reiniciar, /usr/local/lib/st-ops/st-ops-emergency volver, /usr/local/lib/st-ops/st-ops-emergency restaurar
```

Cada orden con su palabra: sudo no deja pasar otra. `uninstall.sh` borra el programa (`/usr/local/lib/st-ops`); la
línea de sudo queda hasta que la persona la quite.

### La hoja de emergencia (texto genérico)

La versión con los datos reales del host (su nombre, el usuario, desde qué equipo se entra, dónde está el NAS) la
guarda la persona fuera de Shared Terminal y no va a este repo. Su forma:

1. **Entrar al host**: `ssh <usuario>@<host>` desde el equipo de siempre. No hace falta la web de Shared Terminal ni
   ningún agente.
2. **Mirar**: `sudo /usr/local/lib/st-ops/st-ops-emergency estado`. Si el backend responde, no hay emergencia del
   backend: lo demás se pide por Chat.
3. **El backend no responde y no hubo deploy**: `… reiniciar`. Si a los dos minutos sigue sin responder, el paso 4 (si `estado` ofrece volver) o el 5.
4. **No responde después de un deploy** (`estado` dice `volver: posible …`): `… volver`, y escribir el código que
   muestra. Vuelve el código a la imagen anterior; los datos quedan como están.
5. **Los datos están mal** (o `volver` no está disponible y reiniciar no alcanzó): `… restaurar`. Muestra el backup,
   su fecha y qué se pierde; se confirma escribiendo `restaurar <nombre>`.
6. **Traer un backup del NAS** (cuando `restaurar` dice que no hay uno en el host): copiar del NAS a
   `<WORKSPACE_ROOT>/.backups/<nombre>/` del host el backup que `estado` muestra como «NAS: último publicado <nombre>»
   (publicado: tiene su `<nombre>.COMPLETE`), con el mismo nombre, y volver al paso 5. `restaurar` lo reconoce por ese
   nombre; un backup con otro nombre no cuenta como verificado.
7. Después, contarlo por Chat: qué orden se corrió y qué dijo (queda en `journalctl -t st-ops`).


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
| verify | `05-verify.sh <LOG>`, con `ST_CHECK_MARK=<32 hex>` en el entorno | línea `RESULT`; `ok[<id>@<marca>]`/`FAIL[<id>@<marca>]` en las comprobaciones de `bin/verify-acceptable.txt` y sus respaldos |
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

### Pausa de claims (#513): la usa 04

El backend tiene una pausa de claims para los deploys (spec v2 §7.3): mientras dura, ningún claim de ningún agente
toma nada; lo que corre termina; lo que espera queda `pending`, sin cancelarse. Vence sola a los 30 min de la última
orden (tope fijo) y un backend que arranca la borra: el nuevo arranca sin ella. **04 la ordena** justo antes de su
primera puerta y la renueva antes de la del reinicio; con la pausa confirmada por el backend, la puerta pasa de «nada
pendiente» a «nada corriendo»: un `pending` se lista y no se espera (lo toma el backend nuevo), y un `running` o un
`uncertain` sin revisar siguen ocupando. 04 espera hasta `CLAIM_DRAIN_SECONDS` (del `host.conf` del kit; sin ella,
una sola vez) a que terminen, renovando la pausa cada 10 s, y si no, BUSY. Un 04 que termina sin reiniciar la levanta.
01 no la ordena (no cambia nada) pero ya lista los `pending` sin esperarlos, porque 04 la va a ordenar. Si el backend
no la confirma, los `pending` se esperan como antes. `rollback.sh` no la usa.

Cómo la ordena el kit (`claims_pause`, `ops/kit/lib/common.sh`): el mismo `docker exec` fijo que ya usa `release-data`
contra `APP_CONTAINER`, sin red ni cookie, una línea de salida:

```
docker exec <APP_CONTAINER> node dist/claimPauseCli.js pause    # CLAIM_PAUSE=on until=<ISO> by=kit (renueva 30 min)
docker exec <APP_CONTAINER> node dist/claimPauseCli.js status   # CLAIM_PAUSE=on … | CLAIM_PAUSE=off
docker exec <APP_CONTAINER> node dist/claimPauseCli.js resume   # CLAIM_PAUSE=off
```

La orden es un archivo en el `/tmp` del contenedor del backend (`/tmp/st-claim-pause.json`; nunca un volumen ni la
base) que el backend lee en cada claim. Solo cuenta la respuesta exacta `CLAIM_PAUSE=on until=… by=kit`. Una persona
admin la ve y la levanta desde `/api/admin/claims/pause|resume` (`claimPause` en `/admin/stats`).

## Límites conocidos

- **El mensaje del owner es el único control que el operador no puede producir.** El operador escribe el código,
  puede mergearlo (actúa en GitHub como el owner) y redacta los datos y el resumen que el owner lee; el kit corre como
  root. Lo que el owner aprueba es el código `rNN-<sha7>`: release y commit exactos de `main` con CI verde. Quien
  tenga el login del owner (o root en el host) puede aprobar: con un solo usuario, es el mismo límite que antes tenía
  la clave de firma en su máquina.
- Un pedido se aprueba antes de `expires` y sus pasos que escriben corren dentro de `approval-valid-for` desde la
  aprobación (`APPROVAL_TTL`); el rollback no vence con ella (lo aprueba su propio código). Un paso que murió sin
  registrar su resultado (`RUNNING`) bloquea nuevos pedidos (y el rollback) aunque la aprobación venza, hasta que se
  cierre con `settle <id> <mensaje>` (el `OK …-settle` del owner, solo si el host prueba que no corre) o root lo cierre a
  mano: st-ops nunca reintenta un resultado incierto.
- Un corte de SSH no mata un paso: `st-ops-root` ignora SIGHUP y el kit lo hereda **ignorado** (una señal ignorada
  al entrar a bash no se puede re-atrapar, así que el `trap … HUP` del kit no actúa); la salida sigue en
  `requests/<id>/steps/<paso>.out`. Un reinicio del host sí lo mata: queda `RUNNING`.
- El kit hereda `LC_ALL=C` y el `PATH` fijo de `st-ops-root`.
- La integridad del kit (`ops/kit` y `ops/lib` tal como el commit, sin datos del host) la verifica cada script del kit; st-ops solo ata el commit.
- `propose` valida los datos solos con el parser del kit (claves, tipos, cardinalidad y las reglas entre claves que no
  necesitan `host.conf`, como `st-test-agent` en `ACP_RUNTIME`). Lo que depende del host (los runtimes instalados, los
  sha256 contra los archivos, `host.conf`) lo comprueba `preflight` (01).
- `from="<sessions-subnet>"` admite cualquier contenedor de `sessions-net`: identifica la clave, no la IP.
- El filtro de `diag` reconoce secretos por su forma, no por su valor (st-ops no lee `.env` ni el `Env` de un
  contenedor): un secreto corto, sin un nombre de clave al lado y sin forma de token puede pasar. Por eso los temas son
  una lista cerrada y ninguno lee la configuración del host.
- `rollback-check` corre el kit como root, como cualquier paso: deja en el LOG del pedido las lecturas de la puerta del
  Manager (`manager-gate/`), que el rollback real vuelve a escribir.
- Con el backend caído, las lecturas de la base detenida corren junto a un backend que puede estar reiniciándose
  (`restart: unless-stopped`): las hace seguras el locking de SQLite, como a cualquier segundo lector, y no la
  ausencia de otro proceso.

## Tests

`bash ops/st-ops/test/run.sh` — sin root, sin Docker, sin red: repos git reales, un kit falso (repo git con scripts
que imprimen `RESULT … rc=`; su `message-info.sh` y su `owner-approval.sh` responden desde archivos del test), API de
GitHub simulada. Cubre: dispatcher (metacaracteres, palabras, login sin clave), identidad desconocida, verbo y
palabras inválidas, `KIT_CLONE` (ausente, relativa, con `.` o `..`, sin clon; el clon, `.git`, `ops` u `ops/kit` con escritura de grupo u otros o como enlace; `st-ops-root` sin ruta del kit y con el
mismo directorio de datos que el kit; los pasos reciben `ST_KIT_ETC`), `propose` (fuera de main, no descendiente, CI
rojo, check falsificado de otra suite, `kit-head` fuera de `main`, en una rama mergeada pero no en el primer padre o
con CI rojo, datos
sin/duplicado TARGET, bytes de control, tamaño, código de aprobación), etapa 1, la aprobación (mensaje de un agente,
a otro agente, una respuesta, sin `OK <código>`, anterior al pedido, de otro dueño, agente borrado, rc ≠ 0, salida
alterada, identidad sin agente o de otro agente, mensaje ya usado por otro pedido, pedido vencido o anterior a la
aprobación por chat), orden y un solo uso, datos y kit cambiados después de aprobar (copia propia y la congelada en
el LOG), `--exclude-message` (ajeno, de otro agente, identidad sin agente, paso que no lo admite), 07 inalcanzable,
código de salida del kit, cierre por fallo (también desacoplado y sin línea `RESULT`), `cancel` después de pasos
que escriben y su rechazo con un paso `RUNNING`, `verify` sobre un pedido cerrado o cancelado, la clave vieja `SIGNED_VERBS` rechazada, e `install.sh` que no concede nada.
La aceptación de un `verify` en FAIL: la clasificación contra listas commiteadas en el kit falso (una y dos fallas
aceptables; respaldo en FAIL o ausente; falla sin id, fuera de la lista o mezclada con una aceptable; `STOP`; sin
líneas de falla; última línea o rc distintos del registrado; sin marca, con otra marca o sin ella; línea falsificada
junto a la real; id repetido; lista ausente, directorio, en la raíz del clon y no en `ops/kit`, línea mal formada, CRLF, comentario no ASCII, id repetido,
respaldo que es entrada, vacía; una entrada solo en el árbol de trabajo) y los verbos de punta a punta con el `chk`
real en 05: la marca llega y un valor con salto de línea queda en su línea; rechazos sin rastro (etapa 1, identidad
sin agente, bug, motivo ausente, corto, largo, con bytes de control o no ASCII; sin verify, verify OK; el mismo motivo
con una falla no aceptable); el código; la firma (de un agente, a otro agente, sin `OK <código>`, anterior a la
solicitud, el mensaje que aprobó el deploy, otra identidad, kit movido, salida cambiada, solicitud descartada por un
`verify` nuevo); `accept` sin tocar `steps/`; congelado (verify, accept-request y accept rechazados, `chain` solo corre
06); `closed accepted-with-failure verify` y nunca `done` ni `verify OK` en `result`, `status` y `request-text`;
`release-data` con `FROM_ACCEPTED` (y no tras `acceptance` FAIL); `from-accepted` en el `propose` siguiente; un mensaje
de una aceptación no aprueba otro pedido; `acceptance` FAIL y `cancel` después de `accept` conservan el registro.
La aceptación de un `acceptance` FAIL (#1788) sobre un pedido cerrado por la cadena: rechazos sin rastro (sin bug, sin
motivo, sin agente, etapa 1, un `settle`, una salida que no termina en el `RESULT` de 06, `verify` no OK, `deploy`
FAIL, un `verify` FAIL ya aceptado); con la aprobación vencida y el kit movido, sin correr el kit; el código
`acceptance-fail`; la firma (de un agente, sin `OK <código>`, anterior, el mensaje del deploy, salida cambiada);
`closed` y `steps/` intactos; `closed accepted-with-failure acceptance` en `result`, `status` y `request-text`;
`last_done_request`, `release-data` (`FROM`, `P_DIST`, `FROM_ACCEPTED … acceptance-fail`) y `from-accepted` en el
`propose` siguiente.
El token con un curl simulado: sin archivo (sin cabecera), con archivo (cabecera, fuera del argv, de la salida y de
`set -x`), permisos abiertos, dos líneas o enlace (rechazo sin llamar a curl), token rechazado (un solo intento) y
cuota pública agotada. `release-data` con un host simulado (docker falso, `/proc`, `host.conf`, checkout de git, base con la última
migración solo en el WAL; el script del ledger corre de verdad con `node:sqlite` si la máquina lo tiene): el bloque
completo, que no escribe nada (estado, host, LOGs, etc y kit idénticos; ni `-shm` junto a la base; solo el `inspect`
y los tres exec; nunca el `Env`), que el script del ledger es de solo lectura, `PINS_STALE=none`, el dist `yes`/`no`,
y cada dato ilegible ⇒ `unknown` con motivo y exit 1 (excepciones, checkout adelante
del último pedido o escribible por otros, dist ilegible, ledger con huecos o ilegible, gate roto, app detenida, sin
`host.conf` en el directorio de datos del kit (uno dentro del árbol no cuenta) o con un valor que no es simple, token rechazado o mal instalado).
Los verbos de lectura: identidades `read` (con y sin agente) rechazadas en cada verbo que no es de lectura, sin pedido
ni kit corrido y con auditoría; líneas de `identities` con palabras de más, `read` como agente o en mayúsculas. `diag`:
sin `DIAG_MAX_LINES` o con un valor inválido, sin tema o con uno fuera de la lista, el tope de líneas, el argv exacto de
cada tema (docker y systemctl simulados), `backend-log` con `n` fuera de rango, docker fallando y sin `host.conf`,
`log` con archivos fuera de la lista, un enlace, un LOG fuera de la raíz, un pedido sin LOG o inexistente; `lab-log` sin
laboratorio, fuera de la lista, un enlace, un directorio que no es del kit, sin `run` todavía y el `run` más nuevo; `lab-result` sin laboratorio, sin run, con `outcome` y `out`, un `out` más
largo que el tope, un run sin terminar y enlaces; el filtro
(clave=valor, cabecera, URL con credenciales, token de GitHub) y que no escribe nada. `nightly-status`: OK, viejo,
último run fallido (su mensaje filtrado), script distinto del de `main`, `main` ilegible, `status.json` ausente,
ilegible o enlace, rutas relativas rechazadas. `st-ops-version`: el último de `main`, uno más viejo, uno que no es de
`main`, un archivo que falta y sin espejo. `rollback-check`: siempre `--check` con el LOG del pedido y `ST_KIT_ETC`,
OK/FAIL/BUSY del kit, sin línea `RESULT`, el mensaje propio excluido y el ajeno o sin agente rechazado, LOG ausente o
ajeno, kit movido (sin correr el kit) y el lock; `nightly-status` con el lock tomado (no compara, lo dice, y lo
suelta). `rollback`: identidad `read`, `WRITE_VERBS=off`, identidad sin agente, palabras de menos o inválidas, antes del
deploy, con el deploy `RUNNING`, con otro pedido activo, con el kit movido; el código de otro tipo rechazado (el `OK`
del deploy, el de una aceptación, el rollback de otra release o de otro commit), el mensaje que aprobó el deploy, y un
mensaje ya usado por un intento; BUSY y una puerta que niega sin mover nada (intento guardado, pedido intacto); el
rollback con su mensaje excluido y sin él, su argv (nunca `--check`) y `ST_KIT_ETC`, el registro único, `closed
rolled-back`, `result`, la auditoría, sin línea `RESULT`; un pedido `closed done` que se vuelve atrás deja de ser el
último hecho. `restore-test`: antes del backup, argv y `ST_KIT_ETC`, OK, FAIL y sin `RESULT` (vale el último),
repetible, `WRITE_VERBS=off`, kit movido, después del rollback. La puerta de la migración en `deploy`: sin línea
`MIGRATION` y sin `restore-test`, el OK de otro pedido, un FAIL (se niega, 04 no corre) y el OK propio (pasa);
`MIGRATION=none`, todos los deploys de arriba, sin `restore-test`. `close`, `kit-update`, `session-image`, `settle` y
`cleanup`: `session-image` sin la corrida de Session Image, con su gate rojo o con un gate de otra suite; cada uno con los
códigos de los otros actos rechazados, la identidad `read`, `WRITE_VERBS=off` y un pedido
activo; `close` de un pedido activo, sin deploy o dos veces, y el rollback después; `kit-update` con la última release
sin cerrar, al commit actual, hacia atrás, fuera de `main`, con CI rojo y con un `OK` viejo (el kit no se mueve), y su
registro; `settle` con la unidad activa, con un proceso del kit vivo y sin nada `RUNNING`; `cleanup` de un plan que no
existe y con un `OK` anterior al plan; el mensaje de un registro de `ops/` ya usado.
La vuelta automática y el aviso: `restore-test` sin línea de evidencia (no se ofrece), con la de otra imagen, otro
ledger, dos líneas o de una corrida en FAIL (no se registra); `auto-rollback` sin evidencia, con el `OK` del deploy, del
rollback, de otra release o de otro commit, uno anterior a la evidencia, el mensaje que aprobó el deploy, `WRITE_VERBS=off`,
identidad sin agente o `read`, dos veces; la cadena con el backend caído y la vuelta habilitada (`rollback.sh --auto`,
el registro firmado por el mensaje que la habilitó, una sola vez), sin habilitar (nada se mueve), habilitada sobre una
evidencia que cambió, y con un deploy que no reinició o un backend que respondió (nada se mueve); el aviso de cada caso
(texto exacto), sin `notify-url`, con permisos abiertos, enlace, dos líneas o algo que no es una URL (curl ni se llama),
curl que falla y un HTTP 500; y la URL en ninguna salida, ni en el argv de curl, la auditoría o el estado.
La emergencia (`st-ops-emergency`, con docker, curl y systemctl simulados y un estado propio): solo root, las mismas
rutas fijas que `st-ops-root`; cualquier palabra que no sea una de las cuatro, dos palabras o una ruta (sin docker, con
auditoría); `estado` arriba y caído (exit 1), solo `inspect`, sin registro; `reiniciar` con el lock tomado, con una
unidad de deploy activa y con systemctl ilegible (no reinicia), el argv exacto, el backend que vuelve y el que no, docker
que falla; `volver` sin release desplegada, sin TTY, con otro código, con el kit movido, con el deploy `RUNNING`, bajo
otro pedido activo (ni intento ni kit corrido), una puerta que no mueve nada, el rollback del LOG (nunca `--check`), su
registro `emergency`, `result` y una segunda vez; `restaurar` sin backup verificado, uno que 02 no verificó, un enlace,
sin TTY, otro texto (sin compose), el nocturno más nuevo, el restore que se niega (no sigue a `up`), los tres pasos
exactos en orden en el checkout, su registro, y con la cadena activa. Y que install.sh instala el programa y el repo no
le escribe una línea de sudo, y que este README la tiene.
El laboratorio (`lab`, con un `lab.sh` falso): identidad `read`, `WRITE_VERBS=off`, palabras de menos o de más, un nombre
fuera de `[a-z0-9]{1,12}` y un modo desconocido (ni kit ni registro); `up` con un pedido activo y un segundo laboratorio;
`step` y `propose` con un laboratorio abierto (con su nombre y cómo cerrarlo); el argv de cada modo y `ST_KIT_ETC`, el
registro y su `by`, `status` con y sin laboratorio; `run` de un laboratorio no abierto, fuera de `main` y con CI rojo (sin
kit); `run` y `down` en FAIL (sigue abierto); `down` OK (registro cerrado, corridas guardadas) y `propose` otra vez.
