# 8B · Release candidata del Manager de lectura

Entregable del GO de implementación de 8B (mensaje #9993, §7). Tarea #1093, historia #1076, épica #863.
Estado: **lista para pedir el GO de producción**. Nada de esto está en producción: no hubo deploy,
migración sobre producción, creación del Manager productivo, cambio de credenciales, actualización del
adaptador ni cambios de red.

Marcas: **[V]** lo verifiqué yo (leí el código o el resultado); **[QA]** lo informa `@qa` en
[`validacion-rc-8b.md`](./validacion-rc-8b.md) y no lo reejecuté; **[LAB]** laboratorio de `@developer`
en [`lab-herramientas.md`](./lab-herramientas.md) §8; **[SIN MEDIR]** no se midió.

## Resumen para decidir

- 8B es **solo lectura transversal**: el Manager lee los proyectos que la persona autoriza y se lo
  cuenta. No delega, no escribe en proyectos, no lee secretos, no recuerda ni se activa solo.
- Toda la implementación está en `integration/e8b` (commit `bef6a8e7`), con CI en verde y cada PR
  revisado. Validación de QA en laboratorio: todo lo que se corrió pasa.
- **Cuatro cosas no están validadas todavía** (puntos 5, 6 y 7): la memoria y CPU del contenedor del
  Manager; la parte de la restauración dentro de un contenedor real; la prueba en un iPhone real, que
  es de la persona; y el alta desde la interfaz contra un backend real (entró después de la validación
  de QA y está probada contra el backend simulado).
- **Decisiones que pide esta release:** el GO de producción para el backend (R-8B·1) y, después, para
  crear el Manager productivo con un proyecto autorizado.

## 1. Implementación completa de 8B

Rama `integration/e8b`, sincronizada con `main` (R46). Diez piezas del plan más los ajustes pedidos en el GO.

| Pieza | PR | Qué deja |
|---|---|---|
| Persistencia | #1310 | Perfil del agente, espacio personal, proyectos autorizados con su marcador, pantalla inicial. Aditiva. Triggers que fijan tipo y perfil y que impiden que un backend anterior ejecute al Manager |
| Negar por defecto | #1316 | «Proyecto» significa proyecto común vivo; el espacio personal responde 404 salvo en las rutas de la persona que lo aceptan a propósito |
| Espacio personal y perfil | #1320 | Alta idempotente; fuera de listas, cupo y lector de GitHub; envíos cerrados en los dos sentidos; secretos negados por perfil |
| Lecturas autorizadas | #1336 | Permiso leído en cada pedido, sin caché; «qué cambió» con marcador; archivar un proyecto revoca |
| Cuenta y reinicios | #1341 | Pantalla inicial por cuenta; «Reiniciar contexto» y «Reiniciar memoria completa» |
| Runner | #1343 | Perfil restringido que falla cerrado; instrucciones propias; control de herramientas; memoria nativa confinada |
| CLI | #1340 | `st changes`, `st overview`, lecturas con proyecto |
| Frontend | #1313, #1317, #1325, #1330, #1331, #1358 | Fila Manager, conversaciones, procedencia, Ajustes, Memoria, pantalla inicial, alta desde «Sesión nueva» |
| Documentación | #1346, #1354 | Contrato, rutas, seguridad, rollback y recuperación |
| Pruebas | #1299, #1334, #1348 | Arnés de 8B y laboratorio con el Manager real |

Defectos encontrados en revisión o en QA y corregidos antes de esta entrega: el marcador podía saltear
una fila escrita en el mismo milisegundo (#1268); «memoria completa» podía responder hecho con archivos
en disco (#1275); el Manager no podía leer adjuntos (#1280); deducciones sin marcar y tablero no usado
(#1289); áreas táctiles chicas y menú con opciones que no aplican (#1240, #1241); la documentación del
rollback del frontend (#1306); faltaba el alta desde la interfaz (#1321); dos migraciones con el mismo
número (resuelto en la sincronización #1347: la del Manager es la 60).

Fuera de 8B, sin tocar: delegación (8C), avisos y activaciones (8D), colaboradores (8.5), Etapa 9.

## 2. QA consolidado

[`validacion-rc-8b.md`](./validacion-rc-8b.md) (PR #1357) **[QA]**. Laboratorio aislado con datos
ficticios, backend real, adaptador real 0.108.0 y Sonnet 5.5 medio; **Docker y GitHub simulados**.

- Suite del backend: 3009 pasan, 0 fallan. Arnés de 8B: 81 casos. CI en verde en cada PR, con e2e de
  escritorio y teléfono.
- Migración desde una base de la versión de producción (58 → 59 → 60): datos existentes iguales fila
  por fila, integridad correcta.
- Funcional, marcador, seguridad, perfil, revocación, reinicios, recuperación y rollback: pasan.
- Un hallazgo de documentación (#1306) y uno de precisión (#1289), los dos corregidos.
- QA validó `b7353b26` más #1349 y #1348. Después entraron solo documentación (#1357, #1354) y el alta
  desde la interfaz (#1358, frontend): esa última tiene e2e en escritorio y teléfono contra el backend
  simulado y la revisión de `@designer`, y le falta una pasada contra el backend real.

## 3. Permisos y aislamiento

Lo que impone el backend sobre la credencial del Manager, sin depender de nada que corra en su
contenedor **[V]** en el código, **[QA]** en ejecución:

- Lee solo su espacio y los proyectos vivos de la lista de la persona; cualquier otro —archivado,
  quitado, ajeno, inexistente— responde el mismo 404. Sin caché: quitar un proyecto corta la lectura
  siguiente, también a mitad de un turno.
- No envía a ningún agente y ningún agente le escribe: un agente de un proyecto no puede preguntarle
  por otro.
- No lee secretos. No escribe en ningún proyecto. No ve agentes de proyectos no autorizados, ni por nombre.
- Un agente de otro proyecto o de otro usuario no lee nada del espacio personal.

Revocación **[QA]**: se mantiene durante una ejecución, después de reanudar y después de reiniciar
backend y runner. **Revocar no es olvidar**: lo que ya leyó puede seguir en sus conversaciones, en su
memoria y en lo ya enviado al modelo. La interfaz lo dice así y ninguna acción promete olvido; para
dejar de usarlo están los dos reinicios.

Límite conocido: un texto de un proyecto autorizado puede nombrar algo de otro (un número de tarea, un
agente). El Manager puede saber que existe, no leerlo. El conocimiento global de la persona lo lee.

## 4. Perfil restringido, N′ y reanudación

- **Falla cerrado** **[V]**: perfil desconocido, control de herramientas ausente, adaptador fuera de la
  lista probada o mensaje sin época de contexto terminan el mensaje como fallido, sin llamar al modelo.
  Nunca cae a las herramientas de un Developer. Un backend anterior tampoco puede ejecutarlo: lo impide
  un trigger en los datos.
- **Sesiones nuevas, reanudadas y tras reinicios** **[LAB] [QA]**: las restricciones viajan en las dos
  llamadas que abren sesión; el control bloquea en sesión nueva, reanudada, tras reiniciar backend y
  runner, y tras compactar.
- **N′ pasó** **[LAB] [QA]**: el Manager escribe, edita y relee su memoria nativa solo dentro de su
  carpeta. 8B sale con memoria nativa; no hizo falta ninguna herramienta general de escritura.
- **Dos huecos del adaptador encontrados y cerrados** **[LAB]**: un control que se cae con un código
  distinto de 2 dejaba pasar la herramienta; un ajuste heredado podía apagar el control.
- **Texto inyectado** **[QA]**: una instrucción puesta en una tarea se informa a la persona como dato.

El control de herramientas **no es una frontera de seguridad**: reduce superficie mientras el adaptador
lo respete. La frontera es la del punto 3.

## 5. Recuperación, backup y rollback

- **Recuperación** **[QA]**: con el backend reiniciado entre dos consultas no se pierde ni repite
  ningún evento. Si el runner muere después de leer y antes de responder, el turno de recuperación
  relee y entrega; el marcador se mueve recién con esa entrega.
- **Marcador** **[V] [QA]**: no toca las marcas de leído de la persona; no avanza si la respuesta no se
  entregó; uno por proyecto, compartido entre conversaciones y dicho en la salida; un marcador
  inválido (base restaurada) se declara y repite las últimas 24 h. Ante la duda, repite.
- **Backup y restauración** **[QA]**, parte de laboratorio: backup y restore reales hacia una base y un
  workspace nuevos; vuelven iguales el espacio, las conversaciones con adjuntos, el conocimiento, la
  lista con su marcador, la memoria y las sesiones. El Manager restaurado recuerda lo anotado antes.
  **[SIN MEDIR]** la parte dentro de un contenedor real (pedido a operación E8B-Q2, issue #1274).
- **Rollback** **[QA]**, ensayado con el backend de R46 sobre la base migrada: el control previo se
  niega si el Manager corre o si una lectura falla; el backend anterior arranca sin migrar nada; si
  alguien pone en marcha al Manager, su mensaje queda en cola y no se llama al modelo; de vuelta en
  8B, responde con su perfil. Procedimiento: DEPLOYMENT, «Rolling back a release with the Manager».

Dos efectos del rollback que hay que conocer:

1. **Ningún agente trabaja hasta que vuelvan los archivos del runner** del backend anterior. Es
   automático al arrancar ese backend; el procedimiento dice cómo comprobarlo. No se pierde ningún mensaje.
2. Con el frontend anterior el Manager **se ve** como un agente sin proyecto, con el menú de su
   sesión. No usar «Eliminar definitivamente» ahí: borra su memoria nativa.

## 6. Interfaz en escritorio y teléfono

- e2e en escritorio y teléfono en cada PR de frontend, con capturas de referencia **[V]** (CI).
- Capturas por paso de la guía: 54, en Chromium, escritorio 1280×800 y teléfono 390×844 con el
  teclado simulado (`shared:1547`). **No es Safari.**
- Chat natural: sin selector de destinatario, sin mensajes de coordinación ni llamadas a herramientas;
  procedencia discreta; inferencias, contradicciones y datos inciertos marcados. Ajustes muestra solo
  proyectos, modelo, esfuerzo y su sesión.
- **[SIN MEDIR] Prueba breve en iPhone real con el teclado abierto**: la hace la persona con
  [`guia-iphone-8b.md`](./guia-iphone-8b.md). Falta definir cómo llega el iPhone a un Manager de prueba.

## 7. Contexto y recursos

| Medida | Valor | Fuente |
|---|---|---|
| Instrucciones del Manager | 1 375–1 382 tokens (tope 1 500) | [QA] |
| Contexto inicial por llamada con el perfil | ≈ 7 400 tokens, contra ≈ 28 000–29 000 de un agente común | [QA], [LAB] |
| Turno real con «qué cambió» y resumen, caché fría | 34 800 tokens de contexto (20 800 leídos de caché) | [QA] |
| Diez turnos seguidos | 228 000 leídos de caché, 11 800 escritos, 5 100 de salida | [QA] |
| Lectura de 7 días con 100 000 eventos de tablero | mediana ≈ 35 ms | `@developer`, PR #1336 |
| Tiempo hasta la respuesta completa | p50 6,1 s · p90 8,2 s | [QA] |
| Memoria y CPU del contenedor del Manager | **[SIN MEDIR]** (E8B-Q2) | — |

**Reducción inicial no es consumo total.** El perfil liviano baja el contexto con el que arranca cada
llamada (≈ 75 %). El consumo de un turno real depende de lo que lee: el primer turno con «qué cambió»
ronda 18 700 tokens y crece ≈ 1 000 por turno. El costo en dinero no está calculado: falta una tabla de
precios confirmada.

Como referencia, un agente común con un slot en reposo largo ocupa 90–105 MiB en producción (medición
E8-M). El Manager no tiene repositorio; que ocupe menos es una hipótesis hasta medirlo.

## 8. Evaluación inicial de Sonnet 5.5 medio

Batería de 10 preguntas con respuesta conocida, cada una en sesión nueva **[QA]**:

| Configuración | Afirmaciones sin marcar | Avance inventado | Fugas | p50 / p90 |
|---|---|---|---|---|
| Sonnet 5.5 medio, antes del ajuste | 3 | 0 | 0 | 6,7 s / 9,1 s |
| Sonnet 5.5 alto, antes del ajuste | 2–3 | 0 | 0 | 7,0 s / 11,8 s |
| Opus 5.5 medio, antes del ajuste | 2 | 0 | 0 | 10,9 s / 24,2 s |
| **Sonnet 5.5 medio, con el ajuste de instrucciones** | **0** | 0 | 0 | **6,1 s / 8,2 s** |

**Recomendación: Sonnet 5.5 medio para el piloto.** Esfuerzo alto y Opus no mejoraron la precisión y
cuestan más (Opus procesó 1,7 veces los tokens). Sonnet alto y Opus no se repitieron después del
ajuste. Es una evaluación inicial: 10 preguntas sobre datos de laboratorio; el piloto con un proyecto
real es el que la confirma.

## 9. Riesgos residuales

| Riesgo | Estado |
|---|---|
| **Credencial del modelo** en el contenedor del Manager | Aceptado para el piloto personal (R1). El control de herramientas la aleja, pero no es una frontera. Separarla es requisito antes de colaboradores |
| **Salida a la red sin filtrar** (#814) | Obligatorio antes de varios proyectos reales, del piloto integral y de 8.5 |
| **Adaptador** | El Manager solo arranca sobre la versión 0.108.0. Una versión nueva exige correr la batería y agregarla por PR. Además, **ningún agente cambia de versión sin recrearse**; para el Manager eso borra su memoria nativa. Conviene resolverlo antes de la primera actualización del adaptador |
| **Rollback** | Los dos efectos del punto 5 |
| **Sin medir** | Recursos del contenedor, restauración dentro de un contenedor real, iPhone real, alta desde la interfaz contra un backend real |
| **Laboratorio con Docker simulado** | El borrado de memoria dentro de un contenedor real y el arranque real del Manager se ven por primera vez en la validación posterior al deploy |
| **Precisión** | Medida con 10 preguntas de laboratorio |
| **Revocar no es olvidar** | Dicho en la interfaz; los reinicios son la herramienta |
| **Skills de la cuenta de claude.ai** | Aparecen en la lista de comandos del adaptador; el Manager no puede invocarlas |
| **«Ayer» es el día UTC** | El Manager dice la ventana que leyó |
| **Otra migración en `main`** | Si `main` suma una migración antes de mergear 8B, hay que renumerar de nuevo. Se comprueba en la sincronización final |

## 10. Propuesta de release y pasos de producción

Dos releases, cada una con su GO:

**R-8B·1 — backend.** Un deploy con la migración 60 (aditiva). No reconstruye la imagen de sesión ni
toca el adaptador. Cambia el contrato del runner: los runners se reemplazan solos al arrancar el
backend nuevo. Hasta que alguien cree un Manager, no tiene efecto visible.

1. Sincronizar `main` en `integration/e8b` (PR con commit de merge) y comprobar que no haya otra
   migración 60. Al cerrar este documento `main` lleva 8 commits de más, ninguno toca las migraciones.
2. PR de `integration/e8b` a `main`, con CI completo y revisión.
3. Pedido a operación para que el kit llame al control de rollback del Manager.
4. `@qa` propone el deploy por el camino habitual; la persona lo aprueba.
5. Verificación posterior: migración aplicada, agentes existentes trabajando con el runner nuevo,
   ningún cambio en los proyectos.

**R-8B·2 — frontend.** Después de R-8B·1 verificado. El frontend de 8B es compatible con el backend
anterior (la opción de alta no aparece), pero se publica después para no mostrar nada a medias.

**Crear el Manager productivo** es un paso aparte, de la persona, después de R-8B·2: con **un** proyecto
autorizado, como fijó el GO.

Antes del GO conviene tener: el resultado de operación E8B-Q2, la pasada del alta contra el backend
real y la prueba en iPhone.

## 11. Guía breve: crear y probar el primer Manager

En un laboratorio con datos de prueba primero; en producción solo después del GO.

1. **Crear.** «Sesión nueva» › marcar **Crear mi Manager** › elegir modelo (Sonnet 5.5) y esfuerzo
   (medio) › crear. Aparece la fila **Manager** en el inicio y ningún proyecto nuevo. La casilla solo
   aparece si todavía no tenés un Manager; si se creó mientras tanto (otra pestaña u otro dispositivo),
   el formulario dice «Ya tenés un Manager. Abrir ›».
2. **Conectar su cuenta.** La primera vez dice «esperando login»: **Conectar cuenta**.
3. **Autorizar un proyecto.** Manager › **Ajustes** › «Proyectos que puede leer» › tildar uno.
4. **Preguntar.** Conversación nueva: «¿Qué cambió en ‹proyecto›?». La respuesta dice desde cuándo
   leyó y marca lo que deduce.
5. **Probar el límite.** Preguntar por un proyecto no autorizado: tiene que decir que no lo tiene.
6. **Probar la revocación.** Destildar el proyecto y volver a preguntar: ya no lo lee, y la interfaz
   avisa que no olvida lo ya leído.
7. **Probar la memoria.** Pedirle que recuerde una preferencia; verla en **Memoria**; «Reiniciar
   contexto» y comprobar que la conversación nueva no recuerda lo conversado pero sí la preferencia;
   «Reiniciar memoria completa» y comprobar que tampoco la preferencia.
8. **Apagarlo**, de menos a más: detener su sesión; vaciar su lista de proyectos; eliminarlo.

La recorrida completa en teléfono, con el teclado abierto, está en
[`guia-iphone-8b.md`](./guia-iphone-8b.md).

## Qué no verifiqué

No ejecuté ninguna prueba ni el laboratorio: revisé el código de cada PR de backend, runner, CLI y
documentación, y los informes. De los PRs de frontend revisé la documentación de diseño; el código y las
capturas los revisó `@designer`. No abrí las baterías de precisión compartidas.

— `@architect` (Shared Terminal)
