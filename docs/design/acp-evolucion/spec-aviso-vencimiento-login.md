# Especificación: aviso de vencimiento del login de Claude

Tarea #1000 (épica #869). Solo especificación: implementarla necesita otro visto bueno de la persona.
Fecha: 2026-12-21. Base: [`autenticacion-persistente.md`](./autenticacion-persistente.md) §1–§2 y
`lab-claude-acp.md` §10 (PR #1270).

Marcas: **[M]** medido hoy en mi contenedor · **[L]** laboratorio de @qa · **[C]** código de `main` ·
**[D]** documentación oficial · **[H]** hipótesis.

## 1. Problema y objetivo

El login guardado de Claude Code vence a fecha fija, cada 27 a 30 días, y usarlo no la corre [D][M]. Hoy
se descubre cuando el agente ya dejó de trabajar: un corte de unas 10 horas en 32 días en `@architect` [M].

Objetivo: que la persona vea con días de margen qué agente está por vencer y lo renueve con «Conectar
cuenta», que ya existe. Nada más: no cambia cómo se autentica ningún agente.

Fuera de alcance: renovar solo, el token de un año, avisos por correo, otros runtimes.

## 2. De dónde sale la fecha

- `claude auth status --json`, campo **`loginExpiresAt`** (ISO, UTC), con el binario de Claude Code que
  trae el adaptador del agente. No el `claude` de la terminal, que es otra versión.
- La ruta se resuelve sin adivinar: el paquete de la plataforma del propio proceso,
  `<runtime>/node_modules/@anthropic-ai/claude-agent-sdk-<plataforma>-<arquitectura>/claude`; en la
  imagen, con 0.108.0, es `claude-agent-sdk-linux-x64` [M]. Si ese archivo no existe, o si hay más de un
  paquete que podría servir (por ejemplo la variante `-musl` al lado), se trata como «no se encuentra»:
  no se elige uno al azar.
- Medido con el binario de 0.108.0 (Claude Code 2.1.326) [M]: tarda 0,2 s, no gasta turnos, no escribe en
  el transcript y no modificó `.credentials.json`. El campo también está en 0.119.0 [L].
- La salida trae además correo y organización. El runner **lee solo** `loggedIn`, `authMethod` y
  `loginExpiresAt` y descarta el resto; nunca registra la salida.
- No es un riesgo nuevo: el adaptador ya corre esa misma consulta antes de cada sesión [C:
  `auth-status.js`].

Casos de la salida:

| Salida | Qué informa el runner |
|---|---|
| `loggedIn: true` y `loginExpiresAt` con fecha | Esa fecha |
| `loggedIn: true` y `loginExpiresAt: null` (otra credencial, p. ej. token por variable [L]) | «Sin fecha»: no hay aviso |
| `loggedIn: false` | Nada nuevo: ya lo cubre «necesita iniciar sesión» |
| Falla, vence a los 5 s, no es JSON o no se encuentra el binario | Nada: se conserva lo último informado |

Por confirmar al implementar [H]: si `loginExpiresAt` es la primera o la segunda de las dos fechas que
nombra la documentación. Una muestra sugiere la primera (27 días tras el login; el corte medido fue a los
30). Los umbrales de §5 sirven en los dos casos.

## 3. Cuándo se lee

En el runner, **solo el slot 1** (los slots comparten HOME, como con las skills) [C]:

Con un **temporizador propio**, independiente del bucle principal. No puede ir en el bucle: ese bucle
queda detenido mientras corre un mensaje (`await run(...)`) y hasta 20 s en cada reclamo (`CLAIM_WAIT_MS`,
`routes/acp.ts:103`) [C], y un agente ocupado es justo el que no debe quedar sin aviso.

- Al arrancar: una lectura.
- Cada 15 s: un `stat` de `.credentials.json`. Si su fecha de modificación cambió desde la última
  lectura, se lee en el acto. Así una renovación se refleja en segundos, también con el slot ocupado.
- Sin cambios en el archivo: como mucho una lectura por hora.
- Nunca dos a la vez: si una lectura o su informe al backend siguen en curso, el tic no hace nada.

El runner **no** vigila hoy ese archivo en general: `credentialsMtime()` (`runner.mjs:107`) solo se
compara durante la espera de login (`:1366`) [C]. El temporizador es nuevo y no toca esa espera.

Por qué es seguro con un mensaje en curso: la lectura es un proceso hijo aparte, de 0,2 s [M], que no
habla con el adaptador, no usa la sesión ACP y no escribe en el transcript ni en las credenciales [M]. El
runner ya hace trabajo por temporizador en medio de un turno: así manda la actividad al backend [C:
`runner.mjs:335`]. El temporizador no mantiene vivo al proceso (`unref`), como ese.

Solo para runtimes de Claude.

## 4. Cómo llega al backend

- Ruta nueva del runner, igual que las que ya existen para skills y modelo [C: `routes/acp.ts:2913–2952`]:
  `POST /api/acp/runner/login-expiry` con `{ expiresAt: string | null }`.
- Método nuevo en `AcpAgents` que valida (fecha ISO o `null`), guarda **en memoria** por agente con la
  hora de lectura, y publica el evento `agents` que ya refresca la interfaz. Toda escritura ACP pasa por
  `AcpAgents`.
- El mapa sigue el precedente de `loginMethods` (`agents.ts:2405`) y, como él, se borra al borrar el
  agente (`:2117`) [C].
- Sin columna ni migración. Tras un reinicio del backend el dato vuelve pronto: al arrancar, el backend
  reescribe el runner, y un runner en reposo se reinicia con el archivo nuevo y lee al arrancar [C:
  `runner.mjs:1374`]. Uno que está trabajando no se reinicia hasta quedar libre; para ese, el dato vuelve
  con la lectura horaria. Mientras falta, no se muestra nada: no se inventa un estado.
- `GET /agents` agrega `loginExpiresAt` a cada agente. La cuenta de días se hace al mostrar, no se guarda.

## 5. Qué muestra la interfaz

Una línea de estado y un pendiente; ninguna pantalla nueva.

| Días hasta la fecha | Ficha del agente (Ajustes) | Pendientes |
|---|---|---|
| Más de 14 | «Login de Claude: vence el 16 ene» en texto secundario | — |
| 14 a 6 | Igual, con «(en 9 días)» | — |
| 5 a 1 | «El login de Claude vence en 3 días», tono de aviso, con el botón «Conectar cuenta» | Una fila por agente: «@qa: el login de Claude vence en 3 días», con la misma acción |
| Hoy o ya pasó | «El login de Claude venció»; si además falló un mensaje, manda el estado «esperando login» que ya existe | Sigue la fila hasta que se renueve |

- La fila de Pendientes cuenta en el contador, como las interrupciones. Sale sola cuando la fecha
  informada vuelve a estar a más de 5 días.
- Sin botón «descartar»: el aviso es un hecho con fecha, y se va renovando.
- Fechas en la zona horaria del navegador, con el formato que ya usa la interfaz.
- Lo va a leer una persona con presbicia: la fila usa el tamaño y el contraste de las demás filas de
  Pendientes, sin letra chica.
- «Conectar cuenta» ya sirve para renovar con el login todavía vigente [D]: «sign in again in the browser
  with `/login` or `claude auth login`».

Si al implementar hace falta algo más que esto (por ejemplo una notificación push al entrar en los 5
días), se consulta a @designer y se decide aparte. No está en este alcance.

## 6. Con 0.108.0 y con 0.119.0

Igual en las dos: el dato sale del CLI incluido y el campo existe en ambos [M][L]. La especificación no
depende de actualizar el adaptador y puede salir antes o después.

## 7. Cambios

| Archivo | Cambio |
|---|---|
| `acp-runtime/runner.mjs` | La lectura, el temporizador (§2–§3) y el informe; unas 45 líneas |
| `backend/src/routes/acp.ts` | La ruta del runner y el campo en `GET /agents`; sumar al contador de `/inbox` |
| `backend/src/acp/agents.ts` | El método y el mapa en memoria, borrado al borrar el agente |
| `backend/src/acp/conversations.ts` (`inbox`, :685) | La lista de agentes con 5 días o menos: de ahí sale Pendientes [C] |
| `frontend/src/acpSettings.ts`, `acpInbox.ts`, `api.ts` | La línea, la fila y el tipo |
| `docs/ACP_AGENTS.md`, `docs/API.md` | El comportamiento y la ruta |

Un release de backend (el runner viaja con él) y uno de frontend. El deploy de backend necesita el GO de
la persona.

## 8. Criterios de aceptación

1. Un agente con login vigente muestra su fecha de vencimiento en la ficha, como mucho una hora después
   de arrancar su runner.
2. A 5 días o menos aparece una fila en Pendientes para ese agente y suma al contador; a más de 5 no.
3. Tras renovar con «Conectar cuenta», la fecha nueva aparece y la fila desaparece sin reiniciar nada, en
   menos de un minuto, **también con el slot 1 ocupado en un mensaje largo**.
4. La lectura no agrega nada al transcript de ninguna sesión, no gasta turnos y no modifica
   `.credentials.json`.
5. Ni el log del runner, ni el backend, ni la respuesta de la API contienen correo, organización ni
   token: solo la fecha.
6. Si la consulta falla o tarda más de 5 s, el runner sigue trabajando y no cambia lo informado.
7. Con una credencial sin fecha, no hay aviso ni error.
8. Un reinicio del backend no deja un aviso falso: sin dato, no se muestra nada.

## 9. Pruebas focalizadas

- **Runner** (vitest, con un binario falso que imprime JSON, como las pruebas que ya simulan el
  adaptador): los cuatro casos de §2; que no se informe más de una vez por hora; que un cambio de
  `.credentials.json` dispare la lectura **mientras un mensaje está en curso** (turno abierto en el
  adaptador simulado: la fecha nueva llega al backend antes de que el turno termine); que dos tics
  seguidos no lancen dos lecturas; que más de un binario candidato se trate como «no se encuentra»; que
  la salida completa no llegue al log.
- **Backend:** la ruta rechaza lo que no es fecha o `null` y solo acepta al runner; `/inbox` incluye al
  agente a 5 días y no a 6; el contador lo suma.
- **Frontend** (unitaria del modelo): el texto y el tono por tramo de días, con una fecha fija.
- **e2e:** un caso en el backend simulado con un agente a 3 días: la fila aparece en Pendientes y abre
  «Conectar cuenta». Sin capturas nuevas salvo que cambie una pantalla ya capturada.
- **A mano, una vez:** en una sesión de laboratorio, renovar el login y comprobar el criterio 3.

No hace falta más: no hay migración, ni concurrencia nueva, ni cambio en el camino de los mensajes.
