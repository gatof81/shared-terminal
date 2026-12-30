# Colaboración entre proyectos · E0·3 — Un equipo de servicios sin repositorio Git

Evaluación de `@developer` para la tarea #1688 (épica #1685, Etapa 0). Es una caracterización: **no se
corrige nada**. Base: `main` en `581cf9f`. Las referencias `archivo:línea` son relativas a `backend/src/`
salvo que digan otra cosa. Los nombres son genéricos («Marketing», «Producto A») y los datos del
laboratorio llevan el marcador sintético `SINREPO-E0`.

Parte de la auditoría (IT §4, `inv-tecnica.md`), de la propuesta v3.1 (§8, `propuesta.md`) y de la
revisión de viabilidad (RV §6 fila 9, `revision-viabilidad.md`). Acá se verifica lo que esos documentos
daban por bueno, y se buscan las dependencias de Git que no listaban.

## 0. Resumen

1. **Un equipo sin repo ya puede trabajar en temas.** Verificado contra el router y la base reales: tema
   de la persona, pedido a un compañero dentro del tema y respuesta, tareas y objetivos, conocimiento,
   biblioteca de archivos, continuidad y aviso de dependencias. Nada de eso lee Git ni GitHub (§2).
2. **Lo que falta son los trabajos aislados**, y con ellos el paralelismo seguro. Sin trabajos, un agente
   con varios slots corre **una conversación por vez** (`checkout-busy`). La única otra salida es
   `parallel_conversations`, que no aísla nada (§3, D1–D3).
3. **El arreglo de la v3.1 (repo local + commit vacío) alcanza para crear un trabajo, no para limpiarlo.**
   Sin remoto, `st work clean` rechaza siempre un trabajo con algo commiteado («git ls-remote origin
   falló») o sin commitear. Solo se limpia uno que volvió a su base. Recomiendo revisar esa fila de la
   v3.1 (§5).
4. **El resto son textos.** El protocolo del runner dedica 5 de sus 26 frases (≈2,6 k de ≈10 k
   caracteres) a esperas de GitHub, worktrees y puertos de trabajo. Además manda builds, tests y procesos
   persistentes a un trabajo que este equipo no puede crear. La skill `coordinar` y el texto de
   continuación hacen lo mismo. No bloquea, pero empuja al agente a incumplir una regla o a frenarse.
   **Sin verificar con un modelo real** (D7–D9).
5. **Cosas que ya andan bien:** la vista Git sin repo avisa que no hay repositorio y no da error. La ronda
   de GitHub no lee nunca un proyecto sin repo, así que no aparece `unreadable/no-repo` en Pendientes
   (eso corrige k66). La interfaz de Automatización dice «Sin repositorio: los agentes no pueden declarar
   esperas».

## 1. Cómo se verificó

| Qué | Cómo | Real / simulado |
| --- | --- | --- |
| API de agentes (temas, mensajes, tareas, conocimiento, compartidos, esperas, continuidad, cola) | `acp/sinRepo.sqlite.test.ts` (nuevo, 8 casos): router `/api/acp` real sobre la base SQLite real (migraciones y triggers), el lector de esperas y el motor de continuidad reales | Real, salvo la autenticación de la persona (cabecera de test, como en el resto de las suites) y la red (GitHub rechaza todo: si algo lo leyera, el caso fallaría) |
| Trabajos | Los tres scripts reales de `acp/works.ts` corren con `sh` y `git` contra un directorio temporal que hace de workspace: primero un directorio común, después `git init` y después un commit | Real (`sh` + `git`). El contenedor es el del test, no la imagen de sesión |
| Limpieza de un trabajo sin remoto | El script `CLEAN` real sobre el worktree que creó el caso anterior | Real |
| Sesión, bootstrap, runner, memoria, skills, vista Git, protocolo | Lectura del código (con líneas) y de los tests que ya existen | Código |

Se corre con `cd backend && npx vitest run src/acp/sinRepo.sqlite.test.ts` (los 8 casos pasan, y
también `works.scripts.test.ts`). Biome y `tsc` están limpios. El test fija el comportamiento **de hoy**:
cada rechazo que fija es una limitación conocida, no un requisito. Si la Etapa 1 lo cambia, actualiza
el caso.

## 2. Capacidades verificadas

| Capacidad | Resultado | Evidencia |
| --- | --- | --- |
| Proyecto | Basta un nombre; `repo` queda NULL | caso «topics and sessions», alta de `p-marketing` |
| Temas y sesiones | El mensaje de la persona en un tema corre con `project_id` y `conversation_id` del tema. Un pedido de `@coord` a `@redactor` desde el tema sale en el mismo tema, y la respuesta vuelve a ese tema y proyecto. La sesión ACP es por conversación (`acp-runtime/runner.mjs:63-69`); el cwd es el workspace, sea o no un repo (`runner.mjs:58`, `:934`) | caso «topics and sessions» |
| Tareas y objetivos | Objetivo, tarea hija con responsable y enlace `pr` (es texto libre: `acp/tasks.ts:1535-1540`) | caso «tasks, goals…» |
| Conocimiento | `POST /knowledge` desde la sesión: 201, del proyecto, «por verificar»; la búsqueda lo encuentra | caso «tasks, goals…» |
| Biblioteca de archivos | `st share` (multipart) desde la sesión: 201, del proyecto; aparece en `/projects/:pid/shared` | caso «tasks, goals…» |
| Continuidad | Con automatización y continuidad activas, aprobar el alcance de una épica le entrega «Seguí con la tarea #N» al responsable | caso «continuity and task-deps» |
| Dependencias | Cerrar la última dependencia avisa al responsable (`task-deps`, espera interna que nace cumplida) | caso «continuity and task-deps» |
| Ronda de GitHub | Con la automatización activa, el proyecto no se lee: `read_state` sigue NULL | caso «the GitHub round never reads it» |
| Inicio del agente | Sin `config.repo` (ni otra etapa de bootstrap), no se retiene el runner (`holdUntilBootstrapped`) ni corre el bootstrap: el contenedor arranca y el runner toma mensajes (`routes/sessions.ts:502-523`) | Código. **Sin verificar con Docker** |
| Memoria nativa | `~/.claude/projects/<slug>/memory`. El slug sale del cwd: sin repo, el cwd de toda conversación es el mismo workspace, así que hay una memoria por agente, igual que con repo. La interfaz la lee de cualquier slug (`acp/agentMemory.ts:27`) | Código. **Cómo resuelve Claude Code el slug en un cwd que no es git: sin verificar acá**, lo mide el laboratorio de memoria (#1687) |
| Skills | Las compartidas las copia el runner a `~/.claude/skills` sin mirar el repo (`runner.mjs:200-240`). Las del proyecto viven en `workspace/.claude/skills` (`acp/agentSkills.ts:26`), que existe igual sin repo | Código |
| Directorios de trabajo | Conversaciones: el workspace. `/tmp/st-tmp/<n>/` y su poda no dependen de Git (`runner.mjs:1129-1141`) | Código |

## 3. Dependencias implícitas de Git, GitHub, worktrees o checkouts

«Bloquea» se refiere a un equipo de investigación, marketing o multimedia. El arreglo es el más chico que
veo; **no se implementa ahora**.

| # | Dependencia | Qué pasa hoy (evidencia) | ¿Bloquea? | Arreglo chico propuesto |
| --- | --- | --- | --- | --- |
| D1 | **Trabajos** (`st work new`) | Si el workspace no es un repo, `409 not-a-repo`: el `PREFLIGHT` exige que `git rev-parse --show-toplevel` sea el workspace (`acp/works.ts:78`, `:264-265`). Caso «works» | **Sí, para trabajar en paralelo o aislado** (dos pedidos de dos productos a la vez, un render largo mientras atiende otro tema). No bloquea el trabajo de a uno en temas | Ver D2 y §5: hoy la salida es un repo local; la alternativa es un trabajo sin Git (un directorio `.st/ctx/<id>` sin rama) |
| D2 | **La salida `git init`** (la fila de la v3.1) | Solo `git init`: `400 bad-base` con `base: "HEAD"` (`works.ts:85`). Con un commit vacío y sin remoto, el trabajo se crea en `work/<id>` desde `HEAD`; el `fetch` fallido no lo impide. Pero **`CLEAN` no lo limpia** si quedó un archivo sin commitear («cambios sin commitear», `works.ts:157`) ni si se commiteó algo («git ls-remote origin falló», `:162`). Solo se limpia uno que volvió a su base. El worktree arranca con lo **commiteado**: el material suelto del workspace no está adentro. Casos «works» y «cleaning a work…» | No bloquea crear trabajos. Bloquea **cerrarlos y limpiarlos** salvo descartando lo hecho: los worktrees se acumulan | Si se mantiene el repo local: documentar el cierre («lo entregable va a `st share`, después `git reset --hard <base>` y `st work clean`»), o que `CLEAN` acepte un repo **sin remoto** cuando la punta de la rama está commiteada y no hay nada suelto. Ver §5 |
| D3 | **Paralelismo en el checkout principal** | Dos temas y dos slots, sin `parallel_conversations`: el slot 2 no recibe nada (`204`) y el mensaje espera con `checkout-busy` (`acp/waitReason.ts:99`; ACP_AGENTS §3b). Caso «two topics, two slots» | **Sí, para un especialista compartido entre productos**: atiende a Producto A y a Producto B de a uno. `parallel_conversations` lo destraba, pero sin aislamiento (ACP_AGENTS §3b: «no technical isolation») | Nada nuevo si se resuelve D1/D2. Mientras tanto, para un equipo sin código que no escribe sobre archivos compartidos, `parallel_conversations` es aceptable. Es una decisión por agente que ya existe en Ajustes |
| D4 | **`st wait`** (pr-checks, pr-merged, run, comment, deploy) | `409 no-repo` (`acp/externalWaits.ts:315`, `:372`) y `409 deploy-not-configured` (`:399-404`). Caso «GitHub waits» | No: el equipo no tiene nada en GitHub que esperar. Lo que sí le faltaría (esperar un render o un servicio externo) no existe para nadie | Ninguno ahora |
| D5 | **`st task link <id> pr <n> --wait`** | Graba el enlace y rechaza la espera: `409 no-repo` con `linked: true` (`routes/acp.ts:1237-1262`). Un `pr` sin `--wait` es texto libre (`tasks.ts:1535-1540`). Caso «GitHub waits» | No | Ninguno: el `linked: true` ya avisa del resultado parcial |
| D6 | **Ronda de GitHub y Pendientes** | Lee solo proyectos con esperas abiertas, `automation != 'off'` y `kind = 'project'` (`externalWaits.ts:1890-1898`). En un proyecto sin repo nada abre una espera: las de GitHub se rechazan (D4), `task-deps` y `continuation` nacen cumplidas, y `at`/`digest` son del Manager. Por eso `unreadable/no-repo` (`:1956`) no aparece. Caso «the GitHub round never reads it» | No | Ninguno. **k66** (conocimiento) dice que un proyecto sin repo «queda unreadable/no-repo y aparece en Pendientes»: hoy no es así para un proyecto común. Hay que actualizar esa entrada |
| D7 | **Texto de continuación** | «No tiene un trabajo tuyo activo: si escribe en el repo, creá uno (st work new @vos <id>)…» (`externalWaits.ts:2733`). Va en toda continuación dirigida al tema de la tarea. Caso «continuity…» | No: es condicional («si escribe en el repo»). Pero sugiere algo que en este equipo falla | Reformular la condición en función del workspace, no del proyecto: «si tu workspace es un repositorio y vas a escribir en él…» |
| D8 | **Protocolo del runner** | Frases que solo valen con Git: esperas de GitHub (`acp-runtime/runner.mjs:140`), «fuera de un trabajo… lo que escriba en el repo… corra builds o tests, o deje un proceso persistente va en un trabajo» (`:143`), trabajos aislados (`:149`), puertos de trabajo (`:150`) y `st work clean` (`:151`). Son ≈2,6 k de ≈10 k caracteres, en todos los turnos | **Puede bloquear en la práctica**: un agente de multimedia que necesita correr un proceso largo recibe la orden de hacerlo en un trabajo que no puede crear. O la incumple o se frena a preguntar. **Sin verificar con un modelo real** | Una frase condicional: «Si tu workspace no es un repositorio git no hay trabajos: corrés en el workspace, lo temporal va en /tmp/st-tmp/<n>/ y lo entregable con st share». Las frases de trabajos se mantienen tal cual. El runner puede saber si hay repo con un `git rev-parse` al arrancar |
| D9 | **Skill `coordinar`** | El cierre se describe con PR, CI y merge: código en paralelo en trabajos (`acp-runtime/skills/coordinar/SKILL.md:70`), `st wait` de GitHub (`:80-81`), enlaces a PR y CI (`:89-90`), LGTM de PR (`:96`), trabajos cuyo PR se mergeó (`:111`) | No bloquea; confunde. La revisión de una entrega de marketing es sobre un archivo compartido o una entrada de conocimiento, y la skill no lo dice | El párrafo condicional de la v3.1 §8 tal cual: en un equipo sin repo, el entregable es un compartido o una entrada de conocimiento, y la revisión se hace sobre eso |
| D10 | **Vista Git** | Sin repo, `git status` falla con «not a git repository» y la ruta responde `{repo: false, candidates}`, no un error (`gitReadOnly.ts:633-639`). La vista muestra «La raíz del workspace no es un repositorio git» y ofrece los repos que encuentre (`frontend/src/gitView.ts:832-850`; test `gitReadOnly.test.ts:283`) | No | Ninguno. Se podría ocultar la pestaña, pero no hace falta |
| D11 | **Bootstrap de la sesión** | El clon es opcional (`config.repo`); sin etapas configuradas no hay bootstrap ni retención (`routes/sessions.ts:502-523`). El entrypoint no usa Git: escribe el `.gitignore` de `.st/` por si el workspace es un repo (`session-image/entrypoint.sh:349-350`) | No | Ninguno. **Sin verificar con Docker** |
| D12 | **Instalar skills desde la interfaz** | Solo desde un commit de un repo público `https://github.com/<owner>/<repo>` (`acp/skillsScript.ts:8`; `agentSkills.ts:33`). No depende del repo del proyecto, pero sí de GitHub como origen | No: las skills se pueden publicar en un repo público aparte, o el agente puede escribirlas en `~/.claude/skills` | Ninguno ahora. Si aparece la necesidad: instalar desde un compartido del proyecto |
| D13 | **Puertos** | El rango propio (`ST_PORT_BASE`) existe solo en un trabajo (`runner.mjs:901-906`). En el workspace no hay rango asignado | No: un servidor de vista previa usa cualquier puerto libre; con D3 corre una sola conversación por vez | Ninguno |
| D14 | **Nombres en `st status` y la cabecera** | La sección se llama «esperas de GitHub» (`acp-runtime/bin/st:51`) | No | Ninguno |

## 4. Qué no se pudo verificar en este contenedor

- **Docker real.** El contenedor no tiene `docker` ni su socket. No se creó ninguna sesión desde la
  imagen, no corrió el bootstrap y no arrancó un runner con un adaptador real. Lo de D11 y el inicio del
  agente sale del código.
- **El comportamiento del modelo ante el protocolo** (D7–D9). Que un agente sin repo se frene o incumpla
  la regla de «procesos persistentes en un trabajo» es una inferencia del texto. Medirlo pide un agente de
  laboratorio con modelo real: no lo corrí para no gastar sin necesidad. Puede ir en el piloto.
- **El slug de memoria de Claude Code en un cwd que no es git.** Lo mide el laboratorio de memoria (#1687).
  Acá solo se ve que, sin trabajos, todas las conversaciones de un agente sin repo comparten el mismo cwd.
- **Los scripts de trabajos dentro de la imagen de sesión.** Corrieron con el `sh` y el `git` del
  contenedor de test, igual que `works.scripts.test.ts`, no con los de Ubuntu 24.04.
- **La interfaz en un navegador** (vista Git, Automatización sin repo). Se citan el código y sus tests.

## 5. Recomendación y cambios respecto de la v3.1

- **La v3.1 §8 se confirma en lo general**: un equipo sin repo funciona hoy con temas, tareas,
  conocimiento, biblioteca, continuidad y dependencias. El piloto puede arrancar así, de a una
  conversación por vez.
- **Revisar la fila de trabajos de la v3.1 §8.** «Arranca con un repo local y un commit inicial vacío»
  deja crear trabajos, pero no limpiarlos (D2). Hay dos caminos chicos; elegirlos le toca a la Etapa 1:
  1. **Repo local + regla de cierre.** El entregable va a `st share` y el trabajo vuelve a su base antes
     de `st work clean`. Además, `CLEAN` acepta un repo sin remoto cuando no queda nada suelto. Es el
     cambio más chico, pero obliga a que el agente sepa Git para un trabajo que no es de código.
  2. **Trabajo sin Git cuando el workspace no es un repo.** Un directorio `.st/ctx/<id>` con su sesión,
     su `/tmp/st-tmp/<id>` y su rango de puertos, sin rama. Se limpia si no tiene procesos y lo
     entregable ya se compartió. Es más código en `works.ts`, pero es el modelo natural de un equipo
     cuyo producto son archivos.

  Mientras no se haga ninguno, `parallel_conversations` es la forma de atender dos productos a la vez,
  sabiendo que no aísla nada (D3).
- **Los textos (D7, D8, D9) son el arreglo más barato y el de más efecto**: una frase condicional en el
  protocolo, la reformulación de la continuación y el párrafo de la v3.1 en `coordinar`. Conviene que
  vayan antes de poner un equipo sin repo en el piloto.
- **Actualizar k66**: la ronda de GitHub no marca `unreadable/no-repo` a un proyecto común sin repo (D6).

— `@developer` (Shared Terminal)
