# 8B.1-b · Validación de la candidata: páginas, borrador, «Preguntarle…» y purga (tarea #1628)

Informe de QA sobre la candidata de 8B.1-b para la revisión de `@architect`. El plan es el §7 de
[`medicion-purga-8b1b.md`](./medicion-purga-8b1b.md) y este informe usa sus ids (B1–B11, F1–F11,
V1–V7). La spec es `spec-8b1b.md` (compartido 1901), §8, y el detalle de interfaz es
[`ux-8b1b-detalle.md`](./ux-8b1b-detalle.md). No se repite la batería del modelo de 8B (spec §8).

**Veredicto: la candidata queda validada por QA.** `integration/e8b1b` en **`d0769886`**: los 33
casos del plan pasan; V7 no aplica (D3) y lo que sí pide, que las copias de `/tmp` sigan, se cumple.
En el laboratorio, con el adaptador real, «Reiniciar memoria completa» borró las 19 entradas de la
lista y no dejó ninguna. De lo que está fuera de la lista no cambió nada salvo la memoria, que se
borra a propósito, y no quedó ningún centinela en `.st/claude-state` ni en `.st/acp`. No hay
defectos. Quedan cuatro huecos de cobertura, todos menores: los casos pasan en el laboratorio o por
construcción, y no se abren bugs (§4). En el WebKit de Playwright, cuatro tests del borrador con
texto chocan con un aviso de `ResizeObserver` que viene de `main` y que la persona no ve; queda como
observación (§3). Lo que no se puede validar acá es Safari y un teléfono real, y les toca a la
persona (§5).

## 1. Qué se validó

| | |
| --- | --- |
| **Candidata** | `origin/integration/e8b1b` en **`d0769886`**: #1530 (medición), #1532 (PR 4, purga), #1529 (detalle UX), #1535 (PR 1, las cinco páginas), #1531 (PR 2, el borrador sin título) y #1537 (PR 3, «Preguntarle…»). Sin migración (la base queda en v62) |
| **Suites** | En el worktree en `d0769886`, en backend y frontend: `npm ci`, `npm run lint`, `tsc --noEmit`, `npm test` |
| **e2e** | Los de las piezas en `desktop` y `mobile` (dev server local, Chromium); los del Manager también en el WebKit de Playwright con perfil de iPhone (§3) |
| **Laboratorio** | [`experiments/e8b1b-qa/`](../../../experiments/e8b1b-qa/README.md) sobre `experiments/e8b-qa/`: backend real de `d0769886`, Docker y GitHub simulados, adaptador `claude-acp-0.108.0` (Claude Code 2.1.326), Sonnet 5.5 con esfuerzo medio, puertos 21200–21299. Datos ficticios, el Manager se llama «Ada» y el login es una copia que se borró al final |
| **Navegador** | `ui.mjs`: el frontend de `d0769886` (vite, puerto 21220) contra ese backend, en escritorio (1280 px) y en teléfono (390 px y 360 px, táctil) |

## 2. Resultado por área

| Área | Casos | Resultado |
| --- | --- | --- |
| Suites | lint, tsc y unitarios | **PASS**: backend 139 archivos, 3 172 tests y 1 omitido; frontend 76 archivos y 890 tests. Lint y `tsc` sin errores en los dos |
| Backend, la purga | B1–B11 | **PASS 11/11** (§2.1) |
| Frontend | F1–F11 | **PASS 11/11**: F2 y parte de F9 y F10 pasan en el laboratorio y no tienen test automático (§2.2, §4) |
| Candidata en el laboratorio | V1–V6 | **PASS 6/6** (§2.3) |
| `/tmp` | V7 | **No aplica** (D3). Lo que pide pasa: `st-attach` y `st-pages-<uid>` siguen después del reinicio |
| Navegador, app real | las cinco páginas, borradores, «Preguntarle…», V6 | **PASS 44/44** (§2.4) |

### 2.1 Backend: B1–B11

Cada caso, con el test que lo cubre. La suite del backend está en verde.

| # | Test | Resultado |
| --- | --- | --- |
| B1 | `managerMemory.sqlite.test.ts:419`: la siembra de §3 completa (T1, T2 con `tool-results/` y `subagents/`, R1 con sus dos nombres, R2 y `session.json`); lo de fuera de la lista, mismo hash byte a byte, incluida la transcripción de otro agente en su workspace; las carpetas quedan; repetir da 0 | **PASS** |
| B2 | `managerMemory.sqlite.test.ts:437`: se borra el enlace y el destino queda igual; tampoco se sigue un enlace dentro de una carpeta T2; un enlace con nombre de carpeta T2 no está en la lista | **PASS** |
| B3 | `manager8b.sqlite.test.ts:3869` (exec cortado, o un archivo que no se borra: 502 `purge-failed` con `step` y `sessionFilesLeft`) y `managerMemory.sqlite.test.ts:498` (una carpeta de la lista que no se puede listar: 502, nunca «hecho») | **PASS** |
| B4 | `manager8b.sqlite.test.ts:3869` (repetir después del corte completa) y `:3788` (sin nada que purgar: 200 con 0); también `managerMemory.sqlite.test.ts:419` | **PASS** |
| B5 | `managerMemory.sqlite.test.ts:455` (`409 busy` y `409 session-stopped` sin borrar nada), `manager8b.sqlite.test.ts:3807` (ocupado antes de la época) y `:3595` (M4: sin `confirm`, o con uno distinto, 400 `confirm-required`) | **PASS** |
| B6 | `manager8b.sqlite.test.ts:3899` («Reiniciar contexto» solo sube la época y no toca la lista). En el laboratorio también: 200 con `sessionFilesDeleted: 0`, y las 19 entradas de la lista seguían en el inventario siguiente | **PASS** |
| B7 | `manager8b.sqlite.test.ts:3824` (un turno justo después de la época y otro entre dos lotes: 409 `busy` con `step: purge` y lo borrado; `m-41.ndjson` queda; repetir completa) y `managerMemory.sqlite.test.ts:472` (lo mismo con archivos reales) | **PASS** |
| B8 | `manager8b.sqlite.test.ts:3788` (orden `memory → archive → epoch → purge:claude → purge:runner`) y `:3807` (si la época no sube, no corre nada de la purga); el corte a mitad deja la época subida en `:3869` | **PASS** |
| B9 | `managerMemory.sqlite.test.ts:509`: 450 registros, más que el tope de 200 por carpeta; se borran todos en varias pasadas y queda `notas.txt` | **PASS** |
| B10 | `managerMemory.sqlite.test.ts:380`: cada patrón con nombres que entran y que no, y la lista que arma `purgeEntries` sobre la siembra, ni más ni menos | **PASS** |
| B11 | `managerWords.test.ts:26` (lo que se borra y lo que queda, con y sin memoria nativa) y `:44` (no dice «olvida», ni `/tmp`, ni copias temporales). Lo leí en `SECURITY.md:592-603` («The two resets»): la fila nueva, y que `st-attach` (7 días) y `st-pages` no se borran | **PASS** |

### 2.2 Frontend: F1–F11

Corrí los e2e de las piezas (`manager-*`, `router*`, `task-*`, `project-rail` y `terminal-invariant`)
en `desktop` y `mobile`: **406 tests**, con el resultado en §3. Además, los unitarios del frontend.

| # | Test | Resultado |
| --- | --- | --- |
| F1 | `manager-settings.spec.ts:43` (cada página por su ruta, con su título), `:68` (`#/manager/settings` no abre ninguna y no redirige), `manager.spec.ts:445` («Elegí cuáles ›» lleva a Acceso), `router.test.ts:455` (las rutas, y `settings` da `null`). En la app real también (§2.4) | **PASS** |
| F2 | La grilla, el corte de las etiquetas y el teclado **no tienen e2e** (hueco 1, §4). En la app real: tres arriba y dos abajo, sin etiquetas cortadas, en la columna de escritorio (287 px) con texto normal, en escritorio con «Muy grande» (la columna pasa a 359 px) y a 360 px con texto normal y «Muy grande». Tab recorre Perfil → Memoria → Avisos → Acceso → Técnico, y Enter abre Técnico con el foco en su `h2`. Las capturas de la columna (`manager-*`, `manager-list` en mobile) están en las baselines nuevas | **PASS** (laboratorio) |
| F3 | `managerAccess.test.ts:108` y `:123`. **Comprobé que falla:** con `task new` agregado a `ALLOWED` en `manager-hook.mjs` fallan los dos tests, y con `WebFetch` agregado a las herramientas de `manager.mjs`, también. Con el código como está, 3/3 | **PASS** |
| F4 | `managerWords.test.ts:151` (91 días sí, 90 no, contados entre medianoches) y `:161` (fecha futura, ilegible o sin fecha: no); `manager-profile.spec.ts:225` (la marca y una sola línea de ayuda) y `:263` (sin marca no hay ayuda) | **PASS** |
| F5 | `manager-draft.spec.ts:44` («+» y salir: ningún `POST` y nada en la lista) y `:73` (enviar crea una conversación con el título de su primera línea). En la app real: abandonado, 0 `POST` y la base igual; enviado, exactamente `POST /conversations` y `POST /messages`, una conversación y un mensaje en la base | **PASS** |
| F6 | `manager-draft.spec.ts:102` (crear sin respuesta: el texto queda, «No se pudo confirmar. Volvé a intentar: no se duplica.», y el reintento lleva el mismo `clientRequestId` y título: una sola conversación) y `:136` (enviar falla con la conversación ya creada: el reintento va a esa, ninguna nueva); Atrás no vuelve al borrador, en `:73` y en la app real. Un error definido al crear (un 5xx) no tiene caso propio (hueco 2, §4) | **PASS** |
| F7 | `acpModel.test.ts:1087`: corta a 60 en un límite de palabra con «…», corta una palabra larga a 60 letras (no unidades de código) y sin texto da «Conversación del dd-mm» | **PASS** |
| F8 | `project-rail.spec.ts:490` y `acp-topic.spec.ts:199`: «Conversación nueva» de un proyecto sigue pidiendo el título en un diálogo | **PASS** |
| F9 | `manager-ask.spec.ts:50` (tarea, tema y PR de un proyecto marcado), `:87` (su lugar en el ⋯ del tema) y `:125` (sin marcar no está el ítem, y la fila del PR no tiene ⋯). En la app real: está en la tarea y el tema de Proyecto A y no está en los de Proyecto B. **Sin Manager, o antes de leer su información:** no hay e2e (hueco 3, §4); por construcción, `askableProject` (`askManager.ts:32`) devuelve `null` sin Manager o sin `managerInfo()`, y el ítem no se dibuja | **PASS** |
| F10 | `manager-ask.spec.ts:50` (abre el borrador escrito, ningún `POST`, el texto no está en la dirección) y `:103`, más `manager-draft.spec.ts:163` (no pisa un borrador: «Tenías un borrador sin enviar.» y «Reemplazar por el texto nuevo»). Que el texto no esté en `history.state` no tiene test (hueco 4, §4); en la app real, `history.state` es `{"st":{"n":1}}` | **PASS** |
| F11 | Las capturas solo valen en la imagen fijada de CI y acá no puedo correrla (no hay Docker). El árbol de la cabeza del PR #1537 (`e8020e40`) es **idéntico** a `d0769886` (`git diff` vacío), y su job «Frontend e2e (Playwright, desktop + mobile)», que corre `npm run test:e2e` en la imagen fijada con las baselines nuevas, pasó. El invariante de la terminal pasa localmente, incluido «the Manager ⇄ its conversations ⇄ the terminal» | **PASS** |

### 2.3 Candidata en el laboratorio: V1–V7

La secuencia, en orden: sembrar, anotar una entrada en el espacio, tres conversaciones (A, con una
lectura larga en tres partes; B, con un adjunto; C, que escribe memoria nativa), reiniciar el
backend y reanudar A, «Reiniciar contexto» y un turno en B, la pasada del navegador (dos borradores
enviados), y recién entonces el inventario «antes», «Reiniciar memoria completa» y el inventario
«después». `hashes` guarda el sha256 de cada archivo de `.st/claude-state`, `.st/acp`, el home y el
`/tmp` del contenedor, y marca si está en la lista. La lista se escribe de nuevo en el script, no se
importa de `managerPurge.ts`.

| # | Resultado |
| --- | --- |
| V1 | **PASS.** El reinicio respondió `200 {contextEpoch: 2, memoryFilesDeleted: 2, knowledgeArchived: 1, sessionFilesDeleted: 19}`. «Antes» tenía 19 entradas de la lista: 6 transcripciones `<uuid>.jsonl` (seis con centinelas: los turnos, el adjunto, la lectura larga, la memoria y el título leído con `st`), 8 `m-<n>.ndjson` (7 con texto), 4 `conv/<uuid>.json` y 1 `session.json`. **«Después»: 0.** Fuera de la lista había 575 archivos: **0 cambiados, 0 agregados**, y 2 quitados, que son los de la memoria nativa (`MEMORY.md` y el recuerdo), lo que borra el paso de memoria. **Ningún centinela** en `.st/claude-state` ni en `.st/acp`. **`.credentials.json`: el mismo hash.** Nada del laboratorio en el `/tmp` del host. Ese día no hubo carpetas T2 (como en la medición); T2 queda cubierta por B1, B2 y B10 |
| V2 | **PASS.** Un mensaje en cada conversación vieja (A, B y C, #14–#16): los tres `done`, cada uno en una sesión nueva (`new session …`) y ninguna «cannot open the session» (§5.2 de la medición). El runner escribe una vez `session file …/conv/<id>.json: ENOENT` al cerrar la sesión que estaba abierta: es la línea sin efecto que ya registró la medición (§5.1) |
| V3 | **PASS.** Con el turno #18 en `running`, el reinicio respondió `409 {"error":"busy"}`. Comparando antes y después: de las 10 entradas de la lista no faltó ninguna (quedaron 11, porque se sumó el registro del turno en curso); fuera de la lista no se quitó nada; solo cambiaron `sessions/<pid>.json` y el registro del runner, que escribe el turno. El turno terminó `done` |
| V4 | **PASS.** El reinicio de V1 corrió con la sesión de la última conversación abierta y en reposo. Después de V2: de las 6 transcripciones borradas **no volvió ninguna** (hay 3 nuevas, de las sesiones nuevas) |
| V5 | **PASS**, en el reinicio de V1 y en un segundo reinicio con un `CLAUDE.md` del Manager cargado (`200 {contextEpoch: 3, knowledgeArchived: 1, sessionFilesDeleted: 11}`): los mensajes del espacio (8, y 11 en el segundo) y las conversaciones (5) quedan iguales; la entrada anotada pasa a `invalidated` y la fila queda; los proyectos autorizados (A y C), el perfil entero, el modelo y el esfuerzo, y el hash de `CLAUDE.md` son los mismos. Solo sube la época. En el segundo, fuera de la lista 0 cambiados, 0 quitados y 0 agregados, y la lista en 0 |
| V6 | **PASS** en la app real (§2.4): «Se borra su memoria: los 2 recuerdos y su índice, y las transcripciones y registros de su sesión. Lo que anotó se archiva, con tus ideas y decisiones. …» y el bloque «Quedan …»; ni «olvida» ni `/tmp`; «Reiniciar memoria» espera «reiniciar». Con 1 recuerdo dice «1 recuerdo» |
| V7 | **No aplica** (D3). En «después» siguen `st-attach/<msg>/minuta.txt` y `st-pages-<uid>/<hex16>.json`, con sus centinelas, como dice `SECURITY.md` |

Después del reinicio, un turno en C (#19) contestó que no tiene nada anotado sobre las preferencias.

### 2.4 Navegador: la app real del laboratorio

`ui.mjs`: 44 comprobaciones, todas PASS, sin errores de página.

- **Las cinco páginas**, en escritorio y teléfono: cada una abre por su ruta, se marca en la tira y el
  título es «Perfil · Ada — Shared Terminal» (y lo mismo para las demás). `#/manager/settings` no abre
  ninguna.
- **Borrador abandonado:** «+» abre `#/manager/new` («Conversación nueva»); escribo y vuelvo con Atrás:
  ningún `POST` y la base con las mismas conversaciones.
- **Borrador enviado:** exactamente `POST /conversations` y `POST /messages`; una conversación con el
  título de la primera línea, cortado con «…», y un mensaje; Atrás no vuelve al borrador.
- **«Preguntarle a Ada sobre esto»:** está al final del ⋯ de una tarea y en el ⋯ del tema de Proyecto
  A, que está marcado. Abre el borrador con «¿Qué pasa con #1 «Tarea de ejemplo de Proyecto A»?», sin
  enviar, y el texto no está ni en la dirección ni en `history.state`. **No está** en el ⋯ de la tarea
  ni en el del tema de Proyecto B, que no está marcado.
- **V6:** el diálogo de «Reiniciar memoria completa» (§2.3).
- **F2:** la tira y el teclado (§2.2).

Capturas: el diálogo nuevo en escritorio y en teléfono (`shared:2181`, `shared:2182`), el ⋯ de una
tarea de A y de una de B (`shared:2183`, `shared:2184`) y la tira a 360 px con «Muy grande»
(`shared:2185`).

## 3. e2e

| Proyecto | Specs | Resultado |
| --- | --- | --- |
| `desktop` y `mobile` (Chromium, dev server local) | `manager-*` (8 archivos), `router*`, `task-*`, `project-rail`, `terminal-invariant`: 406 tests | **PASS**: 385 pasan, 0 fallan y 21 se saltean (los de un solo ancho, `test.skip` por viewport) |
| WebKit con perfil de iPhone 13 (configuración temporal: el proyecto `webkit` del CI no incluye los del Manager) | `manager-draft`, `manager-ask`, `manager-settings`, `manager-profile`, `manager`: 54 tests | **PASS con observación**: 49 pasan y 1 se saltea. Los otros 4 completan todas sus aserciones y fallan después, en `fixtures.ts:290` («uncaught errors in the page»), por un solo error de WebKit: «ResizeObserver loop completed with undelivered notifications.» (abajo) |
| `visual.spec.ts` | capturas | No corrido acá: sin la imagen fijada no valen (F11). En verde en el CI del PR #1537, sobre el mismo árbol |

**La observación de WebKit.** Los cuatro tests son los que abren el borrador **con el texto ya
escrito**: «Preguntarle…» desde el tema, la tarea y el PR (`manager-ask.spec.ts:50`, `:87` y `:103`) y
«Corregir…» (`manager-settings.spec.ts:235`). Los que abren el borrador vacío y escriben después pasan.
La causa probable es `autoGrow.ts:59-63`, que viene de `main` (#946), no de esta candidata: el
`ResizeObserver` observa el mismo `textarea` al que `grow()` le cambia el alto, y WebKit avisa del
ciclo con un `ErrorEvent` en `window` que Playwright toma como error de página. La app no escucha
`error` en `window`, así que la persona no ve nada, y Chromium no lo reporta. **No lo cuento como
defecto.** Pesa si alguien suma estos specs al proyecto `webkit` del CI: ahí fallarían. Lo dejo para
`@architect` (§4).

## 4. Huecos de cobertura (sin bug)

Ninguno es un defecto: los cuatro pasan en el laboratorio o por construcción. Lo que se pierde es que
una regresión futura pase el CI. No abrí bugs ni escribí tests: ninguno es serio.

1. **F2, grilla y teclado:** no hay e2e que mida la tira de cinco a 288 y 360 px con «Muy grande», ni
   que recorra con Tab y mire el foco en el `h2`. Consecuencia: un cambio de CSS que corte «Memoria» o
   «Técnico» solo se ve en las capturas (texto normal). `knowledge.spec.ts:80` hace esa medición para
   las cuatro páginas de un proyecto y se podría copiar.
2. **F6, crear con un error definido:** está probado crear sin respuesta (conexión cortada), pero no un
   5xx al crear. El camino del texto que queda es el mismo; el aviso podría ser otro.
3. **F9, sin Manager o antes de leer su información:** solo por construcción (`askableProject` es pura y
   devuelve `null`). Consecuencia: si algún cambio rompe esa guarda, el ítem podría aparecer un
   instante para un proyecto no marcado. El backend igual no deja leer lo no autorizado.
4. **F10, `history.state`:** los e2e miran la dirección, no `history.state`.

**Observación, WebKit (§3):** el aviso «ResizeObserver loop completed…» al abrir el borrador con
texto. La persona no ve nada y la causa está en `main`. Si se quieren los specs del Manager en el
proyecto `webkit` del CI, hay que arreglarlo antes. Se abre como bug bajo #1625 si `@architect` lo
pide.

**Observación fuera de 8B.1-b:** el aviso de respuesta (`acpReplyNotice.ts:129`) dice «@manager
respondió en «…»» aunque el Manager se llame Ada. Ese archivo no cambió en esta candidata y viene de
antes (8B.1-a). Si `@architect` lo quiere con el nombre, es un bug aparte.

## 5. Sin validar

- **Por diseño, de la persona:** Safari en iOS y un teléfono real (`ux-8b1b-detalle.md` §10). El
  WebKit de Playwright con perfil de iPhone no es Safari (§3).
- **Las capturas en la imagen fijada:** no las corrí (no hay Docker en este contenedor). Valen las del
  CI del PR #1537, sobre el mismo árbol (F11).
- **Producción:** nada. No se tocó el Manager de la persona ni su memoria. El PR 4 sale en un release
  de backend con el GO de la persona; después del deploy no se corre «Reiniciar memoria completa» en su
  Manager (lo decide ella).

— `@qa` (Shared Terminal)
