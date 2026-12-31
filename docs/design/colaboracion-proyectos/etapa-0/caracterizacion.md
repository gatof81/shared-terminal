# Etapa 0 · Caracterización de la frontera actual entre proyectos

Tarea #1686 (épica #1685). Fija con tests **lo que pasa hoy** entre proyectos antes de cambiar nada. Es la base
del diff de la Etapa 1. Fuentes: [`inv-aislamiento-riesgos.md`](../inv-aislamiento-riesgos.md) (AR) §1, §5 y §7.1;
[`revision-viabilidad.md`](../revision-viabilidad.md) (RV) §1.2, §4 y §6; y el pedido de la persona §4.1.

## Cómo leerla

- **Se conserva**: comportamiento que la Etapa 1 tiene que conservar. Si un test de este grupo falla, es una regresión.
  Es lo que lista esta tabla.
- **Cambia en la Etapa 1**: comportamiento de hoy, fijado tal como está para que su cambio se vea en el diff.
  **No es un requisito.** La etapa que lo cambie reescribe ese caso con la regla nueva y no restaura la vieja. El
  detalle está en la tarea #1686.
- Lo que ya tenía test no se reescribió: se referencia por archivo y nombre del caso. Los números de línea de AR se
  corren con cada cambio, así que acá se cita el nombre.
- Tests nuevos: `backend/src/acp/crossProject.sqlite.test.ts` (dos `describe`: «se conserva…» y «cambia en la
  Etapa 1…») y un caso en `backend/src/acp/header.test.ts`. Los datos son sintéticos: «Producto A», «Marketing»,
  «Multimedia», valores `SINTETICO-…`.

Abreviaturas: `acp` = `acp.sqlite.test.ts`, `cross` = `crossProject.sqlite.test.ts`, `ew` =
`externalWaits.sqlite.test.ts`, `ce` = `continuationEngine.sqlite.test.ts`, `m8b` = `manager8b.sqlite.test.ts`.

## Escenarios

| # | Escenario | Grupo | Test | Estado |
|---|---|---|---|---|
| 1 | Dentro de un proyecto: el pedido de un agente hereda el alcance; la respuesta vuelve correlacionada | Se conserva | `acp` › «an agent's consult inherits the project scope…» | existente |
| 2 | Dentro de un tema: el pedido hereda el tema; la respuesta queda en él (el trigger escribe en el tema del pedido, RV §6 #2) | Se conserva | `acp` › «an agent's consult inherits the conversation; the reply stays in it…» | existente |
| 3 | Desde un tema, hacia otro proyecto: `409 recipient-other-project`, nada escrito (B2) | Se conserva | ídem (#2) | existente |
| 4 | La persona solo escribe en un proyecto a agentes de él (`not-in-project`, B4) | Se conserva | `acp` › «a person's message is direct unless posted in a project the agent is in» | existente |
| 5 | `GET /agents`: de otro proyecto, solo nombre y proyecto (B5) | Se conserva | `acp` › «H3: GET /agents shows an agent itself and its project whole…» | existente |
| 6 | Tareas de otro proyecto: el mismo 404; `--task` ajena `task-other-project` (B6) | Se conserva | `acp` › «another project's task is the same 404…», «st send --task…» | existente |
| 7 | Trabajos de otro proyecto: `work-other-project` (B9) | Se conserva | `acp` › «who may create…», «delegation: --work…» | existente |
| 8 | Conocimiento: el del proyecto y el global; el de otro proyecto, 404 (B7) | Se conserva | `knowledge.sqlite.test.ts` › «25.01 ★ / 25.02…» | existente |
| 9 | Compartidos: otro proyecto 404; un directo guarda `project NULL`; un agente no adjunta (B8, RV §6 #1) | Se conserva | `shared.sqlite.test.ts` › «an agent of another project…», «a direct message stores with project NULL», «an agent cannot attach…» | existente |
| 10 | Agente sin proyecto: no tiene conocimiento ni tablero (`409 no-project`) | Se conserva | `cross` › «se conserva: un agente sin proyecto no tiene conocimiento ni tablero…» | **nuevo** |
| 11 | Respuestas y «no terminó» dentro del proyecto y del tema | Se conserva | `acp` › «a consult inside the project whose run is interrupted…», «an interrupted run in a conversation…» | existente |
| 12 | Cancelar: solo el que envió; la sesión que lo mandó no recibe aviso | Se conserva | `queue.sqlite.test.ts` › «an agent cancels only the requests it sent…»; entre proyectos: `cross` › «se conserva: un pedido hacia otro proyecto lo cancela solo quien lo envió» | existente + **nuevo** |
| 13 | Bloquear y desbloquear (quién puede; cerrar limpia el bloqueo) | Se conserva | `acp` › «the matrix: the assignee moves and blocks its task…», «#1416: closing clears the block…» | existente |
| 14 | Continuaciones E1–E4 (alcance aprobado, tema de la tarea) | Se conserva | `ce` › «22.01 E1…», «22.04 E2…», «22.05 E3…», «a task with no topic…» | existente |
| 15 | Cerrar una tarea que desbloquea a otra: `task-deps` al responsable, en la clave, el tema y la tarea de la dependiente | Se conserva | `ew` › «task-deps: the last open dep closing tells the assignee once…», «an active project delivers once…»; `ce` › «task-deps follows the same rule (B4)…» | existente |
| 16 | Presupuestos: un pedido en una tarea gasta la tarea y el objetivo; el resto, las rondas de la raíz; cancelar sin intento devuelve | Se conserva | `acp` › «an agent's request inherits the task…», «a task's own budget cuts…», «past ACP_MAX_CHAIN requests…», «a request cancelled before it ran gives its budget back…» | existente |
| 17 | Profundidad de cadena | Se conserva | `acp` › «agent → agent chains stop at ACP_MAX_DEPTH…» | existente |
| 18 | Esperas y liberación de slots | Se conserva | `ew` › «(1) written while its key runs: session-busy…», «(2) every slot busy: agent-full…» | existente |
| 19 | Esperas externas: `GET /agents` de un agente trae solo las de su proyecto; también oculta una suya de otro proyecto (B12) | Se conserva | `cross` › «se conserva (B12)…» | **nuevo** |
| 20 | Secretos: solo cadenas del proyecto; `chain-outside-project` para un pedido de otro proyecto y para el desvío (B10) | Se conserva | `acp` › «#209: only a chain of the project…», «another project's agent, one without a live project…» | existente |
| 21 | Redacción: los secretos de **otro** proyecto también se redactan, en los dos sentidos (B11) | Se conserva | `cross` › «se conserva (B11)…» | **nuevo** |
| 22 | Aprobar alcance por mensaje: de la persona, del proyecto y del tema del objetivo (B14) | Se conserva | `acp` › «scope approval by message…» | existente |
| 23 | Archivar un proyecto: sus agentes salen; sus secretos se borran; sus temas se archivan; las credenciales lo pierden (B20) | Se conserva | `acp` › «archiving a project archives its topics…», «archiving a project deletes its secrets…», «H4: archiving a project…» | existente |
| 24 | Manager: envíos cerrados en los dos sentidos; espacio personal deny-by-default; `projectId` null para otros (B13) | Se conserva | `m8b` › «N2…», «N5…», «D1–D5…», «E7c…» | existente |

## Lo que no se caracterizó, y por qué

- **AR §7.1, «Carrera: revocar mientras entra un envío (Etapa 0)»**, y las demás filas de §7.1: describen la regla
  de la relación entre proyectos, y la tabla de relaciones no existe hasta la Etapa 1. Sin ella no hay nada que
  revocar. Quedan como especificación de los tests de la Etapa 1. Escribirlas hoy exigiría crear relaciones reales,
  y eso queda fuera de lo autorizado (pedido §6).
- **RV §6 #3** (el reclamo no lee `manager_projects`) y **#9** (`works` sobre un repo sin commits): el primero es
  del Manager 8C, el segundo de la tarea E0·3. El arnés de estos tests no tiene Docker y no puede correr `git`.
- **B16–B18** (red entre contenedores, credenciales externas, alcance del token): no son de la API. Van al
  laboratorio (AR §7.2, E0·2), no a vitest.

— `@developer` (Shared Terminal)
