# Revisión del Manager · Modelo conceptual

Tarea #1803 (épica #1799). Solo investigación y diseño: nada de esto está implementado ni
autorizado. Es una de tres piezas; las otras son
[`instrucciones-manager.md`](./instrucciones-manager.md) y [`reconciliacion.md`](./reconciliacion.md).
En los ejemplos el Manager es «Ada».

**Cómo leer las marcas.** **[C]** comprobado leyendo el código de `main` en `afe1aa6b` (nada se
corrió). **[D]** decisión de diseño que se propone. **[NV]** no verificado: lo confirma el informe
de implementación (#1800) o la batería con sesiones reales (#1802).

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
   preguntas de agentes: ahí hay una parte que es **instrucciones**, no backend.
4. Propuesta **[D]**: **el encargo es el tema del proyecto destino**, no un mensaje. No hace falta
   una tabla ni un estado nuevo: hace falta que un mensaje posterior de la persona pueda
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

## 2. Reintento, seguimiento, ampliación o pedido nuevo

La pregunta que decide es **qué cambia**, no cuánto tiempo pasó.

| Caso | Qué es | Señales | Dónde va | Qué ve la persona |
| --- | --- | --- | --- | --- |
| **Reintento técnico** | El mismo pedido otra vez porque el envío falló, quedó incierto o el turno se cortó. No hay intención nueva | El encargo está fallido o incierto; la persona no dijo nada nuevo | Mismo X, misma raíz. `--again`, y antes `st encargos` para no duplicar | Nada nuevo: el mismo intercambio, reintentado |
| **Seguimiento** | La persona sigue el asunto sin cambiar qué se pide: elige una alternativa, contesta una aclaración, pregunta el porqué, pide más detalle | Referencia a lo anterior («la segunda», «eso», «lo que le pedimos»); mismo proyecto; encargo abierto o reciente | **Mismo X**, mensaje nuevo | Un intercambio más del mismo encargo |
| **Ampliación de alcance** | Suma un requisito o una condición que cambia lo que hay que entregar | «Agregale…», «considerando también…», «además tiene que…» | **Mismo X**. Si es exploración (consulta o propuesta), es un seguimiento más. Si ya hay trabajo formal con alcance aprobado, el Manager lo manda **y le dice a la persona que es un cambio de alcance que aprueba ella** en el proyecto | El mismo encargo; si toca trabajo aprobado, un pendiente formal |
| **Pedido nuevo** | Otro asunto, otro proyecto, o el anterior ya está cerrado | No refiere a nada abierto; cambia el tema o el equipo | **X nuevo** | Un encargo nuevo |
| **De investigación a trabajo** | La persona decide que se haga lo que se exploró | «Hagámoslo», «avancen con la segunda» | **Mismo X**, con un mensaje de tipo ejecución: borrador y confirmación de la persona (8C.1). El trabajo formal nace ahí | La confirmación del texto, y después el trabajo en su lugar propio |

### Regla de ambigüedad [D]: preguntar antes de actuar

El Manager pregunta, en una línea y con las opciones, **antes de enviar nada**, cuando:

- hay dos encargos abiertos a los que el mensaje podría referirse;
- no sabe a qué proyecto o equipo va;
- no sabe si la persona quiere explorar o que se haga;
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

**Lo que no cambia:** el límite de 5 envíos por mensaje de la persona y proyecto, la profundidad, el
presupuesto de rondas, que un primer envío a un proyecto solo nace del turno de la persona, que una
respuesta no genera otra y que el Manager termina el turno después de enviar. Un encargo que
continúa entre varios mensajes de la persona **no** abre un bucle: cada continuación necesita un
mensaje nuevo de ella.

— `@architect` (Shared Terminal)
