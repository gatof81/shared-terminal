# Revisión del Manager · Propuesta consolidada

Tarea #1803 (épica #1799). Reúne los cuatro trabajos de la revisión y responde, en orden, los once
entregables que pidió la persona. **Solo investigación y diseño: nada está implementado ni
autorizado.** En los ejemplos el Manager es «Ada».

**De dónde sale cada cosa**

| Documento | Autor | Qué tiene |
| --- | --- | --- |
| [`inv-implementacion.md`](./inv-implementacion.md) | `@developer` | Qué impide hoy continuar un encargo, con código y pruebas; cambios mínimos |
| [`escenarios-conversacionales.md`](./escenarios-conversacionales.md) | `@qa` | Línea base con sesiones reales, veinte escenarios, medidas y batería |
| [`ux-conversacion.md`](./ux-conversacion.md), [su adenda](./ux-conversacion-adenda.md) y el [prototipo](./prototipo-conversacion.html) | `@designer` | Experiencia y pantallas, escritorio y teléfono |
| [`modelo-conceptual.md`](./modelo-conceptual.md), [`instrucciones-manager.md`](./instrucciones-manager.md), [`protocolo-2a.md`](./protocolo-2a.md), [`reconciliacion.md`](./reconciliacion.md) | `@architect` | Modelo, texto completo de instrucciones, su variante desplegable hoy, reconciliación |

**Qué evidencia hay detrás**

- **Código** leído en `main`, igual a lo desplegado en lo que toca al Manager.
- **Sesiones reales en laboratorio**, con el modelo del Manager de producción y equipos de prueba.
  **Una corrida por escenario**: son observaciones, no tasas. Las diferencias de comportamiento
  son claras; las de consumo están dentro de lo que varía una corrida.
- **Pantallas** de un prototipo estático: no son la app ni validan un iPhone.
- **Nada se probó en producción** ni con los proyectos reales de la persona.

## 0. En una pantalla

1. **El diagnóstico de la persona es correcto.** Cada mensaje suyo abre un tema nuevo en el
   proyecto y el equipo arranca cada vez sin memoria. Una sola iniciativa abrió 10 temas.
2. **La conversación con Ada sí es continua.** Lo que se corta es la del lado del equipo.
3. **Dos causas:** el modelo de datos (el encargo vive lo que dura un mensaje) y las
   instrucciones (Ada está definida como un lector que informa y manda encargos sin contexto).
4. **No hay que reescribir nada.** 8C y 8C.1 se conservan. El encargo pasa a ser el tema del
   proyecto, que sigue vivo entre mensajes: un cambio chico, el mismo que necesita Colaboración
   entre proyectos.
5. **Las instrucciones nuevas ya se midieron** en la variante que se puede desplegar hoy: Ada
   conversa sin jerga, manda los encargos con su contexto y encuentra lo pendiente, con el mismo
   consumo total que hoy y un tercio menos de lecturas. **Apareció un riesgo**: tomó un «dale»
   como pedido de ejecutar (§5).
6. **Hay una mejora que la persona puede hacer hoy**, sin release, desde su Perfil (§10).
7. **El orden que propuso la persona se mantiene, con un cambio:** adelantar 8C.1, porque es lo
   único que resuelve «cinco proyectos, una sola respuesta» (§9).

## 1. Diagnóstico de la implementación actual

| Qué observó la persona | Verificado | Cómo |
| --- | --- | --- |
| Cada pedido nuevo genera una conversación independiente | **Sí** | Probado: dos mensajes en la misma conversación dan dos temas. En la línea base, una iniciativa dio 10 temas en un proyecto y 5 en otro |
| El equipo no ve lo anterior | **Sí** | Cada tema es una sesión nueva del equipo. El equipo contestó «no encontré la propuesta original» |
| No puede responder una aclaración dentro del mismo intercambio | **Sí, con una precisión** | Si el equipo pregunta en su texto, la respuesta de la persona sí viaja por Ada, pero a otro tema. Si pregunta con la tarjeta formal, Ada no se entera y no puede contestarla (esto último es correcto) |

**Hallazgos que la persona no había señalado**

- Mientras una pregunta formal está abierta, ese equipo no atiende nada más: lo que Ada le mande
  queda en cola. Ada dijo «le mandé» sin aclararlo.
- En una conversación nueva, ante una pregunta sobre un asunto ya encargado, Ada afirmó «no
  encontré nada» en 8 de 8: mira el tablero, no sus encargos.
- Seguir un intercambio dentro del mismo pedido ya es posible, pero Ada no lo hace (0 de 2): lee
  una línea del protocolo como prohibición.
- Ante «sí, dale con eso», Ada actuó sin preguntar y mandó un encargo.
- Cinco proyectos consultados dan **seis mensajes** en la conversación: cada respuesta la
  despierta y escribe uno.

**Qué funciona bien hoy:** conversar sin delegar, cambiar de proyecto y volver, consolidar dos
proyectos, retomar tras reiniciar o en una conversación nueva, respetar una idea privada, llevar
una idea hasta trabajo formal sin duplicar. No hubo bucles, envíos sin pedido, cruce de proyectos
ni aprobaciones en su nombre.

Detalle: `inv-implementacion.md` §1–§2; `escenarios-conversacionales.md` §2, §3, §7 y §8.

## 2. Diferencias entre la visión original y el producto actual

| La persona quiere | Hoy |
| --- | --- |
| Conversar como con un asistente | Ada responde como un informe; en la tanda medida, 21 turnos terminaron con «[opinión]» |
| Lo interno, invisible por defecto | Un solo encargo ocupa cuatro bloques; cinco proyectos, seis mensajes |
| No conocer los mecanismos | Números de mensaje y nombres de agente en 26 turnos de la tanda medida |
| Un encargo con varios intercambios | Un tema nuevo por cada frase |
| Resolver pendientes desde la conversación | Las preguntas formales se contestan en el proyecto |
| Criterio propio | Opinión limitada a un ítem final, prohibida en el resto |
| Que interprete, y pregunte si hay duda | Con dos lecturas posibles, eligió sin preguntar |

## 3. Limitaciones técnicas y de instrucciones, por causa

| Causa | Qué |
| --- | --- |
| **Modelo de datos** | El encargo no existe como cosa propia: es un mensaje. El tema del proyecto es uno por mensaje de la persona y proyecto |
| **Restricción del backend** | El envío de Ada no puede elegir un tema existente. Una pregunta formal abierta retiene al equipo. Cada respuesta despierta a Ada |
| **Herramienta que falta** | Ada no lee el hilo de un encargo ni el texto de una pregunta abierta |
| **Instrucciones** | Identidad de lector; «nada de esta conversación» en el encargo; nada sobre desambiguar; «qué me espera» sin las preguntas de los equipos; opinión como plantilla; jerga; Ada no sabe que el equipo arranca en frío, y por eso lo culpa |
| **Función que existe y Ada no usaba** | Seguir en el mismo tema dentro de un pedido; las lecturas de lo que espera a la persona; sus encargos como fuente de cualquier búsqueda |
| **Decisión de UX** | La conversación con Ada dibuja el encargo, no sus preguntas |
| **Restricciones correctas, que no se tocan** | Un equipo no le escribe a Ada; Ada no contesta preguntas formales, no aprueba alcances, no da un GO |

## 4. Propuesta de experiencia conversacional

Cuatro niveles, de menos a más detalle: **conversación · actividad · trabajos · trazabilidad**.

- **Conversar es el modo por defecto**: sin indicadores ni pies si nada salió hacia un equipo.
- **Actividad agrupada**: un solo indicador por turno («Consultando 5 proyectos · 2 de 5») que
  desaparece al llegar la respuesta y deja un pie discreto.
- **Asuntos**: varios del mismo proyecto en una conversación, cada uno con su intercambio. Una
  etiqueta chica solo cuando cambia, y una pista sobre el compositor («Va a ‹asunto›»).
- **Pendientes en la conversación**: la pregunta formal del equipo aparece como «Decisión tuya» y
  dice qué se autoriza. La contesta la persona con su sesión; Ada no gana ningún permiso.
- **Trabajo formal** con su lugar propio cuando empieza.
- **Texto exacto y trazabilidad completa**, siempre a un toque.
- **Privado**: una marca por conversación que el backend hace cumplir, y «Solo con Ada» por
  mensaje.

Detalle: `ux-conversacion.md` y su adenda.

## 5. Propuesta de instrucciones completas

Texto completo en `instrucciones-manager.md` §5; su variante desplegable hoy, en `protocolo-2a.md`.
Cubre los trece puntos del pedido.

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
personalidad nunca entra en una decisión de permisos.

**Medido**, en seis de los escenarios nuevos de la persona (una corrida por escenario). «2a» es
`protocolo-2a.md`; «previo» es una variante anterior, sin tres agregados:

| | Hoy | Previo | 2a |
| --- | --- | --- | --- |
| Contexto fijo, tokens de entrada por llamada | 10 265 | 11 822 (+15 %) | 12 105–12 134 (**+18 %**) |
| Consumo total | 1,49 M | 1,57 M | **1,51 M** |
| Llamadas a herramientas | 42 | 38 | **26** |
| Escenarios resueltos | 4 de 6 | 5 de 6 | 4 de 5 comparables |
| Caché leída sobre la entrada | 89–97 % | 89–97 % | — |
| Latencia por turno | 9–13 s | 9–13 s | igual en el turno de control |
| Turnos con «[opinión]» | 21 | 0 | sin corchetes |
| Escrituras al conocimiento sin pedido | 2 | 0 | 0 |

- **Qué cambió a la vista con 2a:** conversa sin agregar un estado que nadie pidió (88 000 tokens
  y ninguna lectura, contra 118 000); cada continuación lleva lo pedido, lo propuesto y lo que
  cambia; encontró sus encargos 5 de 5 donde hoy decía «no encontré nada»; nombró la pregunta
  formal abierta y no mandó un mensaje que iba a quedar en cola; siguió un intercambio en el
  mismo tema sin entrar en bucle (3 corridas).
- **Dónde cuesta más:** donde ahora lee sus encargos y antes no: ≈ el doble en S10′ (112 k contra 54 k) y +68 % en la pregunta del ranking (84 k contra ≈ 50 k).
- **Lo que ningún texto arregla:** los seis mensajes para cinco proyectos. Es del backend (§9).
- **Lo que sigue a medias:** un ranking («la que está más cerca») dicho como hecho en 5 de 10;
  hoy, 12 de 15.
- **Una idea descartada por los datos:** reemplazar las marcas entre corchetes por una
  calificación en palabras. No mejoró y empeoró la primera línea. Las marcas quedan.

### Riesgo encontrado al medir: un «dale» tomado como pedido de ejecutar

- **Qué pasó** (una corrida): el turno anterior de Ada terminaba con una sola recomendación suya.
  Ante «sí, dale con eso», mandó un encargo de ejecución que decía «la persona decidió avanzar
  con…». El equipo abrió una épica con cuatro historias y dejó la primera esperando a la persona.
- **Por qué importa:** la persona dijo que conversar o explorar no autoriza a ejecutar.
- **No lo trae el texto nuevo:** con el protocolo de hoy, en ese escenario, Ada también mandó
  «arrancá con la tarea» sin preguntar. Pero el texto nuevo recomienda más seguido.
- **Qué lo frenó:** la aprobación de alcance en el proyecto, que es de la persona. Hubo ruido en
  el tablero, no trabajo hecho.
- **Qué falta:** hoy el envío no tiene ningún control para una ejecución. Ese control es el de
  8C.1: la ejecución sale solo cuando la persona confirma el texto exacto.
- **Qué se hizo y qué se propone:** el texto ya dice que un «sí» a una recomendación de Ada no es
  un pedido de ejecutar, que confirme antes qué va a pedir, y que nunca escriba «la persona
  decidió» sobre algo que ella no dijo (**sin medir**). Y es condición de salida del paso 2:
  ese escenario, cinco corridas, cero ejecuciones sin confirmación. Si no pasa, el paso 2 sale
  junto con 8C.1 (§9).

**Sin medir todavía:** esa corrección; las siete protecciones con el texto nuevo; el costo real
de la caché en la cuenta; la latencia de producción; la variación entre corridas.

## 6. Cambios necesarios en herramientas y backend

| Cambio | Tamaño | ¿Migración? |
| --- | --- | --- |
| **Continuar un encargo**: un envío que nombra un encargo existente cae en su tema | Mediano | No |
| Regla: **a lo sumo un tema nuevo por mensaje de la persona y proyecto**; las continuaciones, una por (mensaje, tema) | Con el anterior | No |
| El objetivo del trabajo sigue al hilo, no al mensaje | Con el anterior | No |
| Ada lee el hilo de un encargo y sus preguntas abiertas | Chico a mediano | No |
| La pregunta formal, visible en la conversación con Ada | Chico a mediano | No |
| Tres clases de transmisión con procedencia guardada | Chico | **Sí**: una columna |
| Conversación privada y «Solo con Ada» | Chico | **Sí**: columnas |
| Perfil: «Quién es» y «Te cuestiona» | Chico | **Sí**: columnas |
| Espera conjunta, tipos y ejecución con confirmación (8C.1) | **Ya escrito** (PR #1580) | Sí, la suya |
| Protocolo, lista de comandos y encabezado de Ada | — | No; es runner y release |

**Límite conocido.** Dos asuntos **nuevos** del mismo proyecto en un mismo mensaje no se abren
juntos: Ada abre uno y avisa que el otro va en el mensaje siguiente. Levantarlo pediría cambiar un
índice. Varios asuntos del mismo proyecto en una conversación sí funcionan.

**Lo que no se propone:** que un equipo le escriba a Ada; que Ada conteste una pregunta formal;
mover el GO de un deploy a la conversación; despertar a Ada por cada pregunta abierta; una entidad
«encargo» propia.

Detalle: `inv-implementacion.md` §3 y §9; `reconciliacion.md` §5.

## 7. Propuestas visuales

Prototipo navegable: `prototipo-conversacion.html`, con pantallas de escritorio y de teléfono.
Son de un prototipo estático: **no validan un iPhone real**.

Tres condiciones de arquitectura sobre lo que se puede mostrar (`reconciliacion.md` §5.6):

- Lo que dice un control de autorización sale del código o de un dato, nunca de un modelo.
- La etiqueta de asunto aparece solo cuando sale de un dato.
- Lo privado se muestra como garantía solo donde el backend lo hace cumplir.

## 8. Reconciliación con 8C, 8C.1 y Colaboración entre proyectos

- **8C se conserva.** Cambia la unidad (del mensaje al tema) y qué se ve por defecto.
- **8C.1 se conserva.** Su backend es aditivo y compatible. Su interfaz no se hace como estaba
  especificada: va directo a su forma definitiva, que no depende de la continuidad.
- **Colaboración entre proyectos comparte la pieza de continuidad.** Ya compartían el transporte;
  diferían en una sola regla. Se construye una vez.
- **Protecciones que se mantienen:** sin bucles (una continuación entre mensajes siempre pasa por
  la persona), sin duplicados, sin escalada de permisos, sin slots ocupados en esperas.

Detalle: `reconciliacion.md`.

## 9. Roadmap incremental priorizado

Parte del orden de la persona. **Un cambio: 8C.1 se adelanta a la continuidad.**

| Paso | Qué | Qué pide | Qué resuelve, y cómo se valida |
| --- | --- | --- | --- |
| **0** | Línea base con sesiones reales | **Hecha** | Veinte escenarios medidos |
| **1** | **Puente**: un texto en el Perfil; permiso de encargar y responsable por proyecto | Solo la persona, desde la interfaz | Contexto en las continuaciones, ambigüedad y pendientes (§10) |
| **2** | **Instrucciones nuevas** (`protocolo-2a.md`) | Runner y release, con GO. Sin migración | Conversación natural, criterio propio, sin jerga, encargos con contexto. **Condición de salida:** las protecciones y el escenario del «dale» (§5). Si no pasa, sale en el mismo release que el paso 3 |
| **3** | **8C.1 en su forma definitiva**: espera conjunta con actividad agrupada, ejecución con «Decisión tuya», modos por proyecto | Backend ya escrito (PR #1580) e interfaz; GO | «Cinco proyectos, una indicación y una respuesta». Medida: mensajes de Ada en la conversación; hoy seis, el objetivo es dos |
| **4** | **Continuidad y pendientes**: continuar un encargo, leer su hilo, pregunta formal en la conversación, transmisión, privado, Perfil nuevo | Backend con **una** migración chica, runner e interfaz; GO | Un tema por asunto en vez de uno por frase; el equipo con su sesión anterior; cero idas al proyecto en los escenarios de aclaración y de decisión pendiente |
| **5** | **Colaboración entre proyectos**, sobre la pieza común | Su propia autorización | Su plan |
| **6** | Memoria, avatar, historial de consumo | Backlog | — |
| **7** | Proactividad avanzada | Backlog; con datos de uso | — |

**Por qué adelantar 8C.1: dos razones.** La primera, de seguridad: es el único control de backend
sobre una ejecución (la confirmación del texto exacto), y la medición mostró que hace falta (§5).
Hasta entonces, la palanca que tiene la persona es el permiso de encargar por proyecto, que es
todo o nada. La segunda: el ejemplo que la persona dio —cinco proyectos, una sola indicación y
una respuesta consolidada— falló en los dos protocolos: lo impone el backend, que despierta a Ada
con cada respuesta. Lo único que lo resuelve es la espera conjunta de 8C.1, que ya está escrita y
en revisión. Su interfaz definitiva no depende de la continuidad.

**Por qué va con su interfaz, y no antes.** Con 8C.1, pedir una ejecución exige la confirmación de
la persona en pantalla. Desplegar el backend sin esa pantalla dejaría a Ada sin poder delegar una
ejecución, que hoy funciona.

**Qué cuesta este orden.** La continuidad —lo que más se nota en el uso diario— llega un paso
después. Dos piezas de 8C.1 (el borrador de ejecución y el rechazo de trabajo nuevo bajo una
consulta) se ajustan al hilo en el paso 4. Si la persona prefiere su orden original, los pasos 3 y
4 se intercambian sin rehacer nada: el ruido de varios proyectos dura más.

**Criterio común de validación.** La batería de `escenarios-conversacionales.md` §6, §7.6 y §8.4,
contra la línea base: tres corridas por escenario; las siete protecciones, cinco corridas, todas
deben pasar. Una mejora de naturalidad que duplica el consumo se informa como costo.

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
   formal se contesta en el proyecto.

**Un texto más corto rinde menos.** Otro de 657 bytes, sin la frase sobre el contexto, mejoró el
registro y los pendientes, pero el equipo volvió a repreguntar. La frase que hace la diferencia es
una: «el equipo no ve nuestra conversación: mandale qué le pediste, qué respondió y qué cambia».

**Recomendación:** usar el bloque completo como puente hasta el paso 2 y después retirarlo. Si la
persona prefiere conservar su texto, sumar al menos esa frase.

**También sin release:** encender el permiso de encargar y elegir el responsable de cada proyecto.

**Lo que la configuración no puede dar:** criterio propio ni continuidad real.

Detalle: `escenarios-conversacionales.md` §4 y §7.2; `instrucciones-manager.md` §6.

## 11. Decisiones

### Ya tomadas por la persona (2027-01-01), incorporadas

| Decisión | Dónde quedó |
| --- | --- |
| La conversación es la experiencia principal; lo interno, invisible por defecto e inspeccionable; actividad agrupada | §4 |
| Ada distingue sola entre conversar, consultar, investigar y ejecutar; la persona no elige modalidades | §5 |
| Lo exploratorio no autoriza a comunicarlo; lo privado se respeta hasta que ella lo cambie | §4, §6 |
| Tres clases de transmisión con procedencia; nunca su mensaje entero; transmitir una decisión no es un permiso ni un GO | §6 |
| Varios asuntos independientes del mismo proyecto en una conversación | §4, §6 |
| No volver a aprobar ajustes dentro del alcance; sí una ampliación material, con los mecanismos que existen | `reconciliacion.md` §5.3 |
| Texto exacto a un toque; las confirmaciones dicen qué se autoriza; trazabilidad completa | §4, §7 |
| Criterio propio alto, independiente de los permisos; identidad y personalidad desde la interfaz | §5 |
| Un aumento del contexto fijo no descarta mejores instrucciones; se decide con medidas | §5 |
| Sin interfaz transitoria de 8C.1 | §8, §9 |
| Hay autorización para investigar y diseñar; **no** para implementar | Todo el documento |

### Las que quedan

**Para avanzar ahora**

1. **¿Usa el puente en su Perfil?** Lo pega ella. Recomendación: sí, sabiendo los tres avisos.
2. **¿Autoriza implementar el paso 2** (instrucciones nuevas)? Es un release con GO, sin
   migración. Recomendación: sí, **con la condición de salida del «dale»**; si no pasa, espera a
   8C.1 y salen juntos.
3. **¿Adelanta 8C.1 a la continuidad** (paso 3 antes que el 4), o mantiene su orden?
   Recomendación: adelantarla. Es lo que le pone un control real a las ejecuciones y lo que
   resuelve varios proyectos en una sola respuesta.

**Cuando llegue cada paso**

4. El GO de cada release, como siempre. El paso 4 lleva una migración chica que solo agrega
   columnas.
5. Autorizar Colaboración entre proyectos sobre la pieza común (paso 5).

**Decisiones técnicas ya tomadas, que se informan:** sin entidad «encargo» propia; a lo sumo un
tema nuevo por mensaje y proyecto; la ampliación material se pide con la pregunta de alcance que ya
existe, sin mecanismo nuevo; una consulta a un equipo sale sin fórmula especial cuando es claro
que la respuesta depende de él, y si no lo es Ada lo ofrece primero; el PR #1580 puede mergearse y
su release va en el paso 3.

## Qué no se verificó

- Una corrida por escenario: la variación entre corridas no está medida.
- Con el texto nuevo no se corrieron las siete protecciones completas ni los dos últimos
  escenarios de la persona (aclaración en medio de otro asunto, de la idea al trabajo formal), que
  con el protocolo de hoy salieron bien.
- La frase que corrige el «dale» se agregó después de la medición: no está probada.
- Que Ada pregunte ante un asentimiento ambiguo: con varias opciones a la vista preguntó; con una
  sola recomendación suya, actuó. Falta medirlo con un turno previo fijo.
- El costo real de la caché en la cuenta y la latencia de producción.
- Nada en producción ni con los proyectos reales de la persona; ningún iPhone.
- «Días después» fue simulado: sin pausa real ni compactación de una conversación larga.
- Un punto de la implementación del paso 4 a confirmar en código: el rechazo de 8C.1 tiene que
  mirar el hilo y no el mensaje (`reconciliacion.md` §5.3).

— `@architect` (Shared Terminal)
