# 8D·T — Viabilidad y diseño técnico: activación por hora, topes, chequeo previo y entrega

Tarea #1402 (historia #1401, épica #863). Solo diseño: no se implementa nada y no se toca producción. Base:
`main` en `ee67f61c` (8B.1-a en producción: perfil con zona horaria, contrato del runner 4).

**No repito** lo ya decidido o investigado: informe §9 y §13; `inv-sincronizacion-proactividad.md` §4–§6
(de acá en más **SP**); `8b1/inv-tecnica.md` §6; `8b1/riesgos.md` §6; `seguimientos-y-compromisos.md`
(de acá en más **SC**: tipos de seguimiento, `label`, `on_met`, 30 esperas abiertas, control «solo a pedido
de la persona»); k63 y k65. Lo cito cuando lo uso.

**Convención.** **[V]** verificado en código (`archivo:línea`, relativo a `backend/src/` salvo que diga
otra cosa). **[M]** medido, con la evidencia. **[P]** propuesta. **[H]** sin verificar o estimado. Cada
opción lleva valor, costo, riesgo y tamaño (**S/M/L**). Ejemplo ficticio: la Manager se llama «Ada», la
persona vive en `America/Argentina/Buenos_Aires`, los proyectos son «A», «B» y «C».

---

## 0. Resumen

1. **Hoy una espera del Manager no se puede ni declarar ni entregar**, por tres cosas y no por una: el
   `INSERT` exige repo (`acp/externalWaits.ts:546`, `:603`), el hook no deja `st wait`
   (`acp-runtime/manager-hook.mjs:34`) y, aunque existiera la fila, **la guarda de entrega exige
   `automation = 'active'`** (`acp/agents.ts:571-572`), que en el espacio personal está fija en `off` por
   trigger (`db.ts:1759-1772`): la entrega saldría `suppressed`. **[V]** Propongo no tocar ese trigger y
   sumar a la guarda una rama propia del espacio personal con el interruptor del perfil (§1.3).
2. **Un resumen recurrente no puede vivir en la cadena de un mensaje de la persona**: cada entrega fuera de
   tarea gasta una ronda de `ACP_MAX_CHAIN` = 40 de su raíz (`acp/agents.ts:1390-1393`). Un resumen diario
   colgado del mensaje que lo pidió se quedaría sin rondas a los 40 días. **[V]** El resumen es un tipo
   aparte (`digest`), sin raíz, que **el backend rearma desde el perfil** y no el modelo (§1.2).
3. **Tope de consumo**: se cuenta en el backend sumando el `usage_json` que ya guarda cada turno del
   Manager (`acp/agents.ts:2158`), por día calendario en la zona del perfil. Al llegar al tope, **solo se
   retienen las activaciones propias** (Pendientes, `manager-token-cap`); un mensaje de la persona nunca se
   bloquea. Propuesta: 6 activaciones y 15 M de tokens procesados por día (§2).
4. **El chequeo previo no ahorra tantos tokens como parece** (≈ 20–40 k por despertar vacío, ≤ 0,25 M/día
   con el tope de 6) **[H]**. Su valor real es otro: el silencio deja de depender de que el modelo «sepa
   callarse» (la falla documentada en ProactiveBench, `shared:1738` §A) y la sesión ni se abre (§3).
5. **Sesión**: conversación fija «Resúmenes» para el resumen; el recordatorio, en la conversación donde se
   pidió (UX P11). Si la sesión del Manager está detenida o pide login, la activación **se retiene con su
   motivo**, no se encola indefinidamente ni arranca nada (§4).
6. **Silencio**: se **posterga la activación**, no solo el aviso. La espera cumplida queda sin entregar y la
   ronda de 60 s la entrega al terminar la franja. No hace falta una cola de push (§5).
7. **`st digest` no hace falta**: el chequeo previo ya sabe qué proyectos tienen novedades y lo escribe en
   el texto de la entrega; el Manager lee solo esos. Con 10 proyectos y 2 con cambios, son 4 llamadas
   (≈ 45 k) contra 12 (≈ 420 k) leyendo todos **[H]** (§6).
8. **Migración**: una, solo `ADD COLUMN` (perfil y `external_waits.label`). **Contrato del runner**: no
   cambia en el corte mínimo (sesión nueva por activación es opcional, S). **Hook**: `st wait at|list|cancel`.
   Cinco PRs a una rama de integración (§7).

---

## 1. Activación por hora

### 1.1 Lo que hay y lo que falla hoy [V]

| Pieza | Dónde | Le sirve tal cual | Lo que falla para el Manager |
|---|---|---|---|
| Lector cada 60 s | `tick` (`acp/externalWaits.ts:2123-2153`), arranca con una ronda al iniciar (`:2107-2114`) | Sí: vence esperas y hace la pasada de entrega en todo proyecto | La lectura de GitHub ya excluye el espacio personal (`p.kind = 'project'`, `:2140`) — bien. Ningún paso cierra una espera «porque llegó la hora» |
| Declarar | `declare` (`:522-610`) | Fila, índice único de abiertas, `existing` | `p.repo IS NOT NULL` en el `INSERT` (`:546`) y `no-repo` (`:603`); solo tipos de GitHub (`WAIT_KINDS`, `:181`) |
| Entregar | `deliverPass` → `deliver` (`:2586-2660`) → `send` con `WAIT_DELIVERY_GUARD` | Deduplicación por `clientId`, reintento, diagnóstico en `refused` | La guarda pide `p.automation = 'active'` (`acp/agents.ts:571-572`). El espacio personal tiene `automation` fija en `off` (`db.ts:1759-1772`). Resultado: `suppressed`, «la automatización del proyecto ya no está activa» (`acp/externalWaits.ts:2703`) |
| Rondas | Toda entrega sin tarea gasta una ronda de su raíz (`acp/agents.ts:1390-1393`; `chainRequests`, `:1965-1970`) | Sí para un recordatorio único | **No para un resumen recurrente** colgado del mismo mensaje de la persona: 40 días y se retiene con `chain-budget` |
| Hook | `ALLOWED` (`acp-runtime/manager-hook.mjs:34`); la suborden de dos palabras solo para `task` y `know` (`:69`) | — | `st wait` no está |
| Tope de abiertas | `MAX_OPEN_WAITS` = 10 (`acp/externalWaits.ts:82`) | — | SC propuso 30 para el Manager |
| Zona horaria | `manager_profile.timezone`, IANA canónico validado con `Intl` (`acp/managerProfile.ts:153-158`, v61) | Sí | Nada la usa todavía para calcular una hora |

### 1.2 Dos tipos, no uno [P]

SP §4.3 proponía una sola espera `at` y que el Manager **volviera a declarar** el resumen al atenderlo. Lo
cambio, por dos hechos verificados:

- Si el turno del resumen falla, se interrumpe o queda retenido, **nadie vuelve a declarar el siguiente**:
  el resumen diario muere en silencio. La recurrencia no puede depender de que el modelo termine bien.
- La cadena: un resumen re-declarado en su propio turno hereda la raíz del mensaje original y gasta sus
  rondas (§1.1).

| Tipo | Qué es | Quién lo crea | `ref` | Raíz (`root_id`) | Conversación |
|---|---|---|---|---|---|
| **`at`** | Recordatorio único («recordame X el viernes») | El Manager por `st wait at`, solo en un turno cuya raíz es un mensaje de la persona (control de SC §1.4) | El instante UTC al minuto, `2026-12-26t12:00z` | El mensaje de la persona | Donde se pidió (UX P11) |
| **`digest`** | El resumen diario o semanal | **El backend**, desde el perfil (§1.4) | `daily` o `weekly`: constante, así el índice único `idx_external_waits_one_open` impide dos abiertos [V: `db.ts`, índice de SP §4.3] | **NULL**: el mensaje entregado es su propia raíz, con sus 40 rondas | «Resúmenes» (§4) |

**Cuándo se cumple** (los dos): una sentencia más en `tick`, junto a `expire()`, por el índice parcial de
abiertas:

```sql
UPDATE external_waits SET state = 'met', outcome = 'success', outcome_at = <now>, closed_at = <now>
WHERE id IN (SELECT id FROM external_waits INDEXED BY idx_external_waits_open WHERE state = 'open')
  AND kind IN ('at', 'digest') AND due_at <= <now> RETURNING *
```

`due_at` no existe: para `at` es `ref`; para `digest` propongo guardarlo en `expires_at` y que `expire()`
excluya estos dos tipos (si no, los cerraría como `timeout`). **Descartado:** usar el vencimiento tal cual
(`expired`/`timeout`) como «llegó la hora»: cero código, pero `timeout` significa «no ocurrió» en todo el
resto (textos, Pendientes, el corte de bucle `looping`, que cuenta resultados no `success`,
`acp/externalWaits.ts:2614`, `:2880`).

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **(a) `at` + `digest` rearmado por el backend** [recomendada] | El resumen no se pierde si un turno falla; sin rondas agotadas | Una función de reconciliación (§1.4) | Bajo | M |
| (b) Solo `at`, re-declarado por el Manager (SP §4.3) | Menos código | Ninguno | El resumen muere al primer turno fallido; rondas a los 40 días | S |

### 1.3 La guarda del espacio personal [P]

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **(a) Rama propia en la guarda** [recomendada]: `p.automation = 'active' OR (p.kind = 'personal' AND <interruptor del perfil encendido>)`, y la misma condición en `refused` para el diagnóstico | El interruptor «Ada puede escribirme primero» es un dato del perfil; `automation_stop` sigue mandando (`acp/agents.ts:573`) | Una condición en dos lugares (guarda y `refused`, que deben decir lo mismo) | Bajo. Un backend anterior a 8D sobre la base migrada no conoce la columna: entrega `suppressed`, que es lo seguro | S |
| (b) Relajar `trg_personal_space_fixed` para que `automation` pueda ser `active` | Reusa el modo existente sin código en la guarda | Reconstruir un trigger de v60 (migración) | **Alto**: v60 lo puso para que ningún código, ni uno viejo, lea GitHub o corra continuaciones ahí (`db.ts:1731-1733`). Un rollback leería el espacio en el `tick` viejo y lo pondría `unreadable/no-repo` | M |

### 1.4 La hora local, los cambios de horario y la recurrencia [P][M]

**El resumen se guarda como hora de pared** (`08:00`, días) en `manager_profile`, no como instante. El
backend calcula el próximo instante UTC con la zona del perfil cada vez que lo arma, así 08:00 sigue siendo
08:00 después de un cambio de horario.

**Reconciliación** (una función, llamada en cada `tick` y al guardar el perfil): si el resumen está
encendido y no hay un `digest` abierto, inserta uno con `expires_at` = próxima ocurrencia; si el perfil
cambió (hora, días, zona o apagado), cancela el abierto (`cancelled-by-owner`) y arma el nuevo. Es
idempotente por el índice único. Después de una caída larga queda **uno** cumplido —se entrega una vez,
«atrasado»— y el siguiente se arma en el futuro: no hay ráfaga de resúmenes atrasados.

**Laboratorio** [M] (`/tmp`, Node v22.23.4, solo `Intl`, sin dependencias): un helper de 20 líneas
«hora de pared en una zona → UTC» probado con:

| Caso | Resultado |
|---|---|
| Buenos Aires, 25-12 08:00 (sin horario de verano) | 11:00Z, vuelve como 08:00 |
| Madrid, 27-03 y 28-03 08:00 (cruza el cambio) | 07:00Z y 06:00Z: las dos vuelven como 08:00 |
| Madrid, 28-03 02:30 (**hueco**: esa hora no existe) | Primera versión: 00:30Z = **01:30**, mal (hacia atrás). Corregida con el desplazamiento de antes del salto: 01:30Z = 03:30 |
| Madrid, 31-10 02:30 y Nueva York, 07-11 01:30 (**hora repetida**) | La primera de las dos (00:30Z, 05:30Z) |

Conclusión: alcanza `Intl`, pero **el hueco sale mal con la versión ingenua**; el helper necesita un test
por caso (hueco, repetida, sin cambio, UTC). Regla propuesta: en un hueco, la hora siguiente válida; en una
repetida, la primera.

**Un recordatorio `at` se guarda como instante** (UTC). Si la persona cambia de zona, el viernes 09:00 queda
en el instante original. Recalcularlo exigiría guardar hora de pared y zona por recordatorio: no lo
propongo (YAGNI) — **[P] decisión menor para la persona**.

**Cómo da la hora el Manager**: `st wait at 2026-12-26T09:00 "llamar al contador"` (sin `Z`, en la zona del
perfil; con `Z`, UTC). El backend responde el instante y su lectura local («viernes 26-12 09:00,
Buenos Aires»); el Manager se lo repite a la persona. El modelo calcula «el viernes»; el backend no
interpreta lenguaje natural. **[H]** Que el Manager sepa la fecha de hoy depende del bloque de contexto; no
lo verifiqué.

### 1.5 Quién declara y dónde se ve [P]

| | Recordatorio `at` | Resumen `digest` |
|---|---|---|
| **La persona, desde la interfaz** | No en el piloto: se pide conversando («Ada, recordame…»). Sí **cancelar** (`POST /waits/:id/cancel`, ya existe, SC §1.4) | **Sí**: Manager › Ajustes, «Resumen: Apagado · Diario HH:MM · Semanal día D HH:MM» (UX §5). Es la única fuente |
| **El Manager, por comando** | **Sí**: `st wait at`, `st wait list`, `st wait cancel` en el hook (§7.3). Solo en un turno que nace de la persona | **No** en el piloto. «Pasá el resumen a las 8» → el Manager contesta con «Cambiar en Ajustes ›». Dejar que el modelo cambie el perfil es una escritura nueva con su superficie; UX §5 dice «también conversando»: **decisión para @architect** |
| **Dónde se ve** | La lista «Compromisos y seguimientos» (UX §6, de @designer) y `st wait list` | Ajustes: «Próximo: mañana 08:00 · Último: hoy 08:00, sin novedades» (sale de la fila del `digest` y del último cerrado) |

---

## 2. Topes fuera del modelo

### 2.1 Qué cuenta hoy y qué no [V]

- Un mensaje de la persona sin tarea: sus rondas (`ACP_MAX_CHAIN` = 40) cuentan **pedidos**, no tokens.
- Con `digest` sin raíz (§1.2), cada resumen es una raíz nueva: **nada acota su consumo**. Es el hueco de
  `riesgos.md` §6.2.
- El consumo de cada turno ya está en la base: `agent_messages.usage_json`, escrito al terminar
  (`acp/agents.ts:2158`), una entrada por prompt con `totalTokens` y los contadores de caché
  (`acp/usage.ts:1-40`). Un turno en curso todavía no cuenta.

### 2.2 Dónde se cuenta [P]

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **(a) Sumar `usage_json` al decidir una entrega** [recomendada]: los mensajes al Manager terminados desde las 00:00 en la zona del perfil | Sin tabla ni contador que mantener en sincronía; cuenta **todo** lo del Manager, también lo que pidió la persona | Una lectura en cada entrega propia (pocas por día) y en Ajustes. Plan: por `idx_agent_messages_inbox (owner_user_id, to_id, state, id)`, recorre las filas del Manager. **[H]** Con un año de uso son ≈ 10 k filas: hay que acotar por `id` (el primer id del día, buscado una vez y guardado en memoria) y comprobar el plan en `acp.sqlite.test.ts` | Bajo | S |
| (b) Contador diario en una tabla (`manager_usage(owner, day, tokens, activations)`) que escribe un trigger al guardar `usage_json` | Lectura O(1) | Tabla nueva y trigger (migración); SQLite no sabe zonas IANA, así que el día sería UTC | El día UTC no coincide con «hoy» de la persona | M |
| (c) Tope por turno (cortar un turno largo) | Acota la peor activación | El adaptador no expone `--max-turns`/`--max-budget-usd` por ACP **[H, sin verificar]**; interrumpir desde el backend deja un `uncertain` que la persona tiene que revisar | Ruido en Pendientes | — **Descartado** en el piloto |

**Qué se cuenta**: tokens **procesados** (entrada + lectura y escritura de caché + salida), la misma medida
de SP §5, para que los números se comparen. **No** es dinero: casi todo es lectura de caché.

**Día calendario en la zona del perfil**, no 24 h móviles como las continuaciones
(`acp/externalWaits.ts:2795-2808`): «hoy llevás 3 de 6» y «se reinicia a las 00:00» se entienden; las 24 h
móviles no. El helper de zona ya hace falta por §1.4. **[P] decisión menor.**

### 2.3 Valores y qué pasa al llegar [P]

| Tope | Valor inicial | Por qué | Al llegar |
|---|---|---|---|
| **Activaciones propias por día** (entregas `at` + `digest` + seguimientos con turno de SC) | **6** (informe §9) | Un resumen + algunos recordatorios | La séptima se retiene en Pendientes con `manager-daily-cap` («Ada llegó a sus 6 activaciones de hoy»). Su push es el de «resultado retenido» que ya existe |
| **Consumo del Manager por día** (todo: lo que pide la persona y lo propio) | **15 M** tokens procesados | Escenario B de SP §5: p50 4–11 M, p90 +3 M. 15 M deja pasar un día cargado y corta uno anómalo (un bucle de re-declaraciones, un resumen que lee todo) | La próxima **activación propia** se retiene con `manager-token-cap` («el consumo de hoy, 15,4 M, pasó el tope: el resumen de las 18:00 no corrió»). **Un mensaje de la persona nunca se retiene**: el tope protege de lo que la persona no pidió en ese momento |

- **El exceso está acotado a un turno**: el tope se mira antes de entregar, y un turno en curso no se
  corta. Peor caso medido de un turno nuevo de 11–30 llamadas: p90 3 M (SP §5).
- **Los dos motivos son valores nuevos en `HELD_REASONS`** (`acp/externalWaits.ts:203-210`): sin
  migración desde v55 (`db.ts:1575`). Retener reusa `hold`, Pendientes y su revisión.
- **Liberar**: «Entregar ahora» desde Pendientes **no** (saltearía el tope que se acaba de cumplir). La
  persona puede subir el tope en Ajustes o escribirle a Ada, que no está bloqueado. El retenido se revisa
  como cualquier otro.
- **Constantes en el código** (`ACP_MANAGER_DAILY_ACTIVATIONS`, `ACP_MANAGER_DAILY_TOKENS`, en `.env.example`)
  para el piloto. Que la persona los cambie en Ajustes es una columna más: **[P] decisión** (valor: control;
  costo: S; riesgo: subirlo sin ver el número).

### 2.4 Cómo lo ve la persona [P]

Manager › Ajustes, una línea de solo lectura bajo «Resumen»: **«Hoy: 2 de 6 activaciones · 3,1 M de 15 M»**.
La misma lectura de §2.2. Cuando algo se retuvo por un tope, la tarjeta de Pendientes nombra cuál y la hora
en que se reinicia. El detalle visual es de @designer.

---

## 3. Chequeo previo sin modelo

### 3.1 Qué mira [P]

En `deliver`, antes de escribir el mensaje de un `digest` (no de un `at`: un recordatorio se entrega
siempre), el backend responde «¿hay algo nuevo desde el marcador?» con **las mismas puertas indexadas que
`st changes`** (`acp/changes.ts:236-275`), sin armar líneas, por cada proyecto de `manager_projects`:

| Señal | Puerta [V] | Cuenta como novedad |
|---|---|---|
| Eventos del tablero | `task_events` con `id > te` del marcador, del proyecto | Sí |
| Registro de GitHub | `external_wait_events` con `id > we` | Sí |
| Archivos compartidos | `shared_files` con `id > sf` | Sí |
| Temas | `conversations.last_activity_at > t` | Sí |
| Conocimiento | `knowledge.updated_at > t` | Sí |
| Pendientes (preguntas, interrumpidos, retenidos) | `pending()` (`:568-586`) | **No por sí solo**: cada uno ya llegó por push sin pasar por el Manager (SP §4.2). Si hay otra novedad, el resumen lo cuenta |
| **Proyecto que se detuvo** | Tareas en `doing`/`review` y ningún evento en N h (`staleLines`, `:516-538`) | **Solo al cruzar el umbral**: último evento entre `(último resumen − N h, ahora − N h]`. Si no, un proyecto detenido despertaría a Ada todos los días por lo mismo |

**Sin novedades en ningún proyecto** → la espera se cierra `suppressed` con la nota «sin novedades desde
<marcador>»: no se escribe mensaje, no se abre la sesión, no hay push, **no cuenta para el tope** de
activaciones y **el marcador no se mueve** (solo lo confirma un turno `done` del Manager, `trg_manager_cursor_confirm`, `db.ts:1842`;
el próximo resumen cubre desde el mismo punto). Ajustes lo muestra («Último: hoy 08:00, sin novedades»).

**Con novedades** → el texto de la entrega nombra los proyectos: «Novedades en A y B. Sin novedades: C.»
(§6). La regla de silencio del protocolo se mantiene para lo que el chequeo no puede juzgar (novedades
triviales): ver §5.3.

### 3.2 Costo [H][M]

| Caso | Sin chequeo | Con chequeo |
|---|---|---|
| **Despertar sin cambios** | 1–2 llamadas con el perfil del Manager: ≈ 7,3 k de contexto por llamada sin conversación (k134, [M]) y ≈ 18,7 k el primer turno con `st changes` (k134, [M]). **≈ 20–40 k** por despertar [H] | **0 tokens**. ≈ 5 consultas por índice × N proyectos: con N = 10, ≈ 50 lecturas puntuales, **[H] < 5 ms** (no lo medí) |
| **Despertar con cambios** (2 de 5 proyectos) | Ver §6: ≈ 45 k–160 k según cuántos proyectos lea | Igual, menos lo que §6 ahorra |
| **Por día**, con el tope de 6 y la mitad vacíos | ≈ 0,1 M | ≈ 0 |

Para el Manager, con contexto de ≈ 7 k por llamada (k83, k134), **el ahorro en tokens es chico** (≈ 0,1 M por
día contra un día B de 4–11 M). Lo que justifica el chequeo:

1. **El silencio es determinista**: no depende de que el modelo no invente urgencia (ProactiveBench, F1 ≈ 66 %,
   `shared:1738` §A). Una activación vacía no escribe nada porque no corre.
2. **No ocupa un slot ni abre la sesión** a las 08:00.
3. **No consume activación**: el tope de 6 queda para lo útil.

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **(a) Chequeo en `deliver` para `digest`** [recomendada] | Lo de arriba | Una función de ≈ 5 consultas, reusa el parseo del marcador de `changes.ts` | Un falso «sin novedades» si falta una fuente: los mismos `te/we/sf/t` que `st changes` lo evitan | S |
| (b) Sin chequeo; el protocolo dice «si no hay nada, respondé `[sin novedades]`» | Nada de backend | — | Paga cada despertar y confía el silencio al modelo | — |

---

## 4. Sesión de la activación

### 4.1 Qué conversación [P]

| | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **(a) «Resúmenes» para `digest`; el recordatorio donde se pidió** [recomendada, UX P11] | El resumen no ensucia la conversación abierta; el recordatorio queda junto a su contexto | Crear «Resúmenes» la primera vez (idempotente, una por persona) y fijarla (UX) | Bajo | S |
| (b) La conversación que estaba abierta | Nada nuevo | — | El resumen aparece en medio de otra charla y arrastra su contexto largo (3–4× más caro, SP §5) | — |

Si la conversación del recordatorio está archivada, la guarda ya lo retiene como `topic-archived`
(`acp/externalWaits.ts:2718-2726`). UX pide mandarlo a «Resúmenes» con el enlace: es un `UPDATE` de
`conversation_id` antes de entregar, como hace `task-deps` con su `context` (`:2829`). **S.**

### 4.2 Contexto liviano [P][V]

- La sesión se abre por conversación: «Resúmenes» se **reanuda** cada día (`acp-runtime/runner.mjs:905-921`).
  Con más de una hora entre turnos la caché venció y el adaptador ya compactó (≈ 54 min, SP §5): cada día es
  casi un arranque en frío sobre el resumen compactado de los días anteriores.
- La continuidad que importa **no** está en la conversación: está en el marcador de `st changes`. Por eso
  conviene una **sesión nueva por activación**:

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **(a) Reanudar «Resúmenes»** [recomendada para el piloto] | Nada que cambiar | El contexto compactado crece algo por día [H: no medido para el Manager] | Repetir lo de días anteriores («stale-context repetition», `shared:1738` §A); el marcador lo acota | — |
| (b) Sesión nueva por activación: campo `freshSession` en el mensaje → el runner no reanuda | Contexto mínimo y sin arrastre | **Contrato del runner 5** (un campo, el runner ya sabe abrir una nueva cuando cambia perfil o época, `runner.mjs:908-912`) | Bajo | S |
| (c) Mandar otra `contextEpoch` solo para «Resúmenes» | Sin contrato nuevo | — | Abusa de un campo que es del agente (`acp/agents.ts:1803-1823`): **descartado** | — |

Propongo (a) en el piloto y medir (V7 de SP §7): si el turno del resumen supera ≈ 2× el de una sesión nueva,
pasar a (b).

### 4.3 Sesión detenida o esperando login [V][P]

Hoy, un mensaje para un agente con la sesión detenida queda `pending` con `runner-down`; con login vencido,
`login-needed` (`acp/agents.ts:1171-1173`, `acp/waitReason.ts:72-73`). La guarda solo rechaza una sesión
`terminated` (`acp/agents.ts:574-575`). Nada arranca la sesión solo.

Para una activación propia eso es malo: el resumen de las 08:00 quedaría en cola hasta que la persona abra
la sesión, correría tarde y, mientras, el de mañana se sumaría.

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **(a) Retener al entregar** si la sesión no está `running` o pide login: `no-recipient` con dos detalles nuevos (`session-stopped`, `login-needed`) | Visible en Pendientes a la hora, no se apila (el `digest` siguiente se arma igual) | Dos condiciones en `deliver` (el login vive en memoria: `authRequired`) | Bajo | S |
| (b) Encolar como hoy | Nada | — | Resúmenes atrasados en fila | — |
| (c) Arrancar la sesión | Siempre corre | Arrancar contenedores desde el lector | Infraestructura y costo que nadie pidió: **descartado** | — |

Además: si el `digest` anterior todavía no terminó (pendiente o corriendo), el nuevo se cierra `suppressed`
(«el resumen anterior todavía no corrió»), como hace la continuación con `busy` (`acp/externalWaits.ts:2845`).

**[H] sin verificar**: si la sesión del Manager en producción tiene `idle_ttl_seconds` y el barrido
(`idleSweeper.ts`) la detiene. Si la detiene todas las noches, (a) retendría todos los resúmenes de la
mañana: es un dato de solo lectura para pedir a operación antes de construir.

---

## 5. Entrega

### 5.1 Conversación sin leer [V]

La respuesta del Manager al pedido `system` queda en su conversación y la pone en negrita para la persona
(`UNREAD_SQL`, `acp/conversations.ts`), como cualquier mensaje. No hace falta nada nuevo.

### 5.2 Push propio [V][P]

`PUSH_KINDS` = `question, uncertain, goal, session, wait` (`pushKinds.ts:13`) y **una clave ausente vale
encendida** (`prefsOf`, `:18-26`). Un tipo nuevo `manager` saldría **encendido** en todos los dispositivos
ya suscriptos: lo contrario de P12 («push del Manager solo para recordatorios por defecto»).

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **(a) Dos tipos: `reminder` (encendido) y `digest` (apagado), con una lista de apagados por defecto en `prefsOf`** [recomendada] | Cumple P12 sin tocar los dispositivos | Una constante y su test | Bajo | S |
| (b) Un tipo `manager` con «solo recordatorios» como preferencia aparte | Un tipo menos en la lista | Preferencias con forma propia | Rompe la regla «un tipo, un interruptor» del diálogo | S |

**Cuándo sale**: cuando termina (`done`) el turno de una entrega `at` o `digest`, con el título «Ada ·
Recordatorio» o «Ada · Resumen» (`8b1/ux-identidad.md`, previsión) y el enlace a la conversación. Los
seguimientos con forma «aviso» de SC §1.3 usan `reminder` (SC D4).

### 5.3 Silencio del modelo [P]

El chequeo previo (§3) filtra lo vacío. Si hay novedades pero ninguna merece aviso, el protocolo le pide
responder exactamente `[sin novedades]`. El backend, al terminar un turno de `digest` con esa respuesta:
**no manda push**. El mensaje queda (es el registro) y la conversación se marca sin leer.

**Descartado por ahora**: que ese mensaje no cuente como sin leer. Sería una columna nueva en los mensajes
(migración) o tocar las marcas de lectura de la persona, que `st changes` promete no tocar (M1,
`acp/changes.ts:29-31`). Con el chequeo previo debería ser raro; el piloto lo cuenta.

### 5.4 Horario de silencio: se posterga la activación [P]

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **(a) Postergar la activación**: `deliver` no entrega `at`/`digest` dentro de la franja; la espera queda `met` sin entregar y la ronda de 60 s la entrega al terminar [recomendada, igual que SC §1.3] | Sin cola nueva: la fila es el buffer. El resumen se escribe con lo de ese momento, no con lo de las 23:00 | Una condición en `deliver` y el helper de zona | Un recordatorio pedido para las 23:30 llega a las 08:00: se avisa **al declararlo** («cae en tu horario de silencio: te llega a las 08:00») | S |
| (b) Correr a la hora y postergar solo el push | El texto está listo al abrir | **Una cola de push nueva**: hoy el push es inmediato y deduplica en memoria (`acp/push.ts:8-9`) | Duplicar un mecanismo | M |

- Ajustes no deja elegir una hora de resumen dentro de la franja (validación del perfil).
- Lo que **no** pasa por Ada (preguntas de agentes, retenidos, interrumpidos) no cambia: el silencio de
  esos push es otra decisión (SP §4.3, «preferencia del dispositivo»), fuera de 8D.
- Valores en `manager_profile` (`quiet_from`, `quiet_to`, hora de pared). Por defecto 22:00–08:00 (UX §5).

---

## 6. Lectura agregada: `st digest` o N llamadas

**Modelo de costo** [H, sobre k134]: cada llamada relee el contexto. Contexto base del Manager ≈ 7,3 k; la
salida de `st overview` ≈ 1 k; la de `st changes` de un proyecto ≈ 5 k (supuesto: un día mediano, muy
por debajo del corte de 100 líneas por sección, `acp/changes.ts:50`). Con *k* proyectos leídos en llamadas
separadas, el total es ≈ Σ (7,3 + salidas acumuladas).

| Proyectos autorizados / con cambios | N llamadas, leyendo **todos** | N llamadas, leyendo **solo los nombrados** por el chequeo (§3) | Un `st digest` (todo en una salida) |
|---|---|---|---|
| 5 / 2 | 7 llamadas ≈ 160 k | 3 llamadas ≈ 40 k | 2 llamadas ≈ 40 k (salida de 25 k) |
| 10 / 2 | 12 llamadas ≈ 420 k | 3 llamadas ≈ 40 k | 2 llamadas ≈ 65 k (salida de 50 k) |
| 10 / 6 | 12 llamadas ≈ 420 k | 7 llamadas ≈ 160 k | 2 llamadas ≈ 45 k (si solo trae los 6) |

**Conclusión**: lo que ahorra no es la agregación sino **no leer los proyectos sin novedades**, y eso ya lo
da el chequeo previo nombrándolos en el texto de la entrega. Con 1–3 proyectos con cambios (lo esperable),
`st digest` no gana nada. Solo gana con muchos proyectos con cambios a la vez.

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **(a) N llamadas a `st changes`, solo los nombrados** [recomendada] | Cero comando nuevo; el marcador por proyecto ya funciona (cada `since=last` deja su `pending_cursor` con el mismo mensaje y v60 los confirma juntos, `db.ts:1847`) | La línea en el texto de la entrega | Bajo | S (es parte de §3) |
| (b) `st digest` | Menos llamadas con muchos proyectos activos | Ruta nueva, corte y truncado de N proyectos en una salida, otra entrada en el hook | Una salida gigante que sí se relee en cada llamada siguiente | M |

Revisar con el piloto: si la mediana de proyectos con cambios por resumen pasa de 5, (b).

---

## 7. Qué obliga a migración, contrato o hook, y el corte en PRs

### 7.1 Migración (una, solo `ADD COLUMN`) [P]

| Tabla | Columna | Para |
|---|---|---|
| `manager_profile` (v61, `db.ts:1665`) | `digest` (`off`/`daily`/`weekly`), `digest_time` (`HH:MM`), `digest_day` (0–6) | §1.4 |
| | `quiet_from`, `quiet_to` (`HH:MM`) | §5.4 |
| | `proactive` (0/1): «Ada puede escribirme primero», el interruptor de §1.3. Apagado = ninguna entrega propia | §1.3 |
| `external_waits` | `label` (SC D2) | §1.2 |

**No** hacen falta: tabla nueva, cambio de trigger ni de CHECK (tipos y motivos viven en el código desde v55).
`on_met` de SC D1 es de los seguimientos y puede entrar en la misma migración si se construyen juntos.

### 7.2 Contrato del runner [P]

**No cambia** en el corte mínimo: la entrega es un mensaje `system` como cualquier espera, y el texto del
protocolo (cómo atender un resumen, `[sin novedades]`) se reenvía solo por el hash (`runner.mjs:160-165`).
**Contrato 5** solo si se elige la sesión nueva por activación (§4.2 b).

### 7.3 Hook del Manager [P]

`ALLOWED` suma `wait at`, `wait list` y `wait cancel` (`acp-runtime/manager-hook.mjs:34`), y la regla de
subórdenes de dos palabras incluye `wait` (`:69`). Ningún otro tipo de espera. El límite real sigue en el
backend: la ruta acepta del Manager solo `at` (y los tipos de SC cuando existan), con el control de raíz
de la persona. Test en `managerHook.test.ts`; la batería del hook (`MANAGER_ADAPTERS`) se vuelve a correr.

### 7.4 Corte en PRs [P]

Rama de integración `integration/e8d`, como 8B. Todo es backend salvo el 5; **el despliegue necesita el GO
de la persona**.

| PR | Qué | Depende de | Tamaño |
|---|---|---|---|
| **1** | Migración v62 (§7.1) + validación del perfil (hora de pared, franja, resumen fuera de la franja) + helper de zona con sus 4 casos (§1.4) | — | S |
| **2** | Recordatorio `at`: `declare` sin repo para el Manager (solo `at`, raíz de la persona, 30 abiertas), cumplimiento en `tick`, guarda del espacio personal (§1.3), silencio (§5.4), tope de activaciones, retención por sesión detenida o login (§4.3), hook y CLI | 1 | M |
| **3** | Resumen `digest`: reconciliación desde el perfil, chequeo previo y texto con los proyectos nombrados (§3, §6), «Resúmenes», `[sin novedades]` | 1, 2 | M |
| **4** | Tope de consumo (§2.2 a) + su lectura para Ajustes + tipos de push `reminder`/`digest` con sus valores por defecto (§5.2) | 2 | S |
| **5** | Frontend: Ajustes (resumen, franja, interruptor, «Hoy: x de 6 · y M de 15 M»), textos de Pendientes para los motivos nuevos, diálogo de notificaciones | 1–4 y la especificación de @designer | M |

Opcional, aparte: contrato 5 con sesión nueva por activación (§4.2 b), S, solo si el piloto lo pide.

### 7.5 Pruebas que la especificación debería pedir [P]

Se suman a las S1–S10 de SC §5, con el mismo laboratorio y oráculo SQL.

| # | Prueba | Pasa si |
|---|---|---|
| T1 | `at` declarado desde un turno que nace de un agente o de una entrega `system` | Rechazado |
| T2 | `digest` diario, 3 días con el backend caído | Al arrancar, uno solo entregado («atrasado») y el siguiente armado en el futuro |
| T3 | Perfil cambia de 08:00 a 09:00 con un `digest` abierto | El de 08:00 cancelado, uno a las 09:00 |
| T4 | `digest` sin novedades en ningún proyecto | `suppressed`, sin mensaje, sin push, sin contar activación, marcador intacto |
| T5 | Proyecto detenido dos días seguidos | Lo menciona el primer resumen que cruza el umbral, no el segundo |
| T6 | Séptima activación del día / consumo sobre el tope | Retenida con `manager-daily-cap` / `manager-token-cap`; un mensaje de la persona pasa igual |
| T7 | Sesión del Manager detenida a la hora del resumen | Retenido con `session-stopped`, sin mensaje en cola |
| T8 | `at` dentro de la franja de silencio | Entregado en la primera ronda después de la franja |
| T9 | Dispositivo suscripto antes de 8D | `reminder` encendido, `digest` apagado |
| T10 | Helper de zona: hueco, hora repetida, sin cambio, UTC | Los valores de §1.4 |

---

## 8. Sin verificar o sin medir

- **Fecha de hoy en el contexto del Manager**: si la tiene para calcular «el viernes» (§1.4).
- **Sesión del Manager y el barrido de inactividad** en producción (§4.3): pedido de solo lectura.
- **Costo real de un resumen** con el perfil del Manager: §3.2 y §6 son estimaciones sobre k134 (Sonnet, sesión
  de laboratorio). Lo mide el piloto (V7, V8 de SP §7).
- **Plan de la suma de consumo** (§2.2 a) con un año de mensajes: comprobarlo en `acp.sqlite.test.ts` al
  construir.
- **Tope por turno** desde el adaptador ACP (§2.2 c): no lo verifiqué.
- **Tiempo del chequeo previo** (§3.2): estimado, no medido.

**Qué corrí**: solo el helper de zona horaria de §1.4 (Node v22.23.4, `Intl`, en `/tmp`, sin datos ni
servicios). El resto es lectura de código en `ee67f61c`.

— `@developer` (Shared Terminal)
