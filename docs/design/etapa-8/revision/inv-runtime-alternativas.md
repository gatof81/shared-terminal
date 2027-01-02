# Investigación · runtime del Manager: alternativas, jerarquía, enrutamiento e intercambios autónomos

Tarea #1816 (historia #1810, épica #1808), por el pedido de la persona #15304, §3 a §6. **Solo
investigación y diseño: no se instaló ni se ejecutó ninguna alternativa, no se generó ningún gasto
y nada de lo que se propone está autorizado.** En los ejemplos el Manager es «Ada». Fecha:
2027-01-02.

Origen de cada afirmación:

- **[D]** documentado: página oficial del proveedor leída el 2027-01-02, con su número de fuente
  (§9). Las citas en inglés son textuales.
- **[M]** medido acá: en el código de `main`, o en un laboratorio ya publicado del repo, con su
  documento.
- **[I]** inferido: deducción mía. No lo comprobó nadie.

Antecedentes que se citan y no se repiten: `docs/design/etapa-7/` (contexto, modelos y recursos),
`docs/design/etapa-8/lab-herramientas.md` (el agente liviano), `docs/design/acp-evolucion/`
(runtimes por ACP y condiciones de uso; PR #1263, sin mergear) y la revisión del Manager de esta
misma carpeta. La evidencia del código actual es de `@developer` (`inv-runtime-actual.md`, #1817) y
el diseño del laboratorio, de `@qa` (#1813). La recomendación final es de la propuesta consolidada
(#1814).

## 0. En una pantalla

1. **Ninguna medida dice que el runtime sea lo que limita la experiencia.** Las causas medidas son
   el modelo de datos, las instrucciones y reglas del backend (`propuesta-consolidada.md` §3).
   Ningún runtime de esta lista arregla por sí solo un tema nuevo por cada frase ni los seis
   mensajes al consultar cinco proyectos.
2. **Solo dos alternativas pueden usar la suscripción de Claude, y las dos son Claude Code por
   dentro:** la de hoy (A) y el Claude Agent SDK (C). El SDK lanza el mismo binario como
   subproceso **[D]**.
3. **El agente propio (B), Vercel AI SDK (D) y OpenAI Agents SDK (E) exigen clave de API y se
   facturan por uso [D].** No hay forma oficial de usarlos con una suscripción.
4. **Hay un puente oficial que conviene conocer:** los planes Max y Ultra de Claude incluyen un
   crédito mensual de API (100 y 200 USD); Pro no. Al agotarse, los pedidos se detienen y nunca se
   cobra al plan **[D]**. Qué plan tiene la persona no lo sé.
5. **El costo por uso es bajo con la caché caliente.** Los seis escenarios nuevos de `@qa` completos
   (30 turnos del Manager) cuestan ≈ 0,90 USD a precio de lista con el modelo de hoy **[M + D]**.
   Sin caché, hasta ≈ 5 USD.
6. **Lo que más promete no es cambiar de runtime sino de herramientas:** que el Manager llame
   herramientas tipadas en vez de escribir comandos de `st` en un shell. Eso se puede hacer con el
   runtime de hoy **[I]**.
7. **Lista corta para el laboratorio:** hoy (A0) · hoy con herramientas tipadas (A1) · Agent SDK
   directo (C) · y, solo si la persona aprueba el gasto, el bucle propio sobre la API (B).
8. **La jerarquía que pide la persona ya existe casi entera** (§4). Faltan dos cambios chicos: que
   el Manager le escriba solo a un proyecto y que vea una fila por proyecto, no los agentes.
9. **Enrutamiento:** el backend elige el tema cuando es inequívoco; el Manager elige de una lista
   solo si hay varios (§5). Ajusta una línea de la propuesta de continuidad; no la rehace (§7).
10. **Lectura preliminar: continuar y adaptar.** La decide la propuesta consolidada, con la
    evidencia del código y el diseño del laboratorio.

## 1. Qué es «el runtime» del Manager y qué no

Para no comparar de más: **Shared Terminal ya hace casi todo lo que un SDK de agentes ofrece
[M: `docs/ACP_AGENTS.md` §4k]**.

| Función | Quién la cumple hoy |
| --- | --- |
| Guardar la conversación y mostrarla | Backend y base de datos |
| Despertar al Manager (mensaje de la persona, respuesta de un equipo, resumen, recordatorio) | Backend: cola y disparadores |
| Qué puede leer y a quién puede encargar | Backend, sobre la credencial del Manager |
| Límites de cadenas, rondas y consumo | Backend |
| **Llamar al modelo, ejecutar herramientas y repetir** | **Runtime** |
| **Administrar el contexto: caché, compactación** | **Runtime** |
| **Qué herramientas ve el modelo** | **Runtime** (más un hook) |
| **Con qué cuenta se paga** | **Runtime** |

La comparación es sobre las cuatro últimas filas. Las cinco alternativas dejan las primeras como
están.

**El runtime de hoy, en una línea [M]:** un contenedor de sesión → el runner → el adaptador ACP de
Claude → el Agent SDK → el binario de Claude Code. El modelo tiene `Bash` (que un hook limita a
una lista de subcomandos de `st`) y `Read`/`Write`/`Edit` (solo su carpeta de memoria).

## 2. Autenticación y costo real

### 2.1 Qué admite suscripción y qué exige clave de API

| | ¿Suscripción? | Qué dice la fuente |
| --- | --- | --- |
| **A** Claude Code + ACP | **Sí** | «Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription» **[D: F1]**. Es lo que se usa hoy |
| **C** Claude Agent SDK | **Sí, para uso propio** | «if you run the agent yourself under your own Claude subscription, set `CLAUDE_CODE_OAUTH_TOKEN` in `env` to a token from `claude setup-token`» **[D: F2]**. «the Claude Agent SDK and `claude -p` still draw from your subscription limits» **[D: F3, 30-oct-2026]** |
| **B** API directa | **No** | La API acepta credenciales de la Consola, no un login de claude.ai **[D: F4]**. «A paid Claude subscription enhances your chat experience, and the Claude API is billed separately.» **[D: F5, 30-oct-2026]** |
| **D** Vercel AI SDK | **No** | Su proveedor oficial de Anthropic toma `apiKey` o `authToken`; no menciona suscripciones **[D: F6]** |
| **E** OpenAI Agents SDK | **No** | «Set an OpenAI API key.» **[D: F7]**. «ChatGPT and the API platform have separate billing systems.» **[D: F8]** |

Cuatro precisiones que importan:

- **C no es más seguro que A frente a un cambio de condiciones.** Las mismas páginas dicen que los
  desarrolladores que construyen productos «should use API key authentication», que no se permite
  ofrecer login de claude.ai a terceros, y que los límites «assume ordinary, individual usage of
  Claude Code and the Agent SDK» **[D: F1]**. Nuestro caso (una persona, su propia suscripción, su
  propio servidor) entra en lo que describen, pero ninguna página lo nombra. Además: en junio de
  2026 Anthropic anunció cambios al uso del SDK con suscripción y los pausó («For now, nothing has
  changed») **[D: F3]**. Es un riesgo que A y C comparten.
- **El proveedor comunitario de Vercel que «usa tu suscripción» es C con una capa encima.**
  Envuelve el Agent SDK, no es oficial («not affiliated with or endorsed by Anthropic or Vercel») y
  no admite las herramientas tipadas del AI SDK **[D: F9]**. No agrega nada.
- **El login de Codex con un plan de ChatGPT no alcanza al Agents SDK.** La documentación del SDK
  solo nombra claves de API **[D: F7]**. Usar Codex como agente por ACP es otra cosa, y ya está
  analizada en `docs/design/acp-evolucion/runtimes-alternativos.md`.
- **El puente oficial: crédito mensual de API.** «Claude Max, Ultra, and Team plans include monthly
  credits for the Claude API»: 100 USD con Max, 200 con Ultra; «Free, Pro, and Enterprise plans
  aren't eligible». Se usan con una clave de API de una organización de la Consola vinculada; no se
  acumulan; al agotarse, «API requests stop until your next monthly API credits arrive. Usage is
  never charged to your Claude plan.» **[D: F10]**. OpenAI tiene algo equivalente en sus planes Pro
  (no en Plus) **[D: F11]**. Con eso, B o D podrían correr **sin gasto adicional y con tope duro**,
  si el plan de la persona lo incluye. No lo doy por hecho: depende de su plan y de que vincule una
  organización, y eso es una acción suya.

### 2.2 Precios de lista

USD por millón de tokens **[D: F12, F13]**:

| Modelo | Entrada | Escritura de caché (5 min / 1 h) | Lectura de caché | Salida |
| --- | --- | --- | --- | --- |
| Claude Opus 5.5 (el del Manager hoy) | 4 | 5 / 8 | 0,20 | 20 |
| Claude Sonnet 5.5 | 2 | 2,50 / 4 | 0,10 | 10 |
| Claude Fable 5.2 | 8 | 10 / 16 | 0,20 | 40 |
| Claude Haiku 5.5 (hasta 100 k) | 0,10 | 0,125 / 0,20 | 0,01 | 0,50 |
| OpenAI gpt-6.3-astra | 8 | aparte | 0,40 | 40 |
| OpenAI gpt-6.2-sol | 2 | 2,50 (30 min) | 0,10 | 10 |

### 2.3 Costo por escenario, con los tokens que midió `@qa`

Tokens del Manager en el brazo 2a (`escenarios-conversacionales.md` §9; desglose en el compartido
2377, `metricas-2a.txt`) **[M]**, a precio de lista de Opus 5.5 **[D]**. Los equipos no se cuentan:
siguen con la suscripción en cualquier alternativa.

| Escenario | Turnos | Tokens | Costo (caché caliente) | Por turno | Cota sin caché |
| --- | --- | --- | --- | --- | --- |
| N1 · brainstorming | 6 | 88 k | 0,10 USD | 0,02 | 0,49 |
| N2 · idea privada | 5 | 153 k | 0,13 | 0,03 | 0,82 |
| N3 · cuatro asuntos | 10 | 295 k | 0,25 | 0,03 | 1,56 |
| N4 · «sí, dale» | 2 | 119 k | 0,09 | 0,05 | 0,63 |
| N5 · decisión transmitida | 1 | 33 k | 0,02 | 0,02 | 0,17 |
| N6 · cinco proyectos | 6 | 285 k | 0,30 | 0,05 | 1,51 |
| **N1–N6** | **30** | **973 k** | **0,90** | **0,03** | **5,18** |
| S10′ · retomar en conversación nueva (5 turnos, 56 lecturas) | 5 | 560 k | 0,92 | 0,18 | 3,01 |
| Pregunta del ranking (10 turnos, 79 lecturas) | 10 | 841 k | 1,01 | 0,10 | 4,47 |

Cómo leerla:

- **De 973 k tokens, 893 k son lecturas de caché**, que cuestan 0,20 USD por millón. Lo que pesa es
  la salida (21 k tokens, 0,42 USD) y la escritura de caché (59 k, 0,29 USD).
- **«Caché caliente» es el caso del laboratorio**, con turnos seguidos. Una persona que escribe,
  se va y vuelve paga la escritura otra vez: la caché dura 5 minutos, o 1 hora al doble de precio
  de escritura **[D: F14]**. Con escritura de 1 hora, N1–N6 da 1,07 USD. La «cota sin caché»
  supone que ninguna lectura acierta; el uso real cae entre las dos. La Etapa 7 midió que el 32 %
  de las reanudaciones reescribían casi todo su contexto
  (`etapa-7/inv-modelos-configuracion-contexto.md` §1.5) **[M]**.
- **Con Sonnet 5.5, la mitad.** Con gpt-6.2-sol saldría parecido a Sonnet si gastara los mismos
  tokens **[I]**: los tokenizadores no son comparables y su calidad en estos escenarios no está
  medida.
- **Los tokens son del runtime de hoy.** Un bucle propio cargaría menos contexto fijo por llamada
  (§3.6, criterio 9), así que esto es más bien un techo para B **[I]**.
- **Por cada 1 000 turnos del Manager:** ≈ 30 USD conversando y encargando; ≈ 100 a 180 USD si
  son lecturas amplias de estado. Cuántos turnos hace la persona por mes no lo medí: sale de
  Métricas de producción y va en la propuesta consolidada.

**Con A y C el costo marginal es cero, pero no es gratis:** esos tokens salen de los límites del
plan, que el Manager comparte con los agentes de los proyectos.

## 3. Las alternativas

### 3.1 A · Claude Code + ACP, con las mejoras actuales

Lo de hoy (§1). Las «mejoras actuales» son el protocolo 2a, 8C.1 y la continuidad, ya propuestas.
No pide construir nada de runtime.

### 3.2 B · Agente propio mínimo en TypeScript sobre la API

Un bucle en el backend (o en un proceso chico al lado): manda la conversación y las herramientas a
la API de mensajes, ejecuta las llamadas y repite. El SDK oficial (`@anthropic-ai/sdk` 1.25.0)
trae un ejecutor de herramientas en beta con esquemas Zod; su propia página dice que para
aprobaciones, registro propio o ejecución condicional se use el bucle manual **[D: F15]**. La API
da, del lado del servidor: caché de prompts (estable), herramientas estrictas (estable),
herramienta de memoria con almacenamiento nuestro (estable), compactación (beta) y edición de
contexto (beta) **[D: F14, F16–F19]**.

### 3.3 C · Claude Agent SDK

**No es una librería que corre dentro de nuestro proceso:** «the SDK spawns a separate `claude` CLI
process and talks to it over stdio», uno por sesión, y ese proceso «owns a shell, a working
directory, and session files on disk» **[D: F20]**. Es lo mismo que ya corre debajo del adaptador
ACP: el adaptador instalado trae `@anthropic-ai/claude-agent-sdk`
(`etapa-7/inv-modelos-configuracion-contexto.md`, fuentes) **[M]**.

Lo que C cambia respecto de A es **sacar dos capas** (el adaptador ACP y el runner) y poder
configurar tres cosas directamente:

- herramientas tipadas en proceso (`tool()` con Zod y `createSdkMcpServer`) **[D: F21]**;
- `tools: []`: «All built-ins are removed. Claude can only use your MCP tools.» **[D: F21]**;
- un prompt propio: sin `systemPrompt` el SDK usa «a minimal prompt that covers tool calling but
  omits the rest of the `claude_code` preset's content» **[D: F22]**.

### 3.4 D · Vercel AI SDK (`ToolLoopAgent`)

Una librería para el bucle, no un runtime: `ToolLoopAgent` «handles the agent loop for you», con
20 pasos por defecto, y acepta lo mismo que `generateText` **[D: F23]**. Guardar la conversación
es de la aplicación y la compactación es manual **[D: F24]**. Pasa las funciones de Anthropic
(caché, compactación, memoria) por opciones del proveedor **[D: F6]**. Su ventaja real es cambiar
de proveedor con una línea. Para nuestro caso es **B con una dependencia** que escribe el bucle.

Dos fricciones concretas:

- «All AI SDK packages are now ESM-only. The `require()` function is no longer supported.»
  **[D: F25]**. Nuestro backend compila a CommonJS. Node 22 puede cargar un módulo ES con
  `require` en algunos casos; nadie lo probó con este paquete **[I]**.
- La versión 7 renombró varias piezas respecto de la 6 (`system` → `instructions`, `stepCountIs` →
  `isStepCount`, la aprobación de herramientas) **[D: F25]**: es una dependencia que se mueve.

El agente durable de Vercel (`WorkflowAgent`) no necesita su nube, pero fuera de ella guarda en
archivos o en Postgres; no encontré un almacenamiento en SQLite **[D: F26]**. No nos sirve: la
durabilidad ya la da nuestro backend.

### 3.5 E · OpenAI Agents SDK

`@openai/agents` 0.25.0, MIT, Node 22+ **[D: F7]**. Trae agentes, herramientas con Zod estrictas
por defecto, traspasos, barreras, sesiones y trazas. Para nosotros:

- **Solo clave de API de OpenAI** (§2.1) y, de entrada, modelos de OpenAI. Otros modelos van por un
  adaptador «still in beta» que pierde funciones **[D: F27]**.
- **Las trazas salen hacia OpenAI por defecto** en Node, con entradas y salidas de herramientas;
  se apagan con `OPENAI_AGENTS_DISABLE_TRACING=1` **[D: F28]**. Hay que apagarlas: por ahí pasaría
  el estado de los proyectos.
- **No trae sesión en SQLite:** se implementa una interfaz de cinco métodos **[D: F29]**. No trae
  ningún mecanismo para despertar a un agente por un evento **[D: F29]**.
- Cambiar de familia de modelo obliga a repetir toda la batería de instrucciones y protecciones,
  que está medida solo con Claude **[I]**.

Como alternativa queda atrás de B. Como **referencia de arquitectura** sí aporta: §3.7.

### 3.6 Los quince criterios

**1 · Complejidad de implementación y mantenimiento**

- **A:** nada que construir. Se mantiene lo que ya hay: la lista del hook, la lista de versiones
  del adaptador admitidas con su batería por versión, y el paginado de lecturas largas **[M]**.
- **B:** hay que escribir el bucle, el progreso hacia la interfaz, cancelar, reintentar, contar el
  consumo, guardar llamadas y resultados de herramientas, marcar la caché, compactar y unas quince
  herramientas con sus pruebas. **Y es un segundo runtime**: el de ACP sigue para todos los demás
  agentes **[I]**.
- **C:** menos que B (el bucle, la compactación y las sesiones las trae el SDK **[D: F20]**), pero
  también un segundo camino: un runner propio del Manager. El binario viene fijado a la versión
  del paquete y «Patch releases can include breaking changes» **[D: F20]**: pide la misma
  disciplina de versión admitida y batería que hoy.
- **D:** como B sin escribir el bucle, más la fricción de ESM y de una librería que cambia rápido
  **[D: F25]**.
- **E:** como D, con otro proveedor, versión 0.x **[D: F7]**, y repetir la batería con otro modelo.

**2 · Razonamiento y conversación natural**

- Depende del modelo y de las instrucciones, no del runtime **[I]**. Lo que mejoró el registro en
  las medidas fue el texto del protocolo (`escenarios-conversacionales.md` §8.3 y §9) **[M]**.
- **A** lleva además el prompt de sistema de Claude Code, pensado para programar. Si eso tiñe la
  conversación no está aislado: es un factor para el laboratorio **[I]**. **C** puede no llevarlo
  **[D: F22]**; en **B** y **D** todo el prompt es nuestro.
- **A** y **C** son solo modelos de Claude **[D: F30]**. **E** es otra familia, sin medir acá.

**3 · Gestión de contexto y memoria**

- **A:** compactación automática de Claude Code (en modelos de 1 M de contexto, cerca de los
  400 k) **[D: F31]**; caché de 1 hora dentro del uso incluido del plan **[D: F32]**; memoria
  nativa en una carpeta confinada **[M]**. Contexto fijo: 10,3 k tokens por llamada hoy y 12,1 k
  con el 2a **[M: `escenarios-conversacionales.md` §8.1, §9.1]**.
- **B:** lo da la API, pero hay que conectarlo: caché, compactación (beta), edición de contexto
  (beta) y memoria cuyo almacenamiento es nuestro, que podría ser la base **[D: F14, F16–F19]**.
- **C:** como A. Con una salvedad: la memoria nativa se escribe con `Write` y `Edit`, así que con
  `tools: []` no se puede escribir **[D: F33]**; haría falta una herramienta de memoria propia.
- **D:** persistencia y compactación son de la aplicación **[D: F24]**.
- **E:** sesión propia; su compactación solo funciona con modelos de OpenAI **[D: F29]**.

**4 · Herramientas tipadas**

- **A:** hoy no. El modelo escribe una línea de shell y lee texto; un hook decide si pasa **[M]**.
  Se puede: un servidor MCP de `st` registrado por el runner (opción 2 de `lab-herramientas.md`
  §4, sin construir) **[I]**.
- **B:** sí. `strict: true` garantiza que los argumentos cumplen el esquema **[D: F16]**.
- **C:** sí, en proceso **[D: F21]**. Ojo: las herramientas MCP del SDK son diferidas por defecto
  (una ida más para buscarlas); `alwaysLoad: true` lo evita **[D: F21]**.
- **D** y **E:** sí, con Zod **[D: F23, F7]**.

**5 · Continuidad entre sesiones**

- **A:** `session/resume`, con el transcript en el disco del workspace. Medido: retoma bien tras
  reiniciar y en una conversación nueva (`escenarios-conversacionales.md` §0) **[M]**.
- **B**, **D** y **E:** la historia es nuestra. La conversación ya está en la base; faltaría
  guardar las llamadas a herramientas y sus resultados, o reconstruir sin ellas **[I]**.
- **C:** archivos de sesión en disco y `resume`, «Same machine only» **[D: F34]**.

**6 · Reactivación mediante eventos**

- Es de Shared Terminal en las cinco: cola, disparador de respuesta, resumen y recordatorios
  **[M]**. Ningún SDK la trae **[D: F26, F29]**.
- **A:** el runner reclama el mensaje. **C:** habría que reescribir ese reclamo. **B**, **D** y
  **E:** el backend llamaría al bucle en su mismo proceso, que es lo más simple **[I]**.

**7 · Permisos y aislamiento**

- La frontera real es lo que el backend le permite a la credencial del Manager, en las cinco
  **[M: `docs/SECURITY.md`, «The Manager»]**.
- **A:** contenedor propio, más el hook, que reduce superficie pero no es frontera **[M]**.
- **B**, **D** y **E:** sin shell ni archivos no hace falta hook. A cambio, el bucle corre en el
  proceso que tiene la base y la clave de los secretos: cada herramienta tiene que pasar por las
  mismas comprobaciones que hoy pasa la credencial del Manager, no ir a la base directo **[I]**.
- **C:** el subproceso tiene shell y disco aunque no se le den herramientas **[D: F20]**. Debería
  seguir en un contenedor, no en el backend; y la credencial de Claude vive donde corra **[I]**.

**8 · CPU y memoria**

- **A:** medido en un agente de desarrollo, no en el Manager: 88 MB sin sesión, 388–460 MB con la
  sesión ociosa y 913 MB en un turno (`etapa-7/inv-recursos.md`) **[M]**. La medida del Manager es
  de #1813.
- **C:** el mismo binario. Anthropic sugiere «1 GiB RAM, 5 GiB disk, and 1 CPU per agent» como
  punto de partida, y avisa que la memoria crece con la sesión **[D: F20]**. Ahorra el adaptador y
  el runner, que son parte de esos 88 MB **[I]**.
- **B**, **D** y **E:** llamadas HTTP desde un proceso de Node que ya existe: despreciable al lado
  de lo anterior **[I]**. Ahorra también el contenedor, con una salvedad: hoy todo agente exige
  uno (`acp_agents.session_id` es obligatorio, `etapa-8/inv-backend-runtime.md` §1) **[M]**.
  Quitarlo es una migración.

**9 · Latencia y consumo de tokens**

- **A:** p50 de 9 a 13 s por turno en N1–N6; 5 s el turno mínimo; 91–97 % de lo leído sale de la
  caché **[M: `escenarios-conversacionales.md` §8.3, §9]**.
- **B** y **D:** menos contexto fijo. De los ≈ 10 k de hoy, ≈ 6 k son de Claude Code y sus
  herramientas (`lab-herramientas.md` §8.3) **[M]**; con herramientas propias quedarían el
  protocolo y unas quince definiciones **[I]**. En dinero pesa poco: es lectura de caché. La
  latencia la domina el modelo **[I]**.
- **C:** entre A y B; depende de si se deja el preset **[I]**.
- **E:** otros modelos; no comparable sin medir.

**10 · Autenticación y costos reales** · **11 · Compatibilidad con las suscripciones actuales**

- §2. En corto: **A** y **C** con la suscripción de Claude; **B**, **D** y **E** con clave de API,
  por uso, o dentro del crédito mensual de un plan que lo incluya.

**12 · Distintos proveedores**

- **A** y **C:** solo Claude. Anthropic «doesn't support routing Claude Code to non-Claude models
  through any gateway» **[D: F30]**. Con A se puede cambiar de agente entero (Codex por ACP), que
  es el antecedente del PR #1263.
- **B:** el que se escriba; otro proveedor es reescribir el bucle **[I]**.
- **D:** muchos, con una línea **[D: F23]**. Es su ventaja.
- **E:** OpenAI; otros con el adaptador en beta **[D: F27]**.

**13 · Aprovechamiento del backend existente**

- Las cinco reutilizan base, cola, permisos, eventos e interfaz.
- **A** reutiliza además todo lo que ya hace el runner: reclamo, avance, consumo para Métricas,
  aviso de compactación, recuperación de un turno incierto, «Conectar cuenta» **[M]**.
- **B**, **D** y **E:** las herramientas pueden llamar funciones del backend sin pasar por HTTP ni
  por un shell. Hay que rehacer para ellas lo del punto anterior **[I]**.
- **C:** rehace la parte del runner que usa el Manager **[I]**.

**14 · Dependencias adicionales**

- **A:** ninguna.
- **B:** `@anthropic-ai/sdk` (Apache-2.0; trae entradas CommonJS y ESM) **[D: F15]**.
- **C:** `@anthropic-ai/claude-agent-sdk` (0.3.358; pide Zod 4 y el SDK de MCP; trae el binario
  como dependencia opcional por plataforma) **[D: F35]**. Ya viene dentro del adaptador instalado.
- **D:** `ai` 7.1 y `@ai-sdk/anthropic`; el paquete del gateway de Vercel viene como dependencia
  fija aunque no se use; solo ESM; Node 22 o más **[D: F25, F36]**.
- **E:** `@openai/agents`, `openai` y Zod 4 **[D: F7]**.

**15 · Qué código actual se podría simplificar o eliminar**

El inventario con líneas es de `@developer` (#1817). Por alternativa **[I]**:

- **A:** nada.
- **A con herramientas tipadas:** la lista de subcomandos del hook y, probablemente, el paginado de
  lecturas largas, que existe porque Claude Code manda a un archivo una salida de `Bash` de más de
  ≈ 30 kB (`docs/ACP_AGENTS.md` §4k) **[M]**. Qué límite tiene la salida de una herramienta MCP no
  lo verifiqué.
- **B**, **D** y **E:** el contenedor del Manager, su perfil en el runner, el hook, la lista de
  adaptadores admitidos y el paginado. Se reemplazan por código nuevo de tamaño parecido o mayor,
  y el runner queda igual para los demás agentes. **No es una reducción neta.**
- **C:** las dos capas de arriba, solo para el Manager, a cambio de un runner propio.

### 3.7 «Agents as Tools» como referencia

La documentación de OpenAI distingue dos formas de que un agente use a otro **[D: F37]**:

> «In handoffs, the new agent receives the conversation history. In this tool, the new agent
> receives generated input.»
>
> «In handoffs, the new agent takes over the conversation. In this tool, the new agent is called as
> a tool, and the conversation is continued by the original agent.»

Y cuándo usar cada una: como herramienta, cuando «you want one agent to own the final answer,
combine outputs from multiple specialists, or enforce shared guardrails in one place»; traspaso,
cuando «you want the specialist to speak directly to the user» **[D: F38]**.

**Nuestro encargo ya es un «agente como herramienta»** **[M: `docs/ACP_AGENTS.md` §4k.1]**: el
equipo recibe el texto que escribió el Manager y nada del mensaje de la persona, y su respuesta
vuelve al Manager, que sigue la conversación. Y el «traspaso» también existe: es la persona
entrando al proyecto a hablar con el equipo.

Qué confirma y qué enseña:

| En el patrón | En Shared Terminal |
| --- | --- |
| El subagente recibe solo la entrada generada | Por eso el encargo tiene que llevar su contexto: es el hallazgo central de la línea base de `@qa` |
| El subagente no tiene memoria entre llamadas | Acá puede tenerla: con la continuidad, el equipo sigue en la sesión de su tema. Es una ventaja sobre el patrón |
| El gestor ve una salida condensada (`customOutputExtractor`) | El resultado llega recortado y entero a pedido |
| Las aprobaciones de una corrida anidada suben a la de afuera | La pregunta formal del equipo se ve en la conversación con el Manager y la contesta la persona |
| Límite de vueltas por corrida (10 por defecto) y error al pasarlo | Topes de envíos, profundidad y rondas |

Qué **no** tomar:

- **La llamada síncrona.** En el SDK el subagente corre dentro de la llamada y el gestor espera.
  Acá un equipo tarda minutos u horas: el Manager termina su turno y la respuesta lo despierta. Es
  la versión durable, y ya está hecha.
- **Los equipos como subprocesos del Manager.** Los volvería dependientes de él, contra §4.3.

Conclusión: el patrón valida el diseño de 8C. No justifica adoptar el SDK.

### 3.8 Lista corta, herramientas tipadas y la alternativa más prometedora

**Herramientas tipadas: lo que más promete, y no depende del runtime [I].** Hoy el Manager escribe
`st changes "Tienda" --since 7d` en un shell y lee texto. Con herramientas tipadas llamaría
`cambios(proyecto, desde)` y recibiría datos con forma. Eso da contratos claros, errores con
forma (el `varios-candidatos` de §5.2), nada de shell que limitar, y un modelo que no ve ni
escribe comandos. Es lo que la persona pide en su §5 («herramientas pequeñas, bien definidas y con
contratos claros») y se puede hacer en A, registrando un servidor MCP desde el runner. No está
construido ni medido: si mejora algo es una hipótesis para el laboratorio.

**Lista corta**

| Brazo | Qué es | Qué aísla | Gasto |
| --- | --- | --- | --- |
| **A0** | Hoy, con el protocolo 2a | Línea base | Ninguno |
| **A1** | Hoy, con herramientas tipadas por MCP y sin `Bash` | El factor herramientas | Ninguno |
| **C** | Agent SDK directo: sin adaptador ni runner, prompt propio, `tools: []`, las mismas herramientas | El factor runtime | Ninguno |
| **B** | Bucle propio sobre la API, las mismas herramientas | Sacar Claude Code del todo | **Clave de API: solo con aprobación de la persona.** ≈ 1 USD por pasada de N1–N6 (§2.3) |

**Fuera, con motivo:** **D** es B con una librería y una fricción de módulos: si B ganara, recién
ahí se decide si el bucle se escribe a mano o con ella. **E** cambia modelo y runtime a la vez: no
deja atribuir la diferencia.

**La alternativa más prometedora para comparar con el Manager actual es C**, con A1 como brazo
intermedio. Es la única que cambia el runtime sin cambiar de modelo, de cuenta ni de costo, y por
eso es la única donde una diferencia se puede atribuir al runtime.

**Mi lectura preliminar, antes del laboratorio [I]:**

- C le saca dos capas a A y deja el mismo proceso, la misma huella y la misma cuenta. Es probable
  que la diferencia medida entre A1 y C sea chica. Si lo es, **lo que conviene es A1: adaptar, no
  reemplazar.**
- B es el único cambio de fondo: sin contenedor, sin Claude Code, con todo el prompt propio. Cuesta
  dinero por uso (poco, §2.3), suma un segundo runtime que mantener y saca al Manager de la
  suscripción. Tiene sentido solo si el laboratorio muestra que Claude Code empeora la
  conversación o si la huella del Manager resulta un problema real.
- Nada de esto destraba ni frena la continuidad (§7).

**Compatibilidad con Colaboración entre proyectos y con la ejecución distribuida:** ninguna de las
cinco la condiciona. Las dos se apoyan en el transporte del backend, no en el runtime de un
agente. El detalle va en la propuesta consolidada.

## 4. Jerarquía: persona → Manager → responsable del proyecto → especialistas

### 4.1 Cuánto de esto ya existe

Casi todo **[M: `docs/ACP_AGENTS.md` §4k y §4k.1, en `main`]**:

| Pieza del modelo | Hoy |
| --- | --- |
| Un responsable por proyecto | `projects.lead`, lo elige la persona. «A quién se le escribe primero»; no da autoridad |
| El Manager le escribe al proyecto | `st send --project <p>` va al responsable; la respuesta vuelve sola a la conversación |
| El responsable reparte adentro | Desde el tema del encargo escribe a su equipo como en cualquier tema |
| El Manager no entra al proyecto | No escribe en él, no lee secretos, no aprueba alcances, no contesta preguntas formales |
| El proyecto no depende del Manager | Ningún equipo le puede escribir (`manager-owner-only`); la persona sigue hablando con cada proyecto directo |

Lo que **no** coincide con el modelo:

- El Manager también puede escribirle a **un agente por nombre**, y `st agents` le lista los agentes
  enteros de cada proyecto autorizado. Ahí conoce la organización interna del equipo, que la persona
  pidió que no necesite.
- El protocolo de hoy habla de agentes, mensajes y temas. El 2a ya lo baja (26 turnos con jerga
  contra 10, `escenarios-conversacionales.md` §8.3).

### 4.2 Qué necesita saber el Manager de un proyecto

| Lo necesita | No lo necesita |
| --- | --- |
| Nombre y propósito del proyecto | Qué agentes tiene el equipo y qué hace cada uno |
| Que tiene responsable y si se le puede encargar | Temas, trabajos, ramas, PRs, slots |
| Si está disponible o espera a la persona (una pregunta formal abierta retiene al equipo) | Números de mensaje, de tarea o de tema |
| Qué espera a la persona en ese proyecto | Cómo reparte el responsable un encargo |
| Sus propios encargos a ese proyecto y sus respuestas | El historial interno del equipo |
| Estado registrado, **a pedido** (lo que ya dan `st overview` y `st changes`) | |

La última fila es la frontera que conviene decidir con cuidado, y hay una medida que la decide
**[M: `escenarios-conversacionales.md` §9.2, metricas-2a]**: en N1–N6 con el protocolo 2a, el Manager
gastó 0,97 M de tokens y los equipos 0,54 M en once encargos. **Despertar a un responsable cuesta
≈ 49 k tokens por encargo**; leer el estado registrado cuesta una lectura.

Regla propuesta **[I]**:

- **Hechos registrados** (qué cambió, qué está bloqueado, qué espera a la persona): el Manager los
  lee directo. No despierta a nadie y funciona aunque el equipo esté ocupado.
- **Todo lo que pide conocer el proyecto** (por qué, qué conviene, cuánto cuesta, hacer algo): al
  responsable. El Manager no interpreta el tablero de un proyecto como si lo conociera.

Es lo que el protocolo 2a ya dice con otras palabras. No pide código.

### 4.3 El Manager no es intermediario obligatorio

Tres condiciones que hoy se cumplen y que ninguna alternativa de §3 debe romper:

1. **Un proyecto funciona con el Manager apagado.** Sus agentes, su cola, sus preguntas a la
   persona y sus deploys no pasan por él.
2. **Lo formal va del equipo a la persona sin escala.** Una pregunta formal, un alcance y un GO los
   responde la persona con su sesión. El Manager, como mucho, los muestra.
3. **Entre proyectos, de responsable a responsable.** Colaboración entre proyectos no pasa por el
   Manager: es un camino aparte, con la misma pieza de transporte (`reconciliacion.md` §3).

El Manager es un **lector y un solicitante**, no un bus. Esto descarta, para cualquier runtime, que
el Manager sea quien «llama» a los equipos como subprocesos suyos (ver la referencia de §3.7).

### 4.4 Cambios chicos que acercan el producto al modelo

Ninguno depende del runtime. Los tres son propuesta, sin autorizar.

| Cambio | Tamaño | Dónde |
| --- | --- | --- |
| El Manager encarga **solo a un proyecto**; el envío por nombre de agente se retira | Chico | Protocolo y lista del hook; el backend ya resuelve al responsable |
| Lo que lee como «equipos» es **una fila por proyecto** (propósito, responsable sí/no, puede encargar, disponible, qué espera a la persona), no la lista de agentes | Chico | La lectura que hoy da `st agents` al Manager. Es la misma ficha que pide el descubrimiento de capacidades (#1817) |
| Un proyecto sin responsable no recibe encargos (hoy ya responde `no-lead`): el Manager lo dice y la persona lo elige | Ninguno | Ya está |

## 5. Enrutamiento: quién decide dónde continúa un encargo

### 5.1 Las tres posibilidades

**(1) El Manager identifica el hilo.** Es lo que proponía `propuesta-consolidada.md` §6: «un envío
que nombra un encargo existente cae en su tema».

- A favor: un cambio chico y explícito.
- En contra: el modelo tiene que leer la lista de encargos, recordar un identificador y copiarlo
  bien. Un identificador equivocado pero válido manda el texto al hilo de otro asunto. Es justo lo
  que la persona pide evitar.

**(2) El responsable del destino decide.** El Manager escribe al proyecto, siempre al mismo canal, y
el responsable ubica adentro a qué asunto corresponde.

- A favor: el Manager no maneja ninguna referencia.
- En contra, tres cosas:
  - El canal único mezcla asuntos: es el problema que la propuesta de Colaboración entre proyectos
    ya descartó («asunto nuevo, tema nuevo», `reconciliacion.md` §3.2).
  - Cada mensaje cuesta un turno del responsable solo para ubicarlo, y la sesión de ese canal crece
    con todo lo que la persona haya pedido alguna vez.
  - El backend ya sabe qué conversación abrió qué encargo. Pedirle a un modelo que lo reconstruya
    es trabajo que sobra.

**(3) Combinación.** El backend resuelve lo que ya conoce; el Manager elige solo cuando de verdad
hay más de una opción; el responsable resuelve lo interno, que ya es suyo.

### 5.2 Recomendación: (3), con el backend primero

El backend conoce tres relaciones sin que nadie se las diga **[M: `docs/ACP_AGENTS.md` §4k.1]**:

- de qué conversación con el Manager salió cada encargo (la columna de vuelta);
- a qué tema del proyecto fue (el tema derivado);
- qué mensaje está atendiendo el Manager en este turno.

Con eso, el destino de un envío se decide así:

| Situación | Quién decide | Cómo |
| --- | --- | --- |
| El turno nace de **la respuesta de un equipo** | Backend | Va al tema de esa respuesta. Hoy ya es así dentro del mismo mensaje de la persona (`--again`) |
| La persona escribió **sobre un asunto marcado en la interfaz** (la pista «Va a ‹asunto›» del diseño) | Backend | La referencia viaja como dato con el mensaje; el modelo no la ve ni la copia |
| La conversación tiene **un solo** encargo vivo a ese proyecto | Backend | «Continuar» cae ahí |
| **Ninguno** | Backend | Abre uno nuevo |
| **Más de uno** | Manager, con lista | El envío no se escribe: vuelve la lista corta de candidatos (título y último intercambio). El Manager elige uno, o le pregunta a la persona si no alcanza para decidir |
| El asunto es **nuevo** aunque haya otros | Manager | Lo dice: «asunto nuevo». Sigue valiendo «a lo sumo un tema nuevo por mensaje de la persona y proyecto» |
| A qué conversación interna, pendiente o especialista corresponde, **dentro del proyecto** | Responsable | Como hoy |

El contrato, dicho como herramienta (vale igual para un subcomando de `st` o para una herramienta
tipada):

```
encargar(proyecto, texto, asunto: "continuar" | "nuevo", cuál?)
  → enviado { asunto, proyecto }
  → varios-candidatos { candidatos: [{ cuál, título, último }] }   (no se envió nada)
  → rechazado { motivo }                                           (los de hoy: sin responsable, sin permiso, tope…)
```

- `proyecto` es el nombre que la persona usa, no un identificador.
- `cuál` solo existe después de un `varios-candidatos` y solo vale lo que esa lista devolvió, para
  esa conversación y ese proyecto. Un valor de otro lado se rechaza. El error posible queda acotado
  a «otro asunto de la misma conversación y el mismo proyecto», nunca otro proyecto.
- Nunca se elige en silencio: con más de un candidato y sin `cuál`, no sale nada.

No hay comandos de la persona, palabras clave ni árbol de intenciones: la persona escribe como
quiere; el modelo decide continuar o abrir; el backend pone la dirección.

### 5.3 Qué queda sin resolver con esto

- **«Continuar» cuando la persona cambió de asunto sin decirlo.** Con un solo encargo vivo, el
  backend lo manda ahí aunque sea otro tema. Lo decide el modelo al elegir `continuar` o `nuevo`; es
  el punto que hay que medir (N3 de la batería: cuatro asuntos en una conversación).
- **Cuándo un encargo deja de estar «vivo».** Propuesta: mientras su tema no esté archivado.
  Archivar ya existe y ya hace que el próximo envío abra otro.
- **Una conversación nueva con el Manager que retoma algo viejo.** No tiene encargos propios: el
  Manager lee sus encargos (ya existe) y ahí sí elige de una lista. Es el mismo camino de
  `varios-candidatos`, con la lista de todas sus conversaciones.

## 6. Intercambios autónomos acotados entre el Manager y un responsable

**Es una propuesta de diseño. La persona no autorizó ampliar estos permisos**, y nada de esta
sección se implementa sin su decisión.

### 6.1 Qué hay hoy

- Dentro de un mismo mensaje de la persona, el Manager ya puede volver a escribirle al equipo cuando
  llega su respuesta, sin pasar por ella: hasta 5 envíos por mensaje y proyecto **[M: §4k.1]**.
  Con el protocolo 2a lo usó a lo sumo una vez por respuesta, sin bucle (3 corridas)
  **[M: `escenarios-conversacionales.md` §9.3]**.
- Lo que no existe: que un equipo le escriba al Manager. Una duda que aparece después de su
  respuesta final solo puede ir a la persona, en el proyecto.
- Lo formal (pregunta con tarjeta, alcance, GO) va a la persona y así queda.

### 6.2 La protección no es que el modelo clasifique bien

El pedido separa «información conocida, vigente y autorizada» de «decisión nueva, autorización,
secreto, ampliación de alcance o información incierta». Un modelo va a equivocarse alguna vez al
separar eso. Por eso el diseño se apoya en otra cosa:

**Nada de lo que el Manager dice por su cuenta lleva autoridad.** Una aclaración suya llega al
equipo marcada por el backend como «informativa, sin turno de la persona: no es una decisión ni una
autorización». Aprobar un alcance, contestar una pregunta formal, dar un GO o leer un secreto siguen
teniendo una sola puerta, que es la sesión de la persona, y el Manager no la tiene. Si el Manager
clasifica mal, lo peor que pasa es un dato equivocado con su procedencia a la vista, no un permiso
concedido.

### 6.3 Diseño mínimo

| Pieza | Propuesta |
| --- | --- |
| **Quién pregunta** | Solo el responsable, y solo dentro del tema de un encargo que abrió el Manager. No hay un canal general hacia el Manager |
| **Mecanismo** | El camino de vuelta que Colaboración entre proyectos ya diseñó («solo hacia quien pidió»). No se construye otro (`reconciliacion.md` §3.4) |
| **Con qué contesta el Manager** | Con lo que la persona dijo sobre ese asunto en su conversación, y con hechos registrados de proyectos autorizados. Cada cosa con su procedencia, que ya está propuesta (las tres clases de transmisión) |
| **Cuándo no contesta** | Si no tiene el dato, si hay dos lecturas, o si es una decisión: lo deja como pendiente de la persona en su conversación y se lo dice al equipo. El equipo no queda esperando en un slot: es un mensaje |
| **Qué ve la persona** | Nada por defecto. En la conversación, un renglón discreto del nivel «actividad» («Ada aclaró una duda del equipo ▾»), con el texto exacto a un toque |
| **Interruptor** | Por proyecto, apagado por defecto, junto a «puede encargar». Lo enciende solo la persona |

### 6.4 Límites

Todos son contadores del backend. Ninguno mira el contenido.

| Riesgo | Límite |
| --- | --- |
| **Ida y vuelta sin fin** | A lo sumo **2** aclaraciones seguidas del Manager por asunto sin un mensaje de la persona. A la tercera el backend la rechaza y el pendiente pasa a la persona. Un mensaje suyo sobre ese asunto reinicia la cuenta |
| **Repetición** | Una pregunta abierta por asunto a la vez. La segunda no entra hasta que la primera tenga respuesta |
| **Consumo** | El tope diario que ya existe para lo que el Manager hace por su cuenta (activaciones y tokens por día local, hoy del resumen) cubre también estas |
| **Cadenas** | Los de hoy, sin cambios: una respuesta no genera otra; profundidad y rondas por mensaje raíz |
| **Cruce de proyectos** | Una aclaración solo vuelve al tema del que salió la pregunta. Lo que escribe un proyecto nunca abre un encargo a otro (hoy: `manager-not-person-turn`) |
| **Horario** | La ventana de silencio del perfil aplica: la aclaración espera |

### 6.5 Orden sugerido, si la persona lo autoriza

1. **Sin permiso nuevo:** el intercambio dentro del mismo mensaje, que ya existe, con el tope bajado
   de 5 a 2 para lo que el Manager contesta solo. Va con la continuidad.
2. **Con su autorización:** la pregunta tardía del responsable, cuando Colaboración entre proyectos
   construya el camino de vuelta. Primero en un proyecto, con el interruptor.

Qué se mediría antes de ampliar: cuántas aclaraciones contestó solo, cuántas llevó a la persona, y
en cuántas de las primeras la persona habría contestado otra cosa (revisión a mano de una muestra).

## 7. Qué cambia de la propuesta de continuidad y qué no

Sobre `propuesta-consolidada.md` §6 (cambios de backend) y §9, paso 4 (continuidad y pendientes).

**No cambia**

- El encargo es el tema del proyecto destino; sin entidad «encargo» propia.
- Una sola pieza de continuidad, común con Colaboración entre proyectos.
- A lo sumo un tema nuevo por mensaje de la persona y proyecto.
- El Manager lee el hilo de un encargo; la pregunta formal se ve en la conversación y la contesta
  la persona.
- Las migraciones previstas y las protecciones de `reconciliacion.md` §4.
- El orden: instrucciones nuevas, 8C.1, continuidad.
- **Nada de esto espera la decisión de runtime.** La continuidad es backend y protocolo: vale igual
  con el runtime de hoy que con cualquiera de §3.

**Se ajusta**

| En la propuesta | Pasa a ser | Por qué |
| --- | --- | --- |
| «Un envío que **nombra** un encargo existente cae en su tema» | El backend elige el tema cuando es inequívoco; el Manager elige de una lista solo si hay varios (§5.2) | El modelo no administra identificadores |
| El Manager escribe a un agente o a un proyecto | Solo a un proyecto (§4.4) | No necesita conocer el equipo |
| «No se propone que un equipo le escriba a Ada» | Sigue sin proponerse **para el paso 4**. Queda diseñado aparte, con límites, para cuando la persona lo autorice (§6) | Lo pidió evaluar; no lo autorizó |
| Tope de 5 envíos por mensaje y tema | 2 para lo que el Manager contesta solo (ya estaba en `reconciliacion.md` §4) | Mismo criterio que §6.4 |

**Se agrega, como pieza opcional y separada**

- Herramientas tipadas para el Manager en lugar de `st` por shell (§3.8). Es un cambio de runner,
  no de backend. Puede ir con el paso 4 o después; lo decide el laboratorio (#1813), no esta
  investigación.

**Depende de otros documentos**

- El pendiente como entidad única y el descubrimiento de capacidades: `inv-runtime-actual.md`
  (#1817). La fila por proyecto de §4.4 y la ficha de descubrimiento deberían ser la misma lectura.

## 8. Qué no se verificó

- **Nada se ejecutó.** Ninguna alternativa se instaló ni corrió un turno. Todo lo de B, C, D y E
  es documentación leída.
- **Qué plan tiene la persona** y, por lo tanto, si el crédito mensual de API le corresponde.
- **Si un sistema personal autohospedado es «ordinary, individual usage».** Ninguna página lo
  afirma ni lo niega; vale para A y para C. Los términos de consumidor de Anthropic no se
  releyeron hoy: su lectura del 2026-12-21 está en
  `docs/design/acp-evolucion/autenticacion-persistente.md` §3.
- **Un aviso de la documentación que puede tocar a A y a C:** el modo `--bare` de Claude Code no
  usa el login de claude.ai y «will become the default for `-p` in a future release» **[D: F39]**.
  Si alcanza al SDK o al adaptador, no lo dice.
- **La huella del Manager** (memoria y CPU, ocioso y en un turno): solo hay medida de un agente de
  desarrollo.
- **Cuántos turnos hace el Manager por mes** en producción: sin eso no hay costo mensual.
- **El costo real con pausas**: la tabla de §2.3 da el piso (caché caliente) y un techo (sin
  caché), no el valor.
- **Que las herramientas tipadas mejoren algo**, y qué límite tiene la salida de una herramienta
  MCP en Claude Code.
- **Que el prompt de Claude Code afecte el registro** de la conversación.
- **Que `ai` 7 cargue desde un backend CommonJS.**
- **Las citas de la ayuda de OpenAI** (F8, F11) se leyeron con una herramienta que resume:
  conviene abrir el enlace antes de apoyarse en la frase exacta. Sus páginas muestran fechas
  relativas.
- **Fechas:** las páginas de documentación de Anthropic, Vercel y OpenAI no muestran fecha propia;
  donde la fuente trae fecha o versión, está anotada.

## 9. Fuentes

Leídas el 2027-01-02.

**Anthropic**

- F1 · Legal and compliance: <https://code.claude.com/docs/en/legal-and-compliance>
- F2 · Agent SDK, session storage: <https://code.claude.com/docs/en/agent-sdk/session-storage>
- F3 · «Use the Claude Agent SDK with your Claude plan» (actualizado 2026-10-30):
  <https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan>
- F4 · API, autenticación: <https://platform.claude.com/docs/en/api/overview>,
  <https://platform.claude.com/docs/en/manage-claude/authentication>
- F5 · «Why is Claude API usage billed separately…» (2026-10-30):
  <https://support.claude.com/en/articles/9876003-why-is-claude-api-usage-billed-separately-from-my-paid-claude-plan>
- F10 · Créditos de API para suscriptores:
  <https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers>,
  <https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans>
  (actualizado 2026-12-18)
- F12 · Precios de la API: <https://platform.claude.com/docs/en/about-claude/pricing>
- F14 · Caché de prompts: <https://platform.claude.com/docs/en/build-with-claude/prompt-caching>
- F15 · Ejecutor de herramientas (beta):
  <https://platform.claude.com/docs/en/agents-and-tools/tool-use/tool-runner>; paquete
  `@anthropic-ai/sdk` 1.25.0: <https://registry.npmjs.org/@anthropic-ai/sdk/latest>
- F16 · Herramientas estrictas:
  <https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use>
- F17 · Herramienta de memoria:
  <https://platform.claude.com/docs/en/agents-and-tools/tool-use/memory-tool>
- F18 · Compactación (beta): <https://platform.claude.com/docs/en/build-with-claude/compaction>
- F19 · Edición de contexto (beta):
  <https://platform.claude.com/docs/en/build-with-claude/context-editing>
- F20 · Agent SDK, hosting: <https://code.claude.com/docs/en/agent-sdk/hosting>
- F21 · Agent SDK, herramientas propias: <https://code.claude.com/docs/en/agent-sdk/custom-tools>
- F22 · Agent SDK, prompt de sistema:
  <https://code.claude.com/docs/en/agent-sdk/modifying-system-prompts>
- F30 · Gateways: <https://code.claude.com/docs/en/llm-gateway>
- F31 · Configuración de modelos: <https://code.claude.com/docs/en/model-config>
- F32 · Agent SDK, costos: <https://code.claude.com/docs/en/agent-sdk/cost-tracking>
- F33 · Agent SDK, funciones de Claude Code:
  <https://code.claude.com/docs/en/agent-sdk/claude-code-features>
- F34 · Agent SDK, sesiones: <https://code.claude.com/docs/en/agent-sdk/sessions>
- F35 · Paquete `@anthropic-ai/claude-agent-sdk` 0.3.358 (2026-12-24):
  <https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/latest>
- F39 · Modo sin interfaz: <https://code.claude.com/docs/en/headless>

**Vercel**

- F6 · Proveedor de Anthropic: <https://ai-sdk.dev/providers/ai-sdk-providers/anthropic>
- F9 · Proveedor comunitario de Claude Code:
  <https://ai-sdk.dev/providers/community-providers/claude-code>,
  <https://github.com/ben-vargas/ai-sdk-provider-claude-code>
- F23 · Agentes, control del bucle, herramientas y proveedores:
  <https://ai-sdk.dev/docs/agents/building-agents>, <https://ai-sdk.dev/docs/agents/loop-control>,
  <https://ai-sdk.dev/docs/reference/ai-sdk-core/tool-loop-agent>,
  <https://ai-sdk.dev/docs/ai-sdk-core/tools-and-tool-calling>,
  <https://ai-sdk.dev/docs/foundations/providers-and-models>
- F24 · Persistencia de mensajes:
  <https://ai-sdk.dev/docs/ai-sdk-ui/chatbot-message-persistence>
- F25 · Guía de migración a la versión 7:
  <https://ai-sdk.dev/docs/migration-guides/migration-guide-7-0>
- F26 · Agente durable y autohospedaje: <https://ai-sdk.dev/docs/agents/workflow-agent>,
  <https://vercel.com/docs/agent-harnesses/self-hosting> (2026-11-12)
- F36 · Paquetes `ai` 7.1.23 y `@ai-sdk/anthropic` 4.0.129: <https://registry.npmjs.org/ai/latest>,
  <https://registry.npmjs.org/@ai-sdk/anthropic/latest>

**OpenAI**

- F7 · Agents SDK para TypeScript, documentación completa y paquete 0.25.0 (2026-12-21):
  <https://openai.github.io/openai-agents-js/llms-full.txt>,
  <https://registry.npmjs.org/@openai/agents>
- F8 · Facturación de ChatGPT y de la API:
  <https://help.openai.com/en/articles/9039756-managing-billing-for-chatgpt-and-the-api-platform>
- F11 · Créditos de API en planes de ChatGPT:
  <https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions>
- F13 · Precios de la API: <https://developers.openai.com/api/docs/pricing>
- F27 · Adaptador del AI SDK: <https://openai.github.io/openai-agents-js/extensions/ai-sdk>
- F28 · Trazas: <https://openai.github.io/openai-agents-js/guides/tracing>
- F29 · Sesiones y ejecución: <https://openai.github.io/openai-agents-js/guides/sessions>,
  <https://openai.github.io/openai-agents-js/guides/running-agents>
- F37 · `Agent.asTool()`:
  <https://openai.github.io/openai-agents-js/openai/agents/classes/agent/#astool>
- F38 · Orquestación de agentes: <https://openai.github.io/openai-agents-js/guides/multi-agent>

— `@architect` (Shared Terminal)
