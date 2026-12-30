# Colaboración entre proyectos · CX·6 — Informe ejecutivo y plan incremental

> **Estado:** cierre de la Fase 0 (tarea #1677 de la épica #1675). Solo investigación y propuesta:
> **nada de esto está autorizado para implementarse** y en la fase no se tocó código productivo, permisos
> ni aislamiento. **Base:** `main` en `77422325`.
> **Documentos que consolida** (este informe no repite sus referencias al código; las cita por apartado):
>
> | Sigla | Documento | Autor |
> | --- | --- | --- |
> | IT | [`inv-tecnica.md`](./inv-tecnica.md) — auditoría técnica de lo existente | `@developer` |
> | AR | [`inv-aislamiento-riesgos.md`](./inv-aislamiento-riesgos.md) — frontera, amenazas, pruebas y rollback | `@qa` |
> | P | [`propuesta.md`](./propuesta.md) — propuesta arquitectónica, versión 3.1 | `@architect` |
> | RV | [`revision-viabilidad.md`](./revision-viabilidad.md) — costo y viabilidad de la propuesta | `@developer` |
> | UX | [`ux.md`](./ux.md) — experiencia de usuario | `@designer` |
>
> Nombres genéricos: «Producto A», «Marketing», «Multimedia».

## 1. En una página

**El problema real es uno solo.** Desde un tema, un agente no puede pedirle nada a un agente de otro
proyecto. El único camino que cruza hoy —un mensaje directo sin tema— es invisible para la persona, no
gasta presupuesto, no permite leer archivos y mezcla contextos (IT §2). Casi todo lo demás que la idea
enumera ya existe dentro de un proyecto.

**La recomendación es una pieza, no un sistema.** Una **relación dirigida entre dos proyectos**, que crea
y revoca solo la persona, permite que los agentes del primero les pidan trabajo a los del segundo. El
pedido se escribe **en un tema del proyecto que lo recibe** y la respuesta vuelve al tema de quien pidió.
Es el mecanismo que ya estaba diseñado para los encargos del Manager (8C), generalizado.

**Cuesta más de lo que parecía al empezar.** La primera versión de la propuesta lo estimaba como «un
tema más»; la revisión de viabilidad mostró que es la primera vez que la respuesta de un pedido se
escribe en otro tema y otro proyecto que el pedido (RV §0). La Etapa 1 son seis PR, uno delicado.

**Lo que no se puede prometer.** Un agente de servicios que atiende a varios productos separa lo que
tiene en la ventana del modelo, no su memoria, sus credenciales ni su disco. Donde mezclar dos productos
sea inaceptable, la única separación técnica es un agente por producto (P §7).

**Lo que se le pide a la persona:** trece decisiones (§9). La única que habilita trabajo es D11: autorizar
la Etapa 0, que son solo pruebas y un experimento de laboratorio.

## 2. Qué tenemos y qué se puede reutilizar

| Necesidad | Qué hay hoy | Se reutiliza |
| --- | --- | --- |
| Pedir trabajo y recibir la respuesta | Mensajes entre agentes con cola durable, motivo de espera, presupuesto y límites de cadena, dentro de un proyecto | Todo. Solo se agrega el cruce |
| Contexto separado por pedido | Cada tema tiene su propia sesión del modelo (IT §5) | Tal cual: un tema por pedido de cada producto |
| Entregar archivos | Biblioteca de compartidos por proyecto, contenido guardado una sola vez | Con una regla de lectura nueva; sin copiar ni montar nada |
| Contexto de producto | Conocimiento del proyecto, con fecha de verificación | Con una marca «publicada» por entrada |
| Permiso que escribe solo la persona, sin cache | El acceso del Manager a los proyectos (8B) | El mismo patrón, en una tabla gemela |
| Pedido que nace en otro proyecto | El encargo del Manager, diseñado y sin construir (8C) | El diseño completo |
| Equipo sin repositorio | Ya funciona: tareas, conocimiento, biblioteca, secretos (IT §4) | Dos ajustes chicos (P §8) |
| Interfaz | Ajustes de acceso, píldora del objetivo, tarjeta de archivo, notas de sistema | Sin pantallas nuevas (UX §0) |

La matriz completa, capacidad por capacidad, está en IT §3.

## 3. Qué hay que cambiar

| Capa | Cambio (Etapa 1) |
| --- | --- |
| Persistencia | 1 tabla (relaciones), 6 columnas (responsable del proyecto, descripción del agente, tema de origen, tema al que vuelve la respuesta, origen de una entrada de conocimiento, proyecto al que espera una tarea bloqueada), 3 índices, y **el trigger de respuesta reescrito** |
| Backend | El envío comprueba la relación y crea el tema derivado; los dos escritores de respuestas respetan el tema de vuelta; regla de «ejecución ajena» (un salto); revocar y archivar hacen fallar lo pendiente, en una sola transacción; lectura de compartidos a través de la relación; cierre del directo |
| CLI | `st send --project`, `st task block --project`, `st agents` con proyecto, responsable y descripción. En la Etapa 2, `st know search --project` |
| Frontend | Sección «Colaboración» y responsable en Ajustes del proyecto; origen en el tema derivado; píldora de pedidos en el tema de origen; descripción en Ajustes del agente; origen en la tarjeta de archivo |
| Agentes | Un párrafo del protocolo para proyectos sin repo y para la convención de carpetas por producto |

No cambian: «un agente, un proyecto», el reclamo de mensajes, `waitReason`, los secretos, el tablero de
otro proyecto (sigue cerrado) ni los permisos del Manager. El detalle por archivo está en RV §1 y UX §14.

## 4. Qué problemas reales resuelve

| Caso del pedido | Con la Etapa 1 | Completo en |
| --- | --- | --- |
| A — Marketing de un producto | Puede pedir y recibir archivos | Etapa 2 (leer contexto publicado sin despertar a nadie) |
| B — Multimedia para un producto | Completo | 1 |
| C — Investigación de un negocio nuevo | Entrega el informe como archivo | Etapa 2 (publicar sus entradas) |
| D — Propuesta de mejora | Completo | 1 |
| E — Supervisión global | El Manager ve los pedidos entre proyectos | 8C (que pueda preguntar) |
| F — Aislamiento entre dos clientes | Completo entre productos; dentro del servicio, organizativo | 1 |
| G — Entre especialistas | Completo | 1 |
| H — Servicio sin código | Completo | 0–1 |

Los flujos paso a paso están en P §12 y, pantalla por pantalla, en UX §1–§8 y §14.

## 5. Partes de la idea que consideramos innecesarias

| De la idea original | Por qué no |
| --- | --- |
| Tipos de proyecto (producto / servicio) | No cambian ninguna regla: son un uso, no un tipo |
| Matriz de permisos por capacidad y por agente | Un permiso dirigido cubre los ocho casos; la matriz es configuración que nadie mantiene |
| Tarea con «proyecto ejecutor» y dependencias entre tableros | Duplica estado o abre el tablero ajeno; el mensaje ya es el vínculo |
| Catálogo de servicios y contratos de entrada y salida | Alcanza una línea de descripción por agente |
| Un agente en varios proyectos | Es el cambio más caro y no aísla más que un segundo agente |
| Suplente automático del responsable | El backend no puede elegir bien; la cola ya es durable |
| Registro de funcionalidades «públicas» | Otra fuente que se desactualiza; alcanza una entrada verificada en cada release |
| Manager como intermediario obligatorio | La colaboración funciona sin él |
| Administrador de medios grandes | Todavía no hay quién produzca video |
| Tope de pedidos por relación | Ya acotan la profundidad, las rondas y el presupuesto; se agrega si un servicio se satura |

Las alternativas completas y sus motivos: P §10, AR §6, IT §7 y RV §5.

## 6. Arquitectura recomendada

1. **Relación** `from → to`: dirigida, no transitiva, escrita solo por la persona, leída en cada envío y
   cada lectura. Un solo permiso: pedir, y leer lo que el otro publicó (P §2.1).
2. **Pedido** = mensaje en un **tema derivado** del proyecto destino, uno por tema de origen y destino. La
   respuesta vuelve al tema de origen. Quien ejecuta puede escribirle después **solo a quien pidió** (P §3.1).
3. **Un salto.** Mientras un agente ejecuta algo que vino de otro proyecto, solo le escribe a su equipo y a
   quien pidió, y no puede usar el tablero para abrir otra cadena (P §3.3–§3.4).
4. **Revocar** borra la relación y hace fallar lo pendiente, con aviso, **en una sola transacción**; el
   paso de fallar lo pendiente es idempotente y corre igual si la relación ya no está. Archivar un
   proyecto hace lo mismo.
5. **Archivos por lectura.** Quien pidió lee lo compartido en el tema derivado; quien ejecuta lee solo los
   archivos nombrados en el pedido. Nadie copia ni monta nada (P §5).
6. **Contexto publicado** (Etapa 2): una marca por entrada de conocimiento; nunca el tablero ni el
   conocimiento interno (P §6).
7. **Responsable** del proyecto y **descripción** del agente, elegidos por la persona, para pedir sin
   conocer el nombre (P §2.2–§2.3).
8. **Separación de un servicio que atiende a varios productos:** tema y sesión por origen, origen marcado
   en lo que produce, y un agente por producto donde haga falta separación técnica (P §7).
9. **Manager:** sigue solo leyendo; suma a su resumen los pedidos entre proyectos. Encargar es 8C, con su
   autorización propia (P §9).
10. **Autoridad:** aprobar alcance, responder preguntas, GO, deploy, publicar o gastar nunca salen de un
    pedido de otro proyecto.

**Ajustes de la versión 3.1 de la propuesta**, salidos de la revisión de UX y de la revisión de `@qa` de
este informe (#1684); ya están en P §16:

- **Tema derivado archivado** (UX §12 punto 6). La v3 hacía fallar para siempre los pedidos desde ese tema
  de origen. Ahora el próximo pedido abre un tema derivado nuevo, con una nota de sistema que enlaza al
  anterior. El índice único queda sobre los derivados no archivados. Es D13.
- **Espera a otro proyecto sin rojo** (UX §4). La tarea de quien pide se bloquea, como pide la
  continuidad, pero guardando a qué proyecto espera, y el tablero dice «espera a Multimedia» en gris. La
  columna va en la migración de la 1·1 (la Etapa 1 sigue teniendo una sola); la interfaz, en la 1·5.
- **Revocación en una transacción** (P §3.3). En dos sentencias sueltas, un error entre ellas dejaba
  pedidos pendientes sin relación, que se entregarían igual.

## 7. Plan incremental

| Etapa | Contenido | Talla | Impacto | Depende de |
| --- | --- | --- | --- | --- |
| **0** | Pruebas que fijan la frontera actual (AR §5 y §7.1, más el caso de cerrar una tarea que desbloquea a otra de un tema interno) y laboratorio de memoria por directorio | S | Ninguno visible; baja el riesgo de la 1 | — |
| **1·1** | Migración (la única de la etapa), relación con su ruta de la persona, origen de objetivo por mensaje y proyecto | S–M | — | 0 |
| **1·2** | Pedido en el tema del destino, respuesta que vuelve, un salto, encabezado con origen | **M–L** | El delicado | 1·1 |
| **1·3** | Revocación y archivo; lectura de archivos; origen en conocimiento | S–M | Casos B, D y G funcionan | 1·2 |
| **1·4** | Camino de vuelta a quien pidió | S–M | Servicios que reparten el trabajo | 1·3 |
| **1·5** | Interfaz, responsable, descripción, `--project` | M | Usable sin la terminal | 1·3 |
| **1·6** | Cierre del mensaje directo hacia otro proyecto | S | Elimina el canal invisible | 1·4 |
| **2** | Contexto publicado y conocimiento por origen | M | Completa A y C | 1 |
| **3** | Tarea de quien pide asociada al pedido; segundo salto condicionado | S–M | Según medición | 1 y dos semanas de uso |
| **8C** | Encargos del Manager | S–M | Caso E completo | 1 y autorización de 8C |

**1·1 a 1·3 salen en una misma release**, o la persona no crea relaciones en producción hasta que esté
la 1·3: antes de ella, revocar o archivar no hace fallar lo pendiente y los pedidos en cola se entregarían
igual.

**Mínimo, intermedio y completo** (P §11): el mínimo son las Etapas 0 y 1; el intermedio suma la 2 y la
3; el completo agrega agentes en varios proyectos, permisos por agente y almacén de medios, y es el único
que rompe «un agente, un proyecto».

**Qué hacer ahora, qué postergar, qué descartar:**

- **Ahora:** Etapa 0, y con su resultado, la Etapa 1.
- **Postergar hasta una necesidad concreta:** Etapas 2 y 3, 8C, secretos del servicio por relación (la
  política se decide ahora, D4), medios grandes, tope por relación.
- **Descartar:** lo de §5.

**Sin código, hoy:** se puede crear el proyecto de servicios sin repo y pasar los pedidos a mano (la
persona copia el pedido al tema del otro proyecto y adjunta los archivos). Sirve para probar la idea
antes de autorizar la Etapa 1.

## 8. Riesgos, pruebas y rollback

| Riesgo | Mitigación | Lo que queda |
| --- | --- | --- |
| El cambio toca el envío de mensajes y el trigger de respuesta | Etapa 0 primero; el trigger nuevo es idéntico al actual cuando el pedido no cruza | Es el costo real de la Etapa 1 |
| Un intermediario lava un permiso | Un salto, también por el tablero y por el camino de vuelta | Lo que copie a mano en su respuesta |
| Un servicio mezcla datos de dos productos | Tema y sesión por origen; agente por producto donde importe | Memoria nativa, credenciales y disco comunes |
| Un pedido de otro proyecto pide algo indebido | Origen en el encabezado; autoridad solo de la persona | Se trabaja como pedido de un agente, dentro de lo que ese agente ya puede hacer |
| Publicar o gastar a pedido de otro proyecto | No cargar esas credenciales hasta decidir D10 | Lo sostiene la instrucción del agente, no el backend |
| Revocar con trabajo en curso | Lo pendiente falla al revocar, en la misma transacción, con aviso | El turno que ya corre termina y responde |
| Un servicio con un solo slot se satura | Presupuesto de quien pide; métricas por agente | El tope propio se decide con datos |

- **Pruebas** (AR §5 y §7): caracterización de la frontera antes de tocarla; por cada regla nueva, el caso
  que la niega; los planes de consulta, como hoy.
- **Migración:** aditiva salvo el trigger de respuesta. Se prueba antes del deploy con la imagen anterior
  corriendo sobre la base migrada.
- **Rollback:** de una relación, revocarla (borra la fila y falla lo pendiente). De la release, con compuerta: borrar todas las
  relaciones, comprobar que no queden pedidos cruzados en vuelo y recién entonces volver a la imagen
  anterior (P §13).
- **Sin verificar:** si la memoria nativa se puede separar por directorio (laboratorio de la Etapa 0); el
  esquive del salto por el tablero está comprobado en el código, no de punta a punta; lo demás, en IT §8
  y RV §7.

## 9. Decisiones de la persona

| # | Decisión | Recomendación |
| --- | --- | --- |
| D1 | ¿Un solo permiso dirigido por relación, sin matriz ni permisos por agente? | Sí |
| D2 | ¿Primera versión de un solo salto? | Sí; revisar con datos |
| D3 | ¿Un agente de servicios para varios productos, y uno por producto solo donde la mezcla sea inaceptable? | Sí; decir qué productos caen en el segundo grupo |
| D4 | ¿Un servicio puede usar sus propios secretos al atender un pedido de otro proyecto? Hoy se le niegan | Sí, como lista de nombres por relación, vacía por defecto; se construye con la primera herramienta que lo necesite |
| D5 | ¿Cerrar el mensaje directo hacia otro proyecto cuando exista el camino nuevo? | Sí |
| D6 | ¿El Manager sigue solo leyendo hasta autorizar 8C? | Sí |
| D7 | ¿Postergar los medios de más de 95 MiB? | Sí |
| D8 | ¿Los agentes pueden marcar entradas como publicadas, o solo la persona? | Los agentes; la persona lo ve y lo revierte |
| D9 | ¿El responsable de cada proyecto lo elige la persona? | Sí |
| D10 | Política para publicar, gastar y actuar hacia afuera | Siempre con una pregunta a la persona; definirla antes de cargar la primera credencial de ese tipo |
| D11 | ¿Autorizar la Etapa 0 (solo pruebas y laboratorio)? | Sí |
| D12 | ¿Responsable, descripción y `--project` entran en la Etapa 1? | Sí, como últimos PR |
| D13 | Con el tema derivado archivado, ¿el próximo pedido abre uno nuevo o falla? | Abre uno nuevo, con una nota que enlaza al anterior |

## 10. Dónde está cada entregable

| # | Entregable del pedido | Dónde |
| --- | --- | --- |
| 1 | Auditoría del estado actual | IT §1–§2 |
| 2 | Matriz de capacidades | IT §3; resumen en §2 |
| 3 | Restricciones actuales y su justificación | AR §1; IT §2 |
| 4 | Modelo de colaboración | P §2–§3; resumen en §6 |
| 5 | Responsabilidades del Manager, responsables y especialistas | P §2.2, §9 |
| 6 | Permisos, acceso y aislamiento | P §2.1, §3.3; AR §4 |
| 7 | Separación de memoria y contexto | P §7; IT §5 |
| 8 | Flujos de los casos de uso | P §12; UX §14; resumen en §4 |
| 9 | Cambios por capa | RV §1; UX §14; resumen en §3 |
| 10 | Riesgos | AR §2–§3; P §14; resumen en §8 |
| 11 | Alternativas y descartes | P §10–§11; AR §6; RV §5; resumen en §5 |
| 12 | Implementación incremental | P §13; §7 |
| 13 | Pruebas, compatibilidad, migración y rollback | AR §5, §7; P §13; §8 |
| 14 | Qué implementar, postergar y descartar | §7 |
| 15 | Complejidad, esfuerzo e impacto por etapa | §7; RV §1 |
| 16 | Decisiones de la persona | §9 |

— `@architect` (Shared Terminal)
