# Revisión del Manager · Modelo conceptual

Tarea #1803 (épica #1799). Solo investigación y diseño: nada de esto está implementado ni
autorizado. Es una de tres piezas; las otras son
[`instrucciones-manager.md`](./instrucciones-manager.md) y [`reconciliacion.md`](./reconciliacion.md).
En los ejemplos el Manager es «Ada».

**Cómo leer las marcas.** **[C]** comprobado leyendo el código de `main` en `afe1aa6b` (nada se
corrió). **[D]** decisión de diseño que se propone. **[NV]** no verificado: lo confirma el informe
de implementación (#1800) o la batería con sesiones reales (#1802).

## Decisiones de la persona incorporadas (2027-01-01)

La persona aprobó la dirección (encargos como hilos que persisten, continuidad, pendientes
resueltos desde la conversación, pieza común con Colaboración entre proyectos) y adelantó
decisiones. **No autorizó implementar.** Dónde quedó cada una:

| Decisión | Dónde |
| --- | --- |
| La conversación es la experiencia principal; lo interno, invisible por defecto e inspeccionable. Actividad agrupada antes que un renglón por encargo | `reconciliacion.md` §1 y §2; el detalle visual es de #1801 |
| El Manager distingue solo entre conversar, consultar, pedir una investigación y delegar una ejecución; ella no elige modalidades | §1.7; `instrucciones-manager.md` §5 |
| Lo exploratorio no autoriza a comunicarlo; una idea privada se respeta hasta que ella lo cambie | §1.8 (regla de comportamiento y marca de conversación privada) |
| Tres clases de transmisión, con procedencia | `reconciliacion.md` §5.2 |
| Varios asuntos independientes del mismo proyecto en una conversación | §1.7 y §2 |
| Ampliación: sin nueva aprobación dentro del alcance; con aprobación si es material | §2 y `reconciliacion.md` §5.3 |
| Texto exacto a un toque; las confirmaciones dicen qué se autoriza; trazabilidad completa | `reconciliacion.md` §1 |
| Criterio propio alto, independiente de los permisos; identidad y personalidad configurables | `instrucciones-manager.md` §3.1, §4 y §5 |
| El 40 % más de contexto no descarta el texto; se decide con medidas por escenario resuelto | `instrucciones-manager.md` §7 |
| Sin interfaz transitoria de 8C.1 | `reconciliacion.md` §2 |

## 0. En una pantalla

1. Hoy el modelo de datos tiene **mensajes**, no encargos. Un «encargo» es una fila de
   `agent_messages` con adónde vuelve la respuesta; no existe como cosa propia **[C]**.
2. La conversación interna con un equipo (el tema del proyecto destino) **vive lo que dura un
   mensaje de la persona**: es una por mensaje raíz y proyecto. El mensaje siguiente de la persona
   es otra raíz, así que abre otro tema **[C]**. Ese es el origen de «cada continuación es una
   conversación nueva».
3. Dentro de un mismo mensaje de la persona **sí** hay varios intercambios posibles (hasta 5, con
   `--again`, en el mismo tema), incluso desde el turno en que llega la respuesta del equipo
   **[C]**. El protocolo lo presenta solo como «insistir» y le prohíbe al Manager contestar
   preguntas de agentes: ahí hay una parte que es **instrucciones**, no backend. La línea base de
   `@qa` (#1802) precisó cuál: transmitir una respuesta de la persona ya funciona; lo que falla
   es que el protocolo manda encargos sin contexto a un equipo que arranca cada vez en una sesión
   nueva. Una sola iniciativa abrió 10 temas en un proyecto.
4. Propuesta **[D]**: **el encargo es el tema del proyecto destino**, no un mensaje. No hace falta
   una tabla ni un estado nuevo (sí, con las decisiones de la persona, migraciones chicas que solo
   agregan columnas: la procedencia de lo transmitido, la marca de conversación privada y el
   Perfil; la continuidad misma no pide ninguna): hace falta que un mensaje posterior de la persona pueda
   **continuar** en un tema que el Manager ya abrió. Es un cambio chico de backend, y es la misma
   pieza que necesita Colaboración entre proyectos (ver la reconciliación).
5. Un pendiente es **informativo** (falta un dato) o **formal** (un acto de autoridad). El
   informativo lo puede llevar el Manager; el formal lo resuelve solo la persona, con un control
   propio que puede mostrarse dentro de la conversación con el Manager sin que el Manager gane
   ningún permiso.

## 1. Los seis conceptos

### 1.1 Conversación persona ↔ Manager (T)

| | |
| --- | --- |
| **Qué es hoy** | Una fila de `conversations` en el espacio personal. Una sesión del modelo por conversación, que conserva lo hablado. Cada mensaje de la persona es una **raíz** (`root_id` vacío) y todo lo que el Manager envía por él lleva esa raíz **[C]** (`managerSend.ts:78`) |
| **Qué contiene** | Varios temas, proyectos y encargos a la vez. Nada lo impide |
| **Qué falta** | Nada en datos. Falta que lo demás no dependa de la raíz: hoy «el pedido» es el mensaje, no el asunto. Y falta, en instrucciones, todo lo que hace a conversar (ver `instrucciones-manager.md`) |
| **Continuidad** | Dentro de la conversación: la sesión. Tras reiniciar el contexto o en una conversación nueva: `st encargos` (lectura del backend), la memoria nativa y el conocimiento del espacio personal **[C]**. Que eso alcance para «retomemos lo de la semana pasada» lo mide #1802 **[NV]** |

### 1.2 Conversación interna Manager ↔ equipo (X)

| | |
| --- | --- |
| **Qué es hoy** | Un tema del proyecto destino con `conversations.origin_root_id`. **Único vivo por (persona, raíz, proyecto)** **[C]** (`conversations.ts:416-440`, índice único parcial). El equipo lo trabaja como cualquier tema; la persona puede escribir ahí directamente |
| **Cuánto dura** | Lo que dura la raíz. Un mensaje nuevo de la persona al Manager sobre el mismo asunto abre **otro** tema: el equipo pierde el contexto del anterior (otra sesión) y la persona ve dos temas **[C]** |
| **Qué no admite** | El envío del Manager rechaza `conversationId` (`managerSend.ts:36`): no puede elegir un tema existente **[C]** |
| **Qué falta [D]** | Que sobreviva a la raíz: que un envío nacido de un mensaje posterior de la persona pueda caer en un X que el Manager ya abrió (§3) |

### 1.3 Encargo

| | |
| --- | --- |
| **Qué es hoy** | No existe como entidad. Es un mensaje del Manager con `reply_conversation_id` = T. `st encargos` y las tarjetas listan **mensajes** **[C]** (`agents.ts:2217-2231`) |
| **Qué debería ser [D]** | **El tema X con todos sus intercambios.** Un encargo se abre, recibe respuesta, se continúa, se retoma días después y se termina cuando la persona lo da por cerrado o X se archiva |
| **Por qué no una tabla nueva** | X ya tiene identidad, título, proyecto, destinatario, estado (vivo o archivado), sesión propia del equipo y lugar en la interfaz del proyecto. Una entidad «encargo» duplicaría todo eso y pediría sincronizarlo |
| **Qué falta** | (a) continuar en X desde otra raíz; (b) que `st encargos` y la interfaz agrupen por tema y no por mensaje; (c) un nombre estable para que la persona lo nombre: el título de X y su proyecto |

### 1.4 Mensajes e iteraciones de un encargo

| | |
| --- | --- |
| **Qué es hoy** | Dentro de una raíz: el primer envío y hasta cuatro `--again` al mismo proyecto, todos en el mismo X (`MANAGER_REQUESTS_MAX` = 5) **[C]**. El texto de un `--again` es libre: el backend no exige que repita el anterior **[C]** (`managerSend.ts:200-201`) |
| **Desde qué turno** | Un primer envío a un proyecto, solo en el turno que **es** el mensaje de la persona. Desde el turno de una respuesta o de un informe de recuperación, solo `--again` donde ya había encargado **[C]** (`manager-not-person-turn`) |
| **El problema** | `--again` mezcla dos cosas distintas: reintentar lo que falló y mandar algo nuevo al mismo tema. El protocolo solo nombra la primera |
| **Qué falta [D]** | Separarlas (§2). El reintento queda como está; el seguimiento pasa a ser un envío normal dentro de un X existente |

### 1.5 Pendiente

| | Informativo | Formal |
| --- | --- | --- |
| **Qué es** | Al equipo le falta un dato, una preferencia entre opciones equivalentes o una precisión de lo pedido | Un acto de autoridad: aprobar un alcance, un GO, aceptar un gasto o un riesgo, algo destructivo, una credencial, dar una tarea por hecha |
| **Qué es hoy en datos** | No existe aparte: va en el texto final del equipo, que es el resultado del encargo | `agent_questions` (pregunta a la persona), aprobación de alcance, GO. Rutas **solo de la persona**: todo token de agente se rechaza **[C]** (`routes/acp.ts:2708-2716`) |
| **Por dónde llega hoy** | Como respuesta a T; el Manager se la cuenta a la persona | Push «@agente te pregunta» y Pendientes **del proyecto**; no pasa por el Manager **[C]** (spec-8c1 §9.3) |
| **Quién lo resuelve [D]** | El Manager, si tiene el dato confirmado; si no, la persona **a través del Manager**, dentro del mismo encargo | **Solo la persona**, con su control. El Manager lo muestra y dice dónde; nunca lo contesta |
| **Qué falta** | Instrucciones (hoy «no respondés preguntas de los agentes» lo prohíbe entero) y continuidad (§3) | Mostrar ese mismo control dentro de T (interfaz + una lectura). La respuesta la sigue enviando el navegador de la persona por la ruta de hoy: el Manager no gana ningún permiso |

**Regla [D]: ante la duda, es formal.** Un equipo no puede volver informativo un pendiente formal
escribiéndolo en su texto final: si lo que pide es aprobar, gastar, desplegar o borrar, el Manager
lo presenta como decisión de la persona aunque venga redactado como una pregunta simple.

Que un agente le escriba al Manager sigue cerrado (`manager-owner-only`) y **no se propone
abrirlo** en esta revisión: la respuesta del equipo ya es el camino de vuelta (ver la
reconciliación, §3).

### 1.6 Trabajo formal

| | |
| --- | --- |
| **Qué es hoy** | El objetivo de un pedido en el tablero **del proyecto**, con alcance aprobado por la persona, sus tareas y sus trabajos. Uno por pedido y proyecto **[C]** (8C §4.5) |
| **Cuándo nace** | Cuando el equipo lo crea bajo un encargo que lo permite. Con 8C.1: solo bajo un encargo de **ejecución**, que sale con dos llaves de la persona (modo del proyecto y confirmación del texto) |
| **Qué no es** | Una consulta, una propuesta o una investigación. Esas son intercambios de un encargo y no dejan nada en el tablero |
| **Qué falta [D]** | Nada en datos. Falta el paso visible «de investigación a trabajo»: continuar el mismo encargo con un mensaje de ejecución (§2, fila 3) y, en la interfaz, un lugar propio para seguirlo (lo define `@designer`, #1801). El seguimiento es el tablero del proyecto, que el Manager ya lee; no se crea otro |

### 1.7 Asunto: varios del mismo proyecto en una conversación

Es el escenario que la persona marcó como fundamental. En una misma conversación con Ada, sobre
«Proyecto A», se habla del catálogo, de los pagos y del buscador. Son tres asuntos independientes:
cada uno tiene su intercambio con el equipo, se puede dejar, retomar días después e iterar, sin
mezclarse con los otros y sin abrir conversaciones separadas con el Manager.

**Un asunto es un encargo, y un encargo es un tema X.** Tres asuntos del mismo proyecto son tres
temas en ese proyecto. No hay un dato «asunto» aparte: el título del tema es su nombre.

| Cómo lo resuelve cada diseño | ¿Sirve para varios asuntos del mismo proyecto? |
| --- | --- |
| **8C hoy**: un tema por (mensaje de la persona, proyecto) | A medias. Separa los asuntos solo si cada uno nace en un mensaje distinto, y **no** los deja continuar: el mensaje siguiente abre otro tema. Dos asuntos del mismo proyecto en un solo mensaje («preguntale por los pagos y por el buscador») caen en un tema, mezclados, o el segundo se rechaza |
| **Colaboración entre proyectos**: un tema por (tema de origen, proyecto) | No. Toda la conversación con Ada es un solo tema de origen: los tres asuntos caerían en el mismo tema de «Proyecto A» |
| **Propuesta**: el tema es el hilo. Un envío nuevo abre un tema, a lo sumo un tema nuevo por mensaje de la persona y proyecto; `--continue` elige uno existente, un envío por (mensaje de la persona, tema) | Sí. Cada asunto tiene su tema; volver a uno es continuarlo. En un mismo mensaje se puede continuar varios asuntos del mismo proyecto y abrir **uno** nuevo |

Lo que esto le exige al Manager es **saber de qué asunto se habla**. Para eso tiene lo conversado,
`st encargos` (cada encargo con su título y su proyecto) y la regla de ambigüedad de §2.

**La regla, en una línea [D]: a lo sumo un tema nuevo por mensaje de la persona y proyecto; las continuaciones, una por (mensaje, tema).**

1. **Temas nuevos.** Cada mensaje de la persona abre a lo sumo un tema nuevo por proyecto. Es la
   regla de 8C, que no se toca:
   el índice único por (persona, raíz, proyecto) sigue igual y sigue sirviendo solo para ese
   primer envío nuevo. Un segundo envío nuevo al mismo proyecto en ese mensaje se rechaza y nombra
   el tema existente: así un turno cortado que reintenta no abre un tema de más ni hace trabajar
   dos veces al equipo.
2. **Continuaciones.** En ese mismo mensaje sí puede haber continuaciones a temas que ya existen
   del mismo proyecto (otros asuntos): un envío por (mensaje, tema), con `--again` hasta 5 por
   (mensaje, tema), más el tope por tema y por día.
3. **Límite conocido.** Un segundo asunto **nuevo** del mismo proyecto en el mismo mensaje
   («preguntale por los pagos y por el buscador», sin que ninguno exista) no se abre en ese turno:
   el Manager abre uno y le dice a la persona que el otro va en el mensaje siguiente. Abrirlo
   exigiría cambiar el índice, o sea una migración: queda en el backlog.

El escenario de la persona se cumple igual: varios asuntos del mismo proyecto conviven en una
conversación porque nacen en mensajes distintos, y desde ahí cada uno se continúa por su lado.

### 1.8 Conversar sin comunicar: lo exploratorio y lo privado

El Manager tiene cuatro modos y los elige él por lo que la persona dice; ella no selecciona nada:

| Modo | Qué es | Qué sale hacia un equipo |
| --- | --- | --- |
| **Conversar** | Pensar con ella, asesorar, cuestionar, desarrollar una idea | Nada |
| **Consultar** | Preguntarle a un equipo algo que sabe o puede leer | Un encargo de tipo consulta |
| **Investigar** | Pedirle a un equipo alternativas o una propuesta | Un encargo de tipo propuesta |
| **Ejecutar** | Delegar que se haga | Un encargo de tipo ejecución, con la confirmación de la persona |

- **Conversar es el modo por defecto.** Una conversación exploratoria no autoriza a comunicar su
  contenido: que una idea se haya hablado no la vuelve contexto de un encargo.
- **Una idea marcada privada** («esto todavía no se lo digas a nadie») no viaja a ningún equipo,
  ni entera ni como contexto, hasta que la persona lo cambie **expresamente**. El Manager la anota
  en su memoria para que sobreviva a un reinicio de contexto, y si un encargo posterior la
  necesitaría, pregunta antes.
- **Qué lo impone.** Es una regla de comportamiento, no una frontera: el backend no sabe qué es
  privado. Lo que sí impone: el Manager no envía nada fuera de un turno nacido de un mensaje de la
  persona; la ejecución no sale sin su confirmación; y el texto exacto de todo lo enviado queda a
  un toque.
- **La garantía dura, por conversación [D]** (adenda §9.4 de #1800, que se recomienda): una marca
  «privada» en la conversación con el Manager. **Ponerla** puede hacerlo el Manager cuando la
  persona se lo dice (es el sentido seguro: solo cierra); **quitarla** es solo un control de la
  persona, desde su navegador, nunca una interpretación del Manager ni algo que lea en un
  proyecto. Con ella, el backend rechaza todo envío de un turno de esa conversación. Es chica: una columna,
  un control en el envío y un interruptor. **Pide una migración**, así que va a la persona.
- **Lo que la marca no cubre** y sigue siendo comportamiento: una idea privada dentro de una
  conversación sin marcar, y lo que el Manager haya anotado en su memoria y use después en otra
  conversación. El backend no sigue el contenido de una conversación a otra. Por eso van las dos
  cosas: la marca para «esta conversación es privada» y la regla para «esta idea todavía no».
- **La interfaz no promete más que eso.** La marca de conversación se muestra como garantía porque
  lo es. Una idea suelta privada **no** se muestra como algo que el backend asegura: a lo sumo,
  como algo que el Manager anotó.

## 2. Reintento, continuación, ampliación o asunto independiente

La pregunta que decide es **qué cambia**, no cuánto tiempo pasó.

| Caso | Qué es | Señales | Dónde va | Qué ve la persona |
| --- | --- | --- | --- | --- |
| **Reintento técnico** | El mismo pedido otra vez porque el envío falló, quedó incierto o el turno se cortó. No hay intención nueva | El encargo está fallido o incierto; la persona no dijo nada nuevo | Mismo X, misma raíz. `--again`, y antes `st encargos` para no duplicar | Nada nuevo: el mismo intercambio, reintentado |
| **Continuación intencional** | La persona sigue el asunto sin cambiar qué se pide: elige una alternativa, contesta una aclaración, pregunta el porqué, pide más detalle | Referencia a lo anterior («la segunda», «eso», «lo que le pedimos»); mismo proyecto; encargo abierto o reciente | **Mismo X**, mensaje nuevo | Un intercambio más del mismo encargo |
| **Ajuste dentro del alcance** | Una aclaración, una corrección, una iteración o un requisito menor que no cambia lo aprobado | «Agregale…», «que además…», «corregí…» | **Mismo X**, un intercambio más | El mismo encargo. **Sin nueva aprobación** |
| **Ampliación material** | Cambia el objetivo, los costos, los riesgos, los permisos, la infraestructura o las responsabilidades de un trabajo ya aprobado | Lo mismo, pero lo pedido ya no entra en lo aprobado | **Mismo X**. El equipo pide la aprobación por el mecanismo de alcance que ya existe; el Manager se lo presenta a la persona como pendiente formal | El mismo encargo, con una aprobación que da ella |
| **Asunto independiente** | Otro asunto —aunque sea del mismo proyecto—, otro proyecto, o el anterior ya está cerrado | No refiere a nada abierto; cambia el tema o el equipo | **X nuevo** | Un encargo nuevo |
| **De investigación a trabajo** | La persona decide que se haga lo que se exploró | «Hagámoslo», «avancen con la segunda» | **Mismo X**, con un mensaje de tipo ejecución: borrador y confirmación de la persona (8C.1). El trabajo formal nace ahí | La confirmación del texto, y después el trabajo en su lugar propio |

**Quién juzga si una ampliación es material.** El equipo que lleva el objetivo: es quien conoce el
alcance aprobado. El Manager le dice a la persona su lectura («esto me parece que cambia el
alcance»), pero no la decide. Mientras no haya trabajo formal (consulta o propuesta) no hay nada
que aprobar. Ante la duda, es material.

### Regla de ambigüedad [D]: preguntar antes de actuar

El Manager pregunta, en una línea y con las opciones, **antes de enviar nada**, cuando:

- hay dos encargos abiertos a los que el mensaje podría referirse (el caso típico: dos asuntos
  del mismo proyecto);
- no sabe a qué proyecto o equipo va;
- no sabe si la persona quiere explorar o que se haga;
- no sabe si algo que se conversó puede salir hacia un equipo;
- no encuentra ningún encargo al que «aquello» pueda referirse.

No pregunta cuando lo conversado o `st encargos` lo resuelven. Por qué preguntar y no adivinar:
continuar en el encargo equivocado ensucia la conversación de un equipo con algo ajeno (y puede
llevar a un proyecto lo de otro); abrir uno nuevo de más duplica trabajo. Una pregunta cuesta una
línea.

## 3. Lo mínimo que falta, por causa

Es la lectura de arquitectura; el detalle y el tamaño los confirma #1800.

| Qué no se puede hoy | Causa | Clase |
| --- | --- | --- |
| Continuar un encargo con un mensaje posterior de la persona | X es uno por raíz y proyecto; el envío no acepta elegir tema | **Backend** (chico): un envío que nombra un encargo existente cae en su X. Condiciones en la misma sentencia: el tema lo abrió el Manager, sigue vivo, el proyecto sigue en la lista con permiso y el destinatario sigue en él |
| Responder una aclaración del equipo en el mismo intercambio, dentro del mismo mensaje de la persona | El protocolo lo prohíbe y llama «insistir» a `--again` | **Instrucciones** (más validación real, **[NV]**) |
| Llevar la respuesta de la persona a una aclaración | La respuesta de la persona es otra raíz ⇒ otro tema | **Backend** (la misma pieza de la fila 1) |
| Ver «este encargo» como una sola cosa | `st encargos` y las tarjetas listan mensajes | **Herramienta e interfaz**: agrupar por tema |
| Resolver una decisión formal desde la conversación con el Manager | El control vive en el proyecto | **Interfaz** + una lectura; sin cambio de autoridad |
| Que el Manager elija solo el tipo y la espera | Hoy no hay tipos en `main`; con 8C.1 los elige el Manager | **Instrucciones** (ya previsto en 8C.1) |
| Que el Manager converse, interprete y asesore | El protocolo lo define como lector que informa | **Instrucciones** |

**Lo que no cambia:** a lo sumo un tema nuevo por mensaje de la persona y proyecto (con su índice), la profundidad, el
presupuesto de rondas, que un primer envío a un proyecto solo nace del turno de la persona, que una
respuesta no genera otra y que el Manager termina el turno después de enviar. Un encargo que
continúa entre varios mensajes de la persona **no** abre un bucle: cada continuación necesita un
mensaje nuevo de ella. Lo que sí cambia de unidad es el tope de insistencias: de 5 por mensaje y
proyecto a 5 por (mensaje, tema), con un tope por tema y por día.

— `@architect` (Shared Terminal)
