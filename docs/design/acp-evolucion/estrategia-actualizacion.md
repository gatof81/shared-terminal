# Estrategia de actualización de Claude ACP y mantenimiento de adaptadores

Tarea #875 (épica #869). Propuesta: no cambia código ni producción, y nada de lo que describe está
autorizado todavía. Fecha: 2026-12-21.

Insumos: [`claude-acp-actualizacion.md`](./claude-acp-actualizacion.md) (#870, lectura de notas y código) y
`lab-claude-acp.md` (#871, PR #1270, laboratorio de @qa).

Origen de cada afirmación:

- **[L]** probado en laboratorio por @qa (#871), con el escenario que lo respalda.
- **[C]** verificado en código de `main`, hoy.
- **[D]** documentado en el repositorio o en las notas del adaptador.
- **[H]** hipótesis o propuesta: nadie lo ejecutó.

## 1. Recomendación

**Actualizar a 0.119.0, de a un agente, empezando por un piloto que no necesita ningún cambio de código.**
No esperar y no corregir antes del piloto.

- **Por qué actualizar:** el laboratorio no encontró ningún bloqueo [L: 26 escenarios por protocolo y 12
  con el runner real, en las dos versiones]. La reanudación cruzada funciona en los dos sentidos, así que
  volver atrás no pierde sesiones [L: `cross`, `crossrich`].
- **Por qué no esperar:** el atraso crece una versión cada dos días, y el CLI que trae la candidata
  arregla reanudación y compactación en sesiones como las nuestras [D: `claude-acp-actualizacion.md` §5].
- **Por qué no corregir antes:** los tres cambios de comportamiento están en caminos de error [L], y un
  agente piloto nuevo los puede atravesar sin riesgo para el trabajo real.
- **Qué sí va antes de migrar a los agentes actuales:** una comprobación de sus archivos de ajustes y un
  cambio chico de backend y runner (§4). Eso sí necesita un release, y por lo tanto tu GO.

Orden propuesto:

| Paso | Qué | Necesita |
|---|---|---|
| 0 | Operación: comprobar la sintaxis de los ajustes de producción (lectura) y correr el laboratorio en Docker real | OPS-REQUEST (§8), partes A y B |
| 1 | Instalar 0.119.0 al lado de 0.108.0 en el host, y con él comprobar el esquema de los ajustes | Tu GO; OPS-REQUEST partes C y D |
| 2 | **Piloto**: un agente nuevo creado con 0.119.0 | Nada de código |
| 3 | Release chico: cambiar el runtime de un agente existente + dos ajustes del runner | Tu GO (deploy de backend) |
| 4 | Migrar los agentes actuales, de a uno | Tu visto bueno por agente o en bloque |
| 5 | Cambiar el valor por defecto; más adelante, retirar 0.108.0 | Tu GO (borrar es aparte) |
| 6 | Cuota con hora de reposición (`-32003`) | Alcance aparte; no bloquea nada |

Condición ya cumplida: R45 está en producción con 0.108.0 [D: `docs/REGRESSIONS.md`, commit `eac9a450`],
así que una regresión del adaptador se puede atribuir.

## 2. Qué existe hoy para elegir la versión

Verificado en el código [C]:

- **Lado a lado ya funciona.** Cada versión es un directorio `claude-acp-<versión>/` en el directorio de
  runtimes del host, montado de solo lectura en `/opt/st-acp`. `acp-runtime/install.sh <dir> <versión>`
  lo crea y no toca los demás; repetirlo no hace nada.
- **La versión es por agente y se fija al crearlo** (`acp_agents.runtime`, `agents.ts:726–732`). El
  formulario de sesión nueva ofrece las instaladas (`GET /api/acp/runtimes`, `routes/acp.ts:1250`).
- **El valor por defecto es una variable de entorno**, `ACP_DEFAULT_RUNTIME` (`agents.ts:82`); cambiarlo
  no necesita código, sí reiniciar el backend.
- **No hay forma de cambiar el runtime de un agente que ya existe.** Ninguna sentencia actualiza esa
  columna y ninguna ruta la acepta (las únicas escrituras son `project_id`, modelo y effort,
  `max_concurrency` y `parallel_conversations`).
- **El runner toma el adaptador de su entorno al lanzarse** (`ACP_AGENT_CMD`, `agents.ts:2751`), y el
  bucle que lo relanza conserva ese entorno. Un cambio de runtime solo puede regir desde el próximo
  arranque de la sesión.

Consecuencia: el piloto con un agente nuevo se puede hacer hoy; migrar a `@architect`, `@developer`, `@qa`
y `@designer` necesita el cambio de §4.

## 3. Piloto

- **Quién:** un agente nuevo, creado con runtime `claude-acp-0.119.0`, en una sesión propia. No uno de
  los cuatro actuales: no se pueden cambiar todavía, y un agente nuevo no arriesga trabajo en curso.
- **Qué hace:** tareas reales de bajo riesgo, por ejemplo documentación y revisiones de solo lectura, con
  conversaciones y al menos un trabajo con worktree.
- **Cuánto:** hasta juntar unos 50 mensajes y al menos tres días con la sesión abierta, para que aparezca
  una compactación en reposo y un cambio de día.
- **Antes de empezar:** si para entonces salió una 0.119.1, @qa repite solo `compat.mjs` contra ella y se
  instala esa. Seis de las once versiones anteriores (0.108 a 0.118) tuvieron un parche en tres días o
  menos [C: fechas de npm].

Criterios de aceptación, todos medibles:

1. Ningún mensaje `failed` o `uncertain` cuya causa sea el adaptador.
2. Al menos una compactación vista, y el prompt siguiente lleva `[st-contexto]`.
3. Cambio de conversación y vuelta, y un trabajo con worktree, conservando contexto.
4. Un proceso con `st keep` que sobrevive con la sesión en reposo por horas, y se libera al detenerlo.
5. Una pregunta a la persona respondida desde el chat.
6. «Conectar cuenta» funciona de punta a punta. Es lo único del camino normal que el laboratorio no pudo
   probar [L: §6 de `lab-claude-acp.md`].
7. Sin procesos `claude` huérfanos después de 24 horas.
8. Contexto base de una sesión nueva y tokens por turno dentro de ±10 % de la línea de la Etapa 7. Nota:
   `model_usage` da unos 1,2 mil tokens menos por sesión nueva, porque ya no suma el título [L: `usage`].
9. Memoria por slot no mayor que con 0.108.0.

Vuelta atrás del piloto: dejar de usar ese agente. Nada más cambió.

Se corta el piloto, sin esperar, si: el adaptador entra en un ciclo de reinicios, una sesión no abre con
ajustes válidos, se pierde contexto tras reanudar, o aparecen dos `uncertain` sin causa conocida.

## 4. Cambios mínimos antes de migrar a los agentes actuales

Un solo release de backend. El runner viaja con el backend, así que es un deploy y necesita tu GO.

**4.1 Cambiar el runtime de un agente existente** [H]

- `runtime` como campo de `PATCH /api/acp/agents/:name`, validado contra los instalados, con su método en
  `AcpAgents` (toda escritura ACP pasa por ahí).
- Rige desde el próximo arranque de la sesión; la respuesta lo dice. Sin reinicio en caliente: es una
  operación rara y así no hay que tocar el bucle del runner.
- En la interfaz alcanza con mostrar el runtime en la ficha del agente y ofrecer los instalados.

**4.2 Dos errores que hoy quedan como «incierto» aunque nada corrió** [L: R10, R11; C: `runner.mjs`]

| Caso | Hoy con 0.119.0 | Propuesta |
|---|---|---|
| 403 que no es de token revocado: `-32603` con `errorKind: authentication_failed` y sin actividad de herramientas en el turno | `uncertain` más un informe de recuperación que también falla | «No se ejecutó»: `failed` con la nota del adaptador, sin informe. El caso es raro contra la API directa |
| Archivo de ajustes inválido: `session/new` o `resume` fallan con `data.settingsErrors` | `failed` cada mensaje que se reclama, uno tras otro | Devolver el mensaje a la cola y esperar a que el archivo cambie, como con la falta de login; el motivo a la ficha del agente. La espera es **por sesión**, no por agente: un `.claude/settings.json` roto en un worktree (`.st/ctx/<id>/`) frena solo ese trabajo, y uno roto en el HOME frena todo. Lo arregla la persona desde la Terminal de la sesión: el agente no puede, porque no llega a abrir sesión ahí |

- Los dos son inofensivos con 0.108.0: esos errores no llegan con esa forma [L].
- **Van antes de la migración general, no antes del piloto.** El segundo importa más: un agente que rompe
  su `settings.json` vacía su cola, y la Etapa 7 va a pedirles a los agentes que editen ese archivo.

**4.3 Lo que no cambia**

- `install.sh` ya recibe la versión como argumento [C]. Su valor por defecto y `ACP_DEFAULT_RUNTIME`
  siguen en 0.108.0 hasta el paso 5.
- No declarar `sessionWriterGuard`, no migrar a ACP v2, no tocar la imagen de sesión.

## 5. Migración, valor por defecto y retiro

- **De a un agente**, del de menor riesgo al de mayor: `@designer`, `@qa`, `@developer`, `@architect`.
- Por agente: sin mensaje en curso y sin proceso con `st keep`; ajustes validados en sintaxis **y en
  esquema** (§8, partes A y D) el mismo día del cambio; cambiar el runtime;
  reiniciar la sesión; un mensaje de humo en una conversación existente (reanuda una sesión creada con
  0.108.0 [L: `cross`]).
- **Vuelta atrás por agente:** volver el campo a `claude-acp-0.108.0` y reiniciar la sesión. Las sesiones
  ya continuadas con 0.119.0 se reanudan con 0.108.0 [L: dos idas y vueltas, con herramientas, tarea de
  fondo y compactación]. Límite: el laboratorio no probó transcripts con funciones que el runner no usa.
- **Valor por defecto:** una semana después del último agente migrado sin incidentes, cambiar
  `ACP_DEFAULT_RUNTIME` y el valor por defecto de `install.sh` y de `.env.example`.
- **Retiro de 0.108.0:** no antes de un mes. Es borrar unos 430 MB del host: tu aprobación explícita.

## 6. Cuota con hora de reposición: después

Con 0.119.0 la cuota agotada llega como `-32003` con `data.resetsAt` [L: `apierrors`]. Permite que el
runner deje de reclamar hasta esa hora y que la interfaz diga cuándo vuelve el agente. Es una mejora, no
una condición: necesita decidir qué se muestra y qué pasa con el turno que el límite cortó a mitad.
Propongo abrirlo como alcance aparte una vez migrados los agentes.

## 7. Mantenimiento (frente E)

Un script, una corrida programada y este documento. Sin servicio ni tablero nuevo.

**Versión fijada.** Sigue igual: versión exacta por directorio, nunca `latest`. Hoy el número está en
cuatro lugares (`install.sh`, `agents.ts`, `.env.example`, `docs/ACP_AGENTS.md`) [C]; al cambiar el valor
por defecto se tocan los cuatro en un mismo PR.

**Detección periódica** [H]. Un workflow semanal de GitHub Actions que corre un script sin dependencias:

1. compara la versión fijada con `npm view @agentclientprotocol/claude-agent-acp version`;
2. si hay atraso, baja las notas de versión intermedias y marca las líneas que nombran lo que usamos
   (`resume`, `close`, `async`, `auth`, `settings`, `quota`, `v1`, `BREAKING`);
3. instala la última en el runner de CI y manda solo `initialize`, sin credenciales: comprueba que
   responde protocolo 1 y que sigue ofreciendo `asyncTasks`, sin lo cual el runner no arranca [C:
   `runner.mjs:606`];
4. deja el resultado en **un** issue que se actualiza, no uno por versión.

No actualiza nada ni abre PRs.

El archivo del workflow no lo puede subir un agente: el token con el que trabajamos no tiene el permiso
`workflow`. Lo agrega la persona a partir del PR, o hace falta darle ese permiso al token. El script sí
va por PR normal.

**Resumen de cambios.** Quien evalúa una candidata usa como lista de control la tabla de puntos de
contacto de `claude-acp-actualizacion.md` §3 y agrega una sección corta a ese documento. No hace falta
repetir el análisis nota por nota salvo que el filtro del paso 2 marque algo.

**Regresión.** Los guiones de @qa quedan como batería fija (`experiments/acp-claude-lab/`, PR #1270):

- `compat.mjs`: 26 escenarios por protocolo. Es lo que se corre siempre ante una candidata.
- `runner-lab.mjs`: 12 escenarios con el runner y el backend reales. Se corre si `compat.mjs` muestra una
  diferencia, o si cambió `runner.mjs`.
- Las corre @qa a mano: necesitan un login y consumen (la corrida completa de #871 fueron 215 turnos, casi
  todo lectura de caché [L]). No van a CI: no hay credenciales ahí y no las pondría.

**Cuándo actualizar.** No en cada versión. Cuando se cumpla una de estas: hay un arreglo que necesitamos;
el atraso pasa de dos meses; o un modelo nuevo exige un CLI más nuevo.

**Quién autoriza.** Igual que hoy: instalar en el host lo hace operación por pedido; cambiar el valor por
defecto y cualquier release de backend, con tu GO.

**Otros adaptadores.** Si algún día se suma Codex (`runtimes-alternativos.md`), el mismo script acepta
otro nombre de paquete y la misma comprobación de `initialize`. No se construye hasta entonces.

## 8. OPS-REQUEST consolidado para Claude A (borrador)

**No publicado.** Queda acá para que lo veas antes. Las partes A, B y D no escriben nada en los datos de
producción; la C agrega un directorio en el host, y por eso necesita tu GO. La D depende de la C.
**La D tiene un riesgo propio:** ejecuta comandos que estén escritos en los archivos de ajustes de los
agentes, y por eso corre en un contenedor aislado. Conviene que la mires con atención antes de aprobarla.

> **OPS-REQUEST — Claude ACP 0.119.0: comprobaciones previas e instalación lado a lado**
>
> **Parte A — Lectura en producción: sintaxis de los ajustes.**
> Validar como JSON los archivos de ajustes de Claude Code de cada agente. En el host, el `~/.claude` de
> una sesión es `<WORKSPACE_ROOT>/<id de sesión>/.st/claude-state/`; su workspace es
> `<WORKSPACE_ROOT>/<id de sesión>/`, y cada worktree de trabajo, `.st/ctx/<trabajo>/` dentro de él.
> Archivos: `settings.json` y `settings.local.json` del `claude-state`, y `.claude/settings*.json` del
> workspace y de cada worktree. Informar por archivo solo la ruta, si es JSON válido y el mensaje de
> error. **No copiar contenido.**
> *Por qué:* con 0.119.0 un archivo inválido impide abrir la sesión.
> *Alcance:* **solo detecta errores de sintaxis.** 0.119.0 también rechaza un JSON válido con esquema
> incorrecto; eso lo cubre la parte D.
> *Riesgo:* ninguno; solo lectura.
>
> **Parte B — Laboratorio Docker, fuera de producción.**
> En el laboratorio (`experiments/acp-agents/lab-st.sh`), instalar el runtime `claude-acp-0.119.0`, crear
> un agente con ese runtime y una credencial de laboratorio, y correr
> `experiments/acp-claude-lab/runner-lab.mjs` (R1–R12). Devolver la salida completa.
> *Por qué:* el laboratorio de @qa corrió los «contenedores» como directorios del host; falta la imagen
> real, el montaje de solo lectura y la red de sesiones.
> *Riesgo:* ninguno para producción; consume tokens de la credencial que se use.
>
> **Parte C — Instalación lado a lado en producción. Requiere el GO explícito del dueño.**
> Comprobar espacio libre (hacen falta unos 450 MB). Desde un checkout de `main`, con la receta de
> `docs/ACP_AGENTS.md` §8 paso 2, que instala **dentro de la imagen de sesión** y no con el Node del
> host, cambiando solo la versión:
>
> ```bash
> docker run --rm -u 0 -v $WORKSPACE_ROOT:$WORKSPACE_ROOT -v $PWD/acp-runtime:/src:ro \
>   --entrypoint bash shared-terminal-session /src/install.sh $WORKSPACE_ROOT/.acp-runtime 0.119.0
> ```
>
> Confirmar que `GET /api/acp/runtimes` lista las dos versiones y que el valor por defecto sigue en
> 0.108.0.
> *Por qué:* habilita el piloto con un agente nuevo y la parte D.
> *Riesgo:* bajo. Agrega un directorio; no toca 0.108.0, la imagen, el backend ni ningún agente existente.
> *Vuelta atrás:* borrar ese directorio, con aprobación del dueño, cuando ningún agente lo use.
>
> **Parte D — Esquema de los ajustes, con el runtime de la parte C. Sin modelo y sin login.**
> Depende de la parte C: usa el `claude-acp-0.119.0` ya instalado lado a lado, montado de solo lectura.
> No instalar otra copia suelta en `/tmp` del host.
> Por agente, y otra vez el día en que se le cambie el runtime, pasar su workspace por
> `experiments/acp-claude-lab/settings-check.mjs` (PR #1295), **dentro de un contenedor descartable, sin
> red, con un usuario sin privilegios y el workspace montado de solo lectura**, desde un checkout que
> tenga ese guion:
>
> ```bash
> docker run --rm --network none --user 1000:1000 --entrypoint node \
>   -v $WORKSPACE_ROOT/.acp-runtime/claude-acp-0.119.0:/rt:ro \
>   -v "$PWD/experiments/acp-claude-lab/settings-check.mjs:/check.mjs:ro" \
>   -v $WORKSPACE_ROOT/<id de sesión>:/ws:ro \
>   shared-terminal-session /check.mjs --runtime /rt --workspace /ws
> ```
>
> *Qué hace:* por cada archivo de ajustes del agente (el de `.st/claude-state/` y los `.claude/settings.json`
> y `settings.local.json` de sus repos y worktrees) arma un HOME y un directorio temporales con solo una
> **copia** de ese archivo, y le pide al adaptador `initialize` y `session/new`, sin prompt. Informa la
> ruta original y lo que Claude Code rechaza (campo y mensaje), nunca el contenido. Salida 0: todos
> aceptados; 1: alguno rechazado; 2: corrida inválida.
> *Controles:* antes de los archivos corre tres casos propios (sintaxis rota y esquema inválido deben
> rechazarse, `{}` debe aceptarse). Si alguno no da lo esperado, la corrida es inválida y no vale ningún
> resultado.
> *Qué está probado:* el guion, sin login, en el laboratorio de @qa: 0.119.0 rechaza sintaxis rota y
> esquema inválido en el archivo del usuario, el del proyecto y `settings.local.json`, en 0,6 a 1 s por
> archivo y sin gastar tokens (`lab-claude-acp.md` §4.1.1).
> *Qué no está probado:* **el `docker run` de arriba.** @qa no tiene Docker. La primera corrida del
> operador es la prueba, y los tres controles son los que la validan.
> *Riesgo, y por qué el contenedor:* al abrir la sesión, Claude Code **ejecuta comandos que estén en los
> archivos copiados**: el hook `SessionStart`, `apiKeyHelper` y los ayudantes de credenciales de AWS. Se
> probaron dos formas de impedirlo desde el cliente (`disableAllHooks` y una credencial en el entorno) y
> ninguna funcionó. Un agente puede escribir su propio archivo de ajustes, así que correr esto en el host
> le daría a ese contenido los permisos del operador. Por eso: nunca en el host, nunca como root (el
> guion se niega), sin red, y con el workspace de solo lectura. Dentro de ese contenedor el comando no
> puede salir ni escribir en los datos del agente.
> *Por qué:* es la única forma de ver lo que 0.119.0 va a rechazar; un validador de JSON no alcanza.
>
> No incluye: cambiar el valor por defecto, cambiar el runtime de ningún agente, ni desplegar backend.

## 9. Decisiones que quedan para la persona

1. ¿Publico el OPS-REQUEST, partes A y B?
2. ¿GO a la parte C (instalar 0.119.0 al lado), a la D (comprobar el esquema de los ajustes) y al piloto
   con un agente nuevo?
3. ¿Apruebo como alcance el release chico de §4 (cambio de runtime por agente y los dos ajustes del
   runner)? Es un deploy de backend.
4. El mantenimiento de §7 (script y workflow semanal): ¿lo dejo como tarea para después de la migración?
   El archivo del workflow lo tendrías que subir vos, o darle al token el permiso `workflow`.
