# Revisión del Manager · Reconciliación con 8C, 8C.1 y Colaboración entre proyectos

Tarea #1803 (épica #1799). Solo diseño. Acompaña a [`modelo-conceptual.md`](./modelo-conceptual.md)
(las marcas **[C]**, **[D]** y **[NV]** se leen igual) y a
[`instrucciones-manager.md`](./instrucciones-manager.md).

Fuentes: [`spec-8c.md`](../spec-8c.md), [`spec-8c1.md`](../spec-8c1.md),
[`propuesta.md`](../../colaboracion-proyectos/propuesta.md) y
[`decisiones.md`](../../colaboracion-proyectos/decisiones.md) de Colaboración entre proyectos, y el
código de `main` en `afe1aa6b`.

**Estado de cada pieza.** El backend y el runner de 8C están **en producción** desde el 2027-01-01
(release R54, `f68fb483`; dato de la nota de `@ops` en la tarea #1754, no comprobado acá contra el
servidor). Entre ese commit y `afe1aa6b` no cambió nada de `backend/src` ni de `acp-runtime`, así
que lo leído en `main` es lo desplegado. El permiso de encargar sigue apagado en cada proyecto
hasta que la persona lo encienda. El backend de 8C.1 es el PR #1580, abierto. La Etapa 1 de
Colaboración entre proyectos no está autorizada.

## 0. Conclusión

- **No hay nada que tirar.** 8C y 8C.1 quedan casi enteras. Lo que cambia es **la unidad**: hoy
  todo cuelga del mensaje de la persona; el encargo pasa a ser el tema del proyecto destino, que
  sigue vivo entre mensajes.
- **La persona aprobó esta dirección** el 2027-01-01 y adelantó decisiones; están incorporadas y
  marcadas donde corresponde. Sigue sin autorizar implementación.
- **Un solo cambio de backend** para la continuidad, chico, y **es el mismo** que Colaboración
  entre proyectos ya tiene diseñado: un pedido posterior cae en el tema que ya existe.
  Recomendación: construirlo una sola vez, como pieza común.
- **Lo que cambia de visibilidad** es casi todo lo de 8C.1 y las tarjetas de 8C: siguen
  existiendo, pero dejan de ocupar la conversación por defecto. Eso lo define `@designer` (#1801).
- **Ningún orquestador, cola, tabla ni estado de mensaje nuevo.** La continuidad no pide
  migración: el índice único del tema por raíz y proyecto no se toca. Tres decisiones de la persona
  sí piden migraciones chicas, de columnas que se agregan: la procedencia de lo transmitido
  (§5.2), la marca de conversación privada con «Solo con Ada» (§5.5, §5.6) y las piezas nuevas
  del Perfil (`instrucciones-manager.md` §5).

## 1. 8C: qué se conserva y qué cambia

| Pieza de 8C | Veredicto | Nota |
| --- | --- | --- |
| Envío solo desde un turno nacido de un mensaje de la persona (`manager-no-request`) | **Se conserva** | Es lo que impide que un dato o un recordatorio dispare un encargo |
| Un primer envío a un proyecto solo en el turno que es el mensaje de la persona (`manager-not-person-turn`) | **Se conserva** | Lo que escribe un proyecto nunca abre un encargo a otro |
| Permiso de encargar por proyecto, apagado por defecto | **Se conserva** | |
| Responsable de proyecto | **Se conserva** | La persona no necesita saber cómo se llama el Architect de cada equipo |
| La respuesta vuelve sola a T (`reply_conversation_id`, trigger, aviso de «no terminó») | **Se conserva** | Es por mensaje, no por raíz: ya sirve para una continuación, incluso desde otra conversación con el Manager |
| T no se archiva con un encargo afuera (`request-out`) | **Se conserva** | |
| Revocar un proyecto falla lo pendiente y corta las respuestas | **Se conserva** | |
| Nada de autoridad viaja con el encargo | **Se conserva** | |
| Tope de 5 envíos por mensaje de la persona y proyecto | **Cambia de unidad** | Pasa a 5 por (mensaje, tema), con `--again`, más un tope por tema y por día. Sigue cortando un ida y vuelta sin la persona |
| **Tema X único por raíz y proyecto** | **Se conserva para abrir; cambia para seguir** | Regla: **a lo sumo un tema nuevo por mensaje de la persona y proyecto**. El índice único no se toca y sigue evitando dos temas por un reintento o por dos envíos simultáneos. Lo que cambia es que X deja de morir con la raíz: un envío posterior puede nombrarlo (§3) |
| **«Un encargo por proyecto por mensaje de la persona»** | **Cambia de papel** | Sigue como regla contra duplicados del backend. Deja de ser la unidad que ve la persona |
| **`--again`** | **Se acota** | Vuelve a ser solo reintento técnico. El seguimiento es un envío a un encargo existente |
| **`st encargos`** | **Cambia la salida** | Agrupa por tema: un encargo con sus intercambios, no una lista de mensajes |
| **Tarjeta por encargo con el texto exacto** | **Cambia de visibilidad** | Decidido por la persona: el texto exacto queda **a un toque**, siempre (es la condición de seguridad de 8C: el Manager lee varios proyectos), y la trazabilidad se mantiene completa aunque no esté a la vista. En la conversación no va un renglón por encargo sino **actividad agrupada y expandible**: cinco proyectos consultados son una indicación discreta y una respuesta consolidada. El detalle lo define #1801 |
| **«Mostrale el pendiente y ella lo resuelve con su tarjeta, en su proyecto»** | **Cambia de lugar** | El mismo control, también dentro de T. Lo sigue respondiendo la persona con su sesión |
| **«No respondés preguntas de los agentes»** | **Se parte en dos** | Aclaración informativa: sí, con dato confirmado. Acto formal: nunca |

## 2. 8C.1: qué se conserva y qué cambia

El veredicto sobre el backend (#1804) se mantiene: **es aditivo y compatible**. Todo cuelga del
mensaje o de su raíz; nada fija que un encargo no pueda continuar.

| Pieza de 8C.1 | Veredicto | Nota |
| --- | --- | --- |
| Tipo por mensaje (consulta, propuesta, ejecución) | **Se conserva** | Que sea por mensaje es lo que permite que un encargo empiece como consulta y siga como ejecución en el mismo tema |
| El backend rechaza objetivo y trabajo nuevo bajo consulta o propuesta | **Se conserva** | Es la diferencia real entre explorar e implementar. Mira la raíz de la ejecución: con continuidad tiene que mirar el hilo (§5.3) |
| Ejecución con dos llaves: modo del proyecto y confirmación del texto | **Se conserva** | Es un acto formal de la persona: el control se queda a la vista y muestra qué se autoriza |
| Espera conjunta por pedido | **Se conserva** | Es por raíz: cada mensaje de la persona que consulta a varios equipos tiene la suya |
| **«El tipo no se cambia; pasar de propuesta a hacerla es otro encargo»** (§2.1) | **Cambia** | Pasa a ser: otro **mensaje** del mismo encargo, de tipo ejecución. El tipo de un mensaje sigue sin cambiarse |
| **La persona ve tipos, modos de espera y plazos** | **Cambia de visibilidad** | Los elige el Manager por lo que la persona quiere; ella no los nombra. Entran en la actividad agrupada, con el detalle bajo demanda |
| **Interfaz (#1780) y release (#1782)** | **No se implementa como está especificada; sí en su forma definitiva** | Decidido por la persona: no quiere una interfaz transitoria de 8C.1. La forma definitiva está en la adenda de `@designer` y no depende de la continuidad (§5.6): indicador agrupado por turno en vez de tarjeta de espera, el tipo en palabras en vez de etiqueta, y la confirmación de una ejecución como «Decisión tuya», que dice con claridad qué se autoriza |
| Texto del protocolo que agrega el PR | **Se reescribe** | En `instrucciones-manager.md` |

**Un borde nuevo que la continuidad introduce en 8C.1 [D]:** un borrador de ejecución hoy es uno
vivo por raíz y proyecto. Con continuidad, el borrador tiene que seguir al hilo: ver §5.4.

## 3. La continuidad como pieza común con Colaboración entre proyectos

### 3.1 Qué tiene cada diseño

| | Manager (8C, en `main`) | Colaboración entre proyectos (Etapa 1, diseñada) |
| --- | --- | --- |
| Dónde se escribe el pedido | Un tema del proyecto destino | Un tema del proyecto destino («tema derivado») |
| Cómo vuelve la respuesta | `reply_conversation_id` | La misma columna, el mismo trigger |
| Qué identifica al tema | La raíz: `origin_root_id` | El tema de origen: `origin_conversation_id` |
| Un segundo pedido | Otro tema (salvo `--again` en la misma raíz) | **Cae en el mismo tema** |
| Camino de vuelta del equipo | Cerrado | Abierto, solo hacia quien pidió |
| Tema archivado | El próximo envío abre otro | Igual, con una nota que enlaza al anterior |

Las dos ya comparten el transporte. Difieren en una sola regla: **a qué tema va un pedido
posterior**. Colaboración entre proyectos ya resolvió eso («otro mensaje desde T cae en el mismo
X, con todo el contexto anterior», propuesta §3.2); el Manager no.

### 3.2 Por qué el Manager no puede copiar la regla tal cual

En Colaboración entre proyectos un tema de origen es **un asunto**, así que «un tema derivado por
tema de origen y proyecto» funciona. Una conversación con el Manager lleva **muchos asuntos**,
varios del mismo proyecto. Con esa regla, todo lo que la persona le pida a un equipo en una misma
conversación caería en un único tema: la mezcla que `decisiones.md` §3.4 ya señala como el punto
débil («asunto nuevo, tema nuevo»).

### 3.3 Propuesta [D]: una función, dos reglas de elección

Una sola pieza en el backend: **«el tema derivado de un pedido»**, que o bien abre uno nuevo o
bien continúa uno que quien pide ya originó. Los dos usos la llaman:

| | Regla por defecto | Cómo se continúa | Cómo se abre otro |
| --- | --- | --- | --- |
| **Colaboración entre proyectos** | Continuar: el tema derivado de (tema de origen, proyecto) | Solo | Desde otro tema de origen |
| **Manager** | Abrir: a lo sumo un tema nuevo por mensaje de la persona y proyecto | Nombrando el encargo: un envío por (mensaje, tema) | Solo, una vez por mensaje y proyecto |

Comparten, sin duplicar: la columna de vuelta y su trigger, el aviso de «no terminó», la razón
`request-out`, el método de revocación, la nota de tema archivado y las comprobaciones que van en
la misma sentencia del envío. Cuando la Etapa 1 agregue `origin_conversation_id`, el tema del
Manager también lo llena (la conversación que lo abrió): sirve para listar los encargos de una
conversación sin otra lectura.

**Orden recomendado:** hacer esta pieza **antes** de la Etapa 1, como primer paso común. Para el
Manager es lo que destraba la continuidad; para la Etapa 1 es trabajo que ya tenía previsto. Si
se hiciera al revés —una continuación propia del Manager ahora y otra en la Etapa 1— quedarían dos
mecanismos para lo mismo, que es lo que la persona pidió evitar.

### 3.4 Aclaraciones: no abrir un segundo camino

Colaboración entre proyectos diseñó un camino de vuelta (el equipo le escribe a quien pidió) para
los entregables que llegan después del primer turno. Para el Manager **no se propone abrirlo
ahora**:

- La respuesta del equipo ya vuelve sola y despierta al Manager: una aclaración es una respuesta.
- Abrir `manager-owner-only` es el cambio de permisos más delicado del Manager (hoy solo le
  escribe la persona) y no hace falta para los doce escenarios del pedido.
- Con continuidad, el ciclo completo es: el equipo responde con su duda → el Manager la contesta
  si tiene el dato, o se la lleva a la persona → la respuesta vuelve al mismo tema.

Si la Etapa 1 construye el camino de vuelta y el piloto muestra que al Manager le falta (un equipo
que entrega tarde), se le habilita **ese mismo mecanismo**, no otro. La tarea #1772 queda apuntando
a eso.

## 4. Protecciones: qué sigue cubriendo cada riesgo

| Riesgo | Qué lo corta hoy | Con continuidad |
| --- | --- | --- |
| **Bucle** Manager ↔ equipo | Una respuesta no genera otra; 5 envíos por raíz y proyecto; profundidad 6; rondas por raíz | Igual, con el tope de 5 por (mensaje, tema). Una continuación entre mensajes de la persona **necesita un mensaje de ella**: el bucle siempre pasa por la persona. Para lo que el Manager contesta solo (sin turno de la persona) se propone un tope propio más bajo, de 2 por mensaje de la persona y tema, y un tope por tema y por día (§5.1) **[D]** |
| **Trabajo duplicado** | Un encargo por raíz y proyecto; clave de reintento; un objetivo por pedido y proyecto | Se conserva: a lo sumo un tema nuevo por mensaje de la persona y proyecto. Y mejora: el seguimiento cae en el tema que ya existe en vez de abrir otro. La regla de ambigüedad evita el error inverso |
| **Escalada de permisos** | Lista de proyectos y permiso de encargar leídos en la sentencia del envío; rutas de decisión solo de la persona; sin secretos; el perfil no lo escribe el Manager | Igual. Continuar exige las mismas condiciones que abrir, más que el tema lo haya abierto el Manager. Mostrar un control formal en T no cambia quién lo responde |
| **Fuga entre proyectos** | El texto exacto queda a la vista de la persona | Igual, y se vuelve más importante: continuar en el tema equivocado es la forma nueva de este riesgo. Por eso la regla de ambigüedad y por eso el texto exacto sigue siempre disponible |
| **Consumo del modelo** | Espera conjunta (8C.1); un turno por respuesta; topes diarios de lo que el Manager inicia solo | Igual. La continuidad ahorra contexto al equipo: sigue en la sesión del tema en vez de empezar otra |
| **Slots ocupados en esperas** | El Manager termina el turno después de enviar; la espera es una fila, no un proceso | Igual |

## 5. Entradas del informe de implementación y de la revisión de 8C.1

Llegaron después de escribir lo anterior: el informe de `@developer` (#1800, PR #1581,
[`inv-implementacion.md`](./inv-implementacion.md)) y su revisión del PR #1580 (#1804). **Confirman
el modelo** —el hilo de un encargo es el tema X, la continuidad no pide migración, y es una sola
pieza con Colaboración entre proyectos— y lo precisan. La adenda §9 de ese informe responde a las
decisiones de la persona y está incorporada en §5.1, §5.2, §5.3 y §5.5. Lo que `@developer` probó corriendo está marcado **[P]** en su
informe; acá no se corrió nada.

### 5.1 Lo que se adopta de #1800

| Propuesta de #1800 | Veredicto | Nota |
| --- | --- | --- |
| `st send --continue <encargo>`: el tema y el destinatario salen de la fila del encargo, nunca de un argumento libre | **Se adopta** | Es la pieza de §3.3; reemplaza el nombre provisorio que usaban estos documentos |
| Regla de duplicados por (raíz, tema) para las continuaciones | **Se adopta** | Un envío por mensaje de la persona y tema, y `--again` hasta 5 |
| La regla de 8C por (raíz, proyecto) se conserva para los temas nuevos (adenda §9.1) | **Se adopta** | Regla: **a lo sumo un tema nuevo por mensaje de la persona y proyecto**. `@developer` confirmó (#15226) que los topes de cantidad solos no alcanzan: acotan el gasto, no el duplicado por reintento, que haría trabajar dos veces al equipo |
| `--new` para abrir un segundo asunto del mismo proyecto en el mismo mensaje (adenda §9.1) | **No se adopta** | Exigiría cambiar el índice único por (persona, raíz, proyecto): una migración, para un caso raro. El Manager abre uno y le dice a la persona que el otro va en el mensaje siguiente. Queda como límite conocido y en el backlog (`modelo-conceptual.md` §1.7) |
| `st encargos` agrupado por hilo, y en el encabezado del turno los hilos vivos de esa conversación por proyecto (adenda §9.1) | **Se adopta, con tope** | Es lo que el Manager necesita para no confundir asuntos. Es lectura. La línea del encabezado se paga en cada turno: se acota a los hilos con actividad reciente |
| Tope por tema y por día, en la misma sentencia del envío | **Se adopta** | Cubre lo que el tope por raíz deja abierto: un hilo que acumula sin fin. El número se fija con la batería de #1802 |
| La tarjeta de la pregunta formal, dibujada en la conversación con el Manager y respondida con la sesión de la persona | **Se adopta** | Es el «control dentro de T» de `modelo-conceptual.md` §1.5. El GO de un deploy **no** se mueve: T lo muestra con un enlace |
| Despertar al Manager cuando se abre o se contesta una pregunta de un encargo suyo | **No, por ahora** | Con la tarjeta a la vista en T y el push que ya existe, es un turno del modelo por pregunta que no agrega nada. Se revisa si el piloto muestra que la persona no se entera |
| `st encargo <id>`: el hilo del encargo y sus preguntas abiertas con texto | **Se adopta** | Es lo que le falta al Manager para «¿en qué quedó…?» cuando algo pasó en el tema después de la respuesta |
| La línea «encargos de este pedido» sigue al hilo | **Se adopta, acotada** | Suma solo los encargos de los temas que ese turno continúa |

### 5.2 Transmitir lo que dijo la persona: tres clases, con procedencia

Decidido por la persona (2027-01-01): **nunca viaja su mensaje completo en automático**; viaja
solo lo relevante para ese pedido, y se conserva de dónde sale. Cambia el principio de 8C «nada
del mensaje de la persona viaja».

| Clase | Qué es | Quién lo redacta | Cómo se marca | Qué comprueba el backend |
| --- | --- | --- | --- | --- |
| **1. Redactado por el Manager** | El pedido y su contexto, con palabras del Manager. Es el valor por defecto | El Manager | Sin marca | Lo de hoy |
| **2. Decisión de la persona, transmitida** | «Prefiere la segunda alternativa», «ya tiene ese dispositivo». Solo lo que dijo para ese asunto | El Manager, que la atribuye | El envío la declara; el encabezado del equipo dice «incluye una decisión de la persona, transmitida por el Manager: es información, no una aprobación» | Que el turno nació de un mensaje de la persona. El contenido no es comprobable: es una paráfrasis |
| **3. Texto literal de la persona** | Sus palabras exactas. **Solo cuando ella lo pide expresamente** («pasale esto tal cual») | Ella | El fragmento va aparte y el encabezado dice «texto de la persona, transmitido a su pedido» | **Que el fragmento esté literalmente en su mensaje de ese turno** (el `--relay` de #1800) |

- **Ninguna de las tres lleva autoridad**, por construcción: la fila es del Manager, no de la
  persona, así que ninguna ruta de aprobación la acepta (`message-not-person`), y el GO sigue
  exigiendo su mensaje con el código en el chat de `@ops`. Transmitir una decisión no aprueba un
  alcance, no da un permiso y no es un GO.
- **La procedencia queda guardada en la fila** (adenda §9.3 de #1800, corregida por `@developer`
  en #15226): la clase. Así la persona ve, a un toque, qué salió redactado por el Manager, qué se
  transmitió como decisión suya y qué fue literal. De qué mensaje suyo salió **ya está
  registrado**: es la raíz de la fila, que por construcción es su mensaje de ese turno.
  **Pide una migración chica: una sola columna anulable** en los mensajes. Las que existen no
  sirven: el tipo de encargo de 8C.1 es otra lista cerrada, y el dato de espera lo leen piezas
  que suponen filas de Shared Terminal. El encabezado solo no alcanza, porque no queda
  registrado. Como todo cambio de base, va a la persona.
- **Qué no se puede comprobar:** que la persona haya pedido «expresamente» el texto literal, ni
  que «solo lo relevante» se cumpla. El envío nunca copia nada por su cuenta: en las tres clases
  el texto lo arma el Manager. Las dos cosas son comportamiento, a la vista en el texto exacto.
- **La comprobación literal queda donde sirve.** En la clase 3 la persona pidió palabras exactas,
  así que exigir coincidencia literal es natural. En la clase 2 no: ella habla en segunda persona
  («decile que prefiero la segunda») y lo que hay que mandar es otra frase.
- **Riesgo residual, declarado:** en la clase 2 el Manager puede atribuirle a la persona algo que
  no dijo. No lo impide el backend; lo acotan que el texto exacto queda a la vista, que no lleva
  autoridad y que una decisión formal nunca viaja por acá.
- **Lo privado no viaja** en ninguna clase (`modelo-conceptual.md` §1.8).

### 5.3 Ampliación: cuándo sigue al hilo, cuándo pide aprobación y cuándo es otro objetivo

Decidido por la persona (2027-01-01): **no se vuelve a aprobar** una aclaración, una corrección,
una iteración o un requisito menor que queda dentro del alcance ya autorizado. **Sí** una
ampliación material: del objetivo, los costos, los riesgos, los permisos, la infraestructura o
las responsabilidades. Con los mecanismos que ya existen.

**Regla [D]: un encargo tiene, a lo sumo, un objetivo abierto.**

| Situación | Qué pasa | ¿Aprobación? |
| --- | --- | --- |
| No hay objetivo (consulta o propuesta) | Es un intercambio más. No toca el tablero | No hay nada que aprobar |
| Hay objetivo y su alcance todavía no está aprobado | El equipo ajusta el alcance del **mismo** objetivo antes de pedirla | La que ya estaba pendiente |
| Alcance aprobado, y lo pedido **entra** en él | Sigue al **mismo** objetivo; el equipo lo toma como una tarea más | **No** |
| Alcance aprobado, y lo pedido es una **ampliación material** | Sigue al **mismo** objetivo; el equipo pide la aprobación del cambio por el camino de alcance de hoy (una pregunta a la persona), que con §5.1 se ve en la conversación con el Manager | **Sí**, de la persona |
| El objetivo ya está cerrado | Abre **otro** objetivo en el mismo tema: es trabajo nuevo sobre algo entregado | La de un objetivo nuevo |
| La persona o el equipo dicen que es otro asunto | **Encargo nuevo**, con su tema y su objetivo | La suya |

**Quién decide si es material:** el coordinador del equipo que lleva el objetivo, con los seis
criterios de la persona en sus instrucciones. El Manager avisa su lectura y no decide. Ante la
duda, es material.

**Lo que ya existe cubre casi todo [C]** (adenda §9.2 de #1800): lo que cuelga de un objetivo
aprobado es ejecutable sin otra aprobación, así que los ajustes menores no piden nada; el
presupuesto de un objetivo solo lo sube la persona; y permisos, infraestructura y producción ya
van a ella por la política del proyecto y por el GO. **El hueco:** una parte nueva bajo un
objetivo aprobado **hereda** su aprobación, y un alcance aprobado no se puede retirar. Hoy nada
obliga a pedirla de nuevo.

**Cómo se cierra el hueco: en dos pasos [D].**

1. **Primero, sin código:** ante una ampliación material, el coordinador abre la parte nueva como
   una historia, le pregunta a la persona con la tarjeta de siempre (que con §5.1 se ve en la
   conversación con el Manager) y la deja bloqueada hasta la respuesta. Es una regla de las
   instrucciones del proyecto. Los costos y la producción ya están protegidos por el backend.
2. **Si el piloto muestra que un equipo se la saltea:** el evento `scope-required` de #1800 sobre
   la historia, que hace que el backend trate ese subárbol como sin alcance hasta su propia
   aprobación. No pide migración, pero toca la única consulta que decide si algo es ejecutable
   (`ACTIONABLE_SQL`), que leen la continuidad y la interfaz: riesgo medio.

Se empieza por el primero porque la persona pidió usar lo que existe y porque el segundo cambia
una pieza central para un caso que todavía no se vio fallar.

En datos: el origen del objetivo se calcula con la primera raíz del tema mientras ese objetivo esté
abierto, y con la raíz del turno cuando ya está cerrado. Así «agregale esta condición» encuentra el
objetivo existente y no crea un duplicado (riesgo L12 de #1800).

**Un choque a resolver en la implementación [NV]:** el rechazo de 8C.1 mira los encargos de la raíz
del objetivo. Si el objetivo de un tema que empezó como consulta toma como origen esa primera
raíz, un mensaje posterior de ejecución quedaría rechazado. La comprobación tiene que mirar el
**hilo** (si el tema tiene un encargo de ejecución confirmado), no la raíz. Es la misma decisión
—qué es el hilo— aplicada a un lugar más.

### 5.4 Las piezas de 8C.1 que dependen de la raíz

(La marca de conversación privada está en §5.5.)

| Pieza | Qué pasa hoy (PR #1580) | Decisión |
| --- | --- | --- |
| **Reemplazo de borradores** | Solo dentro de la misma raíz: una corrección en otro mensaje deja dos borradores vivos y confirmables 24 h. No es fuga de autoridad (cada uno muestra su texto y solo sale si la persona lo confirma), pero son dos tarjetas para lo mismo | **El borrador sigue al hilo [D]:** con `--continue`, reemplaza al borrador vivo de ese tema. Un envío sin `--continue` es otro hilo y no reemplaza nada. Reemplazar por conversación y proyecto se descarta: borraría en silencio un borrador independiente. Va con la pieza de continuidad, no en el PR #1580 |
| **Espera conjunta por raíz** | Dos mensajes de la persona, dos esperas y dos despertares | **Queda por raíz [D].** La espera responde «cuándo concluyo este pedido de la persona», y un seguimiento es otro pedido con su propia conclusión. Absorber una espera en otra obliga a decidir qué pasa con los demás proyectos de la primera; no se justifica sin datos. Se mide en el piloto |
| **Una espera que cierra con una pregunta como respuesta** | Si el equipo pregunta en su texto final, el encargo queda terminado y la espera se da por cumplida | **Sin mecanismo nuevo [D].** Al cerrar, el Manager se despierta con el bloque y trata esa respuesta como una aclaración (párrafo «Respuestas y pendientes»). Distinguir una pregunta de una respuesta pediría un modelo |
| **La pregunta en el texto final, con otros encargos todavía en curso** (spec-8c1 §9.3) | Queda en la tarjeta, sin despertar al Manager, hasta que terminan los demás o vence el plazo | **Riesgo residual, acotado [D].** Es una demora, no una pérdida: la corta el plazo (2 h por defecto) o «Consolidar ahora». Dos mitigaciones sin código nuevo: el encabezado ya le pide al equipo preguntar con tarjeta, que con §5.1 se ve en T; y el protocolo reserva la espera conjunta para una conclusión de varios proyectos, no para un intercambio con uno solo |

**Sobre el PR #1580:** el veredicto de #1804 no cambia. El backend de 8C.1 es aditivo y puede
mergearse; lo de esta sección se resuelve en la pieza de continuidad, que es posterior.

### 5.5 Conversación privada

Adenda §9.4 de #1800, que **se recomienda [D]**: una marca «privada» por conversación con el
Manager. Con ella, el envío rechaza todo lo que salga de un turno de esa conversación, también en
la sentencia que inserta. Una columna, un control, un interruptor: chica, con migración.

- **Ponerla:** la persona, o el Manager cuando ella se lo dice. Es el único sentido en que el
  Manager puede tocarla, y solo en la conversación del turno que corre: cerrar no amplía nada. Lo
  peor que puede causar un texto plantado es una conversación que no envía, que la persona reabre.
  `@developer` la dimensionó (#15226) escrita **solo** por la persona: chica y de riesgo bajo.
  Que el Manager también pueda ponerla suma una ruta para su credencial y un comando en su lista;
  si eso complica, la primera versión sale con el control de la persona solamente y el Manager
  se lo acerca en la conversación.
- **Quitarla:** solo la persona, con su control y su sesión. El token del Manager recibe 403.
- **Qué se muestra:** la marca de conversación, como garantía. Una idea suelta privada dentro de
  una conversación sin marcar es comportamiento del Manager (`modelo-conceptual.md` §1.8): la
  interfaz no la presenta como algo que el backend asegura.
- «Nada salió de esta conversación» se puede afirmar desde un dato —la lectura de encargos de esa
  conversación, vacía desde la marca—, no desde lo que diga el Manager.

### 5.6 Entradas de la adenda de experiencia (#1801)

Adenda de `@designer` (`ux-conversacion-adenda.md`, en su PR). Define la forma visible de lo que
estos documentos dejaban a #1801. Lo que sigue es qué pide cada pieza al modelo y al backend.

| Pieza visible | Qué necesita por detrás | Veredicto |
| --- | --- | --- |
| **Un indicador por turno**, plegado, que desaparece al llegar la respuesta y deja un pie («Consultó a 5 proyectos ›») | Los encargos del mensaje de la persona y, con 8C.1, su espera conjunta. Todo existe por raíz | **Se adopta.** Es la «actividad agrupada» que pidió la persona. El pie reemplaza a «Cómo llegó a esto» |
| **Etiqueta de asunto**, solo cuando cambia | De qué encargo trata un mensaje del Manager | **Se adopta cuando sale de un dato:** el turno envió a ese tema o es la respuesta de ese tema. Un mensaje puramente conversado sobre un asunto no tiene ese dato: sin etiqueta, antes que una etiqueta que escriba el modelo |
| **Pista «Va a ‹asunto›»** sobre el compositor | Cuál es el último asunto con actividad en esa conversación: se calcula de los encargos, sin modelo | **Se adopta** como pista. Quien decide a qué encargo va sigue siendo el Manager, con la regla de ambigüedad |
| **Elegir a mano** el asunto, «Un asunto nuevo» o «Solo con Ada» | Un dato opcional en el mensaje de la persona, que el encabezado del turno le dice al Manager | **Se adopta, es chico.** «Solo con Ada» puede además imponerse: el envío rechaza todo lo de ese mensaje. Es la forma barata de darle frontera a «esta idea todavía no», por mensaje. Pide que el dato se guarde en el mensaje: se suma a la migración de la marca privada |
| **Tres procedencias** en el intercambio | §5.2: la clase guardada en la fila | **Se adopta** |
| **«Decisión tuya» con «Qué autorizás», «Cambia el alcance» y «No incluye»** | Ver la nota de abajo | **Se adopta con una condición** |
| **Identidad en palabras y tres preferencias** (Te cuestiona · Iniciativa · Detalle) | Perfil y textos fijos del runner | **Se adopta**; reemplaza lo que proponía `instrucciones-manager.md` |

**La condición sobre «Qué autorizás» [D].** Es un control donde la persona ejerce autoridad: lo
que dice tiene que salir del código o de un dato, no de un modelo.

- «Qué autorizás» y «No incluye»: textos fijos por tipo de acto («Que ‹proyecto› haga lo que dice
  este texto»; «Deploy, gastos nuevos ni credenciales»), más el texto exacto, que ya es un dato.
- «Cambia el alcance: sí, suma X a lo que aprobaste el 28/12»: hoy **no hay dato** que lo diga en
  el borrador de una ejecución. Si lo redacta el Manager, la persona autoriza apoyada en una
  frase de un modelo. Va solo donde el dato existe —una pregunta de alcance del equipo, que es
  texto del equipo y se muestra como tal— y se omite en el resto.

**Sobre el orden del roadmap.** La adenda afirma que la interfaz de 8C.1 puede construirse ya en
su forma definitiva sobre 8C, sin esperar la continuidad (su §7). Revisado pieza por pieza:

| Pieza de 8C.1 en su forma definitiva | ¿Depende de la continuidad? |
| --- | --- |
| Indicador agrupado del turno con la espera conjunta | No: es por mensaje de la persona |
| «Decisión tuya · Autorizar una ejecución» con el texto exacto | No, con la condición de arriba |
| Modos por proyecto en Acceso | No |
| Tipo en palabras del Manager, como dato en el detalle | No |
| Etiqueta de asunto, pista del compositor, procedencias | **Sí**: son de la continuidad y de la transmisión |

Es correcto: el paso «experiencia visual integrada con 8C.1» se puede partir, y su primera mitad
no espera a la continuidad. Cómo queda el orden va en la propuesta consolidada.

## 6. Qué no se verificó

- Nada se corrió acá. Todo **[C]** es lectura de código en `afe1aa6b`; lo que #1800 probó
  corriendo está en su informe.
- El choque de §5.3 entre el origen del objetivo por hilo y el rechazo de 8C.1 por raíz: leído en
  el informe de #1800 y en la revisión de #1804, no en el código del PR.
- Que la sesión del equipo en X retome bien días después (compactación, contexto): lo mide #1802.
- El tamaño de la pieza de continuidad lo estima #1800 en uno a tres días; no lo comprobé.

— `@architect` (Shared Terminal)
