# Etapa 7 · 7A·11 — Contexto, skills, herramientas y MCP bajo demanda

Tarea #861 (historia #802). Parte de `inv-modelos-configuracion-contexto.md` (7A·3, #812): ahí está
la medición de los ≈ 41 k tokens iniciales y que `@developer` usó 2 de 53 skills. La pregunta
ahora es cómo mantener disponibles las capacidades especializadas sin cargarlas siempre, con lo que
el CLI y el adaptador ya traen. Es solo investigación y laboratorio: no se tocó la configuración
de ningún agente real.

**Marcas:** **[M]** medido, **[C]** cotejado (documentación contra el binario o los logs),
**[E]** estimado (con la cuenta a la vista) y **[S]** sin medir.

**Fuentes** (2026-12-21):

- **Adaptador** `claude-agent-acp` 0.108.0 con **Claude Code 2.1.326**, la versión que corren los
  agentes.
- **Documentación vigente de Claude Code** (code.claude.com, leída por context7), contrastada con el
  binario instalado: cada clave que se cita aparece en él.
- **Sonda nueva** `experiments/e7-context/p6-bajo-demanda.mjs`. Corrió con **Opus 5.5**, el modelo de
  `@developer`, `@designer` y `@qa`; `@architect` corre con Fable 5.2, así que para él la
  disponibilidad medida acá no vale sin repetirla (`acp_agents.model`, `GET /api/acp/agents`). La
  sonda corrió sobre una copia de laboratorio del `CLAUDE.md`, el `DESIGN.md` y `.claude/skills` del repo,
  con el PROTOCOL real y los ajustes pasados por `_meta.claudeCode.options.settings`. Fueron 41
  sesiones nuevas, todas descartables.
- **Uso real** de cada agente: `experiments/e7-context/capability-usage.py`, que cada uno corrió sobre
  sus propios logs (§3).

---

## 1. Inventario por capas del contexto inicial

Es el primer turno de un mensaje en una sesión nueva de `@developer`. El total y cada pieza se
midieron en 7A·3 §1.4 **[M]**. El reparto de la lista de skills por origen sale de los bytes de cada
entrada en la lista medida (0,34 tokens por byte) **[E]**.

| Capa | Pieza | Tokens | Quién lo pone |
|---|---|---|---|
| **Instrucciones fundamentales** | Prompt de sistema del CLI | 3 222 | CLI |
| | PROTOCOL (`systemPrompt` append) | 3 393 | Shared Terminal |
| | `CLAUDE.md` del repo | 7 013 | Proyecto |
| | `~/.claude/CLAUDE.md` del agente | 1 422 | Usuario (agente) |
| | `MEMORY.md` (índice) | 581 | Usuario (agente) |
| | Entorno, git status, fecha, atribución | ≈ 750 | CLI |
| | Encabezado `[st-msg …]` | 159 | Shared Terminal |
| **Skills: lista con nombre y descripción (53)** | 14 incluidas en el CLI (dataviz, code-review, claude-api, …) | ≈ 2 400 [E] | CLI |
| | 15 sincronizadas de la cuenta (`anthropic-skills:*`) | ≈ 3 780 [E] | Cuenta (claude.ai) |
| | 12 de plugins sincronizados (`engineering:*`, `cowork-plugin-management:*`) | ≈ 1 200 [E] | Cuenta (claude.ai) |
| | 10 propias del agente en `~/.claude/skills` | ≈ 1 830 [E] | Usuario (agente) |
| | `coordinar` | ≈ 165 [E] | Shared Terminal (la instala el runner) |
| | `shared-terminal-design` | ≈ 125 [E] | Proyecto (`.claude/skills`) |
| **Herramientas** | Esquemas de las 12 herramientas cargadas | ≈ 11 986 | CLI |
| | Lista de tipos de subagente | 1 179 | CLI |
| | Nombres de las herramientas diferidas del CLI (turno 1) | 765 | CLI |
| **MCP (desde el turno 2)** | Lista diferida de 61 herramientas, instrucciones de servidor y 5 definiciones cargadas | 6 102 en total | Cuenta (conectores ≈ 2 950 [M, por diferencia]) y usuario (context7, playwright ≈ 3 150 [E]) |
| **Conocimiento** | `[st-contexto]`: tarea, trabajo y hasta 5 títulos de conocimiento | 238 en el ejemplo; tope de 3 584 bytes (≈ 1,2 k [E]) | Shared Terminal |
| | `st know search` y `st know show` | Bajo demanda (11 búsquedas de `@developer` en 30 días) | Shared Terminal |

**Por origen** (turno 1 + MCP):

| Origen | Tokens |
|---|---|
| CLI | ≈ 20,3 k |
| Proyecto | ≈ 7,1 k |
| Cuenta | ≈ 8 k |
| Usuario (agente) | ≈ 7 k |
| Shared Terminal | ≈ 3,9 k |

El reparto es [E]; el total es [M].

## 2. Qué ofrece de forma nativa la versión instalada

| Mecanismo | Qué hace | Documentación | En 2.1.326 | Laboratorio |
|---|---|---|---|---|
| **Divulgación progresiva de skills** | Solo el nombre y la descripción están siempre; el `SKILL.md` se carga al invocarla | Sí | [C] | [M]: la lista tiene solo descripciones (`skill_listing`) |
| **`skillOverrides`** (`on`, `name-only`, `user-invocable-only`, `off`), en cualquier archivo de ajustes | Oculta o colapsa skills sin editarlas. **No se aplica a skills de plugins de marketplace** | Sí | [C] | [M]: con `name-only`, 51 de 53 quedaron sin descripción y la lista bajó de 27 936 a 5 254 B; las 12 de plugins conservaron la suya |
| **`skillListingMaxDescChars`** | Corta cada descripción a N caracteres (por defecto 1 536) | Sí | [C] | [M]: con 250, la lista bajó a 14 010 B |
| **`disable-model-invocation: true`** en el frontmatter | Saca la descripción del contexto; la skill queda solo para `/nombre` | Sí | [C] | [S]: equivale a `user-invocable-only`; un agente ACP no escribe `/nombre`, así que para él es como borrarla |
| Presupuesto de la lista (1 % de la ventana) | Si se desborda, el CLI quita primero las descripciones de las skills menos usadas | Sí | [S] | No se alcanza: 28 kB contra ≈ 10 k tokens de presupuesto con 1 M de ventana [E] |
| **Skills de proyecto (`.claude/skills`) frente a las de usuario (`~/.claude/skills`)** | Las de proyecto viajan con el repo y llegan a todo agente que trabaje en él | Sí | [C] | [M]: `shared-terminal-design` aparece en la lista del laboratorio |
| **Reglas con `paths:`** (`.claude/rules/*.md`) y `CLAUDE.md` de subdirectorios | Se cargan solo cuando se lee o edita un archivo que coincide | Sí | [C] | [S] |
| **`enabledPlugins`** (`nombre@marketplace: false`) | Apaga un plugin, con sus skills y sus MCP | Sí | [C] | [M]: con `engineering@synced` y `cowork-plugin-management@synced` en `false`, la lista quedó en 41 skills |
| **`disableClaudeAiConnectors`** o `ENABLE_CLAUDEAI_MCP_SERVERS=false`; **`deniedMcpServers`** para uno por uno | Apaga los conectores de claude.ai | Sí | [C] | [M]: las instrucciones MCP quedaron solo de context7 y el turno 2 sumó 2 743 en lugar de 5 693 |
| **Herramientas MCP diferidas** (`ENABLE_TOOL_SEARCH`, activo por defecto) | Solo los nombres; el esquema se carga con ToolSearch | Sí | [C] | [M]: 61 nombres en 1 903 tokens. Aun así, 5 definiciones llegan cargadas (Claude Docs y context7) |
| **`permissions.deny`** sobre herramientas | La herramienta desaparece de la lista | Sí | [C] | [M] en 7A·3 p5: −4 985 tokens |
| **MCP por proyecto** (`.mcp.json`, `enabledMcpjsonServers`/`disabledMcpjsonServers`) | Servidores que llegan con el repo | Sí | [C] | [S] |
| **MCP por sesión vía ACP** (`mcpServers` en `session/new`) | El runner puede pasar servidores por sesión. Hoy manda `[]` (`runner.mjs:838`) | Contrato ACP | [C] | [S] |
| **Subagentes con `mcpServers`, `skills` y `tools` propios** (`.claude/agents/*.md`) | Un MCP o una skill viven solo en el contexto del subagente | Sí | [C] | [S] |
| **Ajustes por sesión vía ACP** (`_meta.claudeCode.options.settings`) | Ajustes programáticos por sesión, que ganan sobre los archivos | Código del adaptador (`v1/acp-agent.js:7520`) | [C] | [M]: así se aplicó cada configuración de esta sonda |

Precedencia: proyecto > usuario y `settings.local.json` > proyecto. Un `true` de
`disableClaudeAiConnectors` en cualquier archivo gana [C].

## 3. Clasificación propuesta, con evidencia de uso

**Fuente** **[M]:** `capability-usage.py`, que cada agente corrió sobre sus propios logs del 1 al
21 de diciembre. La cobertura fue:

| Agente | Mensajes |
|---|---|
| architect | 1 787 |
| designer | 400 |
| developer | 1 791 |
| qa | 1 429 |

Se cuenta como uso solo la invocación con `Skill`: las lecturas de `SKILL.md` incluyen revisiones de
skills ajenas, según aclararon `@architect` y `@qa`. Ningún agente mandó nombres de otros proyectos.

**Herramientas** (llamadas en los cuatro agentes):

| Herramienta | Llamadas |
|---|---|
| Bash | 41 012 |
| Read | 2 812 |
| Write | 424 |
| ToolSearch | 148 |
| TaskStop | 106 |
| Edit | 85 |
| Monitor | 80 |
| Agent | 43 |
| Skill | 34 |
| WebFetch | 18 |
| AskUserQuestion | 15 |
| ScheduleWakeup | 7, todas de `@developer` |
| WebSearch | 6 |
| **Workflow** | **1** |
| **ReportFindings** | **0** |
| **ListAgents** | **0** |

**MCP, por servidor:**

| Servidor | Llamadas | De quién |
|---|---|---|
| playwright | 9 | developer 3, qa 4, designer 2 |
| context7 | 4 | architect |
| claude.ai Claude Docs | 1 | architect |
| chrome-devtools | 1 | qa |
| claude.ai Cloudflare, Linear, Resend | **0** | — |
| plugin `engineering` (atlassian, datadog, linear, notion, pagerduty, slack) | **0** | — |
| 21st (solo `@designer`) | **0** | — |

| Clase | Qué va | Evidencia de uso | Cómo se carga | Mecanismo |
|---|---|---|---|---|
| **Instrucciones fundamentales** | PROTOCOL, `CLAUDE.md` del repo y del agente, `MEMORY.md` | Siempre (cada turno) | Siempre | Como hoy. P5 saca lo que solo aplica a un área |
| **Skills frecuentes** | `coordinar` (architect 8, qa 1), `shared-terminal-design` (developer 9, designer 3) | ≥ 3 usos en el rol | Descripción completa | `skillOverrides: on` (es el valor por defecto) |
| **Skills especializadas usadas** | `mobile-native` (developer 2, qa 1, designer 1), `review-animations` (qa 1), `delegate-task` (architect 1), `claude-api` (architect 1), `anthropic-skills:docs` (architect 1), y las de `@designer`: `impeccable`, `unslop`, `learn-taste`, `prototype`, `hairline-adopt` (1 cada una) | 1–4 usos | Descripción corta | P1 (`skillListingMaxDescChars: 250`) |
| **Skills instaladas sin uso** | developer: animate, animation-performance, debugging-and-error-recovery, delegate-task, emil-design-eng, find-skills, gestures, incremental-implementation, setup-linear. qa: accessibility, animation-performance, break-ui, delegate-task, find-skills, setup-linear, web-design-guidelines. designer: accessibility, animate, break-ui, choreograph, coordinar, delegate-task, emil-design-eng, find-animation-opportunities, find-skills, gestures, hairline-create, improve-animations, remove-animations, setup-linear. architect: code-review-and-quality, find-skills, planning-and-task-breakdown, setup-linear | 0 en 20 días | Descripción corta (P1). `find-skills` y `setup-linear` tienen 0 en los cuatro y no son de ningún rol de este proyecto: candidatas a `off` | P1; `skillOverrides: off` solo si la persona lo aprueba |
| **Skills de la cuenta e incluidas sin uso** | 14 de las 15 `anthropic-skills:*`, las 12 de los plugins `engineering` y `cowork`, y 13 de las 14 incluidas en el CLI | 0, salvo `docs` y `claude-api` (architect, 1 cada una) | Descripción corta; los plugins, apagados | P1 + `enabledPlugins` (P3) |
| **Herramientas según el trabajo** | Workflow, ScheduleWakeup, ReportFindings, ListAgents | 8 en total, y en un solo agente | Negadas | `permissions.deny` (P2) |
| | AskUserQuestion, WebFetch, Agent | 15, 18 y 43 | Como hoy | — |
| **MCP específicos** | playwright, chrome-devtools (navegador: 10 llamadas) | Las pruebas de navegador de los cuatro agentes van por Bash | Diferidas, como hoy; un subagente si alguna vez pesan (P4) | Tool search |
| | context7, Claude Docs | 5, solo `@architect` | Diferidos solo en `@architect` | `deniedMcpServers` en los demás |
| | Cloudflare, Linear, Resend, plugin `engineering`, 21st | 0 | Apagados | `disableClaudeAiConnectors` / `deniedMcpServers` + `enabledPlugins` (P3) |
| **Conocimiento bajo demanda** | `st know search`/`show`; títulos en `[st-contexto]` | `@developer`: 11 búsquedas y 2 lecturas | Como hoy: solo títulos, el texto con `st know show` | Shared Terminal |

**Limitaciones del dato:**

- `@designer` tiene pocos mensajes (400).
- El script, en su primera versión, contó `synced` como skill y cortó los nombres de MCP en el
  primer «:». Los cuatro agentes lo marcaron y acá está corregido a mano; el script del repo ya lo
  arregla.
- Un uso por skill en 20 días no es estadística: la clase «especializada» se elige justamente para
  no perder esas skills.

## 4. Efecto medido en laboratorio

**Configuraciones** (las cuatro con el PROTOCOL y la copia del repo):

| Config | Ajustes |
|---|---|
| `hoy` | Ninguno extra (como los agentes) |
| `nombre` | `skillOverrides: name-only` para todo salvo `shared-terminal-design` y `coordinar`, y `permissions.deny` de Workflow, ScheduleWakeup, ReportFindings y ListAgents |
| `nombre_sin_cuenta` | `nombre` + `disableClaudeAiConnectors` + los dos plugins sincronizados en `false` |
| `corto` | `skillListingMaxDescChars: 250` + el mismo `deny` |

**Tokens, caché y tiempo de un mensaje vacío** (Opus 5.5, n = 1 por configuración) **[M]**:

| Config | Turno 1 | Turno 2 (con MCP) | Lectura/escritura de caché en el turno 1 | Primera salida | Lista de skills |
|---|---|---|---|---|---|
| `hoy` | 38 933 | 44 626 | 12 735 / 26 196 | 1,03 s | 27 936 B, 53 con descripción |
| `corto` | 29 235 (−9,7 k) | 34 928 | 22 183 / 7 050 | 1,15 s | 14 010 B |
| `nombre` | 26 321 (−12,6 k) | 32 014 | 0 / 26 319 | 1,01 s | 5 254 B, 14 con descripción |
| `nombre_sin_cuenta` | 24 918 (−14,0 k) | 27 661 (−17,0 k) | 22 183 / 2 733 | 0,95 s | 1 702 B, 41 skills |

- **Caché:** el prefijo (prompt de sistema + herramientas) se comparte entre sesiones nuevas que
  tienen la misma configuración, así que la primera sesión de una configuración nueva lo escribe una
  sola vez. El cambio no deja una penalidad permanente.
- **Tiempo hasta la primera salida:** no hay diferencia apreciable con n = 1. Queda **[S]** como
  métrica fina.
- **Este laboratorio no carga `MEMORY.md`**, porque la memoria va por directorio. Por eso `hoy` da
  38,9 k y no 40,9 k.

**Disponibilidad: ¿el agente usa la skill especializada cuando la tarea la pide?** Son tareas de
trabajo real: crear un archivo en una carpeta de prueba, sin mencionar la skill. Dos repeticiones por
celda; cuenta cuántas invocaron la skill con la herramienta `Skill` **[M]**:

| Tarea (skill esperada) | `hoy` | `corto` | `nombre` | `nombre_sin_cuenta` |
|---|---|---|---|---|
| Layout de pantalla completa nativo en teléfono (`mobile-native`, propia del agente) | **2/2** | **2/2** | **0/2** | 0/2 |
| Verificación previa al deploy con migraciones (`engineering:deploy-checklist`, plugin de la cuenta) | 1/2 | **2/2** | 2/2 (los plugins conservan la descripción) | 0/2 (plugin apagado) |
| Animación de apertura de un drawer (`animate`, propia) | 0/2 | — | 0/2 | 0/2 |
| Pregunta de 3 líneas sobre cualquiera de las tres | 0/1 | — | 0/1 | 0/1 |
| Pregunta de UI del repo (`shared-terminal-design`, frecuente) | La nombró sin leerla | — | La leyó (1/1) | La nombró sin leerla |

**Calidad** **[M, aproximada]**:

- La tarea conocida («qué no se puede hacer para ocultar la terminal») salió correcta en las tres
  configuraciones probadas, con la fuente bien citada.
- En los archivos producidos, las técnicas clave aparecieron en todas las configuraciones:
  - teléfono: `dvh`, `safe-area-inset`, `interactive-widget`, `overscroll`, `touch-action`;
  - animación: `prefers-reduced-motion`, `cubic-bezier`, `transform`.
- Con Opus, en estas tareas, no usar la skill no empeoró el resultado visible. Es un indicador
  grueso: no prueba la calidad de tareas largas.

**Lectura:**

1. **`name-only` pierde disponibilidad:** con solo el nombre, el modelo no reconoce cuándo aplica una
   skill (0/2 frente a 2/2). No cumple el pedido de la persona de no perder capacidades útiles.
2. **Con el corte a 250 no se observó pérdida en 2 skills × 2 repeticiones** (`mobile-native` y
   `engineering:deploy-checklist`, 2/2 cada una). Ahorra ≈ 4,7 k de la lista; los otros 5 k son del
   `deny`. La muestra es chica y poco sensible (`animate` da 0/2 incluso sin corte), así que no
   alcanza para decir que ninguna skill se pierde. Para eso está la tabla de §4.1.
   `mobile-native` tiene su «cuándo» fuera de los 250 y aun así se usó: el «qué» del principio
   alcanzó en esa skill.
3. **Apagar un plugin o un conector elimina la capacidad.** Corresponde solo para lo que el agente no
   usa nunca (0 llamadas), no para lo especializado.

### 4.1 Qué pierde cada descripción con el corte

Es una comprobación determinista, sin el modelo: `experiments/e7-context/trigger-cut.py` sobre la
lista medida (53 skills de `@developer`). Busca el texto de disparo («Use when…», «Usala…»,
«Triggers…»); si existe, informa si su oración termina antes del corte (**entero**), empieza antes y
termina después (**cortado**) o empieza después (**fuera**). Si no hay disparo, la descripción
misma es lo que el modelo compara **[M]**.

| Corte | Entero | Cortado | Fuera | Sin disparo | Sin disparo, recortada | Lista (caracteres, ≈) |
|---|---|---|---|---|---|---|
| 250 | 19 | 17 | **4** | 6 | 7 | 13 834 |
| 350 | 30 | 7 | 3 | 8 | 5 | 17 206 |
| 500 | 36 | 3 | 1 | 9 | 4 | 20 659 |

**Las de §3 con uso, y las del proyecto** (corte 250):

| Skill | Clase | Largo | Disparo en | Con 250 | Qué queda dentro de los 250 |
|---|---|---|---|---|---|
| `coordinar` | Frecuente (ST) | 468 | 366 | **fuera** | «Cómo coordinar un pedido de la persona en Shared Terminal — decidir si se hace directo…». Además, el PROTOCOL la nombra («Para coordinar, usá la skill coordinar») |
| `shared-terminal-design` | Frecuente (proyecto) | 334 | 208 | cortado | «…al crear, cambiar, revisar o validar cualquier UI del frontend… Usala antes de tocar frontend/src/styles…». Además, el `CLAUDE.md` del repo la nombra |
| `mobile-native` | Especializada (3 agentes) | 738 | 453 | **fuera** | «Make a web app feel native on a phone — … the 100vh bug, inputs that zoom…». Se usó 2/2 con el corte (§4) |
| `delegate-task` | Especializada (architect) | 421 | 0 | entero | — |
| `claude-api` | Especializada (architect, del CLI) | 1 157 | 151 | cortado | El disparo empieza a los 151 caracteres |
| `anthropic-skills:docs` | Especializada (architect, de la cuenta) | 1 004 | — | sin disparo (recortada) | «docs (editable docs people share…» |
| `engineering:deploy-checklist` | Plugin (laboratorio) | 244 | 39 | entero | Se usó 2/2 con el corte |
| `animate` | Sin uso | 472 | 264 | **fuera** | «Build an animation from scratch…» (0/2 también sin corte) |
| `anthropic-skills:pptx` | Sin uso | 960 | 548 | **fuera** | — |
| `impeccable` | Especializada (designer) | 188 | 0 | entero | Completa |
| `hairline-adopt` | Especializada (designer) | 290 | 0 | entero | — |
| `learn-taste` | Especializada (designer) | 111 | — | sin disparo | Completa |
| `prototype` | Especializada (designer) | 175 | — | sin disparo | Completa |
| `unslop` | Especializada (designer) | 670 | 299 | **fuera** | Sin otra vía: ni el PROTOCOL ni el `CLAUDE.md` la nombran |
| `review-animations` | Especializada (qa) | 159 | — | sin disparo | Completa |

**Corte a 250 en todas las skills propias de cada agente** (`trigger-cut.py --skills`, que corrió
cada uno en su contenedor) **[M]**:

| Agente | Entero | Cortado | Fuera | Sin disparo | Total |
|---|---|---|---|---|---|
| developer | 3 | 5 | 3 | 1 | 12 |
| designer | 5 | 5 | 7 | 3 | 20 |
| qa | 3 | 2 | 3 | 2 | 10 |

En `@developer` las cuentas salen de la lista medida, que incluye `shared-terminal-design` y no la
carpeta `synced`. El patrón del script no reconoce algunos disparos, como «when they ask questions
like…» de `find-skills`, y los cuenta como «sin disparo».

**Qué dice la tabla:**

- A las 4 que quedan **fuera**, el corte les quita la frase de disparo. Las dos que importan
  (`coordinar` y `mobile-native`) se sostienen por otra vía:
  - `coordinar` la nombra el PROTOCOL;
  - `mobile-native` se activó solo con el «qué» (2/2).
- Las otras 2 no tienen uso.
- Entre las especializadas usadas de los cuatro agentes, la única que el corte deja sin disparo y
  sin otra vía es **`unslop`** (`@designer`, 1 uso). Su caso habría que resolverlo antes de aplicar
  P1 a `@designer`.
- Las **cortadas** conservan el comienzo del disparo, no su lista completa de casos.

## 5. Propuestas

Todas son de **configuración**: ajustes de Claude Code, ningún código. Necesitan el GO de la persona.

### P1 — Descripciones cortas para toda la lista (`skillListingMaxDescChars`)

| | |
|---|---|
| Problema | La lista de skills son 9,5 k tokens, el 23 % del contexto inicial [M, 7A·3] |
| Evidencia y confianza | `corto`: lista de 27 936 a 14 010 B; no se observó pérdida en 2 skills × 2 repeticiones [M, confianza baja-media]. Con el corte a 250, 4 de 53 descripciones pierden su disparo y 17 lo pierden en parte (§4.1) [M] |
| Impacto | ≈ −4,7 k tokens por sesión, en cada llamada al modelo [E: 9,7 k − 5 k del deny] |
| Solución | `"skillListingMaxDescChars": 250` en el `~/.claude/settings.json` de cada agente. Se puede poner también en el `.claude/settings.json` del proyecto, pero entonces afecta a la terminal del owner |
| Alternativas | `name-only` (pierde disponibilidad, §4); borrar skills (descartado por la persona); reescribir cada descripción (no se puede con las de la cuenta ni las del CLI) |
| Complejidad y riesgo | Una línea, más reescribir dos descripciones que son del repo. Riesgo: las 4 «fuera» de §4.1; dos no tienen uso y las otras dos se sostienen por otra vía. Mitigación: poner el «cuándo» al principio de `coordinar` (`acp-runtime/skills`) y de `shared-terminal-design` (`.claude/skills`), que son del repo. En `@designer`, `unslop` (disparo a los 299) pide reescribir su descripción, que es una skill propia del agente, o usar un corte de 350 solo en ese agente. Para las de terceros, si una «fuera» empieza a usarse, `skillListingMaxDescChars` es global: o se sube a 350 (3 fuera, ≈ +3,4 k caracteres) o se acepta. Antes de aplicarlo en un agente, correr `trigger-cut.py --skills` sobre las suyas |
| Dependencias | Ninguna; ya está en 2.1.326 |
| Métrica de éxito | Lista ≤ 14 k B en el transcript y el mismo uso de skills por agente en `capability-usage.py` |
| Qué toca | Configuración |

### P2 — Negar las herramientas sin uso

Es O1 de 7A·3, ya medida: −4 985 tokens. Va en `permissions.deny` del `~/.claude/settings.json` de
cada agente. Entre las 4 herramientas suman 8 llamadas en los cuatro agentes, todas de `@developer`
(§3). Qué toca:
configuración.

### P3 — Lo que el agente no usa nunca: apagarlo en su ajuste de usuario, no borrarlo

| | |
|---|---|
| Problema | Conectores de la cuenta y plugins sincronizados sin uso (§3: 0 llamadas, salvo Claude Docs, con 1 de `@architect`) ocupan ≈ 1,2 k (skills de plugins) + ≈ 2,9 k (conectores) desde el turno 2 |
| Evidencia y confianza | `nombre_sin_cuenta` frente a `nombre`: −1,4 k en el turno 1 y −4,4 k en el turno 2 [M]. Uso en los cuatro agentes: 0, salvo Claude Docs (1) [M, ver §3] |
| Solución | Por agente, en `~/.claude/settings.json`: `disableClaudeAiConnectors: true` (o `deniedMcpServers` para dejar alguno) y `enabledPlugins: {"<plugin>@synced": false}`. Se vuelve a encender con la misma línea |
| Alternativas | Desconectarlos en la cuenta de claude.ai (afectaría también a la terminal y al chat del owner) |
| Riesgo | Medio: si un agente los necesita, no los tiene hasta que se enciendan. Por eso solo lo que tiene 0 uso |
| Métrica de éxito | Turno 2 sin `mcp_instructions_delta` de esos servidores; ninguna tarea bloqueada por la falta |
| Qué toca | Configuración |

### P4 — Capacidades de un solo tipo de trabajo, fuera del contexto principal

Es para lo que se usa rara vez pero pesa: un MCP grande como playwright, o un conjunto de skills de
diseño.

- **Solución nativa:** un subagente de proyecto (`.claude/agents/<nombre>.md`) con `mcpServers:`
  inline y `skills:` precargadas. El MCP conecta solo cuando el subagente arranca, y el contexto
  principal ve únicamente su descripción en la lista de subagentes (≈ 50–100 tokens) [C,
  documentación].
- **Estado:** [S] en laboratorio. Hace falta una sonda con un subagente `browser-tester` y medir el
  turno 1 y la disponibilidad. No conviene hasta que haya un MCP que de verdad pese: hoy los MCP
  están diferidos y su costo es la lista de nombres.
- **Qué toca:** instrucciones del proyecto (un archivo en el repo).

### P5 — Instrucciones por ruta

- **Solución nativa:** mover del `CLAUDE.md` del repo lo que solo aplica al tocar un área (p. ej. la
  tabla «Before touching X» o el bloque de e2e de «Commands») a `.claude/rules/*.md` con `paths:`.
- **Estado:** [S]. Ahorro posible hasta ≈ 2–3 k [E: por el tamaño de esas secciones en 7A·3 §6].
- **Riesgo:** un agente que no lee ningún archivo del área no ve la regla. Para invariantes que deben
  estar siempre, no sirve.
- **Qué toca:** instrucciones del proyecto.

## 6. Receta para cualquier proyecto (sin conocer su contenido)

| Nivel | Qué va | Mecanismo |
|---|---|---|
| **Usuario (cada agente, `~/.claude/settings.json`)** | `skillListingMaxDescChars: 250`; `permissions.deny` de las herramientas interactivas que un agente ACP no usa (Workflow, ScheduleWakeup, ReportFindings, ListAgents); apagar los conectores y plugins de la cuenta que ese agente no usa | Ajustes de usuario. Un agente por proyecto, así que no se cruzan |
| **Usuario (skills propias)** | Solo las del rol del agente; las de otro rol, en `skillOverrides: "off"` o fuera, si nunca las usó | `skillOverrides` |
| **Proyecto (el repo)** | `CLAUDE.md` con lo que vale siempre; lo de un área, en `.claude/rules` con `paths:`; las skills del dominio, en `.claude/skills`; un MCP del proyecto, en `.mcp.json` o en un subagente si es pesado | Archivos del repo |
| **Shared Terminal** | El PROTOCOL; `[st-contexto]` con títulos, no textos; el conocimiento con `st know` | Ya es así |
| **Por trabajo** | Nada fijo hoy. Si un trabajo necesitara un MCP propio, la vía nativa es `mcpServers` en `session/new` (el runner manda `[]`) o un subagente | [S]; sin necesidad demostrada |

Medición para repetir en cualquier proyecto:

1. `capability-usage.py` en cada agente: qué usa.
2. `p2.mjs real` o `p6-bajo-demanda.mjs <config> vacio`: cuánto pesa.
3. Una tarea por cada skill que se quiera conservar, antes y después: disponibilidad.

## 7. Descartado

| Alternativa | Por qué no |
|---|---|
| `skillOverrides: name-only` como recorte general | Pierde disponibilidad (0/2 en lugar de 2/2) |
| `disable-model-invocation` / `user-invocable-only` | Un agente ACP no invoca `/nombre`: para él, la skill desaparece |
| Borrar skills poco usadas | La persona no lo quiere; P1 da casi el mismo ahorro sin perder nada |
| Un gestor propio de capacidades (cargar o descargar según la tarea) | Sin necesidad demostrada; los mecanismos nativos alcanzan |
| `ENABLE_TOOL_SEARCH=false` o `auto` | Cargaría más esquemas, no menos |

## 8. Sin medir / qué falta

| Qué | Qué haría falta |
|---|---|
| Disponibilidad con más repeticiones y con Fable (`@architect`) | p6 con n ≥ 5 y `claude-fable-5-2` |
| Reglas con `paths:` y subagentes con MCP propio | Una sonda cada una (P4, P5) |
| Tiempo hasta la primera salida como métrica | n ≥ 10 por configuración |
| Si `unslop` se sigue usando con su descripción cortada | Una tarea de prueba en `@designer` antes y después del cambio |
| Aplicarlo a un agente real | GO de la persona, primero en un solo agente, comparando `capability-usage.py` una semana antes y otra después |
