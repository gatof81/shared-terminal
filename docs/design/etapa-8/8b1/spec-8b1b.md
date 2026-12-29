# Etapa 8B.1-b — Experiencia propia del Manager: especificación

Pedido de la persona #12645 (historia #1446). Aprobada para implementar por la persona en #13850 (historia
#1620), con las decisiones de §9: piezas 1 a 4 sí, pieza 5 afuera. Parte de `propuesta-8b1.md` §9 y de
`ux-identidad.md` §4.1, §4.5, §4.6 y §4.10. En los ejemplos el Manager se llama «Ada».

**Marcas.** **[C]** leído en el código de `main` (`f642181d`). **[SV]** sin verificar. Tamaños: **S** horas,
**M** un PR con tests, **L** varias piezas.

**Qué no verifiqué.** No corrí ningún laboratorio ni abrí la interfaz. La ruta de las transcripciones en
el workspace del Manager sale de `riesgos.md` §2.2 (laboratorio de `@qa`); ningún código las lee ni las
borra hoy [C], así que la lista exacta de lo que se purga la fija una medición antes de implementar (§6).

---

## 1. Resumen

8B.1-b **no le da al Manager ninguna capacidad ni permiso nuevo.** Cambia cómo se llega a él, cómo se
ordena su configuración y qué se borra de verdad al reiniciar su memoria. Cinco piezas:

| # | Pieza | Qué ve la persona | Toca | Tamaño |
|---|---|---|---|---|
| 1 | Páginas | Ajustes se parte en **Perfil · Acceso · Técnico**; con Memoria y Avisos son cinco | Frontend | M |
| 2 | Conversación sin título | «+» abre el campo de escritura; el título sale de la primera línea | Frontend | S–M |
| 3 | «Preguntarle a Ada sobre esto» | En el ⋯ de una tarea, un tema o un PR de un proyecto que puede leer | Frontend | S–M |
| 4 | Purga al reiniciar la memoria | «Reiniciar memoria completa» borra también transcripciones y registros de su sesión | Backend + texto | M |
| 5 | Alta en tres pasos con presentación — **fuera de alcance (decisión #13850)** | Solo al crear un Manager nuevo | Frontend + backend S | M |

**Sin migración. Sin cambio del contrato del runner. Sin reconstruir la imagen de sesión. Sin tocar el
adaptador.** Las piezas 1 a 3 son solo frontend (se publican al mergear). La 4 necesita un deploy de backend,
con el GO habitual. La presentación de la 5 también lo necesitaba; está fuera de alcance (decisión #13850).

---

## 2. Páginas: Perfil · Memoria · Avisos · Acceso · Técnico

**Hoy [C].** Dos páginas propias más la de 8D: `#/manager/settings` (Ajustes), `#/manager/memory`,
`#/manager/notices` (`router.ts:216-241`). Ajustes mezcla, en este orden: Perfil, «Proyectos que puede
leer», «Modelo y esfuerzo», «Su sesión» y la línea de pantalla inicial (`managerPages.ts:286-306`).

**Cambio.** La propuesta hablaba de cuatro páginas porque es anterior a 8D; con Avisos son cinco.

| Página | Ruta | Contenido | De dónde sale |
|---|---|---|---|
| **Perfil** | `#/manager/profile` | Identidad (nombre, color) y «Cómo te habla» (estilo, detalle, iniciativa, instrucciones, zona horaria) | `managerProfileSection.ts`, sin cambios de contenido |
| **Memoria** | `#/manager/memory` | Como hoy, más la marca «¿sigue valiendo?» (abajo) | — |
| **Avisos** | `#/manager/notices` | Como hoy | — |
| **Acceso** | `#/manager/access` | «Proyectos que puede leer» (las casillas de hoy) y dos listas fijas: **qué puede** y **qué no puede** hacer | sección de Ajustes + texto nuevo |
| **Técnico** | `#/manager/technical` | Modelo y esfuerzo, cuenta, «Su sesión», «Nombre interno: `@manager`», pantalla inicial | secciones de Ajustes |

- `#/manager/settings` **se elimina** (aplicación personal: sin ruta de transición). Todo enlace interno a
  Ajustes pasa a la página que corresponde; `router.test.ts` lo cubre.
- **Navegación:** la grilla de páginas de la columna del Manager (`CMP-13`). El orden y la forma con cinco
  entradas (2×2 no alcanza) los define `@designer` en su detalle.
- **Acceso, las dos listas.** Texto fijo de la interfaz que dice lo que el backend impone:
  - *Puede:* leer los proyectos marcados; anotar en su propio espacio; recordar lo que le decís; avisarte
    por su cuenta (solo si «Avisos» está encendido).
  - *No puede:* escribir en un proyecto; enviarle mensajes a un agente; leer secretos; leer un proyecto
    sin marcar; cambiar sus propios permisos, su nombre o su personalidad.
  - Pie: «Lo impone Shared Terminal en el servidor, no su personalidad: ni sus instrucciones ni lo que
    recuerda lo cambian».
  - **Un test compara la lista con el perfil del backend** (herramientas y comandos permitidos al perfil
    `manager`): si el backend cambia y el texto no, el test falla. Sin ese test la pieza no entra.
- **Memoria, «¿sigue valiendo?»:** un recuerdo con más de 90 días sin cambios muestra esa marca junto a su
  fecha (la fecha ya llega [C]). Sin color, sin acción nueva: los botones son los de hoy (Corregir…, Borrar).
  Quedó fuera de 8B.1-a y estaba en la propuesta.

**No cambia:** ningún campo, ninguna ruta de backend, ninguna validación.

---

## 3. Conversación sin título previo

**Hoy [C].** El Manager usa el diálogo general, que exige «Título» (`acpConversation.ts:641-684`,
`projectsView.ts:709-713`). El backend también lo exige (`conversations.ts:248-252`, columna
`conversations.title NOT NULL`). Renombrar ya existe (`PATCH /conversations/:id`).

**Cambio (solo frontend, solo en el espacio del Manager).**

1. «+» abre una **conversación en borrador**: la vista del tema vacía, con el foco en el campo de escritura
   y las sugerencias de hoy. No se crea nada en el servidor.
2. Al enviar el primer mensaje, la interfaz **crea la conversación y después envía**, con las rutas de hoy.
   El título es la primera línea del mensaje, recortada a 60 caracteres en un límite de palabra (con «…»
   si se cortó); si queda vacía (solo un adjunto), «Conversación del ‹fecha local›».
3. Se renombra cuando se quiera, como hoy.

- **El backend no cambia:** el título sigue siendo obligatorio y la columna `NOT NULL`.
- **Si el envío falla después de crear:** la conversación queda creada con su título y el texto sigue en el
  campo; reintentar envía a esa misma conversación, no crea otra.
- **Salir del borrador sin enviar no deja nada**, ni en el servidor ni en la lista.
- **Solo el Manager.** Los temas de un proyecto siguen pidiendo título: ahí el título es cómo se encuentran
  entre varios agentes. Extenderlo es una decisión aparte.

---

## 4. «Preguntarle a Ada sobre esto»

**Hoy [C].** No existe ninguna entrada así. La interfaz ya sabe si hay Manager, su nombre y su color
(`personalSpace.ts`, `acpStatusFeed.ts:130-146`).

**Cambio (solo frontend).**

- Una entrada «Preguntarle a Ada sobre esto» en el ⋯ de **una tarea, un tema y un PR**, con el nombre real
  del Manager.
- **Aparece solo si** hay Manager **y** el proyecto está entre los que puede leer. Si no, la entrada no se
  dibuja (no se muestra deshabilitada).
- Abre el borrador de §3 con el campo **escrito y sin enviar**: «¿Qué pasa con #43 «Formato de las fechas»?»
  (tarea), «¿Qué pasa con el tema «…» de ‹proyecto›?» (tema), «¿Cómo viene el PR #12 de ‹proyecto›?» (PR).
  La persona edita y envía, o sale sin dejar nada.
- **El texto viaja en memoria de la interfaz, no en la dirección:** nada del título de una tarea queda en
  el historial del navegador.

**Seguridad.** No es un permiso nuevo. Lo que se escribe en el campo es lo que la persona ya ve; el Manager
contesta con sus lecturas de siempre, que el backend limita a los proyectos marcados. Depende de §3.

---

## 5. Alta en tres pasos con presentación — fuera de alcance (decisión #13850)

> Queda afuera de 8B.1-b (§9, decisión 2). La sección se conserva como diseño para cuando haya que
> recrear el Manager; no se implementa en esta historia.

**Hoy [C].** Una casilla «Crear mi Manager» dentro de «Sesión nueva» (`newSession.ts:225-242`), que pide
nombre, modelo y esfuerzo. Crea la sesión y el agente con `POST /api/sessions` y después guarda el nombre
con `PUT /manager/profile`. No hay presentación: la primera conversación está vacía, con sugerencias.

**Cambio.**

- **Dónde empieza:** sin Manager, la barra lateral y la lista de inicio muestran «Crear tu Manager ›» en
  el lugar donde va a estar. «Sesión nueva» pierde la casilla.
- **Tres pasos en un diálogo** (hoja a pantalla completa en el teléfono):
  1. Nombre y color, con vista previa.
  2. Cómo te habla: estilo, detalle y texto libre opcional (los controles de Perfil).
  3. Qué puede leer (las casillas de Acceso) y las dos listas de puede / no puede.
- **No pregunta modelo ni esfuerzo:** van los que hoy propone el alta, con la línea «Se cambian después en
  Técnico».
- **Rutas:** las de hoy, en orden: crear la sesión, guardar el perfil, marcar los proyectos. Si un paso
  falla después de creada la sesión, el Manager existe con lo guardado hasta ahí y el diálogo lo dice; lo
  que falta se completa en Perfil y Acceso. No hay una ruta nueva de «alta».
- **Presentación:** al terminar, una conversación «Presentación» con una nota de sistema («Creaste a Ada.
  Puede leer ‹proyectos›») y **un primer mensaje que escribe el propio Manager**: quién es, qué lee, qué no
  hace y dos preguntas para empezar.
  - Es un pedido de Shared Terminal al Manager, una sola vez por Manager creado (no al reusar uno
    existente). Es el **único cambio de backend** de esta pieza: **S**.
  - Costo: un turno del modelo. Si la cuenta no está conectada, el mensaje espera como hoy.
  - Descartado: una tarjeta fija de la interfaz presentada como si la hubiera escrito el Manager.

**Honestidad sobre el valor.** La persona ya tiene su Manager creado y nombrado: **esta pieza no cambia
nada de lo que usa hoy.** Solo se ve si alguna vez lo recrea (por ejemplo, al actualizar el adaptador, que
hoy exige recrearlo). Por eso es la última del orden y la marco **opcional** (§9, decisión 2).

---

## 6. Purga al reiniciar la memoria

**Hoy [C].** «Reiniciar memoria completa» (`managerReset.ts:68-140`) borra los archivos de su memoria,
archiva lo que anotó y hace que cada conversación empiece de nuevo. **No borra** las transcripciones de
sus sesiones ni los registros del runner; la confirmación ya lo dice (`managerWords.ts:21-27`). Ningún
código borra transcripciones de ningún agente.

**Cambio.** El mismo botón, con la misma confirmación escrita («reiniciar»), además borra **dentro del
contenedor del Manager**:

1. las transcripciones de sus sesiones (`*.jsonl` bajo la carpeta de estado del modelo, la ruta de
   `riesgos.md` §2.2 **[SV en código]**);
2. los registros por mensaje del runner (`.st/acp/log/m-*.ndjson`);
3. los archivos de sesión del runner por conversación (`.st/acp/conv/*.json`), que ya no sirven tras el
   reinicio.

- **Orden:** primero lo de hoy (memoria, archivo de lo anotado, corte de contexto), después la purga. Así
  ninguna sesión puede reanudar una transcripción mientras se borra.
- **Mismas condiciones de hoy:** se rechaza si el Manager está ocupado o su sesión está detenida.
- **Falla cerrado:** si después de borrar queda algún archivo de la lista, la respuesta es error y dice
  cuántos quedaron (el criterio que ya usa el borrado de memoria). No se informa «hecho» con sobrantes.
- **El borrado va por el camino que ya existe** (`deleteStateEntry`, dentro del contenedor): nada se borra
  desde el host.
- **Antes de implementar, una medición en laboratorio** (`@qa`): listar qué hay de verdad en la carpeta de
  estado después de varias conversaciones, incluidas las carpetas que `riesgos.md` solo listó sin abrir
  (`sessions/`, `session-env/`, `shell-snapshots/`, `backups/`). **Entra a la lista solo lo que contenga
  texto de conversaciones.** La lista final queda fija en el código, por patrón exacto, con su test.
- **«Reiniciar contexto» no cambia:** no borra nada.

**Texto de la confirmación (nuevo).** Dice lo que se borra y lo que no; nunca «olvida»:

> Se borra su memoria: los N recuerdos y su índice, y las transcripciones y registros de su sesión. Lo que
> anotó se archiva, con tus ideas y decisiones. Cada conversación empieza de nuevo desde su próximo mensaje.
>
> Quedan tus conversaciones y lo escrito en ellas, lo archivado, los proyectos que puede leer, su perfil y
> las copias de seguridad. Lo que se borra acá puede seguir en esas conversaciones y copias, y en lo que ya
> recibió el proveedor del modelo.

**Lo que esta pieza no garantiza, y no promete:** que algo desaparezca de los mensajes guardados, del
conocimiento archivado (las filas siguen), de los backups ni del proveedor del modelo. `docs/SECURITY.md`
(«The two resets») se actualiza con la tabla nueva.

**Es un borrado de datos que no se puede deshacer.** Lo dispara solo la persona, con confirmación escrita,
igual que hoy; pero la aprobación de esta pieza es aprobar que ese botón borre más que ahora (§9,
decisión 3).

---

## 7. Seguridad y privacidad

| Riesgo | Control |
|---|---|
| Que la pantalla Acceso diga algo que el backend no impone | Test que compara las listas con el perfil del backend (§2) |
| Que «Preguntarle…» filtre un proyecto no autorizado | La entrada no existe para esos proyectos; el texto es lo que la persona ya ve; las lecturas las limita el backend |
| Que la purga borre algo fuera del Manager | Lista fija por patrón exacto, dentro de su contenedor, por el camino de borrado existente; test con un archivo ajeno que debe sobrevivir |
| Que la purga corra con una sesión leyendo la transcripción | Se rechaza si está ocupado; corre después del corte de contexto |
| Que la persona crea que reiniciar es olvido completo | Texto de confirmación nuevo; `SECURITY.md` actualizado |
| Que la presentación despierte al Manager sin pedido de la persona — fuera de alcance (decisión #13850) | Una sola vez, al crearlo, por una acción suya; no se repite ni se programa |

**No cambia:** herramientas del Manager, hook, lecturas por proyecto autorizado, envíos cerrados, secretos
negados, perfil que falla cerrado. El Manager sigue sin poder escribir su nombre, su personalidad ni sus
permisos.

---

## 8. Entrega

**Orden y PRs** (rama `integration/e8b1b`):

| PR | Pieza | Depende de | Backend |
|---|---|---|---|
| 1 | Páginas y «¿sigue valiendo?» (§2) | detalle de `@designer` | no |
| 2 | Conversación sin título (§3) | — | no |
| 3 | «Preguntarle…» (§4) | PR 2 | no |
| 4 | Purga (§6) | medición de `@qa` | sí |
| ~~5~~ | Alta y presentación (§5): **fuera de alcance (decisión #13850)** | — | — |

**Quién.** `@designer`: detalle de UX de las cinco páginas, el borrador y el ⋯ (el alta queda fuera de
alcance, decisión #13850), y revisión del frontend. `@developer`: implementación. `@qa`: medición de §6, plan de pruebas y validación. `@architect`:
revisión de cada PR.

**Pruebas (focalizadas).**
- Frontend: rutas nuevas y la eliminada; e2e de las cinco páginas en desktop y mobile; borrador que no
  crea nada al salir y crea una sola conversación al enviar y al reintentar; «Preguntarle…» presente y
  ausente según el proyecto; capturas regeneradas donde cambie el dibujo.
- Backend: purga con archivos sembrados (se borran los de la lista, sobrevive uno ajeno, sobrante = error,
  rechazo si está ocupado o detenido). La prueba de la presentación (una sola vez, no al
  reusar) queda fuera de alcance (decisión #13850).
- Comportamiento del modelo: **no hace falta repetir la batería de 8B**; no cambia el protocolo. Las cinco
  corridas de la presentación eran de la pieza 5: fuera de alcance (decisión #13850).

**Release.** Los PRs 1 a 3 se publican como frontend. El backend (PR 4) sale en un release con GO aparte de
la persona; puede llevar también el cambio de reglas del tablero (#1416), ya en `main`.

**Sin validar por diseño:** Safari y un teléfono real. La prueba en iPhone es de la persona.

---

## 9. Decisiones de la persona

**Resueltas en #13850** (historia #1620), siguiendo las recomendaciones de abajo:

- **Piezas 1 a 4: sí**, se implementan.
- **Pieza 5 (alta en tres pasos con presentación): queda afuera.**
- **«Reiniciar memoria completa» borra también transcripciones y registros** de su sesión. Irreversible;
  aprobado.
- **La conversación sin título queda solo para el Manager.**
- **Sin migración ni contrato nuevo.** Rama `integration/e8b1b`. Los PRs 1 a 3 son frontend; el PR 4
  (purga) sale en un release de backend con GO aparte de la persona.

Las preguntas tal como se le plantearon:

1. **¿Se aprueba 8B.1-b para implementar** con las piezas 1 a 4? Recomiendo **sí**.
2. **¿Entra el alta en tres pasos (pieza 5)?** Recomiendo **dejarla afuera por ahora**: no cambia nada de
   lo que usás, y se puede sumar cuando haya que recrear el Manager.
3. **¿«Reiniciar memoria completa» pasa a borrar también transcripciones y registros?** Recomiendo **sí**:
   es lo que la gente espera de ese botón y hoy el texto tiene que avisar que no lo hace. Es irreversible.
4. **¿La conversación sin título queda solo para el Manager?** Recomiendo **sí**.

**Fuera de 8B.1-b:** imagen de avatar; comando de varios proyectos y lectura de métricas (8B.1-c);
encargar (8C); cualquier herramienta o permiso nuevo; borrar transcripciones al borrar una sola
conversación; purga de backups.

— `@architect` (Shared Terminal)
