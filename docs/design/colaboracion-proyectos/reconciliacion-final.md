# Colaboración entre proyectos — Reconciliación final de la propuesta

> **Estado:** reconciliación de la propuesta v3.1 con lo aprobado y construido después (tarea #1855 de
> la épica #1851, pedido de la persona #15511, 2027-01-02). **No autoriza ni implementa nada:** de esta
> iniciativa solo estuvo autorizada la Etapa 0. Donde este documento y los anteriores difieren, vale
> este; la propuesta y el informe quedan como historial.
> **Concilia:** [`propuesta.md`](./propuesta.md) v3.1 («P»), [`decisiones.md`](./decisiones.md) («DEC»),
> [`etapa-0/informe-etapa-0.md`](./etapa-0/informe-etapa-0.md) («E0»), con 8C y 8C.1
> ([`spec-8c1.md`](../etapa-8/spec-8c1.md)), la revisión del Manager
> ([`reconciliacion.md`](../etapa-8/revision/reconciliacion.md) §3: «REC») y la especificación de
> continuidad ([`spec-continuidad.md`](../etapa-8/spec-continuidad.md), en `main` desde `d2b81f77`: «CONT»).
> **Marcas:** **[C]** leído en el código de `main` en `51834bd7` (nada se corrió) · **[P]** decisión de
> la persona · **[D]** decisión de este documento · **[S]** sin verificar. Nombres genéricos
> («Producto A», «Marketing», «Multimedia»).

## 1. En una pantalla

**Sigue igual.** El modelo: un pedido entre proyectos es un mensaje en un tema del proyecto que lo
recibe, permitido por una relación dirigida que escribe solo la persona; un solo salto; nada de
tableros compartidos, tipos de proyecto ni agentes en varios proyectos (P §0, §2.1, §3.4, §10). Las
trece decisiones D1–D13 **[P]** y los resultados de la Etapa 0.

**Ya está construido, por 8C y 8C.1** (en `main`) **[C]**:

- la columna de vuelta de la respuesta (`reply_conversation_id`) y el trigger de respuesta que la
  respeta (v68, ajustado en v69);
- el tema de origen que no se archiva con un pedido afuera (`request-out`, que mira esa columna y
  no quién pidió);
- un objetivo por pedido **y proyecto** (el `origin-other-project` de P §4 ya no existe);
- el responsable del proyecto (`projects.lead`), su selector en Ajustes del proyecto y el error
  `no-lead`;
- la nota de origen en el tema del proyecto destino y un método de revocación que hace fallar lo
  pendiente y avisa (hoy, atado a la lista del Manager).

**Lo va a dejar construido continuidad** (CONT §14.1; especificado, sin implementar):

- **una función** para «el tema derivado de un pedido» (abrir uno o continuar el que quien pide ya
  originó), con sus comprobaciones en la sentencia del envío;
- la **descripción por proyecto** que propone el responsable y acepta la persona (CONT §6.2);
- el **pendiente único** (CONT §7), que esta iniciativa no toca.

**Cambia:**

1. La Etapa 1 deja de ser «seis PR con uno delicado»: lo delicado (la respuesta escrita en otro tema
   y otro proyecto) ya está en `main`. Le queda **la autorización entre proyectos** y poco más (§4).
2. La descripción es **del proyecto**, no de cada agente: se retira `acp_agents.description`
   (P §2.3).
3. El destino por defecto pasa a ser **el proyecto** (su responsable), como en el Manager. Si además
   se puede nombrar a un especialista es una decisión de la persona (§6, decisión 2).
4. El trigger de respuesta hoy acepta la vuelta a otro tema **solo si el proyecto está en la lista
   del Manager** **[C]**: la Etapa 1 le suma la relación como segunda autorización. Es la única
   pieza compartida que la Etapa 1 vuelve a tocar.

**Lo que esta iniciativa agrega de verdad** sobre lo que la persona ya tiene: hoy ella puede llevar
un pedido a cualquier proyecto a través del Manager. Colaboración entre proyectos es que **un agente
de un proyecto le pida a otro proyecto sin pasar por ella ni por el Manager**, dentro de lo que ella
autorizó de antemano.

## 2. Pieza por pieza

| Pieza de la propuesta | Estado | Cita |
| --- | --- | --- |
| Relación dirigida `project_links`, solo de la persona, no transitiva, sin terceros | **Vigente**, sin construir | P §2.1; D1 |
| Un solo permiso; poder separar «leer» de «pedir» más adelante | **Vigente.** El Manager ya separa leer de encargar (`can_send`, v68) **[C]**: es el antecedente, no una pieza común | D1; #14754 punto 4 |
| Responsable del proyecto, elegido por la persona | **Ya cubierta** (8C) | P §2.2; D9; v68 |
| Descripción de una línea **por agente** | **Se retira.** La reemplaza la descripción del proyecto | P §2.3; CONT §6.2 **[P]** |
| `st agents` con los agentes de los proyectos relacionados | **Cambia**: depende de la decisión 2 de §6. Sin nombrar especialistas, no hace falta | P §2.3; CONT §6.1 |
| Pedido escrito en un tema del destino («tema derivado») | **Ya cubierta** en su mecánica; falta el camino para un agente común | P §3.1; REC §3.1 |
| Un tema derivado por (tema de origen, proyecto); un segundo pedido cae en el mismo | **Vigente**, sobre la función común de continuidad, con **su** regla por defecto | P §3.1; CONT §14.1; REC §3.3 |
| `conversations.origin_conversation_id` y su índice único | **Vigente**, en la migración de la Etapa 1. Continuidad no la agrega | CONT §14.1 |
| La respuesta vuelve al tema de origen | **Ya cubierta** (v68). **Cambia** una condición del trigger: la relación como segunda autorización | P §3.1 punto 4; `migrations.ts` v68, v69 **[C]** |
| El tema de origen no se archiva con un pedido afuera | **Ya cubierta** (`request-out`) | P §3.2; `conversations.ts` **[C]** |
| Objetivo propio de quien ejecuta (origen por mensaje y proyecto) | **Ya cubierta** (v68) | P §4; `revision-viabilidad.md` §5 |
| Revocar o archivar hace fallar lo pendiente y avisa | **Vigente, como lo hace 8C [C]:** la autorización se comprueba en la propia sentencia del envío, y lo que ya había llegado se hace fallar **después** de cambiar la fila, en sentencias aparte e idempotentes (`agents.ts:2280-2337`). Eso se generaliza a la relación, no se duplica. La transacción única de P §3.3 **no** se pide como requisito nuevo **[D]** | P §3.3; REC §3.3 |
| Respuesta posterior a revocar: aviso fijo, no el texto | **Vigente, y cambia a 8C.** Hoy, tras revocar, un pedido en curso que termina bien **no le deja nada** al tema de origen: la respuesta no se escribe y el aviso de «no terminó» solo cubre lo que estaba en cola o terminó fallido, cancelado o incierto (leído por `@qa` en `main` `9b64913e`) **[C]**. Un solo comportamiento para las dos rutas, con aviso fijo: **también cambia lo que hoy ve el Manager**, y por eso va en la decisión 5 de §6 | DEC §3.3; E0 §8 ajuste 1 |
| «Ejecución ajena»: un salto, también por el tablero y por el camino de vuelta | **Vigente**, sin construir. No puede apoyarse solo en qué sesión actúa | P §3.3, §3.4; E0 §7 |
| Camino de vuelta (el servicio le escribe a quien pidió) | **Cambia**: fuera del primer release; se decide con el piloto (§6, decisión 3). Para el Manager sigue cerrado | P §3.1 punto 5; REC §3.4 |
| Encabezado con el proyecto de origen; encabezados falsos neutralizados | **Vigente**; el encabezado del Manager ya lleva origen, se extiende | P §3.2, §3.3 |
| Lectura de archivos del pedido por relación | **Vigente**, sin construir | P §5; DEC §3.2 |
| Origen en el conocimiento, y no ofrecerlo automáticamente | **Vigente**, sin construir | P §7; E0 §8 ajuste 2 |
| `tasks.blocked_project_id` y `st task block --project` | **Vigente**, sin construir | P §4 |
| Cierre del mensaje directo entre proyectos | **Vigente**, primero y separado; espera decisión | D5; E0 §5 |
| `st send --project` | **Ya cubierta** para el Manager; se abre al agente común con relación | P §2.2; CONT §3.1 |
| Interfaz: relaciones en Ajustes, temas derivados en el de origen | **Vigente**. La nota de origen del tema destino ya existe (8C) | `ux.md`; D1 |
| Manager: ver los pedidos entre proyectos en `st overview` | **Vigente**, chico, al final | P §9 |
| Manager que encarga (8C) «sobre la Etapa 1» | **Se retira** de este plan: se hizo antes y es la base | P §9, §13; #14754 **[P]** |
| Contexto publicado (Etapa 2), `--task` a través de una relación y segundo salto (Etapa 3) | **Vigentes**, postergados con su condición | P §6, §13; DEC §2 |
| Secretos del servicio por relación (D4), medios grandes (D7), acciones externas (D10) | **Vigentes como política**; no se construyen | DEC §2 |
| Memoria por directorio de producto; repo local con commit vacío para equipos sin repo | **Se retiran** del texto: el laboratorio mostró que no dan lo que prometían | E0 §6.1, §4; §8 ajuste 5 |
| Aclaraciones con tope entre el Manager y un equipo (paso 1) | **No es de esta iniciativa**: vive en el camino del Manager. Entre agentes de dos proyectos acotan la profundidad y las rondas de la cadena | CONT §4.2, §14.1 |

## 3. Qué aportó la Etapa 0, y qué quedó abierto

Resultados reales (épica #1685, 11 de 12 tareas hechas; E0 dice quién comprobó qué):

- **Frontera actual fijada en tests** (24 escenarios; `crossProject.sqlite.test.ts`): 4 casos que se
  conservan y 11 que la Etapa 1 cambia a propósito. Es la red de la Etapa 1 (E0 §1).
- **Dentro de un agente no hay aislamiento técnico entre productos**, medido: lo único que separa
  el contexto es la sesión por tema. La memoria por producto no sale por directorios (E0 §2, §3).
- **Un equipo sin repositorio ya trabaja en temas**; le faltan los trabajos aislados (E0 §4).
- **El mensaje directo entre proyectos** se evaluó como defecto, SHOULD-FIX, a cerrar primero (E0 §5).
- **Un defecto de aislamiento entre sesiones simultáneas de un mismo agente** (#1696), anterior a
  esta iniciativa; su detalle está fuera del repositorio (E0 §7).

Lo que no se hizo ahí:

- **Las pruebas de la relación** (revocar durante un envío, primer pedido simultáneo, archivos): la
  tabla no existe. Son los tests de la Etapa 1 (`inv-aislamiento-riesgos.md` §7.1).
- **La medición de uso del directo** (#1698) no se corrió: el operador no lee la base.
- **Las siete decisiones de E0 §12 no tienen respuesta registrada** en el tablero ni en el
  conocimiento del proyecto. Están en §6.
- **La versión 3.2 de la propuesta** no se escribió. Este documento la reemplaza **[D]**.
- Sin verificar con un modelo real ni con Docker: los textos para equipos sin repo y la recreación
  del contenedor (E0 §2, §4).

## 4. Etapa 1 mínima, sobre la base común

**Orden [D]:** después de que el PR B2 de continuidad esté en `main` (deja la función del tema
derivado), y **en un release de backend propio, posterior al de continuidad**. La Etapa 1 no entra en
ese release ni lo frena. **La excepción es X0:** solo cierra un camino y no tiene migración; si la
persona lo aprueba, entra en el próximo release de backend que salga después de su respuesta (hoy
sería el de continuidad). La migración de la Etapa 1 toma el número siguiente al de continuidad
(v71) y se renumera antes de mergear si otro PR lo tomó.

| PR | Qué agrega | Talla | Ya no incluye |
| --- | --- | --- | --- |
| **X0** Cierre del directo | Una condición en la ruta del envío y los 11 tests invertidos. Sin migración | S | — |
| **X1** Autorización | Migración: tabla de relaciones con su borrado al archivar, `origin_conversation_id` con su índice único, origen en el conocimiento, `blocked_project_id`, y el trigger de respuesta con la relación como segunda autorización. Ruta de la persona para crear y quitar relaciones; quitar la fila y después hacer fallar lo que ya había llegado, con la relación comprobada en la propia sentencia de cada envío (el método de 8C, generalizado) | M | Responsable, columna de vuelta, índice de objetivo |
| **X2** Pedir | `st send --project` desde un tema de un agente común: la función común con la regla «continuar el derivado de (tema de origen, proyecto)» y la relación comprobada en el propio envío. Encabezado con origen. Ejecución ajena: un salto, también por el tablero | M | Tema en el destino, vuelta de la respuesta, `request-out` |
| **X3** Revocar y leer | Aviso fijo tras revocar; lectura por relación de los archivos del pedido; el conocimiento de origen ajeno no se ofrece solo | S–M | — |
| **X4** Interfaz | Relaciones en Ajustes del proyecto, diciendo qué concede cada una (D1); temas derivados en el de origen; la espera a otro proyecto en el tablero | M | Selector de responsable, nota de origen, descripción |
| **X5** Camino de vuelta | Solo si el piloto lo pide | S–M | — |

- **Regla por defecto: negar.** Sin relación, `recipient-other-project` como hoy. Ningún proyecto
  existente recibe una relación por la migración; la lista del Manager no es una relación ni la
  crea (P §2.1, §3.3).
- **Cada autorización vale solo para su camino:** el trigger acepta la vuelta por la lista del
  Manager **o** por la relación. Un caso de test por cada cruce: revocar una no la sostiene la otra.
- **X1 a X3 salen juntos**, o no se crean relaciones en producción hasta X3 (P §13). X0 no depende
  de nada. El rollback conserva su compuerta: primero se quitan las relaciones (P §13).
- **Retirar lo reemplazado [P]:** al salir X0 se borra el camino directo entre proyectos y sus
  tests de «cambia en la Etapa 1»; al generalizar la revocación no queda un segundo método.
- **Piloto:** el de E0 §10, sin cambios (laboratorio → una relación real en un sentido → ampliar),
  con el agente que recibe en un solo slot.

## 5. Reglas de aislamiento que no se negocian

1. **Un proyecto no lee a otro.** Tablero, conversaciones, conocimiento interno, código y secretos
   de un proyecto no se abren por una relación. Lo que otro proyecto puede leer es lo que se le
   mandó en un pedido, los archivos nombrados en él y, más adelante, lo publicado a propósito
   (P §5, §6; D8).
2. **Nada privado cruza.** Una relación no transporta secretos (`chain-outside-project` no cambia,
   en los dos sentidos), ni la conversación privada de la persona con el Manager, ni lo que el
   Manager leyó en un tercer proyecto (P §3.3; CONT §8, §12).
3. **La relación la escribe solo la persona**, es dirigida, no transitiva y se relee en cada envío y
   en cada lectura. La descripción de un proyecto es información: **nunca concede un permiso**
   (P §2.1; CONT §6.2 **[P]**).
4. **Un pedido de otro proyecto no lleva autoridad:** aprobar, contestar una pregunta formal, dar un
   GO, publicar o gastar siguen siendo de la persona, en el proyecto que ejecuta (P §3.3; D10).
5. **Después de revocar no cruza nada nuevo.** Revocar corta el acceso, no el recuerdo: lo que el
   otro equipo ya leyó queda en su sesión (DEC §3.3).
6. **Un salto.** Desde un pedido ajeno no se le escribe a un tercer proyecto, tampoco por el tablero
   ni por la respuesta (P §3.4; D2).
7. **Separación organizativa no es aislamiento.** Donde un dato no pueda mezclarse, la respuesta es
   un agente por producto, decidido por tipo de trabajo y de dato (D3; E0 §3).
8. **El detalle de un defecto de aislamiento o autorización sin resolver no va al repositorio** ni a
   un PR: va por archivo compartido. Al escribir este documento no encontré ninguno nuevo; el
   conocido (#1696) sigue abierto y su detalle sigue fuera del repo.

## 6. Decisiones para la persona

**Pendientes** (una línea cada una; mi recomendación en negrita):

1. **¿Se cierra el mensaje directo entre proyectos (X0) sin correr la medición #1698, y entra en el
   próximo release de backend?** **Sí.** Hoy ese release sería el de continuidad. Desde 8C hay un
   camino visible para llevar un pedido a otro proyecto, el Manager; y la medición pide una acción
   en la computadora que no cambia la recomendación.
2. **¿Un pedido entre proyectos va solo al proyecto (su responsable), como los del Manager, o
   también a un especialista por nombre?** **Solo al proyecto en la Etapa 1.** Es un solo camino
   para las dos iniciativas y no expone la lista de agentes. Cambia la condición de D9 («no es
   intermediario obligatorio») para la primera versión; nombrar especialistas se reabre con el
   piloto.
3. **¿El camino de vuelta (el equipo que recibe le escribe a quien pidió) queda fuera del primer
   release?** **Sí.** La respuesta ya vuelve sola; se decide con los casos del piloto.
4. **¿El defecto #1696 se acepta como riesgo residual con las condiciones del piloto, o se corrige
   antes?** **Aceptarlo con condiciones** (un solo slot en quien recibe, sin secretos ni
   credenciales de publicación o gasto) y reabrirlo antes de D4 (E0 §7).
5. **¿Se aprueban los ajustes de la Etapa 0 en bloque?** **Sí:** aviso fijo tras revocar (que
   pasa a valer también para el Manager: hoy no recibe nada en ese caso), el conocimiento de
   origen ajeno no se ofrece solo, memoria por producto por regla de uso, y no construir trabajos
   sin repositorio por ahora (E0 §12, puntos 4 a 6).
6. **¿Se autoriza la Etapa 1 con el alcance de §4 (X0 a X4), después de continuidad?** A decidir por
   la persona. Sus deploys siguen con GO propio.
7. **¿Con qué par de proyectos y en qué sentido se hace el paso 2 del piloto?** A decidir por la
   persona; **una sola relación, un sentido, contenido de bajo riesgo** (E0 §10).

**Ya tomadas:**

| Decisión | Mensaje |
| --- | --- |
| Dirección de la Fase 0 y D1–D13; solo la Etapa 0 autorizada | #14336 (DEC §1, §2) |
| El detalle de un defecto de aislamiento sin resolver no va al repositorio público | #14397 |
| 8C antes, construyendo una única base común; leer y encargar, separados; responsable adelantado | #14754 |
| El Manager encarga solo a proyectos; cada proyecto con responsable y descripción, que es informativa y no concede permisos | #15511 punto 5 |
| Pendiente único: el borrador de ejecución también en Pendientes; el GO de deploy no se mueve | #15511 punto 6 |
| Intercambios autónomos, paso 1 (dos seguidos, con procedencia); el paso 2, fuera | #15511 punto 7 |
| Esta iniciativa va después de continuidad, sobre la base común, y no espera a las investigaciones de runtime ni de arquitectura | #15511 |
| Contratos claros, operaciones existentes, y retirar lo reemplazado una vez validado lo nuevo | #15511 |

**Técnicas, tomadas acá y que se informan [D]:** este documento reemplaza a la versión 3.2 de la
propuesta; la revocación se generaliza como la hace 8C, sin transacción única; la Etapa 1
tiene su migración y su release propios, salvo X0; la tarea de backlog de 8C sobre el responsable como destino
de lo que llega de otros proyectos (#1761) se resuelve con la decisión 2.

## 7. Qué no se verificó

- **Nada se corrió.** Lo marcado **[C]** es lectura de `main`; CONT se citó desde la rama de su PR y
  `@qa` confirmó que el §14.1 de `main` dice lo mismo.
- Qué está desplegado: este documento habla de `main`, no de producción.
- Que la función común de continuidad admita la regla de esta iniciativa sin cambios: está
  especificada (CONT §14.1), no implementada. Se confirma al revisar el PR B2.
- Que no exista una respuesta de la persona a E0 §12 fuera del tablero y del conocimiento del
  proyecto: no recorrí el historial completo de mensajes.
- Las tallas de §4 son de diseño.

— `@architect` (Shared Terminal)
