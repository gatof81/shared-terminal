# Etapa 7 · 7A·3 — Modelos, razonamiento y consumo de contexto

Investigación de la tarea #812 (historia #802, épica #801; OPS en #1246). Solo lectura y laboratorio:
no se cambió ningún agente, runner, sesión ni configuración de producción.

**Fuentes** (2026-12-18, contenedor de `@developer`):

- `GET /api/acp/agents` con la credencial de `@developer`, filtrado a los cuatro agentes de este proyecto.
- El adaptador instalado: `/opt/st-acp/claude-acp-0.108.0` → `@agentclientprotocol/claude-agent-acp`
  **0.108.0**, `@anthropic-ai/claude-agent-sdk` **0.3.326**, Claude Code **2.1.326** (el binario
  del SDK). El `claude` del PATH es 2.1.328, pero lo usa solo la terminal, no los agentes.
- Los logs propios: 1770 logs de mensajes (`.st/acp/log/m-*.ndjson`, del 2026-11-19 al 2026-12-18)
  y los 4 `/tmp/st-acp-runner*.log`. Para el análisis se usó `experiments/e7-context/mine-logs.py`.
- Sondas por stdio contra el adaptador real, fuera de Docker y de Shared Terminal
  (`experiments/e7-context/p1…p5.mjs`, `tokcount.mjs`). Casi todas corrieron con `claude-haiku-5-5`
  y en total costaron menos de 1 USD, según el `cost` que informa el adaptador.
- Lo que ya se midió en la Etapa 6 está en `docs/design/etapa-6/inv-sesiones-slots.md` §2.3 y §4:
  la compactación por inactividad, los hooks y los ≈ 27 k tokens que cuesta reanudar una sesión
  mínima. Acá se cita, no se repite.

`lab-st.sh` no se usó porque este contenedor no tiene `docker` y el agente de prueba no tiene
modelo. Convención: **[V]** verificado (la evidencia está al lado), **[D]** derivado de datos
medidos (la cuenta está a la vista) y **[E]** estimado.

---

## 1. Qué existe hoy (hechos medidos)

### 1.1 Modelo y effort por agente [V]

Datos de `GET /api/acp/agents` del 2026-12-18 a las 21:53 UTC. Los campos `modelApplied` y
`effortApplied` guardan el último informe de cualquier slot y viven solo en memoria
(`backend/src/acp/agents.ts:835`, `:921`; la ruta los expone en `routes/acp.ts:343-346`).

| Agente | Modelo pedido → aplicado | Effort pedido → aplicado | Niveles que ofrece el adaptador | Slots |
|---|---|---|---|---|
| architect | `claude-fable-5-2` → Fable 5.2 | high → high | default, low, medium, high, xhigh, max | 3 (conversaciones en paralelo) |
| designer | `claude-opus-5-5` → Opus 5.5 | medium → medium | ídem | 1 |
| developer | `claude-opus-5-5` → Opus 5.5 | medium → medium | ídem | 4 |
| qa | `claude-opus-5-5` → Opus 5.5 | high → high | ídem | 2 |

Ningún informe trae error. Los cuatro corren `claude-acp-0.108.0`.

**Cómo se aplica hoy** (`acp-runtime/runner.mjs:854-960`): el backend manda el modelo y el effort
del agente en cada claim (`X-ST-Model`, `X-ST-Effort`). El runner los aplica con
`session/set_config_option` mientras la sesión está ociosa, y cada vez que abre o reanuda una sesión
los vuelve a aplicar (`runner.mjs:848-851`). **Son por agente, no por trabajo ni por mensaje.**

**Qué significa effort «default»** [V, p4]: el adaptador traduce «default» a `null`
(`session-effort.js`, `toSdkEffortLevel`) y entonces decide el CLI. Se le pidió al modelo que
ejecutara `echo $CLAUDE_EFFORT` en una sesión nueva sin ningún ajuste (`settingSources: []`), y con
Haiku 5.5, Sonnet 5.5 y Opus 5.5 imprimió `medium`. Además, el `~/.claude/settings.json` de
`@developer` fija `env.CLAUDE_CODE_EFFORT_LEVEL=medium`. Ese archivo no viene del repo
(`git log -S` no lo encuentra) y es del 2026-11-23. Hoy ningún agente pide «default».

### 1.2 Qué ofrece el adaptador por ACP [V, p1/p3]

`initialize` anuncia `sessionCapabilities`: `options`, `resume`, `fork`, `close`, `list`,
`subagents` y `systemPrompt.mode.override`, entre otras. `session/options` y las opciones de
`session/new` traen:

| `configId` | Categoría | Valores | Notas |
|---|---|---|---|
| `mode` | mode | default, acceptEdits, plan, auto, bypassPermissions | El runner pone `bypassPermissions`. |
| `model` | model | 13 filas: alias `default`, `opus`, `fable`, `sonnet`, `haiku` y versiones fijas (Fable 5.1/5, Sonnet 5, Opus 5/4.8/4.7/4.6, Haiku 4.5) | Resuelve ids sueltos; el runner valida familia y versión (`sameModel`). |
| `effort` | thought_level | default, low, medium, high, xhigh, max | Haiku, Sonnet, Opus y Fable 5.x y Opus 4.8 lo ofrecen; **Haiku 4.5 no** (la opción desaparece). |
| `fast` | model_config | on/off | **Solo Opus, Fable y Opus 4.8.** Con Haiku o Sonnet la opción desaparece. |
| `ultracode` | model_config | on/off | Todos menos Haiku 4.5. |
| `agent` | — | default, web-fetch | Agente del hilo principal (definiciones de agentes). |

**Ventana de contexto** [V]: `usage_update.size` vale 1 000 000 con Haiku, Sonnet y Opus 5.5. Fable
no se midió en laboratorio.

### 1.3 Cambiar modelo y effort por sesión, mensaje, reanudación y compactación [V, p1/p3/p4]

| Pregunta | Resultado | Evidencia |
|---|---|---|
| ¿Se pueden fijar al **crear** la sesión? | **Sí:** `configOptions: [{configId:"model"…},{configId:"effort"…}]` en `session/new` | p1: la sesión nace en haiku/low; `initial-config-options.js` |
| ¿Y al **reanudar**? | **Sí:** las mismas `configOptions` en `session/resume`; el turno siguiente corre en el modelo pedido | p3 T7: sonnet/low, `model_usage` = sonnet |
| Si se reanuda **sin** `configOptions` | Vuelve al modelo del arranque (`ANTHROPIC_MODEL`) y el effort pasa a `default` | p4: sonnet/low → reanudar → haiku/default. Confirma `runner.mjs:848` |
| ¿Cambiar el **effort** a mitad de sesión invalida la caché? | **No:** el turno siguiente escribió 40 tokens y leyó 22 313 de caché | p3 T3 |
| ¿Cambiar el **modelo** a mitad de sesión invalida la caché? | **Sí, la del modelo nuevo:** el turno escribió 11 328 de 22 789 tokens. Al volver al modelo anterior, su caché seguía tibia (leyó 22 328) | p3 T4/T5 |
| ¿Y tras `/compact`? | Se conservan el modelo y el effort | p3 |
| ¿Por mensaje? | Técnicamente sí, entre turnos (es lo que hace hoy el runner). Cambiar el modelo por mensaje reescribe la conversación en la caché del modelo nuevo (fila anterior) | p3 |

**Subagentes:** la herramienta `Agent` acepta un parámetro `model`; si no se pasa, el subagente
hereda el modelo. En 30 días de logs de `@developer`, `model_usage` muestra Opus y apenas 196 k tokens
de Haiku, que coinciden con la generación de títulos: ≈ 1,2 k por sesión nueva × ≈ 150 sesiones [D].
Es decir, los 18 subagentes que se lanzaron corrieron en Opus [E: por exclusión].

### 1.4 Contexto de un mensaje «vacío» en una sesión nueva

**En producción** [V, `mine-logs.py`]: se toma el primer `usage_update.used` de cada mensaje y se lo
clasifica según el runner haya abierto una sesión nueva, la haya reanudado o haya seguido con la
misma. Todo es Opus 5.5:

| Sesión | n | Mínimo | Mediana | Máximo |
|---|---|---|---|---|
| Nueva, desde el 2026-12-10 16:39 UTC | 29 | 37 475 | **40 672** | 67 985 |
| Nueva, hasta el 2026-12-10 15:03 UTC | 121 | 55 424 | ≈ 61–68 k | 70 846 |
| Reanudada | 254 | 56 366 | 205 656 | 843 435 |
| La misma sesión | 1 341 | 19 967 | 302 314 | 966 662 |

La base cayó de ≈ 68 k a ≈ 38 k entre #6391 (15:03 UTC) y #6480 (16:39 UTC) del 2026-12-10. En el
repo no hay ningún commit en esa ventana; la causa está en §6.

**Desglose en laboratorio** (p2 con la variante `real`: mismo cwd, PROTOCOL y ajustes que el
agente, modelo Haiku 5.5). El primer turno sumó **40 876 tokens**, en línea con la mediana de
producción en Opus (40 672), así que los tokenizadores dan cifras comparables [D]. Cada pieza se sacó
del transcript de la sonda (`~/.claude/projects/…/<sesión>.jsonl`, adjuntos `instructions`,
`skill_listing`, `prompt_snapshot`, etc.) y se contó pegándola en una sesión mínima con
`tokcount.mjs`: crecimiento del turno menos el de un turno vacío (73 tokens).

| Pieza | Bytes | Tokens | % de 40,9 k |
|---|---|---|---|
| Definiciones de las 12 herramientas (Agent, AskUserQuestion, Bash, Edit, ListAgents, Read, ReportFindings, ScheduleWakeup, Skill, ToolSearch, Workflow, Write) | 34 556 | ≈ 11 986 | 29 % |
| Lista de skills (53) | 27 936 | 9 474 | 23 % |
| `CLAUDE.md` del repo | 17 417 | 7 013 | 17 % |
| PROTOCOL (`systemPrompt` append, `runner.mjs:122-148`) | 8 497 | 3 393 | 8 % |
| Prompt de sistema del CLI sin PROTOCOL (incluye 2,8 kB de guía de effort y 2,1 kB de instrucciones de memoria) | 10 301 | ≈ 3 222 | 8 % |
| `~/.claude/CLAUDE.md` (instrucciones del agente) | 3 504 | 1 422 | 3 % |
| Lista de tipos de agente (Agent) | 3 661 | 1 179 | 3 % |
| Herramientas diferidas, turno 1 | 2 153 | 765 | 2 % |
| `MEMORY.md` | 1 460 | 581 | 1 % |
| Entorno + atribución (+ git status, fecha y modelo, sin contar aparte) | 2 102 | ≈ 750 | 2 % |
| Encabezado `[st-msg …]` (ejemplo: #9040) | 364 | 159 | 0,4 % |
| Bloque `[st-contexto]` (ejemplo: #9040) | 571 | 238 | 0,6 % |

Las variantes de p2 sirven de control cruzado: sin PROTOCOL bajan 3 402; con `settingSources: []`
(sin `CLAUDE.md`, memoria ni skills de usuario y proyecto) bajan 15 928; con solo los ajustes de
usuario, la parte de proyecto da 7 221; con `tools: []` bajan 4 699 en el turno 1 y desaparecen los
+6,1 k del turno 2.

**El segundo turno agrega +6 102 tokens** [V, p2]. Es lo que llega de los MCP cuando terminan de
conectarse: una lista diferida de 61 herramientas (1 903), las instrucciones de servidor de Claude
Docs y context7 (1 426) y 5 definiciones cargadas de entrada (3 de Claude Docs y 2 de context7:
2 976). Son conectores de la cuenta de claude.ai y MCP de usuario, no del repo.

### 1.5 Caché, llamadas laterales y compactaciones (producción, `@developer`, 30 días) [V]

| Medida | Valor |
|---|---|
| Turnos con `usage` | 1 018 |
| Lectura de caché / escritura de caché / entrada / salida | 3 404 M / 35,5 M / 0,70 M / 7,50 M tokens (lectura/escritura = 96) |
| Llamadas a herramientas (`tool_call`) | 25 752 → cada una relee el prefijo de la caché |
| `model_usage` (todas las llamadas del CLI) frente a `usage` (la del turno) | **+8,3 %** en los 524 turnos con `promptSuggestions`; +2,2 % en los 494 sin ellas |
| Reanudaciones que reescribieron ≥ 80 % de su contexto (caché vencida) | **52 de 161** (32 %), 10,8 M tokens de contexto |
| Compactaciones registradas | 7: 5 por inactividad (283 k–491 k → 15,5–17,9 k) y 2 automáticas (≈ 967 k y 970 k → 20 k). Es una cota inferior: las que ocurren entre mensajes no quedan en ningún log (Etapa 6 §4.1) |
| Herramientas usadas | Bash 23 961, Read 1 192, Write 252, ToolSearch 90, TaskStop 73, Edit 68, Monitor 50, Agent 18, Skill 11, ScheduleWakeup 7, WebSearch 3, playwright 3, **Workflow 1, ReportFindings 0, ListAgents 0**, Claude Docs/context7/Cloudflare 0 |
| Skills invocadas | `shared-terminal-design` 9 y `mobile-native` 2. **Las otras 51 de la lista: 0** |

**Qué se vuelve a inyectar después de compactar:** el runner marca la sesión y manda
`[st-contexto]` en el prompt siguiente (`runner.mjs:636-651`). El PROTOCOL vive en el prompt de
sistema y la compactación no lo resume [E]. No hay hooks configurados (`~/.claude/settings.json` no
tiene `hooks`).

## 2. Confiabilidad y límites de cada dato

| Dato | Confiabilidad | Límite |
|---|---|---|
| Modelo y effort aplicados (§1.1) | Alta: es lo que el adaptador informó | Último informe en memoria; se pierde si el backend se reinicia |
| Opciones del adaptador (§1.2–1.3) | Alta: respuestas ACP reales | Adaptador 0.108.0 / CLI 2.1.326; una versión nueva puede cambiarlas |
| Contexto base en producción | Alta | Solo `@developer`. El primer `used` incluye el encabezado y el cuerpo del mensaje |
| Tokens por pieza | Media: texto pegado, ±1–2 % por el envoltorio | Herramientas medidas como JSON pegado, no en formato de cable (de ahí el «≈»); tokenizador de Haiku (≈ Opus según §1.4) |
| Cambio de modelo y caché | Media | Una sola corrida y una sesión chica (23 k). En T4, 11,5 k ya estaban en la caché de Sonnet por un motivo que no identifiqué |
| Effort «default» = medium | Media | Inferido de la variable `CLAUDE_EFFORT` que el CLI exporta; Fable sin medir |
| Llamadas laterales (+8,3 % frente a +2,2 %) | Media: correlación por turno | Que la diferencia sea la sugerencia es [E]; casi todo son lecturas de caché |
| Compactaciones y reanudaciones | Alta como cota inferior | Solo dentro de un mensaje |

## 3. Problemas demostrados

| # | Problema | Evidencia |
|---|---|---|
| D1 | El 23 % del contexto base (9,5 k) es una lista de 53 skills; `@developer` usó 2 en 30 días | §1.4 y §1.5 |
| D2 | ≈ 5 k tokens de definiciones de herramientas que casi no se usan (Workflow 1 vez, ScheduleWakeup 7, ReportFindings 0, ListAgents 0) y se releen en cada una de las ≈ 25,7 k llamadas | p5: negarlas baja el turno de 29 043 a 24 058 (**−4 985**), tanto con `disallowedTools` como con `permissions.deny` |
| D3 | Sugerencias de prompt que Shared Terminal no muestra: ni el backend, ni el frontend, ni el runner leen `promptSuggestions` (grep sin resultados). El adaptador las activa por defecto (`v1/acp-agent.js:7573`) | 861 mensajes las recibieron; +6,1 puntos de tokens por turno (§1.5) [D] |
| D4 | +6,1 k de MCP desde el segundo turno, de conectores que no se usan (Claude Docs, context7 y Cloudflare: 0 llamadas) | p2 (`real` frente a `notools`), §1.5 |
| D5 | Una de cada 3 reanudaciones paga reescribir todo su contexto (52/161; 10,8 M tokens) | §1.5. Ya se conocía como costo de diseño (Etapa 6 §2.3); no es nuevo |
| D6 | Texto duplicado: la identificación en GitHub está en `~/.claude/CLAUDE.md` (609 tokens) y en el `CLAUDE.md` del repo (491). Además, «Reporting findings» (963) se carga en todas las sesiones aunque solo sirve para revisar | `tokcount.mjs` |

Lo que **no** es un problema demostrado: que haga falta un modelo por trabajo o por mensaje. No
encontré ningún caso que lo pida; es una capacidad que existe (§1.3).

## 4. Oportunidades y la solución más simple

Todas son cambios de configuración de agentes o del runner, así que necesitan el GO de la persona y
esperar al fin del piloto de la Etapa 6. Ninguna se aplicó.

| # | Solución mínima | Ahorro | Costo | Riesgo |
|---|---|---|---|---|
| O1 | `permissions.deny: ["Workflow","ScheduleWakeup","ReportFindings","ListAgents"]` en el `~/.claude/settings.json` de cada agente (o `disallowedTools` en el `_meta` del runner) | **−4 985 tokens por sesión, medido (p5)**, en cada llamada. Con el volumen de §1.5: ≈ 128 M de lecturas de caché por mes en `@developer` (≈ 3,8 %) [D] | 1 línea por agente | Bajo: Workflow y ScheduleWakeup son para uso interactivo; si un agente los necesita, se quita la línea |
| O2 | Apagar las sugerencias: `promptSuggestions: false` en el `_meta` del runner (`runner.mjs:826`), o `promptSuggestionEnabled: false` en los ajustes | ≈ 6 puntos del volumen de tokens [D, correlación]; **sin medir** que el flag elimine la llamada | 1 línea | Bajo: nadie las muestra |
| O3 | Sacar las skills que el agente no usa: las 5 de diseño en `@developer` (animate, animation-performance, emil-design-eng, gestures, mobile-native: ≈ 1 k) y los plugins sincronizados que no se usan (anthropic-skills ≈ 3,8 k, engineering ≈ 1 k, cowork ≈ 0,2 k) | Hasta ≈ 6 k [E: por la proporción de bytes de cada entrada en la lista medida de 9 474]; **sin medir** si un plugin sincronizado se puede apagar por agente | Borrar directorios o `enabledPlugins` | Bajo. Ojo: mobile-native se usó 2 veces |
| O4 | Desconectar en los agentes los MCP y conectores sin uso (Claude Docs, context7, Cloudflare, que además está deprecado; los que piden auth) | Hasta 6,1 k desde el turno 2 (medido en bloque; el reparto por servidor es [E]) | `claude mcp remove` o los ajustes de conectores de la cuenta | Medio: los conectores de claude.ai son de la cuenta y quizás afectan a la terminal del owner |
| O5 | Deduplicar: sacar «Identificación en GitHub» de `~/.claude/CLAUDE.md` (ya está en el repo) y mover «Reporting findings» a la skill o al prompt del bot de revisión | ≈ 1,6 k, medido por sección (609 + 963) | Editar 2 archivos | Bajo; el texto del repo ya manda |
| O6 | (Capacidad, sin necesidad demostrada) **Modelo y effort por trabajo o tarea:** columnas `model`/`effort` opcionales en el trabajo; el claim manda las del trabajo si existen y si no las del agente; el runner las pasa como `configOptions` en `session/new`/`session/resume` (verificado en p1/p3), y `set_config_option` queda para los cambios en caliente | — | Una migración, un campo en la UI, ≈ 10 líneas en el runner | Medio: el cambio de modelo reescribe la caché (p3). Al quedar fijo por sesión, eso pasa una sola vez |

Ninguna toca la caché de las sesiones vivas hasta que se abren de nuevo (los ajustes se leen al
crear la sesión).

## 5. Alternativas descartadas

| Alternativa | Por qué no |
|---|---|
| Router de modelos o elegir el modelo por mensaje | Lo excluye la etapa, y cambiar el modelo por mensaje reescribe la conversación en otra caché (p3 T4) |
| Effort por mensaje | Es posible y no invalida la caché (p3 T3), pero no hay ningún caso demostrado que lo necesite |
| Modo rápido | Solo existe con Opus y Fable (§1.2); su costo no se midió y no hay un problema de latencia demostrado |
| Medir aislando `CLAUDE_CONFIG_DIR` con una copia de las credenciales | Renovar el token en la copia podría invalidar el de los agentes reales. En su lugar se usó `settingSources` y `tools` por `_meta` |
| `lab-st.sh` | Este contenedor no tiene Docker y el agente de prueba no tiene modelo: no mide tokens |
| Bajar el umbral o desactivar la compactación por inactividad | Ya evaluado en la Etapa 6 (§4.1): compactar evita reescribir toda la caché al reanudar |

## 6. Sin medir / qué falta

| Qué | Qué haría falta |
|---|---|
| Lo mismo para `@architect` (Fable), `@designer` y `@qa`: piezas, skills, MCP y compactaciones | Que cada agente corra `experiments/e7-context/mine-logs.py` y `p2.mjs real` en su contenedor. Los totales por agente y modelo, en OPS-REQUEST E7-M |
| Causa de la caída de la base de ≈ 68 k a ≈ 38 k (2026-12-10, entre 15:03 y 16:39 UTC) | Comparar los adjuntos de un transcript de antes y otro de después en `~/.claude/projects/` |
| Effort «default» y ventana de contexto con Fable | Una corrida de p4 con `claude-fable-5-2` |
| Si `promptSuggestions: false` elimina la llamada lateral | p2 `nosugg` sobre una sesión con varios turnos reales y comparar `model_usage` con `usage` |
| Si un plugin sincronizado de claude.ai se apaga por agente | Probar `enabledPlugins` en los ajustes de proyecto, en una sesión de laboratorio |
| Qué se pierde al compactar | Comparar el resumen (`compaction_summary`, que requiere declarar `session.compaction`) con las notas de la tarea. Cualitativo; no se midió |
| Precio en USD de cada ahorro | Se dejó en tokens a propósito: el `cost` que informa el adaptador es por sesión y no separa los tipos de token |

### OPS-REQUEST E7-M (solo lectura, base de producción)

Totales de tokens por agente y modelo de los últimos 30 días. Abrir con `sqlite3 -readonly`.

```sql
-- 1) Tokens por agente y modelo (todas las llamadas del CLI: model_usage)
SELECT m.to_id AS agente,
       json_extract(mu.value, '$.model') AS modelo,
       COUNT(*) AS turnos,
       SUM(json_extract(mu.value, '$.token_count.inputTokens'))        AS entrada,
       SUM(json_extract(mu.value, '$.token_count.cachedInputTokens'))  AS lectura_cache,
       SUM(json_extract(mu.value, '$.token_count.cachedWriteTokens'))  AS escritura_cache,
       SUM(json_extract(mu.value, '$.token_count.outputTokens'))       AS salida
FROM agent_messages m,
     json_each(m.usage_json) e,
     json_each(json_extract(e.value, '$.quota.model_usage')) mu
WHERE m.to_id IN ('architect', 'designer', 'developer', 'qa')
  AND m.usage_json IS NOT NULL
  AND m.created_at >= '2026-11-18'
GROUP BY 1, 2 ORDER BY 1, 2;

-- 2) Mensajes por agente y cuántos no tienen usage
SELECT to_id, COUNT(*) AS mensajes, SUM(usage_json IS NULL) AS sin_usage
FROM agent_messages
WHERE to_id IN ('architect', 'designer', 'developer', 'qa') AND created_at >= '2026-11-18'
GROUP BY 1;
```

## 7. Operaciones mías repetitivas que podrían ser un comando

| Hoy lo hago con el modelo | Comando o script posible |
|---|---|
| Armar el cuerpo del squash (`git log --format='%an <%ae>'`, la atribución, `Merged-by`) | `scripts/squash-body.sh <pr>`: imprime el cuerpo listo para `--body-file` |
| Antes de mergear: estado del PR, checks y que el head sea el revisado | `gh pr view --json state,headRefOid,statusCheckRollup` + comparación, en un script `pr-ready <pr> <sha>` |
| Cerrar una tarea: pasarla a review, dejar la nota y enlazar el PR | Un `st task done <id> --pr <n> --note …` que haga las tres cosas |
| Registrar un e2e flaky en #342 (corrida y test) antes de reintentar | Script que extraiga los tests fallidos de la corrida y deje el borrador del comentario |
| Copiar baselines e2e del artifact de CI | Script `e2e-baselines-from-run <run-id>` |
| Biome + tsc + `typecheck:e2e` + vitest antes de cada push | Un `npm run precheck` en la raíz |
| Medir el consumo de contexto y las compactaciones (esta tarea) | `experiments/e7-context/mine-logs.py` (ya está) |
