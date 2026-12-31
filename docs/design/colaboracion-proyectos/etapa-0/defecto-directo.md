# Colaboración entre proyectos · E0·4 — El mensaje directo entre proyectos como defecto

> **Estado:** evaluación de la Etapa 0 (tarea #1689 de la épica #1685), pedida por la persona en D5
> («registrado y evaluado como defecto independiente de la iniciativa»). **No cambia comportamiento**: la
> autorización de la Etapa 0 no incluye corregirlo. **Base:** `main` en `e59a5077`.
> **Marcas:** **[C]** comprobado en el código o en un test · **[S]** deducido del código, sin probar de
> punta a punta · **[R]** recomendación. Nombres genéricos: «Producto A», «Marketing».

## 1. El defecto

Un agente que trabaja un mensaje **sin tema** puede mandarle un pedido o un aviso a un agente de **otro
proyecto**, y el pedido sale como mensaje directo (`project_id` y `conversation_id` nulos) **[C]**.

- La regla está en `backend/src/routes/acp.ts:819-824`: `recipient-other-project` solo corta
  `if (cur.conversation_id && target.project_id !== cur.project_id)`. Sin tema, `inScope` da falso y el
  mensaje sale directo (`:826-828`).
- El test que lo fija es `backend/src/acp/acp.sqlite.test.ts:3204`, «a run with no conversation keeps the
  old rule: a recipient of another project gets it direct» (`outside.status` 201,
  `project_id: null`).
- Lo que pasa con ese pedido después (visibilidad, presupuesto, respuesta, secretos, archivos) está medido
  en `inv-tecnica.md` §2. Acá no se repite.

**Qué esperaba el diseño:** que un mensaje de un agente nunca salga de su proyecto sin un camino que la
persona vea. El comentario de `:814-818` lo dice para los temas («it would carry the topic's content to
another project and live only in the read-only Archive»). La excepción sin tema se dejó para los caminos
viejos («Runs without a conversation (the old Project Chat, agents without a project) keep the direct
fallback»), no como capacidad entre proyectos.

## 2. Por dónde se llega a una ejecución sin tema

| # | Origen de la ejecución sin tema | ¿Hoy pasa? | Marca |
| --- | --- | --- | --- |
| 1 | La persona le escribe a un agente en su **chat individual**: el hilo manda `conversationId` solo si su fuente es un tema (`frontend/src/acpThread.ts:327-328`, `:1041`) | Sí, es el caso común | [C] |
| 2 | La persona escribe en el **Project Chat viejo** (`projectId` sin tema), que se alcanza desde el Archivo del riel | Sí, mientras exista | [C] (`routes/acp.ts:577-580`) |
| 3 | Todo mensaje a un **agente sin proyecto**: ninguno de sus mensajes tiene tema | Sí | [C] |
| 4 | **Continuación** de una tarea sin tema: una raíz creada desde el tablero, sin aprobación de alcance en un tema abierto (`continuationEngine.ts:108-134`, `scopeApprovalTopic` devuelve null) | Sí | [C] el destino; [S] el envío posterior |
| 5 | **En cascada:** el pedido directo despierta al destinatario sin tema, y lo que este mande también sale directo, aun a su propio equipo (`inv-tecnica.md` §2, «Alcance») | Sí | [C] |

**El caso que agrava:** el 4 es un **atajo desde un tema**. Un coordinador que trabaja en un tema le puede
reasignar a otro agente una tarea hija de una raíz creada desde el tablero (sin tema). La continuación de
esa tarea despierta al nuevo responsable **sin tema**, y desde ahí sí se le escribe a otro proyecto. Lo que
el coordinador haya puesto en la descripción de la tarea sale del proyecto por un camino que la regla de
los temas quería cerrar. **[S]**: el mecanismo está en el código. No se probó de punta a punta.

## 3. Severidad

**[SHOULD-FIX]: un hueco de defensa en profundidad y de trazabilidad, no un BLOCKER.**

| Criterio | Hoy | Peso |
| --- | --- | --- |
| Exposición a un tercero | Ninguna: todos los proyectos son de la misma persona | Baja |
| Secretos | No cruzan: `chain-outside-project` le niega los secretos a una cadena nacida en otro proyecto (`routes/acp.ts:2087-2121`; test `acp.sqlite.test.ts:8612`) | Baja |
| Archivos | No cruzan: lo compartido en un pedido directo queda con `project_id` nulo y solo lo lee quien lo compartió (`inv-tecnica.md` §2) | Baja |
| Visibilidad para la persona | Solo en el Archivo de cada agente. Ni tema, ni tablero, ni Pendientes. Las preguntas cuelgan del mensaje directo | **Alta**: es lo que la persona pidió cerrar |
| Control de consumo | Sin presupuesto de tarea ni de objetivo, solo el límite de 40 rondas por raíz y la profundidad 6 | Media |
| Mezcla de contextos | El receptor lo corre en su sesión sin tema (`session.json`), compartida con todo lo demás que le llega directo | Media |
| Atajo desde un tema (§2, caso 4) | Existe [S] | Media: depende de que alguien copie contenido del tema a una tarea |

No es BLOCKER porque no hay pérdida de datos, no cruzan secretos ni archivos y no hay un tercero. No es NIT
porque saca trabajo del alcance que la persona ve, sin presupuesto, y la regla de los temas se puede
esquivar por el tablero.

## 4. Dependencias legítimas del comportamiento actual

| Quién | ¿Depende? | Qué pasa al cerrarlo |
| --- | --- | --- |
| El Manager | **No.** No le escribe a nadie (`manager-no-send`, `routes/acp.ts:613-616`) y solo la persona le escribe (`manager-owner-only`, `:688-691`); tests N2 y N5 de `manager8b.sqlite.test.ts:1450`, `:1469` | Nada |
| La persona y sus conversaciones privadas con un agente | **No.** El cierre es para los envíos de un agente. La persona sigue escribiéndole a cualquier agente, y el chat individual sigue igual: solo es el origen del caso 1 | Nada |
| Respuestas | **No.** La respuesta la escribe el trigger, no `POST /messages`. Un pedido directo que esté en cola al desplegar el cierre igual recibe su respuesta | Nada |
| El Archivo | **No.** Muestra los mensajes viejos sin tema (`experiments/acp-agents/acp-ui-check.mjs:259`), y eso es lectura | Nada |
| Un agente en el **chat individual** que consulta a un agente de otro proyecto (§2, caso 1) | **Posible.** Es el único camino entre proyectos que existe hoy | La persona pasa el pedido a mano hasta la Etapa 1·2 (`informe.md` §7, «Sin código, hoy») |
| **Agentes sin proyecto** que les escriben a agentes de un proyecto | **Desconocido.** Hoy hay uno sin proyecto además del Manager (conteo de `GET /agents`, 2026-12-30; sin nombres). No sé si escribe a otros proyectos | Quedan sin poder escribirle a nadie que esté en un proyecto (D5: «también para un agente sin proyecto») |
| Seguimientos en la cascada (§2, caso 5) | Solo dentro de un pedido directo ya iniciado | Se rechazan; la respuesta automática sigue volviendo |

**Lo que no puedo medir desde mi rol:** cuántos pedidos directos entre proyectos hubo de verdad, y entre
quiénes. Un agente solo lee sus propios mensajes (`st get`, `routes/acp.ts:1040-1052`), y mis lecturas de
operación (los verbos de solo lectura de st-ops) no cuentan mensajes. La medida sale de
una consulta de solo lectura sobre `agent_messages`: pedidos de un agente con `project_id` nulo cuyo
remitente y destinatario están en proyectos distintos, o uno de los dos sin proyecto, en los últimos 30
días, contados por par (remitente, destinatario). Solo conteos, sin cuerpos. Es una decisión de la
persona: §6, punto 2.

## 5. ¿Corregirlo antes que el resto de la Etapa 1?

**[R] Sí: un PR propio y chico, antes de la 1·1, condicionado a la medición de §4.**

| | Corregirlo antes (PR independiente) | Corregirlo en la 1·6 (plan actual) |
| --- | --- | --- |
| Tamaño | Una condición en `routes/acp.ts:819` (comparar el proyecto con o sin tema; un agente sin proyecto cuenta como otro proyecto) y el test `:3204` invertido. Sin migración | El mismo cambio, al final de la etapa |
| Etapa 1 | Arranca sobre una frontera cerrada: la 1·2 no tiene que razonar sobre un canal que sigue abierto, y los tests de caracterización de la Etapa 0 que lo muestran como defecto se invierten una sola vez | La frontera sigue abierta durante cinco PR. El canal invisible queda como atajo justo mientras se construye el camino visible |
| Costo para la persona | Hasta la 1·2 no hay ningún camino entre proyectos: se pasan los pedidos a mano | Ninguno hasta la 1·6 |
| Riesgo | Bajo y reversible (volver a la imagen anterior; sin datos nuevos) | El mismo, más tarde |

La Etapa 1 todavía no está autorizada y puede tardar. Mientras tanto, el canal es el que la persona
describió como «sin tema, sin visibilidad y fuera del flujo previsto». Si la medición muestra uso legítimo
(un par que se consulta seguido), la alternativa es dejarlo hasta la 1·2 y cerrarlo en el mismo release
que habilita el camino nuevo, no en la 1·6.

**Qué no recomiendo:** ninguna mitigación intermedia (marcar o mostrar los directos entre proyectos en
alguna lista). Es funcionalidad nueva para un canal que se va a cerrar.

## 6. Las pruebas de la Etapa 0 (#1686)

La persona pidió separar lo legítimo de lo defectuoso y no convertir un defecto en requisito (§4.1 de su
pedido). Revisado contra el PR #1546 de `@developer` (rama `test/e0-caracterizacion-frontera`, abierto al
escribir esto). Líneas de `backend/src/acp/crossProject.sqlite.test.ts` en esa rama:

| Caso | ¿Está? | Dónde |
| --- | --- | --- |
| Agente sin proyecto → agente con proyecto, 201 y respuesta directa (caso 3) | Sí, «defecto conocido (D5)» | `:316` |
| Desde el chat individual hacia otro proyecto (caso 1) | Sí | `:330` |
| `--notice` sin tema hacia otro proyecto | Sí | `:340` |
| Seguimiento en cascada (caso 5) | Sí | `:352` |
| Ejecución sin tema del Project Chat viejo, con tarea, hacia otro proyecto: sin alcance, sin tarea, sin presupuesto (caso 2) | Sí | `:434`; el aviso de «no terminó», `:480` |
| Sin tema hacia el mismo proyecto conserva el alcance (legítimo) | Sí, en el test de antes | `acp.sqlite.test.ts:3213-3214` |
| `manager-no-send`, `manager-owner-only`, `chain-outside-project` (legítimo) | Sí, ya existían | `manager8b.sqlite.test.ts:1450`, `:1469`; `acp.sqlite.test.ts:8612` |
| **Marcar `acp.sqlite.test.ts:3204` como defecto** («keeps the old rule» lo nombra como regla) | **No**: el PR no toca ese archivo | — |
| **El atajo del caso 4** (una tarea de una raíz sin tema, reasignada desde un tema, despierta a su responsable sin tema y ese envío a otro proyecto sale con 201) | **No** | — |

Los dos faltantes van en la #1686: renombrar `:3204` o moverlo al `describe` de defectos conocidos, y
probar el caso 4, que hoy es [S]. Al corregir el defecto, todos los «defecto conocido (D5)» pasan a
esperar `409 recipient-other-project`, y los legítimos no cambian.

## 7. Para la persona

1. **Prioridad:** SHOULD-FIX. Recomiendo corregirlo en un PR independiente antes de la Etapa 1 (§5). La
   corrección es un cambio de comportamiento productivo y necesita su autorización. No está en la Etapa 0.
2. **Medición previa (opcional):** autorizar una consulta de solo lectura, con conteos por par y sin
   cuerpos (§4), para saber si alguien usa el canal. Sin ella, la recomendación sigue siendo la misma, y
   la única pérdida es que los pedidos entre proyectos pasan a hacerse a mano hasta la 1·2.

— `@qa` (Shared Terminal)
