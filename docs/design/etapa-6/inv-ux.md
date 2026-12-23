# Etapa 6 · Investigación UX: continuidad, esperas y conocimiento (6A·I4)

Tarea #501 (historia #490, épica #489, coordinación en el issue #1180). Autor: @designer. Revisa: @architect.

Esto es investigación: dice qué responde hoy cada pantalla y dónde viviría lo nuevo. **No es la especificación** (la cierra @architect con las investigaciones de @developer y @qa) ni el diseño de detalle (historia 6G, #496).

## 0. Método y alcance de la evidencia

- **Código:** `frontend/src` y `backend/src` en `bf71a34b`. Cada afirmación lleva `archivo:línea`.
- **Render:** una sonda Playwright descartable (no se commitea) sobre el mock del e2e (`e2e/mockBackend.ts`: `enableConversations`, `enableTasks`, `enableWorks`, `enableTaskDetails`, `enableWaits`, `enableDeliveries`, `enableShared`, más un mensaje en cola con `runner-down`). Proyectos `desktop` (1280×800) y `mobile` (390×844), Chromium. Pantallas recorridas: Resumen, rail del proyecto, dos temas, Tablero, el detalle de las tareas #21 y #23, Biblioteca, Ajustes del proyecto (Automatización), Pendientes, Métricas y Ajustes del agente (General, Instrucciones, Skills).
- **No inspeccionado:** WebKit, Safari real, teléfono real y teclado virtual. Tampoco datos reales de producción: el mock no reproduce las cantidades de una semana de trabajo.
- **Marcas:** **[V]** = verificado (lo vi renderizado o lo dice el código citado). **[E]** = estimado (inferencia o propuesta sin medición).

---

## 1. Inventario: qué pregunta responde hoy cada superficie

Leyenda: **Sí** = la superficie lo responde · **½** = a medias (falta el porqué, el contexto o el lugar) · **No** = ninguna superficie lo dice.

| Pregunta del owner | Hoy | Dónde y cómo (evidencia) |
|---|---|---|
| **Qué está haciendo un agente** | **Sí** | Siete palabras fijas (STA-14, `acpModel.ts:412-486`) en Resumen, el Equipo del rail y el menú de destinatarios. La fila de estado de cada destinatario muestra «trabajando · ‹actividad›» (`recipientState`, `acpModel.ts:768`). El «Ahora» de la tarea muestra «@dev trabajando en «Mejoras del backend» desde 10:11» (`taskModel.ts:554-558`). [V] Visto en Resumen, en el rail y en la tarea #21. |
| **Por qué continúa trabajando** (quién lo arrancó) | **½** | El hilo dice de dónde vino cada mensaje: «Vos → @x», «@a pide a @b», «Shared Terminal → @x · resultado externo» (`acpThread.ts:2363-2380`) y «Resultado de GitHub para @x» o «Shared Terminal · terminaron las dependencias de #n → @x» (`acpThread.ts:2384-2401`). Fuera del hilo nada lo dice: ni el agente, ni la tarea, ni Resumen. El backend no guarda un motivo de arranque; hay que deducirlo de `from_id`, `wait_id`, `recovery_of` y `reply_to` (`backend/src/acp/agents.ts:186-239`). [V] |
| **Qué trabajo está autorizado** | **½** | El Tablero muestra estado, responsable y presupuesto («6 de 40 propios · Ampliar»), y la franja «Te esperan» muestra «espera tu aprobación» (STA-15). Lo que falta es la palabra «autorizado»: Por hacer no distingue «aprobado y listo para tomar» de «anotado». La aprobación del alcance aparece solo en el Historial («registraste la aprobación del alcance», `taskModel.ts:867`). [V] |
| **Qué condición espera** | **Sí** | En la fila de estado, «en cola — ‹motivo›», con nueve motivos (`waitParts`, `acpModel.ts:644-729`): «@arq no da señal», «ocupado en «Optimización de CI»», «espera lugar en el servidor»… Las esperas de GitHub se dicen en la tarea (Esperas, `taskDetail.ts:976-1068`), en el rail («esperando GitHub · PR #n», `acpModel.ts:470-472`) y en Pendientes (resultados retenidos). Las tarjetas dicen «espera a #21» y «espera algo externo». [V] Visto en el tema (escritorio y teléfono), en Pendientes y en el tablero. |
| **Qué estado conservó una sesión** | **No** | Un proceso que dejó un agente se ve como «· proceso en curso» y «dejó un proceso abierto: no toma otro tema hasta que termine» (`acpModel.ts:441-463`, `:1074-1078`). El backend no expone qué proceso es, ni su puerto ni su descripción; `ST-PERSISTENT` queda en el runner (`acp-runtime/runner.mjs:119`, `:439`). Del contexto de la conversación del runtime no se ve nada. [V] |
| **Qué información se recuperó al empezar un trabajo** | **No** | No existe el dato. [V] Ninguna tabla ni campo: `grep -ri "memor\|knowledge\|conocimiento"` en `backend/src` solo encuentra RAM y cuotas. |
| **Qué conocimiento existe en el proyecto** | **½** | Hay tres sustitutos, ninguno es «conocimiento»: <br>• **Biblioteca**: archivos inmutables con autor y tema (`sharedLibrary.ts`; `shared_files`, `db.ts:1966`). <br>• **Guardados**: marcadores personales de mensajes (`saved_messages`, `db.ts:1922`: solo el id, sin nota ni estado). <br>• **Instrucciones y skills** del agente (`agentInstructions.ts`, `agentSkills.ts`). <br>[V] Visto Biblioteca e Instrucciones. |
| **Cuál es de un agente** | **½** | Solo para las instrucciones: «Instrucciones de @arq · `~/.claude/CLAUDE.md`» y «También leen: CLAUDE.md del proyecto ›» (`agentInstructions.ts:201-207`). Las skills se agrupan por origen (Compartidas / Proyecto / Propias, `agentSkills.ts:188-191`). [V] |
| **Qué fuente tiene una entrada** | **½** | Biblioteca dice autor y tema por archivo; un guardado lleva al mensaje. Una skill instalada guarda su origen (repo + commit, `.st-source.json`). Las instrucciones no tienen fuente: son un archivo. [V] |
| **Si fue actualizada, reemplazada o invalidada** | **No** | Solo las instrucciones dicen «leído 10:30» y tienen el conflicto 409 del editor (CMP-22). Los archivos de la Biblioteca son inmutables por sha: subir uno nuevo no reemplaza al anterior. Ninguna superficie dice «reemplazada» ni «invalidada». [V] |
| **Por qué un trabajo no puede continuar** | **½** | Se ve cuando lo frena el sistema: «sin presupuesto», «bloqueada», «espera a #N», «espera algo externo», «ejecución interrumpida» (STA-15) y los retenidos en Pendientes, por ejemplo «No se le entregó a @dev: la tarea #21 no tiene presupuesto.». **No se ve cuando lo que falta es un despacho.** Una tarea Por hacer asignada no dice nada («sin palabra», STA-15). Una En progreso sin mensaje dice «sin actividad» sin el porqué. Y el agente dice **«disponible»** (verde) aunque tenga tareas suyas listas (`teamState` no mira tareas, `acpModel.ts:412-486`). Es el hallazgo 1 de 5.5 visto desde la pantalla. [V] |

### Qué muestra cada superficie (resumen por pantalla)

| Superficie | Continuidad / esperas | Conocimiento |
|---|---|---|
| **Resumen** (`overviewView.ts`) | Una fila por agente con la palabra de STA-14, el trabajo y «N de M a la vez». En la cabecera del proyecto, «Tareas: 1 espera tu aprobación». | — |
| **Rail: Equipo** | La misma palabra en dos líneas («1 en cola · sin señal»). | — |
| **Rail: Trabajos** | id, agente y «creándose / activo / en curso / cerrado» (`projectRail.ts:972-977`). Sin rama, puertos ni procesos. | — |
| **Tema: filas por destinatario** | El motivo de la cola, con enlaces al tema o al trabajo que ocupa. | — |
| **Tema: notas del sistema** | Resultados de GitHub, dependencias terminadas, informes de recuperación. | — |
| **Pendientes** | «Requiere tu decisión»: preguntas, interrupciones, resultados retenidos y tareas por aprobar. «Actividad»: temas con resultados. | — |
| **Tablero** | Una palabra por tarjeta (STA-15) y la franja «Te esperan». | — |
| **Detalle de tarea** | «Ahora» (según mensajes y trabajos · no cambia el estado), Esperas, Relaciones e Historial. | Enlaces (PR, trabajo). |
| **Biblioteca** | — | Archivos con autor, tema y tipo. |
| **Guardados / Búsqueda** | — | Temas, Tareas, Mensajes y Archivos (`searchDialog.ts:49-54`); marcadores personales. |
| **Ajustes del agente** | General (modelo, concurrencia) | Instrucciones (CMP-22), Skills (CMP-23). |
| **Ajustes del proyecto › Automatización** | Apagada / Observando / Activa, «Detener todo» y el registro de 30 días. | — |
| **Métricas** | Uso por agente y modelo; nada de continuidad. | — |

---

## 2. Hallazgos

Cada hallazgo tiene el formato de las reglas comunes de 6A. Los tipos se escriben como en el issue #1180.

### H1 · «disponible» dice lo mismo para «nada que hacer», «tareas listas sin despachar» y «sesión detenida» [V]

- **Evidencia:**
  - `teamState` (`acpModel.ts:412-486`) devuelve `disponible` / `ok` cuando no hay pregunta, ejecución, espera ni cola.
  - No mira las tareas asignadas. `ctx.stopped` solo matiza la cola (`:475-481`): con la sesión detenida y sin cola, la palabra sigue siendo «disponible».
  - En el render, Resumen y el rail muestran «@arq disponible» con un punto verde.
  - Pendiente de verificar: la sonda marcó la sesión del mock como detenida, pero el avatar siguió verde, así que no pude confirmar en pantalla el caso «sesión detenida». El código sí lo dice.
- **Causa raíz:** la palabra describe la cola de mensajes y no la cartera de trabajo. Antes de la continuidad eso alcanzaba, porque sin un mensaje no había trabajo posible.
- **Tipo:** scheduling (visibilidad) + defecto menor (sesión detenida).
- **Qué falta:** saber si el agente tiene trabajo autorizado listo y si algo lo va a despachar.
- **Alternativas:**
  1. **(recomendada)** Un sufijo tras «·» en la palabra «disponible», como ya hacen «1 en cola · sin señal»: «disponible · 2 tareas listas» (con continuidad pausada: «disponible · 2 tareas listas, en pausa»). No es una palabra nueva de STA-14, es un matiz como «sin señal». Costo: el dato «tareas listas del agente» en `/agents` o deducido del tablero en el cliente, más una frase en `teamState`.
  2. Una octava palabra, «con trabajo pendiente». Requiere un DEC nuevo y compite con «N en cola».
  3. No tocar el agente y decirlo solo en el tablero. No alcanza: Resumen es donde el owner mira «¿están trabajando?».
- **Criterios:**
  - Un agente sin preguntas, cola ni ejecución y con ≥ 1 tarea suya lista se lee distinto de uno sin nada.
  - Con la sesión detenida no dice «disponible» en verde.
  - Lo cubre un caso de `acpModel.test.ts`.
- **Riesgo:** cuál es la definición de «lista» (Por hacer + responsable + sin dependencias abiertas + presupuesto ≥ 1, ¿y alcance aprobado?). Depende de 6B: la UI no inventa la regla.
- **Candidato a bug (chico, aparte de la Etapa 6):** «disponible» con la sesión detenida y sin cola. La fila del destinatario ya dice «la sesión de @x está detenida» (`acpModel.ts:723`), pero el agente no.

### H2 · Nada dice «arrancó solo» fuera del hilo, y el backend no guarda por qué [V]

- **Evidencia:**
  - Las únicas voces del sistema son las notas del tema (`acpThread.ts:2363-2443`).
  - El precedente más cercano a la continuidad ya existe: una espera `task-deps`, que entrega «Shared Terminal · terminaron las dependencias de #n → @x» con «Tarea ›» (`acpThread.ts:2400`; el texto al agente empieza con «[Shared Terminal · aviso · espera #id] La tarea #n ya no tiene dependencias abiertas…», `backend/src/acp/externalWaits.ts:2635-2726`).
  - En la tarea, «Ahora» dice «@dev trabajando… desde 10:11», pero no por qué empezó.
  - El Historial de la tarea no registra despachos: `eventText` no tiene ese caso (`taskModel.ts:790-876`).
- **Causa raíz:** ningún campo dice cuál fue el motivo de arranque. El origen se deduce de `from_id`, `wait_id`, `recovery_of` y `reply_to`.
- **Tipo:** contexto + infraestructura de datos.
- **Qué falta:** un motivo estructurado en el mensaje que arranca la ejecución, con un código («continuación», «dependencias», «resultado externo», «recuperación») y una referencia (#M, espera #id).
- **Alternativas:**
  1. **(recomendada)** Reusar la voz del sistema: un mensaje `system` con `wait_json` o un motivo estructurado, que se dibuja con `waitNoteEl`: «Shared Terminal · @dev sigue con #22 (se cerró #21) → @dev · Tarea ›». En la tarea, el Historial dice «Shared Terminal despachó a @dev: se cerró #21» y «Ahora» suma el sufijo «· siguió solo». Costo: un código de motivo en el backend (6B), una rama en `waitNoteEl` y un caso en `eventText`.
  2. Un chip «automático» en la fila del destinatario. Es más ruido y no dice el porqué.
  3. Solo el Historial. Es invisible en el tema, que es donde la persona lee.
- **Criterios:**
  - Un arranque automático muestra en el tema una línea en la voz del sistema que nombra la tarea y el motivo, con enlace a ambos.
  - El Historial de la tarea lo registra.
  - El texto viene de campos estructurados, nunca del cuerpo (como `wait_json`, 5C B2).
- **Riesgo:** ruido (ver §5 R1). **Depende de:** 6B (el código de motivo).

### H3 · «Por hacer» no distingue «autorizado y listo» de «anotado» [V]

- **Evidencia:**
  - STA-15: «Sin palabra: Por hacer sin señales».
  - La aprobación del alcance vive solo en el Historial (`taskModel.ts:867`).
  - En el render, las tarjetas Por hacer muestran solo título, responsable e id.
- **Causa raíz:** hasta ahora la autorización era el pedido de la persona. Con continuidad, «autorizado» pasa a ser un estado que decide si un agente arranca solo.
- **Tipo:** coordinación + visibilidad.
- **Qué falta:** el dato «autorizada para continuar» (o la regla que lo deduce) y su forma en la tarjeta y en el detalle.
- **Alternativas:**
  1. **(recomendada)** En el detalle, una línea en Datos: «Continuidad: puede empezar sola · aprobada por vos el 14 dic» / «necesita tu pedido». En la tarjeta, nada nuevo mientras no corra. Cuando el sistema la despacha, ya aplica «en cola» o «trabajando». Costo: una fila en Datos.
  2. Una palabra nueva en STA-15, «lista». Suma ruido a la columna más larga del tablero.
  3. Una columna o un filtro «Listas». Hoy no hay datos que lo justifiquen.
- **Criterios:**
  - El detalle de una tarea Por hacer dice si el sistema puede empezarla solo y por qué no («depende de #21», «sin presupuesto», «sin responsable», «continuidad en pausa»).
- **Depende de:** 6B (la regla). **Riesgo:** que «aprobada» se confunda con «revisada». Por eso la fila dice «puede empezar sola», no «aprobada».

### H4 · «Ahora» dice qué pasa pero no por qué no pasa nada [V]

- **Evidencia:**
  - `taskDetail.ts:568-601`. Vacío: «Nadie está trabajando en esta tarea ahora.».
  - Las razones estáticas (bloqueada, dependencias, presupuesto) van en otro bloque (`flags`, `taskModel.ts:585-617`).
  - Una tarea En progreso sin mensaje dice «sin actividad» en la tarjeta, sin el siguiente paso.
- **Causa raíz:** «Ahora» se deriva de mensajes y trabajos, no de la regla de continuidad.
- **Tipo:** contexto.
- **Alternativas:**
  1. **(recomendada)** Cuando «Ahora» está vacío, cambiar «Nadie está trabajando…» por la razón de la regla de 6B, en orden fijo y en una línea: «No sigue sola: la continuidad está en pausa en este proyecto» / «… @dev tiene otra tarea en curso (#22)» / «… espera tu pedido». Costo: un texto por código de la regla.
  2. Mostrar todas las condiciones como checklist. Es demasiado para una tarea.
- **Criterios:**
  - Toda tarea no terminada y sin actividad dice en una línea por qué no avanza o qué la va a mover.
  - Nunca una frase que contradiga a `flags`.
- **Depende de:** 6B.

### H5 · No hay dónde vive el conocimiento, y los tres sustitutos tienen otra semántica [V]

- **Evidencia:**
  - Guardados: un marcador personal sin contenido propio ni estado, que los agentes no leen (`db.ts:1922`).
  - Biblioteca: archivos inmutables sin estado (`db.ts:1966`).
  - Instrucciones: un archivo por agente, sin fuente ni historia (CMP-22).
  - Búsqueda: cuatro grupos (`searchDialog.ts:49-54`).
- **Tipo:** memoria (ausencia).
- **Qué falta:** una entrada con ámbito, categoría, estado, fuente, autor y fecha. La propuesta de ubicación está en §3.

### H6 · El vocabulario de deploy choca con «operación en curso» [V]

- **Evidencia:**
  - Una espera `deploy` cumplida se lee «deploy de abc1234 · deploy en curso» (`waitModel.ts:170-175`). Lo que significa es «el servidor ya corre ese commit» (Ajustes: «Se cumple cuando este Shared Terminal corre ese commit o uno posterior.», visto en el render).
  - Una espera vencida dice «El deploy de ddddddd no llegó en 24 h: no se sabe qué versión corre el backend.» (Pendientes, visto).
  - Durante un reinicio del backend, la única señal es la barra «Sin conexión con el servidor · reintentando…» (STA-10). No dice que es un deploy.
- **Causa raíz:** el deploy existe solo como espera de un agente, no como operación (hallazgos 7 y 8 de 5.5).
- **Tipo:** infraestructura + texto.
- **Alternativas:**
  1. **(recomendada)** Sin superficie nueva:
     - El resultado cumplido pasa a decir «ya corre» (en vez de «deploy en curso»).
     - Si 6B/6C crean un estado de operación de deploy, la barra de STA-10 cambia su texto mientras dura: «El servidor se está actualizando (abc1234) · reintentando…». Al volver, una nota del sistema en el tema del pedido dice «deploy de abc1234 · terminó · ya corre» o «falló verify». Lo retenido sigue en Pendientes como hoy.
     - Costo: un texto; la barra depende de un dato que el cliente pueda leer antes del corte.
  2. Una página de operaciones. Es un dashboard: descartada.
- **Criterios:**
  - Un deploy en curso no se lee como «sin conexión» a secas.
  - Uno terminado se lee en el tema del pedido.
  - Uno que falló verify queda en Pendientes hasta que la persona lo da por visto (hallazgo 8).
- **Candidato a bug (texto, chico):** «deploy en curso» para un deploy cumplido (`waitModel.ts:175`).

### H7 · Un proceso que retiene el lugar no dice qué es [V]

- **Evidencia:**
  - «ocupado en «X» · proceso en curso» y «dejó un proceso abierto…» (`acpModel.ts:441-463`, `:1074-1078`).
  - `heldBy` trae solo tema, trabajo y desde cuándo (`backend/src/acp/agents.ts:327-332`).
  - El rail de Trabajos no muestra procesos.
- **Causa raíz:** `ST-PERSISTENT` es texto del modelo y queda en el runner (hallazgo 6).
- **Tipo:** límite del runtime / contrato.
- **Alternativas:**
  1. **(recomendada, depende de 6D)** Cuando la señal sea estructurada, la fila del trabajo en el rail suma una línea gris: «proceso: servidor de vista previa · :20010 · desde 10:12», con «Herramientas ›» (Procesos ya existe en Herramientas).
  2. Nada en la UI mientras siga siendo texto.
- **Criterios:**
  - Desde el rail se ve qué retiene a un agente, en una línea.

---

## 3. Dónde viviría el conocimiento

### Operaciones a soportar

Consultar, buscar, filtrar (ámbito: global / proyecto / agente; categoría; estado: vigente / por verificar / reemplazada / invalidada), agregar, editar, invalidar, eliminar e ir a la fuente (mensaje, tarea, PR, archivo).

### Tres ubicaciones evaluadas

| | A · Página «Conocimiento» del proyecto (junto a Biblioteca y Guardados) | B · Solo un grupo en Búsqueda | C · Una pestaña dentro de Biblioteca |
|---|---|---|---|
| **Consultar / filtrar** | Sí: lista con filtros como Biblioteca (`select` de Ámbito, Categoría, Estado y Autor) | No hay lista para recorrer: solo resultados de una consulta | Sí, pero los filtros de archivos (Tipo, Tema) no aplican |
| **Buscar** | Campo propio, y además grupo en Búsqueda | Sí (FTS) | Campo propio |
| **Agregar / editar / invalidar / eliminar** | En la página (CMP-14, CMP-16) | No tiene dónde: una búsqueda no es un lugar para editar | Mezcla acciones de archivo con acciones de entrada |
| **Ámbito de agente** | Filtro «@agente» + un enlace desde Ajustes del agente | — | Filtro de autor (no es lo mismo: autor ≠ ámbito) |
| **Ámbito global** | Sus entradas aparecen en todo proyecto, marcadas «global» | Sí | Raro: Biblioteca es por proyecto |
| **Teléfono** | Una pestaña más en la fila de accesos del rail (hoy tres) | Nada nuevo | Nada nuevo, pero una lista mixta en 390 px |
| **Semántica** | Clara: «lo que el equipo sabe» | Implícita | Confusa: un archivo inmutable y una entrada con estado se ven igual |
| **Costo estimado [E]** | Una página (receta CMP-15 + filtros de `sharedLibrary.ts`), un acceso en el rail y un grupo en Búsqueda | El más bajo, pero incompleto | Medio, y deja deuda semántica |

### Recomendación: A + el grupo de Búsqueda, y un enlace (no una pestaña) desde el agente

1. **Página «Conocimiento»** en `#/projects/<pid>/knowledge`. Cuarto acceso del rail: Tablero · Biblioteca · Guardados · Conocimiento. Copia la estructura de Biblioteca: encabezado, campo de búsqueda, filtros como `select` y lista con filas CMP-11.
   - **Fila:** arriba el título (`--fs-m`). Abajo, en gris, ámbito · categoría · autor · fecha y el **estado como chip `bare`**:
     - vigente → `tone-ok`
     - por verificar → `tone-warn`
     - reemplazada / invalidada → `tone-off`, con «por ‹título›» enlazado si la reemplazó otra.
   - **Detalle:** el texto (markdown, como un mensaje), la **fuente** como enlace (mensaje / tarea / PR / archivo, con las rutas que ya existen) y el historial corto (creada, editada, verificada, reemplazada, invalidada: quién y cuándo).
   - **Por defecto la lista muestra vigentes y por verificar.** Reemplazadas e invalidadas quedan detrás de «Ver reemplazadas e invalidadas (N)» (el contador de inventario de STA-11).
   - **Ámbito:** el filtro tiene «Todos», «Proyecto», «Global» y uno por agente. Las globales aparecen en todos los proyectos con el chip «global». Editarlas desde cualquier proyecto avisa «Se cambia en todos los proyectos».
2. **Búsqueda:** un quinto grupo, «Conocimiento», sobre el mismo FTS. Muestra estado y ámbito en la línea gris. Invalidadas, solo con el filtro.
3. **Ajustes del agente:** no lleva una cuarta pestaña. En la pestaña Instrucciones, junto a «También leen: CLAUDE.md del proyecto ›», suma «Conocimiento de @arq ›», que abre la página filtrada por ese agente. Así hay una sola lista y una sola implementación (principio 3 de DESIGN.md: una forma por significado). Una pestaña que repita la lista sería un componente «parecido».
4. **Teléfono:** a 360 px, cuatro accesos de 44 px entran (≈ 82 px cada uno). Si «Conocimiento» no entra al 125 % en una línea, el rótulo pasa a «Saber» o a dos líneas. Se decide midiendo en 6G, no ahora. [E]

**Nombre:** «Conocimiento» (la palabra del owner). Evito «Memoria», que en esta app ya significa RAM (Resumen avisa de memoria, `#1179`).

### «Convertir este mensaje en conocimiento» — sí, como una acción del ⋯ del mensaje

- **Dónde:** en el ⋯ del mensaje, debajo de «Guardar»: «Guardar como conocimiento…». Los puntos suspensivos avisan que abre un diálogo (CMP-4).
- **Qué hace:** abre un diálogo prellenado, no guarda al toque.
  - Título: la primera línea.
  - Texto: el del mensaje, editable, porque **la persona condensa**: un mensaje casi nunca es una entrada tal cual.
  - Ámbito: el proyecto del tema por defecto.
  - Categoría.
  - **Fuente: el mensaje, fija y visible** («Fuente: mensaje de @arq en «Rediseño de UI/UX», 14 dic 10:15»).
  - Estado inicial: «vigente» si la crea la persona; «por verificar» si la propone un agente o si la fuente es externa (R3).
- **Diferencia con Guardar:**

  | | Guardar | Conocimiento |
  |---|---|---|
  | Para quién | la persona | el equipo (los agentes lo recuperan) |
  | Qué guarda | un puntero al mensaje | un texto propio, con la fuente como enlace |
  | Estado | no tiene | vigente / por verificar / reemplazada / invalidada |
  | Si el mensaje se borra | «ya no existe» | la entrada sigue; la fuente dice «ya no existe» |

  El diálogo lo dice en una línea fija al pie: «Los agentes no leen tus guardados; esto sí.».
- **Desde una decisión:** el mismo gesto sirve en una respuesta a una pregunta (Pendientes / el hilo), donde la fuente es la pregunta.
- **Por qué no un toque sin diálogo:** una entrada sin condensar es ruido que después se recupera como si fuera autoridad (R2).

### Boceto de baja fidelidad (texto)

```
Conocimiento                                   Plataforma web
[Buscar…………………]  Ámbito [Todos ▾]  Categoría [Todas ▾]  Estado [Vigentes ▾]   + Nueva
14 entradas
─────────────────────────────────────────────────────────────────────────────
El deploy se verifica con «Este servidor»                              12 dic
proyecto · decisión · @arq · ● vigente
─────────────────────────────────────────────────────────────────────────────
Los e2e corren en la imagen de Playwright, no en el host               10 dic
global · procedimiento · Vos · ● vigente
─────────────────────────────────────────────────────────────────────────────
El puerto 3001 lo usa el backend de desarrollo                          9 dic
@dev · hecho · @dev · ● por verificar          (ámbar: lo propuso un agente)
─────────────────────────────────────────────────────────────────────────────
Ver reemplazadas e invalidadas (3)
```

---

## 4. Continuidad visible con las piezas actuales

Regla general: **ampliar los motivos y las filas que existen.** Ninguna superficie nueva.

| Qué mostrar | Dónde (pieza existente) | Texto propuesto [E] |
|---|---|---|
| **Arrancó solo** | Nota del sistema en el tema (`waitNoteEl`), Historial de la tarea y sufijo en «Ahora» | «Shared Terminal · @dev sigue con #22 porque se cerró #21 · Tarea ›» · Historial: «Shared Terminal despachó a @dev: se cerró #21» · Ahora: «@dev trabajando en «X» desde 10:11 · siguió solo» |
| **Trabajo autorizado en cola** | Sufijo de STA-14 (H1); fila «Continuidad» en el detalle (H3) | «disponible · 2 tareas listas» · «Continuidad: puede empezar sola» |
| **Nada accionable (inactivo correcto)** | «disponible» sin sufijo; en Resumen, la cabecera del proyecto ya dice «Sin tareas abiertas» | «disponible» (y nada más: el silencio es la señal correcta) |
| **Parado por error** (≠ inactivo) | Lo que ya existe: «ejecución interrumpida» (`err`), «sin señal», «la sesión de @x está detenida», retenidos en Pendientes; más H1 (detenida ≠ disponible) | sin cambios, salvo H1 |
| **Pausar la continuidad** | **Ajustes del proyecto, una sección «Continuidad» calcada de Automatización**: Apagada / Observando / Activa, con la misma ficha y el mismo «Detener todo» de admin en todo el servidor | «Observando: registra qué tarea habría empezado cada agente; no despacha nada.» · En el Equipo del rail, si está en pausa y hay tareas listas: encabezado plegado «en pausa» en `--c-muted` |
| **Deploy en curso / terminado** | Barra de STA-10 (texto) + nota del sistema en el tema (H6) | «El servidor se está actualizando (abc1234) · reintentando…» · «deploy de abc1234 · ya corre» |

**Por qué el modo «Observando» para la continuidad:** es la misma escalera que se usó para Automatización en 5C, donde funcionó para calibrar sin riesgo. Deja medir cuántos arranques habría por día antes de que generen ruido (R1). La persona ya conoce las tres palabras.

**Interruptor por agente:** no lo recomiendo en esta etapa. Un proyecto con un agente que no debe seguir solo se resuelve dejando sus tareas sin «puede empezar sola» (H3). Si 6H muestra que hace falta, va en General de Ajustes del agente, como un campo CMP-16 más. [E]

---

## 5. Riesgos de UX

| # | Riesgo | Mitigación propuesta |
|---|---|---|
| **R1** | **Avisos de continuación que entrenan a ignorar.** Si cada arranque marca el tema con novedades o suma a Pendientes, en una semana la negrita deja de significar algo. | Un arranque automático **no** cuenta como novedad (STA-11) ni va a Pendientes. Se ve como una línea en la voz del sistema (escalón 1 de STA-12). Lo que sí es novedad es su **resultado**, como hoy. Solo sube de escalón lo que falla o queda retenido. Empezar en «Observando» y medir arranques/día antes de activar. |
| **R2** | **Conocimiento que parece autoridad sin serlo.** Una entrada «vigente» puede leerse como una orden, y un agente puede citarla como permiso. | Estado siempre visible (chip, nunca solo color: COL-3). Fuente siempre visible y enlazada. La línea fija al pie de la página: «El conocimiento informa; no autoriza. Lo que un agente puede hacer lo deciden las tareas y vos.». Lo que propone un agente entra como «por verificar». Ninguna acción de la UI se habilita por una entrada. |
| **R3** | **Contenido de origen externo mostrado como confiable.** Un texto de GitHub (título de PR, log) convertido en conocimiento. | La fuente externa se marca «origen externo» en la fila y en el detalle. El texto pasa por `externalText` y no tiene enlaces activos salvo los que construye el backend (como en 5C B2). Entra siempre como «por verificar», y solo la persona lo pasa a «vigente». |
| R4 | **Densidad en el teléfono.** Un cuarto acceso en el rail, y sufijos largos en STA-14 («disponible · 2 tareas listas, en pausa»). | Los sufijos ya tienen `short` en `teamState` (`acpModel.ts:461`): definir uno corto por caso. Verificar 360 px y 125 % en 6G (RSP-3, RSP-4). |
| R5 | **Presbicia.** Las líneas grises de estado y ámbito en `--fs-xs` sobre `--c-surface`. | Nada por debajo de `--fs-xs` (TYP-2). El estado va en chip con palabra y la categoría en texto, no en un color. Contraste ≥ 4,5:1 en `--c-muted` sobre los tres fondos (A11Y-1). |
| R6 | **Dos verdades.** Que «Ahora», el sufijo de STA-14 y la fila «Continuidad» calculen «lista» cada uno a su manera. | Una sola regla en el backend (6B) y la UI solo la nombra (principio 6, verdad del servidor). Un test compara las tres superficies, como `queue.sqlite.test.ts` hace con `waitReason`. |

---

## 6. Requisitos permanentes para 6G

- **Legibilidad:** TYP-1/TYP-2, COL-1/COL-3 y A11Y-1. Nada por debajo de `--fs-xs`, y ninguna señal solo por color.
- **Invariantes:**
  - INV-1/INV-2: la página Conocimiento es una página de proyecto, no toca el terminal.
  - INV-6: `textContent`; el markdown, por el renderizador existente.
  - Los textos de agentes pasan por `redactSecrets`, y los de afuera por `externalText` (CLAUDE.md, invariantes).
- **Teléfono:** áreas ≥ 44 px (SPC-3, MOB-4), inputs a 16 px y el diálogo «Guardar como conocimiento…» como hoja a pantalla completa ≤ 600 px, igual que Plantillas (DEC-32).
- **Decisiones nuevas que 6G deberá registrar en DESIGN.md §15:**
  - el sufijo «· N tareas listas» de STA-14 (no es una palabra nueva, pero cambia lo que dice «disponible»);
  - la página Conocimiento (CMP nueva sobre la receta CMP-15);
  - el modo de la Continuidad, calcado de Automatización.

---

## 7. Candidatos a bug (para que @architect los abra donde corresponda)

1. **«disponible» con la sesión detenida y sin cola** (`acpModel.ts:473-485`). El agente se lee disponible en verde mientras la fila del destinatario dice «la sesión de @x está detenida». *Necesita verificación en el render:* el mock de la sonda no reflejó la sesión detenida en el avatar.
2. **«deploy en curso» para una espera `deploy` cumplida** (`waitModel.ts:175`). Significa «ya corre ese commit». Texto propuesto: «ya corre».

## 8. Dependencias

| Lo de este documento | Necesita |
|---|---|
| H1 sufijo «tareas listas», H3 fila Continuidad, H4 razón en «Ahora», Continuidad en Ajustes | 6B: la regla de «lista», el modo por proyecto, el código de por qué no sigue |
| H2 nota «sigue con #N porque…» | 6B: el motivo de arranque estructurado en el mensaje |
| H6 barra de deploy | 6B/6C: un estado de operación de deploy legible por el cliente |
| H7 proceso retenido | 6D: la señal estructurada que reemplaza a `ST-PERSISTENT` |
| §3 Conocimiento | 6E: el modelo (ámbito, categoría, estado, fuente, historia) y su FTS; 6F: qué se recupera, así «qué información se recuperó al empezar» puede contestarse con una línea en la nota de arranque («recuperó 3 entradas ›») |

— `@designer` (Shared Terminal)
