# Matriz de regresiones

Inventario funcional de Shared Terminal (Etapas 1–5) y estado de su validación. Es un documento
permanente: se actualiza con cada validación y antes de cada release. Lo mantiene @qa
(historia S11, #304; reglas de la Etapa 5.5 en #1067).

## Cómo se lee

**Estados** (columna «Resultado», siempre con fecha `AAAA-MM-DD`):

| Estado | Significa |
| --- | --- |
| `PASS` | Se ejecutó y dio lo esperado; la evidencia lo muestra. |
| `FAIL` | Se ejecutó y no dio lo esperado. Lleva un bug en la columna «Bugs». |
| `BLOCKED` | No se pudo ejecutar; la evidencia dice qué lo impide. |
| `NOT TESTED` | Todavía no se ejecutó en esta matriz. |
| `NOT APPLICABLE` | El escenario no corresponde (por ejemplo, la función no existe); dice por qué. |

**Reglas** (owner, 2026-12-10, #1067 c.7588531019):

- No es `PASS` lo que solo se leyó en el código. Un `PASS` necesita una ejecución: un test que
  corrió, un script de laboratorio o una prueba manual con su evidencia.
- Sin cobertura no quiere decir sin errores. Que un escenario no tenga test se anota; no se
  presume que anda.
- No confiar solo en los indicadores de Shared Terminal. Siempre que se pueda, se contrasta
  con una fuente independiente: procesos (`/proc`, `ps`), `git`, la base SQLite, logs del
  backend o del runner, GitHub.
- El CI en verde es evidencia de la cobertura automatizada de la fila, no de la fila entera.
  Si la cobertura es parcial, el resto sigue `NOT TESTED`.

**Cobertura.** Es la ruta del test, con el bloque `describe` o el caso entre comillas
angulares, o `manual` si no hay test. Prefijos:

| Prefijo | Ruta | Dónde corre |
| --- | --- | --- |
| `b/` | `backend/src/` | CI «Backend» (vitest, SQLite real por `sqliteDb.testutil.ts`, Docker simulado) |
| `f/` | `frontend/src/` | CI «Frontend» (vitest) |
| `e2e/` | `frontend/e2e/` | CI «e2e» (Playwright `desktop` + `mobile` + `webkit`, contra el mock `e2e/mockBackend.ts`: **sin backend real**) |
| `img:` | `session-image/smoke-test.sh`, `b/tmuxClients.smoke.ts`, `b/fsWrite.smoke.ts` | Workflow «Session Image» (Docker real; solo cuando cambian `session-image/**` o `dockerManager.ts`) |
| `ops/` | `ops/test/` | CI «ops» (shell, Docker simulado) |
| `lab/` | `experiments/acp-agents/` | **Manual**, laboratorio con Docker real y el agente determinista `st-test-agent` (`lab-st.sh`) |
| `iso/` | `experiments/5a-isolation/` | **Manual**, laboratorio de Docker simulado (`local/lab.sh`) |
| `kit` | `ops/st-ops` (`verify`, `step acceptance`) | Producción, después de cada deploy (procedimiento de VM100) |

Límites de la cobertura que hay que tener en cuenta al leerla:

- El e2e responde desde un mock escrito a mano. Prueba la UI, no el contrato con el backend
  (S6, #1067 c.7589552189, mutación M11).
- Desde el 2026-12-11 los checks requeridos en `main` son Backend, Frontend, Pages, Frontend e2e,
  Backend image y Ops checks. Los seis corren en todo PR, sin filtro de paths (S6 #343: lo cambió
  el owner vía Claude A). Un e2e que pasa solo por retry sigue abierto (#342).
- Los scripts `lab/` e `iso/` no corren en CI.

**Categorías:** smoke · unit · integración · e2e · concurrencia · recuperación · seguridad · operativa.

**Dependencias** (abreviadas): BE backend · FE frontend · DK daemon Docker · IMG imagen de sesión ·
RN runner + adaptador ACP · DB SQLite · ST CLI `st` · GH GitHub · PUSH servicio de Web Push ·
CF Cloudflare (Tunnel/Pages).

**★** marca la propuesta de **conjunto esencial pre-release** (ver [al final](#conjunto-esencial-pre-release)).

**Bugs:** id del tablero (`#NNN`, tarea/bug de Shared Terminal) o issue de GitHub (`gh#NNNN`).

**Actualizar una fila:** cambiar «Resultado» con la fecha, poner en «Evidencia» dónde está la
prueba (comentario de issue, id de mensaje, captura compartida, commit, log) y, si falla,
abrir el bug (`st task new --type bug --parent <tarea>`) y anotarlo. Un escenario nuevo va al
final de su área con el siguiente número; los ids no se reusan.

## Índice

1. [Terminal y sesiones](#1-terminal-y-sesiones)
2. [Bootstrap, plantillas, cuotas, idle, exec API, puertos, admin](#2-bootstrap-plantillas-cuotas-idle-exec-api-puertos-admin)
3. [ACP: ciclo de vida](#3-acp-ciclo-de-vida)
4. [Slots y concurrencia](#4-slots-y-concurrencia)
5. [Trabajos, ramas, worktrees, limpieza](#5-trabajos-ramas-worktrees-limpieza)
6. [Mensajes y colas](#6-mensajes-y-colas)
7. [Temas, Project Chat, búsqueda, guardados, fijados, Archivo, borrado](#7-temas-project-chat-búsqueda-guardados-fijados-archivo-borrado)
8. [Tablero](#8-tablero)
9. [Motivos de espera](#9-motivos-de-espera)
10. [Presupuestos y métricas](#10-presupuestos-y-métricas)
11. [Esperas externas y entregas](#11-esperas-externas-y-entregas)
12. [Files y Git](#12-files-y-git)
13. [Biblioteca y medios](#13-biblioteca-y-medios)
14. [Pendientes y notificaciones push](#14-pendientes-y-notificaciones-push)
15. [Previews (puertos expuestos)](#15-previews-puertos-expuestos)
16. [Configuración de agentes](#16-configuración-de-agentes)
17. [Proyectos](#17-proyectos)
18. [Auth, invitaciones, grupos, admin](#18-auth-invitaciones-grupos-admin)
19. [Backup/restore, migraciones, deploy](#19-backuprestore-migraciones-deploy)
20. [Matriz cruzada de integraciones](#20-matriz-cruzada-de-integraciones)
21. [Navegación, UI transversal y accesibilidad](#21-navegación-ui-transversal-y-accesibilidad)

---

## 1. Terminal y sesiones

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1.01 | Crear sesión | 201 inmediato, contenedor creado desde el id fijado (pin), fila `running`, bootstrap aparte | BE DK IMG DB | imagen con pin | `POST /api/sessions` desde el formulario; `docker inspect` del contenedor y la fila | `b/routes.create.test.ts`; `b/dockerManager.imagePins.test.ts`; `b/dockerManager.spawn.failpath.test.ts`; `b/routes.lifecycleLock.test.ts` «initial create» | integración | ★ | NOT TESTED | — | — |
| 1.02 | Borrado suave y restaurar | contenedor muerto, fila `terminated`, workspace intacto; `/start` lo recrea | BE DK DB | sesión con archivos | Eliminar; comprobar el directorio en el host; Restaurar | `b/routes.sessions.delete.failpath.test.ts`; `b/dockerManager.failpath.test.ts`; `b/dockerManager.recover.failpath.test.ts`; `e2e/actions.spec.ts` «terminated session» | integración | ★ | NOT TESTED | — | — |
| 1.03 | Borrado definitivo | fila y `<sid>`, `.uploads/<sid>` y restos inertes purgados; nada fuera de `WORKSPACE_ROOT` | BE DK DB | sesión borrada | `DELETE ?hard=true`; listar `WORKSPACE_ROOT` | `b/dockerManager.purge.test.ts`; `b/routes.sessions.delete.failpath.test.ts` «purge failure» | integración | | NOT TESTED | — | — |
| 1.04 | Teardown con el daemon caído | 500 `teardown-failed`, la fila conserva estado y `container_id`; repetir el verbo termina | BE DK DB | daemon inaccesible | cortar el socket-proxy, borrar, reponer, repetir | `b/dockerManager.failpath.test.ts`; `b/routes.sessions.delete.failpath.test.ts` «daemon is unreachable» | recuperación | | NOT TESTED | — | — |
| 1.05 | Entrada y salida | lo tecleado llega a tmux y el eco se ve | BE DK IMG FE | sesión `running` | escribir `echo hola` | `e2e/terminal-invariant.spec.ts` «typing reaches the session» (mock); `img:` tmuxClients | e2e | ★ | NOT TESTED | — | — |
| 1.06 | Reconexión y replay | al reconectar: captura del panel y luego cada delta en orden, sin duplicados | BE DK FE | sesión con salida | cortar la red del navegador; Reconectar | `b/dockerManager.test.ts` «capture-pane snapshot as replay»; `b/wsHandler.test.ts` «close-during-attach»; `f/reconnect.test.ts`; `e2e/actions.spec.ts` «Reconnect attaches again» | recuperación | ★ | NOT TESTED | — | — |
| 1.07 | Resize | un resize por cambio real de tamaño; cambiar de vista no manda resize | FE BE | sesión abierta | cambiar el ancho; cambiar de vista | `f/terminalFit.test.ts`; `f/terminalGeometry.test.ts`; `b/wsHandler.test.ts` «geometry from URL»; `e2e/terminal-invariant.spec.ts` | e2e | ★ | NOT TESTED | — | — |
| 1.08 | Scrollback y búsqueda en el historial | se recorre el historial; la búsqueda encuentra texto de la pestaña | BE DK FE | salida larga | scroll; buscar | `b/dockerManager.test.ts` «searchTabHistory»; `b/routes.search.test.ts` | integración | | NOT TESTED | — | — |
| 1.09 | Copiar | la selección se copia (escritorio y toque) | FE | — | seleccionar y copiar; pegar fuera | `f/clipboard.test.ts`; `e2e/selection-touch.spec.ts` | e2e | | NOT TESTED | — | — |
| 1.10 | Salida masiva | `yes`/`cat` grande no cuelga el backend ni el navegador; Ctrl-C corta | BE DK FE | — | `seq 1e7`; `cat` de un archivo de 200 MB; Ctrl-C | manual | concurrencia | | NOT TESTED | — | — |
| 1.11 | Varias pestañas de tmux | crear, cambiar y cerrar pestañas; cambiar no suelta la primera | BE DK FE | — | + pestaña, alternar, × | `b/dockerManager.test.ts` «tabs»; `b/routes.sessionsValidation.test.ts` «tabs»; `e2e/terminal-invariant.spec.ts` «switching tabs» | integración | | NOT TESTED | — | — |
| 1.12 | Varios clientes en la misma sesión | dos navegadores comparten el exec; soltar uno no corta al otro; sin clientes tmux huérfanos | BE DK IMG | — | abrir en dos navegadores; cerrar uno; `tmux list-clients` | `b/dockerManager.test.ts` «shared-exec multiplexing», «#444 tmux client release»; `b/tmuxClientsScript.test.ts`; `img:` tmuxClients.smoke | concurrencia | | NOT TESTED | — | — |
| 1.13 | Reinicio del backend con sesiones vivas | las sesiones siguen; `reconcile` corrige las que murieron; los clientes reconectan | BE DK DB | sesiones `running` | reiniciar el backend; reconectar; `docker ps` | `b/dockerManager.test.ts` «reconcile», «startContainer» | recuperación | ★ | NOT TESTED | — | — |
| 1.14 | Detener / iniciar | Stop pide confirmación; Start desde el estado de la terminal | BE DK FE | — | ⋯ › Detener; Iniciar | `b/routes.start.test.ts`; `e2e/actions.spec.ts` | integración | | NOT TESTED | — | — |
| 1.15 | Renombrar sesión | nombre nuevo sin tocar el contenedor | BE FE | — | `PATCH name` desde ⋯ | `b/routes.externalRef.test.ts` «name (rename)» | unit | | NOT TESTED | — | — |
| 1.16 | Observar (admin / líder) | attach de solo lectura; queda en `session_observe_log` | BE | usuario líder | observar la sesión de otro; teclear | `b/wsHandler.test.ts` «observe-mode»; `b/observeLog.test.ts`; `b/routes.observeLog.test.ts`; `e2e/permissions.spec.ts` | seguridad | | NOT TESTED | — | — |
| 1.17 | Teléfono: terminal, teclado y barra de teclas | el teclado no tapa la línea; teclas especiales funcionan | FE | teléfono real | escribir con teclado en pantalla; Ctrl/Esc/flechas | `f/keys.test.ts`; `e2e/keyboard.spec.ts`; `e2e/phone-chrome.spec.ts`; `e2e/native-mobile.spec.ts`; proyecto `webkit` (no es Safari) | e2e | ★ | NOT TESTED | — | — |
| 1.18 | Imagen de sesión | entrypoint limpio, enlaces de persistencia, `claude --version`, skills por defecto | IMG DK | — | `session-image/smoke-test.sh` | `img:` smoke-test.sh (fases 1–11) | smoke | | NOT TESTED | — | — |
| 1.19 | Pin de imagen y reconstrucción | reconstruir la etiqueta no borra la imagen de contenedores vivos; `images:pins` da GO/NO-GO | DK IMG | sesiones vivas | `scripts/build-session-image.sh`; `npm run images:pins` | `b/imagePins.test.ts`; `b/dockerManager.imagePins.test.ts`; `b/buildSessionImageScript.test.ts` | operativa | | NOT TESTED | — | — |
| 1.20 | Campana / actividad de pestaña | la salida en otra pestaña marca actividad; la campana se limpia al verla | BE FE | — | generar salida en otra pestaña | `b/bellSweeper.test.ts`; `f/tabActivity.test.ts`; `f/tabTitle.test.ts`; `e2e/tab-title.spec.ts` | unit | | NOT TESTED | — | — |
| 1.21 | Input inmediatamente después del attach | lo enviado justo cuando el attach responde `running` llega una vez a tmux, sin eco duplicado, y al cerrar no queda ningún cliente tmux huérfano | BE DK IMG | sesión `running` | mandar input en el mismo instante del attach, 3 veces; cerrar y `tmux list-clients` | manual: `experiments/terminal/terminal-check.mjs` «1.05 input sent at once on attach» (PR #1124) | concurrencia | ★ | FAIL 2026-12-11 | Docker simulado (@developer, PR #1122): antes del fix 1 FAIL (`tmux list-clients after close: 1`), con el fix 0 FAIL; Docker real: pedido a Claude A (E55-T1), antes `integration/e55` c5eeb778 / después `2191d777` | #400 (P1, R40) |

## 2. Bootstrap, plantillas, cuotas, idle, exec API, puertos, admin

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2.01 | Pipeline de bootstrap | identidad git → clon → dotfiles → semilla → `postCreate`, en ese orden; log en vivo | BE DK IMG | repo de prueba | crear sesión con repo, dotfiles y `postCreate`; mirar `/ws/bootstrap` | `b/bootstrap.test.ts`; `b/bootstrap/*.test.ts`; `b/routes.bootstrapLog.test.ts` | integración | | NOT TESTED | — | — |
| 2.02 | `postCreate` una sola vez | reintentos concurrentes no lo repiten | BE DB | — | reiniciar en medio; `bootstrapped_at` | `b/bootstrap.test.ts` «markBootstrapped» | concurrencia | | NOT TESTED | — | — |
| 2.03 | Sentinel de runtime listo | `runtimeReady` falso hasta `/tmp/.st-ready`; el bootstrap lo espera | BE DK IMG | — | `GET /sessions/:id` al crear | `b/routes.runtimeReady.test.ts`; `b/bootstrap.test.ts` «waitForRuntimeReady»; `b/dockerManager.test.ts` «isRuntimeReady» | integración | | NOT TESTED | — | — |
| 2.04 | Apagado con bootstrap en curso | SIGTERM deja la sesión `failed` con el motivo en el log | BE | bootstrap largo | `docker stop` del backend a mitad | `b/bootstrap.test.ts` «drainInFlightBootstraps» | recuperación | | NOT TESTED | — | — |
| 2.05 | `writeEnvFile` | `.env` con secretos en claro solo si se pidió; sobrevive al borrado suave | BE | secreto tipado | crear con `writeEnvFile` | `b/bootstrap/writeEnvFile.test.ts` | seguridad | | NOT TESTED | — | — |
| 2.06 | Plantillas de sesión | guardar sin secretos; usar repone el formulario y pide los secretos | BE FE | — | guardar, usar, editar, borrar | `b/templates.test.ts`; `b/routes.templates.test.ts`; `f/api.templates.test.ts` | integración | | NOT TESTED | — | — |
| 2.07 | Cuotas por usuario | 429 al pasar cantidad/CPU/RAM; admin crea a nombre de otro y se cobra al otro | BE DB | cuotas puestas | crear hasta el tope; `ownerUserId` | `b/userQuotas.test.ts`; `b/routes.quotas.test.ts`; `b/sessionManager.test.ts` «quota filter»; `b/routes.create.test.ts` «create-on-behalf» | integración | | NOT TESTED | — | — |
| 2.08 | Idle auto-stop | se detiene pasado el TTL; un sondeo ajeno no la mantiene viva | BE DK | `idle_ttl_seconds` | esperar el TTL; probar con otro usuario | `b/idleSweeper.test.ts`; `b/routes.observeLog.test.ts` «idle-bump» | integración | | NOT TESTED | — | — |
| 2.09 | Exec API | NDJSON `started` → `output` → `exit`; kill; estado `unknown` tras reinicio | BE DK | token | `POST /exec`, `/kill`, `GET /:execId` | `b/routes.exec.test.ts`; `b/execRegistry.test.ts`; `b/dockerManager.test.ts` «streamExec», «killExecProcessGroup»; `img:` fase 6 | integración | | NOT TESTED | — | — |
| 2.10 | Límites de recursos | límites aplicados al crear y editables en vivo (409 si la RAM no alcanza) | BE DK | admin | crear con caps; «Editar límites» | `b/sessionConfig.resourceCaps.test.ts`; `b/dockerManager.spawnConfig.test.ts`; `b/routes.admin.test.ts` «resources»; `f/resourceCaps.test.ts` | integración | | NOT TESTED | — | — |
| 2.11 | Panel de admin | stats, sesiones de todos, detener y borrar ajenas | BE FE | admin | abrir el panel; acciones | `b/routes.admin.test.ts`; `b/containerStats.test.ts`; `e2e/permissions.spec.ts` «admin» | integración | | NOT TESTED | — | — |
| 2.12 | Variables de entorno de sesión | validación; secretos cifrados en la base | BE DB | — | `PATCH /env`; mirar la fila | `b/envVarValidation.test.ts`; `b/secrets.test.ts`; `b/routes.sessionsValidation.test.ts` «env»; `f/envParser.test.ts` | seguridad | | NOT TESTED | — | — |
| 2.13 | `externalRef` | guardar, filtrar exacto en las dos listas | BE | — | `PATCH`; `GET ?externalRef=` | `b/routes.externalRef.test.ts` | unit | | NOT TESTED | — | — |
| 2.14 | Subida a `~/uploads` y descarga | archivo en el bind de solo lectura; descarga con la lista restringida | BE DK | — | subir; descargar | `b/dockerManager.uploads.test.ts`; `b/routes.download.test.ts` | integración | | NOT TESTED | — | — |

(Puertos y dispatcher: área 15.)

## 3. ACP: ciclo de vida

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 3.01 | Crear agente | sesión + fila `acp_agents`; runner arranca después del bootstrap | BE DK RN DB | — | formulario «Nuevo agente» | `b/acp/agents.test.ts` «creation bootstrap»; `e2e/new-agent-form.spec.ts`; `lab/acp-acceptance.mjs` (inicio) | integración | ★ | NOT TESTED | — | — |
| 3.02 | Primer mensaje y respuesta | `pending` → `running` → `done` con resultado | BE RN | agente creado | mandar un mensaje | `b/acp/acp.sqlite.test.ts`; `lab/acp-acceptance.mjs` | integración | ★ | NOT TESTED | — | — |
| 3.03 | Reanudar sesión ACP | tras reiniciar el contenedor el contexto sigue (misma sesión ACP) | RN DK | conversación con historia | detener/iniciar; mandar otro | `b/acp/runner.conversations.test.ts`; `lab/acp-acceptance.mjs` «ACP context kept» | recuperación | ★ | NOT TESTED | — | — |
| 3.04 | Cancelar un mensaje en curso | no existe el verbo: solo se cancela lo `pending` (área 6); para cortar un turno se detiene la sesión (3.05) | — | — | — | — | — | | NOT APPLICABLE | sin ruta en `routes/acp.ts` (2026-12-10) | — |
| 3.05 | Interrumpir (sesión detenida a mitad de turno) | el mensaje queda `uncertain`, no se reenvía; un único pedido de informe de solo lectura | BE RN DK | mensaje largo en curso | detener la sesión durante «esperá N»; iniciar | `b/acp/runner.conversations.test.ts` «turn cut by the adapter»; `lab/acp-acceptance.mjs` §stop | recuperación | ★ | NOT TESTED | — | — |
| 3.06 | Reinicio del runner | el loop se relanza; lo interrumpido queda `uncertain` con su informe | RN | — | matar el proceso del runner | `b/acp/runner.conversations.test.ts` «after a runner restart»; `lab/slots-pilot.mjs` | recuperación | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: `4.5/e45.mjs` restart (runner muerto: `uncertain` + un informe); `e55-slots/s12.mjs` D7 (adaptador muerto) (S12 #305) | — |
| 3.07 | Watchdog | relanza solo un loop probado muerto; un runner silencioso no se toca | BE RN | — | matar el loop; esperar 30 s; `ps` | `b/acp/agents.test.ts` «runner watchdog» | recuperación | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 D8 (loops matados: relanzados en 22,5 s, mensajes recuperados con attempts 2) y E1 (S12 #305) | — |
| 3.08 | Compactación de contexto | tras una compactación el agente sigue en la misma sesión y el mensaje cierra | RN | conversación larga, modelo real | provocar `/compact` o contexto lleno | manual | recuperación | | NOT TESTED | — | — |
| 3.09 | Cambio de modelo | `PATCH model`; el siguiente mensaje corre en el modelo nuevo; `modelApplied` sin error | BE RN | — | cambiar en Ajustes del agente | `lab/acp-acceptance.mjs` «model change»; `f/acpModel.test.ts` «model»; `e2e/agent-settings.spec.ts` | integración | | NOT TESTED | — | — |
| 3.10 | Esfuerzo | solo los niveles que el adaptador reporta; «pendiente» hasta aplicado | BE RN FE | — | cambiar el esfuerzo | `f/acpModel.test.ts` «effort»; `e2e/agent-settings.spec.ts` «effort» | integración | | NOT TESTED | — | — |
| 3.11 | Login del agente | sin credenciales el mensaje espera (no falla); «Conectar cuenta» abre la pestaña; luego sigue solo | BE RN | sin `.credentials.json` | quitar credenciales; mandar; conectar | `lab/acp-acceptance.mjs` «needs a login» | integración | | NOT TESTED | — | — |
| 3.12 | Errores del proveedor | 429/529/sobrecarga: el mensaje no queda colgado ni se reenvía a ciegas | RN | modelo real | reproducir con cuota agotada | manual (el runner se prueba con un adaptador simulado; ningún test cubre errores del proveedor) | recuperación | | NOT TESTED | — | — |
| 3.13 | Carga de instrucciones | `~/.claude/CLAUDE.md` y el del proyecto se leen al crear la sesión ACP | BE RN | — | editar instrucciones; conversación nueva | `b/acp/agentDisk.sqlite.test.ts`; `e2e/agent-settings-disk.spec.ts` | integración | | NOT TESTED | — | — |
| 3.14 | Skills compartidas | slot 1 instala solo las del paquete; una propia no se toca; hash en `/agents` | RN | — | reiniciar el runner; `st agents` | `b/acp/runner.conversations.test.ts` «shared skills»; `b/acp/agents.test.ts` «installRunnerFiles»; `b/acp/agentSkills.sqlite.test.ts` | integración | | NOT TESTED | — | — |
| 3.15 | Protocolo en sesión reanudada | si cambió `PROTOCOL`, la sesión reanudada recibe `[st-protocolo]` una vez | RN | runner nuevo | actualizar el runner; reanudar | `b/acp/runner.conversations.test.ts` «protocol of a resumed session» | integración | | NOT TESTED | — | — |
| 3.16 | Runner actualizado en disco | el viejo no toma mensajes y se reinicia cuando está libre | RN | deploy | cambiar `runner.mjs` | `b/acp/runner.conversations.test.ts` «another build» | operativa | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 A1/B9: el runner se reinicia libre al cambiar el archivo; pero también sin cambio de contenido (fila 3.21) (S12 #305) | — |
| 3.17 | Preguntas (elicitation) | pregunta `open`, el agente «esperando tu respuesta»; una sola respuesta; `delivered` | BE RN FE | — | el agente pregunta; responder dos veces | `lab/acp-acceptance.mjs` «question»; `e2e/acp-topic.spec.ts` «open question» | integración | | NOT TESTED | — | — |
| 3.18 | Pregunta huérfana | reinicio del runner con pregunta abierta: `orphaned`, mensaje `uncertain`, responder después da 409 | RN | pregunta abierta | reiniciar | `lab/acp-acceptance.mjs` «orphaned» | recuperación | | NOT TESTED | — | — |
| 3.19 | Borrado de un agente activo | lo pendiente/en curso se informa a los que pidieron; nada queda colgado | BE DK | agente con cola | borrado suave y definitivo | `b/routes.sessions.delete.failpath.test.ts` «soft — the ACP agent»; `b/acp/acp.sqlite.test.ts` «soft delete of an agent»; `lab/acp-r8-docker-check.mjs` | recuperación | | NOT TESTED | — | — |
| 3.20 | Apagado del backend con runners conectados | `server.close()` termina rápido; los runners reintentan | BE RN | — | detener el backend | `b/acp/runner.conversations.test.ts` «backend shutdown» | recuperación | | NOT TESTED | — | — |
| 3.21 | Reinicio del backend sin cambio de runner | un reinicio del mismo build no reinicia runners ni adaptadores ni reabre sesiones | BE RN | agentes ociosos con sesión abierta | stop/start; pids de los adaptadores | manual (`e55-slots/s12.mjs` A1) | operativa | | PASS 2026-12-10 | integration/e55 879c3d6e (con #1096, #1097, #1100), lab local con Docker simulado, rama work/e55-slots: `s12.mjs` A1, stop/start del mismo build: mtime de runner.mjs igual, 6 de 6 adaptadores conservados (antes 0 de 6 en 22cee611) (S12 #305) | #374 |

## 4. Slots y concurrencia

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 4.01 | Tope `max_concurrency` | nunca más mensajes `running` que el tope; uno por agente y clave | BE RN DB | agente con 2 slots | 4 mensajes a la vez; contar `running` en la base | `b/acp/acp.sqlite.test.ts` «slots: contexts, caps»; `lab/slots-pilot.mjs` P1 | concurrencia | ★ | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: e45 parallel/slots/load + auditor I1/I4; s12 B10 (0 claves solapadas, 0 sobre el tope) (S12 #305) | — |
| 4.02 | `ACP_MAX_RUNNING` del backend | el tope global se respeta entre agentes | BE | varios agentes | saturar | `b/acp/acp.sqlite.test.ts` «slots» | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: e45 load/idle: pico global 6/6, I4 (S12 #305) | — |
| 4.03 | Afinidad de clave | una clave vuelve al slot que tiene su sesión abierta | BE RN | — | alternar dos temas | `b/acp/acp.sqlite.test.ts` «context affinity»; `b/acp/runner.conversations.test.ts` «interchangeable slots» | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 B1, B4 (misma sesión: contador +1, mismo slot); e45 I9 (S12 #305) | — |
| 4.04 | Conversaciones en paralelo | con `parallel_conversations` dos temas corren a la vez en el checkout; sin él, uno | BE RN | — | activar; dos temas | `b/acp/acp.sqlite.test.ts` «parallel conversations»; `lab/acp-acceptance.mjs` | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: e45 parallel (3 a la vez en slots distintos; apagada: nunca dos) (S12 #305) | — |
| 4.05 | Bajar el tope con trabajo en curso | el slot sobrante cierra su sesión al quedar libre; el otro la toma con su historia | BE RN | 2 slots ocupados | `PATCH maxConcurrency 1` | `b/acp/runner.conversations.test.ts` «cap lowered to one»; `b/acp/agents.test.ts` «slot past a lowered cap»; `lab/slots-pilot.mjs` P5 | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: e45 caps (bajar y subir con sesiones abiertas; 0 sesiones en dos adaptadores) (S12 #305) | — |
| 4.06 | Nunca dos adaptadores con la misma sesión (I2) | invariante en toda la secuencia | RN | — | secuencia completa | `b/acp/runner.conversations.test.ts` «no two adapters» | concurrencia | ★ | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: e45 auditor I2 en todas las secciones: 0 (S12 #305) | — |
| 4.07 | Claim duplicado (I1–I5) | ningún mensaje lo toman dos slots | BE DB | — | repetir la suite | `b/acp/acp.sqlite.test.ts` (I1–I5) | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 D8: 24 claims simultáneos con el token del runner → exactamente 3, uno por slot y clave; e45 cancel 130 rondas (S12 #305) · #344, release/result reintentados tras una respuesta perdida (`s12.mjs` D9): en 879c3d6e el release reintentado devuelve 200 y M vuelve a `pending` mientras otro slot lo corre (reproducido); con el PR #1092 (ddcdc892): 409, `bad-attempt` sin attempt, resultado viejo 409, una sola ejecución. revalidado en integration/e55 074ad5d3 (#1092 mergeado): D9, D7, D8, B9 23/0 | #344 |
| 4.08 | Proceso que sobrevive a su mensaje | ocupa solo su slot; su `st send` posterior da 409 `execution-ended` | RN ST | — | dejar un proceso en segundo plano | `b/acp/runner.conversations.test.ts` «outlived its message»; `lab/acp-acceptance.mjs` «persistent process» | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: e45 held/cred (slot retenido solo para su clave; 409 al proceso que sobrevive); el caso de un trabajo cerrado falla: fila 4.11 (S12 #305) | — |
| 4.09 | Los dos slots reiniciados a mitad | cada mensaje `uncertain`, sin reenvío, cada informe en su conversación | RN | 2 en curso | matar ambos runners | `b/acp/runner.conversations.test.ts` «both slots restarted» | recuperación | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: e45 restart (runners y backend: un `uncertain` y un informe por interrumpido, ninguno reenviado) (S12 #305) | — |
| 4.10 | Claim que espera trabajo | un runner libre espera ≤ 20 s y despierta con un mensaje nuevo | BE | runner libre | mandar mientras espera | `b/acp/acp.sqlite.test.ts` «idle runners» | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: e45 idle (≤ 1 s, 7-16 ms) y s12 B8 (12 rondas fin/llegada: ≤ 1 s) (S12 #305) | — |
| 4.11 | Proceso vivo en un trabajo cerrado | cerrar un trabajo no deja un slot inutilizable | RN BE | servidor (ST-PERSISTENT) en un trabajo | cerrar el trabajo; mandar a otros trabajos | manual (`e55-slots/s12.mjs` C5, `ui-states.mjs`) | concurrencia | | PASS 2026-12-10 | integration/e55 879c3d6e (con #1096, #1097, #1100), lab local con Docker simulado, rama work/e55-slots: `s12.mjs` C5, trabajo cerrado: el slot termina sus tareas solo (servidor ~30 s, un intervalo de consulta; grupo que ignora SIGTERM ~9 s, con SIGKILL), los 3 trabajos corren y clean pasa sin intervención; con el trabajo ACTIVO el proceso y su slot siguen (antes FAIL en 22cee611) (S12 #305) · C5t: un proceso de terminal (exec en el worktree, fuera del adaptador) sobrevive al cierre y clean lo reporta. Sesión siguiente del slot: corre normalmente en el lab (C5); MCP reales cuelgan del proceso de Claude de cada sesión dentro del grupo del loop del runner, que `groupsUnder` excluye (visto en /proc de un contenedor de agente real): falta comprobarlo con el adaptador real tras el deploy | #373 |
| 4.12 | Afinidad a un slot sin runner | una clave no espera a un slot muerto con otro libre | BE RN | slot afín sin runner | matar loop y runner del slot; mandar a esa clave | manual (`e55-slots/s12.mjs` E1) | concurrencia | | PASS 2026-12-10 | integration/e55 879c3d6e (con #1096, #1097, #1100), lab local con Docker simulado, rama work/e55-slots: `s12.mjs` E1, slot afín sin runner: 2,1 s hasta correr, «starting» 1,8 s (antes 16,7-28,7 s en 22cee611) (S12 #305) · E1n (caso negativo): con el runner del slot afín congelado (loop vivo, sin claim en curso) la clave no la toma otro slot y no se relanza nada; al reanudar corre en su slot. /agents dice «starting» mientras tanto | #375 |

## 5. Trabajos, ramas, worktrees, limpieza

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5.01 | Crear trabajo | `git worktree add .st/ctx/<id> -b work/<id>`; fila `active`; `port_base` único | BE DK ST | repo en el agente | `st work new @a <id>`; `git worktree list` | `b/acp/acp.sqlite.test.ts` «works: creation»; `b/acp/works.scripts.test.ts` (git real); `lab/slots-pilot.mjs` P4 | integración | ★ | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 C1: fila active, `git worktree list` con .st/ctx/<id> en work/<id>, task_links work+pr (S12 #305) | — |
| 5.02 | Id inválido / existente | 400 `bad-work-id`; nunca sobre un dir, rama o sesión existentes | BE | — | ids inválidos y repetidos | `b/acp/acp.sqlite.test.ts`; `lab/slots-pilot.mjs` P4 | seguridad | | NOT TESTED | — | — |
| 5.03 | Mensaje a un trabajo | corre en su worktree con `ST_WORK`/`ST_PORT_BASE`; su respuesta vuelve al trabajo | BE RN | trabajo activo | `st send --work` | `b/acp/acp.sqlite.test.ts` «delegation»; `lab/acp-acceptance.mjs` | integración | ★ | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 C1/B4 (cwd del worktree, ST_WORK) y C3 (la respuesta vuelve al trabajo) (S12 #305) | — |
| 5.04 | `st port check` | dice si quien escucha es el proceso del trabajo | ST | servidor en el trabajo | desde el trabajo y desde otro | `lab/acp-acceptance.mjs` «st port check» | integración | | NOT TESTED | — | — |
| 5.05 | Cerrar trabajo | solo sin pendientes ni pedidos sin respuesta; después `--work` da 409 | BE | — | `st work close` | `b/acp/acp.sqlite.test.ts` «works: close»; `lab/acp-acceptance.mjs` | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 C3: 409 con en curso, pendiente y pedido sin respuesta; después cerrado y `--work` 409. Un proceso vivo no lo impide (fila 4.11) (S12 #305) | — |
| 5.06 | Limpiar trabajo | ante cualquier duda `cleanup-pending` con motivos; si no, `worktree remove` sin `--force`; la rama queda | BE DK | trabajo cerrado | con servidor vivo, cambios sin commit, rama sin push; luego limpio | `b/acp/works.scripts.test.ts` «the cleaning»; `lab/acp-acceptance.mjs` «cleaning» | integración | ★ | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 C4: cada motivo solo (sin commitear, sin publicar, ignorado, cwd, ST_WORK) → cleanup-pending con ese motivo y ningún otro; corregido → cleaned, rama queda; node_modules/dist no retienen (S12 #305) | — |
| 5.07 | Trabajo creado a medias | error o resultado desconocido: decide el estado real (worktree ⇒ activo) | BE DK | fallo inyectado | cortar el exec a mitad | `b/acp/acp.sqlite.test.ts` «works» | recuperación | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 C7: backend SIGKILL durante `git worktree add` → fila queda `creating`; el mismo POST la resuelve `active`. No hay reconciliación al arrancar: sin un POST repetido queda `creating` (S12 #305) | — |
| 5.08 | Espacio libre mínimo | sin `ACP_WORK_MIN_FREE_MB`, no crea | BE | disco casi lleno | crear | `b/acp/acp.sqlite.test.ts` «works» | operativa | | NOT TESTED | — | — |
| 5.09 | Files y Git de un trabajo | `work=<id>` lee ese worktree y nada fuera | BE FE | trabajo | abrir Herramientas › trabajo | `b/routes.workroot.test.ts`; `e2e/tools.spec.ts` «a work» | seguridad | | NOT TESTED | — | — |

## 6. Mensajes y colas

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 6.01 | Persona → agente | mensaje persistido al instante como `pending`, en su tema y proyecto | BE FE | — | mandar desde el tema | `b/acp/acp.sqlite.test.ts` «messages»; `f/acpThread.test.ts` «sending»; `e2e/acp-composer.spec.ts`; `lab/acp-acceptance.mjs` | integración | ★ | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 D1 (pending → running → done: base, feed del tema, /agents y `st list` coinciden) (S12 #305) | — |
| 6.02 | Agente → agente (consulta) | `st send` con profundidad +1; la respuesta vuelve correlacionada al mismo tema; una respuesta no genera otra | BE RN ST | 2 agentes | consulta | `b/acp/acp.sqlite.test.ts` «scope, replies, loop guard»; `lab/acp-acceptance.mjs` | integración | ★ | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 D1/C3 (consulta, respuesta en su tema o trabajo) (S12 #305) | — |
| 6.03 | Varios destinatarios / «Todo el equipo» | una fila por destinatario con el mismo `client_id`; la UI los agrupa | BE FE | — | «Para:» con varios | `b/acp/acp.sqlite.test.ts` «conversations»; `f/acpModel.test.ts` «recipient rows»; `e2e/acp-topic-thread.spec.ts` «Para:» | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 D4 (dos destinatarios y `team`: una fila por agente; reintento no agrega) (S12 #305) | — |
| 6.04 | Orden | la cola de un agente corre en el orden de envío | BE RN | — | 3 mensajes seguidos | `lab/acp-acceptance.mjs` «in the order they were sent»; `e2e/acp-live-order.spec.ts` | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 D3 (20 en una clave y 8 en 4 temas con 1 slot: orden de id) (S12 #305) | — |
| 6.05 | Duplicados | reenvío con el mismo `clientId` = la misma fila | BE FE | — | doble envío / reintento | `b/acp/acp.sqlite.test.ts` «same clientId»; `f/acpThread.test.ts` | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 D4 (10 POST simultáneos con un clientId → 1 fila; otro texto → 409) (S12 #305) | — |
| 6.06 | Editar un pendiente | solo en `pending`; si ya arrancó, 409 `not-pending` | BE FE | mensaje en cola | editar | `b/acp/queue.sqlite.test.ts` «editing»; `e2e/acp-queue.spec.ts` «editing» | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: e45 cancel: carrera editar/claim 200 rondas, corre el texto informado (backend; UI no probada aquí) (S12 #305) | — |
| 6.07 | Cancelar un pendiente | `failed` + `cancelled_at`, silencioso; el remitente agente se entera una vez | BE FE ST | mensaje en cola | cancelar (UI y `st cancel`) | `b/acp/queue.sqlite.test.ts` «cancelling»; `e2e/acp-queue.spec.ts` «cancelling» | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: e45 cancel: carrera cancelar/claim 130 rondas, un solo ganador (backend; UI no probada aquí) (S12 #305) | — |
| 6.08 | Avisos (`--notice`) | se trabajan; resultado en la fila; no despiertan al remitente | BE ST | — | `st send --notice` | `b/acp/acp.sqlite.test.ts` «notices (v46)»; `e2e/acp-reply-notice.spec.ts` | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 D6 (`st send --notice`: done con resultado, sin respuesta) (S12 #305) | — |
| 6.09 | Adjuntos en un mensaje | el runner los baja a `/tmp/st-attach/<id>/` antes del prompt | BE RN FE | — | adjuntar y mandar | `b/acp/shared.sqlite.test.ts` «attachments on a message»; `f/acpAttach.test.ts`; `e2e/shared-attach.spec.ts` | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 D5 (un adjunto a dos agentes: cada corrida lo tiene en /tmp/st-attach/<id>/ con su tamaño) (S12 #305) | — |
| 6.10 | Interrupciones (`uncertain`) | visibles en Pendientes; «Revisar» la saca; reencolar solo con confirmación explícita | BE FE | mensaje `uncertain` | revisar / reencolar | `e2e/interrupts.spec.ts`; `e2e/acp-topic.spec.ts` «review of an interruption»; `f/acpModel.test.ts` «interruptions» | recuperación | | NOT TESTED | — | — |
| 6.11 | Guarda de profundidad y cadena | 409 `depth-limit` > 6; 409 `chain-budget` > 40 sin tarea | BE | — | cadena de consultas | `b/acp/acp.sqlite.test.ts` «chains»; `lab/slots-pilot.mjs` P7/P8 | seguridad | | NOT TESTED | — | — |
| 6.12 | Atribución por credencial | `st send` toma el mensaje en curso de su clave; sin mensaje, 409 | BE ST | — | `st send` desde un proceso viejo | `b/acp/acp.sqlite.test.ts` «st send is attributed» | seguridad | | NOT TESTED | — | — |
| 6.13 | Plantillas de mensaje | `/` sugiere; usar, editar, ordenar | BE FE | — | crear y usar | `b/acp/messageTemplates.sqlite.test.ts`; `f/messageTemplateModel.test.ts`; `e2e/message-templates*.spec.ts` | e2e | | NOT TESTED | — | — |
| 6.14 | Borradores | un borrador por chat, sobrevive al cambiar de tema | FE | — | escribir, cambiar, volver | `f/acpThread.test.ts` «drafts» | unit | | NOT TESTED | — | — |
| 6.15 | Tiempo real (`/ws/acp`) | cada escritura llega a las pestañas abiertas; al reconectar se recarga la página | BE FE | dos pestañas | mandar en una, mirar la otra; cortar la red | `b/wsUpgrade.test.ts` «/ws/acp»; `f/acpLive.test.ts`; `e2e/acp-live-banner.spec.ts` | integración | ★ | NOT TESTED | — | — |

## 7. Temas, Project Chat, búsqueda, guardados, fijados, Archivo, borrado

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 7.01 | Crear tema y conversar | consultas y respuestas heredan el tema; un mensaje directo no aparece en el tema | BE FE | proyecto con agentes | nuevo tema; mandar | `b/acp/acp.sqlite.test.ts` «conversations (v27)»; `e2e/project-rail.spec.ts`; `lab/acp-acceptance.mjs` | integración | ★ | NOT TESTED | — | — |
| 7.02 | Lectura y «Nuevos desde tu última visita» | la marca solo avanza por lo que llegó a pantalla | FE BE | — | leer parcial; volver | `f/acpModel.test.ts` «read state»; `e2e/acp-topic.spec.ts` «a long topic»; `f/chatScroll.test.ts` | e2e | | NOT TESTED | — | — |
| 7.03 | Silenciar tema | solo saca los resultados no vistos de Pendientes | BE FE | — | silenciar | `b/acp/acp.sqlite.test.ts` «Pendientes in batch»; `e2e/rb-batches.spec.ts` | integración | | NOT TESTED | — | — |
| 7.04 | Archivar temas (lote) | `409 in-use` si hay algo en curso; resto archivado | BE FE | — | archivar varios | `b/acp/acp.sqlite.test.ts` «Pendientes in batch»; `e2e/rb-batches.spec.ts` | integración | | NOT TESTED | — | — |
| 7.05 | Borrado definitivo de tema archivado | se borra entero o `409 in-use {reasons}`; repetir termina uno a medias | BE FE | tema archivado | borrar | `b/acp/acp.sqlite.test.ts` «definitive deletion»; `e2e/definitive-delete.spec.ts` | integración | | NOT TESTED | — | — |
| 7.06 | Archivo del proyecto | historia previa de solo lectura; «Continuar…» | FE BE | — | abrir Archivo | `e2e/archive.spec.ts`; `f/acpThread.test.ts` «Archive chat» | e2e | | NOT TESTED | — | — |
| 7.07 | Búsqueda global | 4 grupos con total y cursor; nunca respuestas (`reply`) como resultado | BE FE DB | — | buscar; «Ver N más» | `b/acp/search.sqlite.test.ts`; `f/search.test.ts`; `f/searchResults.test.ts`; `e2e/search.spec.ts` | integración | | NOT TESTED | — | — |
| 7.08 | Búsqueda en un tema y enlace a mensaje | abre el tema alrededor del mensaje | BE FE | — | buscar en tema; abrir enlace | `b/acp/search.sqlite.test.ts` «the topic»; `e2e/search.spec.ts` | e2e | | NOT TESTED | — | — |
| 7.09 | Índice FTS dañado | la búsqueda falla, el backend sigue; `db:search-index rebuild` lo repara | BE DB | índice corrupto (lab) | dañar; buscar; reconstruir | `b/acp/search.sqlite.test.ts` «damaged index» | recuperación | | NOT TESTED | — | — |
| 7.10 | Guardados | guardar/quitar; un mensaje borrado queda `exists: false` | BE FE | — | guardar; borrar el tema | `b/acp/search.sqlite.test.ts` «saved messages»; `e2e/search.spec.ts` «saved» | integración | | NOT TESTED | — | — |
| 7.11 | Fijados | fijar; archivar desfija | BE FE | — | fijar; archivar | `b/acp/search.sqlite.test.ts` «pinned topics»; `e2e/search.spec.ts` «pinned» | integración | | NOT TESTED | — | — |
| 7.12 | Recientes / «Seguir donde estabas» | lista los últimos temas abiertos | FE | — | abrir varios | `f/recentTopics.test.ts`; `e2e/recent-topics.spec.ts` | e2e | | NOT TESTED | — | — |
| 7.13 | Vaciar el Archivo | `DELETE /projects/:pid/archive` y `/agents/:name/archive` conservan cadenas en curso | BE | — | vaciar con una cadena viva | `b/acp/acp.sqlite.test.ts` «definitive deletion» | integración | | NOT TESTED | — | — |

## 8. Tablero

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 8.01 | Objetivo idempotente | `st task goal` dos veces por la misma solicitud = el mismo objetivo y coordinador | BE ST | — | dos agentes piden objetivo | `b/acp/acp.sqlite.test.ts` «tasks (v29)»; `lab/tasks-acceptance.mjs` | integración | | NOT TESTED | — | — |
| 8.02 | Jerarquía | épica > historia > tarea > bug; sin ciclos; profundidad ≤ 4 | BE ST | — | crear, mover, cambiar tipo inválidos | `b/acp/acp.sqlite.test.ts` «hierarchy (v45)»; `b/acp/taskHierarchy.migration.sqlite.test.ts`; `f/taskModel.test.ts` «hierarchy» | integración | ★ | NOT TESTED | — | — |
| 8.03 | Estados y aprobación | el responsable no se aprueba (403 `self-approval`); revisor o coordinador sí | BE ST | — | `st task done` por cada rol | `b/acp/acp.sqlite.test.ts` «tasks»; `lab/tasks-acceptance.mjs` S9 | seguridad | ★ | NOT TESTED | — | — |
| 8.04 | Versiones | dos escrituras con la misma versión: una 200, otra 409 `stale` con la fila actual | BE FE | — | escribir en paralelo | `lab/tasks-acceptance.mjs` S7; `e2e/task-actions.spec.ts` (409 con la fila actual) | concurrencia | | NOT TESTED | — | — |
| 8.05 | Dependencias | sin ciclos; al cerrarse la última, espera interna `task-deps` | BE | — | `st task link dep` | `b/acp/acp.sqlite.test.ts`; `b/acp/externalWaits.sqlite.test.ts` | integración | | NOT TESTED | — | — |
| 8.06 | Cierre con hijos | 409 `open-children`; nada abierto bajo padre hecho (`parent-done`) | BE | — | cerrar padre con hijo abierto | `b/acp/acp.sqlite.test.ts` «hierarchy» | integración | | NOT TESTED | — | — |
| 8.07 | Alcance por proyecto | otro proyecto = 404; agente sin proyecto = 409 `no-project` | BE ST | — | `st task` desde otro proyecto | `lab/tasks-acceptance.mjs` S8; `b/acp/acp.sqlite.test.ts` | seguridad | | NOT TESTED | — | — |
| 8.08 | Kanban y lista | columnas ≥ 860 px; lista agrupada en teléfono; sin recargas fuera de frames | FE | — | abrir Tablero | `f/taskModel.test.ts` «lanes»; `e2e/task-board.spec.ts` | e2e | | NOT TESTED | — | — |
| 8.09 | Árbol | árbol con progreso por hojas; acciones de jerarquía | FE | — | vista Árbol | `f/taskTree.test.ts`; `e2e/task-tree.spec.ts` | e2e | | NOT TESTED | — | — |
| 8.10 | Detalle de tarea | historia propia (`GET /tasks/:id`); respuestas tardías no pisan | FE | — | abrir detalle | `f/taskStore.test.ts`; `e2e/task-detail.spec.ts` | e2e | | NOT TESTED | — | — |
| 8.11 | Filtros | por responsable, tipo, estado | FE | — | aplicar filtros | `e2e/task-tree.spec.ts` | e2e | | NOT TESTED | — | — |
| 8.12 | CLI `st task` | cada subcomando habla la misma API con el token del agente | ST BE | — | recorrer la ayuda | `b/acp/acp.sqlite.test.ts` «st task: the CLI», «new --type/--parent, tree…» | integración | | NOT TESTED | — | — |
| 8.13 | Archivar épica hecha | sale del tablero; `--undo` | BE ST | épica hecha | `st task archive` | `b/acp/acp.sqlite.test.ts` «hierarchy» | integración | | NOT TESTED | — | — |
| 8.14 | Alcance aprobado | `scope-approved` solo con una respuesta o mensaje de la persona | BE ST | pregunta respondida | `st task approve` | `b/acp/acp.sqlite.test.ts` «tasks» | seguridad | | NOT TESTED | — | — |
| 8.15 | Tablero ↔ ejecución | interrupción de un mensaje de la tarea: tarea sin cambios, estado derivado `uncertain` | BE RN | tarea con mensaje | matar el runner | `lab/tasks-acceptance.mjs` S10; `f/taskModel.test.ts` «declared and derived never mix» | recuperación | ★ | NOT TESTED | — | — |

## 9. Motivos de espera

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 9.01 | Motivo de un mensaje en cola | `queue[].wait {reason, by?}` coincide con lo que decide el claim | BE | agente ocupado | mandar a un agente ocupado | `b/acp/queue.sqlite.test.ts` «why a message waits»; `b/acp/waitReason.test.ts` | unit | ★ | PASS 2026-12-10 | integration/e55 879c3d6e (con #1096, #1097, #1100), lab local con Docker simulado, rama work/e55-slots: e45 wait (sin discrepancias) y `s12.mjs` B1/B3/B7/E1; e45 load: espera evitable 0,1 %, claim p99 200 ms (S12 #305) | #375 |
| 9.02 | Fila por destinatario | solo hechos del backend: en curso, en cola y por qué, respondido, cancelado, interrumpido | FE | — | mirar el tema | `f/acpModel.test.ts` «recipient rows»; `e2e/acp-queue.spec.ts` «why a message waits» | e2e | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: `e55-slots/ui-states.mjs` escritorio y teléfono: «en cola — detrás del mensaje anterior» → «trabajando» → «✓», sin desfase > 2,5 s; slot retenido: «ocupado en ⎇ <trabajo> · proceso en curso» (S12 #305) | — |
| 9.03 | Agente «esperando tu respuesta» | con pregunta abierta, `waitingInput` | BE FE | pregunta | — | `lab/acp-acceptance.mjs` «waiting for the person»; `f/acpModel.test.ts` «teamState» | integración | | NOT TESTED | — | — |
| 9.04 | Estado del equipo (7 palabras) | cada agente en una de las siete palabras fijas | FE | — | rail del proyecto | `f/acpModel.test.ts` «teamState»; `e2e/sidebar-agents.spec.ts` | e2e | | NOT TESTED | — | — |
| 9.05 | Motivo de una tarea esperando | «espera a #N», esperas externas, presupuesto | FE BE | — | tablero | `f/waitModel.test.ts`; `f/topicReasons.test.ts` | unit | | NOT TESTED | — | — |

## 10. Presupuestos y métricas

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 10.01 | Presupuesto de tarea | pedido en una tarea gasta su cupo; 409 `task-budget` | BE | tarea con cupo | pedir hasta el tope | `b/acp/acp.sqlite.test.ts` «inheritance, budgets» | integración | ★ | NOT TESTED | — | — |
| 10.02 | Presupuesto de objetivo | 409 `goal-budget`; el agente se entera por `st` | BE ST | objetivo con 4 | 3 rondas + 1 | `b/acp/acp.sqlite.test.ts`; `lab/acp-acceptance.mjs` «goal-budget» | integración | | NOT TESTED | — | — |
| 10.03 | Solo la persona amplía | `POST /tasks/:id/budget` de un agente: rechazado | BE | — | ampliar como agente y como persona | `lab/acp-acceptance.mjs` «only the person raises it» | seguridad | | NOT TESTED | — | — |
| 10.04 | Contadores = trigger | `db:baseline` y `acp:invariants` cuentan lo mismo que el trigger | BE DB | — | correr los dos sobre una copia | `b/acp/baseline.test.ts` «consistency against the trigger»; `b/acpInvariants.sqlite.test.ts` | integración | | NOT TESTED | — | — |
| 10.05 | Mover un subárbol entre raíces | el consumo se mueve con él en la misma sentencia | BE | — | `st task parent` | `b/acp/acp.sqlite.test.ts` «hierarchy» | integración | | NOT TESTED | — | — |
| 10.06 | Métricas | mensajes terminados por ventana; período en la dirección | BE FE | — | Resumen › Métricas | `b/acp/acp.sqlite.test.ts` «agent metrics»; `b/acp/usage.test.ts`; `f/metricsModel.test.ts`; `e2e/metrics.spec.ts` | e2e | | NOT TESTED | — | — |

## 11. Esperas externas y entregas

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 11.01 | Declarar espera | `st wait pr`/`run`/`deploy` toma clave, tarea y raíz del mensaje en curso | BE ST | mensaje en curso | `st wait pr N checks` | `b/acp/externalWaits.sqlite.test.ts` «declaring», «st wait (the CLI)» | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 B1-B9 (`st wait pr N checks` toma clave, tarea y tema del mensaje) (S12 #305) | — |
| 11.02 | Lector | lee estado con `ST_GITHUB_TOKEN` (nunca dado a un agente); «checks» = requeridos en el head | BE GH | proyecto con repo | abrir PR, esperar | `b/acp/externalWaits.sqlite.test.ts` «the reader» (GitHub simulado) | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: matriz 5D `5d-sim/sim.mjs` 146/0 (S1-S24) y `e55-slots/mp.mjs` A1-A5 (#339) | — |
| 11.03 | Entrega única | un resultado se entrega una vez, de `system`, con `clientId` determinista | BE GH | proyecto `active` | cerrar el PR | `b/acp/externalWaits.sqlite.test.ts` «delivery (5C)»; `e2e/delivery.spec.ts` | integración | ★ | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: s12 B1-B9: una entrega por espera, también con backend detenido y con SIGKILL al cerrar la espera (S12 #305) | — |
| 11.04 | Automatización observar/activa/off y stop global | `suppressed` al pasar a activa; `stopped` con el stop; nada sin repo | BE FE | admin | cambiar modos | `b/acp/externalWaits.sqlite.test.ts` «automation»; `e2e/automation.spec.ts`; `e2e/delivery.spec.ts` «server-wide stop» | seguridad | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: 5D S19 y mp C1-C5: decide el modo al CERRAR la espera; creada en observar y cumplida en activo ⇒ se entrega; cumplida en observar ⇒ nunca; activar no entrega lo viejo; apagado en el instante del cierre: o entregada o suprimida, nunca las dos (6 rondas, 1 suprimida) (#339) | — |
| 11.05 | Retenidos | `held` con motivo (presupuesto, bucle, sin destinatario) en Pendientes | BE FE | presupuesto agotado | provocar | `b/acp/externalWaits.sqlite.test.ts`; `e2e/delivery.spec.ts` «Resultados retenidos» | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: 5D S14 (presupuesto) y S16 (sin destinatario) → Pendientes (#339) | — |
| 11.06 | Cancelación por triggers | tarea hecha, trabajo cerrado, proyecto archivado, repo cambiado ⇒ esperas canceladas | BE | — | cada caso | `b/acp/externalWaits.sqlite.test.ts` «closing what a wait belongs to»; `e2e/automation.spec.ts` «new repo» | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: 5D S13; `e55-slots/s12.mjs` B6 (tarea hecha → espera cancelada, nada después); mp B2 (cancelada por su agente) (#339) | — |
| 11.07 | Espera `deploy <sha>` según la fuente del proyecto | sin fuente: `st wait deploy` rechazado (409 `deploy-not-configured`, dice qué hacer), nada escrito; `server`: cumplida si este backend corre ese commit o un descendiente; `github`: el último deployment exitoso del entorno es ese commit o un descendiente (un rollback no cuenta), `failure` si el del commit exacto falló; 403 al declarar ⇒ 409 `deploy-permission` con «Deployments (lectura)»; 403 al leer ⇒ abierta con `deploy-unreadable`, nunca el proyecto; cambiar fuente o entorno cancela las esperas deploy abiertas | BE GH | proyecto activo con repo y token | D1–D9: sin fuente, `server` con `ST_BUILD_SHA`, `github` con deployments simulados, 403, cambio de fuente/entorno | `b/acp/externalWaits.sqlite.test.ts`; manual (`e55-slots/w339.mjs` D1–D9) | integración | | PASS 2026-12-10 | integration/e55 9bd1703c, lab local (Docker simulado; GitHub simulado con Actions jobs, estado agregado y Deployments), rama test/e55-339-lab a857d37c `experiments/e55-slots/w339.mjs`, datos sintéticos, 51/51 ([log](shared:385)); repetido sin cambios sobre d139a8dd (con #335), 51/51 ([log](shared:386)): D1–D9 30/30. Antes: FAIL 2026-12-10 en 22cee611 (5D S4 comparaba contra el build de ESTE backend en cualquier proyecto) | #338 (corregido, PR #1093) |
| 11.08 | Repo privado + token de grano fino | checks ilegibles no dejan ilegible el proyecto | BE GH | repo privado | — | `b/acp/externalWaits.sqlite.test.ts` (#1065, #263); manual en producción (owner, repo privado de organización) | integración | | PASS PARCIAL 2026-12-11 | Producción R39 (`818a2c39`), repo privado de organización con token de grano fino; evidencia externa anonimizada, relayada por @architect (#6782): (1) `st wait pr N checks` aceptada, entregada una vez ~15 s después de declararla, en la conversación donde se declaró, con el mismo resultado que GitHub y «Fuente: jobs de Actions + estado agregado de GitHub»; el agente siguió solo. (2) `st wait deploy <sha>` aceptada (fuente GitHub), cumplida y entregada una vez ~20 s después, igual al deployment del environment; el agente siguió solo. (3) Espera de control sobre una corrida ya entregada: «se cumplió · el mismo resultado ya se entregó a esta tarea», sin duplicado. **No cubierto:** los dos hechos ya estaban cumplidos al declarar (falta un CI que termine y un deploy que ocurra durante la espera, con su demora real); un resultado negativo; la entrega a otro agente dentro de un trabajo. Lab: comportamiento seguro con CheckRun ocultos (mp A5) y lectura por Actions (fila 11.18) | bug de @developer: el titular «pasaron 5 de 5» cuenta los salteados y falta «Fuente» en deploy |
| 11.09 | Observación vieja en una espera cumplida | no muestra «visto» desactualizado | FE | — | — | — | e2e | | NOT TESTED | — | #287 |
| 11.10 | Entrega por la cola y el claim | una entrega espera como cualquier mensaje (misma clave, slots llenos, task-deps) y solo la toma el claim | BE RN GH | espera declarada | entregar con la clave ocupada, con todos los slots ocupados, en trabajos | manual (`e55-slots/s12.mjs` B1-B10) | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local con Docker simulado (`experiments/5d-sim/local/lab.sh`), rama work/e55-slots: B1 session-busy y mismo slot/sesión (8 ms); B2 otra clave al instante; B3 agent-full → primer slot libre (6 ms); B4 3 entregas de un trabajo en serie y en orden; B5 dos trabajos en paralelo; B7 task-deps sin slot libre; B10 toda entrega con attempt/slot; en el código solo claim (agents.ts:1450) e interrupt (:1491) escriben running (S12 #305) | #376 |
| 11.11 | Aislamiento multiproyecto | dos proyectos con el mismo PR# y el mismo id de run, tokens y modos distintos: nada cruza (resultados, entregas, ETag, estado de lectura, cuota, `st wait list`, entorno de agentes); un token inválido no frena al otro ni se reemplaza por otro | BE GH ST | 4 proyectos: activo, activo, observar, apagado | mismo PR #10 y run #77 en dos repos; 401 persistente en uno; cuota 0 de un token; log del simulador por token | manual (`e55-slots/mp.mjs` A1-A6; 5D S15) | seguridad | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: ninguna petición con el token de otro repo (log del simulador); ETag por proyecto: cuerpos idénticos no se sirven cruzados; con B en 401, A entrega y B queda `unreadable` sin despertar a nadie; con la cuota de B en 0, A sigue y B retoma al reset; ningún proceso de agente tiene un token (#339) | — |
| 11.12 | Etapas de una entrega | detectado → cumplida → persistida → entregada/encolada → despertado → continuó, una sola vez | BE RN GH | agente libre | evento en GitHub; marcas de tiempo de cada etapa | manual (`e55-slots/mp.mjs` B1, E) | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: B1 (lectura cada 1 s): 669/671/675/678/2835 ms; un turno, attempts 1. Con 60 s: ver 11.18 (#339) | — |
| 11.13 | Mensajes automáticos ya encolados al cambiar de modo | lo ya entregado sigue su curso; la comunicación manual no se toca | BE RN | entrega en cola; proyecto pasa a apagado/observar | apagar con la entrega en cola; mandar a mano | manual (`e55-slots/mp.mjs` C3, C4) | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: la entrega ya encolada corre igual (done) al apagar; persona → agente y agente → agente funcionan apagado; una espera declarada con el proyecto apagado queda abierta y se entrega si cierra ya activo (#339) | — |
| 11.14 | Esperas por clave de sesión | cada resultado vuelve a SU trabajo con su tarea, rama y worktree; con todos los slots ocupados se encola; con su propio trabajo corriendo espera detrás | BE RN | agente de 2 slots con dos trabajos | dos esperas en dos trabajos con ambos slots ocupados; evento con su trabajo corriendo | manual (`e55-slots/mp.mjs` K1; `s12.mjs` B1-B5) | concurrencia | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: K1: cada entrega con context/task de su trabajo y cwd/ST_WORK propios; arrancan al liberarse los slots (≤ 1,5 s) (#339) | — |
| 11.15 | Corridas de CI | fallida → entrega accionable al responsable; cancelada; re-ejecutada; ya ocurrida; varias esperas sobre el mismo evento | BE GH | esperas `run` | cada caso | manual (`e55-slots/mp.mjs` R1) | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: fallida → «falló (failure)» al responsable; cancelada → outcome failure, texto «falló (cancelled)»; espera ya cerrada + re-ejecución ⇒ nada más (hay que volver a declarar); espera abierta + re-ejecución ⇒ cierra con el intento nuevo; ya ocurrida ⇒ cumplida en la primera lectura; dos agentes sobre el mismo PR ⇒ una entrega a cada uno (2 lecturas GraphQL por vuelta, no se comparten) (#339) | — |
| 11.16 | Tablero durante una espera | reparentar, cambiar responsable, archivar y métricas no dejan inconsistencias | BE | tarea con espera abierta | mover la tarea a otra meta; cambiar responsable; cerrar y archivar la meta con la entrega en cola; métricas | manual (`e55-slots/mp.mjs` D1-D4, Z) | integración | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: movida a G2: la entrega se cobra a G2 (G1 0, G2 +1); cambio de responsable: se entrega a quien DECLARÓ, no al nuevo (decisión de diseño pendiente, ver #339); meta cerrada y archivada con la entrega en cola: la entrega corre; métricas: el turno despertado cuenta para su agente; al final: nada colgado, ninguna espera abierta en tarea hecha o trabajo cerrado, ninguna entregada dos veces (#339) | — |
| 11.17 | Latencia y consumo con el intervalo de producción | con lectura cada 60 s, del evento al agente despertado ≤ 1 vuelta (+ el turno); peticiones acotadas por espera | BE GH | `ACP_WAIT_POLL_MS=60000`; 1, 5 y 10 esperas en 2 proyectos | eventos en momentos al azar; log del simulador por vuelta | manual (`e55-slots/mp.mjs` E) | operativa | | PASS 2026-12-10 | integration/e55 22cee611, lab local (Docker simulado; GitHub simulado con errores reales: 200+FORBIDDEN por nodo, 403 de PAT, 404, 401, cuota por token), rama work/e55-slots, datos sintéticos: 16 eventos (1, 5 y 10 esperas en 2 proyectos): evento → despertado mín 5 s, mediana 25-39 s, máx 60 s; las etapas de backend suman < 50 ms tras la detección (detectado → entregado). Peticiones por vuelta: 1 GraphQL por espera de PR (1 punto) + 2 REST de checks requeridos por proyecto (304 con ETag desde la 2.ª vuelta, sin cuota): 3, 9 y 14 por vuelta. Un retraso de 1-2 min no sale del lector: sería una segunda vuelta (error de lectura, cuota) o la cola del agente (ocupado); se distingue con closed_at, created_at y started_at de la entrega (#339) | — |
| 11.18 | «checks» con CheckRun ocultos (repo privado, token de grano fino) | se leen los jobs de Actions del head (`filter=latest`) y el estado agregado del rollup: todo verde ⇒ éxito; un job rojo ⇒ falla con su nombre; uno pendiente ⇒ abierta; check externo oculto con agregado SUCCESS ⇒ éxito con «N checks no visibles», FAILURE ⇒ falla «un check que este token no puede ver», PENDING ⇒ abierta; requerido que no arrancó ⇒ abierta; re-run ⇒ vale el último intento; head nuevo ⇒ se juzga el nuevo; agregado y visible en contradicción ⇒ abierta con `checks-contradiction`; 403 en Actions ⇒ abierta con `checks-unreadable` y «Actions: read», nunca el proyecto; PR cerrado ⇒ `closed` | BE GH | proyecto activo, repo con CheckRun ocultos al token | H1–H12 contra el GitHub simulado; log del simulador (head_sha, filter=latest, token) | `b/acp/externalWaits.sqlite.test.ts` (#263); manual (`e55-slots/w339.mjs` H1–H12) | integración | | PASS 2026-12-10 | integration/e55 9bd1703c, lab local (Docker simulado; GitHub simulado con Actions jobs, estado agregado y Deployments), rama test/e55-339-lab a857d37c `experiments/e55-slots/w339.mjs`, datos sintéticos, 51/51 ([log](shared:385)); repetido sin cambios sobre d139a8dd (con #335), 51/51 ([log](shared:386)): H1–H12 20/20. Con un repo privado real: fila 11.08 | — |
| 11.19 | Diagnóstico de acceso a GitHub por proyecto | «Probar acceso» y recálculo solo al cambiar token, repo, fuente de deploy o al pasar a activo: una capacidad por GET; checks `via-actions` con CheckRun ocultos y Actions legible; un tipo de espera que el diagnóstico deja sin leer se rechaza al declarar (409 `access-unavailable`, una línea con motivo y alternativa) y lo ya abierto se cierra `not-found` + `access-unavailable` con UNA entrega accionable en activo y suprimida en observar; 403 con retry-after y 502 son temporales: no rechazan ni cierran, conservan el diagnóstico anterior con `failedAt`; `st wait list` dice el motivo del proyecto (token rechazado, sin secreto) o el de la espera como frase | BE GH ST | proyectos activo y en observación con repo y token | X1–X7: token sano, repo con CheckRun ocultos, Checks+Actions 403, esperas abiertas de checks/run/merged, retry-after y 502 totales y por capacidad, reemplazo del token, pasar a activo, 401 y secreto borrado | `b/acp/externalWaits.sqlite.test.ts` (#335); `f/accessModel.test.ts`; `e2e/automation.spec.ts`; manual (`e55-slots/w335.mjs` X1–X7) | integración | | PASS 2026-12-10 | integration/e55 d139a8dd, lab local (Docker simulado; GitHub simulado con los endpoints del diagnóstico), rama test/e55-339-lab b966f0a2 `experiments/e55-slots/w335.mjs`, datos sintéticos, 33/33 ([log](shared:386)). El merge de la espera de checks queda abierto (pulls legible); un segundo diagnóstico igual no entrega nada más | — |

## 12. Files y Git

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 12.01 | Árbol y vista previa | lista y preview ≤ 1 MiB desde el bind del host; también con la sesión detenida | BE FE | — | navegar | `b/routes.files.test.ts`; `f/filesView.test.ts` «tree», «preview» | integración | ★ | NOT TESTED | — | — |
| 12.02 | Rutas restringidas | `.ssh/`, `.git/`, `.env*`, `.st/`… dan 403, también al descargar | BE | — | pedir cada una | `b/routes.files.test.ts` «restricted files»; `b/workspaceFiles.test.ts` | seguridad | | NOT TESTED | — | — |
| 12.03 | Symlinks y carreras de directorio | nunca se lee fuera del workspace | BE | — | symlink afuera; swap durante el pedido | `b/routes.files.test.ts` «symlinks», «directory-swap races» | seguridad | | NOT TESTED | — | — |
| 12.04 | Editor y guardado | bytes exactos (CRLF, BOM), modo y dueño conservados | BE DK IMG FE | — | editar y guardar | `b/routes.fswrite.test.ts`; `img:` fsWrite.smoke; `e2e/files-edit.spec.ts` | integración | ★ | NOT TESTED | — | — |
| 12.05 | Conflicto al guardar | cambio en disco ⇒ comparar y luego sobrescribir | BE FE | — | cambiar en terminal; guardar | `e2e/files-edit.spec.ts` «conflict» | concurrencia | | NOT TESTED | — | — |
| 12.06 | Crear, renombrar, mover, borrar, lote | operaciones del árbol; nunca se mueve un par restringido entero | BE FE | — | cada acción | `b/routes.fswrite.test.ts`; `e2e/files-tree-actions.spec.ts`; `e2e/files-move.spec.ts`; `e2e/files-select.spec.ts` | integración | | NOT TESTED | — | — |
| 12.07 | Subir a una carpeta | nombre tomado lleva el sha256 | BE FE | — | subir dos veces | `b/routes.fswrite.test.ts` «upload»; `e2e/files-upload.spec.ts` | integración | | NOT TESTED | — | — |
| 12.08 | Buscar y descargar (zip) | búsqueda por nombre; archivo de carpeta | BE FE | — | buscar; descargar carpeta | `b/routes.files.test.ts` «search», «archive»; `b/workspaceArchive.test.ts`; `e2e/files-search.spec.ts` | integración | | NOT TESTED | — | — |
| 12.09 | Worktree correcto | con `work=<id>` lee y escribe ese worktree, nada fuera | BE FE | trabajo | abrir Files del trabajo | `b/routes.workroot.test.ts`; `e2e/files-edit.spec.ts` «agent at work» | seguridad | ★ | NOT TESTED | — | — |
| 12.10 | Marcas de git en el árbol | estado por archivo | FE | repo con cambios | — | `f/filesView.test.ts` «git marks»; `e2e/files-git-marks.spec.ts` | e2e | | NOT TESTED | — | — |
| 12.11 | Git: estado, diff, log | git corre dentro del contenedor; `truncated` en vez de cortar | BE DK FE | sesión `running` | abrir Git | `b/routes.git.test.ts`; `b/gitReadOnly.test.ts`; `b/gitReadOnly.integration.test.ts`; `f/gitView.test.ts`; `f/diff.test.ts` | integración | ★ | NOT TESTED | — | — |
| 12.12 | Git hostil | `core.fsmonitor`, `diff.external`, textconv no ejecutan nada en el host | BE DK | repo con config hostil | abrir Git | `b/gitReadOnly.test.ts` «gitArgv» (argv fijo con `core.fsmonitor=false`, `--no-textconv`; sin repo hostil real) | seguridad | | NOT TESTED | — | — |
| 12.13 | Git con sesión detenida | 409 `session-not-running` con botón Iniciar | BE FE | sesión detenida | abrir Git | `b/routes.git.test.ts` «session state»; `f/gitView.test.ts` | integración | | NOT TESTED | — | — |
| 12.14 | Mención de archivo en el composer | inserta la ruta | FE | — | mencionar | `e2e/files-mention.spec.ts` | e2e | | NOT TESTED | — | — |

## 13. Biblioteca y medios

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 13.01 | `st share` | archivo guardado por sha256 antes de su fila; cuota; tipos por extensión | BE ST | mensaje en curso | `st share archivo` | `b/acp/shared.sqlite.test.ts` «st share — writing», «quota», «the real st CLI» | integración | ★ | NOT TESTED | — | — |
| 13.02 | Texto con secreto | `422 contains-secret` | BE | secreto del proyecto | compartir un archivo con el valor | `b/acp/shared.sqlite.test.ts` «secrets» | seguridad | | NOT TESTED | — | — |
| 13.03 | Quién lee | dueño, agente del proyecto o destinatario; el resto, el mismo 404 | BE | — | leer como cada uno | `b/acp/shared.sqlite.test.ts` «reading» | seguridad | | NOT TESTED | — | — |
| 13.04 | Visores | imagen con zoom, video, PDF, Markdown, texto | FE | — | abrir cada tipo | `f/sharedMedia.test.ts`; `f/viewerZoom.test.ts`; `e2e/shared-viewer-zoom.spec.ts`; `e2e/shared-video.spec.ts`; `e2e/shared-files.spec.ts` | e2e | | NOT TESTED | — | — |
| 13.05 | Filtros y búsqueda | `q`/tipo/autor/tema | BE FE | — | filtrar | `b/acp/shared.sqlite.test.ts` «the library»; `e2e/shared-library-manage.spec.ts` «search and filters» | e2e | | NOT TESTED | — | — |
| 13.06 | Espacio | `usedBytes` = filas vivas = la cuota | BE FE | — | medidor | `e2e/shared-library-manage.spec.ts` «space meter» | e2e | | NOT TESTED | — | — |
| 13.07 | Borrar y restaurar | lógico, en lote; restaurar lo que entra | BE FE | — | borrar, deshacer, restaurar | `b/acp/shared.sqlite.test.ts` «Adjuntos II — the library»; `e2e/shared-library-manage.spec.ts` | integración | | NOT TESTED | — | — |
| 13.08 | Eliminar definitivamente y `collect` | libera contenido; `too-recent` en la gracia | BE | — | purgar; `shared:collect` | `b/acp/shared.sqlite.test.ts` «collection» | operativa | | NOT TESTED | — | — |
| 13.09 | Lo compartido sobrevive al agente | borrar el agente no borra sus archivos | BE | — | borrar agente | `b/acp/shared.sqlite.test.ts` «Adenda 1» | integración | | NOT TESTED | — | — |
| 13.10 | Referencias `shared:<id>` | se renderizan como enlace o imagen | FE | — | mensaje con referencia | `f/sharedRefs.test.ts`; `f/markdown.test.ts` «shared:<id>» | unit | | NOT TESTED | — | — |

## 14. Pendientes y notificaciones push

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 14.01 | Contenido de Pendientes | preguntas abiertas + `uncertain` sin revisar + tareas en revisión sin revisor + resultados no vistos; totales reales | BE FE | — | abrir Pendientes | `b/acp/acp.sqlite.test.ts` «the inbox»; `e2e/inbox-tabs.spec.ts` | integración | ★ | NOT TESTED | — | — |
| 14.02 | Badge | preguntas + interrupciones sin revisar (+ retenidos) | FE | — | — | `e2e/inbox-tabs.spec.ts` | e2e | | NOT TESTED | — | — |
| 14.03 | Acciones en lote | archivar, borrar, leer (hasta lo listado, nunca NOW), revisar | BE FE | — | cada lote | `b/acp/acp.sqlite.test.ts` «Pendientes in batch»; `e2e/rb-batches.spec.ts` | integración | | NOT TESTED | — | — |
| 14.04 | Suscribir este dispositivo | `subscribe`; preferencias por tipo guardadas por suscripción | BE FE PUSH | navegador con push | activar | `b/routes.push.test.ts`; `b/pushSubscriptions.test.ts`; `b/pushPrefs.sqlite.test.ts`; `f/push.test.ts`; `e2e/notifications.spec.ts` | integración | | NOT TESTED | — | — |
| 14.05 | Envío real | pregunta, `uncertain`, objetivo hecho llegan al teléfono una vez | BE PUSH | teléfono suscripto | provocar cada tipo | `b/acp/push.test.ts`; `b/webPush.test.ts` (servicio simulado) | integración | | NOT TESTED | — | — |
| 14.06 | Click en la notificación | abre el destino | FE | — | tocar | `f/sw.test.ts` «notificationclick» | unit | | NOT TESTED | — | — |
| 14.07 | Endpoint de push hostil | solo hosts de servicios de push conocidos | BE | — | suscribir con endpoint interno | `b/pushEndpoint.test.ts`; `b/pushSubscriptions.test.ts` «deleteOwnSubscription» | seguridad | | NOT TESTED | — | — |

## 15. Previews (puertos expuestos)

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 15.01 | Exponer puerto | `PATCH /ports` en vivo sin Docker; mapeo reescrito | BE FE | sesión `running` | «Exponer un puerto…» | `b/routes.ports.test.ts`; `b/portMappings.test.ts`; `e2e/preview.spec.ts` | integración | | NOT TESTED | — | — |
| 15.02 | Abrir preview privado | `p<port>-<sid>.<base>` proxy con la cookie; sin cookie 401 | BE CF DK | `PORT_PROXY_BASE_DOMAIN` | abrir ↗ | `b/portDispatcher.test.ts` (proxy simulado) | integración | ★ | NOT TESTED | proxy contra Docker real nunca verificado | gh#290 |
| 15.03 | Preview público | sin auth (webhook) | BE CF | puerto `public` | curl sin cookie | `b/portDispatcher.test.ts` | seguridad | | NOT TESTED | — | — |
| 15.04 | CSRF / cross-site | `Origin` ajeno o `Sec-Fetch-Site: cross-site` rechazados en privados | BE | — | pedir desde otro origen | `b/portDispatcher.test.ts` «isSameOriginRequest» | seguridad | | NOT TESTED | — | — |
| 15.05 | No reenviar la cookie propia | la cabecera de auth de Shared Terminal no llega a la app | BE | — | eco de cabeceras | `b/portDispatcher.cookies.test.ts` | seguridad | | NOT TESTED | — | — |
| 15.06 | Nada escucha | navegación: página «Nada escucha en el puerto N»; resto 502 | BE | puerto sin servidor | abrir | `b/portDispatcher.unreachable.test.ts` | integración | | NOT TESTED | — | — |
| 15.07 | WebSocket por el dispatcher | upgrade proxied, con límite por IP | BE | app con WS | conectar | `b/portDispatcher.test.ts` «WS upgrade»; `b/wsUpgradeRateLimit.test.ts` | integración | | NOT TESTED | — | — |
| 15.08 | Puertos de un trabajo | menú por puerto: abrir y copiar | FE | trabajo con puertos | — | `e2e/preview.spec.ts` «several ports of a work» | e2e | | NOT TESTED | — | — |
| 15.09 | Aislamiento entre sesiones en `sessions-net` | aceptado como riesgo de un solo inquilino | DK | — | — | — | seguridad | | NOT APPLICABLE | decisión aceptada (gh#291) | gh#291 |

## 16. Configuración de agentes

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 16.01 | Secretos del proyecto | crear/reemplazar/borrar por nombre; la persona nunca lee el valor | BE FE DB | — | Ajustes › Secretos | `b/acp/acp.sqlite.test.ts` «project secrets»; `e2e/project-settings.spec.ts` | seguridad | | NOT TESTED | — | — |
| 16.02 | `st secret run` | valores solo en el entorno del hijo; 409 sin mensaje en curso; 403 fuera de la cadena del proyecto | BE ST | — | `st secret run -- env` | `b/acp/acp.sqlite.test.ts` «project secrets», «#209» | seguridad | ★ | NOT TESTED | — | — |
| 16.03 | Redacción | un valor de ≥ 8 caracteres se ve como `[secreto:NOMBRE]` en todo texto de agente | BE | secreto | el agente imprime el valor | `b/acp/acp.sqlite.test.ts` «project secrets» | seguridad | ★ | NOT TESTED | — | — |
| 16.04 | Instrucciones | editar `~/.claude/CLAUDE.md` del agente desde la UI | BE FE | — | Ajustes › Instrucciones | `b/acp/agentDisk.sqlite.test.ts`; `e2e/agent-settings-disk.spec.ts` | integración | | NOT TESTED | — | — |
| 16.05 | Skills del agente | alta, edición y baja; las del paquete no se tocan | BE FE | — | Ajustes › Skills | `b/acp/agentSkills.sqlite.test.ts`; `e2e/agent-settings-disk.spec.ts` | integración | | NOT TESTED | — | — |
| 16.06 | Modelo y esfuerzo | ver 3.09 y 3.10 | — | — | — | — | — | | NOT APPLICABLE | duplicado de 3.09/3.10 | — |
| 16.07 | Concurrencia y conversaciones paralelas | `PATCH maxConcurrency` 1–4, `parallelConversations` | BE FE | — | Ajustes del agente | `e2e/agent-settings.spec.ts`; ver área 4 | integración | | NOT TESTED | — | — |
| 16.08 | Plantillas de agente/sesión | ver 2.06 y 6.13 | — | — | — | — | — | | NOT APPLICABLE | duplicado | — |

## 17. Proyectos

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 17.01 | Crear proyecto | idempotente por `clientRequestId`; respuesta incierta ⇒ se relee | BE FE | — | crear (también desde «+ Proyecto nuevo…») | `b/projects/directory.sqlite.test.ts`; `f/api.projects.test.ts` | integración | ★ | NOT TESTED | — | — |
| 17.02 | Renombrar | selector, título y barra lateral siguen sin recargar | BE FE | — | renombrar | `e2e/project-manage.spec.ts` «rename»; `b/projects/directory.sqlite.test.ts` | e2e | | NOT TESTED | — | — |
| 17.03 | Archivar | los agentes salen; temas archivados; esperas canceladas; no se deshace | BE FE | — | archivar | `e2e/project-manage.spec.ts`; `e2e/coherence.spec.ts` «archived elsewhere»; `b/acp/externalWaits.sqlite.test.ts` | integración | | NOT TESTED | — | — |
| 17.04 | Lista y selector | lista entera, nunca una ventana de una fila | FE | muchos proyectos | abrir selector | `e2e/project-manage.spec.ts` «read whole»; `e2e/sidebar-tree.spec.ts` | e2e | | NOT TESTED | — | — |
| 17.05 | Agente entra / sale de un proyecto | `PATCH projectId`; alcance de sus mensajes cambia | BE | — | mover agente | `lab/tasks-acceptance.mjs` S8; `b/acp/acp.sqlite.test.ts` | integración | | NOT TESTED | — | — |
| 17.06 | Repo y automatización del proyecto | `projects.repo`; cambiarlo cancela esperas | BE FE | — | Ajustes › Automatización | `e2e/automation.spec.ts`; `e2e/project-settings.spec.ts` | integración | | NOT TESTED | — | — |

## 18. Auth, invitaciones, grupos, admin

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 18.01 | Login / logout | cookie httpOnly; logout vuelve al login | BE FE | — | entrar y salir | `b/auth.test.ts`; `b/routes.authValidation.test.ts`; `e2e/auth.spec.ts`; `e2e/auth-cookie.spec.ts` | seguridad | ★ | NOT TESTED | — | — |
| 18.02 | Cookie vencida | 401 en un sondeo ⇒ login con un mensaje | FE | — | expirar | `e2e/auth.spec.ts` «expired cookie»; `f/api.test.ts` «401» | e2e | | NOT TESTED | — | — |
| 18.03 | Carreras de auth | respuesta de otra cuenta nunca pisa la actual (epoch, Web Locks) | FE | — | logout/login rápidos | `f/api.auth-race.test.ts`; `f/authLock.test.ts`; `f/sessionCore.auth-race.test.ts`; `e2e/races.spec.ts` | concurrencia | | NOT TESTED | — | — |
| 18.04 | Rate limit de auth | por usuario e IP | BE | — | fuerza bruta | `b/rateLimit.test.ts` | seguridad | | NOT TESTED | — | — |
| 18.05 | Origin en escrituras y WS | escritura con `Origin` fuera de `CORS_ORIGINS` rechazada; CSWSH | BE | — | pedir desde otro origen | `b/csrfOrigin.test.ts`; `b/auth.test.ts` «isAllowedWsOrigin» | seguridad | ★ | NOT TESTED | — | — |
| 18.06 | `TRUST_PROXY` | rechaza `true`; IP del cliente detrás del Tunnel | BE CF | — | arrancar con valores | `b/trustProxy.test.ts`; `b/wsUpgradeRateLimit.test.ts` «resolveClientIp» | seguridad | | NOT TESTED | — | — |
| 18.07 | Invitaciones | admin crea/revoca; hash en reposo | BE FE | admin | invitar, registrar | `b/routes.invitesValidation.test.ts`; `f/api.test.ts` «invite hash» | seguridad | | NOT TESTED | — | — |
| 18.08 | Grupos y líderes | líder observa sesiones de su grupo en solo lectura | BE FE | grupo | — | `b/groups.test.ts`; `b/routes.admin.groups.test.ts`; `b/routes.groupsMine.test.ts`; `e2e/permissions.spec.ts` «lead» | seguridad | | NOT TESTED | — | — |
| 18.09 | Observar vs operar | `assertCanOperate` sin rama de líder; auditoría `mode` | BE | — | exec/start por admin | `b/sessionManager.test.ts` «assertCanOperate»; `b/routes.exec.test.ts` «operate-tier» | seguridad | | NOT TESTED | — | — |
| 18.10 | Credenciales de agente | HMAC por sesión; un token de agente no responde preguntas ni lee otro proyecto | BE ST | — | probar cruces | `iso/iso.mjs`; `b/acp/acp.sqlite.test.ts` «#209»; `lab/acp-acceptance.mjs` «agent's token cannot answer» | seguridad | ★ | NOT TESTED | — | — |
| 18.11 | `/auth/status` con la base caída | 503 «no disponible» con reintento, nunca el login | BE FE | — | — | `b/routes.authValidation.test.ts` «database failure»; `e2e/auth.spec.ts` «503» | recuperación | | NOT TESTED | — | — |

## 19. Backup/restore, migraciones, deploy

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 19.01 | Backup con sesiones vivas | `db.sqlite` consistente + tarballs releídos + `manifest.json` último | BE DB | sesiones escribiendo | `npm run backup` | `b/backup.test.ts` «runBackup», «live workspace»; `b/backupPerms.test.ts` | operativa | ★ | NOT TESTED | — | — |
| 19.02 | Restore | verifica todo antes; clave que no descifra ⇒ rechazo sin `--force`; `running` ⇒ `stopped` | BE DB | backup | `npm run restore` en contenedor aparte | `b/backup.test.ts` «runRestore» | recuperación | ★ | NOT TESTED | restore real de un backup post-R37: S9 #285 | — |
| 19.03 | Backup de compartidos | `shared.tar.gz`; faltante listado en `missing` sin fallar | BE | — | backup y restore | `b/backup.test.ts` «shared files» | operativa | | NOT TESTED | — | — |
| 19.04 | Backup al NAS y retención | copia fuera del host; retención | ops | — | `st-backup-nas.sh` | `ops/backup-nas.test.sh`; `ops/retention.test.sh` | operativa | | NOT TESTED | — | — |
| 19.05 | Migraciones | `migrateDb` aplica lo pendiente y registra; ledger | BE DB | base vieja | arrancar sobre copia | `b/db.test.ts` «migrateDb ledger»; `b/acp/taskHierarchy.migration.sqlite.test.ts` | integración | ★ | NOT TESTED | — | — |
| 19.06 | `db:migrate-check` | puerta de release desde backups v19–v46 | BE DB | backup real | correr sobre el backup | `b/migrateCheck.test.ts` | operativa | ★ | NOT TESTED | — | — |
| 19.07 | Motor SQLite | no aplicado vs desconocido; un desconocido termina el proceso | BE DB | — | inyectar | `b/db.test.ts` | recuperación | | NOT TESTED | — | — |
| 19.08 | Deploy con sesiones activas | backend nuevo sin tocar sesiones ni runners; mensajes pendientes intactos | BE DK RN | sesiones y agentes vivos | kit: `step deploy`, `verify`, `step acceptance` | `kit`; `ops/checks.test.sh` | operativa | ★ | NOT TESTED | — | — |
| 19.09 | Deploy con trabajo pendiente | mensajes `running` al reiniciar: `uncertain` + informe; nada reenviado | BE RN | mensaje en curso | ver 20.14 | `lab/acp-acceptance.mjs` (`RESTART_CMD`) | recuperación | | NOT TESTED | — | — |
| 19.10 | Rollback | punto de rollback probado antes del deploy | ops | — | kit `rollback-proof` | `kit` | operativa | | NOT TESTED | — | — |
| 19.11 | Frontend en Pages | build con `VITE_API_URL`; CSP coherente | FE CF | — | publicar; abrir | manual | smoke | ★ | NOT TESTED | — | — |

## 20. Matriz cruzada de integraciones

Combinaciones de §11 del pedido del owner. Cada una necesita las dos piezas reales a la vez: el
laboratorio con Docker real es el lugar natural (S12).

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 20.01 | Slots + eventos externos | una entrega a un agente con los slots ocupados espera su turno; nunca dos veces | BE RN GH | 2 slots ocupados | cerrar un PR esperado | manual | concurrencia | | NOT TESTED | — | — |
| 20.02 | Slots + colas + cancelación | cancelar un pendiente mientras otro slot lo iba a tomar: uno gana, sin claim de un cancelado | BE RN | — | cancelar en carrera | `b/acp/queue.sqlite.test.ts` (sin slots reales) | concurrencia | | NOT TESTED | — | — |
| 20.03 | Trabajos + worktrees + recuperación | runner muerto en un trabajo: `uncertain`, informe en el trabajo; worktree intacto | BE RN DK | mensaje en trabajo | matar el runner | `lab/acp-acceptance.mjs` (slot 2, contexto s1) | recuperación | ★ | NOT TESTED | — | — |
| 20.04 | ACP + Pendientes + reinicio | interrupción en Pendientes con su informe; revisada no vuelve | BE RN FE | — | reiniciar; revisar | `lab/acp-acceptance.mjs` «in the inbox with its report» | recuperación | ★ | NOT TESTED | — | — |
| 20.05 | Tablero + trabajos + dependencias | tarea con trabajo y dependencia: al cerrarse la dependencia llega `task-deps` al trabajo correcto | BE RN | — | — | `b/acp/externalWaits.sqlite.test.ts` (`trg_task_deps_met`) | integración | | NOT TESTED | — | — |
| 20.06 | Jerarquía + presupuestos | gasto de un nieto cuenta en la raíz; mover un subárbol mueve el gasto | BE | — | — | `b/acp/acp.sqlite.test.ts` «hierarchy»; `b/acp/baseline.test.ts` | integración | | NOT TESTED | — | — |
| 20.07 | Esperas + slots | la entrega corre en la clave de la espera (su trabajo o tema) | BE RN | espera en un trabajo | — | manual | concurrencia | | NOT TESTED | — | — |
| 20.08 | Archivos + worktrees | Files del trabajo muestra lo que el agente escribió en él, no en el checkout | BE FE | — | — | `b/routes.workroot.test.ts` | integración | | NOT TESTED | — | — |
| 20.09 | Previews + trabajos | un servidor en `ST_PORT_BASE` del trabajo se abre por el dispatcher | BE DK CF | — | — | `e2e/preview.spec.ts` «a work» (mock) | integración | | NOT TESTED | — | gh#290 |
| 20.10 | Secretos + aislamiento | un agente de otro proyecto o fuera de la cadena no lee secretos | BE | — | — | `iso/iso.mjs`; `b/acp/acp.sqlite.test.ts` «#209» | seguridad | ★ | NOT TESTED | — | — |
| 20.11 | Instrucciones + reinicio ACP | instrucciones nuevas valen en la sesión ACP siguiente, no en la reanudada | RN | — | editar; reanudar; tema nuevo | manual | integración | | NOT TESTED | — | — |
| 20.12 | SQLite + migraciones | una migración sobre la base de producción (copia) conserva conteos e invariantes | DB | backup real | `db:migrate-check`; `acp:invariants` | `b/migrateCheck.test.ts`; `b/acpInvariants.sqlite.test.ts` | operativa | ★ | NOT TESTED | — | — |
| 20.13 | Notificaciones + lotes | revisar/leer en lote no dispara push; preguntas nuevas sí | BE PUSH | — | — | `b/acp/push.test.ts` | integración | | NOT TESTED | — | — |
| 20.14 | Deploy + trabajos pendientes | mensajes `pending` corren después, una vez; `running` ⇒ `uncertain` | BE RN | cola viva | reiniciar el backend con cola | `lab/acp-acceptance.mjs` (`RESTART_CMD`) | recuperación | ★ | NOT TESTED | — | — |

## 21. Navegación, UI transversal y accesibilidad

Lo valida @designer (S7, #332); acá queda el inventario para que el conjunto esencial lo vea.

| ID | Funcionalidad | Esperado | Dep. | Precond. | Procedimiento | Cobertura | Cat. | ★ | Resultado | Evidencia | Bugs |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 21.01 | Dirección = estado | Atrás deshace la vista elegida; enlace profundo abre lo mismo | FE | — | navegar y volver | `f/router.test.ts`; `e2e/router.spec.ts`; `e2e/router-async.spec.ts`; `e2e/navigation.spec.ts` | e2e | ★ | NOT TESTED | — | — |
| 21.02 | Invariante de terminal | ningún cambio de vista manda resize ni abre socket | FE | — | — | `e2e/terminal-invariant.spec.ts` | e2e | ★ | NOT TESTED | — | — |
| 21.03 | Resumen y barra lateral | Resumen, Proyectos, Agentes sin proyecto, Sesiones; plegado por sección | FE | — | — | `e2e/overview.spec.ts`; `e2e/sidebar-tree.spec.ts`; `e2e/sidebar-agents.spec.ts`; `e2e/home.spec.ts` | e2e | | NOT TESTED | — | — |
| 21.04 | Herramientas del agente | Terminal/Files/Git del agente sobre el tema, sin resize | FE | — | — | `e2e/tools.spec.ts`; `f/toolsContext.test.ts` | e2e | | NOT TESTED | — | — |
| 21.05 | Accesibilidad | axe sin violaciones; contrato por patrón | FE | — | — | `e2e/a11y.spec.ts`; `e2e/a11y-patterns.spec.ts`; `e2e/composer-a11y.spec.ts` | e2e | | NOT TESTED | — | — |
| 21.06 | Tamaño de texto y menús | Grande / Muy grande sin desbordes; menús completos | FE | — | — | `e2e/text-size.spec.ts`; `f/components/actionMenu.test.ts` | e2e | | NOT TESTED | menú ⋯ recortado (S7, #1067 c.7588659847) | — |
| 21.07 | Errores de conexión | banner y reintento; punto del encabezado ámbar | FE | — | cortar la red | `e2e/connection-errors.spec.ts`; `e2e/actions.spec.ts` «server reachability» | e2e | | NOT TESTED | — | — |
| 21.08 | Capturas de referencia | sin cambios no buscados | FE | — | `npm run test:e2e` | `e2e/visual.spec.ts` | e2e | | NOT TESTED | — | — |
| 21.09 | Markdown seguro | sin `innerHTML`; lineal; tope de elementos | FE | — | — | `f/markdown.test.ts`; `f/highlight.test.ts` | seguridad | | NOT TESTED | — | — |

---

## Conjunto esencial pre-release

**S11.2 (#349): tiempos medidos el 2026-12-11; falta acordar el conjunto con @architect.** Objetivo:
menos de 30 minutos antes de cada release. Son las filas marcadas con ★, agrupadas por cómo se corren.
**Docker real** indica que el bloque no corre en el CI ni en un contenedor de agente: necesita el
laboratorio de VM100 (Claude A) o la máquina del owner.

| Bloque | Qué | Cómo | Docker real | Tiempo medido | Estado |
| --- | --- | --- | --- | --- | --- |
| A · CI del commit candidato | Backend, Frontend, e2e (3 proyectos), ops; Session Image si cambió la imagen | CI de GitHub sobre **ese** SHA (un CI cancelado por concurrencia no cuenta, #1067 OPS-LOG) | no | **13 min 9 s** de reloj (main `818a2c39`, run 48648555282): e2e 13 min 9 s, Backend 4 min 11 s, Frontend 53 s, imagen 1 min 7 s, ops 1 min 3 s | automatizado |
| B · Laboratorio con Docker real | 3.x, 4.x, 5.x, 6.x, 8.15, 20.03, 20.04, 20.14 | `SRC=<snapshot> experiments/acp-agents/block-b.sh`: los dos laboratorios + `acp-acceptance.mjs` (con `RESTART_CMD`) + `tasks-acceptance.mjs` + `slots-pilot.mjs` (+ el bloque C si está), resumen y log | **sí** | sin medir: el comando (#352) imprime el total; falta su primera corrida | un comando (#352) |
| C · Terminal real | 1.01, 1.05, 1.06, 1.07, 1.10, 1.12, 1.13 | `experiments/terminal/terminal-check.mjs` contra el laboratorio (`ST=… LAB_LOGIN=1 RESTART_CMD=… DOCKER_CLI=1`) | **sí** | con Docker simulado, 23–25 s; falta la corrida con Docker real (OPS-REQUEST E55-T1) | script (#351) |
| D · Datos | 19.01, 19.02, 19.05, 19.06, 20.12 | restore aislado del último backup + `db:migrate` + `f3-fp` + `acp:invariants` | **sí** (VM100) | **≈ 11 min**: el restore sola son 580–587 s (E55-R1, E55-M1); migrar 0,5 s; invariantes y comparación, segundos | manual (OPS-REQUEST a A); corre en paralelo con A |
| E · Después del deploy | 19.08, 19.11 | kit `verify` + `step acceptance`; abrir la app en escritorio y teléfono | producción | sin medir por separado: en R38 y R39 la cadena terminó antes de la primera consulta (< 16 min después del deploy); los tiempos por paso están en el LOG del kit (A) | kit automatizado; teléfono manual |

**Total hoy:** A y D en paralelo (≈ 13 min) + E (< 16 min). Con B y C sin automatizar no se puede
cumplir el objetivo de 30 min de punta a punta. Con #352 y #351, el camino crítico sería
máx(A, B, D) + E.

**Falta automatizar** (pedido a @developer como tareas de S6, #274; ver el tablero):

1. ~~**Terminal contra backend y Docker reales**~~ (bloque C, #351): `experiments/terminal/terminal-check.mjs`
   (API + WebSocket + `tmux` del contenedor por la API de exec). Validado contra el backend real con
   el Docker simulado local; falta una corrida con Docker real (1.01 pin de imagen y 1.07 resize solo
   se miden ahí). Encontró #400.
2. ~~**Un comando para el bloque B**~~ (#352, `experiments/acp-agents/block-b.sh`): `lab-st.sh up` + los tres scripts, con resumen PASS/FAIL,
   tiempo total y salida a un archivo que se adjunta como evidencia.
3. ~~**Salida masiva**~~ (1.10, #354): dentro del mismo script (`seq 1 1e7`, latencia del backend durante la inundación, Ctrl-C).
4. **Dispatcher contra Docker real** (15.02, 20.09): issue gh#290, sin tarea en la Etapa 5.5.
5. ~~**Contrato frontend ↔ backend**~~ (#353, `acp.sqlite.test.ts` «contract: …»: feed de tema, `/inbox`, `/tasks`, `/search` contra las interfaces de `api.ts`) más allá de `/agents` (#1085): los payloads que lee el
   frontend, comparados con lo que el backend devuelve.

## Historial

| Fecha | Cambio | Por |
| --- | --- | --- |
| 2026-12-10 | Esqueleto: 21 áreas, cobertura desde los tests de `main` `349b7567`, todo `NOT TESTED` (S11.1, #348). | @qa |
| 2026-12-10 | Resultados de S12 (#305) en las áreas 3, 4, 5, 6, 9 y 11 sobre integration/e55 `22cee611`, laboratorio local con Docker simulado (`experiments/e55-slots/` en la rama `work/e55-slots`); filas nuevas 3.21, 4.11, 4.12 (FAIL: #374, #373, #375) y 11.10. | @qa |
| 2026-12-10 | Resultados de #339 (matriz multiproyecto y modo activo) en el área 11 sobre integration/e55 `22cee611`, laboratorio con GitHub simulado y datos sintéticos; filas nuevas 11.11 a 11.17; 11.07 FAIL (#338); 11.08 BLOCKED (repo privado real: lo valida el owner). | @qa |
| 2026-12-10 | Revalidación sobre integration/e55 `879c3d6e`: 3.21, 4.11, 4.12 y 9.01 pasan a PASS (#374, #373, #375 cerrados). Suites: s12 117/1 (B8, del arnés), e45 191/1 (I10, configuración del lab), mp 60/0, 5D 146/0. | @qa |
| 2026-12-10 | Resultados de #339 en lab que no habían llegado a main con #1098 (11.11–11.17, revalidaciones de #373–#375 y #344); 11.07 PASS con la fuente de deploy por proyecto (#338) y 11.18 nueva, checks ocultos por Actions (#263), sobre integration/e55 9bd1703c; 11.19 nueva, diagnóstico de acceso (#335), sobre d139a8dd. | @qa |
