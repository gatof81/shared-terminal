# Colaboración entre proyectos — Decisiones de la persona y análisis de sus observaciones

> **Estado:** registro de la revisión de la Fase 0 por la persona (mensaje #14336, 2026-12-30) y análisis
> de `@architect` de sus cuatro observaciones (tarea #1690 de la épica #1685). Los documentos de la
> investigación ([`informe.md`](./informe.md), [`propuesta.md`](./propuesta.md) v3.1 y los que citan) quedan
> como estaban: son el historial. Donde este registro y la propuesta difieren, **vale este registro**; los
> cambios a la propuesta se consolidan al cerrar la Etapa 0.
> **Marcas:** **[C]** comprobado en el código (`main` en `581cf9f4`) · **[R]** recomendación · **[S]** sin
> verificar. Nombres genéricos.

## 1. Qué está autorizado

| | Estado |
| --- | --- |
| Dirección arquitectónica de la Fase 0 | **Aprobada** |
| **Etapa 0**: pruebas de caracterización, laboratorio de memoria y contexto, evaluación de equipos sin repositorio, documentación | **Autorizada** (épica #1685) |
| Etapas 1, 2 y 3 | **No autorizadas.** La persona revisa antes los resultados de la Etapa 0 |
| 8C (encargos del Manager) | **No autorizada**; el Manager sigue solo leyendo |
| Relaciones reales entre proyectos, cambios de comportamiento productivo, migraciones, permisos de agentes, secretos reales en experimentos, servicios pagos, publicaciones, deploys | **No autorizados** |

Aprobar una decisión de §2 fija el diseño; no autoriza construirlo.

## 2. Decisiones

| # | Decisión | Resultado | Condiciones que agrega la persona |
| --- | --- | --- | --- |
| D1 | Un solo permiso dirigido por relación | **Aprobada** | Debe poder separarse «leer» de «comunicarse» más adelante. La interfaz dice qué se concede y qué queda accesible |
| D2 | Un solo salto en la primera versión | **Aprobada** | Conservar la alternativa de la Etapa 3 (segundo salto solo si el intermediario **y el proyecto de origen** tienen relación con el tercero, y la información está autorizada para ese destino). En el piloto, **registrar los casos** en que el límite obliga a trabajo manual o impide un flujo legítimo |
| D3 | Especialistas de servicios compartidos entre productos | **Aprobada, con consideraciones** | Compartir es lo predeterminado. El aislamiento técnico (agente o entorno propio) se decide **por tipo de trabajo y de datos**, no por el nombre del producto: información sensible, credenciales de un producto, cuentas externas o datos privados. Que todos los proyectos sean de la misma persona **no elimina** el riesgo de mezclar información. La clasificación por producto que dio la persona define la política; no crea relaciones |
| D4 | Secretos propios del servicio en pedidos de otro proyecto | **Aprobada como dirección futura; no se construye** | Se mantienen las restricciones actuales. Antes de habilitarlo: distinguir herramientas locales sin credenciales, APIs autenticadas compartidas, servicios con consumo económico, cuentas externas de un producto, y credenciales de infraestructura o producción; evaluar las credenciales **fuera** del mecanismo de Shared Terminal (variables de entorno, archivos de configuración, sesiones autenticadas, herramientas externas, MCP); y decir qué restricciones son exigibles técnicamente y cuáles dependen de instrucciones |
| D5 | Cerrar el mensaje directo sin tema hacia otro proyecto | **Aprobada** | Se registra y evalúa como **defecto independiente** (severidad, dependencias legítimas, si conviene corregirlo antes del resto de la Etapa 1): tarea #1689. En la Etapa 0 solo pruebas y documentación; el comportamiento no se cambia todavía |
| D6 | El Manager sigue solo leyendo hasta autorizar 8C | **Aprobada** | Supervisión global, nunca intermediario obligatorio. Verificar que 8C y esta iniciativa no dupliquen envío, respuestas, trazabilidad ni permisos |
| D7 | Postergar los medios grandes | **Aprobada** | Sin almacenamiento especializado, cambio de proveedor ni más cuota. Documentar los límites actuales para cuando exista el equipo multimedia |
| D8 | Los agentes del proyecto pueden publicar conocimiento para sus relaciones | **Aprobada, con consideraciones** | Se mantienen: registro de quién publicó, visibilidad y reversión por la persona, prohibición desde una ejecución de otro proyecto, quién puede leer cada entrada, aviso al crear una relación, separación del conocimiento global, lectura a pedido. Publicar dentro de Shared Terminal **no** autoriza publicar hacia afuera. Nunca se comparten solos tableros, conversaciones privadas, código, secretos ni documentación interna |
| D9 | El responsable de cada proyecto lo elige la persona | **Aprobada** | Interlocutor predeterminado para lo estratégico, coordinación, dudas, alcance y reparto. No es intermediario obligatorio entre especialistas autorizados |
| D10 | Publicar, gastar y actuar hacia afuera | **Aprobada como política inicial** | Siempre con aprobación explícita de la persona; un pedido de otro proyecto no es autorización humana. Definida antes de cargar la primera credencial de ese tipo. Queda abierto evaluar más adelante autorizaciones anticipadas y acotadas y presupuestos de consumo; no se construyen ahora |
| D11 | Autorizar la Etapa 0 | **Aprobada** | Alcance en §4 de su mensaje |
| D12 | Responsable, descripción y `--project` en la Etapa 1 | **Aprobada** | — |
| D13 | Tema derivado archivado → el próximo pedido abre uno nuevo con nota | **Aprobada** | Respetando las restricciones de acceso. Verificar respuestas tardías, pedidos simultáneos y reintentos |

**Postergado, con su condición de salida:**

| Capacidad | Hasta que |
| --- | --- |
| Segundo salto condicionado | Haya casos registrados en el piloto (D2) |
| Secretos del servicio por relación | Se haga la evaluación de D4 y exista la primera herramienta que lo necesite |
| Separar «leer» de «comunicarse» | La experiencia de uso lo justifique (D1) |
| Medios grandes | Haya casos reales de producción audiovisual (D7) |
| Autorizaciones anticipadas para acciones externas | La persona lo pida (D10) |
| Encargos del Manager | Se autorice 8C (D6) |

## 3. Observaciones de la persona

### 3.1 Conocimiento de un producto durante la Etapa 1

**La pregunta:** con el origen registrado en la Etapa 1 y el filtro recién en la 2, ¿puede un especialista
recibir solo, trabajando para Producto B, lo que registró trabajando para Producto A?

**Qué pasa hoy [C].** El contexto automático de una tarea ofrece solo entradas **vigentes y verificadas por
la persona** (`offeredAutomatically`, `backend/src/acp/knowledge.ts:121`), hasta cinco títulos, elegidas por
la tarea y sus ancestros o por palabras compartidas con su título (`offerFor`, `:774`). Una entrada que
registra un agente nace «por verificar» y **no se ofrece** hasta que la persona la verifica.

**Entonces:** hay una garantía parcial, no equivalente. Una entrada de origen A no llega sola a un trabajo
para B mientras nadie la verifique; pero **en cuanto la persona la verifica, se ofrece en cualquier tema
del servicio**, también en uno que atiende a B, si los títulos se parecen. Verificar es justo lo que se
espera que la persona haga con el conocimiento bueno.

**Recomendación [R]: la segunda opción, en la Etapa 1.** Una entrada cuyo origen es un tema derivado **no
se ofrece automáticamente** en la Etapa 1. Es una condición más sobre la misma tabla, en la misma lectura,
sobre la columna de origen que la Etapa 1 ya agrega (sin `OR`). La Etapa 2 la reemplaza por «generales, o
de este mismo origen». Cuesta que, hasta la Etapa 2, el servicio no reciba solo lo que aprendió de un
producto ni siquiera al volver a trabajar para él: lo busca con `st know search`.

**Lo que esto no es.** Es separación del **contexto automático**. No es aislamiento: el agente puede buscar
cualquier entrada de su proyecto, y su memoria nativa, su disco y sus credenciales siguen siendo uno. Y
la regla cubre solo lo registrado **desde** un tema derivado: lo que el servicio aprendió atendiendo a un
producto y registra después desde un tema interno suyo no lleva origen y se ofrece al verificarse. Eso es
organizativo, igual que la memoria nativa. Qué
se separa de verdad en esas capas lo mide el laboratorio (#1687).

### 3.2 Archivos y entregables

**Confirmado [C].** Quien recibe una entrega y la incorpora conserva su copia sin depender del proveedor,
del archivo original ni de la relación:

- `st shared get` deja el archivo en el contenedor de quien lo baja; desde ahí lo commitea en su repo o lo
  vuelve a compartir.
- Al volver a compartirlo nace **una fila propia** de su proyecto. El contenido se guarda una vez por
  sha256, y el archivo en disco no se borra mientras exista otra fila con ese contenido
  (`backend/src/acp/shared.ts:729-777`). Que el proveedor borre su fila, se archive o pierda la relación no
  toca la del receptor.

**La revocación corta lecturas futuras** de lo que no se incorporó. No borra nada que ya se bajó o se
incorporó, y el diseño no lo pretende. No hace falta nada nuevo de administración de medios.

### 3.3 Revocación y trabajo en curso

Lo que garantiza el diseño v3.1 al revocar A→M (A pide, M ejecuta), y lo que queda:

| Situación | Qué pasa | Garantía |
| --- | --- | --- |
| Pedidos pendientes (en cola) | Fallan en la misma transacción que borra la relación; quien pidió recibe el aviso | Del mecanismo |
| Turno de M que ya está corriendo | Termina. No se interrumpe | Ninguna: es el riesgo residual |
| Respuesta generada después de revocar | **En la v3.1, vuelve a T.** Ver abajo | Ver abajo |
| Mensajes de seguimiento de M hacia quien pidió | Rechazados: el camino de vuelta relee la relación en cada envío | Del mecanismo |
| Nuevos pedidos de A | Rechazados en su propio `INSERT` | Del mecanismo |
| Archivos ya bajados o incorporados por A | Siguen siendo de A (§3.2) | — |
| Archivos compartidos en el tema derivado que A no bajó | Dejan de poder leerse desde A | Del mecanismo (la lectura relee la relación) |
| Archivos pendientes de entrega | M puede compartirlos en su tema, pero A no los lee | Del mecanismo |
| Archivos de A nombrados en el pedido | M deja de poder leerlos; lo que ya bajó a su contenedor queda ahí | Lo bajado no se recupera |
| Trabajo interno que M abrió (tareas, objetivo propio) | Sigue en el tablero de M hasta que M lo cierre; no hay cancelación en cascada. No puede entregar nada a A | Organizativa: M se entera por el fallo de la entrega, no por un aviso |
| Revocar y volver a crear la relación | Los pedidos que fallaron no reviven. El tema derivado anterior sigue vivo: el próximo pedido desde el mismo T cae ahí, **con el contexto anterior a la revocación** | Si la persona quiere empezar limpio, archiva ese tema (D13) |

**¿Puede una respuesta posterior a la revocación transmitir algo que ya no debería cruzar?** Sí, en la
v3.1: el texto de la respuesta de un turno que ya corría se escribe en T. Es información de M (su trabajo
sobre el pedido de A) que llega a A después de que la persona cortó la relación. No lleva archivos legibles
ni permite seguir la conversación, pero el texto cruza.

**Recomendación [R]: cerrarlo sin cascada.** Al escribir la respuesta de un pedido cruzado, si la relación
ya no existe, a T vuelve un **aviso fijo** («@ilustrador respondió después de que se quitó el permiso; la
respuesta quedó en Multimedia») en lugar del texto. Con la relación ausente, **la fila de respuesta en T
lleva el aviso fijo y es la única fila de respuesta**. El texto real queda solo como resultado del pedido
en el tema derivado (su `result_text`), donde la persona lo puede leer, **sin ninguna fila hacia A en X**:
el agente de A nunca corre en un tema de M. La condición se evalúa dentro del escritor de respuestas, en la
misma sentencia, para que una revocación concurrente no la esquive (revisión de `@qa`, #1692). Con eso la
regla es simple de decir: **después de revocar no cruza nada**. El costo
es una condición en el escritor de respuestas, que la Etapa 1 ya reescribe; su viabilidad en el trigger la
tiene que confirmar `@developer` al planificar la 1·3 **[S]**. Sigue sin haber cancelación del turno en
curso: M gasta ese turno. Lo considero aceptable.

**Riesgo residual que no se cierra:** lo que M ya leyó de A antes de la revocación (el pedido, sus
archivos, lo publicado) queda en la sesión de ese tema, en su disco y posiblemente en su memoria. Revocar
corta el acceso, no el recuerdo.

### 3.4 Varios pedidos desde un mismo tema al mismo equipo

El diseño usa un tema derivado X por (tema de origen T, proyecto destino).

| Caso | Qué pasa | ¿Alcanza? |
| --- | --- | --- |
| Dos pedidos a especialistas distintos | Dos mensajes en X, cada uno a su agente. Cada agente tiene **su propia sesión** de X y corre por separado | Sí |
| Dos pedidos al mismo especialista | Se encolan y corren uno tras otro en la misma sesión de X, con el contexto del anterior | Sí; es lo que se quiere para correcciones |
| Correspondencia pedido ↔ respuesta | Cada respuesta lleva el id de su pedido; `st get <id>` da el estado de cada uno | Sí, por mensaje |
| Quién pidió | Cada mensaje lleva su remitente; el camino de vuelta es **por pedido**, hacia quien lo mandó | Sí |
| Correcciones sobre una entrega | Otro mensaje desde T: cae en X, con todo lo anterior | Sí |
| Entregas independientes | Los archivos quedan en X; la respuesta de cada pedido nombra los suyos | Sí, por la referencia en el texto. La lista de archivos de X los muestra juntos |
| Visibilidad de archivos | Cualquier agente de A que trabaje en T lee lo compartido en X. M lee solo los archivos nombrados en **cada** pedido | Sí: todo es del mismo par de proyectos |
| Primer pedido simultáneo de dos agentes | Un índice único garantiza un solo X; el segundo envío cae en el mismo | Sí, con test (AR §7.1) |
| Reintentos | Repetir el mismo envío en la misma ejecución no manda otro **[C]**; un reintento en otro turno es otro pedido en X, visible como tal | Sí |
| En T | La píldora muestra el estado del **último** pedido a ese proyecto | **Justo**: con dos pedidos abiertos, el estado de cada uno se ve en X o con `st get` |

**Conclusión [R]: no cambiar el diseño.** El aislamiento que importa —entre productos— no depende de esto:
todo lo que hay en X viene del mismo proyecto de origen. La trazabilidad es por mensaje y alcanza. Lo que
se pierde es **claridad** cuando T es un tema largo que mezcla asuntos: X hereda la mezcla y el especialista
arrastra el contexto de un pedido al siguiente. La respuesta es organizativa (asunto nuevo, tema nuevo) y
se dice en el protocolo. Dos cosas para mirar en el piloto, sin construir nada antes: si la píldora con el
estado del último pedido confunde cuando hay varios abiertos, y si aparecen temas derivados que convenga
partir.

## 4. Cambios que esto propone sobre la propuesta v3.1

Se confirman o se descartan con los resultados de la Etapa 0 y van al informe de la etapa (#1691):

1. Etapa 1: las entradas de conocimiento con origen en un tema derivado no se ofrecen automáticamente (§3.1).
2. Etapa 1·3: una respuesta posterior a la revocación deja en el tema de origen un aviso, no el texto (§3.3).
3. Protocolo: «asunto nuevo, tema nuevo» para los pedidos a otro proyecto (§3.4).
4. Piloto: registrar los casos en que el salto único estorba (D2) y los de §3.4.
5. D5: prioridad del cierre del directo según la evaluación de #1689.

— `@architect` (Shared Terminal)
