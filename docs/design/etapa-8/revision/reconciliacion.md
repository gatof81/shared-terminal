# Revisión del Manager · Reconciliación con 8C, 8C.1 y Colaboración entre proyectos

Tarea #1803 (épica #1799). Solo diseño. Acompaña a [`modelo-conceptual.md`](./modelo-conceptual.md)
(las marcas **[C]**, **[D]** y **[NV]** se leen igual) y a
[`instrucciones-manager.md`](./instrucciones-manager.md).

Fuentes: [`spec-8c.md`](../spec-8c.md), [`spec-8c1.md`](../spec-8c1.md),
[`propuesta.md`](../../colaboracion-proyectos/propuesta.md) y
[`decisiones.md`](../../colaboracion-proyectos/decisiones.md) de Colaboración entre proyectos, y el
código de `main` en `afe1aa6b`. 8C está en `main` y **no** desplegada; el backend de 8C.1 es el PR
#1580, abierto; la Etapa 1 de Colaboración entre proyectos no está autorizada.

## 0. Conclusión

- **No hay nada que tirar.** 8C y 8C.1 quedan casi enteras. Lo que cambia es **la unidad**: hoy
  todo cuelga del mensaje de la persona; el encargo pasa a ser el tema del proyecto destino, que
  sigue vivo entre mensajes.
- **Un solo cambio de backend** para la continuidad, chico, y **es el mismo** que Colaboración
  entre proyectos ya tiene diseñado: un pedido posterior cae en el tema que ya existe.
  Recomendación: construirlo una sola vez, como pieza común.
- **Lo que cambia de visibilidad** es casi todo lo de 8C.1 y las tarjetas de 8C: siguen
  existiendo, pero dejan de ocupar la conversación por defecto. Eso lo define `@designer` (#1801).
- **Ningún orquestador, cola, tabla ni estado de mensaje nuevo.**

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
| Tope de 5 envíos por mensaje de la persona y proyecto | **Se conserva** | Sigue cortando un ida y vuelta sin la persona |
| **Tema X único por raíz y proyecto** | **Cambia** | X sigue naciendo así, pero deja de morir con la raíz: un envío posterior puede nombrarlo (§3). El índice único no se toca: sigue evitando dos temas por dos envíos simultáneos |
| **«Un encargo por proyecto por mensaje de la persona»** | **Cambia de papel** | Sigue como regla contra duplicados del backend. Deja de ser la unidad que ve la persona |
| **`--again`** | **Se acota** | Vuelve a ser solo reintento técnico. El seguimiento es un envío a un encargo existente |
| **`st encargos`** | **Cambia la salida** | Agrupa por tema: un encargo con sus intercambios, no una lista de mensajes |
| **Tarjeta por encargo con el texto exacto** | **Cambia de visibilidad** | El texto exacto sigue disponible siempre (es la condición de seguridad de 8C: el Manager lee varios proyectos). Pasa a verse bajo demanda; cómo, lo define #1801 |
| **«Mostrale el pendiente y ella lo resuelve con su tarjeta, en su proyecto»** | **Cambia de lugar** | El mismo control, también dentro de T. Lo sigue respondiendo la persona con su sesión |
| **«No respondés preguntas de los agentes»** | **Se parte en dos** | Aclaración informativa: sí, con dato confirmado. Acto formal: nunca |

## 2. 8C.1: qué se conserva y qué cambia

El veredicto sobre el backend (#1804) se mantiene: **es aditivo y compatible**. Todo cuelga del
mensaje o de su raíz; nada fija que un encargo no pueda continuar.

| Pieza de 8C.1 | Veredicto | Nota |
| --- | --- | --- |
| Tipo por mensaje (consulta, propuesta, ejecución) | **Se conserva** | Que sea por mensaje es lo que permite que un encargo empiece como consulta y siga como ejecución en el mismo tema |
| El backend rechaza objetivo y trabajo nuevo bajo consulta o propuesta | **Se conserva** | Es la diferencia real entre explorar e implementar. Mira la raíz de la ejecución: con una continuación de tipo ejecución, esa raíz ya lo permite **[NV]**, a confirmar en #1800 |
| Ejecución con dos llaves: modo del proyecto y confirmación del texto | **Se conserva** | Es un acto formal de la persona: el control se queda a la vista |
| Espera conjunta por pedido | **Se conserva** | Es por raíz: cada mensaje de la persona que consulta a varios equipos tiene la suya |
| **«El tipo no se cambia; pasar de propuesta a hacerla es otro encargo»** (§2.1) | **Cambia** | Pasa a ser: otro **mensaje** del mismo encargo, de tipo ejecución. El tipo de un mensaje sigue sin cambiarse |
| **La persona ve tipos, modos de espera y plazos** | **Cambia de visibilidad** | Los elige el Manager por lo que la persona quiere; ella no los nombra. Se muestran como una línea de actividad («esperando a 2 de 3 equipos»), con el detalle bajo demanda |
| **Interfaz (#1780) y release (#1782)** | **En espera** | Hasta la propuesta consolidada: es justo lo que la persona objetó (cantidad de tarjetas y mecanismos visibles) |
| Texto del protocolo que agrega el PR | **Se reescribe** | En `instrucciones-manager.md` |

**Un borde nuevo que la continuidad introduce en 8C.1 [D]:** un borrador de ejecución hoy es uno
vivo por raíz y proyecto. Si hay varios encargos abiertos en el mismo proyecto, el
borrador tiene que decir a cuál va. Es un dato más en el borrador, no un mecanismo.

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
| **Manager** | Abrir: un tema por mensaje de la persona y proyecto | Nombrando el encargo | Solo |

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
| **Bucle** Manager ↔ equipo | Una respuesta no genera otra; 5 envíos por raíz y proyecto; profundidad 6; rondas por raíz | Igual. Una continuación entre mensajes de la persona **necesita un mensaje de ella**: el bucle siempre pasa por la persona. Para lo que el Manager contesta solo (sin turno de la persona) se propone un tope propio más bajo, de 2 por mensaje de la persona y proyecto **[D]** |
| **Trabajo duplicado** | Un encargo por raíz y proyecto; clave de reintento; un objetivo por pedido y proyecto | Mejora: el seguimiento cae en el tema que ya existe en vez de abrir otro. La regla de ambigüedad evita el error inverso |
| **Escalada de permisos** | Lista de proyectos y permiso de encargar leídos en la sentencia del envío; rutas de decisión solo de la persona; sin secretos; el perfil no lo escribe el Manager | Igual. Continuar exige las mismas condiciones que abrir, más que el tema lo haya abierto el Manager. Mostrar un control formal en T no cambia quién lo responde |
| **Fuga entre proyectos** | El texto exacto queda a la vista de la persona | Igual, y se vuelve más importante: continuar en el tema equivocado es la forma nueva de este riesgo. Por eso la regla de ambigüedad y por eso el texto exacto sigue siempre disponible |
| **Consumo del modelo** | Espera conjunta (8C.1); un turno por respuesta; topes diarios de lo que el Manager inicia solo | Igual. La continuidad ahorra contexto al equipo: sigue en la sesión del tema en vez de empezar otra |
| **Slots ocupados en esperas** | El Manager termina el turno después de enviar; la espera es una fila, no un proceso | Igual |

## 5. Qué no se verificó

- Nada se corrió. Todo **[C]** es lectura de código en `afe1aa6b`.
- Que con una continuación de tipo ejecución el rechazo de 8C.1 y el objetivo por pedido y proyecto
  se comporten como se espera: depende del PR #1580 y lo confirma #1800.
- Que la sesión del equipo en X retome bien días después (compactación, contexto): lo mide #1802.
- El tamaño real del cambio de backend: #1800.

— `@architect` (Shared Terminal)
