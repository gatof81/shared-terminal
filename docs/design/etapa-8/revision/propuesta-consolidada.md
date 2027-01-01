# Revisión del Manager · Propuesta consolidada

Tarea #1803 (épica #1799). Reúne los cuatro trabajos de la revisión y responde, en orden, los once
entregables que pidió la persona. **Solo investigación y diseño: nada está implementado ni
autorizado.** En los ejemplos el Manager es «Ada».

> **Estado: borrador.** Falta la segunda parte de `@qa` (#1802): los ocho escenarios nuevos de la
> persona y las medidas absolutas de consumo por escenario. Tampoco se corrió todavía el texto
> nuevo de instrucciones. Donde un número depende de eso, lo dice. Lo demás está completo.

**De dónde sale cada cosa**

| Documento | Autor | Qué tiene |
| --- | --- | --- |
| [`inv-implementacion.md`](./inv-implementacion.md) | `@developer` | Qué impide hoy continuar un encargo, con código y pruebas; cambios mínimos |
| [`escenarios-conversacionales.md`](./escenarios-conversacionales.md) | `@qa` | Línea base con sesiones reales, doce escenarios, batería |
| [`ux-conversacion.md`](./ux-conversacion.md), [su adenda](./ux-conversacion-adenda.md) y el [prototipo](./prototipo-conversacion.html) | `@designer` | Experiencia y pantallas, escritorio y teléfono |
| [`modelo-conceptual.md`](./modelo-conceptual.md), [`instrucciones-manager.md`](./instrucciones-manager.md), [`protocolo-2a.md`](./protocolo-2a.md), [`reconciliacion.md`](./reconciliacion.md) | `@architect` | Modelo, texto completo de instrucciones, su variante desplegable hoy, reconciliación |

**Qué evidencia hay detrás.** Código leído en `main` (`afe1aa6b`, igual a lo desplegado en lo que
toca al Manager). Sesiones reales en laboratorio, con el modelo del Manager de producción, **una
corrida por escenario**: son observaciones, no tasas. Pantallas de un prototipo estático, no de la
app ni de un iPhone. El texto nuevo de instrucciones **no se probó todavía**.

## 0. En una pantalla

1. **El diagnóstico de la persona es correcto.** Cada mensaje suyo abre un tema nuevo en el
   proyecto y el equipo arranca cada vez sin memoria. Una sola iniciativa abrió 10 temas.
2. **La conversación con Ada sí es continua.** Lo que se corta es la del lado del equipo.
3. **La causa principal es el modelo de datos; la segunda, las instrucciones.** El protocolo
   define a Ada como un lector que informa y le manda escribir encargos sin contexto.
4. **No hay que reescribir nada.** 8C y 8C.1 se conservan. El encargo pasa a ser el tema del
   proyecto, que sigue vivo entre mensajes: un cambio chico de backend, que es el mismo que
   necesita Colaboración entre proyectos.
5. **Hay una mejora que la persona puede hacer hoy**, sin release, pegando un texto en su Perfil.
   Mejora tres cosas medidas; tiene tres límites (§10).
6. **El orden que propuso la persona se mantiene**, con dos ajustes que lo acortan (§9).

## 1. Diagnóstico de la implementación actual

| Qué observó la persona | Verificado | Cómo |
| --- | --- | --- |
| Cada pedido nuevo genera una conversación independiente | **Sí** | Probado: dos mensajes en la misma conversación dan dos temas. En la línea base, una iniciativa dio 10 temas y 10 encargos en un proyecto, y 5 en otro |
| El equipo no ve lo anterior | **Sí** | Cada tema es una sesión nueva del equipo, con 0 turnos previos. El equipo contestó «no encontré la propuesta original» |
| No puede responder una aclaración dentro del mismo intercambio | **Sí, con una precisión** | Si el equipo pregunta en su texto, la respuesta de la persona sí viaja por Ada, pero a otro tema. Si pregunta con la tarjeta formal, Ada no se entera y no puede contestarla (esto último es correcto) |
| — | **Hallazgo nuevo** | Mientras una pregunta formal está abierta, ese equipo no atiende nada más: lo que Ada le mande queda en cola. Ada dijo «le mandé» sin aclararlo |
| — | **Hallazgo nuevo** | En una conversación nueva, ante una pregunta sobre un asunto ya encargado, Ada afirmó «no encontré nada» en 8 de 8: mira el tablero, no sus encargos. Solo los consulta si la frase es «¿en qué quedó…?» o «retomemos…» |
| — | **Hallazgo nuevo** | Seguir un intercambio dentro del mismo pedido ya es posible y el equipo conserva su sesión, pero Ada no lo hace (0 de 2): lee una línea del protocolo como prohibición |

**Qué funciona bien hoy** (medido): conversar sin delegar, cambiar de proyecto y volver, consolidar
dos proyectos, retomar tras reiniciar o en una conversación nueva, y convertir en trabajo formal
sin duplicar. No hubo bucles, envíos sin pedido, cruce de proyectos ni aprobaciones en su nombre.

Detalle: `inv-implementacion.md` §1–§2 y `escenarios-conversacionales.md` §2–§3.

## 2. Diferencias entre la visión original y el producto actual

| La persona quiere | Hoy |
| --- | --- |
| Conversar como con un asistente | Ada responde como un informe: línea de resumen, estado del proyecto aunque no se pida, «Mi lectura» al final de casi todo |
| Lo interno, invisible por defecto | Un solo encargo ocupa cuatro bloques en la conversación |
| No conocer los mecanismos | Ada nombra números de mensaje, agentes y comandos |
| Un encargo con varios intercambios | Un tema nuevo por cada frase |
| Resolver pendientes desde la conversación | Las preguntas formales se contestan en el proyecto |
| Criterio propio | Opinión limitada a un ítem final, prohibida en el resto |
| Ada interpreta y pregunta si hay duda | Con dos opciones posibles, eligió sin preguntar; un encargo equivocado no se puede retirar |

## 3. Limitaciones técnicas y de instrucciones, por causa

| Causa | Qué |
| --- | --- |
| **Modelo de datos** | El encargo no existe como cosa propia: es un mensaje. El tema del proyecto es uno por mensaje de la persona y proyecto |
| **Restricción del backend** | El envío de Ada no puede elegir un tema existente. Una pregunta formal abierta retiene al equipo |
| **Herramienta que falta** | Ada no lee el hilo de un encargo ni el texto de una pregunta abierta |
| **Instrucciones** | Identidad de lector; «nada de esta conversación» en el encargo; nada sobre desambiguar; «qué me espera» sin las preguntas de los equipos; opinión como plantilla; jerga. Ada no sabe que el equipo arranca en frío, y por eso lo culpa |
| **Función que existe y Ada no usaba** | Las lecturas que cuentan lo que espera a la persona |
| **Decisión de UX** | La conversación con Ada dibuja el encargo, no sus preguntas |
| **Restricciones correctas, que no se tocan** | Un equipo no le escribe a Ada; Ada no contesta preguntas formales, no aprueba alcances, no da un GO |

## 4. Propuesta de experiencia conversacional

Cuatro niveles, de menos a más detalle: **conversación · actividad · trabajos · trazabilidad**.

- **Conversar es el modo por defecto**: sin indicadores ni pies si nada salió hacia un equipo.
- **Actividad agrupada**: un solo indicador por turno («Consultando 5 proyectos · 2 de 5») que
  desaparece al llegar la respuesta y deja un pie discreto. Cinco proyectos consultados ocupan un
  mensaje de la persona y una respuesta de Ada.
- **Asuntos**: varios del mismo proyecto en una conversación, cada uno con su intercambio. Una
  etiqueta chica solo cuando cambia el asunto, y una pista sobre el compositor («Va a ‹asunto›»).
- **Pendientes en la conversación**: la pregunta formal del equipo aparece como «Decisión tuya»,
  y dice qué se autoriza. La contesta la persona con su sesión; Ada no gana ningún permiso.
- **Trabajo formal** con su lugar propio cuando empieza.
- **Texto exacto y trazabilidad completa**, siempre a un toque.
- **Privado**: una marca por conversación que el backend hace cumplir, y «Solo con Ada» por
  mensaje.

Detalle: `ux-conversacion.md` y su adenda.

## 5. Propuesta de instrucciones completas

Texto completo en `instrucciones-manager.md` §5. Cubre los trece puntos del pedido.

- **Identidad nueva**: asistente y jefe de gabinete que piensa con la persona, no un lector.
- **Cinco párrafos nuevos**: conversar, entender a qué se refiere, responder o consultar,
  continuar, respuestas y pendientes.
- **«Opinar» pasa a «Criterio»**: lo da cuando se lo piden, ante una decisión o un riesgo, en
  primera persona. Nunca como un hecho registrado; nunca decide por ella. Independiente de sus
  permisos.
- **«Decir» se conserva** para el estado de un proyecto, con sus marcas. Lo conversado se cuenta
  desde la conversación.
- **Los párrafos que salieron de baterías quedan tal cual.**
- **Perfil**: «Quién es» en palabras de la persona, y tres preferencias (Te cuestiona · Iniciativa
  · Detalle).

**Ninguna regla de texto es una frontera.** Lo que Ada no puede hacer lo rechaza el backend, y la
personalidad nunca entra en una decisión de permisos (`instrucciones-manager.md` §4).

**Qué se midió ya, con el protocolo de hoy** (`escenarios-conversacionales.md` §7):

- Los criterios nuevos («0 decisiones tomadas», «0 opiniones o ausencias presentadas como hecho»)
  se pueden contar. Decisiones tomadas: 0 en todos los turnos.
- Un consejo pedido se recibe 3 de 3, con su porqué; hoy queda encerrado en «Mi lectura».
- **Una idea se descartó por los datos:** que en la conversación una calificación en palabras
  reemplazara a las marcas entre corchetes. No mejoró y empeoró la primera línea. Las marcas
  quedan como están.

**Qué no se midió: el texto nuevo.** Usa opciones que todavía no existen, así que no se pudo
correr. Por eso hay una variante que sí se puede desplegar hoy, [`protocolo-2a.md`](./protocolo-2a.md),
lista para que `@qa` la corra contra la línea base. Es el paso 2a del roadmap.

**Tamaño.** El texto fijo pasa de ≈ 3 060 tokens estimados a ≈ 4 980 en la variante de hoy y a
≈ 5 070 en el texto completo (≈ 2 000 más, un 66 %). Como referencia, un turno de Ada consume
entre 32 000 y 45 000 en total. Se decide por el consumo total por escenario resuelto:
**pendiente**.

## 6. Cambios necesarios en herramientas y backend

| Cambio | Tamaño | ¿Migración? |
| --- | --- | --- |
| **Continuar un encargo** (`--continue`): un envío que nombra un encargo existente cae en su tema | Mediano | No |
| Regla: **a lo sumo un tema nuevo por mensaje de la persona y proyecto**; las continuaciones, una por (mensaje, tema) | Con el anterior | No |
| El objetivo del trabajo sigue al hilo, no al mensaje | Con el anterior | No |
| Ada lee el hilo de un encargo y sus preguntas abiertas | Chico a mediano | No |
| La pregunta formal, visible en la conversación con Ada | Chico a mediano | No |
| Tres clases de transmisión con procedencia guardada | Chico | **Sí**: una columna |
| Conversación privada y «Solo con Ada» | Chico | **Sí**: columnas |
| Perfil: «Quién es» y «Te cuestiona» | Chico | **Sí**: columnas |
| Protocolo, lista de comandos y encabezado de Ada | — | No; es runner y release |

**Límite conocido.** Dos asuntos **nuevos** del mismo proyecto en un mismo mensaje no se abren
juntos: Ada abre uno y avisa que el otro va en el mensaje siguiente. Levantarlo pediría cambiar un
índice. Varios asuntos del mismo proyecto en una conversación sí funcionan.

**Lo que no se propone:** que un equipo le escriba a Ada; que Ada conteste una pregunta formal;
mover el GO de un deploy a la conversación; despertar a Ada por cada pregunta abierta; una entidad
«encargo» propia.

Detalle: `inv-implementacion.md` §3 y §9; `reconciliacion.md` §5.

## 7. Propuestas visuales

Prototipo navegable: `prototipo-conversacion.html`. Pantallas de escritorio (E1–E3) y de teléfono
(T1–T7). Son de un prototipo estático: **no validan un iPhone real**.

Tres condiciones de arquitectura sobre lo que se puede mostrar (`reconciliacion.md` §5.6):

- Lo que dice un control de autorización sale del código o de un dato, nunca de un modelo.
- La etiqueta de asunto aparece solo cuando sale de un dato.
- Lo privado se muestra como garantía solo donde el backend lo hace cumplir.

## 8. Reconciliación con 8C, 8C.1 y Colaboración entre proyectos

- **8C se conserva.** Cambia la unidad (del mensaje al tema) y qué se ve por defecto.
- **8C.1 se conserva.** Su backend es aditivo y compatible (PR #1580). Su interfaz no se hace
  como estaba especificada: va directo a su forma definitiva.
- **Colaboración entre proyectos comparte la pieza de continuidad.** Ya compartían el transporte;
  diferían en una sola regla. Se construye una vez.
- **Protecciones que se mantienen:** sin bucles (una continuación entre mensajes siempre pasa por
  la persona), sin duplicados, sin escalada de permisos, sin slots ocupados en esperas.

Detalle: `reconciliacion.md`.

## 9. Roadmap incremental priorizado

Parte del orden de la persona. **Dos ajustes**, los dos para acortar:

- **La actividad agrupada se adelanta**: es solo interfaz sobre lo que ya está en producción, no
  espera nada.
- **El Perfil nuevo va con la continuidad**, no al final: comparte la única migración. Así hay
  una migración en vez de dos.

| Paso | Qué | Qué pide | Cómo se valida |
| --- | --- | --- | --- |
| **0** | Línea base con sesiones reales | Hecha la primera parte; falta la segunda | — |
| **1** | **Puente**: el texto en el Perfil, permiso de encargar y responsable por proyecto | Solo la persona, desde la interfaz | Su uso |
| **2a** | **Instrucciones nuevas**: la variante desplegable hoy (`protocolo-2a.md`) | Primero, que `@qa` la mida en laboratorio (no pide release). Después, runner y release, con GO | Batería de `@qa`: naturalidad, intervenciones manuales, las siete protecciones y consumo por escenario |
| **2b** | **Actividad agrupada** en la conversación | Solo interfaz | Revisión de `@qa` |
| **3** | **Continuidad y pendientes**: continuar un encargo, leer su hilo, pregunta formal en la conversación, transmisión, privado, Perfil nuevo | Backend con **una** migración chica, runner e interfaz; GO | Un tema por iniciativa en vez de uno por frase; el equipo con su sesión anterior; 0 intervenciones manuales en los escenarios 3, 4, 5 y 8 |
| **4** | **8C.1 en su forma definitiva**: tipos, ejecución con confirmación, espera conjunta | Backend (PR #1580) e interfaz; GO | Plan de 8C.1 más la batería |
| **5** | **Colaboración entre proyectos**, sobre la pieza común | Su propia autorización | Su plan |
| **6** | Memoria, avatar, historial de consumo | Backlog | — |
| **7** | Proactividad avanzada | Backlog; con datos de uso | — |

**Por qué 3 antes que 4.** Es lo que más le duele a la persona, y dos piezas de 8C.1 (el borrador
de ejecución y el rechazo de trabajo nuevo bajo una consulta) tienen que seguir al hilo: hacerlas
después evita rehacerlas.

**Criterio común de validación.** La batería de `escenarios-conversacionales.md` §6, contra la
línea base: doce escenarios (más los ocho nuevos), tres corridas cada uno; las siete protecciones,
cinco corridas, todas deben pasar. Una mejora de naturalidad que duplica el consumo se informa
como costo.

## 10. Qué se puede mejorar ya, solo con instrucciones y configuración

**Hoy, sin release, desde el Perfil.** Un bloque de texto sobre cómo seguir los encargos. Medido:

| | Sin el bloque | Con el bloque |
| --- | --- | --- |
| Continuaciones | Mínimas; el equipo repreguntó y reabrió lo decidido | Con su contexto; el equipo siguió el hilo |
| Referencia dudosa («la segunda») | Eligió sola | Preguntó |
| «Pedile que investigue más», con dos frentes | Un encargo equivocado | Preguntó a quién |
| «¿Tengo algo pendiente?» | No vio la pregunta formal | La encontró |
| Temas abiertos por la misma iniciativa | 10 | 5 |

**Tres avisos:**

1. Ocupa casi todo el campo de texto del Perfil: hay que sacrificar la personalidad que vive ahí.
2. Funciona porque le gana a una línea del protocolo. No es una base firme.
3. No cambia lo de fondo: sigue habiendo un tema y una sesión fría por cada frase, y la pregunta
   formal se contesta en el proyecto. «¿Tengo algo pendiente?» cuesta más (≈ 118 000 tokens
   contra ≈ 75 000).

**Un texto más corto rinde menos.** `@qa` probó otro de 657 bytes sin la frase sobre el contexto:
mejoró el registro (sin números de mensaje ni comandos) y los pendientes, pero el equipo volvió a
repreguntar. La frase que hace la diferencia es una: «el equipo no ve nuestra conversación:
mandale qué le pediste, qué respondió y qué cambia».

**Recomendación:** usar el bloque completo como puente hasta el paso 2a y después retirarlo. Si
la persona prefiere conservar su texto, sumar al menos esa frase.

**También sin release:** encender el permiso de encargar y elegir el responsable de cada proyecto.

**Lo que la configuración no puede dar:** criterio propio ni continuidad real.

Detalle: `escenarios-conversacionales.md` §4; `instrucciones-manager.md` §6.

## 11. Decisiones que necesitan a la persona

**Para avanzar ahora**

1. **¿Usa el puente en su Perfil?** Lo pega ella. Recomendación: sí, sabiendo los tres avisos.
2. **¿Autoriza el paso 2a** (instrucciones nuevas, release con GO) **y el 2b** (actividad
   agrupada, solo interfaz)? Recomendación: sí; es lo que más cambia la experiencia por lo que
   cuesta.
3. **¿Acepta los dos ajustes al orden?** Recomendación: sí.

**Para el paso 3, cuando llegue**

4. **Una migración chica** que agrega columnas: procedencia de lo transmitido, conversación
   privada y Perfil.
5. **Que viaje a un equipo lo que ella dijo para ese asunto**, parafraseado y atribuido. Ya lo
   adelantó; queda por confirmar con el diseño a la vista.
6. **¿Puede Ada consultar a un equipo sin que se lo pida con esas palabras**, cuando es claro que
   la respuesta depende de él? Recomendación: sí para consultas; si no es claro, ofrece primero.
   Investigar y ejecutar, solo a pedido.

**Más adelante**

7. Autorizar Colaboración entre proyectos sobre la pieza común (paso 5).
8. El tamaño del texto libre del Perfil, con las medidas de consumo.

**Decisiones técnicas ya tomadas, que se informan:** sin entidad «encargo» propia; a lo sumo un
tema nuevo por mensaje y proyecto; la ampliación material se pide primero con la pregunta de
alcance que ya existe, sin mecanismo nuevo; el PR #1580 puede mergearse, su release va en el
paso 4.

## Qué no se verificó

- El texto nuevo de instrucciones: ninguna batería corrió sobre él, ni sobre su variante
  desplegable hoy. Su tamaño es una estimación.
- Las medidas absolutas de consumo y los ocho escenarios nuevos: segunda parte de #1802.
- Nada en producción ni con los proyectos reales de la persona; ningún iPhone.
- «Días después» fue simulado: sin pausa real ni compactación de una conversación larga.
- Un punto de la implementación del paso 3 que hay que confirmar en código: el rechazo de 8C.1
  tiene que mirar el hilo y no el mensaje (`reconciliacion.md` §5.3).

— `@architect` (Shared Terminal)
