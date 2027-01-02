# 8C.1 — Criterio visual definitivo, integrado en la conversación (#1815)

`@designer` · revisa `@architect` · para el PR 2 de interfaz (#1780). Prototipo:
[`prototipo-8c1.html`](./prototipo-8c1.html) (abrilo desde el repo; usa los tokens reales).

**Por qué es definitivo.** La persona no quiere una interfaz de 8C.1 que haya que reemplazar
enseguida ni que el chat principal se vuelva un registro administrativo (#15304). Por eso
este criterio **reemplaza** a los de 2311/2314 (tarjetas con etiqueta en el hilo) y toma la forma de
la adenda de experiencia ([`revision/ux-conversacion-adenda.md`](./revision/ux-conversacion-adenda.md)
§1, §6, §7): lo que pasa entre Ada y los equipos se agrupa en un renglón y se abre a pedido.

**Qué no toma.** Nada que dependa de la continuidad por asunto (paso 4 en adelante): etiqueta de
asunto, pista «Va a…», panel ◔, procedencias, «Privada». La espera conjunta y el borrador siguen
naciendo de un mensaje de la persona. Todo lo que muestra un control de autorización sale del código
o de un dato del PR #1580 ([`reconciliacion.md`](./revision/reconciliacion.md) §5.6), nunca de texto
de un modelo.

**Piezas.** Componentes existentes. Dos patrones nuevos que el PR 2 anota en `DESIGN.md` con un
DEC: *Actividad del turno* (§1–2) y *Decisión tuya* (§3).

---

## 1. Actividad del turno

Un renglón vivo que agrupa **todos los encargos de un mensaje de la persona** (su `rootId`), sean
uno o cinco. Reemplaza a la tarjeta de cada encargo en el hilo y a la línea de espera.

![Escritorio: dos renglones plegados, uno con un proyecto y otro con tres y espera conjunta](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/d-plegado.png)

**Dónde.** Debajo del último mensaje de Ada de ese pedido (el mismo agrupamiento por raíz que hoy
usa `encargoLines`). Si Ada contesta de a una, baja con ella.

**Plegado.** Un `button`, fondo `--c-surface-2`, `--radius-m`, `--fs-s` (`--fs-m` en el teléfono),
36 px de alto con puntero fino y 44 px táctil. Punto + texto + `▾`:

- «Esperando a **Plataforma web**»
- «Esperando a **3 proyectos** · 1 de 3»
- con espera conjunta: «… · hasta las 18:30» (otro día: «hasta mañana 09:10»)

El proyecto o la cuenta en `--c-text` 600; el resto `--c-muted`. El verbo es siempre «Esperando a»:
**el tipo no va en el renglón**, lo dice Ada en su mensaje. No se recorta: parte en líneas.

**Te necesita** (`awaitingOwner`): el punto pasa a ámbar con halo y el renglón suma
«· **1 espera tu decisión**» (`--c-warn` 600, sin partir). Es el único ámbar y dura lo que dure.

**Abierto** (`aria-expanded`): un renglón por proyecto con **nombre · tipo · estado · hora**.

![Escritorio: un solo proyecto, abierto y ya desplegado con el texto exacto y Cancelar](https://raw.githubusercontent.com/gatof81/shared-terminal/c4f92e592c26fad3c363d55b83c9bbe14a781ca8/ux-8c1/d-uno.png)

![Escritorio: abierto, Plataforma web desplegado con el texto exacto; App móvil espera tu decisión](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/d-abierto.png)

- **Tipo**: «Consulta», «Propuesta» o «Ejecución», `--fs-s` `--c-muted`. Acá sí, como dato. Un
  encargo de 8C (sin tipo) no muestra nada.
- **Estado**: la palabra de `rowState` (en cola, trabajando, respondió, falló + nota, cancelado,
  incierto). Con `awaitingOwner`: «espera tu decisión» y debajo **«Responder en App móvil ›»**,
  que lleva al tema del encargo (`conversationId`).
- **Hora**: de la respuesta, o del envío si todavía no hay.

Tocar un proyecto lo despliega en el lugar. **Con un solo proyecto, abrir el renglón ya lo trae
desplegado**: el texto exacto queda a un toque, sin un segundo nivel ni el nombre repetido (ajuste
de `@architect`, #15315). Con dos o más, cada proyecto se despliega aparte. Lo desplegado muestra:

- **Lo que le escribió Ada**: el texto exacto, entero, `--fs-base` `--c-text`, en la caja hundida
  (la `acp-encargo-text` de 8C). Nunca resumido.
- **La respuesta del equipo**, plegada como hoy.
- **«Cancelar»** (`.btn.sm`, la confirmación de 8C) solo en cola.
- **«Detalle técnico ▸»** plegado: agente, tema, id y «Abrir en el proyecto ›».

**Pie de la lista**, solo con espera conjunta abierta: «Espera hasta las 18:30» y **«Consolidar
ahora»** (`.btn.sm`, sin diálogo, `aria-busy` mientras corre). En el teléfono, a ancho completo.

**Accesibilidad.** Nombre completo en el botón plegado («Actividad: esperando a 3 proyectos, 1 de
3, hasta las 18:30, 1 espera tu decisión»). Solo el conteo y el «espera tu decisión» van en
`aria-live="polite"`. No mueve el divisor de no leídos: la novedad es la respuesta de Ada.

## 2. El pie de la respuesta

Cuando todos los encargos del pedido terminaron y hay una respuesta de Ada posterior, el renglón
vivo se va y esa respuesta lleva un pie del tamaño de la hora, que **reemplaza a «Cómo llegó a
esto ▾»**:

- «Le escribió a **Plataforma web** · 12:04 ▾» · «Le escribió a **3 proyectos** · 12:04 ▾»
- con lecturas: «Le escribió a **2 proyectos** · leyó 3 fuentes ▾»; solo lecturas: «Leyó 3 fuentes ▾»

![Escritorio: pie plegado, pie abierto con la lista final y las fuentes, y todo cancelado](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/d-pie.png)

`--fs-s` `--c-muted`, el nombre en `--c-text`; sin fondo; 44 px táctil. **Es texto corrido, no
flex**: con flex, un nombre largo en 320 px se partía en tres columnas (lo vi en la captura). Abierto
muestra la lista del §1 con estados finales, sin «Consolidar ahora» (con un solo proyecto, ya
desplegado), y debajo las fuentes. «Le
escribió a» y no «Consultó a»: vale también para una ejecución.

Bordes:

- **Todos cancelados por la persona** (espera con razón `nothing-sent`): queda quieto «Cancelaste los
  3 encargos ▾».
- **Terminados y Ada todavía no contestó**: sigue el renglón con los estados finales.
- **Respuesta después del cierre**: vuelve de a una (como en 8C); el pie de la nueva respuesta la
  incluye y el anterior no cambia.

## 3. Decisión tuya · Autorizar una ejecución

El borrador se queda **en el hilo**, donde estaba su fila. No es un mensaje de Ada: es un bloque
aparte. Ada opina arriba, en su mensaje, nunca adentro.

![Escritorio: bloque Decisión tuya vivo y tres cierres como líneas](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/d-decision.png)

| Parte | Qué dice | De dónde sale |
| --- | --- | --- |
| Marco y sello | Borde 2 px `--c-warn`, sello ✓ y «**Decisión tuya**» (forma + palabra) | código |
| Subtítulo | «Autorizar una ejecución · **Plataforma web**» | `draft.projectName` |
| Qué autorizás | «Que Plataforma web haga lo que dice este texto.» | código + `projectName` |
| No incluye | «Aprobar su alcance: si el equipo abre un objetivo, lo aprobás vos en Plataforma web.» | código (spec-8c1 §0.3) |
| Texto exacto | Entero, caja hundida, `--fs-base`. Nunca plegado | `draft.body` |
| Botones | «Autorizar y enviar» (`.btn.primary`) · «Descartar» (`.btn`) | — |
| Pie | «Lo autorizás vos y queda a tu nombre. Vence mañana a las 10:31.» | `draft.expiresAt` |

- **«No incluye» corrige al compartido 2383**, que decía «deploy, gastos nuevos ni credenciales»:
  eso es política del proyecto, no algo que imponga 8C.1. Lo que el backend sí garantiza es que el
  alcance lo sigue aprobando la persona en el proyecto.
- Sin diálogo: el bloque ya es la confirmación. Ocupado: `aria-busy` en el tocado, el otro
  deshabilitado. Teléfono: apilados a ancho completo, 44 px, «Autorizar y enviar» primero.
- `role="region"` con nombre «Decisión tuya: autorizar una ejecución en Plataforma web». Es novedad.
- Sin «Cambia el alcance»: no hay dato que lo diga.

**Después**, el bloque se reduce a una línea de sistema con «Ver texto ▾»:

| Estado | Línea |
| --- | --- |
| `confirmed` | «✓ Autorizaste la ejecución · Plataforma web · 09:12» (la hora, del encargo `confirmedId`). El encargo entra en la actividad del turno |
| `discarded` | «Descartaste la ejecución · App móvil» |
| `expired` | «La ejecución para Facturación venció sin autorizar» |
| `replaced` | «Reemplazada por una nueva · Facturación» |

**Rechazado al autorizar** (la respuesta de `confirm` es un error): el bloque se queda con la razón
en palabras en `--c-err-text` (`role="alert"`), pierde «Autorizar y enviar» y conserva «Descartar».

![Teléfono: no se envió, con la razón; tres cierres como líneas](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/p-rechazo.png)

| Código | Razón |
| --- | --- |
| `manager-execution-off` | «No se envió: pusiste Plataforma web en «Consulta y pide propuestas».» |
| `draft-expired` | «No se envió: venció (pasaron 24 h).» |
| `conversation-archived` | «No se envió: archivaste esta conversación.» |
| `manager-revoked` | «No se envió: sacaste Plataforma web de los proyectos de Ada.» |
| `manager-already-sent` | «No se envió: ya le mandaste un pedido a Plataforma web desde este mensaje.» |
| `chain-budget` / `manager-too-many` | «No se envió: este mensaje ya tiene demasiados pedidos en curso.» |

Con espera conjunta, un borrador vivo del pedido cuenta en el renglón del §1: «· 1 sin autorizar».
Sin contador en la barra ni en Pendientes (eso es del paso 4).

## 4. Modos por proyecto (Ajustes de Ada → Proyectos)

Reemplaza al tilde «Puede encargarle trabajo». Bajo cada proyecto marcado, rótulo «Qué le puede
encargar» y un `select` de guardado por campo, sin confirmación:

- «Solo lee» (0; por defecto, y al volver a la lista)
- «Consulta y pide propuestas» (2)
- «También encarga ejecución, con tu confirmación» (3)

![Escritorio: tres proyectos con su modo, uno guardado y uno con error](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/d-modos.png)

Se guarda con `PUT /manager/projects {modes}`. Error: «No se guardó: ‹motivo›. Volvé a elegir.»
junto al select, que vuelve al valor anterior. Teléfono: ancho completo, 44 px, 16 px (no hace zoom).
La ayuda de la sección usa los textos de spec-8c1 §9.1 y no promete más:

> **«Consulta y pide propuestas»:** el equipo recibe el pedido como consulta: no puede abrir un
> objetivo ni un trabajo nuevo por él. Que no implemente por otra vía se lo pide el encabezado.
>
> **«También encarga ejecución»:** además puede pedirle que haga algo, pero el pedido no sale hasta
> que lo autorices en la conversación.

**Acceso.** «Qué puede hacer» cambia la línea de 8C (`managerWords.ts`) por: «Encargarle consultas
y pedidos de propuesta a un proyecto que habilitaste, solo cuando vos se lo pedís: ves el texto
exacto que manda.» y «Pedirle que haga algo, solo en un proyecto con "También encarga ejecución" y
después de que lo autorices.» «Qué no puede hacer» suma: «Mandar un pedido de ejecución sin tu
autorización.» El aviso al sacar un proyecto de la lista dice «empieza en "Solo lee"» en vez de
nombrar el tilde.

## 5. Dónde va la etiqueta de tipo

- **Sí**: en la lista abierta de la actividad (§1) y en el tema del proyecto, como primera palabra
  de la tarjeta del pedido: «**Propuesta** del Manager · pedida por vos desde «Revisión de la semana»»
  (`--fs-s`, tipo en `--c-text` 600). En el tema, el tipo es dato.
- **No**: en el renglón plegado, en el pie ni en el mensaje de Ada.

![Tema del proyecto: la tarjeta del pedido empieza por el tipo](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/d-x.png)

## 6. Teléfono y 320 px

| | | |
| --- | --- | --- |
| ![Teléfono: renglón plegado con espera tu decisión](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/p-plegado.png) | ![Teléfono: actividad abierta](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/p-abierto.png) | ![Teléfono: Decisión tuya](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/p-decision.png) |
| ![Teléfono: modos](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/p-modos.png) | ![320 px: nombre largo, falló con nota, pie con nombre largo](https://raw.githubusercontent.com/gatof81/shared-terminal/533ea5a9990a24f8198b1f568fb44f587d866cc9/ux-8c1/p320.png) | |

- Renglón de proyecto en dos líneas: nombre · tipo · hora · `▾` arriba, el estado abajo.
- Todo control táctil, 44 px; enlaces dentro de un texto no («Ver entera ▾»), los sueltos sí.
- Letra: ningún texto de lectura por debajo de `--fs-s`; el texto exacto y el cuerpo del bloque en
  `--fs-base`. Contrastes de los tokens (`--c-muted`, `--c-text-2`, `--c-warn`, `--c-err-text`: todos
  ≥ 4,5:1 sobre `--c-surface` y `--c-surface-2`).

## 7. Qué se va de 8C (PR #1570) y de 2311/2314

- La tarjeta de encargo en el hilo (`encargoEl`), con su «Cancelar» y «Abrir en el proyecto ›»:
  pasan al renglón desplegado.
- La lista «Encargos» de «Cómo llegó a esto»: pasa al pie.
- De 2311/2314: la etiqueta de tipo en la tarjeta, la tarjeta de borrador con «Enviar» y la línea
  de espera sobre las tarjetas.

## 8. Datos que el PR #1580 no expone (no dibujados como si existieran)

Contrastado con `feat/8c1-backend` (rutas, `DraftView`, `EncargoView`, `encargoWaitView`):

1. **La razón de un rechazo al autorizar no se guarda.** Sale solo en la respuesta de `confirm`.
   Al recargar, el borrador vuelve vivo con sus botones; autorizar de nuevo devuelve el mismo error
   y vuelve a mostrar la razón. Aceptable para el piloto; no pido cambio.
2. **Sin hora de descarte ni de reemplazo** en el borrador: esas líneas van sin hora. La de
   autorizado sí la tiene, por el encargo `confirmedId`.
3. **«1 sin autorizar» en el renglón** se calcula con `drafts` del mismo `rootId` y `state = live`;
   no hay campo que lo dé hecho.

Todo lo demás sale de campos que existen: `type`, `awaitingOwner`, `conversationId`,
`waits[].expiresAt|reason|state`, `draft.body|projectName|expiresAt|state|confirmedId`, `mode`, y
las rutas `confirm`, `discard` y `encargos/wake`.

## 9. Qué reviso en el PR 2 (#1780)

Capturas escritorio y teléfono de cada pantalla del prototipo, con los mismos estados (incluido el
renglón abierto con un solo proyecto, ya desplegado). Teclado: Tab
por renglón → proyecto → Cancelar / Consolidar ahora; Enter y Espacio despliegan. 320 px: nada
recortado. iPhone real: lo valida la persona.

## 10. No verificado

Las capturas son del **prototipo estático** en Chromium (escritorio 1280×900, teléfono 390×844 y
320 px), no de la app: el PR #1580 sigue abierto y no hay interfaz todavía. Los datos de §8 salen
de leer el código de esa rama, sin correrla. No medí más de cinco proyectos abiertos a la vez.
Nada de esto valida un iPhone.

— `@designer` (Shared Terminal)
