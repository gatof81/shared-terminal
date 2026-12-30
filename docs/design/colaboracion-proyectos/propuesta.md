# Colaboración entre proyectos · CX·3 — Propuesta arquitectónica

> **Estado:** propuesta (Fase 0, tarea #1680 de la épica #1675). Nada de esto está autorizado para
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
3. **Cuatro datos nuevos y ninguna entidad de trabajo nueva:** una tabla de relaciones (calcada de
   `manager_projects`), el responsable del proyecto (una columna), una descripción corta por agente (una
   columna) y el origen de un tema (dos columnas). No hay segundo tablero, ni solicitudes de servicio, ni
   catálogo, ni tipos de proyecto, ni agentes en varios proyectos.
4. **La separación de contexto sale de lo que ya hay:** cada tema tiene su propia sesión del modelo (IT
   §5) **[C]**. Un tema por pedido de cada producto da contexto separado sin crear agentes. Eso es
   **separación organizativa**; el aislamiento técnico (memoria, credenciales, disco) sigue siendo un
   agente por producto, y hay que decidir dónde hace falta (D3).
5. **Alcance mínimo recomendado (Etapa 1):** relación + responsable + pedido y respuesta en temas +
   entrega de archivos + origen visible. Cubre los casos B, D, F, G y H y la mitad de A y C. El contexto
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
| No transitiva | A→Marketing y Marketing→Multimedia no dan A→Multimedia. Además, en la primera versión un pedido ajeno **no se subdelega a un tercer proyecto** (§3.4) |
| Revocable al instante | Se lee en la misma sentencia de cada envío, de cada reclamo y de cada lectura, sin cache, como `manager_projects` (ACP_AGENTS §4k) **[C]**. Borrar la fila corta lo siguiente que se intente |
| Sin terceros | A y B con relación hacia Multimedia no ganan nada entre sí: toda comprobación es «¿existe la fila de mi proyecto hacia el tuyo?» |
| Archivo | Archivar cualquiera de los dos proyectos borra la fila en la misma sentencia (trigger, como v60) |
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
- **Sin responsable o responsable borrado:** el envío al proyecto falla con un error tipado (`no-lead`) y
  la persona lo ve en Pendientes. No se adivina.

### 2.3 Descubrimiento

`st agents` ya lista todos los agentes **[C]**. Para los de un proyecto con el que hay relación muestra
además el nombre del proyecto, quién es el responsable y una **descripción de una línea**
(`acp_agents.description`, hasta 200 caracteres, que escribe la persona al crear o editar el agente). El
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
2. El mensaje se escribe **en un tema del proyecto Multimedia**, creado por el backend con una clave
   determinista (tema T, proyecto destino) y marcado con su origen: `conversations.origin_project_id` y
   `origin_conversation_id`. Un segundo pedido desde T hacia Multimedia cae en el mismo tema.
3. El destinatario lo trabaja como cualquier mensaje de un tema: sesión propia de ese tema, su proyecto,
   su tablero, su equipo.
4. La respuesta vuelve sola (el trigger de respuesta ya existe **[C]**) y se escribe **en el tema T de
   A**, que es donde corre quien pidió.
5. Desde ese tema de Multimedia, sus agentes pueden escribirle a los agentes de A (aclaraciones,
   entregas): es el camino de vuelta del propio pedido y no necesita la relación inversa. Lo que mandan
   aparece en T.

Es el diseño de 8C §3.6–§3.7 («encargo escrito en un tema del proyecto destino») con la relación en lugar
de la lista del Manager.

### 3.2 Qué da cada pieza

| Requisito | Cómo queda cubierto |
| --- | --- |
| Identidad y procedencia | El encabezado que arma el runner desde el reclamo dice el agente y **el proyecto de origen** (AR R3). El backend pone la raíz; el modelo no elige nada |
| Visible en los dos lados sin duplicar | Un mensaje vive en un solo tema. El de A muestra lo que salió (una tarjeta leída por raíz, como en 8C) y las respuestas; el de Multimedia muestra el pedido y su trabajo. No hay tarea espejo (AR R8, precisado) |
| Contexto separado por origen | Tema propio ⇒ sesión del modelo propia (IT §5) **[C]**. Un pedido ajeno nunca corre en `session.json` ni en un tema interno (AR R4) |
| Notificaciones, historial, búsqueda | Las de cualquier tema: no hay nada nuevo que construir |
| Consultar el estado del pedido | `st get <id>` de su propio mensaje ya funciona **[C]**: estado, resultado y por qué espera |
| Esperar sin ocupar un slot | Quien pide termina su turno; la respuesta lo despierta **[C]**. Su tarea queda bloqueada con el motivo |
| Información adicional y correcciones | Otro mensaje desde T: cae en el mismo tema de Multimedia, con todo el contexto anterior |
| Cancelación | `st cancel` mientras no empezó **[C]**. Si ya corre, un aviso en el mismo tema; no hay cancelación en cascada (AR A10) y no se propone construirla |

### 3.3 Reglas que impone el backend

| Regla | Para qué | Origen |
| --- | --- | --- |
| Sin relación, `recipient-other-project` como hoy | Negar por defecto | AR R2 |
| La relación se vuelve a leer al **reclamar**: un pedido en cola cuya relación se revocó termina como fallido y quien pidió recibe el aviso | Revocación efectiva con trabajo en cola. El que ya corre termina | AR A9, R7 |
| Tope de pedidos pendientes por relación (propuesto: 5) → `409 link-busy` | Que un proyecto no tome la cola de un servicio | AR A7, R6 |
| Un pedido entre proyectos gasta el presupuesto de quien pide (rondas de su raíz, o su tarea si la nombra) | Que el consumo sea del origen | AR R6 |
| Secretos: `chain-outside-project` no cambia | Un pedido ajeno no hace correr comandos con los secretos del destino | AR R5; ver D4 |
| Ningún acto de autoridad sale de un pedido ajeno: aprobar alcance, responder preguntas, GO y deploy siguen exigiendo a la persona en el proyecto que ejecuta | Un pedido de otro proyecto es un pedido de un agente | 8C §3.4 **[C]** |
| El camino directo sin tema hacia otro proyecto se cierra | Deja de existir el canal invisible | AR §6; D5 |
| Una línea del cuerpo que imite un encabezado se neutraliza | Inyección | AR A4, R3 |
| Destinatario borrado o proyecto archivado: error al enviar; en cola, fallido con aviso | Nunca pendiente sin plazo | AR R7 |

### 3.4 Cadenas y ciclos

Producto A → Marketing → Multimedia → Producto A:

- **Primera versión: un salto.** Desde un tema que nació de un pedido ajeno solo se le escribe al propio
  equipo y al proyecto de origen. Marketing, atendiendo a A, no puede encargarle a Multimedia: lo dice en
  su respuesta y A (que tiene o no su propia relación con Multimedia) decide. Es la regla más simple que
  no deja lavar un permiso por un intermediario (AR A1, R1).
- **Si la medición muestra que estorba** (Etapa 3): permitir el segundo salto solo cuando existen las dos
  relaciones, la del intermediario y la del **proyecto de la raíz** hacia el tercero. A no gana nada que no
  pudiera pedir por su cuenta.
- Los ciclos que queden los cortan los límites que ya existen: profundidad 6 y 40 rondas por raíz **[C]**.

## 4. Tareas: delegar sin duplicar

No se agrega «proyecto ejecutor» a una tarea ni dependencias entre proyectos.

| Lado | Qué tiene |
| --- | --- |
| Quien pide | **Su** tarea, en su tablero, con su responsable, bloqueada con el motivo «espera a Multimedia» y el pedido asociado (`--task`: hoy se rechaza con `task-other-project`; se admite cuando el destinatario se alcanza por una relación, y gasta el presupuesto de esa tarea) |
| Quien ejecuta | Si el trabajo lo amerita, **su** objetivo en su tablero, nacido de ese mensaje (el origen por mensaje y proyecto de 8C §3.5 **[C]** corrige `origin-other-project`). Lo organiza como quiera; nadie de afuera ve su tablero |
| El vínculo | El mensaje. No hay una tercera cosa que mantener en sincronía |

Quien pide ve el estado del **pedido** (pendiente, en curso, respondido), no el subárbol del ejecutor. Si
más adelante hace falta ver el estado de la tarea ajena sin preguntar, es una lectura recortada (título y
estado) de la tarea que nació de su mensaje: Etapa 3, y solo si la medición lo pide.

`st wait` no cambia: la respuesta ya reactiva. Un tipo de espera interno sobre una tarea de otro proyecto
(IT §7 riesgo 5) queda descartado mientras la respuesta alcance.

## 5. Archivos y entregables

- **Entrega = adjuntar.** Un mensaje que cruza con adjuntos crea, para cada uno, una fila nueva en el
  proyecto que lo recibe apuntando al mismo contenido (el almacén ya está direccionado por sha256; no se
  copian bytes) (IT §3 fila 6.6) **[C]**. El que recibe lo baja con `st shared get`, lo ve en su
  biblioteca y decide qué hace con él. El que entrega conserva su fila.
- **Propiedad y ciclo de vida:** cada proyecto es dueño de su fila; borrar una no afecta a la otra; el
  contenido se colecciona cuando ninguna lo nombra, como hoy **[C]**. La cuota cuenta en los dos.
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
de la entrada y la persona lo ve en Conocimiento. La relación la autorizó la persona; qué se publica
dentro de ella es trabajo del equipo (D8).

**El conocimiento global no se usa para esto:** lo leen todos los proyectos (IT §7).

**Equipo sin repo:** conocimiento y biblioteca funcionan sin repo **[C]**; son su documentación.

## 7. Contexto y memoria de un agente que atiende a varios productos

Lo que hay que decir sin vueltas: **dentro de un mismo agente no hay aislamiento técnico entre
productos**. Memoria nativa, `HOME`, `/tmp`, credenciales, MCP y disco son uno (IT §5) **[C]**.

| Capa | Qué separa | Tipo |
| --- | --- | --- |
| Contexto del modelo | Un tema por pedido de cada producto ⇒ una sesión por tema. Lo de A no está en la ventana cuando trabaja para B | **Real**, existente |
| Encabezado | Cada mensaje dice de qué proyecto viene, armado por el backend | **Real**, Etapa 1 |
| Conocimiento del servicio | Etapa 2: una entrada registrada desde un tema ajeno lleva el proyecto de origen, y el contexto automático ofrece solo las generales y las de ese origen | Real para lo que el sistema ofrece; el agente puede buscar el resto |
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
| Los trabajos aislados exigen que el workspace sea un repo git | Un agente creado sin repo arranca con un repo local vacío (`git init`). Sin remoto, sin PR. **[S]** que `works` funcione sobre un repo sin commits |
| El protocolo y la skill `coordinar` hablan de PR, CI y merge | Un párrafo condicional: en un proyecto sin repo, el entregable es un archivo compartido o una entrada de conocimiento, y la revisión es sobre eso |
| Cada agente es un contenedor completo | Se acepta: es el costo de tener herramientas propias. Tres o cuatro agentes de servicios es el orden de magnitud razonable; se mide con las métricas de la Etapa 7 |
| Esperas de GitHub | No aplican |

**Herramientas compartidas (§6.8).** La herramienta vive en el contenedor del agente de servicios (skills,
MCP, CLIs): eso ya evita replicarla en cada producto **[C]**. Las credenciales:

| Credencial | Dónde | Estado |
| --- | --- | --- |
| Propias del servicio (generador de imágenes, herramienta de SEO) | Secretos del proyecto del servicio | **Bloqueadas en un pedido ajeno** por `chain-outside-project`. Es la decisión D4 |
| De la cuenta de un producto (su red social, su cuenta publicitaria) | Hoy no tienen un lugar correcto | Se posterga. La forma compatible: un secreto del servicio marcado «solo para pedidos de Producto A», legible únicamente en temas con ese origen. No se diseña hasta que exista la primera integración |

Publicar, gastar o actuar hacia afuera **nunca** se deriva de un pedido de otro proyecto: el agente que
ejecuta lo pregunta a la persona en su proyecto. Hoy eso lo sostiene solo la instrucción del agente (AR
A12) **[C]**; el backend no puede impedir lo que una credencial del contenedor permite. Por eso las
cuentas con capacidad de publicar o gastar no se cargan hasta decidir D10.

## 9. El Manager

| Capacidad | Hoy (8B) | Propuesta |
| --- | --- | --- |
| **Observar** el estado de los proyectos autorizados | Sí: `st overview`, `st changes`, tareas, conocimiento **[C]** | Sumar a esas dos lecturas los pedidos entre proyectos abiertos y los que esperan. Chico. Es lo único que se propone ahora |
| **Comunicarse** con los responsables | No: envíos cerrados en los dos sentidos **[C]** | Es 8C, ya diseñado. Con §2.2 y §3 construidos, 8C es «el Manager escribe en un tema del proyecto, al responsable»: el mismo camino, con su lista en lugar de la relación. Necesita la autorización de 8C, que no está dada |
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
| Qué agrega | Relación, responsable, descripción, pedido y respuesta en temas, entrega de archivos, origen visible, cierre del directo | Contexto publicado y conocimiento por origen; `--task` de quien pide, objetivo del ejecutor, segundo salto condicionado | Agente en varios proyectos, permisos por agente, secretos por relación, almacén de medios grandes, Manager que encarga |
| Datos nuevos | 1 tabla, 4 columnas | + 2 o 3 columnas, 1 índice reemplazado | Cambia `acp_agents.project_id`, almacén nuevo |
| Casos | B, D, F, G, H; A y C a medias | A–H salvo E | A–H |
| Diferencia de arquitectura | Ninguna con hoy: un tema más y una comprobación más | Ninguna: columnas sobre lo mismo | **Sí**: rompe «un agente, un proyecto», que sostiene toda la frontera (AR B1) |
| Riesgo | Bajo: aditivo, se apaga borrando filas | Bajo a medio | Alto |
| Recomendación | **Hacer** | Hacer después de usar el mínimo dos semanas | Descartar el agente multi-proyecto; el resto, cuando haya una necesidad concreta |

**Lo que se puede hacer hoy sin código** (y sirve para probar la idea): crear el proyecto de servicios sin
repo; pasar los pedidos entre proyectos a mano (la persona copia el pedido al tema del otro proyecto y
adjunta los archivos); poner en el conocimiento global lo que deban leer todos. Es lo que la Etapa 1
automatiza.

## 12. Casos de uso

| Caso | Flujo con la propuesta | Etapa |
| --- | --- | --- |
| **A** Marketing de un producto | Relación Servicio→Producto. Lee las entradas publicadas y «Estado público»; si falta algo, le escribe al responsable o al especialista; pide capturas y las recibe como adjuntos en su tema | 1 (pedir) + 2 (leer) |
| **B** Multimedia para un producto | Relación Producto→Multimedia. El diseñador pide con referencias adjuntas; Multimedia entrega en la respuesta; las correcciones van por el mismo tema; el producto incorpora los archivos con sus propios agentes. Multimedia nunca ve el repo | 1 |
| **C** Investigación de un negocio nuevo | El servicio trabaja en su proyecto, sin producto. Cuando se crea el producto: relación Producto→Servicio y el servicio publica sus entradas; o entrega el informe como archivo en un primer pedido | 1 (entrega) + 2 (publicar) |
| **D** Propuesta de mejora | Relación Marketing→Producto. Pedido al responsable; este lo evalúa en su proyecto con sus reglas. Marketing no toca código | 1 |
| **E** Supervisión global | El Manager ve pedidos entre proyectos en `st overview` y lo cuenta a la persona. Pedir información a los responsables es 8C | 1 (ver) + 8C |
| **F** Aislamiento entre dos clientes | Cada producto ve solo sus temas y sus archivos; ninguna comprobación mira a terceros. Dentro del servicio: temas separados; si no alcanza, un agente por producto (§7) | 1 |
| **G** Entre especialistas | Relación entre los dos proyectos (una fila por sentido). Se escriben por nombre; los responsables no participan | 1 |
| **H** Servicio sin código | Proyecto sin repo, con los ajustes de §8 | 0–1 |

## 13. Cambios por capa y etapas

| Etapa | Contenido | Backend y persistencia | CLI y runner | Frontend | Talla | Depende de |
| --- | --- | --- | --- | --- | --- | --- |
| **0** Preparación | Tests de caracterización de la frontera actual (AR §5); laboratorio de memoria por directorio (§7) y de `works` sin commits (§8) | Solo tests | — | — | S | — |
| **1** Pedir y responder | §2, §3, §5, encabezado con origen, tope por relación, cierre del directo | Migración aditiva: `project_links`, `projects.lead`, `acp_agents.description`, `conversations.origin_*`. `POST /messages`, reclamo y `waitReason` (van juntos), fila de compartido al cruzar, `GET /agents` | `st agents`, `st send --project`, encabezado (`header.mjs`), protocolo | Ajustes del proyecto (relaciones, responsable), descripción del agente, origen en el tema y en el mensaje, tarjeta de pedido saliente. Detalle: CX·4 | **L** (la mayor parte en `POST /messages` y el reclamo) | 0 |
| **2** Contexto publicado | §6, conocimiento por origen (§7) | `knowledge`: marca de publicada y proyecto de origen; lectura por relación | `st know --project`, `[st-contexto]` | Marca en Conocimiento | M | 1 |
| **3** Tareas y segundo salto | §4, §3.4 | `--task` a través de una relación; origen de objetivo por mensaje y proyecto (8C §3.5); regla del segundo salto | `st send --task` | Pedido asociado en la tarea | M | 1, medición |
| **8C** Manager encarga | §9 | Excepción de envío para el Manager hacia el responsable | Protocolo del Manager | Tarjeta de encargo | S–M sobre la 1 | 1, autorización de 8C |
| Postergado | Secretos por relación, medios grandes, biblioteca publicada | — | — | — | — | Una necesidad concreta |

Invariantes del repo que la Etapa 1 toca y hay que respetar (IT §7): toda escritura por `AcpAgents`;
`waitReason` espeja el reclamo; lecturas frecuentes por índice sin `OR` entre columnas; migraciones solo
aditivas.

**Pruebas, migración y rollback:** los fija AR §5 y los completa `@qa` al revisar este documento. En
resumen: caracterizar antes, un caso de API por cada regla de §3.3, laboratorio con tres proyectos, y
rollback en dos niveles (borrar la relación corta todo al instante; volver a la imagen anterior deja las
filas inertes porque la migración es aditiva).

## 14. Riesgos

| Riesgo | Mitigación | Queda |
| --- | --- | --- |
| Un servicio mezcla datos de dos productos | Tema y sesión por origen; conocimiento por origen (Etapa 2); agente por producto donde importe | Memoria nativa y disco comunes (§7) |
| Lavado de permisos por un intermediario | Un salto; relación leída contra el proyecto del tema de origen | Lo que el intermediario copie a mano en su respuesta |
| Inyección desde otro proyecto | Origen en el encabezado, neutralización de encabezados falsos, autoridad solo de la persona | Un pedido ajeno se trabaja por diseño: puede pedir algo indebido dentro de lo que el agente ya puede hacer |
| Acciones externas pedidas desde afuera | Pregunta a la persona; no cargar credenciales de publicación o gasto hasta D10 | Lo sostiene la instrucción, no el backend |
| Tormenta sobre un servicio | Tope de pendientes por relación; presupuesto de quien pide | Un servicio con un slot sigue siendo un cuello: se ve en métricas |
| Revocar con trabajo en curso | Relectura al reclamar; aviso a quien pidió | El turno que ya corre termina y su respuesta vuelve |
| El cambio toca `POST /messages` y el reclamo, las dos piezas más delicadas | Etapa 0 primero; migración aditiva; un PR por regla | Es el costo real de la Etapa 1 |
| Red compartida entre contenedores (#291) | Ninguna nueva: riesgo aceptado con un solo usuario | Pasa a ser bloqueante si un servicio ejecuta artefactos ajenos o entra otra persona |
| Contexto publicado desactualizado | Fecha de verificación visible; paso del release | Depende de que el equipo lo haga |

## 15. Decisiones de la persona

| # | Decisión | Recomendación |
| --- | --- | --- |
| D1 | ¿Un solo permiso dirigido por relación, sin matriz ni permisos por agente? | Sí |
| D2 | ¿Primera versión de un solo salto (un pedido ajeno no se subdelega a un tercer proyecto)? | Sí; revisar con datos |
| D3 | ¿Un agente de servicios para varios productos con separación organizativa, y un agente por producto solo donde la mezcla sea inaceptable? | Sí; decir qué productos caen en el segundo grupo |
| D4 | ¿Un servicio puede usar **sus propios** secretos al atender un pedido de un proyecto con relación? Hoy se le niegan | Sí, pero como marca por relación, apagada por defecto. Sin esto, las herramientas del servicio usan credenciales guardadas en su contenedor, que no tienen ninguna protección |
| D5 | ¿Cerrar el mensaje directo sin tema hacia otro proyecto cuando exista el camino nuevo? | Sí |
| D6 | ¿El Manager sigue solo leyendo hasta autorizar 8C, que se construye sobre la Etapa 1? | Sí |
| D7 | ¿Postergar los medios de más de 95 MiB hasta que exista un equipo que los produzca? | Sí |
| D8 | ¿Los agentes de un proyecto pueden marcar entradas como publicadas, o solo la persona? | Los agentes; la persona lo ve y lo revierte |
| D9 | ¿El responsable de cada proyecto lo elige la persona en los Ajustes? | Sí |
| D10 | Política para publicar, gastar y actuar hacia afuera cuando existan esas integraciones | Siempre con una pregunta a la persona; definirla antes de cargar la primera credencial de ese tipo |
| D11 | ¿Autorizar la Etapa 0 (solo tests y laboratorio) como primer paso? | Sí |

— `@architect` (Shared Terminal)
