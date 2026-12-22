# Etapa 7 · 7I·3 — Contexto fijo de los agentes: aplicación, medición y receta

Historia #954 (I-8 a I-11 del issue #1246). Aplica lo propuesto en
[`inv-contexto-bajo-demanda.md`](./inv-contexto-bajo-demanda.md) (7A·11), primero en `@developer`.
Solo mecanismos nativos de Claude Code; no se borró ninguna skill y no hay gestor de capacidades.

## 1. Qué cambió

| Ficha | Dónde vive | Cambio |
|---|---|---|
| I-8 | `~/.claude/settings.json` del agente | `"permissions": {"deny": ["Workflow", "ScheduleWakeup", "ReportFindings", "ListAgents"]}` |
| I-9 | `~/.claude/settings.json` del agente | `"skillListingMaxDescChars": 250` |
| I-9 | Repo | El «cuándo usarla» al principio de `coordinar` (`acp-runtime/skills`) y de `shared-terminal-design` (`.claude/skills`) |
| I-10 | `~/.claude/settings.json` del agente | `"disableClaudeAiConnectors": true` (o `deniedMcpServers` uno por uno) y `"enabledPlugins": {"engineering@synced": false, "cowork-plugin-management@synced": false}` |
| I-11 | `~/.claude/CLAUDE.md` del agente | Se quita la sección «Identificación en GitHub»: la regla está en el `CLAUDE.md` del repo («Agent identification») |
| I-11 | Repo | «Reporting findings» pasa del `CLAUDE.md` a la skill de proyecto `reporting-findings`; en el `CLAUDE.md` queda una línea que la nombra |

De las 4 skills cuya descripción pierde el disparo con el corte (7A·11 §4.1):

- `coordinar`: reescrita; el disparo termina a los 116 caracteres. Además, el PROTOCOL la nombra.
- `mobile-native`: no se toca; se usó 2/2 con el corte (Opus y Fable).
- `animate`: no se toca; 2/2 con el corte (Opus y Fable).
- `anthropic-skills:pptx`: es de la cuenta y no se puede editar; 0 usos.

**Cuándo llega cada cosa:** los ajustes de usuario, en la próxima sesión nueva del agente;
`shared-terminal-design` y `reporting-findings`, al mergear (el checkout principal); la descripción
de `coordinar` va en el paquete del runner, así que llega con el próximo deploy de backend.

## 2. Medición antes/después

Sonda `experiments/e7-context/p7-agente-real.mjs`: la configuración **real** del agente (su
`~/.claude`, sin ajustes inyectados), con el PROTOCOL real, sobre una copia de laboratorio del
`CLAUDE.md`, el `DESIGN.md` y `.claude/` del repo. Con Opus, «antes» usa el `CLAUDE.md` del repo de `main` y «después», el de este PR; con Fable, los
dos usan el de este PR y solo cambian los ajustes del agente. El laboratorio no carga `MEMORY.md` (≈ 0,6 k en producción, igual en los
dos lados). n = 2 por celda **[M]**.

**Tokens de un mensaje vacío** (turno 1 / turno 2, el 2 ya con los MCP):

| Agente (modelo) | Antes | Después | Diferencia |
|---|---|---|---|
| `@developer` (Opus 5.5) | 39 047–40 951 / 44 740–44 972 | 26 604 / 29 347 | −12,4 a −14,3 k / −15,4 a −15,6 k |
| Config de `@developer` con Fable 5.2 (sonda para `@architect`) | 40 855–41 733 / 44 858–44 876 | 27 989 / 30 732 | −12,9 a −13,7 k / −14,1 k |

| | Antes | Después |
|---|---|---|
| Lista de skills | 27 936 B, 53 skills | 10 890 B, 42 skills (−12 de los dos plugins, +1 `reporting-findings`) |
| Instrucciones MCP (turno 2) | ≈ 4,2 kB | ≈ 1,9 kB (quedan context7 y playwright) |

**Disponibilidad**: tareas de trabajo real sin nombrar la skill; cuenta las que invocaron la skill
esperada con `Skill`:

| Tarea (skill esperada) | Opus antes | Opus después | Fable antes | Fable después |
|---|---|---|---|---|
| Layout nativo en teléfono (`mobile-native`, «fuera» con el corte) | 2/2 | 2/2 | 2/2 | 2/2 |
| Animación de un drawer (`animate`, «fuera») | 2/2 | 2/2 | 0/2 | 2/2 |
| Organizar un pedido con tres agentes (`coordinar`) | 0/2 | 2/2 | 1/2 | 2/2 |
| Cambiar un color del frontend (`shared-terminal-design`) | 0/2 | 0/2 | — | — |
| Revisar un archivo antes del merge (`reporting-findings`, nueva) | — | 2/2 | — | 2/2 |

- Ninguna skill dejó de usarse. `shared-terminal-design` no se invoca en una pregunta de 3 líneas
  ni antes ni después: el agente lee `DESIGN.md` directamente, que es lo que la skill indica.
- `reporting-findings` (tarea `revision`: revisar un `reconcile.ts` con un defecto, sin nombrar
  la skill ni el formato). Cuenta las respuestas con una etiqueta (`[BLOCKER]`, `[SHOULD-FIX]` o
  `[NIT]`) y los cuatro campos Where/What/Why it matters/Fix, que es lo que `rondas.mjs` reconoce
  como hallazgo: 2/2 con Opus y 2/2 con Fable. Llegaron a la skill de dos maneras: una vez con
  `Skill` y tres leyendo `SKILL.md` por la ruta que da el `CLAUDE.md`. Por eso el uso de esta skill
  no se mide solo con las invocaciones de `capability-usage.py`. No hace falta dejar la plantilla
  en el `CLAUDE.md`.
- Calidad (indicador grueso): los archivos producidos después traen las mismas técnicas clave
  (`dvh`, `safe-area-inset`, `interactive-widget`, `touch-action`; `prefers-reduced-motion`,
  `cubic-bezier`, `transform`).
- **Uso real** (`capability-usage.py`, línea de base del 1 al 21 de diciembre): `@developer`
  invocó `shared-terminal-design` 9 veces y `mobile-native` 2. La comparación con la semana
  siguiente al cambio queda pendiente; no bloquea a los demás agentes.

## 3. Ajustes por agente

Cada agente los aplica en su propio `~/.claude/settings.json` (se fusionan con lo que ya tiene);
la sección de `~/.claude/CLAUDE.md` la quita él mismo. **Se revierten** borrando la clave (o
volviendo `false` a `true` en `enabledPlugins`) y reponiendo la sección quitada. Si la sesión del
agente tiene una semilla de configuración (`agentSeed`) con `settings.json` o `CLAUDE.md`, un
re-bootstrap los reescribe: hay que actualizarla también (lo hace la persona).

| Agente | Ajustes | Estado |
|---|---|---|
| `@developer` | Los cuatro de §1, con `disableClaudeAiConnectors: true` | **Aplicado** (2026-12-21) |
| `@qa` | Igual que `@developer`. Usa playwright y chrome-devtools: son MCP propios, no los toca ningún ajuste | Listo; antes, `trigger-cut.py --skills 250` sobre las suyas |
| `@designer` | Igual, pero `skillListingMaxDescChars: 350`: `unslop` no se toca y su disparo empieza a los 299. Además, `deniedMcpServers: [{"serverName": "21st"}]` con el nombre exacto de `claude mcp list` (0 usos) | Listo; antes, `trigger-cut.py --skills 350` |
| `@architect` (Fable 5.2) | Corte a 250 y `deny` como `@developer` (sonda con Fable: sin pérdida, §2). En lugar de `disableClaudeAiConnectors`, `deniedMcpServers: [{"serverName": "claude.ai Cloudflare Developer Platform"}, {"serverName": "claude.ai Linear"}, {"serverName": "claude.ai Resend"}]`: usa Claude Docs y context7. Plugins apagados | Listo |

## 4. Receta para otro proyecto (una página)

1. **Medir el uso**: `experiments/e7-context/capability-usage.py` en cada agente, sobre sus propios
   logs. Da invocaciones de skills, llamadas por herramienta y por servidor MCP.
2. **Medir el peso**: `p7-agente-real.mjs vacio` (turno 1 y 2 con la configuración real) y, por
   cada skill que importa, una tarea que la pida sin nombrarla (`p7-agente-real.mjs <tarea>`).
3. **Revisar los disparos**: `trigger-cut.py --skills <N>`; las skills propias del repo llevan el
   «cuándo usarla» en la primera oración.
4. **Aplicar en un agente**, en su `~/.claude/settings.json` (nunca en la cuenta, que comparte la
   persona; nunca en el `.claude/settings.json` del repo, que afecta su terminal). Rige desde la
   próxima sesión nueva del agente; una sesión ya abierta sigue con lo que tenía:
   - `permissions.deny` de las herramientas con 0 uso;
   - `skillListingMaxDescChars: 250`, o el menor N que conserve el disparo de las skills usadas;
   - `disableClaudeAiConnectors: true`, o `deniedMcpServers` con el nombre de cada conector sin
     uso si alguno se usa;
   - `enabledPlugins: {"<plugin>@synced": false}` para los plugins sincronizados sin uso.
5. **Instrucciones sin duplicar**: lo del proyecto en el `CLAUDE.md` del repo y una sola vez; lo
   que solo sirve para una actividad (como el formato de revisión), en una skill de proyecto.
6. **Repetir 2** y comparar. Si no hay pérdida, pasar al siguiente agente; si el modelo es otro,
   repetir la sonda de disponibilidad con ese modelo.
7. **Una semana después**, repetir 1 y comparar el uso por skill. Si una se dejó de usar, subir N o
   reescribir su descripción, no borrarla.

No hace falta: borrar skills, `name-only` (pierde disponibilidad, 7A·11 §4), ni ningún gestor propio.
