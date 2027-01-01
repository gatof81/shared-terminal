# Kit de deploy del backend

Kit estable desde R13. Los scripts no se copian ni se editan por release: cada release es **un archivo de datos**
(`rNN.conf`) y lo que es propio del host vive en `host.conf`. Los dos son datos, nunca código, y **ninguno está
en este árbol**: viven en el directorio de configuración del kit (`<kit-etc>`, de root, fuera del clon).

- **Dónde vive:** `ops/kit/` de un clon de este repo, de root. Cada script comprueba al arrancar que `ops/kit` y `ops/lib` estén exactamente como en el commit (sin cambios, sin archivos sin versionar ni ignorados) y que no haya ningún `*.conf` dentro del árbol.
- **Cómo se ejecuta:** como root en el host, desde la raíz del kit. En producción lo llama st-ops
  ([`ops/st-ops/README.md`](../st-ops/README.md)), un verbo por paso; a mano, solo root (un laboratorio, un rollback).
- **Qué controla:** ni el CI ni la aprobación del pedido. Eso le corresponde al despachador (st-ops).

## Orden

```
bash bin/01-preflight.sh releases/rNN.conf [--exclude-message <id>]...     # relativo a <kit-etc>; imprime LOG=<log-root>/st-deploy-rNN-…
bash bin/02-backup.sh <LOG>
bash bin/02b-offhost.sh --detach <LOG>          # esperar <LOG>/02b-offhost.result con RESULT=OK
bash bin/03-rollback-proof.sh <LOG>
bash bin/04-deploy.sh --detach <LOG> [--exclude-message <id>]...           # esperar <LOG>/04-deploy.result
bash bin/05-verify.sh <LOG> | tee <LOG>/verify.txt
bash bin/06-acp-acceptance.sh <LOG>
```

Por st-ops, cada línea es un verbo: `preflight` (01, con `--release-file` y los datos del pedido), `step … backup`
(02), `offhost` (02b), `rollback-proof` (03), `deploy` (04), y la cadena que `deploy` deja corriendo hace `verify`
(05, su salida en `steps/verify.out` del pedido, no en el LOG) y `acceptance` (06).

`07-mint-ui-token.sh <LOG> | node ops/kit/tools/acp-ui-check.mjs <capturas>` (el check de navegador
contra producción) no es parte del orden y **st-ops no lo alcanza**: ningún verbo resuelve a 07 (sus tests lo
comprueban). Solo lo puede correr root, a mano.

**Retention (end of 06, only when it passed).** No pre-deploy backup stays on the host and the NAS keeps the latest
one: `lib/retention.sh` removes from the host every `pre-r<N>-<sha7>-<ts>` backup the NAS holds identical (checksums
and file count, compared at that moment), then — only if this run's backup is on the NAS, identical and the newest —
the older ones from the NAS's manual dir, and the rollback tags other than this release's. It touches only the kit's
own names, never fails the release, and removes nothing it cannot verify. A data rollback after that downloads the
backup from the NAS first (ROLLBACK.md says so).


Dos consultas de solo lectura para el despachador (una SELECT por la app, o sobre el archivo de la base si el
contenedor del `app` no corre; nunca leen ni imprimen el texto de un mensaje): `message-info.sh <id> [<agente>]` (el
mensaje del operador que se excluye del gate) y `owner-approval.sh <id> <agente> <código>` (exit 0 solo si el mensaje
lo escribió el owner desde su login, `from_id = owner`, va a ese agente y su texto es exactamente `ok <código>`, o
`@<agente> ok <código>` como lo escribe Project Chat: la aprobación del pedido de st-ops; nunca una subcadena).
`<código>` es `r<RELEASE>-<sha7>` (un deploy), `r<RELEASE>-<sha7>-verify-fail-<12 hex>-bug<N>` (aceptar un `verify` en
FAIL, 7P·2), `r<RELEASE>-<sha7>-rollback`, `-settle` o `-close` (volver atrás, cerrar un paso muerto, cerrar la
release), `kit-<sha7>` (mover el kit), `img-<sha7>` (la imagen de sesión) o `clean-<12 hex>` (un plan de limpieza),
nada más: cada código nombra qué aprueba. Qué
fallas de 05 se pueden aceptar lo dice `bin/verify-acceptable.txt` (`ops/st-ops/README.md`, «Aceptar un `verify` en
FAIL»), que st-ops lee del commit del pedido y nunca ejecuta.

`rollback.sh [--check|--auto] <LOG> [--exclude-message <id>]...` no es parte del orden: es el rollback del backend a la imagen que
protegió 03, y solo se corre cuando el owner lo decide (o lo decidió de antemano: `--auto`, abajo). Hace lo que dice `<LOG>/ROLLBACK.md`, con sus gates
adelante: el de operaciones y, si la imagen a la que se vuelve es anterior al Manager (8B), las dos lecturas y
`manager_rollback_gate` (`ops/lib/checks.sh`); si ese control se niega, no mueve nada. Después del `up` comprueba
la imagen, el dist, health y que los archivos del runner sean los de ese backend (`[acp] runner installed in …` en
el arranque y el mismo `CONTRACT`). Si el backend no responde (su `/health`), los gates leen el **archivo de la base**,
en modo solo lectura, en un contenedor descartable de la imagen del `app`, sin red ni su entorno (`KIT_DB=stopped`,
`db_node` en `lib/common.sh`): el gate de operaciones (mensajes, bootstrap) y las dos lecturas del Manager; después del
`up`, todo vuelve a leer por el backend viejo. En ese modo los mensajes abiertos (`pending`, `running`, `uncertain`) se
listan y no se esperan: con el backend caído ningún runner los toma ni los termina; el resto del gate (recreaciones,
backup, ventana nocturna, sesiones recientes, execs) y el control del Manager siguen bloqueando. Las lecturas esperan
hasta 5 s un bloqueo breve (`busy_timeout`: el de un backend que arranca y recupera el WAL). Nunca abre la base con la capa del backend (`openDb()` migra). Con
`--check` corre solo los gates y no mueve nada: responde si ese rollback se podría hacer ahora. st-ops lo alcanza de dos
formas, sobre el LOG del pedido, bajo su lock y con el kit en el `kit-head` del pedido (un LOG de otro commit del kit lo
rechaza `load_run`: no hay rollback con un kit distinto): `rollback-check <id> [<mensaje>]`, siempre `--check` (también
una identidad de solo lectura), y `rollback <id> <mensaje>`, sin `--check`, con el `OK r<RELEASE>-<sha7>-rollback` del
owner (`ops/st-ops/README.md`). La tercera, `--auto`, es la de la cadena de st-ops cuando la persona habilitó la vuelta
automática de esa release y el backend no volvió del deploy: espera hasta `AUTO_ROLLBACK_DOWN_SECONDS` (`host.conf`;
sin ella, se niega) desde el reinicio de 04 (`deploy-started.txt`) y se niega sin mover nada en cuanto `/health` responde
(un backend arriba lo decide la persona); después, el mismo rollback, con las puertas leídas del archivo de la base.
La cuarta es de la persona en el host, sin backend ni agentes: `st-ops-emergency volver` (`ops/st-ops/README.md` →
«Emergencia»), sin `--check` ni `--auto`, sobre el LOG de la última release desplegada y con su confirmación escrita.

`restore-test.sh <LOG>` tampoco es parte del orden: después de 02 y antes de 06 (que quita el backup del host),
restaura de verdad el backup previo al deploy del LOG en `/var/tmp/st-restore-test-r<N>-<UTC>/`, con una imagen del
TARGET construida del árbol que dejó 02 (`<LOG>/src`), sin red ni socket de Docker; corre `db:migrate-check` sobre el
backup (si la release migra), la restauración (`npm run restore`, con la `SECRETS_ENCRYPTION_KEY` del contenedor del
`app` directo a su entorno, como 02b), `db:migrate` dos veces sobre la copia (la segunda no cambia nada: esquema, filas,
ledger) y `acp:invariants` (`--counts`); al final levanta la **imagen anterior** (`FROM_IMAGE`, la del rollback) sobre esa
copia migrada, sin red ni socket de Docker y con un `JWT_SECRET` descartable, y comprueba su `/health` desde adentro de su
contenedor. Comprueba integridad, ledger antes y después, que cada tabla tenga las filas
del manifiesto y las conserve tras la migración (salvo las que la release declara borradas) y ninguna violación de
claves foráneas ni de invariantes. Antes de escribir nada mide el disco contra `RESTORE_TEST_MIN_FREE_GIB`, más lo que un
02b del mismo LOG que sigue corriendo todavía va a escribir en `/var/tmp` (lo que le falta bajar del backup, los workspaces
y 2 GiB: `offhost_reserve`, `lib/common.sh`), porque los dos corren a la vez. Al terminar,
pase lo que pase, borra el contenedor de la imagen anterior, el directorio y la imagen, y comprueba que no quedaron: si algo
quedó, lo dice y el paso termina en FAIL aunque los checks hayan pasado (sin `rollback-evidence.txt`); los logs y las fotos (solo números y hashes) quedan en
`<LOG>/restore-test-<UTC>/`. Si todo pasó, la imagen anterior respondió y el control del Manager no aplica a ese
rollback (la imagen anterior llega a `MANAGER_SCHEMA`), imprime la evidencia de la vuelta automática,
`ROLLBACK_EVIDENCE=yes image=<FROM_IMAGE> ledger=<v> manager-gate=not-needed`, y la deja en `rollback-evidence.txt`:
sin esa línea, st-ops no ofrece la vuelta automática. Lo corre st-ops: `restore-test <id>`.

`session-image.sh <sha40>` reconstruye la imagen de sesión desde ese commit de `main` por el camino con puerta del repo:
mide el disco contra `SESSION_IMAGE_MIN_FREE_GIB` (en la raíz de Docker), trae el commit por sha a un directorio
descartable y corre **su** `scripts/build-session-image.sh` con compose apuntando al proyecto desplegado (la puerta
`images:pins` corre en el `app`); comprueba que la etiqueta viva sea la imagen recién construida y nunca borra nada. Lo
corre st-ops: `session-image <sha> <mensaje>`.

`lab.sh up <nombre> | run <nombre> <sha40> | down <nombre>` es el laboratorio en el mismo host (st-ops `lab …`; sin OK de
la persona: no escribe nada de producción; uno a la vez y nunca con un pedido activo, lo que impone st-ops). Todo lo que
crea se llama `stlab-<nombre>…` y lleva la etiqueta `st-ops.lab=<nombre>` (`lib/lab.sh`): el directorio
`/var/tmp/stlab-<nombre>/` (0700, de root, marcado `.stlab`: la copia trae los repos y las credenciales de las sesiones),
los contenedores `stlab-<nombre>-app` y `stlab-<nombre>-tool` y las imágenes `stlab-<nombre>:<12 hex>`; sin red (`--network
none`) ni volúmenes propios. Nunca un nombre que empiece con `st-`: `session_lines`, `docker ps --filter name=^/st-` y los
patrones de nombres de sesión del backend no lo reconocen (`tests/lab.test.sh`). `up`: nada de ningún laboratorio en el
host, `LAB_MIN_FREE_GIB` (`host.conf`) libre en `/var/tmp` antes de escribir, el backup más nuevo del host restaurado con
la imagen que corre y un backend de esa imagen sobre la copia (su `/health`). `run`: el piso otra vez antes de su backup;
el backup del laboratorio por su backend; la imagen de `<sha>` construida de su árbol y arrancada sobre la copia (migra):
`/health`, ledger en su última migración, integridad, claves foráneas, `acp:invariants`; la imagen anterior sobre el
esquema nuevo (`boot_on_copy`, el mismo último paso de `restore-test.sh`); y `npm run restore --force` de ese backup con la
imagen anterior (cada tabla con sus filas) y su backend otra vez. El backup del laboratorio y el árbol se borran al
terminar, pase lo que pase. `down`: exactamente lo que tiene el nombre y la etiqueta (`lab_objects`), también después de
un `up` o un `run` fallidos; lo que tenga una marca sin la otra queda y da FAIL. Lo que comparte con `restore-test.sh`
(la clave, el contenedor descartable, la foto de la copia, el arranque sobre la copia) está en `lib/common.sh`.

`cleanup.sh plan | apply <12 hex>` lista los restos con su tamaño (los contenedores de la imagen anterior que dejó
`restore-test`, solo con el nombre exacto `st-restore-test-prev-r<n>-<UTC>`, con su imagen y estado; las imágenes
descartables del kit sin contenedor, sus directorios de `/var/tmp`, `src` y `src.git` de cada LOG menos el más nuevo, y los workspaces con nombre de sesión sin
fila en `sessions`) y su plan (12 hex del sha256 de la lista); `apply` la vuelve a calcular, se niega si no es ese plan,
borra exactamente esa lista (cada workspace, comprobado otra vez antes) y corre el control «sesiones ⊆ carpetas». Un
workspace sin fila no está en ningún backup: el plan muestra cuántos tienen fila y cuántos no, y el último cambio de cada
huérfano, y se niega si la tabla `sessions` está vacía y hay carpetas de sesión. El LOG
de una corrida nunca se borra. Lo corre st-ops: `cleanup-plan` y `cleanup <plan> <mensaje>`.

El LOG es de root: lo que un operador necesita leer de él (las salidas y `.result` de 02b y 04, `build.log`, los logs
del `app` alrededor del reinicio y del rollback, `ROLLBACK.md`…) lo lee con `ssh st-ops diag log <id> <archivo>`, de
una lista cerrada, con tope de líneas y filtro de secretos; nunca `host.conf`, `release.conf`, `run.conf` ni los
`env-*` (`ops/st-ops/README.md`, «Verbos de lectura»). Un archivo nuevo del kit que haga falta leer así se agrega a
`DIAG_LOG_FILES` de `ops/st-ops/lib/st-ops-lib.sh`.

`02c-finish.sh <LOG>` es solo para recuperar: vuelve a correr el final de 02 cuando 02 se detuvo después de que su
manifiesto ya había pasado.

| Paso | Efecto | Qué hace |
|---|---|---|
| 01 | solo lectura (escribe el LOG) | Prueba que lo que corre es exactamente FROM y que el host está como dice `host.conf`. Toma las fotos que comparan 04 y 05. Corre el gate de operaciones. Congela `host.conf` y la release en el LOG. |
| 02 | escribe un backup | Fetch del TARGET por sha, herramienta de backup construida desde ese árbol, backup de la base y los workspaces hecho por el backend que corre, manifiesto verificado, `M-dist-all.txt`, el paso de migración (`<LOG>/migrate-check.txt`: versión del backup y del TARGET, y lo que borra = `MIGRATION_DROPS`), copia de `.st-control`. |
| 02b | escribe en el NAS | Copia el backup a `<NAS>/manual/<backup>/`, compara checksums en el NAS, lo vuelve a descargar con sha256 de cada archivo y prueba restaurar `RESTORE_TEST_SESSION`. |
| 03 | agrega una etiqueta | `rollback-<FROM7>` en la imagen que corre. Lo prueba en un proyecto compose aislado y escribe `<LOG>/ROLLBACK.md`. |
| 04 | **cambia producción** | Pausa de claims (abajo), gates, cambios de build/config = los declarados, checkout de TARGET, build con `ST_BUILD_SHA=<TARGET>` y verificación (dist = M, marcadores, migración, pins; si la imagen declara `ST_BUILD_SHA`, tiene que ser el TARGET, y 05 exige lo mismo de `GET /api/version`). Después, `up --no-deps --no-build` solo de la app. Si el backend no responde, deja `backend-down.txt` (para la cadena de st-ops) y FAIL. |
| 05 | solo lectura | Compara con las fotos de 01 y con los datos de la release. |
| 06 | datos de prueba | Aceptación ACP por la API con `st-test-agent`. Al final borra sus dos sesiones y archiva su proyecto. |
| 07 | solo lectura | Token de dueño de 15 minutos hacia un pipe, para el check de navegador. Sin verbo de st-ops: solo root. |
| rollback | **cambia producción** | Solo con el `OK …-rollback` del owner, o con `--auto` (la vuelta automática que habilitó). Gates (operaciones, Manager; con el backend caído, leídos del archivo de la base), checkout de FROM, `:latest` a la etiqueta de rollback, `up --no-deps --no-build` solo de la app, y los checks de imagen, dist, health y runner. No migra ni restaura datos. |
| session-image | construye una imagen | La del commit aprobado, por su `scripts/build-session-image.sh` (puerta de pins). No borra nada. |
| cleanup | **borra** | Solo la lista del plan aprobado; después, sesiones ⊆ carpetas. |
| restore-test | escribe en `/var/tmp` (y lo borra) | El backup del LOG restaurado y migrado dos veces en un directorio aparte, con los invariantes ACP, y la imagen anterior levantada sobre esa copia. Nada de producción. |
| lab | escribe en `/var/tmp` y en Docker, solo lo suyo | `up`: un backup restaurado aparte con un backend de la imagen que corre; `run`: migración, imagen anterior sobre el esquema nuevo y restauración sobre esa copia; `down`: su borrado. Nada de producción. |

## Códigos de salida y última línea

La **última línea** de todos los pasos es

```
RESULT <paso> <OK|FAIL|USAGE|BUSY> rc=<n>
```

| Código | Palabra | Significado |
|---|---|---|
| 0 | OK | Pasaron todos los checks. Con `--detach`, OK significa que la unidad arrancó. |
| 1 | FAIL | Falló un check o un gate dijo STOP. El paso se detiene: no reintenta ni hace rollback automático. Si el estado original no era 1 (por ejemplo 143 tras una señal), ese número queda en `rc=` de la línea, pero el código de salida es 1. |
| 2 | USAGE | Argumentos mal, o un archivo de datos inválido o con dueño o modo inseguro. No se hizo nada. |
| 3 | BUSY | El gate de operaciones encontró algo en curso. **No cambió nada**: se reintenta más tarde. Solo lo devuelven 01, 04 y `rollback`. |

Excepciones y casos particulares:

- **07:** la línea RESULT y todo lo demás van a **stderr**. Por stdout sale solo el token.
- **Modo desacoplado** (`02b --detach`, `04 --detach`): el paso corre como unidad transitoria de systemd (`st-kit-r<N>-<paso>`). Su salida va a `<LOG>/<paso>.out` y al terminar escribe `<LOG>/<paso>.result`:

  ```
  STEP=04-deploy
  RESULT=OK            # OK | FAIL | USAGE | BUSY
  RC=0
  FINISHED=2026-11-20T10:31:02Z
  LAST=RESULT 04-deploy OK rc=0
  ```

  Si el resultado anterior fue `RESULT=BUSY`, el paso se puede volver a lanzar con `--detach` sobre el mismo LOG: el resultado viejo queda como `<paso>.result.busy-<fecha>`. Con cualquier otro resultado, el paso se niega.

  Si la unidad muere con SIGKILL no queda archivo de resultado; `systemctl status st-kit-r<N>-<paso>` dice por qué. Topes: 02b 3 h y 04 1 h (`RuntimeMaxSec`; el TERM pasa por el trap y deja un resultado FAIL).
- **04:** si se niega **después** del checkout (también por BUSY o por una señal), deja el checkout de nuevo en FROM y `:latest` de nuevo en la imagen que corre. Un FAIL o un BUSY de 04 sin reinicio nunca deja un deploy a medio preparar. Después del `up` ya no deshace nada: el rollback es una decisión aparte y está escrito en `ROLLBACK.md`.

## Gate de operaciones (01, 04)

Reemplaza a `b_idle`: ya no mira ninguna sesión en particular. Lo ocupado es:

- **Recreación:** algún `recreate-attempt.json` que no esté `resolved` o que no se pueda leer.
- **Backup:** un proceso de backup corriendo, o la hora dentro de `NIGHTLY_WINDOW_UTC`.
- **Bootstrap:** un contenedor de sesión con menos de `RECENT_SESSION_MINUTES`, o una sesión `running` de esa edad con `bootstrapped_at` NULL.
- **Exec:** un exec corriendo en un contenedor de sesión que no sea un attach de terminal ni el loop de un runner ACP.
- **ACP:** un mensaje `pending`, `running` o `uncertain` dirigido a un agente **existente**, salvo los ids de `--exclude-message`, que es el mensaje del propio operador cuando el operador es un agente. Un `uncertain` sigue ocupando hasta que el dueño lo resuelva. Los mensajes a agentes borrados se informan pero no se esperan, porque ningún runner los va a tomar. Un `uncertain` que la persona ya revisó (`reviewed_at` puesto) tampoco se espera: ningún runner toma un `uncertain`, y 01 informa cuántos dejó pasar.

Si alguna sonda falla, el gate no decide y el paso devuelve FAIL (falla cerrado, nunca BUSY). 04 lo corre antes del
checkout y otra vez justo antes del `up`.

**Pausa de claims (04).** Antes de su primer gate, 04 ordena la pausa de claims del backend (`claims_pause`:
`docker exec <APP_CONTAINER> node dist/claimPauseCli.js pause`, que tiene que responder exactamente
`CLAIM_PAUSE=on until=… by=kit`) y la renueva antes del gate del reinicio. Con la pausa confirmada, un `pending` se
lista y no se espera (`KIT_PENDING_HELD=1`: ningún runner lo toma, y el backend nuevo, que arranca sin la pausa, lo
toma); lo que ocupa es lo que corre. Si el gate da BUSY, 04 lo repite cada 10 s, renovando la pausa, hasta
`CLAIM_DRAIN_SECONDS` (≤ 1500, bajo los 30 min de la pausa; sin la clave, una sola vez); un gate que no decide no se
repite. Un 04 que termina sin reiniciar la app la levanta. 01 no la ordena pero lista los `pending` igual (04 la va a
ordenar). Sin confirmación del backend, los `pending` se esperan como antes. `rollback.sh` no la usa.

## Archivos de datos

`host.conf`, `releases/rNN.conf` y `<LOG>/run.conf` (que escribe 01) los lee `lib/conf.sh`. **Nunca se usa `source`
ni `eval`.**

- **Líneas válidas:** vacías, comentarios que empiezan con `#`, y `CLAVE=valor`.
- **Clave:** `^[A-Z][A-Z0-9_]*$`.
- **Valor:** todo lo que sigue al primer `=`, tal cual. Sin comillas ni escapes ni expansión, sin blancos al principio o al final, sin caracteres de control.
- **Repetición:** una clave aparece una vez, salvo las listas (`*` de 0 a n, `+` de 1 a n), que suman un elemento por línea.
- **Errores:** una clave desconocida, repetida, faltante o con un valor que no cumple su tipo frena el paso con `archivo:línea` y USAGE (rc 2).
- **Permisos:** el archivo tiene que ser de root y no escribible por grupo ni por otros.
- **Marcadores:** se usan como texto literal. `grep -F`, pasados por stdin o por variable de entorno, nunca interpolados en un comando.

Tipos, todos con regex anclada:

| Tipo | Forma |
|---|---|
| `sha40` / `sha256` / `imageid` | 40 o 64 hex en minúscula / `sha256:` + 64 hex |
| `uint` / `release` | entero sin ceros a la izquierda / 1–9999 |
| `uuid` | uuid canónico en minúscula |
| `name` / `envkey` / `user` | `[A-Za-z0-9][A-Za-z0-9_.-]{0,63}` / nombre de variable / nombre de usuario Unix |
| `abspath` / `relpath` | ruta sin segmentos `.` ni `..`, sin espacios |
| `https` / `gitrepo` | `https://host[:puerto]` / `https://…/….git` |
| `window` | `HHMM-HHMM` en UTC, sin cruzar medianoche |
| `groupline` | línea de `getent group` (`nombre:x:gid:miembros`) |
| `imagepath` | ruta dentro de la imagen, bajo `/app/dist`, `/acp-runtime` o `/usr/bin` |
| `imagetext` | `<imagepath>\|<texto literal de 1 a 200 caracteres>` (se corta en el primer `\|`) |
| `text` | texto literal de 1 a 200 caracteres sin caracteres de control |
| `migration` | `none` o la versión destino |
| `imagechange` | `must-differ` o `may-equal` |
| `hex12list` | `none` o ids de 12 hex separados por comas |

### `rNN.conf` (una por release; las claves y sus tipos, en `RELEASE_SCHEMA` de `lib/conf.sh`)

| Clave | Tipo | Qué es |
|---|---|---|
| `KIT_CONF_VERSION` | `1` | Versión del formato. |
| `RELEASE` | release | Número de release. Tiene que coincidir con el nombre del archivo. |
| `FROM`, `TARGET` | sha40 | Commit que corre y commit a desplegar (de `origin/main`). Tienen que ser distintos. |
| `FROM_IMAGE` | imageid | Imagen que corre ahora. Es el `new-image.txt` de la release anterior. |
| `NEW_IMAGE` | imagechange | `must-differ`, o `may-equal` si la release no cambia el backend. |
| `P_DIST_FILE`, `P_DIST_LINES`, `P_DIST_SHA256` | abspath, uint, sha256 | El manifiesto del dist que corre (el `new-image-dist-all.txt` de la release anterior), con su cantidad de líneas y su sha256. |
| `LEDGER_VERSION` | uint | Versión de la base (`max(version)` de `schema_migrations`) antes del deploy. |
| `MIGRATION` | migration | `none`, o la versión que deja la release. Tiene que ser mayor que `LEDGER_VERSION`. |
| `MIGRATION_DROPS` * | dropped | Lo que la migración **borra**: una línea por tabla (`tabla`) o columna (`tabla.columna`). 02 exige que sea exactamente lo que declaran las migraciones pendientes del TARGET (`drops` en `dist/db.js`): si la release no lo declara, o declara de más, no se despliega nada. 05 exige que eso ya no esté y que todo lo demás del esquema del preflight siga. Necesita `MIGRATION`. |
| `BACKEND_FILE` * | imagepath | Archivos que la imagen nueva (y la herramienta de 02) tienen que tener. |
| `BACKEND_ABSENT` * | imagepath | Archivos que no tienen que estar. |
| `BACKEND_TEXT` * | imagetext | El archivo contiene el texto (`grep -F`). |
| `PAGES_TEXT` * / `PAGES_ABSENT_TEXT` * | text | El bundle que sirve Pages para main contiene / no contiene el texto. |
| `ACP_RUNTIME` *, `ACP_DEFAULT_RUNTIME` ? | name | Runtimes que el backend tiene que listar, y el default (que tiene que estar en la lista). La lista tiene que incluir `st-test-agent`, el runtime con que corre 06: sin él, 01 (y `propose`) se niegan, en vez de enterarse 06 después del deploy (#1740). |
| `PINS_EXCEPTIONS_SHA256` | sha256 | sha256 de `<WR>/.st-image-pins/exceptions.json`. |
| `PINS_GATE`, `PINS_PROTECTION`, `PINS_EXCEPTED`, `PINS_STALE` | gate, protection, uint, hex12list | Resultado esperado de `images:pins status`: el gate, la protección, las excepciones en uso y los ids de las obsoletas. |
| `BUILD_FILE_CHANGED` * | buildfile | Cada archivo de build/config que cambia entre FROM y TARGET: `docker-compose.yml`, `.env.example`, `Dockerfile`, `.dockerignore`, `backend/Dockerfile`. El conjunto que cambia tiene que ser **exactamente** el declarado (01 lo comprueba antes del backup; 04 otra vez antes del checkout): sin declarar nada, cualquier cambio frena como antes. `session-image/` no es de este grupo (la imagen de sesión se construye aparte). |
| `COMPOSE_ENV_REMOVED` *, `COMPOSE_ENV_ADDED` * | envkey | Nombres de variables que salen / entran del entorno de la app en compose. 01 resuelve el compose del TARGET contra el `.env` actual y exige que difiera del de ahora **solo** en esas claves (las demás, mismo hash); 04 lo repite tras el checkout, y 05 sobre el entorno del contenedor nuevo. Un valor distinto en una clave que queda frena siempre. Las variables que pone la imagen (`ENV` del Dockerfile) no entran en estas comparaciones: `envsnap` descarta las líneas heredadas tal cual de la imagen, antes y después; lo que no se puede declarar es una clave que pase de la imagen a compose o al revés, que frena en 05. Requieren `BUILD_FILE_CHANGED=docker-compose.yml`; una clave no puede estar en las dos listas. `.env` no cambia nunca (el kit no lo toca). |

### `host.conf` (en `<kit-etc>`; claves en `host.conf.example`)

| Clave | Qué es |
|---|---|
| `HOST_CONF_VERSION` | Versión del formato (`1`). |
| `ST_DIR`, `COMPOSE_PROJECT`, `APP_SERVICE`, `APP_CONTAINER`, `APP_IMAGE_REPO`, `SESSION_IMAGE` | El checkout desplegado y los nombres de compose y Docker. |
| `REPO_URL` | Repo público del que 02 hace fetch por sha. |
| `PUBLIC_API`, `PAGES_ORIGIN` | Hostname público del backend y origen de Pages. |
| `TOKEN_OWNER_USER_ID` | `users.id` del dueño para los tokens de 05, 06 y 07, y dueño de las sesiones que se verifican. 01 exige que sea admin. |
| `RESTORE_TEST_SESSION` | Workspace que 02b restaura desde la copia del NAS. Tiene que estar en el backup. |
| `WS_TEST_SESSION` | Sesión `running` del dueño, para las pruebas de WebSocket de 05 (terminal; la ruta retirada de conversaciones tiene que dar 404). |
| `WORKTREE_EXCEPTION_PATH` ?, `…_SHA256` ?, `…_DIFF_SHA256` ? | El único cambio local aprobado del checkout: el archivo y el sha256 de sus líneas `git diff -U0` +/-. Van los tres o ninguno. |
| `ENV_KEY` + | El conjunto exacto de **nombres** de clave de `.env`. Nunca valores. |
| `FEATURE_ON` * | Las features que `/api/auth/status` tiene que reportar en `true`, exactamente esas. |
| `BACKUP_GROUP_LINE`, `BACKUP_GROUP_MEMBER` | Grupo de backups (G1) y el usuario que tiene que heredarlo. |
| `NIGHTLY_WINDOW_UTC` | Franja del backup nocturno, en la que no se reinicia. |
| `BACKUP_SCRIPT` * | Nombres de los scripts de backup del host: mientras uno corre, el gate de operaciones da BUSY. |
| `NAS_CONF` | Configuración del nocturno. 02b lee de ahí **solo** `NAS_DEST`. |
| `NAS_SSH_KEY`, `NAS_KNOWN_HOSTS`, `NAS_MANUAL_DIR` | Clave rrsync y known_hosts del nocturno, y el directorio del NAS para las copias de los deploys. |
| `RECENT_SESSION_MINUTES`, `MIN_FREE_GIB` | Umbrales del gate de bootstrap y del disco. |
| `SESSION_IMAGE_MIN_FREE_GIB` ? | Piso de disco de `session-image.sh`: GiB libres en la raíz de Docker, antes del build. Sin él, se niega. |
| `CLAIM_DRAIN_SECONDS` ? | Segundos que 04 espera, bajo la pausa de claims, a que terminen los mensajes que corren (≤ 1500). Sin ella, el gate se pregunta una vez. |
| `AUTO_ROLLBACK_DOWN_SECONDS` ? | Segundos desde el reinicio de 04 que el backend tiene que seguir sin responder para que `rollback.sh --auto` vuelva atrás. Sin ella, `--auto` se niega. |
| `RESTORE_TEST_MIN_FREE_GIB` ? | Piso de disco de `restore-test.sh`: GiB libres en `/var/tmp`, donde restaura, medidos antes de escribir nada (con un 02b del mismo LOG corriendo, más lo que ese 02b todavía va a escribir ahí). Sin él, `restore-test.sh` se niega (los demás pasos no lo usan). Como todo `host.conf`, cuenta el que congeló 01 en el LOG. |
| `LAB_MIN_FREE_GIB` ? | Piso de disco de `lab.sh`: GiB libres en `/var/tmp`, donde vive el laboratorio, medidos en `up` antes de escribir y en `run` antes de su backup. Sin él, `lab.sh up` y `run` se niegan. |

## Registro de recursos

`tools/resources-log.sh` no es parte del orden: lo corre cron, como root, y solo lee. En cada corrida agrega al
archivo una línea `host` (carga, contadores acumulados de CPU de `/proc/stat`, memoria total y disponible, swap
usada), una `df` por cada `--df` y una `ctr` por contenedor de Docker (de su cgroup v2: `memory.current`, `anon`,
`memory.peak`, `oom_kill`, uso y throttling de CPU, `pids.current`, y el nombre según `docker ps`). Una vez por día
UTC agrega además el `du` de cada entrada de primer nivel de los `--du`, con prioridad mínima de CPU y de disco.
Los contadores son acumulados: el que lee resta dos líneas. Lo que no se puede leer sale `-`.

Tope: cuando el archivo llega a `--max-bytes` (8 MiB si no se dice) pasa a `<archivo>.1` y empieza uno nuevo, así
que nunca ocupa más del doble. Si la corrida anterior sigue (un `du` largo), la nueva no hace nada.

Ejemplo de cron (`/etc/cron.d/`, rutas de ejemplo: las reales son del host y no van al repo):

```
*/15 * * * * root bash /srv/app/checkout/ops/kit/tools/resources-log.sh --out /var/log/st-resources.log --df /var/lib/docker --df /srv/workspaces --du /srv/workspaces >/dev/null 2>&1
```

Instalarlo es de operación, con la aprobación de la persona.

## Cómo se prepara una release

1. **Datos que lee el host:** `ssh st-ops release-data` imprime el bloque de los datos que salen del host, listo
   para pegar: `FROM` (el TARGET del último pedido `closed done`, si es lo que corre), `FROM_IMAGE`, `P_DIST_*` (el
   `new-image-dist-all.txt` del LOG de ese pedido), `LEDGER_VERSION` y `PINS_*`. Nada de eso se copia del LOG a
   mano: el LOG es de root. Un dato que sale `unknown` frena la release; no se completa ni se adivina.
2. **Datos de esta release:** se agregan `KIT_CONF_VERSION=1`, `RELEASE`, `TARGET`, `NEW_IMAGE`, `MIGRATION` (y
   `MIGRATION_DROPS` si borra algo), los marcadores (`BACKEND_*`, `PAGES_*`, `ACP_*`) y los cambios de build/config
   (`BUILD_FILE_CHANGED`, `COMPOSE_ENV_*`) de FROM..TARGET. Los marcadores son los de esta release: los de releases
   anteriores no se arrastran (`propose` acepta hasta 16 KiB). Solo ASCII.
3. **Pedido:** `ssh st-ops propose < rNN.conf` (lee los datos con este `lib/conf.sh` en el `kit-head`:
   `RELEASE_SCHEMA` y `release_rules`, las reglas de los datos solos; una clave que falta es `ERROR data: <clave>
   missing` y no hay pedido), después `preflight` y la aprobación del owner
   ([`ops/st-ops/README.md`](../st-ops/README.md), «Un deploy, paso a paso»). Los datos quedan en el pedido de
   st-ops, nunca en el kit.
4. **Tests:** `bash tests/run.sh` tiene que dar `ALL: PASS`. Valida el parser, los tipos, los scripts y shellcheck
   (no los datos de una release: esos los validan `propose` y 01, con el mismo parser).
5. **Cambios del kit:** por PR en este repo; el kit instalado es un commit de `main` con CI verde, y avanzar el clon
   es de root (sin verbo de st-ops).
6. **Ejecutar:** los pasos en orden. Nada del kit se edita durante un run: los pasos 02 a 07 se niegan si el HEAD del kit cambió desde 01.

Un cambio en `host.conf` (una clave nueva en `.env`, otra sesión de prueba) se hace en `<kit-etc>`, antes de la release.

## Tests

`bash tests/run.sh [ruta-a-shellcheck]` no necesita root ni Docker. Corre:

- el parser y los tipos, y que ningún valor se ejecute;
- el protocolo de resultado;
- `--exclude-message`;
- la pausa de claims de 04 (`tests/claim-pause.test.sh`), la vuelta automática de `rollback.sh --auto` y la evidencia de
  `restore-test.sh`;
- las reglas que cruzan claves;
- el nombre del LOG;
- `NAS_DEST`;
- `tools/resources-log.sh` sobre un `/proc` y un cgroup falsos;
- `bash -n` y shellcheck sobre todo el kit.

Lo que necesita el host real (Docker, la base, NAS) se prueba en el primer run supervisado.
