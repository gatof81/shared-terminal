# Etapa 4.5 — UI: configuración, motivos de espera, cancelar y editar

T4 (#78). Contratos: issue #841, comentario 7309419458, §1–§3, y su adenda 1 (2026-12-01). Implementa T5.

Las capturas de `img/` son un **montaje sobre la app real** (Chromium, Playwright, backend simulado): el hilo, las filas, el menú y el diálogo son los componentes de hoy; los textos nuevos están insertados a mano. No es Safari ni está implementado. Donde una captura y este texto difieran, manda el texto.

Sin pantallas nuevas. Se tocan: `acpModel.ts` (palabras), `acpThread.ts` (filas, ⋯, diálogo), `acpSettings.ts`, `taskModel.ts`/`taskDetail.ts` (línea «en cola»), `toolsView.ts` (una ayuda del menú).

Palabras prohibidas en la UI: *slot*, *claim*, *runner*, *K*, *affinity*, *checkout-busy*, etc. Se dice: mensajes a la vez, conversación, trabajo, checkout principal, en cola.

## 1. Configuración del agente

En «Ajustes de @x» (`acpSettings.ts`), dos filas entre **Esfuerzo** y **Proyecto**, con `settingRow` + `savedSelect` (se guardan con su botón, nunca con `change`). `maxConcurrency` y `parallelConversations` se guardan por separado.

| Fila (etiqueta visible) | `aria-label` del select | Opciones | Botón | Error (toast) |
|---|---|---|---|---|
| Mensajes | Mensajes a la vez | `1 a la vez` … `4 a la vez` | `Guardar` | `No se pudo cambiar cuántos mensajes atiende: <error>` |
| En paralelo | Conversaciones en paralelo | `No` / `Sí` | `Guardar` | `No se pudo cambiar las conversaciones en paralelo: <error>` |

Notas (`.acp-effort-note`, debajo del control; describen el valor **guardado**, no el elegido sin guardar — salvo la de «Sí», que se muestra también al elegirlo, antes de guardar):

| Caso | Texto |
|---|---|
| Mensajes: hay más en curso que el tope guardado | `Los que ya están en curso terminan; después respeta el tope.` |
| Mensajes: cualquier otro | *(sin nota)* |
| En paralelo: No | `Atiende sus conversaciones de a una. Los trabajos corren aparte.` |
| En paralelo: Sí | `Sus conversaciones comparten el checkout principal, sin aislamiento: sirve para investigar y coordinar. Los cambios de código van en un trabajo.` |
| En paralelo: Sí, con Mensajes = 1 | la anterior + ` Con 1 mensaje a la vez no tiene efecto.` |

Sin confirmación al activar: la nota es el aviso y es reversible. «No» con una segunda conversación en curso no corta nada.

El menú del agente (`openAgentMenu`) cambia la ayuda de «Ajustes del agente»: `modelo · effort · cuenta` → `modelo · esfuerzo · mensajes a la vez · cuenta`.

Estas filas no encienden la marca del ⋯ de la sesión (`flagWhy`). Los selects nuevos llevan las mismas reglas de tamaño que `.acp-model-select` (2rem; 44 px en ≤ 640 px): agregar sus clases a esas listas, no copiar el bloque.

*Ajustes, desktop: captura retirada del árbol público; está en el historial de git* ![Ajustes, teléfono](img/mobile-settings.png)

## 2. Por qué espera un mensaje

### 2.1 Una sola fuente

La fila de un `pending` muestra **solo** lo que dice `queue[].wait` de su agente (`GET /agents`), buscado por id de mensaje. El cliente no deduce. Se eliminan `busyElsewhere` y `runningElsewhere` (`taskModel.ts`).

`by` es `{messageId?, questionId?, conversationId?, work?}`, con todo lo que se sepa.

- Sin `wait` todavía (mensaje recién enviado, lectura en vuelo, agente desconocido): `en cola`, a secas. Nunca un motivo inventado ni el viejo «lo toma en cuanto se libere».
- `wait` no viaja en los frames de mensajes. Pedir una lectura (`requestAcpAgentsRead`, con su debounce) cuando, para un agente con un pendiente en pantalla: llega un mensaje `pending` nuevo, o un mensaje de **cualquier** agente pasa a `running` o a un estado final (puede ser quien lo frenaba, por el tope global). Con el período de 15 s alcanza para lo demás; sin polling nuevo.
- Si la fila ya es `running`/final por un frame, ese estado gana sobre el `wait` viejo.

### 2.2 Palabras

Forma: `en cola — <motivo>`. `«X»` = título del tema, cortado a 28 caracteres con `…` (completo en `title`), y es enlace (comillas incluidas) a ese tema con el mensaje a la vista (`revealInTopic`). `⎇ w` = trabajo, enlace con `onOpenWork`.

| `reason` | Texto de la fila |
|---|---|
| `session-busy` | `en cola — detrás del ` + enlace `mensaje anterior` (va a ese mensaje; `title` «Mensaje #12») |
| `session-busy`, en un trabajo | `en cola — detrás del mensaje anterior en ⎇ w` |
| `checkout-busy` | `en cola — ocupado en «X»` |
| `checkout-busy`, tema sin título conocido | `en cola — ocupado con otro mensaje` (`title` «Mensaje #12») |
| `agent-full`, 1 en curso | `en cola — ocupado en «X»` / `ocupado en ⎇ w` (de `runningIn`) / `ocupado con otro mensaje` |
| `agent-full`, N > 1 en curso | `en cola — atiende otros N mensajes` |
| `global-full` | `en cola — espera lugar en el servidor` (`title` «Se llegó al máximo de ejecuciones simultáneas entre todos los agentes») |
| `slot-held`, conversación | `en cola — ocupado en «X» · proceso en curso` |
| `slot-held`, trabajo | `en cola — ocupado en ⎇ w · proceso en curso` |
| `slot-held`, sin título | `en cola — ocupado · proceso en curso` |
| `waiting-owner`, pregunta en este tema | `en cola — espera tu decisión · ` + enlace `Responder` |
| `waiting-owner`, en otro tema | `en cola — ocupado en «X», espera tu decisión · ` + enlace `Responder` |
| `runner-down`, sesión detenida | `en cola — la sesión de @x está detenida` |
| `runner-down`, sesión en marcha (o desconocida) | `en cola — @x no da señal` |
| `login-needed` | `esperando login` (la fila de hoy, sin «en cola»; reemplaza a la deducción del cliente en los `pending`) |
| `starting` | `en cola — por empezar` |
| desconocido | `en cola` |

`Responder` abre Pendientes (`onOpenInbox`). El número `#N` nunca va en el texto visible: las personas no lo ven en ningún lado del hilo y en el tablero `#N` es una tarea. Va en el `title`.

La precedencia es del backend (adenda 1, C1): el frontend muestra el motivo que llega, sin reordenar.

La fila no cambia de tono: punto hueco y texto atenuado para todo `pending`; los enlaces en acento. No hay chip, ícono ni color por motivo. En teléfono el texto continúa bajo sí mismo (columna 3 de `.acp-rs`), sin truncar.

![Tema, desktop](img/desktop-topic.png) ![Tema, 390](img/mobile-topic.png) ![Tema, 320](img/w320-topic.png)

### 2.3 Dónde se ve

| Lugar | Qué |
|---|---|
| Tema: fila por destinatario, consulta entre agentes, nota de Shared Terminal | §2.2, la misma función |
| Archivo (`@agente · chat individual`, Project Chat anterior) | Igual: es el mismo hilo en solo lectura. Ya no existe otro chat individual |
| Equipo, menú `@`, selector `+` | §2.4 |
| Cuadro de mensaje | Nada (§2.5) |
| Tablero y detalle de tarea | §5 |

### 2.4 Estado del agente (`teamState`)

Mismas palabras de 3B; tres cambios, por las conversaciones en paralelo:

| Situación | Hoy | 4.5 |
|---|---|---|
| Trabaja aquí y en N lugares más | `trabajando aquí` | `trabajando aquí y en N más` |
| Trabaja en «X» y en N lugares más | `ocupado en «X»` | `ocupado en «X» y N más` |
| Sin nada en curso ni proceso, con cola, y el `wait` del primero de la cola es `runner-down` / `global-full` | `N en cola` | `N en cola · sin señal` (o `· sesión detenida`) / `N en cola · espera lugar` |

El sufijo `· N en cola` y la prioridad (`espera tu decisión` → `ejecución interrumpida` → lo que hace → lo que espera) no cambian. En el riel solo se corta el título, como hoy (`stateLine`).

### 2.5 Antes de enviar

Sin aviso. Se quitan el chip `ocupado`/`espera`, la nota «Le queda en cola a…», su variante corta con teclado y su parte del renglón plegado: no pueden salir de `wait` (el mensaje todavía no existe) y deducirlos duplica el claim (adenda 1, C3). El motivo aparece en la fila apenas se envía. Se conservan `Llega a @a, @b, a cada uno por separado.` y su plegado («A cada uno por separado»).

## 3. Cancelar y editar un pendiente

### 3.1 Dónde

Un `⋯` al final de la cabecera del mensaje (después de la hora), **solo mientras tiene al menos una fila `pending`** que admite alguna acción. `openActionMenu` con `anchor` = el botón y `anchorAlign: "end"`; título `Mensaje pendiente`. Sin ayudas (`hint`): en el menú anclado se cortan.

- `aria-label` y `title`: `Acciones del mensaje pendiente`. `aria-haspopup="menu"`.
- Tamaño: 28 × 24 px con puntero fino; 44 × 44 px en `(pointer: coarse)`, con margen negativo para no mover la cabecera.
- Mientras hay una operación en vuelo, el botón queda deshabilitado.

![Menú, teléfono](img/mobile-menu.png)

| Mensaje | Ítems, en orden |
|---|---|
| De la persona, 1 destinatario | `Editar el mensaje` · `Cancelar el mensaje` |
| De la persona, varios, N ≥ 2 pendientes | `Editar el mensaje` · *(línea)* · `Cancelar para @a` (uno por pendiente) · `Cancelar para los N pendientes` |
| De la persona, varios, 1 pendiente | `Editar el mensaje` · `Cancelar para @a` |
| Consulta entre agentes | `Cancelar la consulta…` |
| Entrega de una respuesta (`reply`), mensaje de `system`, informe de recuperación | sin `⋯` |
| Tema archivado o Archivo | sin `Editar el mensaje`; cancelar sí |
| `attempts > 0` (reencolado, o devuelto a la cola) | sin `Editar el mensaje`: una ejecución pudo recibir ese texto; cancelar sí. En un grupo, `Editar` aparece si al menos un pendiente tiene `attempts = 0`, y edita solo a esos |

Un grupo son las filas con el mismo `client_id`. «Cancelar para los N pendientes» manda `{group: true}`; «Cancelar para @a», sin `group`. Los ítems usan tono normal (no `danger`): no interrumpen ni borran nada.

### 3.2 Cancelar

**Sin confirmación** para mensajes de la persona: son dos toques, nada se ejecutó y el texto se recupera (§4). **Con confirmación** para una consulta entre agentes, porque otro agente espera la respuesta:

> **¿Cancelar la consulta?**
> @arq le preguntó a @dev y espera su respuesta. No se ejecuta, y @arq recibe un aviso de que fue cancelada.
> `Volver` · `Cancelar la consulta`

**Nunca optimista.** En vuelo la fila dice `cancelando…` (punto hueco); pasa a cancelada solo con el 200 o con el frame de `/ws/acp`. La respuesta se asienta como la de una revisión (`onChanged(row, mark)`): un frame más nuevo gana.

| Respuesta | Fila | Toast |
|---|---|---|
| 200 | cancelada (§4) | `attempts = 0`: `Cancelado: no se va a ejecutar`; `> 0`: `Cancelado: no se vuelve a ejecutar` |
| 409, `running` | `trabajando` | error: `@x ya empezó: no se canceló` |
| 409, `done` | `respondió`/`terminó` | error: `@x ya terminó: no se canceló` |
| 409, `uncertain` | `interrumpida` | error: `La ejecución de @x se interrumpió: revisala en Pendientes` |
| 409, `failed` con `cancelled_at` | cancelada | *(ninguno)* |
| 409 `not-cancellable` | sin cambios | error: `Este mensaje no se puede cancelar` |
| 409, `failed` sin `cancelled_at` | `falló` | error: `El mensaje ya había fallado` |
| 404 | se relee la página | error: `El mensaje ya no existe` |
| Red / 5xx | vuelve a lo que diga el servidor (releer la página) | error: `No se pudo confirmar si se canceló. Mirá el estado del mensaje.` |

Grupo (`changed[]` / `notPending[]`):

| Resultado | Toast |
|---|---|
| Todos cambiaron | `Cancelado para @a y @b` |
| Algunos, y otros ya empezaron | `Cancelado para @a. @b ya había empezado y sigue.` |
| Algunos, y otros ya no estaban pendientes por otra causa | `Cancelado para @a. Para @b ya no estaba pendiente.` |
| Ninguno (409 `not-pending`) | error: `No se canceló: ya no quedaba ninguno pendiente` |

`error` de cada fila de `notPending[]` manda: `not-cancellable` (sigue `pending`) ⇒ `Para @b no se puede cancelar: sigue en cola.` — nunca «ya había empezado». Con varias causas se dicen todas, en ese orden. Los toasts llevan `role="status"`, como los de hoy.

**Foco** al cerrar el menú: el `⋯` si sigue; si ya no hay pendientes, el enlace `usar el texto` de esa fila; si no, el hilo. Nunca el `body`.

### 3.3 Editar

Diálogo (`createDialog`, tarjeta de `dialog.ts`: centrado en desktop, hoja en teléfono). Foco inicial en el texto, cursor al final.

> **Editar mensaje pendiente** ×
> Para @dev y @qa. Conserva su lugar en la cola.
> `[ texto ]`
> `Cerrar` · `Guardar`

![Editar, teléfono](img/mobile-edit.png)

- Campo: `aria-label` `Texto del mensaje`; mínimo 5 líneas, crece hasta el 40 % de `--app-vh` y después scrollea adentro; fuente de 16 px en `(pointer: coarse)`. El cuerpo del diálogo scrollea; `Cerrar`/`Guardar` quedan visibles con el teclado abierto.
- `Guardar` deshabilitado: vacío, sin cambios, o por encima de `maxMessageBytes` (mismo aviso de tamaño que el cuadro de mensaje). Ctrl/Cmd+Enter guarda; Enter hace una línea nueva.
- Guardando: `Guardando…`, campo y botones deshabilitados, no se puede cerrar (`canDismiss`).
- Cerrar con cambios (×, Escape, fondo, `Cerrar`) pregunta: **¿Descartar los cambios?** — `El mensaje queda como estaba.` — `Seguir editando` · `Descartar`.
- Solo cambia el texto. Los destinatarios no se editan, y las `@menciones` del texto no agregan a nadie.
- Con varios destinatarios manda `{body, group: true}`: edita a todos los pendientes con `attempts = 0`; el «Para» nombra solo a esos. No hay «editar solo para @a».
- El `Cerrar` nunca dice «Cancelar»: acá esa palabra es la otra acción.

El diálogo sigue los frames en vivo:

| Pasa mientras está abierto | El diálogo |
|---|---|
| Grupo: @a empieza, @b sigue pendiente | Aviso (tono warn): `@a ya empezó con el texto anterior: el cambio no le llega.` El «Para» queda con los pendientes. `Guardar` sigue |
| Grupo: se abrió con @a ya empezado | El mismo aviso, desde el principio |
| Nadie queda pendiente: todos empezaron o terminaron | Aviso: `@a ya empezó: el mensaje no se puede editar.` (varios: `Ya empezaron todos: el mensaje no se puede editar.`). `Guardar` se reemplaza por `Pasar al cuadro de mensaje`. El texto no se pierde |
| Fue cancelado en otra pestaña | Aviso: `El mensaje fue cancelado.` + `Pasar al cuadro de mensaje` |

`Pasar al cuadro de mensaje` no envía: es `usar el texto` (§4.1) con lo escrito.

| Respuesta | Qué se ve |
|---|---|
| 200 | se cierra; toast `Mensaje editado` |
| 200 parcial de grupo | se cierra; toast `Editado para @b. @a ya había empezado: recibió el texto anterior.` |
| 200 parcial, con una fila `not-editable` (sigue `pending`) | se cierra; toast `Editado para @b. Para @a no se puede editar: sigue en cola con el texto anterior.` |
| 409 `not-editable` | sigue abierto: `Este mensaje ya no se puede editar.` + `Pasar al cuadro de mensaje` |
| 409 `not-pending` / ningún cambio | sigue abierto, con el estado «nadie queda pendiente» de arriba |
| 404 | sigue abierto: `El mensaje ya no existe.` + `Pasar al cuadro de mensaje` |
| Red / 5xx | sigue abierto, texto intacto: `No se pudo confirmar el cambio. Volvé a intentar.` (repetir es seguro: fija el mismo texto) |

Los avisos del diálogo van en un elemento `role="status"` que existe desde el principio.

## 4. Cancelado y editado en el historial

### 4.1 Cancelado

`cancelled_at` no nulo (nunca `state`) es un estado de UI propio, `cancelled`, en `recipientState` — se evalúa **antes** que `failed`.

- Fila: marca `–` gris en lugar del punto; texto atenuado, **sin rojo, sin tachado y sin bajar la opacidad** del mensaje.
- Texto: `cancelado antes de empezar` con `attempts = 0`; `cancelado en la cola` con `attempts > 0` (ya hubo una ejecución o un intento: no afirmamos que no corrió).
- `title`: `Cancelado a las hh:mm`.
- No muestra `note` (puede traer «requeued by owner»).
- Sin `Revisar interrupción`, sin Pendientes, sin aviso de respuesta, sin badge propio.
- En un grupo, la lista por destinatario se mantiene (`✓ @a ✓ @b` es solo para «respondieron todos»): `@a respondió · ver` / `@b – cancelado antes de empezar · usar el texto`.

**`usar el texto`** (enlace en la fila; una vez por mensaje, en la primera cancelada; no en consultas, temas archivados ni Archivo): pone el texto en el cuadro de mensaje y suma como destinatarios a los cancelados de ese mensaje, sin enviar. Si el cuadro ya tiene texto, no lo pisa: copia al portapapeles y avisa `El cuadro ya tiene texto: lo copié al portapapeles`.

**Consulta cancelada.** En la consulta: la fila `@dev – cancelado antes de empezar`. El aviso que recibe el agente llega como `reply` con `note` `unfinished:…`, y hoy `replyEl` lo contaría como «@dev respondió la consulta de @arq»: falso. La `note` `unfinished:…` dura solo hasta que el aviso corre: no sirve para el historial. Con la consulta en la página decide **el estado de la consulta** (`note` queda como respaldo mientras está):

| Consulta de ese `reply` | Línea (`.acp-late`, sin «Ir a la respuesta») |
|---|---|
| con `cancelled_at` | `↳ Shared Terminal avisó a @arq que su consulta a @dev fue cancelada` |
| `failed` / `uncertain`, o `note` `unfinished:…` | `↳ Shared Terminal avisó a @arq que su consulta a @dev no terminó` |

Pegado a su consulta no se muestra, como hoy. Si la consulta no está en la página: con `note` `unfinished:…`, el texto completo con la cabecera `Shared Terminal → @arq · sobre la consulta a @dev`; sin ella, como hoy. El aviso no cuenta como no leído, y no existe cuando cancela la misma sesión que envió el pedido.

### 4.2 Editado

Después de la hora: `10:01 · editado` (`title`: `Editado a las hh:mm, antes de que empezara`). El texto viejo no se guarda ni se muestra: nadie lo recibió. `editado` queda para siempre, también al terminar.

**Grupo con textos distintos** (uno empezó con el viejo): son dos mensajes a la vista, cada uno con sus destinatarios y su estado; el editado lleva `· editado`. `groupThread` ya separa por cuerpo, pero su mapa guarda solo el último: agrupar por **`client_id` + cuerpo**, o la secuencia viejo/nuevo/viejo da tres. «Todo el equipo (N)» solo si el mensaje reúne todas las filas de su `client_id`; partido, se nombran los destinatarios.

`cancelled_at` y `edited_at` entran en `topicSig` (si no, la fila no se repinta).

## 5. Tablero de tareas

- **En cola** (tarjeta y «Ahora»): `en cola para @x — <motivo de §2.2>`, buscado por `messageId` en `queue[].wait`; sin dato, `en cola para @x`. Sin enlaces en la tarjeta (es texto); en el detalle, un solo enlace `Ver en el tema`, que hoy solo tiene `running` (`leadsTo` lo suma para `queued`). Desde ahí se cancela: en el tablero no hay acción.
- `session-busy` en el tablero: `detrás de otro mensaje`. `waiting-owner`: `espera tu decisión`, sin `Responder` (esa acción ya está en la línea `waitOwner`).
- **Cancelado**: desaparece la línea «en cola» y, si la había, la contradicción `Terminado, pero con un mensaje en cola`. No hay línea, bandera ni contador de cancelados; la tarea no cambia de columna. El rastro está en el tema.
- **Editado**: nada.
- Leyenda: `en cola (el agente está ocupado)` → `en cola (todavía no empezó)`.

## 6. Contratos acordados (adenda 1)

- Precedencia: `runner-down` → `login-needed` → `waiting-owner` → `session-busy` → `checkout-busy` → `agent-full` → `global-full` → `slot-held` → `starting`. `waiting-owner`: la ejecución que frena al mensaje tiene una pregunta abierta.
- `by` como en §2.1; en `session-busy`, el anterior más cercano de la misma `K`.
- Sin `newWait` (§2.5).
- El aviso al agente remitente distingue `attempts = 0` de `attempts > 0`.
- `edit`: solo `from_id = 'owner'` con `attempts = 0`; `cancel`: solo `kind = 'request'` y `from_id ≠ 'system'`. Lo demás, 409 `not-editable` / `not-cancellable`.
- `GET /agents` trae `questions: [...]` en lugar de `question`: `convStatus` marca «espera tu decisión» en **cada** tema con una pregunta abierta, y `teamState` si hay al menos una.

## 7. Lo que no se dibuja

- **Slots o ejecuciones en el riel o en Herramientas: no.** «Ocupado en «X» y N más · N en cola» y el motivo por fila ya explican la cola; cuántos slots hay o cuál atiende qué no cambia ninguna decisión de la persona. El único número configurable vive en Ajustes.
- Lista de la cola, reordenar, prioridades, «2.º en la cola», tiempo estimado.
- Cancelar algo en curso; cancelar desde el tablero, el riel o Pendientes.
- Historial de versiones de un mensaje editado.

## 8. Invariante de terminal

Todo es texto en el hilo, menú (`openActionMenu`) o diálogo (`createDialog`): capas superpuestas, sin cambio de vista, de ruta ni de caja de la terminal. `Ajustes` ya se abre hoy sobre la Terminal y solo tiene selects (no abre teclado). El diálogo de edición, el único con teclado, existe solo en páginas de proyecto, donde el cuadro de mensaje ya lo abre. No usar `display:none` sobre `#terminal-*`.

## 9. Criterios para T5 / T7 (medibles)

1. e2e de invariante: abrir y guardar Ajustes sobre la Terminal, cancelar y editar desde un tema, volver a la Terminal ⇒ 0 `resize` y 0 sockets nuevos.
2. Un test por fila de §2.2, más «sin `wait`» ⇒ `en cola`. `grep busyElsewhere|runningElsewhere` sin resultados.
3. 409 `running` al cancelar: la fila dice `trabajando`, hay toast de error, y en ningún momento se leyó «cancelado».
4. Cancelar con el POST demorado: `cancelando…` hasta el 200; si antes llega el frame `running` y después el 409, queda `trabajando`.
5. Grupo de tres, uno en curso: editar deja dos mensajes a la vista (viejo con 1, editado con 2), no tres.
6. Edición con el destinatario arrancando a mitad: el texto escrito sigue en el diálogo y llega al cuadro de mensaje.
7. Cancelado: ausente de Pendientes, del contador del encabezado y de «Revisar interrupción»; sin rojo.
8. 320, 390, 390 × 450 (teclado), 1280 y 1440 px: sin scroll horizontal; `⋯` de 44 × 44 px táctil; `Guardar` visible a 390 × 450.
9. axe sin violaciones nuevas en el menú, el diálogo y Ajustes; todo operable con teclado; foco según §3.2.
10. Un lector que está más arriba en el hilo no se mueve al cancelarse o editarse un mensaje (ancla de lectura).
