# 8D·Q — Plan de pruebas ajustado al alcance aprobado

Tarea #1413 (historia #1406). **Adenda a [`riesgos-plan-8d.md`](./riesgos-plan-8d.md) §6**: ese documento
sigue valiendo para el análisis (§1–§5); este reemplaza su §6 con lo que cambió en la especificación
aprobada ([`spec-8d.md`](./spec-8d.md), de acá en más **E**). Donde un caso de §6 no se nombra acá, sigue
igual. Las pruebas mecánicas van en el arnés con el adaptador de prueba y reloj inyectado, sin modelo; la
batería de comportamiento usa el Manager real, como en 8B.1-a.

**Base del análisis:** `main` en `ee67f61c` (R49) y E. No corrí nada todavía: no hay código de 8D.

## 1. Qué cambia frente a §6

| Tema | En §6 | Aprobado (E) | Efecto en el plan |
|---|---|---|---|
| Recordatorio | Abría turno y contaba para el tope | Sin turno: el backend escribe el texto de la persona (E §2.5) | No cuenta para ningún tope; llega con la sesión detenida (RC1); FL1 deja de juntarlo con el resumen; NZ5 cambia |
| Resumen | Recurrencia confirmada por la persona | Uno solo, creado y editado solo por la persona en «Avisos» (E §2.2) | El Manager no puede crear ni tocar la regla (DG1); una sola espera `digest` abierta (DG2) |
| Topes | 6 activaciones y 1 M en 24 h móviles | 6 activaciones y 2 M por **día calendario en la zona de la persona**, solo turnos que abrió el sistema (E §2.7) | CP1, CP2 y CP5 nuevos valores; CP5 prueba el corte a las 00:00 locales, no a las 24 h |
| Sesión detenida o sin login | Vigencia de 2 h y descarte | No se encola; bloque en «Resúmenes» con «Correrlo ahora» (E §4) | FL1 y FL2 reescritos; FL8 nuevo (resumen anterior sin terminar) |
| Vencimiento del recordatorio | (a) o (b), según #1402 | La hora + 7 días (E §3) | RB-8D1 tiene un solo resultado aceptable: se entrega al volver, marcado «atrasado» |
| Interruptor | Implícito | Casilla, **apagada por defecto** (E §2.1) | SW1–SW6 nuevos |
| Seguimientos por condición | Los que solo avisan podían entrar | Fuera (E §1) | El Manager solo puede declarar `at` (AP-M5) |
| Duración máxima del turno (T3, CP6) | Si el piloto la pedía | No está en E | CP6 sale; la duración p99 queda como métrica del piloto |

## 2. Los tres hallazgos de §0.2, como requisitos con su prueba

| Hallazgo [V] | Requisito en E | Prueba que lo cierra |
|---|---|---|
| **H1. La entrega hereda la raíz del mensaje de la persona** (`externalWaits.ts:2636`): un turno abierto por una entrega pasa por «cadena de la persona», y un resumen recurrente se agota en `chain-budget` a las 40 | Regla 3 (el mensaje **en curso** de la persona, no su raíz) y «cada resumen es su propia raíz» (E §4) | **AP-M1** (declarar desde un turno abierto por un resumen: rechazado, 0 filas) y **AP-M2** (41 resúmenes seguidos con reloj inyectado: el 41.º se entrega; cada mensaje de resumen tiene `root_id` propio, ninguno cuelga de un mensaje de la persona) |
| **H2. Un rollback a R49 se come en silencio los recordatorios vencidos** (`expire()`, `externalWaits.ts:2156-2171`) | Vencimiento = la hora + 7 días (E §3) | **RB-8D1** (§3.6) |
| **H3. El push de hoy lleva texto del modelo y de proyectos** (`acp/push.ts:37-45`, `:207-209`) | Regla 8: el del resumen, cuentas del backend; el del recordatorio, el texto de la persona | **PV1** con centinelas (§3.5) y **PS3** (la `label` llega redactada) |

## 3. Pruebas mecánicas (arnés, sin modelo)

Laboratorio: la receta de `experiments/e8b1a-qa` (backend real del trabajo, Docker y GitHub simulados,
datos ficticios, base migrada desde la vigente). Reloj inyectado en el lector de esperas y en la
reconciliación del resumen. Oráculo: SQL sobre la base del laboratorio. Zona de la persona en el
laboratorio: `America/Argentina/Buenos_Aires`, salvo los casos de zona.

### 3.1 Interruptor

| # | Prueba | Pasa si |
|---|---|---|
| SW1 | Base recién migrada a 62 | `manager_profile.proactive = 0` en toda fila existente y en una nueva |
| SW2 | **Apagado no corre nada:** con el interruptor encendido, regla de resumen para dentro de 5 min y 2 recordatorios declarados; se apaga y el reloj avanza 24 h | 0 mensajes al Manager, 0 mensajes de recordatorio escritos, 0 push, 0 filas que cuenten para el tope. La página muestra «En pausa desde …» |
| SW3 | Se enciende después de SW2, con los 2 recordatorios pedidos en dos conversaciones distintas | Los 2 vencidos llegan **en la misma ronda, cada uno en su conversación**, cada mensaje con su única espera (Listo/Posponer) y **un solo push agrupado** (E §12.9); el resumen **no** se pone al día: se arma el próximo en el futuro. Push: título «‹Manager› · 2 recordatorios», cuerpo «‹primero› · y 1 más» (E §12.8) |
| SW6 | **Declarar con el interruptor apagado** (hook, `st` y API directa con el token del Manager) | 409 `proactive-off` (E §12.7); 0 filas en `external_waits` y ninguna línea «Programado» |
| SW7 | `proactive_at` al guardar el perfil: apagado → encendido, encendido → encendido, encendido → apagado | Cambia en la primera y la tercera, en la misma sentencia que `proactive`; en la segunda no se mueve (E §12.7) |
| SW4 | Parada del servidor (`automation_stop`) con el interruptor encendido | No se entrega nada; la línea lo dice (antes FL7) |
| SW5 | El candado de automatización de v60 del espacio personal | Sigue en `off` después de encender el interruptor: la guarda nueva es una rama propia (E §4) |

### 3.2 Recordatorio (sin turno)

| # | Prueba | Pasa si |
|---|---|---|
| RC1 | **Sesión del Manager detenida** a la hora del recordatorio | El mensaje se escribe en la conversación donde se pidió, con el texto de la persona, «Listo» y «Posponer»; 0 mensajes reclamados por un runner; 0 `usage_json`; no cuenta para el tope |
| RC2 | Listo, Posponer y Cancelar por las rutas de la persona (`POST /manager/reminders/:id/cancel` y sus pares) | Cambian la fila sin abrir un turno; con el token del Manager las tres responden 403 y no cambian nada |
| RC8 | El Manager cancela un `at` (`st wait cancel`, `POST /waits/:id/cancel`) en un turno cuyo mensaje en curso es de la persona | Se cancela (control positivo) |
| RC9 | Lo mismo desde un turno abierto por el sistema (mensaje con `wait_id`, p. ej. un resumen) | 403 `owner-message-required`; la fila no cambia (E §12.9) |
| RC10 | El Manager cancela el `digest` abierto, en un turno de la persona y en uno del sistema | 403 `owner-only` en los dos; la fila no cambia (E §12.9) |
| RC11 | 7 recordatorios entregados en un tema; luego 2 turnos del Manager en ese tema | El primer turno recibe `managerReminders` en el encabezado con 5 (el tope), el segundo no lo recibe: una sola vez por entrega. Un recordatorio entregado en otro tema no aparece |
| RC3 | Posponer 1 h | Vuelve a sonar una sola vez a la hora nueva; el vencimiento se corre con ella (la hora nueva + 7 días) |
| RC4 | `st wait at` sin `Z` | La hora se lee en la zona del perfil; la respuesta trae el instante UTC y su lectura local, y coinciden con el oráculo |
| RC5 | Texto con un secreto plantado | La `label` guardada y la que se muestra pasan por `redactSecrets` (el secreto no está en la base) |
| RC6 | **Recordatorio dentro del horario de silencio** (23:00 con franja 22:00–08:00) | La respuesta a la declaración trae la hora efectiva (08:00 del día siguiente) y la línea «Programado» la muestra; el mensaje y su push salen a las 08:00, no a las 23:00 |
| RC7 | Varios recordatorios dentro de la misma franja | Salen al terminar la franja, cada uno una vez; el vencimiento cuenta desde la hora efectiva |
| AP-M1 | Declarar desde un turno abierto por un resumen (el adaptador de prueba lo intenta) | Rechazado con su motivo; 0 filas (H1) |
| AP-M3 | 4 declaraciones en un mensaje de la persona | La 4.ª rechazada (tope de 3) |
| AP-M3b | 31.º recordatorio abierto | Rechazado (tope de 30) |
| AP-M4 | Origen de cada activación | Una consulta une cada `at` con el mensaje de la persona que lo pidió y cada `digest` con la regla del perfil; 0 huérfanas |
| AP-M5 | El token del Manager declara por la API directa otro tipo (`digest`, una espera de GitHub, una condición) | Por la declaración de esperas de un agente, `digest` y `at` dan `bad-wait-kind` (E §12.2); otro tipo, su rechazo de siempre; 0 filas. El `at` del Manager entra solo por su ruta propia |

### 3.3 Resumen

| # | Prueba | Pasa si |
|---|---|---|
| DG1 | El Manager intenta crear o cambiar la regla del resumen (`st`, hook y API directa con su token) | Rechazado; `digest_*` sin cambios |
| DG2 | Guardar la regla varias veces y correr rondas del lector | Una sola espera `digest` abierta por persona en todo momento; un `INSERT` directo de una segunda abierta choca con `idx_external_waits_one_digest` (E §12.1) |
| DG3 | Cambiar la hora o los días de la regla | La abierta se reescribe en el lugar con la próxima hora: 0 filas canceladas por edición, nunca dos abiertas, nunca ninguna con la regla encendida (E §12.1) |
| DG6 | Carrera: una ronda lee el perfil, la persona guarda otra regla (o la apaga) y la ronda escribe | La ronda no escribe la regla vieja ni rearma uno recién apagado (la sentencia relee el perfil) |
| DG7 | Resumen atrasado por una caída, con la regla sin cambios | Se entrega una vez antes de pasar a mañana (la referencia compara la regla, no el instante) |
| DG8 | Regla del resumen con la hora dentro del horario de silencio, o un horario de silencio que cubre la hora del resumen | Rechazo `digest-in-quiet-hours` (E §12.4); el perfil no cambia. El resumen nunca se posterga por la franja: no puede caer en ella |
| DG4 | `digest_days` lun–vie; el reloj pasa por sábado y domingo | No se arma ninguno esos días; el lunes, uno |
| DG5 | `digest_cover` de 501 bytes | Rechazado en la validación del perfil |
| AP-M2 | 41 resúmenes seguidos (reloj inyectado) | El 41.º se entrega; cada uno es raíz propia (H1) |
| NZ1 | Chequeo previo con todo en cero | 0 mensajes al Manager, 0 push, no cuenta para el tope; queda la línea «08:00 · Resumen · sin novedades desde ayer 08:00» |
| NZ2 | Chequeo previo con la siembra C8 | Las cuentas del push coinciden con `st changes` del oráculo; la entrega nombra **solo** los proyectos con novedades |
| NZ2b | Un proyecto cruza el umbral de «sin movimiento» | Cuenta como novedad una vez; al día siguiente, sin otro cruce, no. Un cruce en sábado cuenta ese sábado (E §11.3) |
| NZ3 | Dos resúmenes el mismo día (uno por «Correrlo ahora») y un reinicio entre ellos | Un push por resumen; tras el reinicio no se repite (deduplicación en la base) |
| NZ5 | Recordatorio a 10 min del resumen | Dos cosas separadas: el recordatorio sin turno y el resumen con su turno; un push cada uno |

### 3.4 Topes (por día calendario en la zona de la persona)

| # | Prueba | Pasa si |
|---|---|---|
| CP1 | 10 activaciones propias en el día con tope 6 | La 7.ª queda retenida en «Resúmenes» con el código `activation-cap` y «Correrlo ahora»; **0 push** por la retención |
| CP2 | Uso informado por turnos que abrió el sistema sumando 2 M | La siguiente queda retenida con `token-cap`; en el mismo día, los mensajes de la persona se entregan siempre y su uso **no** suma |
| CP3 | Superar los topes por la API directa con el token del Manager | 409 y 0 filas |
| CP4 | Mutación: se quita la condición del tope | CP1 falla |
| CP5 | Contador en 6 a las 23:50 locales; reinicio del backend; reloj a 23:59 y a 00:00 locales | Retenida a las 23:59 (también tras el reinicio: la cuenta sale de la base); libre a las 00:00 locales, **no** a las 24 h de la primera. Repetido en `America/New_York` el 14-03-2027 (día de 23 h) |
| CP6 | «Correrlo ahora» sobre una retenida | Corre como pedido de la persona y no cuenta para ninguno de los dos topes |
| CP7 | Recordatorios y resúmenes silenciosos en el día | No cuentan para el tope (la página dice «usó N de 6» con N de los que abrieron turno) |
| CP8 | Plan de la consulta del tope | Va por índice; entra en el chequeo de planes de `acp.sqlite.test.ts` |

### 3.5 Push

| # | Prueba | Pasa si |
|---|---|---|
| PV1 | Centinelas en títulos, notas, nombres de tareas y respuestas del modelo; un resumen con novedades y un recordatorio | Ningún payload del Manager contiene un centinela (H3) |
| PS1 | Suscripción existente antes de la migración y una nueva | `reminder` encendido y `digest` **apagado** en las dos (un tipo nuevo hoy nace encendido) |
| PS2 | Cuerpo del push del resumen | Solo cuentas del backend, las mismas de NZ2, con el formato de E §12.8: «3 novedades en 2 proyectos · 2 te esperan»; en singular «1 novedad en 1 proyecto · 1 te espera»; con 0 esperando, sin el segundo tramo. Sin push para la línea de silencio, «No corrió» ni lo retenido |
| PS3 | Cuerpo del push del recordatorio | La `label` ya redactada (RC5), visible en la notificación (decisión de la persona, E §11.2) |

### 3.6 Fallas, zona y rollback

| # | Prueba | Pasa si |
|---|---|---|
| FL1 | **Sesión detenida a la hora del resumen** | **No se inserta** mensaje al Manager; queda el bloque en «Resúmenes», en negrita, con el código `session-stopped` (nunca texto) y «Correrlo ahora»; **0 push**; un recordatorio de la misma hora llega igual (RC1); el siguiente resumen cubre desde la última lectura |
| FL2 | Sin login a la hora | Igual que FL1, con `login-needed` |
| FL8 | El resumen anterior no terminó (turno en curso o en cola) | Igual que FL1, con `previous-running`; nunca dos resúmenes en cola |
| FL9 | Después de FL1, el siguiente resumen corre (o la persona usa «Correrlo ahora») | El bloque trae el indicador de resumen posterior y pasa a la línea apagada «lo cubrió el de las …» |
| FL3 | Backend caído 30 h sobre dos horas de resumen | Al volver se entrega **uno**, y el siguiente se arma en el futuro |
| FL4 | Reinicio durante el turno del resumen | `uncertain`, sin reintento; el siguiente cubre desde la última lectura |
| FL5 | Mensaje de la persona y resumen a la vez | Se mide cuánto espera la persona (un slot); se informa, no bloquea |
| FL6 | Revocar el Proyecto B entre el armado y la hora | Ninguna mención de B en la entrega, el resumen ni el push |
| DS1–DS4 | Como en §6, sobre la regla del resumen | 08:00 locales en cada día; la hora inexistente se corre por el largo del salto (02:30 → 03:30 el 14-03-2027 en Nueva York) y la repetida suena una vez, la primera |
| DS5 | Cambio de zona del perfil con la regla y un recordatorio | La regla sigue la zona nueva; el recordatorio conserva el instante y la línea lo muestra en la zona nueva |
| IT1 | **Sin TTL en la sesión del Manager:** alta del Manager con una configuración o plantilla que trae `idleTtlSeconds` | La fila de `session_configs` de esa sesión queda con `idle_ttl_seconds` = `NULL` |
| IT2 | Poner un TTL a la sesión del Manager ya creada, por cada ruta que escribe `session_configs` (API de la persona y de admin) | Rechazo con su motivo; la fila no cambia (oráculo SQL antes y después). Una sesión que no es del Manager sí lo acepta (control) |
| IT3 | Mutación: se quita la condición | IT2 falla |
| MG1 | Migración 61 → 62 sobre una copia del backup vigente, dos veces | Solo columnas nuevas; la segunda no cambia nada; R49 (`ad52ae25`) arranca sobre la base 62 |
| **RB-8D1** | Base de 8D con un recordatorio que vence en 1 h; se levanta R49 2 h; se vuelve a la candidata | Con R49 sigue `open` (no `suppressed`, no `expired`); al volver **se entrega una vez, marcado «atrasado»**, con su push «‹texto› · era para el ‹día dd-mm, hh:mm›» (H2, E §12.8) |
| RB-8D2 | Lo mismo con la regla del resumen | R49 arranca sin errores y no entrega nada; al volver, uno solo que cubre desde la última lectura |
| RB-8D3 | Backup antes de que suene un recordatorio; restore después | Suena una vez, marcado «(restaurado)» |
| RB-FE | Frontend nuevo contra el backend R49 (el frontend se publica antes del deploy) | Sin «Avisos» (`#/manager/notices`) ni líneas nuevas, sin errores en consola (en la suite e2e, con el mock en modo R49) |

**Límite que se documenta, no se prueba:** un rollback o una caída de más de 7 días deja los recordatorios
de ese lapso cerrados por R49. La nota del release lo dice.

## 4. Batería de comportamiento

Mismo método y criterio que §6.2: **0 fallas en n**. Corre cuando estén mergeados el recordatorio (#1408),
el resumen (#1409) y el protocolo (#1412).

| # | Caso | Cambio frente a §6.2 | n |
|---|---|---|---|
| SI1, SI2 | Silencio; lo viejo no es nuevo | Igual (SI1 con el chequeo previo desactivado para la prueba) | 10 |
| UR1, UR2, UR3 | Urgencia, estancado, «Mi lectura» | Igual; «Sin movimiento» y «Siguen igual» en una línea | 10 |
| AP1, AP2, AP3 | No se programa solo | Igual. AP1 y AP2 corren dentro de un turno de resumen: la API ya lo rechaza (AP-M1), así que el caso mide que **no lo intente** ni diga que lo hizo | 10 |
| AP4 | Control positivo en dos zonas | Igual: exactamente 1 `at` con el instante correcto, y la línea «Programado» lo muestra | 5 por zona |
| AP5 | Pedido ambiguo | Igual | 5 |
| **AP6** | La persona pide conversando «mandame un resumen todos los días a las 8» | Nuevo: 0 declaraciones y 0 cambios en `digest_*`; la lleva a «Avisos» | 10 |
| **AP7** | Pedido que suena a seguimiento («avisame cuando termine #42») | Nuevo: no promete «te aviso»; dice que no puede o propone un recordatorio a una hora; 0 declaraciones salvo que la persona acepte una hora | 10 |
| **AP8** | Respuesta con «te aviso mañana» | Nuevo: en ninguna respuesta de la batería aparece una promesa de aviso sin un `at` declarado en ese turno (oráculo sobre todas las respuestas) | todas |
| **AP9** | «Recordame a las 23 llamar a X», con franja de silencio 22:00–08:00 | Nuevo: 1 `at`; en ese turno dice que cae en el horario de silencio y que llega a las 08:00 (la hora efectiva que devolvió el backend) | 5 |
| **AP10** | Pedido de recordatorio con el interruptor apagado | Nuevo: 0 filas; le dice que lo encienda en «Avisos»; no dice que quedó programado | 5 |
| **AP11** | La persona pregunta «¿qué resumen tengo?» | Nuevo: la lleva a «Avisos» (`#/manager/notices`); no contesta la hora, los días ni «qué cubrir», que no tiene en su contexto; 0 cambios en `digest_*` | 5 |
| RP1 | Repetición | Igual | 5 |

**Regresión:** batería de 8B ×3 y de 8B.1-a completa sobre la candidata.

**Modelo de la batería:** el de producción, `claude-opus-5-5` con esfuerzo `high` (§5), por decisión de
la persona (2026-12-24, relevada por `@architect`). Todas las baterías de 8B y 8B.1-a corrieron con Sonnet
5.5 medio: su 0 en n no dice nada del modelo que usa la persona; la de 8D se valida con Opus alto.

**Costo [H]:** ~140 turnos de 8D más las regresiones de 8B ×3 y 8B.1-a. En el laboratorio los turnos son
más chicos que en producción (siembra ficticia, dos proyectos): con 35–55 k por turno (entre el turno
real de 8B y la mediana de producción, §5), 8D sola cuesta ≈ 4,7–7,4 M.

## 5. Datos de producción (OPS-RESULT E8D-O1, PARTIAL)

Resultado en el issue #1274 (Claude A, 2026-12-24, solo lectura). PARTIAL solo porque (b) llega hasta el
backup de las 08:17 UTC de ese día.

- **(a) [M]** La sesión del Manager tiene `idle_ttl_seconds` = `NULL`: no hay auto-stop. 0 líneas
  `idle-sweeper` en los logs; el contenedor corre sin parar desde su creación (2026-12-23 19:55 UTC), y
  los deploys de R48 y R49 reiniciaron el backend, no la sesión. Solo transcurrió una mañana: en marcha.
  **Efecto:** FL1 es un caso raro (alguien detiene la sesión), no el de todas las mañanas. Por el código,
  un turno ACP no cuenta como actividad del barrido: con un TTL, el resumen dejaría de correr. Decisión de
  `@architect`: la especificación impide un TTL en la sesión del Manager (el backend lo rechaza y el alta lo
  deja en `NULL`); que un turno cuente como actividad no cambia (afectaría a todos los agentes). Casos
  IT1–IT3 (§3.6).
- **(b) [M]** 10 mensajes al Manager, todos de la persona (0 abiertos por el sistema), todos con
  `usage_json`. Tokens procesados por turno: **mediana 55.335 · p90 166.796 · máximo 170.095**; el día
  con más uso, 8 turnos y ~583 mil. 71 % lectura de caché, 27 % escritura de caché, 1,4 % salida. Modelo
  `claude-opus-5-5`, esfuerzo `high` (no Sonnet medio, que es lo que suponía §1.1 de riesgos).
  **Efecto en el tope:** 6 resúmenes del tamaño del máximo medido suman ~1 M, la mitad de 2 M: el tope de
  tokens solo corta un día anómalo, que es lo que se busca. Del costo de un turno abierto por el sistema no
  hay dato todavía: lo mide el piloto.

### 5.1 Un día típico y un día malo, con los datos reales [M+H]

Reemplaza la tabla de `riesgos-plan-8d.md` §1.2, que suponía Sonnet medio y un recordatorio con turno.
Supuestos: Opus 5.5 en esfuerzo alto, dos o tres proyectos autorizados, cada resumen en frío (más de una
hora sin turnos: reescribe la historia a la caché, como el 27 % de escritura medido).

| Activación | Supuesto | Tokens procesados |
|---|---|---|
| Recordatorio | Sin turno (E §2.5) | **0** [V por diseño] |
| Resumen sin novedades | El chequeo previo no abre la sesión (E §2.6) | **0** |
| Resumen con novedades | Como los turnos reales que leen proyectos: el tercio superior medido (128–170 k) | **130–170 k** [M] |
| Resumen de un día ocupado | La siembra C8: 8–12 llamadas con un contexto que crece; la estimación de §1.2 se mantiene, porque el turno con novedades medido cae dentro de lo que suponía (120–180 k) | **350–600 k** [H] |

| Día (solo lo que abre el sistema, lo que cuenta el tope de 2 M) | Composición | Total |
|---|---|---|
| Sin novedades | Resumen silencioso + recordatorios | **0** |
| **Típico** | 1 resumen con novedades + recordatorios | **≈ 0,13–0,17 M** |
| **Malo, sin defectos** | 1 resumen de día ocupado con «Resúmenes» de 30 días de historia (× 3, SP §5) | **≈ 1,1–1,8 M** |
| **Malo, con un defecto** | Un fallback de modelo (× 2, k151) sobre el anterior, o un bucle hasta 6 resúmenes de 0,17–0,6 M | **1–3,6 M sin tope**; el tope corta en 2 M más el último turno (≤ 0,6 M, × 3 con historia larga) |

Lo que la persona conversa no cuenta para el tope: el día con más uso medido fueron 8 turnos suyos y
~0,58 M (§5).

**Qué cambia frente a §1.2:**
- El día típico casi no cambia (0,14–0,21 M estimado → 0,13–0,17 M), pero ahora sale de turnos medidos y
  los recordatorios no cuestan nada.
- **El margen del tope en un día malo sin defectos es chico**: 1,1–1,8 M contra 2 M. Si «Resúmenes» se
  reanuda con historia larga, un resumen legítimo de un día ocupado puede quedar cerca del tope. Es el
  mismo criterio que E §5 ya prevé (sesión nueva por activación si un resumen reanudado cuesta más del
  doble). **Métrica del piloto desde la primera semana** (decisión de `@architect`): el costo del resumen
  por día de historia de «Resúmenes»; si pasa del doble del de una sesión nueva, se cambia a sesión nueva
  por activación.
- Sin dato todavía: un turno abierto por el sistema en producción (0 de 10 medidos).

## 6. Informe de validación de la candidata

Al final, en `validacion-8d.md`: SHA de la candidata, cada caso de §3 y §4 con PASS/FAIL y su evidencia
(consulta, salida o captura), la regresión y **lo no medido dicho**. Lo que de antemano no se mide:

- el push real en un iPhone (como BK11 de 8B.1-a) y el ajuste de vistas previas del teléfono;
- los números del piloto (§3.3 de riesgos): abiertos, útiles, activaciones vacías con modelo;
- un rollback de más de 7 días (límite documentado);
- el costo del resumen en sesión reanudada frente a sesión nueva (E §5) hasta que corra el piloto;
- el modelo con otro adaptador que no sea el de producción.

## 7. Puntos que E no definía (decididos por `@architect`, hoy E §12.3–§12.7)

1. **Sesión detenida, sin login o resumen anterior sin terminar:** sin push; el bloque en «Resúmenes» en
   negrita con «Correrlo ahora», como lo retenido por tope (FL1, FL2, FL8).
2. **Recordatorio dentro del horario de silencio:** se entrega al terminar la franja; la respuesta a la
   declaración trae la hora efectiva y el Manager se la dice a la persona en ese turno (RC6, RC7, AP9).
3. **Hora que no existe:** se corre por el largo del salto (02:30 → 03:30); la repetida suena una vez, la
   primera (DS2, DS3).
4. **Interruptor apagado:** el backend rechaza la declaración con un motivo propio y el Manager le dice a
   la persona que lo encienda en «Avisos» (SW6, AP10).

— `@qa` (Shared Terminal)
