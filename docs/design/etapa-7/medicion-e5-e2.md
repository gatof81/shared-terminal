# Etapa 7 · 7I·6 — Medición del protocolo (E-5) y sugerencias de prompt (E-2)

Historia #959 (épica #945). Fichas E-2 y E-5 en #1246 c.7923043650; las reglas que se miden, I-4 e
I-5, en c.7923043006. Este documento fija **hoy** (2026-12-21) cómo se mide E-5, antes de tener los
datos, y deja el resultado de laboratorio de E-2 con la propuesta de configuración.

---

## 1. E-5 — efecto del protocolo de fin de turno (I-4) y de «pedir como aviso» (I-5)

**Pregunta** (de la ficha): ¿I-4 e I-5 bajan las activaciones sin trabajo sin crear tiempos muertos?

### 1.1 Los dos cortes

Las reglas llegan a los agentes con el `PROTOCOL` del runner (`acp-runtime/runner.mjs`) y la skill
`coordinar` (`acp-runtime/skills/`). El backend copia esos archivos al arrancar: **una regla llega a
los agentes con el deploy de backend que la incluye**, no con el merge. Cada sesión recibe el texto
nuevo una vez, como bloque `[st-protocolo]`, en su siguiente mensaje.

| Corte | Qué cambia | Cuándo |
|---|---|---|
| **C1** | I-4: decir en el tablero por qué espera cada tarea (#856, PR #1255) | **Deploy de R45, 2026-12-21 ≈ 17:54Z** (`d0692490`). Ya pasó |
| **C2** | I-5 (pedir como aviso) y el resto de las reglas de #952 (I-3, I-6, I-7, I-12, I-13, O-2, O-8) | **El deploy de backend que incluya el PR de #953.** Todavía sin fecha |

La hora exacta de cada corte se toma, al medir, del `result <id> deploy` de st-ops del pedido
correspondiente; los guiones reciben las ventanas como argumento.

### 1.2 Ventanas

| Ventana | Desde | Hasta | Qué rige |
|---|---|---|---|
| **V0 · línea base** | C1 − 14 días (2026-12-07 ≈ 17:54Z) | C1 | Ninguna de las dos reglas |
| **V1 · solo I-4** | C1 | C2, o C1 + 14 días si C2 llega después | I-4 |
| **V2 · I-4 + I-5** | C2 | C2 + 14 días | I-4, I-5 y las demás reglas de #952 |

- **La línea base es V0 y se calcula el mismo día que las demás**, con la misma copia y los mismos
  guiones. Las cifras de la Etapa 6 y del piloto (7A·2, 7A·8, 7A·13) quedan como referencia, no se
  comparan: salieron de otra copia y de versiones anteriores de los guiones, y la ventana posterior
  al piloto fue de 43 minutos.
- **Fechas de medición:** **M1 = 2027-01-04** (C1 + 14 días) si C2 no ocurrió antes, para medir
  I-4 solo (V0 contra V1). **M2 = C2 + 14 días**. Si C2 llega antes del 2027-01-04, V1 queda más
  corta y se mide todo una sola vez en M2.
- V2 mezcla I-5 con I-6 (no mandar avisos repetidos), que también baja turnos. Por eso cada regla
  se mira con su propia cifra (§1.4) y no con el total de turnos.

### 1.3 Datos y guiones

Los guiones van al repo en `scripts/medicion/` (historia #958, I-2), con las ventanas como argumento
(`nombre=desde,…`). Se corren las versiones del repo en esa fecha, con la corrección de D-6.

| Guion | Fuente | Quién lo corre |
|---|---|---|
| E7-DATOS (`e7datos.mjs`) y rondas (`rondas.mjs`) | Copia nocturna de la base, por OPS-REQUEST a operación (como E7-DATOS v2) | Operación, sobre la copia |
| `activaciones.mjs` | Los transcripts de cada agente, en su propia sesión | Cada uno de los cuatro agentes, una llamada |
| `cont.cjs` | La base: continuaciones de Shared Terminal y su resultado | `@qa`, sobre la salida de E7-DATOS |
| `gaps.cjs` (7A·2) | La base: huecos por agente | `@qa`; si no entra en #958, desde la biblioteca del proyecto (shared:1027) |

Ningún guion saca texto de mensajes ni de transcripts: solo conteos.

### 1.4 Qué se compara (por agente y total, V0 contra V1 y contra V2)

| # | Cifra | Regla | Guion | Normalización |
|---|---|---|---|---|
| 1 | Continuaciones falsas: la tarea estaba esperando y no se dijo | I-4 | `cont.cjs` | Por semana y sobre continuaciones (el piloto: 3 de 4) |
| 2 | Acuses: respuestas que despertaron a quien pidió y no cambiaron lo que hizo | I-5 | `activaciones.mjs` | Sobre respuestas recibidas |
| 3 | Turnos sin trabajo (acuses, relevos, mantenimiento) | I-4 + I-5 | `activaciones.mjs` | Sobre turnos del agente |
| 4 | Pedidos mandados como aviso | I-5 | E7-DATOS | Sobre mensajes entre agentes |
| 5 | Huecos de 2 h o más con una tarea lista, y su causa | tiempos muertos | `gaps.cjs` + cruce con el tablero | Por semana; horas totales |
| 6 | Tokens por mensaje y por clase (aviso, respuesta, trabajo) | contexto | E7-DATOS | Mediana y total por ventana |
| 7 | Cortes por límite de la suscripción | contexto | E7-DATOS (patrón de D-6) | Cantidad por ventana |

**Sin metas porcentuales.** La lectura es la de la ficha:

- **Funciona** si bajan las cifras 1 a 3 **y** la 5 no sube.
- **Si la 5 sube** (más huecos con trabajo listo y sin nadie corriendo), se revisa la regla de la
  ventana que la subió; si la causa es la regla, se revierte.
- Con muestras chicas (la 1 tuvo 4 casos en el piloto), se informan los conteos, no tasas.
- Las cifras 6 y 7 no deciden nada: dan el contexto de carga para que una baja de turnos no se lea
  como mejora si hubo menos trabajo.

### 1.5 Procedimiento en M1 y M2

1. Tomar la hora de C1 (y de C2) de st-ops.
2. OPS-REQUEST a operación: E7-DATOS y rondas con las ventanas V0, V1 (y V2), sobre la copia
   nocturna del día siguiente al fin de la última ventana.
3. Pedir a cada agente que corra `activaciones.mjs` con las mismas ventanas (una llamada cada uno).
4. Correr `cont.cjs` y `gaps.cjs`; clasificar a mano los huecos de 2 h o más contra el tablero.
5. Informe en este documento (§1.6) y en la historia #959.

### 1.6 Resultados

_Pendiente: M1 el 2027-01-04; M2 cuando haya fecha de C2._

---

## 2. E-2 — apagar las sugerencias de prompt

**Pregunta** (de la ficha): ¿`promptSuggestions: false` elimina de verdad la llamada extra, sin cambiar
nada visible?

### 2.1 Método

Sonda `experiments/e7-context/p7-sugerencias.mjs`: el adaptador instalado (`claude-agent-acp`
0.108.0, el mismo que producción) por stdio, sin Docker ni Shared Terminal, con lo mismo que manda
el runner: el `PROTOCOL` como `systemPrompt`, `bypassPermissions`, el cwd del repo y
`_meta.claudeCode.options` con o sin `promptSuggestions: false`. Seis turnos reales (dos de texto y
cuatro con una herramienta: `wc`, `git log`, leer un archivo, `ls`). La llamada extra se ve como la
diferencia entre `_meta.quota.model_usage` (todas las llamadas del CLI) y `usage` (la del turno).

**La sonda tiene que heredar el entorno del proceso**, como el runner le pasa el suyo al adaptador.
Con el entorno mínimo de las sondas de 7A·3 (`HOME`, `PATH`, `LANG`) el CLI no hace la llamada, y la
comparación daría lo mismo con y sin el ajuste.

### 2.2 Resultados (2026-12-21)

| Corrida | Modelo | Turnos | Llamadas extra | Tokens extra por llamada | `model_usage` sobre `usage` | Sugerencias publicadas |
|---|---|---|---|---|---|---|
| con sugerencias ×2 | Haiku 5.5 | 6 | 4 y 4 (turnos 3 a 6) | 51,1–51,6 k | +40,9 % | 2 y 4 |
| sin sugerencias ×2 | Haiku 5.5 | 6 | 0 y 0 | — | +0,3 % | 0 |
| con sugerencias | Opus 5.5 | 6 | 4 (turnos 3 a 6) | 50,3–50,7 k | +41,1 % | 0 |
| sin sugerencias | Opus 5.5 | 6 | 0 | — | +0,3 % | 0 |
| **reanudada**, con sugerencias | Haiku 5.5 | 4 | 3 | 53,7–55,9 k | +42,9 % | 0 |
| **reanudada**, sin sugerencias | Haiku 5.5 | 4 | 0 | — | 0,0 % | 0 |

- **La llamada extra desaparece con el ajuste**, en sesión nueva y en sesión reanudada (el caso de
  casi todos los mensajes del runner).
- **Cada llamada relee el contexto entero desde la caché**: en Opus, +≈ 50 k de lectura de caché,
  +506 de entrada y +57 de salida por turno, con un contexto de ≈ 50 k. En producción el contexto
  es de 100–300 k, así que cada una cuesta eso. El costo que informa el adaptador para las seis
  vueltas en Opus: USD 0,45 con sugerencias, 0,40 sin ellas.
- **El CLI hace la llamada aunque no publique nada:** en Opus y en la reanudada hubo 0 sugerencias
  publicadas y la llamada se hizo igual. Las 861 «recibidas» de 7A·3 cuentan solo las publicadas;
  las llamadas son más.
- La llamada de ≈ 1,4 k de los turnos 1 o 2 aparece en las dos variantes: no es la sugerencia.
- **Nada visible cambia:** las mismas respuestas, `end_turn` en todos los turnos, las mismas
  herramientas y los mismos tipos de actualización salvo el `session_info_update` que lleva la
  sugerencia. Ni el backend, ni el frontend, ni el runner leen `promptSuggestions` (grep sin
  resultados en `backend/src`, `frontend/src` y `acp-runtime`).

### 2.3 Propuesta

Una línea en el runner, en `openSession` (`acp-runtime/runner.mjs:827`), que vale para `session/new`
y para `session/resume`:

```diff
-	const _meta = { claudeCode: { options: { env: sessionEnv } } };
+	const _meta = { claudeCode: { options: { env: sessionEnv, promptSuggestions: false } } };
```

- Llega a los agentes con el siguiente deploy de backend (el runner se copia al arrancar), sin
  recrear sesiones.
- Alternativas que dan lo mismo y se descartan: `CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION=false` en el
  entorno (afecta también a la terminal de la sesión) y `promptSuggestionEnabled: false` en los
  ajustes del usuario (vive en el workspace de cada agente, fuera del repo).
- **Cómo se ve en producción:** después del deploy, `model_usage` menos `usage` por mensaje baja de
  ≈ +8 % a ≈ +2 % (7A·3 §1.5), y los logs `m-*.ndjson` dejan de traer `promptSuggestions`. Se
  agrega como cifra 8 de E-5 si el cambio entra antes de M2.
