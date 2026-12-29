# 8B.1-b · Medición de la carpeta de estado del Manager y plan de pruebas

Tarea #1623 (historia #1620). Es la medición que pide la spec 8B.1-b §6 antes de implementar la purga (PR 4), y el plan
de pruebas focalizado de §8. En los ejemplos el Manager se llama «Ada».

**Marcas.** **[M]** medido en el laboratorio de este documento. **[C]** leído en el código de `main` (`ee797ba4`).
**[SV]** sin verificar. Laboratorio, receta y script: [`experiments/e8b1b-qa`](../../../../experiments/e8b1b-qa/README.md).

---

## 1. Resumen

- **Con texto de conversación hay cinco patrones [M]:** las transcripciones de Claude Code
  (`projects/<cwd>/<uuid>.jsonl`), los registros por mensaje del runner (`.st/acp/log/m-<n>.ndjson`), los archivos de
  memoria (ya los borra el reinicio de hoy), y dos en el `/tmp` del contenedor que la spec no nombra: los adjuntos
  bajados (`/tmp/st-attach/<msg>/`) y las lecturas largas guardadas por `st` (`/tmp/st-pages-<uid>/<id>.json`).
- **Las carpetas que `riesgos.md` §2.2 solo había listado no tienen texto [M]:** `sessions/`, `session-env/`,
  `shell-snapshots/` y `backups/`. Tampoco lo tiene `~/.claude.json`, ni el log del runner. Quedan fuera.
- **`conv/*.json` no tiene texto, pero tiene que estar en la lista [M].** Si se borra una transcripción y queda el
  archivo de sesión que la apunta, cada mensaje siguiente de esa conversación **falla** («cannot open the session:
  Resource not found») hasta un «Reiniciar contexto». Es la razón para incluirlo, no el texto (§6, D1).
- **El registro del runner no guarda el texto del pedido** (solo su número), pero sí la respuesta entera y la salida de
  cada herramienta [M]. Entra a la lista igual.
- **Cuatro decisiones para `@architect`** (§6): el criterio de `conv/*.json` (D1), el orden y la carrera con un
  mensaje que entra durante la purga (D2), los dos patrones de `/tmp` (D3), y el camino de borrado para `.st/acp`,
  porque `deleteStateEntry` hoy solo llega a `.st/claude-state` (D4).

---

## 2. El laboratorio

- **Qué corre [M].** El backend de `ee797ba4` (v62), Docker y GitHub simulados (`experiments/5d-sim/local`), y el
  Manager con el adaptador real `claude-acp-0.108.0` (Claude Code **2.1.326**), Sonnet 5.5, esfuerzo medio, con una
  copia del login. Datos ficticios (Proyecto A/B/C de `e8b-qa/rc.mjs`). El hash de `.credentials.json` quedó igual al
  final.
- **El `/tmp` del contenedor.** El contenedor falso reescribe `/tmp/` solo en los argumentos y el entorno de un exec.
  Sin un parche, el runner (`TMP_ROOT = "/tmp"`, `runner.mjs:259`) y `st` (`tmpdir()`, `bin/st:65`) escriben en el `/tmp`
  del contenedor del laboratorio, junto con lo de otras sesiones. El parche (`medicion.mjs patch`, solo en la copia del
  laboratorio) le pone `TMPDIR=<contenedor>/tmp` al runner, que lo hereda a Claude Code y a `st`. Se comprobó: el socket
  de Claude Code (`cc-socks/`) y `st-pages-<uid>/` aparecieron en el `/tmp` del contenedor y nada en el compartido.
- **Diferencias con producción.** Sin entrypoint: `~/.claude.json` queda en el home del contenedor (en producción es un
  enlace a `.st/claude.json`). El `cwd` es una ruta del laboratorio; en producción la carpeta es
  `projects/-home-developer-workspace/`. En producción `TMPDIR` no está y el `/tmp` es el de la sesión.

**Lo que se corrió [M]**, con un centinela distinto en cada mensaje, en el adjunto y en la lectura larga:

| # | Conversación | Qué | Sesión del runner |
|---|---|---|---|
| 6 | A «Charla» | `st changes "Proyecto A"` | nueva |
| 7 | A | `st get` de un mensaje de 45 KB de Proyecto A, en 3 partes (`st page`) | la misma |
| 8 | B «Adjunto» | lee un adjunto (`st-attach`) | nueva |
| 9 | C «Memoria» | escribe su memoria nativa (`MEMORY.md` y un archivo) | nueva |
| — | | **backend reiniciado** | |
| 10 | A | ¿qué código me dijiste? (lo recordó) | **reanudada** (`resumed session`) |
| — | | **«Reiniciar contexto»** (época 1) | |
| 11 | B | ¿qué decía la minuta? | nueva: ya no sabe del adjunto |
| — | | **inventario «antes»**, **«Reiniciar memoria completa»** (época 2), **inventario «después»** | |
| 12 | C | ¿qué tenés anotado? (nada) | nueva |
| 13–18 | | sondeos de la purga (§6) y un adjunto de 140 KB | |

---

## 3. Inventario

Antes y después de «Reiniciar memoria completa» (`POST /api/acp/manager/reset {scope: "memory", confirm:
"reiniciar"}` → `200 {memoryFilesDeleted: 2, knowledgeArchived: 0, contextEpoch: 2}`). Cantidad / bytes. «Texto» = tiene
texto de la conversación (el centinela, la respuesta o lo leído).

### 3.1 `~/.claude` = `.st/claude-state`

| Patrón (relativo a la raíz) | Antes | Después | ¿Texto? | Qué es |
|---|---|---|---|---|
| `projects/<cwd>/<uuid>.jsonl` | 4 / 535 KB | **4 / 535 KB** | **sí**: los pedidos, las respuestas, la salida de cada herramienta (la lectura larga entera, el adjunto), y al cerrar la sesión una línea `last-prompt` con el último pedido | la transcripción, una por sesión |
| `projects/<cwd>/memory/*` | 2 / 611 B | 0 | sí | memoria nativa (la borra el reinicio de hoy) |
| `projects/<cwd>/<uuid>/` (`tool-results/`, `subagents/`) | — | — | sí, cuando existe | no apareció con el Manager: `st` corta en partes y `Read` de 140 KB tampoco la creó. Sí existe en la carpeta de estado de un agente desarrollador: la creó esta misma sesión de medición, con una salida de 57 KB [M fuera del laboratorio] |
| `sessions/<pid>.json`, `sessions/<pid>.<hash>.key` | 2 / 799 B | igual | no | estado del proceso (pid, sessionId, cwd, estado) y un token del socket local |
| `session-env/<uuid>/` | 4 carpetas vacías | igual | no | |
| `shell-snapshots/snapshot-bash-<ts>-<r>.sh` | 1 / 6,8 KB | igual | no | funciones y `PATH` del shell; ningún token |
| `backups/.claude.json.backup.<ts>` | 2 / 388 B | igual (crece a copias de ~220 KB) | no | copias de `~/.claude.json` |
| `cache/`, `plugins/`, `skills/`, `.last-cleanup` | 559 / 10,4 MB | igual | no | catálogo de modelos, plugins y skills de la cuenta, `coordinar` |
| `.credentials.json` | 1 | igual (mismo hash) | no | el login |
| `history.jsonl`, `todos/`, `file-history/` | — | — | — | no aparecen con ACP |

### 3.2 `.st/acp` (el runner)

| Patrón | Antes | Después | ¿Texto? | Qué es |
|---|---|---|---|---|
| `log/m-<n>.ndjson` | 6 / 237 KB | **6 / 237 KB** | **sí**: los 6 tienen la respuesta (`agent_message_chunk`) y la salida de las herramientas; el pedido va solo por número (`{"prompt": 6}`) | registro por mensaje; 30 días, o mientras corra |
| `log/m-<n>.other-<ts>.ndjson` | — | — | igual que el anterior | el registro de otro mensaje apartado (`runner.mjs:1084`); no apareció |
| `conv/<uuid>.json` | 3 / 822 B | igual | **no**: `sessionId`, `cwd`, `conversation`, `protocol`, `instructions`, `profile`, `epoch`, `slot` | la sesión de cada conversación |
| `session.json` | — | — | no | la de un mensaje sin conversación; el Manager no la usó |
| `keep/<slot>.live.json` | 1 / 2 B | igual | no | `[]` |

### 3.3 Fuera del workspace

| Patrón | Antes | Después | ¿Texto? | Qué es |
|---|---|---|---|---|
| `~/.claude.json` (`.st/claude.json`) | 1 / 224 KB | igual | no: banderas, caché de modelos, datos de la cuenta; ninguna clave `projects` ni historia | |
| `/tmp/st-attach/<msg>/<nombre>` | 1 / 101 B | **igual** | **sí** (es el adjunto) | lo poda el slot 1 al arrancar, a los 7 días (`runner.mjs:1127`) |
| `/tmp/st-pages-<uid>/<id>.json` | 1 / 48 KB | **igual** | **sí** (lo que leyó: el mensaje largo entero) | 1 h, pero se poda solo cuando `st` vuelve a cortar una lectura (`bin/st` `pageOutput`): sin otra lectura larga queda indefinidamente |
| `/tmp/st-acp-runner.log` | 1 / 10 KB | igual | no: ids, sesiones, tiempos; ningún centinela ni título | |
| `/tmp/claude-<uid>/<cwd>/<uuid>/tasks/`, `/tmp/cc-socks/<pid>.sock` | carpetas vacías, sockets | igual | no | de Claude Code |

**En el resto del workspace no quedó nada** (el Manager no escribe fuera de su memoria).

**Lo que el reinicio de hoy cumple [M]:** borró los dos archivos de memoria, subió la época y la conversación siguiente
no recordó el dato. Todo lo demás que tiene texto quedó: las 4 transcripciones tenían el centinela de la memoria
borrada, y el de la lectura larga y el del adjunto.

---

## 4. La lista final

Patrones exactos, a fijar en el código con su test. `UUID` = `[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}`.

**Raíz `.st/claude-state`** (dentro del contenedor, como el borrado de memoria):

| # | Patrón | Tipo | Por qué |
|---|---|---|---|
| T1 | `projects/<p>/UUID.jsonl` | archivo | transcripción |
| T2 | `projects/<p>/UUID/` | carpeta, recursiva | `tool-results/` y `subagents/` de esa sesión |

`<p>` es cada carpeta de `projects/`, recorrida como lo hace `memoryEntries` (`agentMemory.ts:265`): no se fija el
nombre del `cwd`. **Dentro de `<p>` solo** esos dos nombres: `memory/` lo borra el paso de memoria, y cualquier otro
nombre queda.

**Raíz `.st/acp`:**

| # | Patrón | Tipo | Por qué |
|---|---|---|---|
| R1 | `log/m-<n>.ndjson` y `log/m-<n>.other-<ts>.ndjson` (`^m-\d+(\.other-\d+)?\.ndjson$`) | archivo | registro por mensaje |
| R2 | `conv/UUID.json` y `session.json` | archivo | sesión que apuntaría a una transcripción borrada (D1) |

**Raíz `/tmp`:** según D3. Mi recomendación es dejarla fuera.

**Fuera de la lista, y por qué:** `sessions/`, `session-env/`, `shell-snapshots/`, `backups/`, `cache/`, `plugins/`,
`skills/`, `.credentials.json`, `settings.json`, `CLAUDE.md`, `~/.claude.json` y `/tmp/st-acp-runner.log` no tienen texto
de conversación [M]. `keep/` y `ctx/` son del runner y no tienen texto. Nada de la base: los mensajes, lo archivado y los
backups quedan, como dice la confirmación nueva de la spec.

---

## 5. Lo que sale de los sondeos [M]

1. **Sesión abierta en reposo.** La sesión de C seguía abierta en el adaptador. Se subió la época y se borraron
   T1, R1 y R2. En el mensaje siguiente (otra conversación) el runner cerró esa sesión. Normalmente, al cerrar, Claude
   Code agrega `last-prompt` y `cost-state` a la transcripción (se vio 10 ms después del cierre en los mensajes 11 y 12).
   **Con el archivo borrado no lo volvió a crear** (n=1). El runner dejó una línea `session file …: ENOENT` en su log,
   inofensiva, y el mensaje terminó bien en una sesión nueva.
2. **Transcripción borrada, `conv/*.json` presente y la época sin subir.** Mensaje 15: `failed`, «cannot open the
   session …: Resource not found». Mensaje 16: el runner intentó reabrirla («the adapter lost session …; reopening it»)
   y volvió a fallar. La conversación queda rota en cada mensaje. «Reiniciar contexto» (época 4) la arregló (mensaje 17:
   sesión nueva, `done`).
3. **Adjunto de 140 KB.** `Read` lo leyó en tramos. No apareció `projects/<p>/UUID/tool-results/`. Quedó en
   `st-attach` y en la transcripción.
4. **Después de «Reiniciar contexto»**, en la conversación del adjunto el Manager dijo que no había ningún adjunto. El
   archivo seguía en `/tmp/st-attach/8/`, pero el encabezado del mensaje nuevo no lo nombra. Es lo esperado: un adjunto
   se nombra en el mensaje que lo trae. Lo anoto porque D3 depende de esto.

---

## 6. Decisiones para `@architect`

Ninguna cambia la spec acá: son lo que la medición contradice o deja abierto.

**D1. `conv/*.json` entra sin tener texto.** La spec §6 pide «solo lo que contenga texto de conversaciones», y su punto
3 incluye `conv/*.json` «porque ya no sirven». Medido: no tiene texto, pero si sobrevive a la transcripción que apunta
y la época no subió, la conversación falla en cada mensaje (§5.2). **Recomiendo:** dejarlo en la lista (R2) y escribir
la razón en el código. Es lo que hace segura la purga en cualquier orden y ante una falla a mitad de camino.

**D2. Orden y carrera.**
- **Orden:** la spec dice «primero lo de hoy (…corte de contexto), después la purga». El código de hoy sube la época al
  final (`managerReset.ts:137`), y un mensaje que empezó en el medio deja la época igual y responde `busy`.
  **Recomiendo el orden de la spec:** memoria → archivo → época → purga. Con la época arriba ninguna sesión vieja se
  reanuda, aunque la purga falle a mitad (§5.2). Si se mantiene la época al final, R2 tiene que borrarse antes que T1.
- **Carrera:** el chequeo de `busy` es al principio. Un mensaje reclamado durante la purga abre una sesión nueva. Su
  transcripción y su `m-<n>.ndjson` son de la lista, y se pueden borrar mientras corre. Sin su log, `judgeInterrupted`
  (`runner.mjs:1355`) no sabe si el pedido salió, y si el runner se cae puede volver a mandarlo (`runner.mjs:1145`). **Recomiendo:**
  antes de borrar R1, volver a preguntar `hasRunning` y no tocar el log de un mensaje que corre. Al final, si hay uno
  corriendo, responder `busy` con lo borrado, como hoy, para que repetir el reinicio complete. No lo medí: es un caso de
  test (B7).

**D3. `/tmp/st-attach` y `/tmp/st-pages-<uid>` tienen texto y la spec no los nombra.**
- `st-attach` es una copia de un adjunto que queda en la conversación y en lo compartido del proyecto. Se poda a los 7
  días.
- `st-pages` es una copia de lo que leyó de un proyecto, que sigue en el proyecto. Dura indefinidamente si no hay otra
  lectura larga.
- Ninguno de los dos lo puede abrir una sesión nueva: el hook solo deja `Read` en la memoria y los adjuntos del
  mensaje, y `st page` pide un id al azar de 16 hex.
- Borrarlos necesita ejecutar en el contenedor fuera del workspace. Para un borrado que falla cerrado, también hay
  que listar ahí: hoy se lista sobre el bind mount del workspace (`listWorkspaceDir`), y `/tmp` no está en él.
- **Recomiendo dejarlos fuera** y que el texto no prometa lo contrario: «Quedan tus conversaciones y lo escrito en
  ellas» ya cubre el adjunto. La alternativa es agregarlos con un listado y un borrado nuevos en el contenedor. Es más
  código para dos copias de datos que quedan de todos modos.

**D4. El camino de borrado.** `deleteStateEntry` fija la raíz en `CLAUDE_STATE_DIR` (`agentDisk.ts:126`): llega a T1 y
T2, no a `.st/acp`. La primitiva que usa (`deleteWorkspaceEntry`, con `root`) acepta otra raíz del contenedor
(`workspaceWrite.ts:395-422`). **Recomiendo:** el mismo método con la raíz `.st/acp` como parámetro del backend
(nunca del cliente), dentro del contenedor y sin seguir enlaces, como hoy. Así se cumple «el borrado va por el camino
que ya existe». El listado de `.st/acp` va por el bind mount, como el de la memoria.

**Fuera de esta medición:** el texto de la confirmación (spec §6) sigue valiendo con la lista de §4. Si D3 queda como
recomiendo, no hace falta nombrar `/tmp`.

---

## 7. Plan de pruebas (§8)

Focalizado: lo que cambia y lo que puede romperse. **No se repite la batería del modelo de 8B:** no cambia el protocolo,
y la pieza 5 (la única con corridas del modelo) quedó afuera (#13850).

### 7.1 Backend: PR 4, la purga

En `managerReset.test.ts` (dependencias falsas) y en la prueba con contenedor falso (`manager8b.sqlite.test.ts`), con
una carpeta de estado sembrada con los nombres reales de §3:

| # | Caso | Se espera |
|---|---|---|
| B1 | Purga con todo sembrado | Se borran T1, T2 (con `tool-results/x.txt` y `subagents/agent-1.jsonl` adentro), R1 (los dos nombres) y R2. **Sobreviven, byte a byte:** `projects/<p>/notas.jsonl` (no es UUID), `projects/<p>/UUID.txt`, `sessions/`, `session-env/`, `shell-snapshots/`, `backups/`, `settings.json`, `CLAUDE.md`, `.credentials.json` (mismo hash), `skills/`, `keep/`, `ctx/`, un `log/notas.txt`, y un archivo de otro agente en su propio workspace |
| B2 | Enlaces | `projects/<p>/UUID.jsonl` es un enlace a un archivo de afuera: se borra el enlace y el destino queda. Una carpeta T2 con un enlace adentro: no se sigue |
| B3 | Fallar cerrado | Un archivo de la lista que no se puede borrar → error con `step` y la cantidad que quedó. No responde «hecho» |
| B4 | Repetir completa | Después de B3, un segundo reinicio borra lo que quedó y responde bien. Un reinicio sin nada que purgar responde bien con 0 |
| B5 | Condiciones de hoy | Ocupado → `409 busy` sin borrar nada. Sesión detenida → `409 session-stopped` sin borrar nada. Sin `confirm` → 400 |
| B6 | «Reiniciar contexto» | No borra nada de la lista (todo sembrado sobrevive) |
| B7 | Carrera (D2) | Un mensaje pasa a `running` entre la época y la purga: su `m-<n>.ndjson` sobrevive, y la respuesta es `busy` con lo borrado |
| B8 | Orden (D2) | Con la purga cortada a mitad, la época ya subió (o, si se decide al revés, R2 se borró antes que T1). Se comprueba en la falsa con el orden de las llamadas |
| B9 | Más de una página | Más archivos que el tope de un listado (200 por carpeta): todos se borran en varias pasadas |
| B10 | La lista en el código | Un test que fija los patrones (los de §4, ni más ni menos), igual que el de la memoria |
| B11 | Texto | `managerWords.ts`: la confirmación nueva dice lo que se borra y lo que queda, y no dice «olvida». `SECURITY.md` «The two resets» con la fila nueva |

### 7.2 Frontend: PR 1 a 3

Con el mock del e2e (`desktop` y `mobile`; lo de teclado y tacto también en `webkit`), y lo que el detalle de
`@designer` (`ux-8b1b-detalle.md` §10) ya lista:

| # | PR | Caso |
|---|---|---|
| F1 | 1 | Cada página abre por su ruta (`profile`, `memory`, `notices`, `access`, `technical`). `#/manager/settings` no abre nada, sin redirección. «Elegí cuáles ›» lleva a Acceso. `router.test.ts` con la ruta quitada |
| F2 | 1 | Grilla de cinco a 288 px y a 360 px, con texto normal y máximo: ninguna etiqueta cortada. Baseline nueva de la columna. Tab recorre las cinco, Enter abre y el foco va al `h2` |
| F3 | 1 | Acceso: el test que compara «puede / no puede» con el perfil `manager` del backend. Se comprueba que **falla** si se agrega una herramienta al perfil sin cambiar el texto |
| F4 | 1 | Memoria: 91 días lleva «¿sigue valiendo?», 90 no la lleva, una fecha futura o sin fecha tampoco. La ayuda aparece solo si hay alguna marca |
| F5 | 2 | Borrador: «+» no hace ningún `POST`. Salir sin enviar no deja nada en el servidor ni en la lista. Enviar hace **un** `POST /conversations` y **un** `POST /messages` |
| F6 | 2 | Fallas: crear falla → el texto queda y se ve el aviso. Crear sin respuesta → reintentar con el mismo `clientRequestId` no duplica. Enviar falla ya creada → reintentar va a esa conversación (ningún segundo `POST /conversations`). Después de enviar, la dirección es `#/manager/c/<id>` y Atrás no vuelve al borrador |
| F7 | 2 | `titleFromFirstLine`: corta a 60 en un límite de palabra con «…», una palabra larga a 60, solo adjunto → «Conversación del dd-mm» |
| F8 | 2 | Los temas de un proyecto siguen pidiendo título |
| F9 | 3 | «Preguntarle a Ada sobre esto» en el ⋯ de tarea, tema y PR: presente con el proyecto marcado, **ausente** (no deshabilitado) sin marcar, sin Manager o antes de leer su información. El ⋯ del PR no existe cuando no corresponde |
| F10 | 3 | Abre el borrador con el texto escrito y sin enviar (ningún `POST`). El texto no está en `location` ni en `history.state`. Un borrador con texto no se pisa: aparece la línea «Tenías un borrador sin enviar» |
| F11 | 1–3 | Las capturas que cambien se regeneran en la imagen fijada de CI; el invariante de la terminal (ningún `resize`) sigue en verde |

### 7.3 Validación de la candidata (laboratorio, adaptador real)

En el mismo laboratorio, con la rama candidata (`experiments/e8b1b-qa`), datos ficticios y una copia del login:

| # | Caso | Se espera |
|---|---|---|
| V1 | La medición de §2 de nuevo: `convs`, `resumed`, `ctxreset`, `inv antes`, `memreset`, `inv después` | En «después», **cero** archivos de T1, T2, R1 y R2. Todo lo de «fuera de la lista» igual que antes (`diff`). Ningún centinela en `.st/claude-state` ni en `.st/acp`. Hash de `.credentials.json` igual |
| V2 | Un mensaje en cada conversación vieja (A, B, C) | `done` en una sesión nueva. Ninguna «cannot open the session» (el caso de §5.2) |
| V3 | Reinicio con un turno en curso | `409 busy`, nada borrado |
| V4 | Reinicio con una sesión abierta en reposo, y un mensaje después | Su transcripción no reaparece (§5.1) |
| V5 | Lo que no se toca | Los mensajes del espacio siguen (cantidad igual en la base). Lo anotado queda archivado. Proyectos autorizados, perfil, modelo y `CLAUDE.md` iguales |
| V6 | La confirmación en la interfaz | El texto nuevo, con la cantidad de recuerdos |
| V7 | Si D3 se decide «adentro» | En «después», cero en `st-attach` y `st-pages-<uid>`, con el parche de `/tmp` del laboratorio puesto |

PR 1 a 3 en el navegador, con el mock y una pasada por la app real del laboratorio: las cinco páginas, un borrador
enviado y uno abandonado, y «Preguntarle…» con un proyecto marcado y otro sin marcar. **Sin validar por diseño:** Safari
y un teléfono real (lo prueba la persona, `ux-8b1b-detalle.md` §10).

**Release.** PR 1 a 3 se publican como frontend. El PR 4 sale en un release de backend con el GO de la persona.
Después del deploy no se corre «Reiniciar memoria completa» en el Manager de la persona: es irreversible y lo decide
ella.

— `@qa` (Shared Terminal)
