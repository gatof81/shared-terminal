# Colaboración entre proyectos · CX·4 — Experiencia de usuario

> **Estado:** propuesta (Fase 0, tarea #1681 de la épica #1675). No se implementa nada. **Base:** `main`
> en `77422325`.
> **Diseña sobre:** la propuesta de arquitectura CX·3 (#1680, «P»), con las auditorías CX·1
> (`inv-tecnica.md`, «IT») y CX·2 (`inv-aislamiento-riesgos.md`, «AR»), y sobre el diseño del Manager ya
> hecho: `docs/design/etapa-8/ux-manager.md` §4 («8C-UX») y `adenda-decisiones.md` §3–§4.
> **Reglas:** DESIGN.md; cito los IDs (`CMP-11`, `STA-14`…) en lugar de repetirlos.
> **Marcas:** **[V]** visto renderizado (Chromium, mock del e2e, 1280×800 y 390×844) · **[C]** leído en el
> código · **[R]** recomendación.
> Nombres genéricos: proyectos «Producto A», «Marketing» y «Multimedia»; agentes `@diseñador` (Producto A)
> e `@ilustrador` (Multimedia, su responsable).

## 0. Resumen

1. **Ninguna pantalla nueva.** Todo entra en cinco lugares que ya existen: **Ajustes del proyecto** (una
   sección «Colaboración»), el **hilo del tema** (origen, tarjeta del pedido), la **fila del rail** y
   **Pendientes** (de dónde viene un tema), el **Tablero** (una palabra) y **Conocimiento** (una marca).
2. **El patrón para configurar ya existe y la persona lo conoce:** la página **Acceso del Manager**
   (`managerPages.ts`): una casilla por proyecto que se guarda sola, «Deshacer» en el lugar, y dos listas
   fijas «Qué puede hacer» / «Qué no puede hacer» **[V]**. La colaboración copia esa forma.
3. **El patrón del pedido que cruza también existe:** la **tarjeta de encargo** y la **nota en la voz del
   sistema** de 8C-UX §4, diseñadas para el Manager. Un pedido entre proyectos es el mismo objeto con
   otro remitente.
4. **El origen se dice con palabras, nunca con un color** (`COL-3`, `DEC-21`): «· Multimedia» después del
   nombre de un agente ajeno, «de Producto A» en la fila de un tema que nació de un pedido.
5. **Cuestiono cinco cosas de la propuesta** (§12). Las dos que más pesan: una tarea que espera a otro
   proyecto **no** debería quedar «bloqueada» (en el tablero se lee en rojo, como una falla), y el tema que
   crea el backend **no** debería titularse con el título del tema de origen (cruza un texto que nadie
   mandó).

## 1. Configurar la colaboración desde cada proyecto

**Dónde:** `projectSettings.ts` («Ajustes del proyecto», `#/projects/<pid>/settings`). Hoy tiene
Automatización, Secretos, Biblioteca y Notificaciones, cada una como `pset-section` con su `h3.pset-h` y
su propia carga **[V][C]**. Se agrega **una sección, «Colaboración»**, después de Automatización. Carga
sola: si falla, las otras siguen a la vista (como hoy).

**Qué reutiliza:**

| Pieza | Viene de | Cambio |
| --- | --- | --- |
| Casillas por proyecto, guardado inmediato, «Deshacer» | `projectsSection` y `removedNote` en `managerPages.ts` (Acceso) | Se extraen a un componente común: hoy viven en el archivo del Manager. Es el único código compartido que hay que mover |
| Listas fijas «Qué pueden / Qué no pueden» y pie «Lo impone Shared Terminal…» | `accessList` y `ACCESS_*` (`managerWords.ts`) | Textos nuevos, misma forma |
| Responsable con guardado por campo | `savedSelect` de `acpSettings.ts` (`CMP-16`) | Un `select` más |
| Confirmación cuando revocar tiene costo | `confirmDialog` (`CMP-14`) | Ninguno |

**Boceto** (Producto A; el orden es el de lectura):

```
COLABORACIÓN
Responsable
  [ @arq                        ▾ ]  Guardar
  Recibe los pedidos que otros proyectos le hacen a Producto A sin nombrar a un agente.

Producto A puede pedirle a…
  Sus agentes les escriben a los agentes de estos proyectos y leen lo que esos proyectos publicaron.
  [x] Multimedia          responsable @ilustrador · 2 agentes
  [ ] Marketing
  [ ] Producto B

Pueden pedirle a Producto A…
  Los agentes de estos proyectos les escriben a los tuyos y leen lo que Producto A publicó (4 entradas · Ver ›).
  [x] Marketing
  [ ] Multimedia
  [ ] Producto B

Qué concede pedirle a un proyecto
  • Escribirle a cualquiera de sus agentes, por su nombre o a su responsable.
  • Mandarle archivos y recibir los que entregue.
  • Leer lo que ese proyecto publicó en Conocimiento.
Qué no concede
  • Ver su tablero, sus temas, su biblioteca ni su repositorio.
  • Usar sus secretos.
  • Responder sus preguntas ni aprobar su trabajo: eso lo hacés vos, en ese proyecto.
  • Pedirle a un tercer proyecto en nombre del primero.
  ▏Lo impone Shared Terminal en el servidor; ninguna instrucción de un agente lo cambia.
```

**Por qué así:**

- **El sentido se lee en el encabezado, no en la casilla.** Dos listas con el nombre del proyecto en el
  título («Producto A puede pedirle a…» / «Pueden pedirle a Producto A…») y no «Entrante / Saliente».
  El nombre accesible de cada casilla es la oración completa («Producto A puede pedirle a Multimedia»),
  porque el lector de pantalla no repite el encabezado en cada casilla (`A11Y-5`).
- **Las dos listas en cada proyecto.** La misma fila de `project_links` se ve en los dos extremos: marcada
  en Producto A como «puede pedirle a Multimedia» y en Multimedia como «pueden pedirle a Multimedia ·
  Producto A». Se edita desde cualquiera de los dos. Así la persona configura un servicio sin recorrer cada
  producto.
- **Qué concede, fijo y corto.** Es el texto de §2.1 de P en palabras de la persona. Son frases fijas y no
  dependen del estado: es la regla de 8B.1-b para Acceso.
- **Al marcar «Pueden pedirle a Producto A · Marketing»**, la nota de estado (`role="status"`) dice lo
  que no se ve: «Marketing ya puede leer las 4 entradas que Producto A publicó.». Publicar es por entrada y
  la relación se agrega después: sin esta línea, la relación nueva expone en silencio lo publicado antes.

**Revocar** = desmarcar.

| Situación | Qué pasa | Por qué |
| --- | --- | --- |
| Sin pedidos en cola ni corriendo | Se guarda al instante. Debajo de la fila: «Producto A ya no puede pedirle a Multimedia.» con «Deshacer» | Es el patrón de Acceso: lo que se deshace con un toque no se confirma (`CMP-14`) |
| Con pedidos en cola o corriendo | Primero `confirmDialog`: «Quitar el permiso de Producto A para pedirle a Multimedia». Mensaje: «2 pedidos en cola no se van a hacer; @diseñador recibe el aviso. El que @ilustrador está trabajando termina y su respuesta vuelve. Los temas y archivos que ya se intercambiaron quedan donde están.» Botones «Cancelar» y «Quitar el permiso» (`.danger`) | Lo que se pierde (la cola) no vuelve con «Deshacer». Necesita que `GET` de la relación devuelva cuántos pedidos tiene pendientes, un dato que el backend ya cuenta para el tope `link-busy` (P §3.3) |
| Falla al guardar | La casilla vuelve a como estaba y el error queda debajo de la lista (`acp-set-error`, `role="alert"`), como en Acceso | `STA-8` |

**No va:** el espacio del Manager (P §2.1) ni los proyectos archivados (Acceso ya los omite **[C]**).
Tampoco el propio proyecto.

## 2. Agentes de otro proyecto

**Regla única:** donde aparece un agente ajeno, su nombre lleva **«· Multimedia»** detrás, en `--c-muted`
y `--fs-s` (no `--fs-xs`: es para leer). El avatar y el color del nombre no cambian (`DEC-21`): el tono es
del agente, no del proyecto, y un color por proyecto competiría con los colores de estado.

| Lugar | Archivo | Qué cambia |
| --- | --- | --- |
| Encabezado de un mensaje en el hilo (avatar, nombre, hora) | `acpThread.ts` (`agentVoice` y la cabecera de la burbuja) | «@ilustrador · Multimedia» |
| Fila de destinatario bajo un mensaje («@dev ○ en cola», «@qa ● respondió · ver») | `acpThread.ts` | Igual, «@ilustrador · Multimedia ● trabajando» |
| Línea plegada de una consulta («↳ @dev respondió la consulta de @arq · Ir a la respuesta») | `chatFold.ts` / `acpThread.ts` | «↳ @ilustrador (Multimedia) respondió el pedido de @diseñador · Ir a la respuesta» |
| Palabra de estado de un agente propio que espera a uno ajeno (`STA-14`, «esperando a @agente») | `acpModel.teamState` | «esperando a @ilustrador (Multimedia)». No es una palabra nueva: es la misma con el proyecto |
| «Para:» del compositor y menú `@` | `acpRecipientPicker.ts`, `acpThread.ts` | **Nada** (ver abajo) |
| Equipo del rail, árbol de la barra lateral | `projectRail.ts` | **Nada**: un agente ajeno no es del equipo |

**«Para:» no ofrece agentes de otros proyectos [R].** La relación es para que *los agentes* se pidan
cosas. La persona ya tiene acceso a todos los proyectos: si quiere hablar con `@ilustrador`, lo hace en el
tema de Multimedia, al que llega con «Abrir en Multimedia ›» (§3). Ponerlos en «Para:» obligaría a
decidir qué es un mensaje de la persona que cruza: de quién es el presupuesto, si crea el tema destino, si
cuenta para el tope. Es diseño nuevo para un atajo. Se mide en el uso: si la persona copia a mano
correcciones de un tema al otro, se revisa.

**La descripción de una línea (P §2.3):**

| Dónde | Cómo |
| --- | --- |
| **Se edita** en Ajustes del agente › General (`acpSettings.ts`, `CMP-16`) | Un campo de texto de una línea, etiqueta arriba: «Descripción», ayuda «Una línea: qué hace este agente. La leen los agentes de otros proyectos para saber a quién pedirle.». Se guarda por campo, con su «Guardar» y el error debajo (`STA-12`, escalón 1) |
| **Se escribe al crear** en el diálogo «Agente nuevo» (`newSession.ts`) | El mismo campo, opcional |
| **Se ve** | Ahí mismo y en `st agents`. En ningún otro lugar de la interfaz en la primera versión |

**Tope [R]: 120 caracteres, no 200.** «Una línea» tiene que entrar en una línea de `st agents` y en el campo
sin hacer scroll. A 200 ya son dos o tres renglones en el teléfono, y una descripción larga empieza a
competir con el `CLAUDE.md`.

## 3. Origen de mensajes y pedidos

### 3.1 En el proyecto destino (Multimedia): el tema que crea el backend

Reutiliza el tema común (`AcpThread`, `acpConversation.ts`) sin ninguna variante de pantalla. Cambian
cuatro piezas, las mismas que 8C-UX §4 ya diseñó para «abierto por el Manager»:

| Pieza | Archivo | Qué se ve |
| --- | --- | --- |
| **Título** | lo pone el backend | La primera línea del primer pedido (hasta 120 caracteres), editable con «Renombrar» como cualquier tema. **No** el título del tema de origen (§12, punto 2) |
| **Subtítulo del encabezado** (hoy «Plataforma web», con el objetivo al lado) | `acpConversation.ts` (`ps-topic-sub`) | «Multimedia · pedido de Producto A» |
| **Nota al empezar**, en la voz del sistema (la forma de `DEC-41`) | `acpThread.ts` | «Shared Terminal · Tema abierto por un pedido de @diseñador desde Producto A · Ver el tema de origen ›». El enlace lleva al tema T de Producto A: es la misma persona, dueña de los dos |
| **Mensajes del pedido** | `acpThread.ts`, `chatFold.ts` | Encabezado «@diseñador · Producto A → @ilustrador». Se pliegan con la regla de siempre para mensajes entre agentes. No hace falta una excepción: la nota de arriba ya dice qué pasó |

**En la lista de temas del rail** (`projectRail.ts`, fila de `CMP-11`), la segunda línea empieza con el
origen: «**de Producto A** · @ilustrador trabajando…». Sin estado: «de Producto A · @ilustrador».
El nombre del proyecto se corta en `14ch` con «…» (como un chip de destinatario, `CMP-10`), así nunca
empuja afuera el estado. El nombre accesible lo dice entero, en el orden fijo de `STA-11`: «Ilustraciones
para la landing — pedido de Producto A, novedades sin ver, 1 agente trabajando».

**En Pendientes** (`acpInbox.ts`) el encabezado de grupo «Proyecto › Tema» suma el origen en
`--c-muted`: «Multimedia › Ilustraciones para la landing · de Producto A». Una pregunta de `@ilustrador`
durante el pedido llega ahí como cualquier pregunta de Multimedia. Eso corrige lo que IT §2 marca del
mensaje directo, donde la pregunta quedaba fuera de los temas. La persona responde **en Multimedia**: la
autoridad es del proyecto que ejecuta (P §3.3).

**Búsqueda** (`searchDialog.ts`, `CMP-20`): la fila de un tema muestra su proyecto; un tema con origen
suma «· de Producto A». Nada más.

### 3.2 En el proyecto de origen (Producto A): la tarjeta del pedido que salió

El pedido vive en el tema de Multimedia (P §3.2). En T se ve una **tarjeta de pedido**: la tarjeta de
encargo de 8C-UX §4, que es la fila de destinatario de `STA-14` con su contexto. Va en el lugar del
hilo donde `@diseñador` lo mandó.

```
@diseñador → @ilustrador · Multimedia                         10:42
  Necesito 3 ilustraciones para la landing, estilo de las referencias…   Ver detalle ▾
  ● trabajando · en «Ilustraciones para la landing»            Abrir en Multimedia ›
```

| Estado del pedido | Línea (palabras de `STA-14`, con su tono) |
| --- | --- |
| En cola | «○ en cola», con el motivo si lo hay: «— su sesión está detenida», «— espera lugar» |
| Corriendo | «● trabajando» |
| Respondido | «● respondió · ver», que lleva a la respuesta en T (la respuesta vuelve a T, P §3.1 punto 4) |
| Falló | «● falló — se quitó el permiso de Producto A para pedirle a Multimedia» / «— @ilustrador ya no existe» / «— Multimedia está archivado» (§9) |
| Cancelado | «cancelado» en `--c-muted` |

- Lo que `@ilustrador` mande después desde su tema (aclaraciones, entregas) aparece en T como mensajes de
  «@ilustrador · Multimedia», con sus adjuntos (§5).
- «Abrir en Multimedia ›» es un enlace (`CMP-2`) a `#/projects/<pid>/c/<cid>`. Con 44 px de alto en
  táctil.
- Un segundo pedido desde T cae en el mismo tema de Multimedia (P §3.1). En T es otra tarjeta con el
  mismo enlace.
- El texto se pliega con «Ver detalle» (`chatFold.ts`), como hoy una consulta entre agentes.
- **Cancelar** va en el ⋯ de la tarjeta mientras el pedido está en cola: «Cancelar el pedido…», que es
  el «Cancelar la consulta…» que hoy tienen las consultas entre agentes (`acpThread.ts`), con su misma
  confirmación (`CMP-5`). No hay un botón en la tarjeta.

## 4. Tareas externas

**Del lado de quien pide (Producto A), el tablero muestra una palabra y nada del tablero ajeno.**

| Etapa | Cómo queda la tarjeta (`taskModel.taskWord`, `STA-15`) |
| --- | --- |
| **1** (sin `--task` entre proyectos) | El agente declara la espera como un vínculo externo de la tarea («pedido a Multimedia»). La tarjeta dice **«espera algo externo»** (tono `off`) y el detalle «Espera algo externo: pedido a Multimedia» **[C]**. **No** `st task block`: ver abajo |
| **3** (con `--task`) | La palabra sale del pedido asociado y abierto: **«espera a Multimedia»**, tono `off`, en el lugar de «espera a #N» (misma familia). En el detalle, sección «Ahora»: la tarjeta de pedido de §3.2 con «Abrir en Multimedia ›». Es una palabra nueva de `STA-15` y necesita su DEC |

**Por qué no «bloqueada» [R].** P §4 dice «bloqueada con el motivo "espera a Multimedia"». En el tablero,
`blockedReason` gana sobre casi todo y se pinta **«bloqueada» en rojo** (`tone: "err"`, `taskModel.ts`)
**[C]**: dice «algo anda mal», y esperar a otro equipo es lo normal de un pedido. Además, en la escala de
`STA-15` «bloqueada» tapa «trabajando» y «en cola», así que la persona deja de ver que el pedido avanza. La
forma correcta ya existe para las esperas de GitHub: una palabra `off` que dice qué se espera. Es un cambio
del protocolo y de la skill `coordinar` («si esperás a otro proyecto, vinculá la espera, no bloquees»),
no de la interfaz.

**Del lado del ejecutor (Multimedia):** si crea un objetivo, es una tarea más en su tablero. Su detalle
dice «Origen: pedido de @diseñador (Producto A) ›», con la misma forma que «Origen: tu mensaje al
Manager ›» de 8C-UX §4 (`taskDetail.ts`). Nadie de Producto A lo ve.

## 5. Entregables

| Lugar | Archivo | Qué se ve |
| --- | --- | --- |
| **En T** (Producto A) | `sharedMedia.ts` (`fileCard`, `CMP-21`) | La tarjeta de archivo de siempre, dentro del mensaje de «@ilustrador · Multimedia». El encabezado del mensaje ya dice de dónde viene: la tarjeta no repite nada |
| **Biblioteca** (Producto A) | `sharedLibrary.ts` (fila de `CMP-11`) | La columna «autor · tema» (hoy «@dev · Sin tema» **[V]**) dice «@ilustrador · Multimedia, en «Rediseño de la landing»». El filtro «Autor» lista a `@ilustrador (Multimedia)` |
| **Visor** | `sharedViewer.ts` | «Recibido de Multimedia · 30 dic» debajo del nombre |
| **Medidor** | `sharedMeter.ts` (`CMP-19`) | Nada: el archivo cuenta en los dos proyectos (P §5) y el medidor ya suma las filas del proyecto |
| **En Multimedia** (quien entrega) | — | Nada nuevo. Su fila es la de siempre |

No va una pestaña «Recibidos» ni un filtro «Origen»: el filtro «Autor» ya separa, y con pocos proyectos
alcanza.

## 6. Responsable del proyecto

| Dónde | Qué | Archivo |
| --- | --- | --- |
| Se elige | Ajustes del proyecto › Colaboración › «Responsable» (§1). Opciones: los agentes del proyecto y «Sin responsable» | `projectSettings.ts` |
| Equipo del rail | En la primera línea de la fila, después del nombre: «@arq · responsable» en `--c-muted`. La segunda línea sigue siendo el estado (`STA-14`) | `projectRail.ts` |
| Ajustes del otro proyecto | En la fila marcada de §1: «responsable @ilustrador · 2 agentes» | `projectSettings.ts` |
| Resumen | En la fila del agente, dentro del grupo del proyecto, igual que en el rail | `overviewView.ts` |
| Tarjeta de pedido | Si el pedido nombró al proyecto y no al agente: «@diseñador → Multimedia (a su responsable, @ilustrador)» | `acpThread.ts` |

Sin coronas, estrellas ni emoji (`COL-6`, §2 de DESIGN.md). La palabra alcanza y la lee el lector de
pantalla.

## 7. Manager

P §9 propone sumar los pedidos entre proyectos a `st overview` y `st changes`, que son lecturas **del
Manager**: la persona los ve en las respuestas de su conversación, con la procedencia por línea que ya
existe (`managerProvenance.ts`). **No hay página del Manager que cambie de forma.**

| Página / lugar | Cambio |
| --- | --- |
| Acceso › «Qué puede hacer» (`managerWords.ts`, `ACCESS_CAN`) | La primera línea pasa a «Leer los proyectos que marcaste arriba: sus tareas, temas, conocimiento, historial y los pedidos que se hacen entre ellos.» |
| Acceso › ayuda de «Proyectos que puede leer» | Una frase más, porque es lo que sorprende: «Lo que otro proyecto le mandó a uno de estos también lo lee: quedó en ese proyecto.» (Si lee Producto A y no Multimedia, igual lee lo que `@ilustrador` le entregó a Producto A en T) |
| Perfil, Memoria, Avisos, Técnico | Nada |
| Su conversación | Nada nuevo. Un pedido entre proyectos que cita es un `[hecho]` con su enlace al tema |

**Qué no:** un bloque de «pedidos entre proyectos» en Resumen o en las páginas del Manager. La persona ya
ve cada pedido donde vive, y la palabra «esperando a @ilustrador (Multimedia)» de §2 dice quién espera en
el rail y en Resumen. Un tablero de relaciones es lo que el pedido de la persona descarta (§10 del pedido).

## 8. Contexto publicado (P §6)

**Dónde:** `knowledgePage.ts`, `knowledgeDetail.ts`, `knowledgeForm.ts` (`CMP-24`, `CMP-25`), y la línea
de §1 en Ajustes.

| Pieza | Qué cambia |
| --- | --- |
| **Fila** (`CMP-24`: estado · categoría · «global» · autor) | Suma «publicada» en la misma posición que «global» y con la misma forma: «vigente · producto · publicada · escrita por vos». Palabra, sin color |
| **Filtro «Ámbito»** (hoy Todos / Este proyecto / Global **[C]**) | Suma «Publicadas». Es el destino de «4 entradas · Ver ›» en Ajustes |
| **Detalle** | Una línea en Datos: «Publicada por @arq el 12 dic · la leen Marketing y Multimedia» (los proyectos que **hoy** tienen relación hacia este; si ninguno: «Publicada · ningún proyecto la puede leer todavía»). En Historial, publicar y despublicar con quién lo hizo. Acción de la persona: «Dejar de publicar» (en el ⋯ de la entrada) |
| **Formulario** | Una casilla debajo de «Ámbito»: «Publicarla para los proyectos que pueden pedirle a Producto A», con la lista de nombres en la ayuda («Hoy: Marketing.»). Sin relaciones, la casilla igual se puede marcar y la ayuda dice «Ningún proyecto puede pedirle a Producto A todavía.» Deshabilitada si el Ámbito es «Global» (lo global ya lo leen todos) |

**Para quién, sin ambigüedad:** «publicada» quiere decir «la leen los proyectos que pueden pedirle a
este», no una lista por entrada. Por eso el detalle nombra los proyectos de hoy y Ajustes avisa al agregar
una relación (§1). Una lista por entrada sería la matriz que P §2.1 descarta.

**Qué no va:** las entradas publicadas *de otros* proyectos dentro de mi página de Conocimiento. Las lee el
agente con `st know search --project`. La persona tiene acceso al otro proyecto y lo abre ahí.

## 9. Estados vacíos y de error que importan

| Situación | Dónde se ve | Forma (`STA-12`: el escalón más bajo que alcanza) |
| --- | --- | --- |
| **Sin responsable** (o el responsable se borró) | Ajustes del propio proyecto: el `select` en «Sin responsable» y la ayuda «Sin responsable, un pedido a Producto A que no nombra a un agente no se envía.». Ajustes de quien pide, en la fila de ese proyecto: «sin responsable: tus agentes tienen que nombrar a quién le piden» | Escalón 1, en línea. **No va a Pendientes** (§12, punto 3) |
| **Relación revocada con pedidos en curso** | En T, la tarjeta de cada pedido en cola pasa a «falló — se quitó el permiso…». En el tema de Multimedia, una nota de sistema en el momento: «Shared Terminal · Se quitó el permiso de Producto A para pedirle a Multimedia (10:42). Lo que estaba en cola no se hizo.» El tema queda como registro; la persona puede seguir escribiendo ahí a sus agentes | Escalón 1. La confirmación previa está en §1 |
| **Destinatario detenido** | La tarjeta: «○ en cola — su sesión está detenida». En el rail de Multimedia, el agente ya dice su estado | Escalón 1. Lo dice `waitReason` **[C]**; no hace falta una franja |
| **Destinatario borrado, proyecto archivado** | Tarjeta en «falló — …» con la razón | Escalón 1 |
| **Tope de pedidos por relación (`link-busy`)** | En ningún lugar de la interfaz: se rechaza al enviar y el agente lo sabe en ese turno | — |
| **Sin proyectos para relacionar** | Ajustes › Colaboración: «Todavía no tenés otros proyectos.» (la forma de Acceso) | `STA-7` |
| **La sección no cargó** | Su `stateBox("error")` con «Reintentar»; el resto de Ajustes sigue | `CMP-7`, `CMP-13` |

## 10. Teléfono

- **Ajustes** ya es una pantalla con ‹ en el teléfono **[V]**. Las casillas son filas de 44 px
  (`SPC-3`). Los nombres de proyecto **parten en dos líneas** en vez de cortarse: en una lista de
  permisos, leer el nombre entero importa más que la densidad. El `select` y el campo de descripción van
  a 16 px (`MOB-5`).
- **Fila del rail:** el corte de `14ch` del origen (§3.1) está pensado para 360 px y 125 %: ahí la segunda
  línea entra en unos 38 caracteres, y un proyecto de 80 caracteres sin corte se comería el estado.
- **Encabezado del tema:** el subtítulo «Multimedia · pedido de Producto A» se corta con «…», y la nota del
  sistema al empezar el tema lo dice entero.
- **Tarjeta de pedido:** a ≤ 480 px «Abrir en Multimedia ›» pasa a su propia línea (la regla de `CMP-11`:
  la acción nunca se sale de la pantalla). Blanco de 44 px.
- **Teclado abierto:** nada de esto toca el compositor (`MOB-2`). «Para:» no cambia (§2).
- Validación de iPhone: solo con la guía de iPhone en un dispositivo real. Chromium o el proyecto `webkit`
  del e2e no la reemplazan.

## 11. Legibilidad (requisito)

- **Nada nuevo por debajo de `--fs-s`** salvo las horas, que ya están en `--fs-xs`. El origen («· Multimedia»,
  «de Producto A», «responsable», «publicada») va en `--fs-s` porque se lee: no es decoración.
- **Un solo gris:** `--c-muted`, que da ≥ 5.8:1 en el fondo más claro donde aparece, el del mensaje de la
  persona (tabla de §4 de DESIGN.md). El nombre del agente mantiene su tono (≥ 4.85:1,
  `agentNameContrast.test.ts`).
- **Ningún color nuevo y ningún tono para el origen** (`COL-3`, `COL-6`). Rojo solo para «falló», que es
  una falla real. Ámbar no aparece: nada de esto espera una decisión de la persona, salvo la confirmación
  de revocar.
- **Las oraciones de permisos van completas**, sin abreviar («puede pedirle a», no «→»). Las flechas que
  hay en la tarjeta («@diseñador → @ilustrador») son las que ya usa el hilo («Vos → @qa» **[V]**).
- Lo que hay que comprobar al implementar: 125 % del tamaño del texto (`TYP-8`) en Ajustes y en la fila
  del rail, nombres al límite (`@agente` de 32, proyecto de 80, tema de 120) y axe en `e2e/a11y.spec.ts`.

## 12. Qué cuestiono de la propuesta

| # | Punto de P | Qué propongo | Por qué |
| --- | --- | --- | --- |
| 1 | §4: la tarea de quien pide queda «bloqueada con el motivo "espera a Multimedia"» | Vínculo externo en la Etapa 1 («espera algo externo»). En la Etapa 3, la palabra derivada «espera a Multimedia», tono `off` | «bloqueada» se pinta en rojo, tapa «trabajando» y dice que algo anda mal (§4). Esperar es lo normal |
| 2 | §3.1: tema destino con clave (T, destino); el título no está definido | Título = primera línea del primer pedido. El origen va en sus columnas, no en el título | El título de T es texto interno de Producto A que nadie mandó: es la regla de 8C §3.1 («no abrir lo que no se mandó»). Además, un título armado como «Producto A · …» repite la marca y se pierde al renombrar |
| 3 | §2.2: «sin responsable: error `no-lead` y la persona lo ve en Pendientes» | Error síncrono al agente (ya lo es) y el estado en Ajustes de los dos lados. Fuera de Pendientes | Pendientes es «lo que te espera». Un envío que falló no es una decisión: el agente lo sabe en su turno y lo cuenta. Sumar un tipo de fila a Pendientes cuesta más que la sección de Ajustes, que igual hay que hacer |
| 4 | §2.3: descripción de hasta 200 caracteres | 120 | Que sea una línea de verdad en `st agents` y en el campo (§2) |
| 5 | §2.1: «leer lo que `to` publicó» entra con la misma fila | De acuerdo con un solo permiso, con un requisito de interfaz: al crear una relación, decir cuántas entradas publicadas pasan a leerse (§1) | Publicar y relacionar ocurren en momentos distintos; sin el aviso, una relación nueva expone lo publicado antes |

**Lo que confirmo desde UX:** un solo permiso dirigido (D1) se explica en dos encabezados y dos listas
fijas, y una matriz no se explicaría. El pedido como mensaje en un tema del destino (P §3) es lo que hace
posible «sin pantallas nuevas»: hilo, Pendientes, preguntas, búsqueda y notificaciones salen gratis.
Cerrar el directo (D5) saca el único camino que hoy la persona no ve (solo aparece en el Archivo del
agente, IT §2).

## 13. Qué no pondría en la interfaz en la primera versión

| No va | Por qué |
| --- | --- |
| Página, sección del rail o tablero de «Colaboración» / relaciones (un grafo) | Una sección de Ajustes alcanza. El pedido descarta dashboards nuevos |
| Agentes ajenos en «Para:», en el menú `@` o en Equipo | §2: la persona escribe en el proyecto del agente |
| Estado o subárbol de la tarea ajena | P §4. La palabra del pedido alcanza |
| Permisos por agente o por capacidad | P §2.1, D1 |
| Filtro o grupo «Pedidos de otros proyectos» en la lista de temas | La segunda línea ya lo dice. Se revisa si un proyecto de servicios llena su lista de temas ajenos |
| Pestaña «Recibidos» en la Biblioteca | Lo separa el filtro «Autor» (§5) |
| Entradas publicadas de otros proyectos en mi Conocimiento | §8 |
| Bloque de pedidos entre proyectos en Resumen o en el Manager | §7 |
| Contador o píldora de pedidos salientes | `STA-11`: los números son solo para lo que espera a la persona |
| Color, icono o emoji por proyecto | `COL-3`, `COL-6`, `DEC-21` |
| Reenviar un pedido, «Delegar a otro proyecto» desde una tarea | Reenviar es otro mensaje del agente. Delegar es Etapa 3 y se pide por mensaje |
| Notificaciones configurables por relación | Las del tema alcanzan (P §3.2) |

## 14. Frontend por etapa y casos de uso

**Cambios de frontend** (la parte de interfaz del entregable 9 del pedido):

| Etapa de P | Archivo | Cambio | Talla |
| --- | --- | --- | --- |
| 1 | `projectSettings.ts` + componente común sacado de `managerPages.ts` | Sección «Colaboración»: responsable, dos listas, qué concede, revocar | M |
| 1 | `acpSettings.ts`, `newSession.ts` | Campo «Descripción» | S |
| 1 | `acpThread.ts`, `chatFold.ts`, `acpModel.ts` | «· Proyecto» en el agente ajeno; nota de sistema del tema con origen; tarjeta de pedido con sus estados | M |
| 1 | `acpConversation.ts`, `projectRail.ts`, `acpInbox.ts`, `searchDialog.ts` | Origen en el subtítulo, la fila, el grupo de Pendientes y la búsqueda; «responsable» en Equipo | S |
| 1 | `sharedLibrary.ts`, `sharedViewer.ts` | Origen en la fila y en el visor; el autor ajeno en el filtro | S |
| 1 | `managerWords.ts` | Dos frases de Acceso | XS |
| 2 | `knowledgePage.ts`, `knowledgeDetail.ts`, `knowledgeForm.ts` | «publicada», filtro, detalle, casilla del formulario | S–M |
| 3 | `taskModel.ts`, `taskDetail.ts` | «espera a Proyecto»; tarjeta en «Ahora»; «Origen: pedido de…» | S |
| Docs | DESIGN.md | DEC nuevos: la palabra de `STA-15` (Etapa 3), el origen en la fila de `CMP-11`, el sufijo de proyecto del agente, la nota de sistema del tema con origen (sobre `DEC-41`) | — |

**Lo que ve y hace la persona** en cada caso (la parte de interfaz del entregable 8):

| Caso | La persona |
| --- | --- |
| A, D | Marca «Marketing puede pedirle a Producto A» en Ajustes de cualquiera de los dos. Ve los pedidos de Marketing como temas «de Marketing» en Producto A, y en Marketing la respuesta en el tema de origen |
| B | Marca «Producto A puede pedirle a Multimedia». En T ve la tarjeta avanzar y recibe los archivos en el hilo y en la Biblioteca. Las correcciones las pide `@diseñador`. Si la persona quiere hablar con `@ilustrador`, va a Multimedia |
| C | Igual que B: el informe llega como archivo. Después marca publicadas las entradas del servicio (Etapa 2) |
| E | Lo cuenta el Manager en su conversación (§7). Sin pantalla |
| F | Nada que ver: cada producto muestra solo sus temas. En el servicio, la segunda línea de cada tema dice de quién es |
| G | Dos casillas, una por sentido |
| H | Ninguna pantalla distinta de la de un proyecto sin repo |

## 15. Validación de este documento

- **Visto renderizado [V]** (Chromium sobre el mock del e2e, 1280×800 y 390×844, rama en `77422325`):
  Ajustes del proyecto, Acceso del Manager, el tema con el menú «Para:» abierto, Pendientes, el rail,
  Tablero, Biblioteca y Conocimiento. Las referencias a esas pantallas salen de ahí.
- **Leído en el código [C]:** `taskModel.taskWord` (bloqueada en rojo, espera algo externo),
  `managerPages.ts` (casillas, «Deshacer»), `projectSettings.ts` (secciones), `acpRecipientPicker.ts`.
- **No inspeccionado:** nada de lo propuesto existe todavía, así que nada se vio. No se probó en Safari ni
  en un iPhone.

— `@designer` (Shared Terminal)
