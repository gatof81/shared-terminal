# Colaboración entre proyectos · CX·3 — Propuesta arquitectónica

> **Estado:** propuesta, **versión 3.1** (Fase 0, tarea #1680 de la épica #1675). Incorpora la revisión de
> viabilidad de `@developer` ([`revision-viabilidad.md`](./revision-viabilidad.md): «RV») y la revisión de
> seguridad de `@qa` (mensajes #14289 y #14299, y AR §7) y la de experiencia de usuario de `@designer`
> ([`ux.md`](./ux.md)); los cambios respecto de las versiones anteriores están en §16. Nada de esto está autorizado para
> implementarse. **Base:** `main` en `77422325`.
> **Se apoya en:** [`inv-tecnica.md`](./inv-tecnica.md) (CX·1, `@developer`: «IT») y
> [`inv-aislamiento-riesgos.md`](./inv-aislamiento-riesgos.md) (CX·2, `@qa`: «AR»), y en el diseño ya
> hecho para el Manager en `docs/design/etapa-8/adenda-decisiones.md` §3 («8C»). No repite sus referencias
> al código: las cita por apartado.
> **Marcas:** **[C]** comprobado en las auditorías · **[R]** recomendación · **[S]** sin verificar.
> Nombres genéricos: «Producto A», «Producto B», «Marketing», «Multimedia».

## 0. Resumen

1. **El problema real es uno solo:** desde un tema, un agente no puede pedirle nada a un agente de otro
   proyecto (`409 recipient-other-project`), y el único camino que cruza —el mensaje directo sin tema— es
   invisible, sin presupuesto, sin archivos legibles y con contexto mezclado (IT §2, AR B3) **[C]**. Todo
   lo demás que el pedido enumera ya existe dentro de un proyecto.
2. **La propuesta es una pieza, no un sistema:** un **pedido entre proyectos es un mensaje en un tema del
   proyecto que lo recibe**, permitido por una **relación dirigida** que escribe solo la persona. Es el
   mismo mecanismo que 8C ya diseñó para los encargos del Manager, generalizado a cualquier proyecto.
3. **Pocos datos nuevos y ninguna entidad de trabajo nueva:** una tabla de relaciones (calcada de
   `manager_projects`) y seis columnas: el responsable del proyecto, una descripción corta por agente, el
   tema de origen de un tema, el tema al que vuelve la respuesta de un pedido, el origen de una entrada
   de conocimiento y el proyecto al que espera una tarea bloqueada. El costo real no está en los datos sino en que, por primera vez, **la respuesta de un
   pedido se escribe en otro tema y otro proyecto que el pedido** (RV §0). No hay segundo tablero, ni solicitudes de servicio, ni
   catálogo, ni tipos de proyecto, ni agentes en varios proyectos.
4. **La separación de contexto sale de lo que ya hay:** cada tema tiene su propia sesión del modelo (IT
   §5) **[C]**. Un tema por pedido de cada producto da contexto separado sin crear agentes. Eso es
   **separación organizativa**; el aislamiento técnico (memoria, credenciales, disco) sigue siendo un
   agente por producto, y hay que decidir dónde hace falta (D3).
5. **Alcance mínimo recomendado (Etapa 1):** relación + pedido y respuesta en temas + lectura de los
   archivos del pedido + origen visible + responsable y descripción. Son unos seis PR; uno es delicado. Cubre los casos B, D, F, G y H y la mitad de A y C. El contexto
   de producto publicado (Etapa 2) completa A y C. Lo demás se posterga o se descarta (§10).

## 1. Qué problema resolvemos y cuál no

| Necesidad del pedido | ¿Problema real hoy? | Dónde se resuelve |
| --- | --- | --- |
| Pedir trabajo o consultar a un agente de otro proyecto, y recibir la respuesta donde se ve | **Sí**: no existe un camino usable (IT §2) | §3 |
| Recibir archivos de otro proyecto | **Sí**: lo que comparte el otro no se puede bajar (IT §2, AR A3b) | §5 |
| Saber a quién pedirle | **Sí, chico**: `st agents` da solo nombres; no hay responsable de proyecto (IT §3 fila 3) | §2.2, §2.3 |
| Que Marketing conozca el producto sin despertar a nadie | **Sí**: el conocimiento es por proyecto o global para todos (IT §1) | §6 |
| Que un servicio no mezcle dos productos | **Sí, y no tiene solución completa** dentro de un agente (IT §5, AR A2–A3) | §7 |
| Equipo sin repositorio | Casi no: ya funciona salvo trabajos aislados y esperas de GitHub (IT §4) | §8 |
| Tipos de proyecto, catálogo de servicios, matriz de permisos, tarea con «proyecto ejecutor» | **No**: ver §10 | — |
| Manager que coordina entre proyectos | No todavía: ya está diseñado (8C) y sale casi gratis encima de §3 | §9 |

## 2. Modelo

### 2.1 Relación entre proyectos

Una fila `project_links(owner_user_id, from_project, to_project)` significa una sola cosa:

> **Los agentes de `from` pueden escribirles a los agentes de `to` y leer lo que `to` publicó para sus
> relaciones.**

| Propiedad | Cómo |
| --- | --- |
| Explícita y de la persona | Se escribe solo con la cookie de la persona, desde los Ajustes del proyecto. Ningún token de agente la crea ni la cambia |
| Dirigida | A→Marketing no da Marketing→A. La colaboración en los dos sentidos son dos filas |
| No transitiva | A→Marketing y Marketing→Multimedia no dan A→Multimedia. Además, en la primera versión un pedido ajeno **no se subdelega a un tercer proyecto**, tampoco por el tablero (§3.4) |
| Revocable al instante | Se lee en la misma sentencia de cada envío y de cada lectura, sin cache, como `manager_projects` (ACP_AGENTS §4k) **[C]**. Borrar la fila, además, **hace fallar en ese acto los pedidos pendientes del par** y le avisa a quien pidió. El reclamo no se toca (RV §1.2): es la sentencia más caliente del backend y releer ahí obligaba a cambiar también `waitReason` |
| Sin terceros | A y B con relación hacia Multimedia no ganan nada entre sí: toda comprobación es «¿existe la fila de mi proyecto hacia el tuyo?» |
| Archivo | Archivar cualquiera de los dos proyectos borra la fila en la misma sentencia (trigger, como v60) y hace fallar lo pendiente igual que una revocación: hoy lo pendiente hacia un proyecto archivado se reclama igual (RV §6 fila 12) **[C]** |
| Solo proyectos comunes | El espacio personal del Manager no entra en esta tabla: sus reglas son las de 8B/8C |

**Un solo permiso, a propósito.** El pedido lista ocho permisos posibles (descubrir, consultar información,
contexto, tareas, mensajes, delegar, solicitudes propias, archivos). Con un solo usuario y un puñado de
proyectos, una matriz de 8 × N² casillas es configuración que nadie va a mantener. Con la fila alcanza:
descubrir, escribir, consultar los pedidos propios y recibir archivos son partes de «poder pedir», y leer
el contexto publicado no expone nada que el proyecto no haya publicado a propósito (§6). Si más adelante
hace falta separar «puede leer» de «puede pedir», es una columna en esta misma tabla. Restringir por
agente queda fuera: hoy nada en el modelo decide por agente dentro de un proyecto (IT §7).

### 2.2 Responsable del proyecto

`projects.lead` (nombre de un agente del proyecto, o vacío), que elige la persona en los Ajustes del
proyecto. Sirve para tres cosas y nada más: es el destinatario por defecto de un pedido que nombra al
proyecto y no al agente (`st send --project "Marketing" …`), aparece marcado en `st agents`, y será el
destinatario de los encargos del Manager (8C).

- **No es un intermediario obligatorio:** con la relación, cualquier agente de `from` le escribe a
  cualquier agente de `to` por su nombre.
- **Ocupado o detenido:** el pedido espera en su cola, que es durable y ya muestra por qué espera
  (`waitReason`) **[C]**. No hay suplente automático: elegir otro destinatario es una decisión que el
  backend no puede tomar bien, y quien pide puede escribirle a un especialista. Lo que sí cambia: el envío
  responde de entrada si el destinatario está detenido, para que quien pide lo sepa en ese turno.
- **Sin responsable o responsable borrado:** el envío al proyecto falla con un error tipado (`no-lead`) que
  el agente recibe en ese turno; el estado se ve en los Ajustes de los dos proyectos. No va a Pendientes:
  no es una decisión de la persona (`ux.md` §12). No se adivina.

### 2.3 Descubrimiento

`st agents` ya lista todos los agentes **[C]**. Para los de un proyecto con el que hay relación muestra
además el nombre del proyecto, quién es el responsable y una **descripción de una línea**
(`acp_agents.description`, hasta 120 caracteres, que escribe la persona al crear o editar el agente). El
`CLAUDE.md` del agente no se expone: es privado y largo (IT §3 fila 6.2).

No hay catálogo ni contratos de entrada y salida: «@ilustrador — ilustraciones y edición de imagen para
web y redes» alcanza para saber a quién pedirle; el detalle se pregunta.

### 2.4 Tipos de proyecto

No hacen falta. «Producto» y «servicio» son usos, no tipos: lo que distingue a Multimedia de Producto A es
que no tiene repo y que otros tienen relación hacia él. Un proyecto que no encaja (automatización del
hogar) simplemente no tiene relaciones. `projects.kind` sigue con sus dos valores (`project`, `personal`).

## 3. Pedido y respuesta entre proyectos

### 3.1 Mecanismo

Un agente de A, trabajando en un tema T de A, hace `st send @ilustrador "…"` (o `--project Multimedia`):

1. El backend comprueba la relación A→Multimedia en la misma sentencia que inserta.
2. El mensaje se escribe **en un tema del proyecto Multimedia** («tema derivado», X), que el backend crea
   por un camino propio —no por la creación idempotente de temas, cuya clave depende del título (RV
   §2.2)— y que guarda de qué tema nació (`conversations.origin_conversation_id`). Hay a lo sumo un tema
   derivado vivo por (T, proyecto destino): un segundo pedido desde T cae en el mismo X. Si X se archivó,
   el próximo pedido abre un derivado nuevo (§3.3). Su título es la
   primera línea del primer pedido, no el título de T, que es texto interno que nadie mandó (`ux.md` §12).
3. El destinatario lo trabaja como cualquier mensaje de un tema: sesión propia de ese tema, su proyecto,
   su tablero, su equipo.
4. La respuesta vuelve sola **al tema T**. Para eso el pedido guarda adónde vuelve
   (`agent_messages.reply_conversation_id`, que escribe solo el backend al cruzar) y los dos escritores de
   respuestas lo respetan: el trigger de respuesta y el aviso de «no terminó» o cancelado (RV §2.1). Con
   esa columna vacía, el trigger es idéntico al actual.
5. **Camino de vuelta, restringido.** Desde X, un agente de Multimedia puede escribirle **solo al agente
   que pidió desde T**, y solo mientras exista la relación A→Multimedia (leída en la misma sentencia) y T y
   X sigan vivos. Lo que manda aparece en T. Cualquier otra cosa hacia A necesita la relación inversa.

Por qué el punto 5 no se saca, como propone RV §5: un servicio que reparte el trabajo en su equipo
termina su primer turno —y con eso sale la respuesta— antes de tener el entregable. Sin camino de vuelta,
quien pidió tendría que preguntar una y otra vez, que es un gasto de turnos peor. Queda acotado a quien
pidió (no a todo el equipo de A, AR hallazgo 2) y atado a la relación. Es el punto con más costo de la
Etapa 1 después del propio envío; si hay que partirla, es el último PR del núcleo.

Es el diseño de 8C §3.6–§3.7 («encargo escrito en un tema del proyecto destino») con la relación en lugar
de la lista del Manager. La deduplicación es distinta: acá por tema, en 8C por raíz (RV §6 fila 7).

### 3.2 Qué da cada pieza

| Requisito | Cómo queda cubierto |
| --- | --- |
| Identidad y procedencia | El encabezado que arma el runner desde el reclamo dice el agente y **el proyecto de origen** (AR R3). El backend pone la raíz; el modelo no elige nada |
| Visible en los dos lados sin duplicar | Un mensaje vive en un solo tema. T muestra **la lista de sus temas derivados** (a qué proyecto se pidió y en qué estado está) y las respuestas que vuelven; X muestra el pedido y el trabajo. No hay tarjeta por mensaje: obligaba a una lectura con `OR` entre columnas en cada cambio (RV §2.4) |
| Contexto separado por origen | Tema propio ⇒ sesión del modelo propia (IT §5) **[C]**. Un pedido ajeno nunca corre en `session.json` ni en un tema interno (AR R4) |
| Notificaciones, historial, búsqueda | En X, las de cualquier tema. En T llega una respuesta cuyo pedido está en otro tema: la lista de derivados es lo que la explica. El push no avisa de pedidos entre agentes, como hoy **[C]** |
| Consultar el estado del pedido | `st get <id>` de su propio mensaje ya funciona **[C]**: estado, resultado y por qué espera |
| Esperar sin ocupar un slot | Quien pide termina su turno; la respuesta o el aviso de vuelta lo despiertan **[C]**. Su tarea queda bloqueada con el motivo |
| Información adicional y correcciones | Otro mensaje desde T: cae en el mismo X, con todo el contexto anterior |
| Cancelación | `st cancel` mientras no empezó **[C]**. Si ya corre, un aviso en el mismo tema; no hay cancelación en cascada (AR A10) y no se propone construirla |
| T no desaparece con un pedido afuera | Un tema con un pedido saliente pendiente no se archiva ni se borra, igual que hoy uno con mensajes activos (RV §2.1) |

### 3.3 Reglas que impone el backend

| Regla | Para qué | Origen |
| --- | --- | --- |
| Sin relación, `recipient-other-project` como hoy | Negar por defecto | AR R2 |
| Revocar o archivar hace fallar lo pendiente del par y avisa a quien pidió. **El orden es fijo: primero se borra la relación y después se falla lo pendiente**, desde un método de `AcpAgents` que usan la ruta y el archivo de proyecto. Así no hay hueco: un envío posterior al borrado lo rechaza su propio `INSERT`, y uno anterior lo alcanza la segunda sentencia. **Las dos sentencias van en una sola transacción**, y el paso de fallar lo pendiente es idempotente: revocar una relación que ya no existe falla igual lo pendiente del par y responde bien. Así, un error entre las dos no deja pedidos cruzados pendientes sin relación, que el reclamo —que no relee la relación— entregaría (revisión de `@qa`, #1684). Un trigger sobre el borrado daría lo mismo, pero duplicaría en SQL el aviso de «no terminó» y obligaría a releer las filas para publicarlas (RV, #14307). El que ya corre termina y su respuesta vuelve | Revocación efectiva sin tocar el reclamo | AR A9, R7; RV §1.2 |
| Un pedido entre proyectos gasta el presupuesto de quien pide (las rondas de su raíz). El equipo que ejecuta trabaja bajo **su propia** tarea, para no gastarle las rondas a quien pidió | Que el consumo sea del origen | AR R6; RV §6 fila 8 |
| Secretos: `chain-outside-project` no cambia, en los dos sentidos: el servicio no usa los suyos en un pedido ajeno, y quien pidió tampoco los suyos mientras trabaja la respuesta (lo que necesite secretos va en otro turno) | Un mensaje de otro proyecto no hace correr comandos con secretos | AR R5 y nit 7; ver D4 |
| Ningún acto de autoridad sale de un pedido ajeno: aprobar alcance, responder preguntas, GO y deploy siguen exigiendo a la persona en el proyecto que ejecuta | Un pedido de otro proyecto es un pedido de un agente | 8C §3.4 **[C]** |
| **Ejecución ajena**: es la de un mensaje cuyo remitente es un agente de otro proyecto, o que corre en un tema derivado (el mismo dato que ya usa `chainOfProject`). Desde una ejecución ajena: solo se le escribe al propio equipo y a quien pidió; una tarea nueva queda en el tema de esa ejecución; y se rechaza toda escritura que dispare una continuación sobre una tarea de **otro** tema (reasignar, reabrir, desbloquear, aprobar alcance) | Que el «un salto» no se esquive por el camino de vuelta ni por el tablero (§3.4) | AR hallazgos 1, A y B |
| El camino directo sin tema hacia otro proyecto se cierra, también para un agente sin proyecto | Deja de existir el canal invisible | AR §6; D5 |
| Una línea del cuerpo que imite un encabezado se neutraliza | Inyección | AR A4, R3 |
| Destinatario borrado o proyecto archivado: error tipado al enviar, con aviso | Nunca pendiente sin plazo | AR R7 y nit 8 |
| Tema derivado archivado: el próximo pedido desde T abre un derivado nuevo, cuya nota de sistema enlaza al anterior; el índice único cubre solo los derivados no archivados. Una respuesta tardía desde el X archivado igual vuelve a T, y lo que corre en X sigue siendo ejecución ajena | Archivar X es una limpieza normal en el destino y no debe cerrar para siempre el camino de T; con la nota, el tema nuevo no es «en silencio» | `ux.md` §12 punto 6; D13 |

**Lo que se sacó de la v1:** el tope de pedidos pendientes por relación. Con un solo dueño ya acotan la
profundidad, las rondas por raíz y el presupuesto de tarea (RV §5); se mide en las métricas por agente y
se agrega si un servicio se satura. Queda dicho en §14: un tema derivado corre en el checkout principal
del agente que ejecuta y lo ocupa como cualquier tema.

### 3.4 Cadenas y ciclos

Producto A → Marketing → Multimedia → Producto A:

- **Primera versión: un salto.** Desde una ejecución ajena (§3.3) solo se le escribe al propio equipo y a
  quien pidió. Marketing, atendiendo a A, no puede encargarle a Multimedia: lo dice en su respuesta y A (que
  tiene o no su propia relación con Multimedia) decide. Es la regla más simple que no deja lavar un
  permiso por un intermediario (AR A1, R1).
- **El tablero no es un atajo.** Sin la regla de §3.3, un agente de Marketing podía crear, desde el tema
  derivado, una tarea hija de un objetivo interno: su continuación corría en un tema interno, como una
  cadena nueva, y desde ahí sí se le escribía a Multimedia con el contenido de A (AR hallazgo 1; mecanismo
  comprobado en el código, no probado de punta a punta). Lo mismo valía para una tarea interna que ya
  existía: reasignarla o desbloquearla desde el tema derivado despertaba a su responsable en un tema
  interno (AR hallazgo B).
- **El camino de vuelta tampoco.** Lo que Multimedia manda por el camino de vuelta cae en T, que es un
  tema interno de A. Si la regla mirara solo el tema, el agente de A que lo trabaja podría escribirle a un
  tercer proyecto C: Multimedia llegaría a C sin relación (AR hallazgo A). Por eso la regla mira **el
  mensaje que se está ejecutando**: viene de otro proyecto, así que esa ejecución no sale de A.
- **Si la medición muestra que estorba** (Etapa 3): permitir el segundo salto solo cuando existen las dos
  relaciones, la del intermediario y la del **proyecto de origen** hacia el tercero. A no gana nada que no
  pudiera pedir por su cuenta.
- Los ciclos que queden los cortan los límites que ya existen: profundidad 6 y 40 rondas por raíz **[C]**.

## 4. Tareas: delegar sin duplicar

No se agrega «proyecto ejecutor» a una tarea ni dependencias entre proyectos.

| Lado | Qué tiene |
| --- | --- |
| Quien pide | **Su** tarea, en su tablero, con su responsable, bloqueada con el motivo «espera a Multimedia». El bloqueo guarda a qué proyecto espera (`tasks.blocked_project_id`, `st task block --project`), para que el tablero lo muestre como una espera y no como una falla (`ux.md` §4); para la continuidad es un bloqueo común. Asociarle el pedido (`--task`, hoy `task-other-project`) es la Etapa 3: ningún trigger de presupuesto cambia, pero la tarea pasa a mostrar los mensajes, las preguntas y los tokens del otro equipo (RV §4), y eso hay que decidirlo viéndolo |
| Quien ejecuta | Si el trabajo lo amerita, **su** objetivo en su tablero, nacido de ese mensaje. Hoy eso falla con `origin-other-project` cuando quien pidió ya abrió el suyo **[C]**; la corrección que 8C §3.5 dejó diseñada (origen por mensaje **y proyecto**) hace falta desde la **Etapa 1** (RV §5). Lo organiza como quiera; nadie de afuera ve su tablero |
| El vínculo | El mensaje. No hay una tercera cosa que mantener en sincronía |

Quien pide ve el estado del **pedido** (pendiente, en curso, respondido), no el subárbol del ejecutor. Si
más adelante hace falta ver el estado de la tarea ajena sin preguntar, es una lectura recortada (título y
estado) de la tarea que nació de su mensaje: Etapa 3, y solo si la medición lo pide.

`st wait` no cambia: la respuesta ya reactiva. Un tipo de espera interno sobre una tarea de otro proyecto
(IT §7 riesgo 5) queda descartado mientras la respuesta alcance.

## 5. Archivos y entregables

Un agente no adjunta archivos a un mensaje: comparte con `st share` y escribe la referencia en el texto
(RV §3) **[C]**. Por eso la entrega no es «una fila nueva al cruzar», como decía la v1, sino **una regla de
lectura**:

- **Entrega = compartir en el tema del pedido.** Mientras la relación siga en pie:
  - *Del servicio hacia quien pidió:* un agente cuyo mensaje en curso está en T lee lo compartido en el
    tema derivado de T, que es un tema dedicado a ese pedido.
  - *De quien pide hacia el servicio:* el servicio lee **solo los archivos nombrados en un mensaje que
    cruzó** (las referencias del cuerpo del pedido, que el backend registra al insertarlo). No lee el resto
    de lo compartido en T, que es un tema interno y puede tener años de capturas y registros (AR hallazgo
    C).
- **Quedárselo es un acto de quien recibe:** lo baja con `st shared get` y, si lo incorpora, lo vuelve a
  compartir o lo commitea en su repo. Ahí pasa a ser suyo, en su biblioteca y en su cuota. El contenido se
  guarda una sola vez (direccionado por sha256) **[C]**.
- **Revocar corta la lectura** de lo que no se incorporó. Si quien lo compartió lo borra, el otro deja de
  leerlo.
- **Origen marcado desde la Etapa 1:** lo compartido en un tema derivado queda asociado a ese tema, así
  que siempre se puede listar qué produjo un servicio para cada producto (AR hallazgo 4).
- **Sin sistemas de archivos compartidos:** ningún workspace se monta en otro contenedor.
- **Archivos grandes:** el tope sigue en 95 MiB por video (límite de Cloudflare) y 2 GiB por proyecto, y
  cada archivo entra entero en cada backup nocturno (IT §6) **[C]**. No se resuelve ahora: no hay todavía
  un equipo que produzca video. Cuando exista, la decisión es sacar los medios grandes del backup
  nocturno con su propia retención, no subir la cuota (D7).

## 6. Contexto del producto

**Fuente única: el conocimiento del proyecto**, que ya existe, ya tiene fecha de verificación y ya se le
ofrece al agente en su contexto **[C]**. Se agrega una marca por entrada: **publicada para mis
relaciones**. Un agente de Marketing (con Marketing→A) hace `st know search --project "Producto A" …` y
lee solo las entradas publicadas de A, sin despertar a nadie y sin abrir una conversación.

| Qué se pide compartir | Cómo, sin duplicar |
| --- | --- |
| Descripción, público objetivo, guía de marca | Entradas publicadas, escritas una vez |
| Funcionalidades, releases, changelog, documentación | Entradas que **apuntan** a la fuente (el changelog, los releases, los docs del repo), no que la copian. Si el repo es público, el servicio lee la fuente; si no, pide el extracto |
| Qué está **planificado / implementado / desplegado / público** | Una sola entrada por producto, «Estado público», que el equipo actualiza y verifica **como paso del release**. La fecha de verificación le dice a Marketing cuán viejo es el dato. No se construye un registro de funcionalidades: nada en el sistema sabe hoy qué es «público» (IT §3 fila 6.4) **[C]**, y un registro aparte se desactualiza igual |
| Roadmap autorizado | Entrada publicada, escrita a propósito. El tablero **no** se abre (AR §6) |
| Capturas, videos, identidad visual | Se piden y se entregan como archivos (§5). Una biblioteca publicada es Etapa 2 si se repiten los mismos pedidos |
| Entornos de demostración | Fuera de alcance: es infraestructura de cada producto |

Quién publica: los agentes del proyecto (normalmente el responsable) y la persona; queda en el historial
de la entrada y la persona lo ve en Conocimiento. Dos defensas (AR hallazgo 5): **la marca se rechaza en
una ejecución que viene de otro proyecto** —nadie de afuera decide qué ve de A—, y **al crear una
relación los Ajustes muestran qué entradas quedan legibles**, porque la marca vale para todas las
relaciones del proyecto; además, cada entrada publicada dice en Conocimiento quién la puede leer, porque
una entrada publicada después de crear la relación no pasa por los Ajustes. Lo publicado se lee solo a
pedido; no entra en el contexto automático del que
lee (AR nit 9). La relación la autorizó la persona; qué se publica dentro de ella es trabajo del equipo
(D8).

**El conocimiento global no se usa para esto:** lo leen todos los proyectos (IT §7).

**Equipo sin repo:** conocimiento y biblioteca funcionan sin repo **[C]**; son su documentación.

## 7. Contexto y memoria de un agente que atiende a varios productos

Lo que hay que decir sin vueltas: **dentro de un mismo agente no hay aislamiento técnico entre
productos**. Memoria nativa, `HOME`, `/tmp`, credenciales, MCP y disco son uno (IT §5) **[C]**.

| Capa | Qué separa | Tipo |
| --- | --- | --- |
| Contexto del modelo | Un tema por pedido de cada producto ⇒ una sesión por tema. Lo de A no está en la ventana cuando trabaja para B | **Real**, existente |
| Encabezado | Cada mensaje dice de qué proyecto viene, armado por el backend | **Real**, Etapa 1 |
| Conocimiento del servicio | Una entrada registrada desde un tema derivado **guarda ese origen desde la Etapa 1** (lo que no se marca al crearlo no se puede filtrar ni purgar después, AR hallazgo 4). El filtro llega en la Etapa 2: el contexto automático ofrece solo las generales y las de ese origen | Real para lo que el sistema ofrece; el agente puede buscar el resto |
| Archivos de trabajo | Convención: `clientes/<proyecto>/` en el workspace, dicha por el protocolo en el encabezado | Organizativa |
| Memoria nativa | Una por agente. Darle a cada producto un directorio con otro identificador de memoria depende de cómo lo resuelve Claude Code fuera de un repo **[S]**: es un experimento de laboratorio previo a la Etapa 1, no una promesa | Organizativa hoy |
| Credenciales, MCP, disco | Uno por agente | **Ninguna** |

**Recomendación [R]:**

- **Por defecto, un agente de servicios atiende a varios productos** con las tres primeras capas. El
  riesgo que queda es que un dato de A aparezca en un trabajo para B. Como todos los proyectos son de la
  misma persona, eso es un dato en el lugar equivocado, no una exposición a un tercero: el mismo
  razonamiento que se aceptó para 8C.
- **Donde eso no sea aceptable** —cuentas externas de productos distintos, información de clientes, o
  cualquier proyecto que algún día tenga otra persona adentro— **un agente por producto**. Cuesta un
  contenedor más y es la única separación que hoy es técnica.
- No se construye un tercer camino (un agente en varios proyectos, o varios `HOME` por agente): es el
  cambio más caro del modelo (IT §7) y no da más aislamiento que el segundo agente.

Mejorar las capacidades generales del agente no se pierde: sus skills, sus instrucciones y lo que
registre como conocimiento general son del agente y valen para todos los productos.

## 8. Equipo de servicios sin código (caso H)

Ya se puede crear hoy: proyecto con nombre, agentes sin repo, tareas, conocimiento, biblioteca y secretos
(IT §4) **[C]**. Ajustes chicos, ninguno bloqueante:

| Limitación | Propuesta |
| --- | --- |
| Los trabajos aislados exigen que el workspace sea un repo git **con al menos un commit** (RV §6 fila 9) **[C]** | Un agente creado sin repo arranca con un repo local y un commit inicial vacío. Sin remoto, sin PR |
| El protocolo y la skill `coordinar` hablan de PR, CI y merge | Un párrafo condicional: en un proyecto sin repo, el entregable es un archivo compartido o una entrada de conocimiento, y la revisión es sobre eso |
| Cada agente es un contenedor completo | Se acepta: es el costo de tener herramientas propias. Tres o cuatro agentes de servicios es el orden de magnitud razonable; se mide con las métricas de la Etapa 7 |
| Esperas de GitHub | No aplican |

**Herramientas compartidas (§6.8).** La herramienta vive en el contenedor del agente de servicios (skills,
MCP, CLIs): eso ya evita replicarla en cada producto **[C]**. Las credenciales:

| Credencial | Dónde | Estado |
| --- | --- | --- |
| Propias del servicio (generador de imágenes, herramienta de SEO) | Secretos del proyecto del servicio | **Bloqueadas en un pedido ajeno** por `chain-outside-project`. Es la decisión D4: una **lista de nombres por relación**, vacía por defecto, que escribe solo la persona; nunca los reservados; cada uso en una cadena ajena queda registrado y visible; nada que publique o gaste hasta D10 |
| De la cuenta de un producto (su red social, su cuenta publicitaria) | Hoy no tienen un lugar correcto | Se posterga. La forma compatible: un secreto del servicio marcado «solo para pedidos de Producto A», legible únicamente en temas con ese origen. No se diseña hasta que exista la primera integración |

Publicar, gastar o actuar hacia afuera **nunca** se deriva de un pedido de otro proyecto: el agente que
ejecuta lo pregunta a la persona en su proyecto. Hoy eso lo sostiene solo la instrucción del agente (AR
A12) **[C]**; el backend no puede impedir lo que una credencial del contenedor permite. Por eso las
cuentas con capacidad de publicar o gastar no se cargan hasta decidir D10.

## 9. El Manager

| Capacidad | Hoy (8B) | Propuesta |
| --- | --- | --- |
| **Observar** el estado de los proyectos autorizados | Sí: `st overview`, `st changes`, tareas, conocimiento **[C]** | Sumar a esas dos lecturas los pedidos entre proyectos abiertos y los que esperan. Chico. Es lo único que se propone ahora |
| **Comunicarse** con los responsables | No: envíos cerrados en los dos sentidos **[C]** | Es 8C, ya diseñado. Con §2.2 y §3 construidos reutiliza el tema derivado y el responsable, pero no es gratis: deduplica por raíz y no por tema, y abre dos negaciones que hoy tienen tests (RV §6 fila 7). Necesita la autorización de 8C, que no está dada |
| **Coordinar** una iniciativa de varios proyectos | No | Con 8C: un encargo por proyecto, cada uno con su objetivo. Las dependencias entre proyectos las lleva el Manager en su conversación, no el tablero |
| **Ejecutar** | No, y no se propone | Nunca: sin secretos, sin escritura en tableros ajenos, sin repos, sin contenedores (N1–N5 de `spec-8b.md`) |

- El Manager **no es intermediario**: la colaboración de §3 funciona sin él, apagado o borrado.
- Ampliar sus permisos tiene un riesgo distinto al de una relación: el Manager lee **todos** los proyectos
  autorizados, así que un encargo suyo puede llevar a un proyecto lo que leyó en otro (8C §3.2). Por eso
  8C exige la tarjeta con el texto exacto enviado. Esa condición se mantiene.
- En esta fase no se toca ningún permiso suyo.

## 10. Lo que no haría, y por qué

| Del pedido | Por qué no |
| --- | --- |
| Tipos de proyecto explícitos (producto / servicio) | No cambian ninguna regla; son un uso (§2.4) |
| Matriz de permisos por capacidad y por agente | Un permiso dirigido cubre los casos A–H. La matriz es configuración sin usuario (§2.1) |
| Tarea con «proyecto ejecutor» y dependencias entre tableros | Duplica estado o abre el tablero ajeno. El mensaje ya es el vínculo (§4) |
| Catálogo de servicios o contratos de entrada y salida | Una línea de descripción por agente (§2.3) |
| Suplente automático del responsable | El backend no puede elegir bien; la cola ya es durable (§2.2) |
| Un agente en varios proyectos | El cambio más caro y riesgoso; no da más aislamiento que otro agente (§7) |
| Registro de funcionalidades «públicas» | Otra fuente que se desactualiza; alcanza una entrada verificada en cada release (§6) |
| Abrir el tablero o el conocimiento interno de otro proyecto | Lo que se comparte se publica a propósito (§6) |
| Reusar el mensaje directo como canal | Invisible, sin presupuesto, con contexto mezclado (AR §6) |
| Administrador multimedia | No hay todavía quién produzca video; biblioteca y entrega alcanzan (§5) |
| Manager como coordinador obligatorio | Contradice el propio pedido; queda en 8C, opcional (§9) |
| Subdelegar a un tercer proyecto en la primera versión | Es donde se lava un permiso; se mide antes (§3.4) |
| Espera nueva sobre tareas ajenas | La respuesta ya despierta (§4) |

## 11. Tres alcances

| | **Mínimo** (Etapas 0–1) | **Intermedio** (+ Etapas 2–3) | **Completo** |
| --- | --- | --- | --- |
| Qué agrega | Relación, pedido y respuesta en temas, camino de vuelta a quien pidió, lectura de archivos del pedido, origen visible y marcado, origen de objetivo por proyecto, cierre del directo, responsable y descripción | Contexto publicado y conocimiento por origen; `--task` de quien pide, objetivo del ejecutor, segundo salto condicionado | Agente en varios proyectos, permisos por agente, secretos por relación, almacén de medios grandes, Manager que encarga |
| Datos nuevos | 1 tabla, 6 columnas, 3 índices, 1 índice reemplazado y el trigger de respuesta reescrito | + 1 o 2 columnas | Cambia `acp_agents.project_id`, almacén nuevo |
| Casos | B, D, F, G, H; A y C a medias | A–H salvo E | A–H |
| Diferencia de arquitectura | Una, acotada: la respuesta de un pedido puede escribirse en otro tema y otro proyecto que el pedido (RV §0). «Un agente, un proyecto» no cambia | Ninguna: columnas sobre lo mismo | **Sí**: rompe «un agente, un proyecto», que sostiene toda la frontera (AR B1) |
| Riesgo | Medio en un PR (el envío y la respuesta), bajo en el resto: se apaga borrando filas | Bajo a medio | Alto |
| Recomendación | **Hacer** | Hacer después de usar el mínimo dos semanas | Descartar el agente multi-proyecto; el resto, cuando haya una necesidad concreta |

**Lo que se puede hacer hoy sin código** (y sirve para probar la idea): crear el proyecto de servicios sin
repo; pasar los pedidos entre proyectos a mano (la persona copia el pedido al tema del otro proyecto y
adjunta los archivos); poner en el conocimiento global lo que deban leer todos. Es lo que la Etapa 1
automatiza.

## 12. Casos de uso

| Caso | Flujo con la propuesta | Etapa |
| --- | --- | --- |
| **A** Marketing de un producto | Relación Servicio→Producto. Lee las entradas publicadas y «Estado público»; si falta algo, le escribe al responsable o al especialista; pide capturas y las recibe compartidas en su tema | 1 (pedir) + 2 (leer) |
| **B** Multimedia para un producto | Relación Producto→Multimedia. El diseñador pide con referencias compartidas; Multimedia entrega en la respuesta; las correcciones van por el mismo tema; el producto incorpora los archivos con sus propios agentes. Multimedia nunca ve el repo | 1 |
| **C** Investigación de un negocio nuevo | El servicio trabaja en su proyecto, sin producto. Cuando se crea el producto: relación Producto→Servicio y el servicio publica sus entradas; o entrega el informe como archivo en un primer pedido | 1 (entrega) + 2 (publicar) |
| **D** Propuesta de mejora | Relación Marketing→Producto. Pedido al responsable; este lo evalúa en su proyecto con sus reglas. Marketing no toca código | 1 |
| **E** Supervisión global | El Manager ve pedidos entre proyectos en `st overview` y lo cuenta a la persona. Pedir información a los responsables es 8C | 1 (ver) + 8C |
| **F** Aislamiento entre dos clientes | Cada producto ve solo sus temas y sus archivos; ninguna comprobación mira a terceros. Dentro del servicio: temas separados; si no alcanza, un agente por producto (§7) | 1 |
| **G** Entre especialistas | Relación entre los dos proyectos (una fila por sentido). Se escriben por nombre; los responsables no participan | 1 |
| **H** Servicio sin código | Proyecto sin repo, con los ajustes de §8 | 0–1 |

## 13. Cambios por capa y etapas

El detalle por archivo, la migración exacta y los invariantes en riesgo están en RV §1; acá va el plan.

| Etapa | Contenido | Talla | Depende de |
| --- | --- | --- | --- |
| **0** Preparación | Tests de caracterización de la frontera actual (AR §5 y §7.1); laboratorio de memoria por directorio (§7) | S | — |
| **1** Pedir y responder | Seis PR, en este orden: | **L** en total | 0 |
| 1·1 | Migración única de la etapa (aditiva salvo el trigger, ver abajo; incluye `tasks.blocked_project_id`, cuya interfaz llega en la 1·5), relación con su ruta de la persona y su trigger de archivo, origen de objetivo por mensaje y proyecto | S–M | |
| 1·2 | Pedido en el tema del destino: tema derivado, relación en el `INSERT`, `reply_conversation_id`, trigger de respuesta y aviso de «no terminó», T no se archiva con un pedido afuera, un salto (también por el tablero), encabezado con origen y neutralización de encabezados falsos | **M–L**, el delicado | |
| 1·3 | Revocación y archivo hacen fallar lo pendiente con aviso; regla de lectura de compartidos con el vínculo mensaje→archivo; origen en conocimiento | S–M | |
| 1·4 | Camino de vuelta restringido a quien pidió | S–M | |
| 1·5 | Interfaz: relaciones y responsable en Ajustes, origen en el tema derivado, temas derivados en T, descripción del agente; `st agents` y `st send --project` | M (CX·4) | |
| 1·6 | Cierre del directo hacia otro proyecto, incluido el de un agente sin proyecto (D5) | S | |
| **2** Contexto publicado | §6; filtro de conocimiento por origen (§7). El contexto automático «generales o de este origen» son dos consultas, no un `OR` (RV §1.2) | M | 1 |
| **3** Tareas y segundo salto | `--task` de quien pide a través de una relación; segundo salto condicionado | S–M | 1, medición |
| **8C** Manager encarga | §9 | S–M sobre la 1 | 1, autorización de 8C |
| Postergado | Secretos del servicio por relación (D4: la política se decide ahora, se construye con la primera herramienta que la necesite), medios grandes, biblioteca publicada, tope por relación | — | Una necesidad concreta |

Los casos B, D y G funcionan al terminar 1·3; 1·4 a 1·6 los completan.

**1·1 a 1·3 salen en una misma release**, o la persona no crea relaciones en producción hasta que esté
la 1·3: antes de ella, revocar o archivar no hace fallar lo pendiente y los pedidos en cola se entregarían
igual (revisión de `@qa`, #1684).

**Invariantes del repo que la Etapa 1 toca** (IT §7, RV §1.2): toda escritura de mensajes por
`AcpAgents`, también la del tema derivado; lecturas frecuentes por índice sin `OR` entre columnas;
migraciones que no se renumeran. `waitReason` y el reclamo **no cambian**.

**Pruebas, migración y rollback:** AR §5 y §7. Lo que cambia respecto de la v1 (AR hallazgo 3): la
migración **no es solo aditiva**, porque reescribe el trigger de respuesta. El rollback a la imagen
anterior es válido solo si el trigger nuevo se comporta igual que el actual cuando
`reply_conversation_id` está vacío (RV §6 fila 10), y eso se prueba **antes del deploy**: la imagen
anterior corriendo sobre la base migrada, también con un pedido cruzado ya respondido en T, para ver que
los feeds y las comprobaciones de la versión anterior lo toleran.

Con pedidos cruzados en vuelo la columna no está vacía y la imagen anterior no sabe nada de relaciones
(AR hallazgo D). Por eso **el rollback de la release tiene una compuerta**, como la del Manager: primero
se borran todas las relaciones (lo que hace fallar lo pendiente), se comprueba que no quede ningún
pedido cruzado pendiente ni corriendo, y recién entonces se vuelve a la imagen anterior. Va al kit de
operación. Rollback de una relación: borrar la fila corta envíos y lecturas y hace fallar lo pendiente en
ese acto.

## 14. Riesgos

| Riesgo | Mitigación | Queda |
| --- | --- | --- |
| Un servicio mezcla datos de dos productos | Tema y sesión por origen; conocimiento por origen (Etapa 2); agente por producto donde importe | Memoria nativa y disco comunes (§7) |
| Lavado de permisos por un intermediario | Un salto, también por el tablero; relación leída contra el proyecto del tema de origen | Lo que el intermediario copie a mano en su respuesta, o lo que decida encargar por su cuenta en otro turno |
| Inyección desde otro proyecto | Origen en el encabezado, neutralización de encabezados falsos, autoridad solo de la persona | Un pedido ajeno se trabaja por diseño: puede pedir algo indebido dentro de lo que el agente ya puede hacer |
| Acciones externas pedidas desde afuera | Pregunta a la persona; no cargar credenciales de publicación o gasto hasta D10 | Lo sostiene la instrucción, no el backend |
| Tormenta sobre un servicio | Presupuesto de quien pide, profundidad y rondas; sin tope propio en la primera versión | Un servicio con un slot es un cuello, y un tema derivado ocupa su checkout principal como cualquier tema: se ve en métricas y ahí se decide el tope |
| Revocar con trabajo en curso | Lo pendiente falla al revocar, con aviso a quien pidió | El turno que ya corre termina y su respuesta vuelve |
| El cambio toca `POST /messages` y el trigger de respuesta | Etapa 0 primero; el reclamo y `waitReason` quedan fuera; trigger idéntico al actual con la columna vacía, probado con la imagen anterior | Es el costo real de la Etapa 1 |
| El camino de vuelta deja un canal del servicio hacia quien pidió mientras dure la relación | Solo a quien pidió, solo desde el tema derivado, relación leída en cada envío | Lo que llega es un pedido de un agente y se trabaja como tal |
| Red compartida entre contenedores (#291) | Ninguna nueva: riesgo aceptado con un solo usuario | Pasa a ser bloqueante si un servicio ejecuta artefactos ajenos o entra otra persona |
| Contexto publicado desactualizado | Fecha de verificación visible; paso del release | Depende de que el equipo lo haga |

## 15. Decisiones de la persona

| # | Decisión | Recomendación |
| --- | --- | --- |
| D1 | ¿Un solo permiso dirigido por relación, sin matriz ni permisos por agente? | Sí |
| D2 | ¿Primera versión de un solo salto (un pedido ajeno no se subdelega a un tercer proyecto)? | Sí; revisar con datos |
| D3 | ¿Un agente de servicios para varios productos con separación organizativa, y un agente por producto solo donde la mezcla sea inaceptable? | Sí; decir qué productos caen en el segundo grupo |
| D4 | ¿Un servicio puede usar **sus propios** secretos al atender un pedido de un proyecto con relación? Hoy se le niegan | Sí, como lista de nombres por relación, vacía por defecto. Sin esto, las herramientas del servicio usan credenciales guardadas en su contenedor, que no tienen ninguna protección. A saber: quien pide podría hacer que el valor vuelva transformado en la respuesta; entre proyectos propios es aceptable, con otra persona no |
| D5 | ¿Cerrar el mensaje directo sin tema hacia otro proyecto cuando exista el camino nuevo, también para agentes sin proyecto? | Sí |
| D6 | ¿El Manager sigue solo leyendo hasta autorizar 8C, que se construye sobre la Etapa 1? | Sí |
| D7 | ¿Postergar los medios de más de 95 MiB hasta que exista un equipo que los produzca? | Sí |
| D8 | ¿Los agentes de un proyecto pueden marcar entradas como publicadas, o solo la persona? | Los agentes; la persona lo ve y lo revierte |
| D9 | ¿El responsable de cada proyecto lo elige la persona en los Ajustes? | Sí |
| D10 | Política para publicar, gastar y actuar hacia afuera cuando existan esas integraciones | Siempre con una pregunta a la persona; definirla antes de cargar la primera credencial de ese tipo |
| D11 | ¿Autorizar la Etapa 0 (solo tests y laboratorio) como primer paso? | Sí |
| D12 | ¿El responsable, la descripción y `--project` entran en la Etapa 1 o después? No hacen falta para que B, D y G funcionen | En la Etapa 1, como últimos PR: son chicos y son lo que permite pedir sin conocer el nombre del agente |
| D13 | Con el tema derivado archivado, ¿el próximo pedido abre uno nuevo o falla? | Abre uno nuevo, con una nota que enlaza al anterior (§3.3) |

## 16. Cambios respecto de las versiones anteriores

**De la v3 a la v3.1** (cierre de la Fase 0, con el informe):

| Cambio | Por qué | De quién |
| --- | --- | --- |
| Con el tema derivado archivado, el próximo pedido abre uno nuevo con nota (D13) | Archivar X cerraba para siempre el camino de T sin que la persona lo supiera | `ux.md` §12 punto 6 |
| El bloqueo de quien pide guarda a qué proyecto espera; sexta columna, en la migración de la 1·1 | Que la espera no se lea como una falla, sin una segunda migración | `ux.md` §4; `@qa` (#1684) |
| Revocar: las dos sentencias en una transacción, y fallar lo pendiente es idempotente | Un error entre las dos dejaba pedidos entregables sin relación | `@qa` (#1684) |
| 1·1 a 1·3 en una misma release | Antes de la 1·3 revocar no hace fallar lo pendiente | `@qa` (#1684) |

**De la v2 a la v3:**

| Cambio | Por qué | De quién |
| --- | --- | --- |
| El «un salto» se define por la ejecución (remitente de otro proyecto o tema derivado), no solo por el tema; cubre el camino de vuelta y las tareas que ya existen | Multimedia llegaba a un tercer proyecto a través de quien pidió; reasignar o desbloquear una tarea interna abría una cadena nueva | AR hallazgos A y B (#14299) |
| De quien pide hacia el servicio se leen solo los archivos nombrados en el pedido | La regla simétrica le abría al servicio todo lo compartido en el tema de origen | AR hallazgo C |
| Compuerta de rollback: borrar relaciones y comprobar que no queden pedidos cruzados en vuelo | La imagen anterior no entiende un pedido cruzado | AR hallazgo D |
| Revocar y fallar lo pendiente en orden fijo (borrar, después fallar); D5 cubre a los agentes sin proyecto; cada entrada publicada dice quién la lee; D4 es política ahora y construcción después | Nits | #14299 |
| Título del tema derivado = primera línea del pedido; `no-lead` fuera de Pendientes; descripción de 120 caracteres | El título de T es texto interno; un envío fallido no es una decisión; que sea una línea | `ux.md` §12 |
| La tarea de quien pide sigue **bloqueada** mientras espera (§4) | Un vínculo externo no la saca de «lista» y la continuidad despertaría a su responsable en bucle; cómo se muestra sin rojo lo define `ux.md` | Revisión de `ux.md` |

**De la v1 a la v2:**

| Cambio | Por qué | De quién |
| --- | --- | --- |
| La respuesta vuelve a T por una columna nueva en el pedido; el trigger se reescribe y el rollback se condiciona | El trigger copia el tema del pedido; hay dos escritores de respuestas | RV §2.1, AR hallazgo 3 |
| Revocar hace fallar lo pendiente; no se relee al reclamar | Misma garantía sin tocar el reclamo ni `waitReason` | RV §1.2 |
| Entrega de archivos por regla de lectura, no por fila nueva | Un agente no adjunta; `put` no crea filas sobre un contenido existente | RV §3 |
| Camino de vuelta solo a quien pidió y con la relación leída | Así como estaba era un canal permanente hacia todo el equipo | AR hallazgo 2 |
| Una tarea creada en un tema derivado queda en ese tema | El «un salto» se esquivaba por el tablero | AR hallazgo 1 |
| Origen marcado en conocimiento y compartidos desde la Etapa 1 | Lo que no se marca al crearlo no se filtra ni se purga después | AR hallazgo 4 |
| Publicar se rechaza desde una ejecución ajena; los Ajustes muestran lo que queda legible | Quien pide no decide qué ve | AR hallazgo 5 |
| Origen de objetivo por mensaje y proyecto pasa a la Etapa 1 | Sin eso el ejecutor no puede abrir su objetivo | RV §5 |
| Lista de temas derivados en lugar de tarjeta por mensaje; sin `origin_project_id`; sin tope por relación | Más simple y sin lecturas con `OR` | RV §2.4, §5 |
| `--task` de quien pide pasa entero a la Etapa 3 | Cambia lo que muestra la tarea de quien pide | RV §4 |
| D4 como lista de nombres por relación | Una marca que abre todos los secretos es demasiado | AR, D4 |
| Tallas: la Etapa 1 es L en seis PR, no «un tema más» | Subestimado en la v1 | RV §0, §6 fila 4 |

— `@architect` (Shared Terminal)
