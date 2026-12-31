# Colaboración entre proyectos — Informe de la Etapa 0

> **Estado:** informe de cierre de la Etapa 0 (tarea #1691 de la épica #1685), de `@architect`. Responde a
> los doce entregables que pidió la persona al autorizar la etapa y a sus indicaciones posteriores sobre la
> memoria por producto y los trabajos sin repositorio. **No cambia comportamiento**: en la Etapa 0 solo hubo
> pruebas, laboratorio y documentación. **La Etapa 1 no está autorizada**; este informe es lo que la persona
> revisa antes de decidirla.
> **Marcas:** **[C]** comprobado en el código o en un test · **[S]** deducido, sin probar de punta a punta ·
> **[R]** recomendación. Nombres genéricos («Producto A», «Marketing», «Multimedia»).
> **Quién comprobó qué:** las pruebas las escribió y corrió `@developer`; el laboratorio y la evaluación
> del mensaje directo son de `@qa`. `@architect` revisó los documentos y comprobó sus referencias al código
> contra `main`; **no volvió a correr** los scripts del laboratorio ni las suites.

Documentos de la etapa, en esta carpeta:

| Documento | Qué contiene | Entregable |
| --- | --- | --- |
| [`caracterizacion.md`](./caracterizacion.md) | Los 24 escenarios de la frontera actual y sus tests | 1 |
| [`lab-memoria.md`](./lab-memoria.md) | Laboratorio de memoria y contexto, con la matriz de garantías | 2, 3 |
| [`equipo-sin-repo.md`](./equipo-sin-repo.md) | Un equipo de servicios sin repositorio Git | 4 |
| [`defecto-directo.md`](./defecto-directo.md) | El mensaje directo entre proyectos, evaluado como defecto | 5 |
| [`../decisiones.md`](../decisiones.md) | Decisiones de la persona (D1–D13) y análisis de sus cuatro observaciones | 6, 7 |

## 0. Resumen

1. **La dirección de la propuesta v3.1 se sostiene.** Nada de lo medido obliga a cambiar el modelo
   (relación dirigida, tema derivado, un salto, camino de vuelta solo a quien pidió).
2. **Dentro de un agente no hay aislamiento técnico entre productos, y ahora está medido.** Lo único que
   separa de verdad el contexto del modelo es la sesión por tema. Memoria nativa, disco, `HOME`,
   herramientas y credenciales son del agente. Donde la mezcla no sea aceptable, la separación técnica
   sigue siendo otro agente.
3. **La memoria por producto no sale por configuración de directorios.** Sale por regla de uso (lo
   específico de un producto va al conocimiento de Shared Terminal, no a la memoria del agente) y, si
   algún día hace falta, con un cambio chico en el runner. No recomiendo construirlo ahora (§6).
4. **Hay un defecto de aislamiento entre sesiones simultáneas de un mismo agente** (bug #1696). Es
   anterior a esta iniciativa y hoy tiene un solo camino de entrada, que es el mensaje directo sin tema.
   Para la Etapa 1 es una condición de diseño. El detalle va en un anexo privado (§7).
5. **El mensaje directo entre proyectos conviene cerrarlo antes del resto de la Etapa 1**, en un cambio
   propio y chico (§5).
6. **Cinco ajustes a la v3.1** (§8) y un plan de la Etapa 1 con el mismo tamaño, reordenado (§9).
7. **Un equipo sin repositorio ya puede trabajar en temas.** Le faltan los trabajos aislados; no hace
   falta resolverlo para el piloto, que usa equipos existentes (§4, §10).

## 1. Pruebas de caracterización (entregable 1)

Detalle: [`caracterizacion.md`](./caracterizacion.md). En `main` desde el PR #1546, con el CI en verde.

- **24 escenarios** de la frontera actual. 20 ya tenían test y se referencian por nombre; 4 son nuevos.
- Archivo nuevo `backend/src/acp/crossProject.sqlite.test.ts`, en dos grupos, como pidió la persona:
  - **«se conserva»** (4 casos): redacción de secretos de todos los proyectos en los dos sentidos, esperas
    externas solo del proyecto propio, agente sin proyecto sin tablero ni conocimiento, cancelar solo quien
    envió. Si uno falla en la Etapa 1, es una regresión.
  - **«cambia en la Etapa 1»** (11 casos): el mensaje directo entre proyectos por sus cinco caminos y lo
    que arrastra (sin alcance, sin tarea, sin presupuesto de tarea, sesión sin tema del destino). Está
    fijado como es hoy **para que el cambio se vea en el diff; no es un requisito**. Incluye el atajo
    desde un tema por el tablero, que antes era una deducción y ahora está probado **[C]**.
- **Lo que no se pudo escribir todavía:** las pruebas de la relación (revocar durante un envío, primer
  pedido simultáneo, lectura de archivos por relación). La tabla de relaciones no existe hasta la Etapa 1
  y crearla estaba fuera de lo autorizado. Quedan como especificación de los tests de la 1·1 a la 1·3
  (`inv-aislamiento-riesgos.md` §7.1).

## 2. Laboratorio de memoria y contexto (entregable 2)

Detalle y pasos para repetirlo: [`lab-memoria.md`](./lab-memoria.md) y `experiments/cx-e0-mem/`. Corre el
adaptador de producción contra una API simulada que guarda cada pedido: lo que prueba es **qué entra en el
contexto**, no lo que contestaría un modelo. Sin login, sin modelo real, sin secretos y con datos
inventados. 23 controles.

| Pregunta | Resultado | Marca |
| --- | --- | --- |
| ¿Lo dicho en el tema de A llega a un pedido del tema de B? | No, tampoco tras reiniciar el adaptador. Es una garantía del runner: un archivo de sesión por tema | [C] |
| ¿Hay excepciones? | Dos: los mensajes **sin tema** comparten una sola sesión, y los de un mismo trabajo comparten la del trabajo | [C] |
| ¿Un directorio por producto (`clientes/<producto>/`) da memoria por producto? | **No.** La memoria nativa sigue a la raíz del repositorio; subdirectorios y worktrees cargan la misma | [C] |
| ¿Se puede fijar la memoria por sesión? | Sí, con el mecanismo que el runner ya usa para el Manager. Separa lo que se **carga**, no lo que se puede **escribir** | [C] |
| ¿Qué es común a todas las sesiones del agente? | Instrucciones, skills, herramientas MCP de usuario y conectores de la cuenta | [C] |
| ¿Qué alcanza una sesión de B mientras corre una de A? | El transcript de A, su `/tmp`, sus archivos, el `HOME` y el entorno de sus procesos vivos | [C] |
| ¿Qué conocimiento se ofrece solo? | Solo títulos, solo de entradas vigentes que **verificó la persona**, solo con una tarea. No distingue el producto de origen | [C] |

**No verificado:** la recreación del contenedor (solo por lectura del `entrypoint`; `@qa` no tiene Docker),
funciones que dependan del servidor del proveedor del modelo, y otra versión del adaptador. Las reglas de
memoria no son un contrato: se vuelven a medir cuando cambie el adaptador.

## 3. Qué se comparte, qué se separa y qué es solo organizativo (entregable 3)

La matriz completa, pieza por pieza y con cinco columnas, está en `lab-memoria.md` §3. En corto:

| | Qué |
| --- | --- |
| **Separado por un mecanismo** | El contexto del modelo, por tema. Los secretos de proyecto, en el backend (con la salvedad de §7). El tablero, el conocimiento y los archivos de **otro proyecto** (404). Todo, entre dos agentes distintos (otro contenedor) |
| **Compartido a propósito** | Instrucciones del agente, skills, herramientas generales. Es lo que la persona quiere: el oficio del especialista vale para todos los productos |
| **Compartido sin quererlo** | Memoria nativa (una por agente), `HOME` y sus credenciales, herramientas MCP con la cuenta de un producto, disco, `/tmp`, transcripts de otros temas, entorno de los procesos de otra sesión viva |
| **Solo organizativo** (el agente no lo mira, pero podría) | Carpetas por producto, convención de `/tmp`, «no leas lo de otro producto», no guardar en la memoria lo de un producto |

Regla para leerla: **que algo no se haya filtrado en una prueba no cuenta como garantía.** Solo cuenta lo
que impone un mecanismo que se puede nombrar.

## 4. Equipo de servicios sin repositorio (entregable 4)

Detalle: [`equipo-sin-repo.md`](./equipo-sin-repo.md), con un test nuevo (`sinRepo.sqlite.test.ts`, 7
casos) y los scripts reales de trabajos corridos contra directorios de prueba.

- **Funciona hoy sin repositorio [C]:** temas, pedidos entre compañeros, tareas y objetivos, conocimiento,
  biblioteca de archivos, continuidad y aviso de dependencias.
- **No funciona: los trabajos aislados.** Sin repositorio se rechazan. Sin trabajos, un especialista
  atiende **una conversación por vez**, salvo que se le active el paralelismo sin aislamiento.
- **Corrección a la v3.1 §8:** «un repo local con un commit vacío» alcanza para **crear** un trabajo, no
  para **limpiarlo**: sin remoto, la limpieza lo rechaza salvo que haya vuelto a su base **[C]**.
- **Los textos empujan mal a un equipo sin código:** el protocolo, la skill `coordinar` y el texto de
  continuación mandan a crear trabajos y hablan de PR y CI. Es el arreglo más barato. **Sin verificar con
  un modelo real.**
- **No verificado:** nada que necesite Docker (arranque del contenedor sin repo), ni la interfaz en un
  navegador.

### 4.1 Las dos alternativas para los trabajos sin repositorio

| | **A. Repo local + regla de cierre** | **B. Trabajo sin Git** (un directorio propio, sin rama) |
| --- | --- | --- |
| **Creación** | Al crear el agente: repo local y commit vacío. El trabajo se crea con el mecanismo de hoy. Arranca **solo con lo commiteado**: el material suelto del workspace no está adentro | Crear un directorio. Arranca vacío; el material del workspace se lee por su ruta. Pide una variante sin Git de los tres scripts de trabajos (comprobar, crear, limpiar) |
| **Persistencia** | Lo hecho vive en el worktree y, si se commitea, en una rama local sin copia remota. Los binarios commiteados engordan el repo para siempre. El entregable sale por la biblioteca | Archivos en el directorio, sin historial. El entregable sale por la biblioteca |
| **Limpieza** | **Sin código nuevo** si el trabajo vuelve a su base: compartir lo entregable, descartar lo demás, limpiar. Conserva la red de seguridad de hoy (no borra cambios sin guardar). Opcional: que la limpieza acepte un repo sin remoto con todo commiteado | Borrar un directorio. **No hay cómo saber si lo de adentro ya se entregó**: hay que inventar la regla que evita perder trabajo (vacío, o confirmación explícita). Es el punto débil |
| **Recuperación ante interrupciones** | La de hoy, ya probada: worktree, rama y sesión del trabajo sobreviven; `git status` dice qué quedó a medias; se puede volver a la base | El directorio y la sesión sobreviven. No hay «qué cambió» ni vuelta atrás: lo que haya es lo que hay |
| **Costo** | Casi cero: un paso al crear el agente y una regla escrita. El agente usa Git para un trabajo que no es de código | Más código en la pieza que maneja worktrees, y una regla de borrado nueva |

**[R] No construir ninguna ahora.** El piloto usa equipos existentes, que tienen repositorio. Cuando exista
el primer equipo sin repo que necesite paralelismo: empezar por **A sin tocar la limpieza** (regla de
cierre escrita), porque reutiliza lo probado y no agrega una forma nueva de perder trabajo. Pasar a **B**
solo si el uso real muestra que Git estorba (por ejemplo, multimedia con archivos grandes). Los tres
textos se arreglan antes de poner un equipo sin repo a trabajar, no antes.

## 5. El mensaje directo entre proyectos (entregable 5)

Detalle: [`defecto-directo.md`](./defecto-directo.md).

- **Qué es [C]:** un agente que trabaja un mensaje **sin tema** puede escribirle a un agente de otro
  proyecto. Sale sin tema, sin tablero y sin presupuesto de tarea; la persona solo lo ve en el Archivo.
- **Por dónde se llega:** el chat individual, el Project Chat viejo, un agente sin proyecto, la
  continuación de una tarea creada desde el tablero (un atajo desde un tema, probado en la Etapa 0) y la
  cascada de un directo ya iniciado.
- **Severidad: SHOULD-FIX.** No cruzan secretos ni archivos y no hay un tercero. Pero saca trabajo de la
  vista de la persona, y es hoy la única puerta de entrada del defecto de §7.
- **Nadie depende de él legítimamente** por diseño: ni el Manager, ni las conversaciones de la persona, ni
  las respuestas. Queda una incógnita: hay un agente sin proyecto además del Manager y no se sabe si le
  escribe a otros.
- **[R] Cerrarlo en un cambio propio, antes de la 1·1.** Es una condición en una ruta y los tests de la
  Etapa 0 invertidos; sin migración. El costo: hasta que exista la 1·2 no hay ningún camino entre
  proyectos y la persona pasa esos pedidos a mano. **Es un cambio de comportamiento productivo: necesita
  la autorización de la persona y un release.**
- **La medición de uso no se corrió.** La persona la autorizó (solo conteos agregados), pero el operador
  no tiene una vía de lectura de la base. La consulta está preparada y probada sobre una base de juguete.
  Queda como una acción de la persona, opcional: sin ella la recomendación es la misma (§12).

## 6. Memoria por producto y filtro del conocimiento (entregable 6)

### 6.1 Memoria de un especialista compartido

| Pregunta | Respuesta |
| --- | --- |
| **¿Dónde se escribe la memoria?** | En el `HOME` del agente, en una carpeta que depende de la **raíz del repositorio** de su workspace. Hay una sola por agente: la comparten todos sus temas, sus trabajos y todos los productos que atiende. Sobrevive a reinicios (por lectura, también a recrear el contenedor) **[C]** |
| **¿Qué puede terminar compartido entre productos?** | Todo lo que el agente decida guardar ahí mientras trabaja para A se **carga solo** en su próxima sesión, también en una para B. Además, sin cargarse solo pero al alcance: transcripts, archivos y `/tmp` de los otros temas **[C]** |
| **¿Qué capacidades de configuración hay?** | Tres: fijar el directorio de memoria **por sesión** (lo usa hoy solo el Manager), fijarlo con un archivo de configuración en un directorio (que el propio agente puede escribir), y **apagar** la memoria nativa. Un directorio por producto dentro del workspace no cambia nada **[C]** |
| **¿Qué garantiza el cambio chico?** (que el runner fije la memoria según el producto de origen) | Que en un pedido de A **se cargue** solo la memoria de A. Es una garantía del runner, no del modelo |
| **¿Qué limitaciones quedan?** | No confina la **escritura** ni la **lectura**: una sesión fijada a la memoria de A escribió en la general con un comando, y la siguiente lo cargó **[C]**. Y en un pedido de otro producto el especialista dejaría de cargar su memoria profesional general, salvo que eso se pase a instrucciones y skills |
| **¿Sirve usar el conocimiento de Shared Terminal para lo de cada producto y la memoria nativa solo para el oficio?** | **Sí, y es lo que recomiendo.** El conocimiento ya tiene lo que a la memoria le falta: dueño, estado, verificación de la persona, y desde la Etapa 1, origen |
| **¿Cómo se aplica?** | Por **instrucciones**: una regla en las instrucciones del agente de servicios y una frase en el encabezado de un pedido de otro proyecto («lo específico de este producto se registra en el conocimiento; tu memoria es para tu oficio»). Sin configuración nueva y sin cambios en el runner |
| **¿Qué depende del modelo?** | Que el agente cumpla la regla: qué guarda en su memoria y qué lee del disco. Nada lo impide técnicamente |
| **¿Qué garantiza Shared Terminal?** | La sesión por tema; que el conocimiento que registra un agente **no se ofrece solo** hasta que la persona lo verifica; con el ajuste de §8, que lo registrado desde un pedido de otro proyecto no se ofrece solo; y que la persona puede **ver** la memoria de cada agente desde la interfaz (solo lectura: se corrige pidiéndoselo al agente) |

**[R]** Regla por instrucciones en la Etapa 1, y **mirar la memoria de los especialistas durante el
piloto**. El cambio en el runner se construye solo si el piloto muestra datos de un producto en la memoria.
No lo recomiendo antes: da una garantía parcial y le quita al especialista su memoria general justo cuando
trabaja para otros. Donde un dato no pueda mezclarse de ninguna manera, la respuesta sigue siendo un
agente por producto (D3), no más configuración.

### 6.2 Cuándo tiene que llegar el filtro del conocimiento por origen

- **Hoy** la barrera es la verificación de la persona: lo que un agente registra no se ofrece solo. Pero
  en cuanto la persona verifica una entrada aprendida con A, se le puede ofrecer a una tarea para B.
- **[R] En la Etapa 1, una condición más, no el filtro completo:** una entrada con origen en un tema
  derivado **no se ofrece automáticamente**. Es una condición sobre la columna de origen que la 1·3 ya
  agrega; `@developer` la confirmó viable y chica.
- **En la Etapa 2**, el filtro completo: «las generales, o las de este mismo origen».
- **Lo que no cubre:** es separación del contexto automático, no aislamiento. El agente puede buscar
  cualquier entrada de su proyecto, y lo que registre después desde un tema interno no lleva origen.

## 7. Defecto de aislamiento entre sesiones de un mismo agente (bug #1696)

Descripción general; **el detalle técnico se conserva fuera del repositorio**, en un anexo privado de la
biblioteca del proyecto, hasta que la persona decida su resolución.

- **Qué es:** dentro de un agente, las protecciones que el backend decide según **qué sesión está
  actuando** no están aisladas entre sesiones que corren a la vez. Una ejecución podría actuar como si
  fuera otra sesión viva del mismo agente.
- **Cuándo aplica:** solo con dos ejecuciones simultáneas en el mismo agente (más de un slot). Con un solo
  slot no aplica, salvo un borde sin probar.
- **Cómo se sabe:** por lectura del código, eslabón por eslabón **[C]**. La cadena completa **no se
  ejecutó** **[S]**. No se expusieron credenciales reales.
- **Hoy:** existe con independencia de esta iniciativa. Su único camino de entrada actual es el mensaje
  directo sin tema: cerrarlo (§5) lo deja sin entrada.
- **Para la Etapa 1:** es una condición de diseño. La regla de «ejecución ajena» (un salto, publicación de
  conocimiento, y más adelante secretos por relación) **no puede apoyarse solo en saber qué sesión actúa**.
- **[R]** No corregirlo antes de la Etapa 1. Aceptarlo como riesgo residual **con condiciones** que no
  piden código: en el piloto, los agentes que reciben pedidos de otro proyecto corren con **un solo slot**;
  el proyecto de servicios no tiene secretos propios habilitados para pedidos ajenos (D4 sigue sin
  construirse) ni credenciales para publicar o gastar (D10). Reabrir la corrección **antes** de construir
  D4, de cargar la primera credencial de ese tipo o de que entre otra persona. El fundamento, las
  alternativas y sus costos están en el anexo.

## 8. Conclusiones sobre revocación, pedidos simultáneos y trazabilidad (entregable 7) y cambios a la v3.1 (entregable 8)

Análisis completo en [`decisiones.md`](../decisiones.md) §3. Son conclusiones de **diseño**: el mecanismo
no existe todavía, así que nada de esto se probó. Sus tests son parte de la Etapa 1.

**Revocación.** Lo pendiente falla en la misma transacción que borra la relación; los envíos nuevos y los
seguimientos se rechazan; los archivos no incorporados dejan de leerse. El turno que ya corre **termina**
(no hay cancelación). Lo que el servicio ya leyó queda en su sesión, su disco y quizá su memoria:
**revocar corta el acceso, no el recuerdo.**

**Pedidos simultáneos.** Un tema derivado por par (tema de origen, proyecto destino) alcanza: cada pedido
tiene su respuesta y su remitente, y un índice único garantiza un solo tema derivado aunque dos agentes
pidan a la vez. Lo que se pierde es claridad cuando el tema de origen mezcla asuntos.

**Trazabilidad.** Es por mensaje y alcanza. El punto justo: en el tema de origen se ve el estado del
**último** pedido a ese proyecto; con varios abiertos, el de cada uno se ve en el tema derivado.

**Cambios recomendados a la v3.1:**

| # | Cambio | Dónde | Origen |
| --- | --- | --- | --- |
| 1 | Una respuesta que llega **después de revocar** deja en el tema de origen un **aviso fijo**, no el texto. El texto queda solo en el proyecto que lo produjo. Regla resultante: *después de revocar no cruza nada* | 1·3 | Observación 3.3 |
| 2 | Las entradas de conocimiento con origen en un tema derivado **no se ofrecen automáticamente** | 1·3 | Observación 3.1, laboratorio |
| 3 | El **cierre del mensaje directo** pasa del final de la etapa al principio, como cambio independiente | antes de la 1·1 | D5, §5 |
| 4 | La regla de «ejecución ajena» no descansa solo en la sesión que actúa; condiciones del piloto de §7 | 1·2, piloto | Bug #1696 |
| 5 | §7 de la propuesta: la fila «memoria nativa» deja de ser una incógnita: un directorio por producto **no** separa la memoria; la separación es por regla de uso (§6.1). §8: la fila de trabajos sin repo se reemplaza por §4.1 | Texto | Laboratorio, equipo sin repo |

Y tres cosas menores: el protocolo dice «asunto nuevo, tema nuevo» para los pedidos a otro proyecto; las
herramientas MCP propias del agente y los conectores de la cuenta quedan anotados como **vía de
credenciales fuera de Shared Terminal** para la evaluación de D4; y la entrada de conocimiento del
proyecto sobre proyectos sin repo en Pendientes se corrige (`equipo-sin-repo.md` D6).

Estos cambios se aplican al texto de la propuesta **cuando la persona los apruebe**; hasta entonces vale
`decisiones.md` sobre la propuesta, y este informe sobre los dos.

## 9. Plan de la Etapa 1: confirmado, con un reordenamiento (entregable 9)

Sigue siendo seis cambios. Cambia el orden (el cierre del directo va primero) y se suman los ajustes 1, 2
y 4 dentro de PR que ya existían. **Nada de esto está autorizado.**

| PR | Contenido | Depende de | Criterios de aceptación |
| --- | --- | --- | --- |
| **1·0** (antes 1·6) Cierre del directo | Un agente no le escribe a otro proyecto sin tema; un agente sin proyecto cuenta como otro proyecto | — | Los casos «cambia en la Etapa 1» de la caracterización pasan a esperar el rechazo; los «se conserva», intactos; las respuestas de directos ya en cola siguen llegando. Release propio |
| **1·1** Modelo | Migración única de la etapa (relación, las seis columnas), ruta de la persona para crear y borrar relaciones, origen de objetivo por mensaje y proyecto | 1·0 | Migración aditiva salvo el trigger de respuesta, que se comporta igual que hoy con la columna vacía; la imagen anterior corre sobre la base migrada; solo la persona escribe relaciones |
| **1·2** Pedir | Tema derivado, relación comprobada en el propio envío, respuesta al tema de origen, aviso de «no terminó», un salto (también por el tablero), encabezado con origen, frase de memoria y conocimiento de §6.1 | 1·1 | Sin relación, rechazo sin escribir nada; un solo tema derivado con dos primeros pedidos simultáneos; la respuesta vuelve al tema de origen; un segundo salto se rechaza por mensaje y por tablero; toda escritura publica su evento |
| **1·3** Revocar y leer | Revocar o archivar hace fallar lo pendiente en la misma transacción; aviso fijo tras revocar (ajuste 1); lectura de archivos por relación; origen en el conocimiento y exclusión de la oferta automática (ajuste 2) | 1·2 | Carrera «revocar mientras entra un envío»: o entra y falla con aviso, o se rechaza, nunca queda entregable; respuesta posterior a revocar: una sola fila en origen, con el aviso, y ninguna hacia quien pidió en el destino; archivos no incorporados dejan de leerse |
| **1·4** Camino de vuelta | El servicio le escribe solo a quien pidió, solo desde el tema derivado, releyendo la relación | 1·3 | Rechazo hacia cualquier otro agente del origen y tras revocar |
| **1·5** Interfaz | Relaciones y responsable en Ajustes, origen visible en el tema derivado, temas derivados en el de origen, `st agents` y `st send --project` | 1·3 | Criterio visual de `@designer` (`ux.md`); la interfaz dice qué concede una relación y qué queda accesible (D1) |

**Dependencias de release:** la 1·0 sale sola. **La 1·1, la 1·2 y la 1·3 salen en un mismo release**, o
no se crean relaciones en producción hasta que esté la 1·3. El rollback del release tiene compuerta:
primero se borran las relaciones, se comprueba que no quede nada cruzado pendiente y recién entonces se
vuelve a la imagen anterior.

**Lo que hay que mirar distinto que en la v3.1:** la propuesta decía que el reclamo de mensajes y el
motivo de espera no cambiaban. Sigue siendo así **si** se acepta la recomendación de §7 (condiciones del
piloto, sin corrección). Si la persona prefiere corregir el defecto antes, el plan crece: las alternativas
y su costo están en el anexo privado.

## 10. Estrategia de piloto (entregable 10)

Con equipos existentes y contenido de bajo riesgo. Tres pasos, cada uno con su salida:

1. **Ensayo con dos proyectos de laboratorio**, datos ficticios, en producción recién desplegada: crear
   una relación, pedir, responder, entregar un archivo, **revocar con un pedido en cola y con uno
   corriendo**, archivar un tema derivado. Lo valida `@qa` con sesiones reales. Salida: los criterios de
   §9 se cumplen de punta a punta.
2. **Una sola relación real, un sentido:** un proyecto de producto existente le pide a un equipo existente.
   Contenido permitido: consultas técnicas, revisión de textos y documentación ya pública. **Excluido:**
   secretos, credenciales, cuentas externas, datos personales, cualquier cosa que publique o gaste.
   El agente que recibe corre con un solo slot (§7).
3. **Ampliar** (segunda relación, el sentido inverso, o el primer equipo de servicios nuevo) solo después
   de revisar con la persona lo registrado en el paso 2.

**Qué se registra durante el paso 2** (pedido por la persona en D2 y en sus observaciones):

- cada caso en que el salto único obligó a trabajo manual o impidió un flujo legítimo;
- si el estado del «último pedido» confunde con varios abiertos, y si aparecen temas derivados que
  convenga partir;
- si aparece información de un producto en la memoria de un especialista (§6.1);
- un simulacro de revocación con trabajo en curso;
- consumo: pedidos por relación y cola del equipo que recibe.

**Criterio de salida del paso 2:** un número acordado de pedidos (propongo 20) o dos semanas, sin ningún
cruce no previsto, y con la lista de casos revisada por la persona.

## 11. Estado de PRs y documentos (entregable 11)

Al 2026-12-31:

| PR | Contenido | Estado |
| --- | --- | --- |
| #1542, #1543, #1544, #1545 | Los seis documentos de la Fase 0 | En `main` |
| #1546 | Pruebas de caracterización y `caracterizacion.md` | En `main` |
| #1547, #1550 | `equipo-sin-repo.md` y su test | En `main` |
| #1548 | `decisiones.md` | Abierto, revisado, CI en verde |
| #1551 | `defecto-directo.md` | Abierto, revisado, CI en verde |
| #1553 | `lab-memoria.md` y los scripts del laboratorio | Abierto, revisado; una corrida de CI por repetir |
| (este) | `informe-etapa-0.md` | Por abrir |

Un PR anterior del laboratorio se cerró sin integrar y se reemplazó por el #1553, que no lleva el detalle
del defecto de §7.

**Pendiente de documentación tras la decisión de la persona:** aplicar los cambios de §8 al texto de la
propuesta (una versión 3.2), y actualizar la entrada de conocimiento sobre proyectos sin repo.

## 12. Decisiones que necesitan a la persona (entregable 12)

| # | Decisión | Recomendación |
| --- | --- | --- |
| 1 | **Cerrar el mensaje directo entre proyectos** antes de la Etapa 1, en un cambio y release propios | Sí |
| 2 | **Medición de uso** del directo: correr la consulta de conteos (acción en la computadora) o prescindir | Opcional; la recomendación de 1 no cambia |
| 3 | **Defecto #1696:** aceptarlo como residual con las condiciones de §7, o corregirlo antes de la Etapa 1 | Aceptarlo con condiciones; reabrir antes de D4 |
| 4 | **Memoria por producto:** regla por instrucciones, sin cambio en el runner | Sí |
| 5 | **Trabajos sin repositorio:** no construir ahora; alternativa A cuando haga falta | Sí |
| 6 | **Ajustes a la v3.1** de §8 (aviso fijo tras revocar, conocimiento de origen ajeno no ofrecido solo) | Sí |
| 7 | **Autorizar la Etapa 1** con el plan de §9, y con qué par de proyectos se hace el paso 2 del piloto | A decidir por la persona |

Lo que **no** necesita decisión ahora: el segundo salto, los secretos por relación, la separación de
«leer» y «comunicarse», los medios grandes y los encargos del Manager siguen postergados con su condición
de salida (`decisiones.md` §2).

— `@architect` (Shared Terminal)
