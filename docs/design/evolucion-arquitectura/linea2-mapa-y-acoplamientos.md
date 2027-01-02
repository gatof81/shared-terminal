# Línea 2 · Mapa de componentes y acoplamientos que obligan a detener agentes en un deploy

Evidencia para el documento de alternativas de la Línea 2 (tarea #1838, historia #1832). Solo lectura de
código y documentación sobre `origin/main` en **`475e94d`** (2027-01-02). No propone soluciones ni mide
tiempos (eso es #1842).

Marcas: **[C]** comprobado en el archivo y línea citados; **[I]** inferido de varias anclas o de lo que no
está; **[S]** sin verificar. Rutas relativas a la raíz del repo; `agents.ts` = `backend/src/acp/agents.ts`,
`acp.ts` = `backend/src/routes/acp.ts`, `index.ts` = `backend/src/index.ts`, `common.sh` =
`ops/kit/lib/common.sh`, `04` = `ops/kit/bin/04-deploy.sh`.

## 1. Mapa

Un solo proceso Node (el backend) concentra casi todo; lo único que corre fuera de él es el frontend
(Pages), lo que vive dentro de cada contenedor de sesión y el kit de deploy.

| Componente | Código | Proceso · contenedor | Cómo se despliega hoy | Depende en ejecución de |
|---|---|---|---|---|
| Backend Core (REST, WS, auth, proyectos, tablero) | `backend/src/` | un proceso `node dist/index.js` en el contenedor `app` (`Dockerfile:44`) [C] | release del kit (§2) | SQLite (archivo local), `docker.sock` (`docker-compose.yml:19`), red `sessions-net` [C] |
| Frontend | `frontend/src/` | navegador; estático en Cloudflare Pages | Pages publica `main` en cada merge, fuera del kit (`docs/DEPLOYMENT.md:245-246`) [C]; no hay workflow de Pages en el repo [I] | backend por `VITE_API_URL` fijado en el build (`frontend/src/http.ts:10`, CSP `frontend/vite.config.ts:45`) [C] |
| Runner ACP | `acp-runtime/runner.mjs` y módulos | un `node` por slot dentro del contenedor de sesión del agente, lanzado por `docker exec` detached en un bucle `while true … sleep 3` (`agents.ts:4058-4068`) [C] | viaja **en la imagen del backend** (`Dockerfile:31-34`), el backend lo copia al arrancar a `<WORKSPACE_ROOT>/.acp-runtime/st` (`agents.ts:933-949`, `index.ts:546`) [C] | backend por REST `${ST_URL}/api/acp` (`runner.mjs:58`) [C]; montaje `/opt/st-acp:ro` (`agents.ts:4026-4028`) [C]; adaptador ACP |
| `st` (CLI del agente) | `acp-runtime/bin/st` | proceso corto dentro de la sesión, llamado por Claude (`agents.ts:4079`, PATH) [C] | igual que el runner (lista `backend/src/acp/runnerFiles.ts:16-27`) [C] | backend por REST, sin reintentos (`bin/st:196-201`) [C] |
| Adaptador ACP (Claude) | `acp-runtime/install.sh` | hijo del runner, por stdio (`runner.mjs:4-6`) [C] | a mano por versión en `.acp-runtime/claude-acp-<ver>`; no lo copia el backend (`install.sh:2-7`); 01 solo comprueba que exista (`ops/kit/bin/01-preflight.sh:175`) [C] | Claude Code de la imagen de sesión [I] |
| Skills | `acp-runtime/skills/` (coordinar); `session-image/skills/` | archivos en `~/.claude/skills` del agente | las de ACP las instala el slot 1 del runner al arrancar (`runner.mjs:328-340`); las de imagen, el entrypoint (`session-image/Dockerfile:368`, `entrypoint.sh:440`) [C] | — |
| Contenedores de sesión y tmux | `session-image/`, `backend/src/dockerManager.ts` | un contenedor por sesión, `RestartPolicy unless-stopped` (`dockerManager.ts:887`); PID 1 `tail -f /dev/null` (`entrypoint.sh:513`); tmux se crea en el primer attach (`dockerManager.ts:2311-2316`) [C] | imagen aparte, por `scripts/build-session-image.sh` con puerta de pins (`:8-13`); un contenedor toma la imagen nueva solo con soft delete + start (`docs/DEPLOYMENT.md:444-447`) [C] | el backend los crea y hace el attach por Docker; no son servicios de compose (`docker-compose.yml:164-166`) [C] |
| Ejecución de agentes (slots, claims, watchdog) | `agents.ts` | dentro del backend; watchdog cada 30 s (`agents.ts:97`, `:4131-4202`) [C] | con el backend | contenedores de sesión, SQLite |
| Eventos, esperas y reactivaciones | `agents.ts` (`wakeForMessage`), `acp/externalWaits.ts`, continuaciones | dentro del backend: los que esperan un claim están en memoria (`agents.ts:3773-3779`); `WaitReader` sondea GitHub cada 60 s (`externalWaits.ts:141-145`, `:1874-1880`) [C] | con el backend | GitHub API; SQLite |
| Manager | `acp-runtime/manager.mjs`, `manager-hook.mjs`, `backend/src/acp/managerProfile.ts` | un agente ACP más (`profile='manager'`, `agents.ts:1011-1027`) en su propia sesión, con el mismo runner (`runner.mjs:987-1013`) [C] | con el runner (copia del backend) | solo el adaptador `claude-agent-acp@0.108.0` (`manager.mjs:18`, `runner.mjs:999`) [C]; los límites los aplica el backend, no el hook (`manager.mjs:6-7`) [C] |
| Backups | `backend/src/backup.ts`, `dbSnapshot.ts`, `ops/backup/` | proceso propio dentro del contenedor del backend (`backup.ts:13-14`), conexión SQLite nativa de solo lectura (`dbSnapshot.ts:123-140`) [C] | con la imagen del backend; lo dispara un script nocturno del host (`ops/README.md:40`) o el paso 02 (`ops/kit/bin/02-backup.sh:52`) [C] | la base viva (WAL, varios lectores) [C]; restore exige el backend parado (`backup.ts:691-720`) [C] |
| Kit de deploy | `ops/kit/`, `ops/st-ops/` | bash como root en el host, llamado por el operador por SSH (`docs/DEPLOYMENT.md:242-245`) [C] | clon del repo en el host [C] | `docker exec` al contenedor `app` para backup, pausa y lecturas (`common.sh:279-282`, `:886`) [C] |
| Servicios auxiliares (idle y bell sweeper, push, port dispatcher, exec API, navegadores `st browser`, latido WS) | `backend/src/*` | todos dentro del proceso del backend (`index.ts:213`, `:278-286`, `:472`, `:544`, `:585-595`) [C] | con el backend | — |

## 2. Qué se reinicia al desplegar el backend y qué no

El reinicio es `up -d --no-deps --no-build --force-recreate -t 30` **solo del servicio app** (`04:191`) [C].

**Se reinicia o se corta** [C salvo que diga otra cosa]:
- El proceso backend y todo lo que vive en su memoria: esperas de claim (`agents.ts:3773-3779`), la pausa de
  claims (archivo en el `/tmp` del contenedor, se borra al arrancar: `backend/src/acp/claimPause.ts:10-17`,
  `index.ts:530`), el estado de checkout de los runners (`runner.mjs:1655-1657`).
- Migraciones: corren solas en cada arranque, antes de servir (`index.ts:531-532`); sin transacción entre
  sentencias (`backend/src/migrations.ts:13-15`).
- Sockets: cada WS del navegador recibe 1001 (`index.ts:653-660`); los long-polls de claim se contestan ya
  (`index.ts:666`, `agents.ts:3961-3964`); las respuestas llevan `Connection: close` (`backend/src/httpDrain.ts:10-13`).
- Bootstraps en curso: se abortan, la sesión queda `failed` y su contenedor muerto (`index.ts:668-677`).
- Navegadores de `st browser`: se borran (`index.ts:678-680`).
- Exec API, port dispatcher y attach de terminal en curso: se cortan con el proceso [I].

**No se reinicia** :
- Contenedores de sesión: no son de compose y `--no-deps` no los toca (`docker-compose.yml:164-166`) [C/I].
  Al arrancar, `reconcile()` solo corrige estados, no crea ni reinicia (`dockerManager.ts:3196-3317`) [C].
- tmux: vive en el contenedor; el attach siguiente reengancha con `new-session -A` y repinta con
  `capture-pane` (`dockerManager.ts:2208-2210`, `:2311-2316`) [C]. El frontend reintenta 6 veces en ~40 s
  (`frontend/src/reconnect.ts:13-15`); `/ws/acp` sin límite, hasta 30 s (`frontend/src/acpLive.ts:188`) [C].
- Runners: «a backend restart does not kill runners» (`agents.ts:4221-4222`) [C]. Su `api()` reintenta cada
  2 s sin fin (`runner.mjs:477-481`) [C]; al arrancar, el backend los sondea y relanza solo los muertos
  (`agents.ts:4211-4224`) [C].
- Turnos en curso: el adaptador sigue corriendo en la sesión y el resultado se reintenta hasta que el backend
  vuelva [I, de `agents.ts:4221` y `runner.mjs:452-482`]. No hay lease: un mensaje `running` sigue `running`
  y cuenta para el tope al arrancar (`agents.ts:4216-4220`) [C]. Pero cada `st` que el agente llame mientras
  el backend está caído falla sin reintento (`bin/st:196-201`, sin `catch`) [C/I].

**Dónde vive cada parte del runtime ACP** [C]:

| Parte | Dónde |
|---|---|
| runner, módulos, `bin/st`, `manager*.mjs`, skill `coordinar` | imagen del **backend** → copia al arrancar en `.acp-runtime/st` → montaje `:ro` en cada sesión de agente (`Dockerfile:34`, `agents.ts:933-976`, `:4026-4028`) |
| adaptador ACP | `.acp-runtime/claude-acp-<ver>`, instalado aparte (`install.sh`) |
| Claude Code, tmux, node, flock, skills de imagen | **imagen de sesión** (`session-image/Dockerfile:13`, `:71-72`, `:315-316`, `:368`) |
| estado del agente (`~/.claude`, RUNNER_STATE) | workspace de la sesión (`runner.mjs:16`) |
| claims, esperas, watchdog, sondeo de GitHub, continuaciones | proceso del **backend** |

La copia solo escribe si el contenido cambió (`agents.ts:951-959`); un runner que ve su archivo cambiado se
reinicia al quedar ocioso y sin tarea tomada (`runner.mjs:1675-1679`) [C].

## 3. Acoplamientos que fuerzan la pausa

### De corrección

| Acoplamiento | Por qué obliga a parar (ancla) | Si no se parara |
|---|---|---|
| Migración al arrancar sobre la base viva | corre en el arranque del proceso nuevo, sin atomicidad (`index.ts:532`, `migrations.ts:13-15`) [C]; 04 exige que el ledger vivo sea exactamente el de la release (`04:164-166`) [C] | escrituras del backend viejo durante el cambio de esquema; el backup previo dejaría de ser el punto de vuelta [I]. Hoy no ocurre porque el backend viejo ya terminó cuando arranca el nuevo [I] |
| Un solo escritor por proceso, un solo backend | `dbWorker.ts:1-3`; el escritor único es por proceso, no por archivo (`backend/src/dbConnection.ts:391-397`) [C] | dos backends (viejo y nuevo) a la vez = dos escritores con cachés y esperas en memoria distintos [I]. El esquema de compose impide tenerlos juntos: `--force-recreate` del mismo servicio [C] |
| Claim tomado sin nadie detrás | en el apagado ningún claim toma nada: quedaría `running` sin runner (`agents.ts:3957-3964`) [C] | mensaje colgado en `running` hasta que un runner lo recupere como `uncertain` [C, `runner.mjs:1649-1660`] |
| Mensaje interrumpido = `uncertain`, nunca se reenvía | `agents.ts:13-14`, `:3480-3490`, `runner.mjs:12-16` [C] | si el runner o la sesión caen a mitad de turno, el mensaje espera la revisión de la persona; el gate bloquea por cada `uncertain` no revisado (`common.sh:778-787`) [C] |
| `st` sin reintento durante el turno | `bin/st:196-201` [C] | el agente ve errores a mitad de un turno y puede reportar mal o repetir efectos [I] |
| Bootstrap a medio hacer | SIGTERM lo aborta y mata el contenedor (`index.ts:668-677`) [C]; SIGKILL lo deja varado (ídem) | sesión nueva rota; por eso el gate bloquea sesiones recientes o sin `bootstrapped_at` (`common.sh:775-776`) [C] |
| Estado en memoria del backend | esperas de claim, pausa, checkout de runners (`agents.ts:3773-3779`, `claimPause.ts:10-17`, `runner.mjs:1655-1657`) [C] | se pierde y se reconstruye al arrancar; «un despertar perdido cuesta como mucho CLAIM_WAIT_MS» (`agents.ts:3773-3779`) [C]. No obliga a parar por sí solo [I] |
| Cambio de contrato runner↔backend | un runner con otro contrato recibe 204 y no trabaja (`acp.ts:3242-3250`) [C] | hasta que cada runner ocupado termine y se reinicie en el nuevo archivo, ningún agente reclama (`docs/DEPLOYMENT.md:759-762`) [C]; no se pierde nada |

### De procedimiento del kit

| Acoplamiento | Por qué obliga a parar (ancla) | Si no se parara |
|---|---|---|
| Pausa de claims antes del reinicio | 04 la ordena y la renueva antes del `up` (`04:74`, `:114`, `:185`; `ops/kit/README.md:197-204`) [C] | un `pending` tomado por el backend viejo justo antes del corte [I]. Con la pausa, `pending` no se espera: lo toma el nuevo (`common.sh:784-787`) [C] |
| Gate de operaciones: drenar lo que corre | bloquea por `running` y `uncertain` no revisado, reintenta cada 10 s hasta `CLAIM_DRAIN_SECONDS` ≤ 1500 (`common.sh:772-787`, `:904-918`) [C] | ver filas de corrección: turnos con `st` fallando, riesgo de `uncertain` [I]. La espera es por **cualquier** mensaje en curso de cualquier agente, no por los que el cambio afecta [C] |
| Gate: backup en curso o ventana nocturna | `common.sh:774` [C] | restart a mitad del backup del propio proceso backend (`backup.ts:13-14`) [I] |
| Gate: exec que no sea attach ni runner | `common.sh:736-764`, `:777` [C] | corte de un exec de la API o del Files/Git en curso [I] |
| Fotos de 01 = estado de 04 | 04 se niega si cambió un contenedor de sesión o un proceso `claude` principal de un panel (`04:109-111`, `:183`; `common.sh:329-331`, `:352-364`) [C] | —: es un control de que nada cambió entre preparar y desplegar; obliga a que las sesiones no arranquen ni paren en ese lapso [I] |
| Una sola imagen y un solo servicio | el runtime ACP viaja en la imagen del backend (`Dockerfile:34`); cambiar runner o `st` = release del backend [C] | — (es la causa de que un cambio del runtime pase por el mismo reinicio) [I] |
| Aprobación y pasos secuenciales | 02 → 02b → 03 → 04, cada uno con su OK (`docs/DEPLOYMENT.md:248-261`) [C] | — (no obliga a parar agentes, solo fija cuándo) [I] |

## 4. Qué ya es independiente hoy

| Qué | Qué lo hace posible |
|---|---|
| Frontend (Pages) | estático, separado del backend por URL (`http.ts:10`) y CSP de build (`vite.config.ts:45`); reconexión de WS (`reconnect.ts`, `acpLive.ts`) [C]. Pages publica antes que el backend, y cada vista nueva debe tolerar un backend sin su ruta (`docs/DEPLOYMENT.md:763-764`) [C] |
| Contenedores de sesión y tmux | no son de compose, `unless-stopped`, PID 1 sin backend, tmux dentro del contenedor (`docker-compose.yml:164-166`, `dockerManager.ts:887`, `entrypoint.sh:513`) [C] |
| Runners (sobreviven al reinicio) | bucle de shell en la sesión, reintento de `api()` sin fin, rutas idempotentes (`agents.ts:4058-4068`, `runner.mjs:455-457`, `:477-481`) [C] |
| Imagen de sesión | se construye y aplica aparte, con su verbo y su OK (`ops/kit/bin/session-image.sh:1-12`); una release la verifica sin cambiarla (`ops/kit/bin/05-verify.sh:59`) [C] |
| Adaptador ACP | directorio propio por versión, elegido por `ACP_DEFAULT_RUNTIME` (`agents.ts:94`, `install.sh`) [C] |
| Backups nocturnos | proceso aparte de solo lectura sobre WAL (`dbSnapshot.ts:123-140`) [C] |

## 5. Acoplamientos de versión

| Par | Qué comprueba hoy | Compatibilidad real |
|---|---|---|
| Frontend ↔ backend | **nada** en código: no hay cabecera de versión ni aviso de recarga; `/api/version` existe pero lo usa `st wait deploy`, no el frontend (`backend/src/routes.ts:95-99`; búsqueda sin resultados en `frontend/src`) [C/I] | por convención de cada cambio: el frontend nuevo degrada si el backend no responde una ruta (`docs/DEPLOYMENT.md:763-764`, y las secciones 8D/8C) [C]. La ventana frontend-nuevo/backend-viejo existe en cada deploy [C] |
| Runner ↔ backend | un entero `CONTRACT` (`runner.mjs:91`, `acp.ts:126-138`); distinto ⇒ 204 sin trabajo, en las dos direcciones (`acp.ts:3242-3250`, `:135-136`) [C] | mismo contrato: cualquier combinación corre [I]; el runner viejo sigue hasta quedar ocioso y sin tarea (`runner.mjs:1675-1679`) [C]. Contrato distinto: nadie reclama hasta el relevo, sin pérdida [C] |
| `st` ↔ backend | **ninguna** versión (`bin/st`, sin `contract` ni cabecera) [C] | se lee del montaje en cada llamada, así que tras el arranque siempre es el del backend que corre [I]; el texto de protocolo que ya tiene cargado una sesión de Claude puede nombrar comandos de otra versión [S] |
| Manager ↔ adaptador | lista cerrada `MANAGER_ADAPTERS` (`manager.mjs:18`, `runner.mjs:999`) [C] | un adaptador nuevo deja al Manager sin correr, nunca con herramientas de desarrollo (`manager.mjs:14-17`) [C] |
| Imagen de sesión ↔ backend | **ninguna** versión ni etiqueta: el backend usa el tag de `SESSION_IMAGE` y lo fija por id (`dockerManager.ts:69`, `:3071-3079`) [C] | cada contenedor guarda su imagen hasta un soft delete + start (`docs/DEPLOYMENT.md:444-447`) [C]; el runtime ACP viaja aparte, así que conviven imágenes viejas con runner nuevo [C]. Lo que el runner espera de la imagen (node, flock, Claude Code) no se comprueba [I, `checkout.mjs:19`] |
| Backend ↔ esquema | migraciones solo hacia adelante, sin rechazo de un ledger más nuevo (`backend/src/db.ts:41-45`) [C] | el rollback es código viejo sobre esquema nuevo; «aditiva no siempre es compatible» (R34, `docs/DEPLOYMENT.md:296-304`) [C] |

## Notas

- Comentario desactualizado: `index.ts:553-554` dice «the deploy kit does not pause the claims yet»; el kit
  sí la ordena desde #513 (`claimPause.ts`, `04:74`) [C].
- `imagePins.ts:50`, `:124` lee la etiqueta `io.shared-terminal.session` en contenedores, pero `spawn` no la
  pone (no hay `Labels` en `dockerManager.ts`) [C]; no se verificó qué efecto tiene [S].
- El kit abre una segunda conexión de escritura por `docker exec … require("./dist/db.js")` con el backend
  en marcha, para lecturas del gate (`common.sh:279-282`) [C].
