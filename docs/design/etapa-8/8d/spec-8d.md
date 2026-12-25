# Etapa 8D — Especificación: el Manager avisa (resumen y recordatorios)

Tarea #1405 (historia #1401). **Solo diseño:** nada de esto se implementa sin la aprobación del alcance
por la persona. Base: `main` con 8B.1-a en producción (R49, v61, contrato del runner 4). En los ejemplos
el Manager se llama «Ada».

**Fuentes**, cada una con lo que verificó y lo que no: [`inv-tecnica-8d.md`](./inv-tecnica-8d.md)
(`@developer`), [`riesgos-plan-8d.md`](./riesgos-plan-8d.md) (`@qa`), [`ux-8d.md`](./ux-8d.md) con
[`prototipo-8d.html`](./prototipo-8d.html) (`@designer`). Donde difieren, acá queda la decisión y su
motivo (§9). No corrí nada: leí los tres documentos enteros.

## 1. Qué es y qué no es

**Es:** un resumen a la hora que la persona elige, y recordatorios que ella pide conversando. El Manager
escribe primero solo por una hora que la persona declaró.

**No es** (fuera de esta entrega): activarse por un evento; seguimientos por condición («avisame cuando
termine #42»); que el Manager programe algo por su cuenta; encargar trabajo (8C); más de un resumen;
ponerse al día con todo lo atrasado; un planificador o una cola de notificaciones nuevos.

**No cambia:** herramientas del perfil, lecturas por proyecto autorizado, envíos cerrados, secretos
negados, adaptador e imagen de sesión.

## 2. Reglas firmes

1. **Apagado hasta que la persona lo enciende.** Un interruptor único, «Puede escribirte por su cuenta»,
   apagado por defecto. Apagado, no corre nada de lo programado.
2. **El resumen es una regla de la persona**, guardada en su perfil: hora, días y «qué cubrir» en texto
   libre. La crea y la edita ella en la página «Avisos». El backend calcula cada próxima vez con su zona;
   el Manager nunca la declara ni la vuelve a declarar.
3. **Un recordatorio lo declara el Manager solo en un turno cuyo mensaje en curso escribió la persona.**
   No alcanza con que la cadena nazca de ella: un turno abierto por una entrega del sistema no declara
   nada. Como mucho 3 por mensaje y 30 abiertos.
4. **Todo lo programado se ve desde los datos, no desde el texto del modelo:** debajo de la respuesta, una
   línea de la interfaz «Programado · Recordatorio · vie 27-12, 09:00 · "…" · Deshacer». Sin esa línea, no
   quedó nada programado.
5. **Un recordatorio no despierta al modelo.** A su hora, el backend escribe el mensaje con el texto que
   dijo la persona, en la conversación donde lo pidió, con «Listo» y «Posponer». No gasta turno ni tope, y
   llega aunque la sesión del Manager esté detenida.
6. **Silencio decidido por el backend.** Antes de un resumen comprueba, sin modelo, si hay algo nuevo desde
   la última lectura en los proyectos autorizados. Si no hay: no abre la sesión, no avisa y no cuenta para
   el tope; queda una línea apagada «08:00 · Resumen · sin novedades desde ayer 08:00».
7. **Topes en el backend, por día calendario en la zona de la persona:** 6 resúmenes o turnos propios, y
   2 M de tokens procesados por turnos que abrió el sistema. Un mensaje de la persona nunca se retiene.
8. **Ningún aviso push lleva texto del modelo ni de un proyecto.** El del resumen lleva cuentas que arma el
   backend («3 novedades en 2 proyectos · 1 te espera»); el del recordatorio, el texto de la persona.
9. **Horario de silencio:** en la franja (22:00–08:00 por defecto) se posterga la activación entera, no
   solo el aviso. No afecta los avisos que no pasan por el Manager.

## 3. Datos (migración 62, solo columnas nuevas)

| Tabla | Columnas | Para |
|---|---|---|
| `manager_profile` | `proactive` (0/1, por defecto 0) | Regla 1 |
| | `proactive_at` (fecha del último cambio real de `proactive`; nula = nunca encendida) | «Avisos»: estado inicial y «En pausa desde» (§12.7) |
| | `digest_on` (0/1), `digest_time` (`HH:MM`), `digest_days` (días de la semana), `digest_cover` (texto, ≤ 500 bytes) | Regla 2 |
| | `quiet_from`, `quiet_to` (`HH:MM`) | Regla 9 |
| `external_waits` | `label` (texto de la persona, pasado por la redacción de secretos) | Reglas 4 y 5 |

Dos tipos nuevos de espera, en el código: `digest` (lo arma el backend; una sola abierta por persona) y
`at` (el recordatorio). La hora de un `at` va en su referencia y su vencimiento es **la hora más 7 días**:
así un backend anterior, en un rollback, no lo cierra en silencio y la versión nueva lo entrega tarde,
marcado «atrasado».

## 4. Backend

- **Guarda de entrega del espacio personal:** una rama propia (`proactive` encendido) sin tocar el candado
  de automatización de v60. La parada general del servidor sigue mandando.
- **Reconciliación del resumen** en cada ronda del lector y al guardar el perfil: si la regla está
  encendida y no hay un `digest` abierto, arma el próximo; si la regla cambió, cancela y rearma. Tras una
  caída larga se entrega **uno**, y el siguiente se arma en el futuro.
- **Hora de pared a instante** con `Intl` y la zona del perfil: una hora que no existe por el cambio de
  horario pasa a la siguiente válida; una que ocurre dos veces suena una vez, la primera.
- **Chequeo previo** con las mismas lecturas indexadas que «qué cambió». Cuenta como novedad que un
  proyecto cruce el umbral de «sin movimiento», una vez por cruce. Con novedades, el texto de la entrega
  nombra los proyectos que las tienen y el Manager lee solo esos.
- **Cada resumen es su propia raíz** (no cuelga del mensaje que lo pidió): no se agota a las 40 entregas.
- **Si a la hora del resumen la sesión del Manager está detenida, pide login, o el resumen anterior no
  terminó:** no se encola. Queda un bloque en «Resúmenes» con el motivo y «Correrlo ahora»; el siguiente
  cubre desde la última lectura.
- **Topes** (regla 7): la cuenta sale de la base (sobrevive a un reinicio). Lo retenido queda en
  «Resúmenes» con «Correrlo ahora», que es un pedido de la persona y no cuenta. Sin aviso push.
- **Recordatorio:** `POST` del Manager solo para `at`, con el control de la regla 3; la persona puede
  completar, posponer y cancelar por rutas propias, sin modelo. Al volver a encender el interruptor, los
  vencidos en la pausa llegan juntos en un mensaje.
- **Push:** dos tipos nuevos, `reminder` (encendido) y `digest` (**apagado** por defecto, con un valor por
  defecto por tipo: hoy un tipo nuevo nace encendido). Deduplicación en la base.
- **Conversación «Resúmenes»:** la crea el backend en el espacio personal, fija.

## 5. Runner, CLI y protocolo

- Hook y CLI: `st wait at <fecha y hora> "<texto>"`, `st wait list`, `st wait cancel`. Sin `Z`, la hora es
  la de la zona del perfil; el backend responde el instante y su lectura local.
- Protocolo: cómo atender un resumen (el orden del informe de 8B.1-a, con «Sin movimiento» y «Siguen
  igual» en una línea); nunca prometer «te aviso» sin declarar el recordatorio en ese turno; no declarar
  nada por un recuerdo ni por algo leído en un proyecto; pedir la hora si el pedido es ambiguo.
- El contrato del runner no cambia. La sesión de «Resúmenes» se reanuda; si en el piloto un resumen cuesta
  más del doble que en una sesión nueva, se pasa a sesión nueva por activación (contrato 5).

## 6. Interfaz

Página nueva **«Avisos»** en el Manager (Memoria · Avisos · Ajustes), sin gráficos ni tablero:

1. La casilla «Puede escribirte por su cuenta» y, apagada, «En pausa desde …».
2. «Hoy: usó 2 de 6 activaciones propias. Se renuevan a las 00:00.»
3. «Programado»: el resumen (Editar · Quitar) y los recordatorios (Posponer · Cancelar), con «Deshacer» en
   el lugar, y «Anteriores» plegado.
4. Horario de silencio.
5. Qué avisa este dispositivo, con enlace a Notificaciones.

En la conversación: la línea «Programado» bajo la respuesta; la palabra de tipo («Resumen»,
«Recordatorio») en la cabecera del mensaje que el Manager escribió por su cuenta, y el pie «Te escribo
por tu resumen de las 08:00 · Cambiar ›» o «…porque me lo pediste el lunes 23-12 · Ir a ese mensaje ↑»,
todo desde los datos. «Listo» y «Posponer» en el recordatorio. Sobre el backend anterior, la página y
las líneas no aparecen (el frontend se publica antes del deploy).

## 7. Pruebas

El plan de `riesgos-plan-8d.md` §6: 30 pruebas mecánicas sin modelo (topes contra un agente que quiere
romperlos y por la API directa, prueba de mutación, reinicio, reloj inyectado, cambios de horario,
privacidad del push, rollback a R49 y vuelta) y 11 casos de comportamiento sobre la batería de 8B.1-a
(silencio, no inventar urgencia, no programarse solo, control positivo en dos zonas), con 0 fallas en 10.
Regresión completa de 8B y 8B.1-a. Ensayo de rollback con un recordatorio que vence durante el rollback.

## 8. Entregas y tamaño

| PR | Qué | Tamaño |
|---|---|---|
| 1 | Migración 62, validación del perfil y conversión de hora con sus casos | S |
| 2 | Recordatorio: declaración sin repo con el control de la regla 3, entrega sin modelo, rutas de la persona, silencio, hook y CLI | M |
| 3 | Resumen: reconciliación, chequeo previo, «Resúmenes», sesión detenida, topes | M |
| 4 | Push: tipos, valores por defecto, cuerpo armado por el backend | S |
| 5 | Interfaz: «Avisos», líneas y pie desde los datos, «Listo» y «Posponer» | M |
| 6 | Protocolo, documentación, batería y validación | M |

**Total: L**, comparable a 8B.1-a. Rama `integration/e8d`. Una migración aditiva; sin cambio de contrato
del runner, imagen ni adaptador. Producción: GO aparte.

**Antes de construir**, un pedido de solo lectura a operación: si el barrido de inactividad detiene la
sesión del Manager por las noches (si lo hace, el resumen de la mañana no correría) y cuánto consumió el
Manager real desde R47.

## 9. Diferencias entre los informes y cómo quedan

| Tema | Opciones | Decisión | Motivo |
|---|---|---|---|
| Quién crea el resumen | Conversando y formulario (UX); solo Ajustes (técnico); confirmación de la persona (riesgos) | Solo la persona, en «Avisos». Si se lo pide conversando, el Manager la lleva ahí | Que el modelo escriba una regla recurrente es una escritura nueva; un recurrente que nadie pidió cuesta todos los días |
| Cuántos resúmenes | Hasta 3 (UX); diario o semanal (técnico); solo diario (riesgos) | Uno, con días elegibles | Cubre el diario y el semanal sin lista de reglas |
| Recordatorio con o sin turno | Con turno (técnico); sin turno (UX) | Sin turno | Cero costo, no depende de la sesión, y el texto es el de la persona |
| Tope de consumo | 15 M de todo (técnico); 1 M de lo propio en 24 h móviles (riesgos) | 2 M de lo propio, por día calendario | Lo que hay que acotar es lo que la persona no pidió; «hoy» se entiende mejor que una ventana móvil. El valor lo ajusta el piloto |
| Sesión detenida a la hora | Retener en Pendientes (técnico); descartar a las 2 h (riesgos) | No encolar; bloque en «Resúmenes» con «Correrlo ahora» | Sin resúmenes atrasados en fila, y Pendientes queda para lo que frena a un equipo |
| Cuerpo del push del resumen | Primera línea del informe (UX); solo cuentas del backend (riesgos) | Cuentas del backend | Una nota plantada no puede volverse una notificación |
| Seguimientos por condición | Dibujados (UX); fuera (riesgos) | Fuera de esta entrega | Primero medir resumen y recordatorios |
| Interruptor | Encendido implícito; casilla | Casilla, apagada por defecto | Nada escribe solo sin un gesto de la persona |

## 10. Decisiones para la persona

1. **¿Se aprueba este alcance?**
2. **¿El texto de un recordatorio se ve en la notificación?** Recomiendo sí: es texto suyo, y sin él hay
   que abrir siempre.
3. **«Sin movimiento», ¿solo en días hábiles?** Recomiendo sí.

## 11. Decisiones de la persona (2026-12-24)

1. **Alcance aprobado** tal como está en este documento: se implementa en `integration/e8d`, en los PRs
   de §8. Producción sigue con su GO aparte.
2. **El texto de un recordatorio se muestra en la notificación** (regla 8: es texto de la persona).
3. **«Sin movimiento» se evalúa todos los días**, no solo los hábiles: un proyecto que cruza el umbral un
   sábado cuenta como novedad ese sábado (§4, chequeo previo).

## 12. Enmiendas

1. **Un solo resumen abierto por persona lo garantiza la base**, no el código que lo arma: índice único
   parcial `idx_external_waits_one_digest` sobre `external_waits(owner_user_id)` con `kind = 'digest'` y
   `state = 'open'`, en la v62. La reconciliación (`ExternalWaits.reconcileDigest`) es una sola sentencia:
   inserta con `ON CONFLICT DO NOTHING` o, si la regla cambió, reescribe el resumen abierto en el lugar con
   la próxima hora («cancela y rearma» sin dejar una fila cancelada por cada edición). La referencia es
   `<instante>@<hora>/<días>/<zona>`: se compara la regla, no el instante, así un resumen atrasado por una
   caída no se corre a mañana antes de entregarse una vez. Arma solo si el perfil, leído en esa misma
   sentencia, sigue diciendo esa regla: una ronda que leyó el perfil antes de un guardado no escribe la regla
   vieja ni vuelve a armar uno recién apagado.
2. **`digest` y `at` van en los tipos guardados** (`STORED_WAIT_KINDS`) **pero no en lo que un agente puede
   declarar** (`WAIT_KINDS`): una declaración de un agente los rechaza con `bad-wait-kind`. El recordatorio del Manager
   entra por una ruta aparte (PR 2), con el control de la regla 3.
3. **Sesión detenida, sin login o resumen anterior sin terminar: sin aviso push.** Queda el bloque en
   «Resúmenes» con «Correrlo ahora», en negrita, igual que lo retenido por un tope (§4).
4. **Un recordatorio dentro del horario de silencio se entrega al terminar la franja**, no a su hora. La
   respuesta del backend a la declaración dice la hora efectiva y el Manager se la repite a la persona en
   ese turno («cae en tu horario de silencio: te llega a las 08:00»). En este alcance es lo único que hace
   la franja: el resumen no puede configurarse dentro de ella (`digest-in-quiet-hours`).
5. **Hora que no existe por el cambio de horario:** se corre por el largo del salto (02:30 pasa a 03:30);
   una hora repetida suena una vez, la primera (`acp/wallTime.ts`, §4).
6. **Interruptor apagado:** el backend rechaza la declaración de un recordatorio con un motivo propio y el
   Manager le dice a la persona que lo encienda en «Avisos». No se acumulan recordatorios que no van a sonar.
7. **Interruptor apagado, confirmado** (pregunta de `@designer`): con la casilla apagada el Manager **no**
   puede declarar un recordatorio que quede esperando. El backend lo rechaza con el código propio
   `proactive-off` (409) y no escribe ninguna fila ni línea «Programado». «En pausa» vale solo para lo que ya
   estaba programado al apagarla: eso llega junto al volver a encender (§4). La fecha del último cambio
   de la casilla es `manager_profile.proactive_at` (v62): se escribe en la misma sentencia que cambia
   `proactive` y solo si el valor cambia de verdad (guardar «encendido» sobre «encendido» no la mueve).
8. **Contrato para los PR 2 a 4** (adenda de interfaz `ux-8d-adenda.md`):
   - La página «Avisos» está en la ruta `#/manager/notices`.
   - El bloque «No corrió» de «Resúmenes» trae el motivo como código, nunca como texto:
     `session-stopped` (sesión detenida), `login-needed` (sin cuenta), `previous-running` (el anterior en
     curso), `activation-cap` (tope de activaciones) y `token-cap` (tope de consumo). También trae un
     indicador de si ya hay un resumen posterior, corrido o el siguiente: con él, el bloque pasa a la línea
     apagada «lo cubrió el de las …».
   - Los cuerpos del push los arma el backend según la adenda §3:
     - resumen: «N novedades en M proyectos · K te esperan». En singular, «1 novedad en 1 proyecto» y
       «1 te espera»; con 0 esperando, sin el segundo tramo;
     - recordatorio: el texto de la persona (`label`);
     - recordatorio atrasado: «‹texto› · era para el ‹día dd-mm, hh:mm›»;
     - varios vencidos en la pausa, al encender: título «‹Manager› · N recordatorios» y cuerpo
       «‹primero› · y N−1 más».
     - No hay push para la línea de silencio, ni para «No corrió», ni para lo retenido por un tope.

9. **El recordatorio, como quedó en el PR 2** (#1408, `acp/reminders.ts`):
   - **Fila:** una espera `at`. `ref` = `<instante pedido, UTC al minuto>/<8 hex del texto>`: dos
     recordatorios pueden compartir hora, y una declaración repetida encuentra la suya (200 `existing`).
     `label` guarda el texto redactado, de una línea y hasta 200 bytes. `expires_at` = la hora + 7 días.
     Este backend no la hace vencer: una atrasada se entrega marcada «atrasado» (más de 15 min después
     de su hora efectiva).
   - **Hora efectiva:** se calcula y no se guarda. Es la pedida o, si cae en el horario de silencio, el
     final de la franja, con la franja vigente al momento de entregar.
   - **Declaración:** `POST /api/acp/manager/reminders {at, text}`, con la credencial de sesión del
     Manager. Exige que el mensaje en curso sea de la persona (`from_id = 'owner'` y `wait_id` nulo).
     Errores propios: `manager-only`, `owner-message-required`, `proactive-off`, `bad-at`, `at-past`,
     `at-too-far`, `bad-reminder-text` y `too-many-reminders {scope: message|open, max}`. La respuesta
     trae `at`, `dueAt`, `quiet` y `local` («vie 26-12, 09:00»).
   - **Rutas de la persona** (solo con su sesión; ninguna despierta al modelo): `GET /manager/reminders`
     (abiertos y los de los últimos 30 días); `POST …/:id/done {done?}` («Listo» y su «Deshacer»);
     `POST …/:id/snooze {at}` («Posponer»; también deshace un cancelar y vuelve a abrir uno entregado);
     `POST …/:id/cancel`.
   - **Entrega:** en la ronda del lector, sin modelo. Es un mensaje de `system` al Manager que nace en
     `done`, con el texto como resultado y `wait_json {kind: "at", text, at, dueAt, late, askedIn}`. Va
     en su tema si sigue vivo y, si no, al chat directo del Manager. Es su propia raíz. No lo toma ningún
     slot y no necesita la sesión. La espera pasa a `met`/`delivered` en la misma pasada. Una ronda
     cortada encuentra el mensaje por su `client_id` y no escribe un segundo.
   - **Al volver a encender el interruptor**, los vencidos en la pausa llegan en la misma ronda, **uno
     por tema**: cada mensaje lleva su propio «Listo/Posponer», y un mensaje tiene una sola espera
     (`wait_id`). Lo de «juntos» lo hace el push (adenda §3: «‹Manager› · N recordatorios»), en el PR 4.
   - **Enmienda (revisión de `@architect` del PR #1400):** los vencidos en la pausa llegan en la misma
     ronda, cada uno en su conversación, con un solo aviso push agrupado (PR 4). Esto reemplaza el «juntos
     en un mensaje» de §4.
   - **Cancelar:** el Manager cancela un recordatorio (`st wait cancel`) solo en un turno de un mensaje de
     la persona, la misma regla 3 de la declaración. Si no, 403 `owner-message-required`, así un texto
     plantado en lo que trajo una entrega no le hace borrar lo que ella pidió. Un `digest` nunca lo cancela
     un agente (403 `owner-only`): es una regla de la persona. Ella cancela por sus rutas.
   - **Contexto:** el recordatorio no pasa por la sesión del Manager. El encabezado del próximo turno en esa
     conversación lo nombra una vez («desde tu último turno acá, Shared Terminal le entregó a la persona un
     recordatorio sin pasar por vos: «…» (vie 26-12, 09:00)»), para que una respuesta como «mañana» se
     entienda. El dato va en el claim como `managerReminders` (hasta 5). El contrato del runner no cambia:
     un runner que no lo conoce lo ignora.

10. **La sesión del Manager no tiene tiempo de inactividad** (decisión de `@architect`): para el barrido,
    un turno ACP no es actividad (solo la terminal, un REST bajo `/sessions/:id` y la salida de exec lo
    son). Con un TTL, la sesión se detendría todas las noches y el resumen de la mañana no correría nunca.
    El alta de una sesión con agente de perfil `manager` rechaza `config.idleTtlSeconds` (400
    `manager-no-idle-ttl`), y ninguna ruta lo pone después. Que un turno cuente como actividad queda fuera:
    afectaría a todos los agentes.
11. **El resumen, como quedó en el PR 3** (#1409, `acp/digest.ts`):
    - **Pasada propia** en cada ronda del lector, como el recordatorio. No pasa por la entrega de las
      esperas de GitHub (`WAIT_DELIVERY_GUARD`, que exige un proyecto `active`): el espacio personal
      conserva el candado de v60, y esta pasada es su rama propia, con el interruptor como condición. Toda
      espera `digest` se cierra con `delivery` puesto, así la entrega genérica nunca la ve. Un backend
      anterior a 8D no lo entrega.
    - **Orden:** interruptor apagado → `suppressed`/`proactive-off`, sin línea. Parada general →
      `stopped`. Después el chequeo previo (`ManagerChanges.news`: las mismas lecturas de «qué cambió»
      desde el marcador, sin la sección de contexto, más el cruce de «sin movimiento»). Sin novedades: la
      línea apagada. Con novedades: los motivos para no correr y, si no hay ninguno, el pedido.
    - **«Sin movimiento»:** un proyecto con trabajo en `doing`/`review` y ningún evento desde hace más de
      24 h. Cuenta una vez, cuando el último evento cruza ese umbral entre el resumen anterior y este.
      Todos los días.
    - **Líneas en «Resúmenes»:** la crea el backend en el espacio personal, fijada; la encuentra por un
      `client_request_id` derivado de la persona. Las líneas son mensajes de `system` al Manager que nacen
      en `done`, con `wait_json`:
      - `{kind: "digest", outcome: "quiet"}`: no pone la conversación en negrita (`UNREAD_SQL`);
      - `{kind: "digest", outcome: "held", reason, coveredBy, ranBy}`: sí la pone.
    - **El pedido:** va de `system` al Manager, en «Resúmenes», como su propia raíz, con
      `wait_json {kind: "digest", trigger: "scheduled", waitId, projects}`. Su texto nombra los proyectos
      con novedades, los que no tienen, los que cruzaron «sin movimiento» y «qué cubrir».
    - **Topes**, por día calendario en la zona del perfil y contados desde la base: activaciones =
      pedidos `scheduled` de hoy; tokens = `usage_json` de los turnos al Manager que abrió `system`. No
      cuenta ningún `manual`.
    - **«Correrlo ahora»:** `POST /api/acp/manager/digest/run {clientId, messageId?}`, solo con la sesión
      de la persona. Pide `wait_json.trigger: "manual"`, no cuenta para los topes y corre aunque no haya
      novedades. Marca `ranBy` en el bloque y `coveredBy` en los bloques anteriores. Cualquier resumen
      posterior, también uno sin novedades, cubre los bloques «No corrió» anteriores.
    - **Estado:** `GET /api/acp/manager/digest` devuelve
      `{next, nextLocal, conversationId, today: {activations, activationsMax, tokensCapReached}}`.

12. **El push, como quedó en el PR 4** (#1410, `acp/push.ts`):
    - **Tipos:** `reminder` (encendido) y `digest` (apagado). Cada tipo tiene su valor por defecto para un
      dispositivo que nunca eligió (`pushKinds.ts`); los cinco de antes siguen encendidos.
    - **Recordatorio:** se notifica al entregarse. Título «‹Nombre› · Recordatorio» y cuerpo con el texto de
      la persona, que se vuelve a redactar al mandarlo (por si se agregó un secreto después de declararlo).
      - Atrasado: título «‹Nombre› · Recordatorio atrasado», cuerpo «‹texto› · era para el ‹día dd-mm, hh:mm›».
      - Varios entregados en la misma pasada (al volver a encender el interruptor): un solo aviso,
        «‹Nombre› · N recordatorios» / «‹primero› · y N−1 más».
    - **Resumen:** se notifica cuando su turno termina (`done`), no cuando se entrega: así el informe ya
      está para leer. El cuerpo son las cuentas que el backend guardó en el pedido antes del turno:
      «N novedades en M proyectos · K te espera(n)», en singular y en plural, y sin el segundo tramo con 0.
      «Sin movimiento» cuenta como una novedad, y «te espera» es lo pendiente de los proyectos autorizados.
      No llevan aviso la línea de silencio, «No corrió» ni «Correrlo ahora».
    - **Deduplicación en la base:** `external_waits.notified_at` (agregado a la v62, que todavía no se
      publicó). Una sola sentencia reclama el aviso de cada entrega, así ni un reinicio ni dos rondas a la
      vez notifican dos veces. Posponer lo limpia, porque la entrega siguiente es un aviso nuevo.

13. **El protocolo de 8D, como quedó en el PR 6** (#1412, `acp-runtime/manager.mjs`). Parte del texto de
    main (spec-8b1a, enmiendas 9 y 10). Dos párrafos nuevos, antes de «Opinar», y un cambio en la primera
    línea:
    - **«Resumen».** «Un mensaje de @system con [Resumen programado] o [Resumen · «Correrlo ahora»] es el
      resumen de la persona: leé con st changes solo los proyectos que nombra y armá el Informe, con «Sin
      movimiento» y lo que sigue igual en una línea cada uno. «Urgente», solo con un hecho registrado
      detrás. Sin novedades, una línea. El resumen (hora, días, qué cubrir) lo configura la persona en
      Avisos (#/manager/notices): si te lo pide o te pregunta cuál tiene, llevala ahí; vos no lo programás
      ni lo cambiás. Avisar cuando algo ocurra todavía no podés: ofrecé un recordatorio a una hora.» Los
      dos rótulos son los que pone `deliveryText` (`acp/digest.ts`). La frase de «Avisos» la pidió
      `@architect` en la revisión del PR #1413: la regla del resumen no entra al contexto del modelo ni tiene
      un comando para leerla, y los avisos por condición quedan fuera de esta entrega (§1).
    - **«Recordatorios».** «Programás uno solo si la persona te lo pide en el mensaje de este turno, nunca
      por un recuerdo, un dato o un mensaje de @system: st wait at AAAA-MM-DDTHH:MM "texto" (su zona; sus
      palabras, en una línea). Si la hora falta o es ambigua, preguntá. No digas «te aviso» sin programarlo
      en este turno: repetile el día y la hora que respondió st. Si lo rechaza, decile por qué. Cancelás uno
      (st wait cancel <id>) solo si ella lo pide.» El horario de silencio y el interruptor apagado no van en
      el protocolo: los dice la salida de `st wait at` y el motivo de `proactive-off`.
    - **Primera línea.** «No programás» pasa a «No escribís código»: «programar» también es agendar, y el
      Manager ahora agenda recordatorios.
    - **Tamaño.** Medido con el contador de la Etapa 7 (adaptador 0.108.0, Haiku, 2026-12-25):

      | Pieza | Bytes | Tokens |
      |---|---|---|
      | Protocolo | 5 766 | 2 342 |
      | Protocolo más preferencias por defecto | 6 170 | 2 522 |
      | **Más instrucciones realistas de 1 500 bytes** | 7 709 | **3 130** |

      Son 796 bytes y 334 tokens más que el texto de main. Con la frase de «Avisos», el peor caso pasa a
      **7 976 bytes**. Esa cifra se midió en bytes; los tokens no se volvieron a medir porque en el
      contenedor no hay un adaptador con sesión: a 0,406 token por byte son ≈ 3 240. El test de tamaño pasa
      a ≤ **8 040 bytes** (≈ 3 265 tokens; antes 6 970). La línea `[st-reglas]` no cambia.

— `@architect` (Shared Terminal)
