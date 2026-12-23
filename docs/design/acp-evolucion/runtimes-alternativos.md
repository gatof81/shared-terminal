# Runtimes alternativos por ACP: Codex, Gemini CLI y OpenCode

Tarea #872 (épica #869). Investigación documental: no se instaló ni se ejecutó ninguno. Fecha: 2026-12-21.

Origen de cada dato:

- **[C]** leído en el código o la documentación del repositorio oficial del adaptador, hoy.
- **[W]** leído en una página oficial del proveedor (precios, ayuda, términos), hoy, con su enlace en §6.
- **[S]** fuente secundaria (prensa, foros), no confirmada en una oficial.
- **[NV]** no verificado: se deduce o no se encontró.
- **[L]** medido por @developer con la sonda sin credenciales (`sondas-runtimes.md`, #873, PR #1262).
  Agregado en la revisión del 2026-12-21.

Qué anuncia cada adaptador en `initialize` y cómo se porta con un cliente real es trabajo de laboratorio
(#873), no de este documento.

## 1. Resumen

- **Codex es el único candidato serio hoy.** Su adaptador es hermano del de Claude y ofrece casi todo
  lo que el runner exige, `asyncTasks` incluido [C]. Se puede usar con un plan de ChatGPT (Plus, 20
  USD/mes) o con clave de API.
- **Gemini CLI queda descartado para uso personal con suscripción:** desde el 18-jun-2026 no atiende
  cuentas gratuitas ni Google AI Pro/Ultra; solo claves de API pagas o Vertex [C]. Además es el más pobre
  en protocolo. El reemplazo de Google es Antigravity CLI, que también está en el registro ACP y no
  analicé.
- **OpenCode es un agente sin modelo propio:** sirve para probar modelos baratos (su plan Go, 10 USD/mes)
  o para usar un plan de ChatGPT desde otro agente. No tiene `asyncTasks`.
- **Las condiciones de uso son la incógnita real, no la técnica.** Ningún proveedor dice con claridad
  que un plan de consumidor cubra varios agentes corriendo solos durante horas. OpenAI recomienda clave de
  API para automatizar; Anthropic dice que los límites de sus planes suponen «uso individual ordinario».
  Es una decisión del dueño, con el riesgo a la vista (§4).
- **Costo:** con clave de API todo se paga por token y un equipo de agentes puede gastar más que un plan.
  No hay base para estimarlo sin medir un piloto contra la línea de la Etapa 7.
- En ninguno de los tres encontré cómo pasar un entorno distinto por sesión, de lo que cuelga la
  credencial de `st`. Es el hueco técnico común, para #874.

## 2. Los tres adaptadores

Datos del registro público de ACP (46 agentes) y de cada repositorio [C]:

| | Codex | Gemini CLI | OpenCode |
|---|---|---|---|
| Qué es | Adaptador aparte (`codex-acp`) sobre el CLI de Codex | El propio CLI, con `--acp` | El propio CLI, con `opencode acp` |
| Paquete | `@agentclientprotocol/codex-acp` 2.16.1 (npm); trae `@openai/codex` ^0.178 | `@google/gemini-cli` 0.74.1 (npm) | Binario 2.6.6 por plataforma (GitHub) |
| Quién lo mantiene | La misma organización que el de Claude; autores OpenAI, JetBrains, Zed | Google | Anomaly |
| Licencia | Apache-2.0 | Apache-2.0 | MIT |
| Ritmo | 8 versiones en 25 días; canal `preview` | Estable semanal, `preview` y `nightly` | 5 versiones en 4 días |
| Repositorio | 650 estrellas, 189 issues abiertos, desde 2025-12 | 110 mil estrellas, 902 issues | 235 mil estrellas, 4.651 issues |
| Protocolo | v1 [L]; v2 documentado, no medido [C] | v1 [L] | v1, documentado, no medido [C] |
| Modelos | Los de OpenAI (o un gateway compatible) | Los de Gemini (o Vertex, o un gateway) | Cualquiera: decenas de proveedores |

La comparación que importa es contra lo que el runner usa del adaptador de Claude
(`claude-acp-actualizacion.md` §3). Leído en el código de cada uno [C]:

| Lo que el runner necesita | Codex (`codex-acp`) | Gemini CLI | OpenCode |
|---|---|---|---|
| `asyncTasks` de AIR: saber cuándo terminó de verdad, con lo de fondo | **Sí**, mismos nombres (`async_task_spawned`, `…_state_update`), para comandos de fondo (`taskType: "shell"`). No vi el tipo `turn` | No | No |
| `session/resume` sin repetir la historia | Sí | **No**: solo `session/load`, que la repite | Sí |
| `session/close` | Sí | Sí | Sí |
| Prompt de sistema agregado (`systemPrompt` append) | Sí, solo texto: va a `developer_instructions` de Codex. Que se sume a las instrucciones de base y no las reemplace es probable, a verificar con un turno real (#999) | No | No lo encontré |
| Entorno por sesión (la credencial de `st`) | **No lo encontré** | No | No lo encontré |
| Modo sin confirmaciones | `agent-full-access` | Modo de aprobación automática (`setSessionMode`) | `session/set_mode` |
| Preguntas a la persona (`elicitation` form) | Sí | No | Sí |
| Login desde la terminal (`terminal-auth`) | No; tiene código de dispositivo por elicitation de URL, o clave de API por entorno | No; login de Google o clave | **Sí** (`opencode auth login`) |
| Modelo y razonamiento por `set_config_option` | Sí (modelo, esfuerzo, velocidad) | `unstable_setSessionModel` | Sí |
| Señal de compactación | Sí, la misma clave `contextCompaction` | No la vi | Con la capacidad estándar `session.compaction` |
| Error de cuota con hora de reposición | Sí (`account-quota`) | No lo vi | No lo vi |
| Errores tipados de sesión perdida / sin login | `-32000` para login | Sin clave, `-32000` al abrir sesión, como Claude y Codex [L]. Con clave inválida, el prompt devuelve el HTTP 400 del proveedor como código, no un error JSON-RPC [L] | No medido |

Lectura:

- **Codex es el más cercano**, y no por casualidad: su adaptador es hermano del de Claude (misma
  organización, mismas extensiones AIR, misma documentación). De lo que el runner exige, le falta una
  sola cosa que no encontré: el entorno por sesión. Y hay una duda: si los turnos que el agente abre
  solo aparecen como tarea.
- **OpenCode** cubre sesiones, preguntas y login por terminal, pero no tiene `asyncTasks`: con él un
  mensaje terminaría cuando termina el prompt.
- **Gemini CLI** es el más básico: sin `resume`, sin preguntas, sin prompt de sistema por protocolo.
  Cambiar de conversación costaría repetir toda la historia cada vez.
- En los tres, el entorno por sesión es el hueco común. Es el que decide cómo `st` sabe a qué mensaje
  atribuirse, y es materia de #874.

## 3. Autenticación y dónde vive la credencial

| | Codex | Gemini CLI | OpenCode |
|---|---|---|---|
| Con suscripción | Login de ChatGPT [W] | Ya no (ver §4) [C] | La del proveedor que se elija: ChatGPT, GitHub Copilot, Google AI Ultra (piloto), OpenCode Go [W] |
| Con clave | `CODEX_API_KEY` u `OPENAI_API_KEY` en el entorno [C]. `authenticate` con `api-key` no valida la clave y **la guarda en claro** en `~/.codex/auth.json`, modo 600 [L]; si pasa lo mismo cuando solo va por entorno, no verificado | `GEMINI_API_KEY`; Vertex con cuenta de servicio [W] | La de cada proveedor |
| Sin navegador | `codex login --device-auth` (beta), o copiar `auth.json` desde otra máquina [W]. El adaptador ofrece código de dispositivo solo a un cliente con elicitation de URL, que el runner declina hoy [C] | Solo variables de entorno o una credencial ya guardada; no hay código de dispositivo documentado [W] | `opencode auth login` en la terminal; Copilot usa código de dispositivo [W] |
| Qué debe persistir | `~/.codex/` (`auth.json` en texto plano; en contenedor, `cli_auth_credentials_store = file`) [W] | `~/.gemini/`: `oauth_creds.json` o `gemini-credentials.json`, o el llavero del sistema [L]. El llavero no funciona en la imagen (faltan `libsecret-1` y `glib`) [L]; que caiga solo al archivo, no verificado | `~/.local/share/opencode/` (credenciales, base y logs) y `~/.config/opencode/` [W]; la ruta de `auth.json` sale de un issue, no de la documentación actual [S] |

Hoy la imagen solo persiste `~/.claude`, `~/.config/gh`, `~/.npm-global` y `~/.ssh`: cualquiera de los
tres perdería su login al recrear el contenedor. Con clave de API ese problema no existe (va como secreto
del proyecto), pero cambia el modelo de costo.

Toda la columna de OpenCode de este documento es documentación y código leído, no medición: la sonda de
#873 no lo incluyó.

Para Codex, OpenAI pide «un `auth.json` por runner o por flujo serializado» y no compartir el archivo
entre trabajos concurrentes [W]. Nuestros slots de un agente comparten HOME: con más de un slot habría
que verlo en laboratorio [NV].

## 4. Suscripciones, límites y condiciones de uso

Las citas vienen de páginas oficiales leídas hoy con una herramienta que las resume: sirven para
orientar la decisión, y conviene abrir el enlace antes de comprometerse con un plan.

### Codex (OpenAI)

- Planes [W]: Free y Go (8 USD) con el modelo más chico y sin límites publicados; **Plus 20 USD**; Pro
  100, 200 y 500 USD; Business 20–25 USD por usuario.
- Límites de Plus, mensajes locales cada 5 horas según modelo [W]: GPT-6.3 Astra 18–150, GPT-6.2 Sol
  17–180, GPT-6.1 Terra 35–285, GPT-6 Luna 350–3.000. «No son límites fijos» y puede haber un límite
  semanal sin número publicado. En Pro no hay límite de 5 horas, solo el semanal, tampoco publicado.
- Uso automatizado [W]: «API keys are still the recommended default for automation». El login de ChatGPT
  en automatización es «an advanced workflow for enterprise and other trusted private automation».
- Los términos de consumidor prohíben «automatically or programmatically extract data or Output» y
  compartir credenciales; no dicen si eso alcanza a un Codex corriendo solo [W].
- Sesiones simultáneas por cuenta: los términos no dicen nada [W].
- Uso desde otras herramientas [W]: hay un programa oficial «Sign in with ChatGPT» (desde fines de
  sep-2026) que lista a OpenCode; el uso cuenta contra el plan y exige «express consent before
  background use».

### Gemini CLI (Google)

- **Sin plan de consumidor** [C: README del repositorio]: «Free individual access and Google AI Pro /
  Ultra (Google One) moved to Antigravity CLI on June 18, 2026». Queda para claves de API pagas, Vertex y
  licencias de Code Assist.
- La página de cuotas de Gemini CLI todavía lista 1.500 y 2.000 pedidos por día para Pro y Ultra;
  contradice lo anterior y está desactualizada [W].
- Antigravity CLI [W]: gratis con cuota semanal, Google AI Pro 19,99 USD, Ultra desde 99,99 USD, con
  cuotas de 5 horas y semanales sin número. Está en el registro ACP (`antigravity-acp` 1.5.32) [C]; no lo
  analicé.
- Google considera violación de sus términos usar el login OAuth de Gemini CLI desde otra herramienta,
  con suspensión de cuenta como consecuencia [W].

### OpenCode (Anomaly)

- **Go 10 USD/mes** (Go Plus 40; Teams 20 por miembro) [W]: modelos abiertos y algunos chicos de
  terceros (GLM, Kimi, Qwen, DeepSeek, Claude Haiku 5.5, GPT 6 Luna). Los límites son fracciones de un
  cupo mensual que no se publica: 20 % cada 5 horas, 50 % por semana.
- Go está pensado «para OpenCode y otros agentes de código» y tiene API directa; «el tráfico se
  monitorea por abuso». Sobre uso desatendido o simultáneo no dice nada [W].
- Zen: pago por pedido, sin suscripción, con 4,6 % + 0,31 USD por cada recarga de crédito [W].
- Modelos gratuitos «por tiempo limitado»; algunos pueden usar los datos para entrenar [W].
- Con modelos de Claude: no hay login directo de Anthropic; su proveedor «Claude Agent» ejecuta el
  Claude Code instalado y logueado en la máquina [W]. Para nosotros no agrega nada sobre lo que ya hay.

### Anthropic, como referencia

Importa porque es la regla que ya nos rige y la vara para comparar [W]:

- El login por OAuth es para «ordinary use of Claude Code and other native Anthropic applications»; no
  se permite que terceros ofrezcan login de Claude.ai ni enruten pedidos con credenciales de un plan.
- «Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude
  Code and the Agent SDK.»
- El Agent SDK y `claude -p` con login de plan consumen los límites del plan (artículo de ayuda del
  30-oct-2026); desde el 7-oct-2026 Max, Ultra y Team incluyen créditos mensuales de API.
- Los términos de consumidor prohíben el acceso «through automated or non-human means» salvo con clave
  de API «or where we otherwise explicitly permit it».

Nuestro uso (el binario de Claude Code sin modificar, con el login del dueño, para una sola persona)
entra en lo que esas páginas describen. Si varios agentes en paralelo son «uso individual ordinario» no
lo dice ninguna; no es una pregunta que este documento pueda cerrar.

## 5. Costo por clave de API

Por millón de tokens: entrada / entrada en caché / salida, en USD [W].

| Proveedor | Modelo | Entrada | Caché | Salida |
|---|---|---|---|---|
| OpenAI | gpt-6.3-astra | 8 | 0,40 | 40 |
| | gpt-6.2-sol | 2 | 0,10 | 10 |
| | gpt-6.1-terra | 1 | 0,05 | 5 |
| | gpt-6-luna | 0,10 | 0,01 | 0,50 |
| | gpt-5.3-codex | 1,75 | 0,175 | 14 |
| Google | gemini-4-carbon | 4 | 0,20 | 20 |
| | gemini-4-neon | 3 | 0,15 | 15 |
| | gemini-4-hydrogen | 1,50 | 0,075 | 7,50 |
| | gemini-3.8-flash | 0,75 (1,50 desde 2027-01-01) | 0,075 | 3,75 (7,50) |
| OpenCode Zen | Claude Opus 5 | 5 | 0,50 | 25 |
| | Claude Sonnet 5.5 | 2 | 0,10 | 10 |
| | Kimi K2.6 | 0,95 | 0,16 | 4 |
| | DeepSeek V4 Pro | 1,74 | 0,145 | 3,48 |
| | GLM 5.3 Flash | 0,15 | 0,03 | 0,50 |

- OpenAI cobra tarifa de contexto largo por encima de 272 mil tokens de entrada (Astra: 16 / 0,80 / 60).
- La documentación de Gemini CLI avisa que «no fue optimizado para Gemini 4 Neon».
- No convierto esto en un costo mensual: depende de cuántos tokens gaste un agente nuestro con otro
  modelo, y eso no se sabe sin medirlo. La Etapa 7 midió que casi todo el volumen de Claude es lectura de
  caché; la columna «Caché» es la que más pesa.

Camino más barato que los términos permiten con claridad, por herramienta:

| Herramienta | Camino | Costo | Principal duda |
|---|---|---|---|
| Codex | Clave de API. Con plan (Plus) es posible técnicamente y está documentado, pero no claramente avalado para planes de consumidor | Por token; o 20 USD/mes con Plus | Si el uso desatendido entra en los términos; límite semanal sin publicar; un `auth.json` por flujo |
| Gemini CLI | Clave de API paga o Vertex | Por token | Si la clave gratuita sigue funcionando |
| OpenCode | Go, o Zen, o claves propias | 10 USD/mes; o por token | Cupo mensual sin publicar; qué cuenta como abuso |

## 6. Fuentes

- Registro de agentes ACP: <https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json>
- Codex: <https://github.com/agentclientprotocol/codex-acp> (README, `docs/authentication.md`,
  `docs/air-extensions.md`, paquete npm 2.16.1).
- Gemini CLI: <https://github.com/google-gemini/gemini-cli> (`docs/cli/acp-mode.md`,
  `packages/cli/src/acp/`, rama `main`).
- OpenCode: <https://github.com/anomalyco/opencode> (`packages/cli/src/acp/`, rama `dev`).

Páginas oficiales de condiciones y precios, leídas el 2026-12-21:

- OpenAI: <https://learn.chatgpt.com/docs/auth>, <https://learn.chatgpt.com/docs/auth/ci-cd-auth>,
  <https://learn.chatgpt.com/docs/pricing>,
  <https://help.openai.com/en/articles/11369540-using-codex-with-your-chatgpt-plan>,
  <https://learn.chatgpt.com/docs/sign-in-with-chatgpt>,
  <https://openai.com/policies/sign-in-with-chatgpt-terms/>, <https://openai.com/policies/terms-of-use/>,
  <https://openai.com/policies/service-terms/>, <https://developers.openai.com/api/docs/pricing>
- Google: <https://geminicli.com/docs/get-started/authentication/>,
  <https://geminicli.com/docs/resources/quota-and-pricing/>,
  <https://geminicli.com/docs/resources/tos-privacy/>,
  <https://developers.googleblog.com/en/an-important-update-transitioning-gemini-cli-to-antigravity-cli/>,
  <https://antigravity.google/pricing>, <https://aistudio.google.com/docs/pricing>
- OpenCode: <https://opencode.ai/docs/acp/>, <https://opencode.ai/docs/providers/>,
  <https://opencode.ai/docs/go/>, <https://opencode.ai/docs/zen/>,
  <https://opencode.ai/docs/troubleshooting/>; secundaria: <https://github.com/anomalyco/opencode/issues/4193>
- Anthropic: <https://code.claude.com/docs/en/legal-and-compliance>,
  <https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan>,
  <https://www.anthropic.com/legal/consumer-terms>

No encontrado: límites semanales en números (Codex, Antigravity), una regla de sesiones simultáneas en
OpenAI u OpenCode, y la ruta oficial de la credencial de Gemini CLI.
