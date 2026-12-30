# Colaboración entre proyectos · CX·4 — Experiencia de usuario

> **Estado:** propuesta (Fase 0, tarea #1681 de la épica #1675). No se implementa nada. **Base:** `main`
> en `77422325`.
> **Diseña sobre:** la propuesta de arquitectura CX·3 (#1680, «P»), **versión 3** (compartido 2195; sus cambios, en P §16), con las auditorías CX·1
> (`inv-tecnica.md`, «IT») y CX·2 (`inv-aislamiento-riesgos.md`, «AR»), y sobre el diseño del Manager ya
> hecho: `docs/design/etapa-8/ux-manager.md` §4 («8C-UX») y `adenda-decisiones.md` §3–§4.
> **Reglas:** DESIGN.md; cito los IDs (`CMP-11`, `STA-14`…) en lugar de repetirlos.
> **Marcas:** **[V]** visto renderizado (Chromium, mock del e2e, 1280×800 y 390×844) · **[C]** leído en el
> código · **[R]** recomendación.
> Nombres genéricos: proyectos «Producto A», «Marketing» y «Multimedia»; agentes `@diseñador` (Producto A)
> e `@ilustrador` (Multimedia, su responsable).

## 0. Resumen

1. **Ninguna pantalla nueva.** Todo entra en cinco lugares que ya existen: **Ajustes del proyecto** (una
   sección «Colaboración»), el **tema** (origen, lista de pedidos a otros proyectos), la **fila del rail** y
   **Pendientes** (de dónde viene un tema), el **Tablero** (una palabra) y **Conocimiento** (una marca).
2. **El patrón para configurar ya existe y la persona lo conoce:** la página **Acceso del Manager**
   (`managerPages.ts`): una casilla por proyecto que se guarda sola, «Deshacer» en el lugar, y dos listas
   fijas «Qué puede hacer» / «Qué no puede hacer» **[V]**. La colaboración copia esa forma.
3. **Las piezas del pedido que cruza también existen:** la **nota en la voz del sistema** de 8C-UX §4
   para el tema que nace de un pedido, y la **píldora del objetivo** del encabezado del tema con un menú
   anclado (`CMP-5`) para la lista de temas derivados de P §3.2.
4. **El origen se dice con palabras, nunca con un color** (`COL-3`, `DEC-21`): «· Multimedia» después del
   nombre de un agente ajeno, «de Producto A» en la fila de un tema que nació de un pedido.
5. **Seis puntos cuestionados** (§12); la v3 incorporó cuatro. Quedan abiertos dos: una tarea que espera
   a otro proyecto se bloquea, pero tiene que leerse «espera a Multimedia» en gris y no «bloqueada» en
   rojo (§4); y con el tema derivado archivado, el próximo pedido debería abrir uno nuevo en lugar de
   fallar para siempre.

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
| Confirmación cuando relacionar expone entradas o revocar hace fallar pedidos | `confirmDialog` (`CMP-14`) | Ninguno |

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
  • Mandarle archivos y leer los que entregue en el tema del pedido.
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
- **Qué entradas quedan legibles (P §6, v2).** La marca «publicada» vale para todas las relaciones del
  proyecto, así que una relación nueva expone lo publicado antes. Al marcar «Pueden pedirle a Producto A ·
  Marketing»:

  | Producto A tiene entradas publicadas | Qué pasa |
  | --- | --- |
  | Ninguna | Se guarda al instante, con «Deshacer» (el patrón de Acceso) |
  | Una o más | Antes de guardar, `confirmDialog`: «Marketing va a poder leer lo que Producto A publicó», con la lista de títulos (hasta 8; si hay más, «y 3 más · Ver en Conocimiento ›»), cada una con su estado de `STA-16` («por verificar» incluida: es lo que más importa ver). Botones «Cancelar» y «Permitir». No es `.danger`: no destruye nada |

  Se muestra **antes** y no después con «Deshacer» porque la defensa es que la persona decida qué ve el
  otro proyecto (AR hallazgo 5), y una lectura hecha mientras tanto no se deshace. La línea de ayuda de
  la lista («4 entradas · Ver ›») lo sigue diciendo después.

**Revocar** = desmarcar.

| Situación | Qué pasa | Por qué |
| --- | --- | --- |
| Sin pedidos pendientes | Se guarda al instante. Debajo de la fila: «Producto A ya no puede pedirle a Multimedia.» con «Deshacer» | Es el patrón de Acceso: lo que se deshace con un toque no se confirma (`CMP-14`) |
| Con pedidos pendientes | Primero `confirmDialog`: «Quitar el permiso de Producto A para pedirle a Multimedia». Mensaje: «2 pedidos pendientes fallan ahora y @diseñador recibe el aviso. El que @ilustrador está trabajando termina y su respuesta vuelve. Los temas quedan como registro; los archivos que Producto A no incorporó dejan de poderse leer desde Producto A.» Botones «Cancelar» y «Quitar el permiso» (`.danger`). «Deshacer» después solo devuelve el permiso: lo que falló no vuelve | En la v2, revocar hace fallar lo pendiente **en ese acto** (P §3.3), y eso no se deshace. Necesita que la lectura de relaciones devuelva cuántos pedidos pendientes tiene cada par: con la v2 ya no hay tope que lo cuente, así que es una lectura nueva (chica, por el par) |
| Falla al guardar | La casilla vuelve a como estaba y el error queda debajo de la lista (`acp-set-error`, `role="alert"`), como en Acceso | `STA-8` |

**No va:** el espacio del Manager (P §2.1) ni los proyectos archivados (Acceso ya los omite **[C]**).
Tampoco el propio proyecto. **Archivar un proyecto** borra sus relaciones y hace fallar lo pendiente igual
que revocar (P §2.1): la confirmación de archivar que ya existe suma esa consecuencia, con la cantidad.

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
tema de Multimedia, al que llega desde la lista de pedidos de T (§3.2). Ponerlos en «Para:» obligaría a
decidir qué es un mensaje de la persona que cruza: de quién es el presupuesto, si crea el tema derivado,
adónde vuelve la respuesta. Es diseño nuevo para un atajo. Se mide en el uso: si la persona copia a mano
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

**Dato que necesita la interfaz.** La v2 guarda solo `origin_conversation_id` (sin `origin_project_id`).
El nombre del proyecto de origen tiene que llegar en la lectura del tema, sacado por un `JOIN` con el tema
de origen (una columna, no un `OR`). Sin eso, la fila no puede decir «de Producto A» sin una lectura por
tema.

### 3.2 En el proyecto de origen (Producto A): la lista de temas derivados

El pedido vive en el tema derivado X, no en T (P §3.1). La v2 cambia la tarjeta por pedido por **una
lista de los temas derivados de T**: a qué proyecto se pidió y en qué estado está (P §3.2). Hay a lo sumo
uno vivo por proyecto destino, así que la lista es corta: casi siempre uno, rara vez tres.

**Dónde va: en el encabezado del tema, con la forma de la píldora del objetivo.** Hoy el encabezado de un
tema muestra a la derecha la píldora «◆ Login con OAuth · 1/5», que abre el objetivo **[V]**. Al lado va
una píldora de pedidos, con la misma forma y el mismo tamaño:

```
Rediseño de la landing                     ◆ Landing v2 · 2/4   ↗ Multimedia · trabajando    🔍  ⋯
Producto A
```

| Temas derivados | La píldora | Al tocarla |
| --- | --- | --- |
| 1 | «↗ Multimedia · trabajando» (el estado del último pedido, con las palabras de `STA-14`) | Va directo a X (`#/projects/<pid>/c/<cid>`) |
| 2 o más | «↗ Pedidos a 2 proyectos», sin número en píldora de tono: es inventario, no señal (`STA-11`) | Menú anclado (`CMP-5`) con una fila por proyecto: «Multimedia · @ilustrador trabajando ›», «Marketing · respondió ›». Cada fila va a su X |

| Estado de un tema derivado (el de su último pedido) | Palabra, con su tono (`STA-14`, `CMP-8` `.bare`) |
| --- | --- |
| En cola | «en cola», con el motivo si lo hay: «— su sesión está detenida», «— espera lugar» |
| Corriendo | «@ilustrador trabajando» |
| Respondido | «respondió» |
| Falló | «falló — se quitó el permiso» / «— @ilustrador ya no existe» / «— Multimedia está archivado» (§9) |
| Tema derivado archivado | «archivado» en `--c-muted`. Pedir de nuevo desde T falla con aviso (P §3.3; ver §12, punto 6) |

**Por qué en el encabezado y no en el hilo.** No hay un mensaje en T donde anclarla: el pedido salió en X.
Una tarjeta suelta en el hilo, sin mensaje, sería un objeto nuevo. La píldora ya existe, está a la vista en
todo el tema y no se va con el scroll. El nombre accesible dice todo: «Pedido a Multimedia: @ilustrador
trabajando. Abrir el tema en Multimedia».

**En el hilo de T** solo aparece lo que vuelve: la respuesta y lo que `@ilustrador` manda por el camino de
vuelta, como mensajes de «@ilustrador · Multimedia» (§2). Como el pedido no está en T, la respuesta lleva
en su encabezado «respuesta al pedido de @diseñador · Ver en Multimedia ›», si la fila de la respuesta trae
el id de su pedido **[S]** (no lo verifiqué; lo confirma quien especifique el trigger de la v2). Si no lo
trae, alcanza la píldora.

**Cancelar** un pedido en cola se hace en X, desde el ⋯ del mensaje («Cancelar la consulta…», que ya existe
para las consultas entre agentes en `acpThread.ts`). No va una acción en la píldora: la persona ya está a
un toque de X.

**T no se archiva con un pedido afuera** (P §3.2): «Archivar» y «Eliminar» de T se muestran deshabilitados
con su razón, como hoy cuando hay mensajes activos (`CMP-11`): «Tiene un pedido pendiente en Multimedia.»

## 4. Tareas externas

**Del lado de quien pide (Producto A), el tablero muestra una palabra y nada del tablero ajeno.**

La tarea **se bloquea** mientras espera (P §4, v3): es lo que la saca de «lista» y evita que la
continuidad despierte a su responsable en bucle. Un vínculo externo no alcanza para eso (revisión de
`@architect` en el PR #1545). Lo que no tiene que pasar es que ese bloqueo se lea como una falla.

**El problema [C].** En el tablero, `blockedReason` se pinta **«bloqueada» en rojo** (`tone: "err"`,
`taskModel.taskWord`) y gana sobre «trabajando» y «en cola». Dice «algo anda mal», y esperar a otro equipo
es lo normal de un pedido.

**La propuesta [R]: un bloqueo que sabe a quién espera.**

| Pieza | Cómo |
| --- | --- |
| Dato | `tasks.blocked_project_id` (nulo o el proyecto que se espera), junto a `blockedReason`. Lo escribe `st task block <id> --project "Multimedia" "motivo"`, que exige una relación de Producto A hacia ese proyecto. Se borra con el bloqueo. Para la continuidad es un bloqueo común: no cambia ninguna regla |
| Tarjeta (`STA-15`) | **«espera a Multimedia»**, tono `off` (punto hueco, gris), en el mismo lugar del orden que «bloqueada». El mismo tono y la misma familia que «espera a #N» y las esperas de GitHub |
| Detalle (`taskDetail.ts`, `taskModel` flags) | «Espera a Multimedia: ‹motivo›» en lugar de «Bloqueada: ‹motivo›», y debajo «Ver el pedido ›», que lleva al tema derivado si el tema de la tarea tiene uno hacia ese proyecto |
| Contadores en gris («1 de 5 · 1 bloqueada» en el objetivo, la línea de tareas de Resumen) | Siguen contándola como bloqueada en la Etapa 1. Son inventario en `--c-muted`, sin tono (`STA-11`), y separarlos pediría otro conteo al backend |
| Bloqueo sin `--project` | Igual que hoy: «bloqueada», rojo. Sigue siendo la señal de que algo se trabó |

| Etapa | Qué cambia |
| --- | --- |
| **1** | Lo de arriba. Si el pedido falla (revocación, destinatario borrado), la tarea sigue diciendo «espera a Multimedia» hasta que el agente, que recibe el aviso, la desbloquee o la replanee. Es un costo aceptado: en la Etapa 1 nada une la tarea con el pedido |
| **3** (con `--task`) | La palabra sale del pedido asociado: **«espera a Multimedia»** mientras está abierto, y la sección «Ahora» muestra «Pedido a Multimedia · @ilustrador trabajando · Abrir ›» (la fila del menú de §3.2). Si el pedido falla, la tarjeta pasa a «bloqueada» en rojo, porque ahí sí algo se trabó |

**Descartado:** reconocer la espera por el texto del motivo (un prefijo como «espera a Multimedia:»). El
motivo lo escribe el modelo; una palabra del tablero que depende de cómo redactó un agente se rompe en
silencio. Y una palabra nueva de `STA-15` necesita su DEC, sea cual sea la forma.

**Del lado del ejecutor (Multimedia):** si crea un objetivo (la propuesta lo habilita desde la Etapa 1), es una tarea más en su tablero. Su detalle
dice «Origen: pedido de @diseñador (Producto A) ›», con la misma forma que «Origen: tu mensaje al
Manager ›» de 8C-UX §4 (`taskDetail.ts`). Nadie de Producto A lo ve.

## 5. Entregables

En la v2 un archivo **no cruza**: el que entrega lo comparte en X y el que pidió lo **lee** desde T mientras
exista la relación. Pasa a su Biblioteca solo cuando su equipo lo incorpora, volviéndolo a compartir
(P §5).

| Lugar | Archivo | Qué se ve |
| --- | --- | --- |
| **En T** (Producto A) | `sharedMedia.ts` (`fileCard`, `CMP-21`), `sharedRefs.ts` | La tarjeta de archivo de siempre, dentro del mensaje de «@ilustrador · Multimedia», que trae la referencia `shared:<id>` en su texto. Debajo del nombre, en `--c-muted`: «de Multimedia · no está en tu Biblioteca». Abrir y descargar funcionan como siempre |
| **Si se revoca o el que lo compartió lo borra** | `sharedMedia.ts` | El estado «ya no está disponible» que la tarjeta ya tiene (`gone`) **[C]**, con la razón cuando se sabe: «Ya no se puede leer: se quitó el permiso de Producto A para pedirle a Multimedia». Ocupa el mismo alto (`STA-13`) |
| **En X** (Multimedia): lo que manda quien pide | `sharedMedia.ts` | El servicio lee **solo los archivos nombrados en el pedido** (P §5, v3). En X, cada referencia del pedido se ve con la tarjeta de siempre y «de Producto A · enviado en el pedido». No hay nada más de T para mostrar: el resto de lo compartido en T no cruza |
| **Biblioteca de Producto A** | `sharedLibrary.ts` | **Nada** hasta que un agente lo incorpora. Entonces es una fila común, con ese agente de autor |
| **Biblioteca de Multimedia** | `sharedLibrary.ts` | La fila común; la columna de tema ya dice «en «Ilustraciones para la landing»», y el origen del tema dice para qué producto fue (P §5: origen marcado desde la Etapa 1). El filtro «Tema» alcanza para listar lo de un producto |
| **Medidor** | `sharedMeter.ts` (`CMP-19`) | Nada: cuenta solo lo del proyecto |

**Sin botón «Agregar a mi Biblioteca» en la tarjeta [R]**, aunque sería el atajo obvio. Incorporar es un
acto del equipo que recibe (P §5) y necesitaría una escritura nueva de la persona. La persona que quiera
quedárselo lo pide a un agente de Producto A, o lo baja y lo adjunta. Se revisa si pasa seguido.

**Dato:** para la frase «enviado en el pedido» alcanza el vínculo mensaje→archivo que la v3 ya registra al
insertar el pedido (P §13, 1·3).

**Por qué decir «no está en tu Biblioteca».** Es la consecuencia que no se ve: un archivo que hoy se ve en
T deja de verse si se revoca la relación. La frase evita descubrirlo tarde.

## 6. Responsable del proyecto

| Dónde | Qué | Archivo |
| --- | --- | --- |
| Se elige | Ajustes del proyecto › Colaboración › «Responsable» (§1). Opciones: los agentes del proyecto y «Sin responsable» | `projectSettings.ts` |
| Equipo del rail | En la primera línea de la fila, después del nombre: «@arq · responsable» en `--c-muted`. La segunda línea sigue siendo el estado (`STA-14`) | `projectRail.ts` |
| Ajustes del otro proyecto | En la fila marcada de §1: «responsable @ilustrador · 2 agentes» | `projectSettings.ts` |
| Resumen | En la fila del agente, dentro del grupo del proyecto, igual que en el rail | `overviewView.ts` |
| Lista de pedidos de T | Si el pedido nombró al proyecto y no al agente, la fila del menú dice «Multimedia (a su responsable, @ilustrador) · trabajando» | `acpConversation.ts` |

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
| **Fila** (`CMP-24`: estado · categoría · «global» · autor) | Suma quién la lee, en la misma posición que «global»: «vigente · producto · **la leen Marketing** · escrita por vos». Con dos o más: «la leen 2 proyectos» (los nombres, en el detalle y en el `title`). Sin relaciones: «publicada · nadie la lee todavía». Palabras, sin color. La v3 lo pide (P §6): una entrada publicada después de crear la relación no pasa por la confirmación de Ajustes, así que la fila es el único lugar donde se ve |
| **Filtro «Ámbito»** (hoy Todos / Este proyecto / Global **[C]**) | Suma «Publicadas». Es el destino de «4 entradas · Ver ›» en Ajustes |
| **Detalle** | Una línea en Datos, con todos los nombres: «Publicada por @arq el 12 dic · la leen Marketing y Multimedia» (los proyectos que **hoy** tienen relación hacia este; si ninguno: «Publicada · ningún proyecto la puede leer todavía»). En Historial, publicar y despublicar con quién lo hizo. Acción de la persona: «Dejar de publicar» (en el ⋯ de la entrada) |
| **Origen** (P §5 y §7, desde la Etapa 1) | Una entrada que un agente registró trabajando en un tema derivado suma «desde un pedido de Producto A» en su fila y en Datos. Así la persona ve en Multimedia qué aprendió el servicio de cada producto |
| **Formulario** | Una casilla debajo de «Ámbito»: «Publicarla para los proyectos que pueden pedirle a Producto A», con la lista de nombres en la ayuda («Hoy: Marketing.»). Sin relaciones, la casilla igual se puede marcar y la ayuda dice «Ningún proyecto puede pedirle a Producto A todavía.» Deshabilitada si el Ámbito es «Global» (lo global ya lo leen todos) |

Un agente que corre un pedido ajeno no puede publicar (P §6, v2): la interfaz no tiene que hacer nada con
eso, porque la marca la pone el backend o la rechaza.

**Para quién, sin ambigüedad:** «publicada» quiere decir «la leen los proyectos que pueden pedirle a
este», no una lista por entrada. Por eso la fila y el detalle nombran los proyectos de hoy, y Ajustes muestra
la lista antes de agregar una relación (§1). Una lista por entrada sería la matriz que P §2.1 descarta.

**Qué no va:** las entradas publicadas *de otros* proyectos dentro de mi página de Conocimiento. Las lee el
agente con `st know search --project`. La persona tiene acceso al otro proyecto y lo abre ahí.

## 9. Estados vacíos y de error que importan

| Situación | Dónde se ve | Forma (`STA-12`: el escalón más bajo que alcanza) |
| --- | --- | --- |
| **Sin responsable** (o el responsable se borró) | Ajustes del propio proyecto: el `select` en «Sin responsable» y la ayuda «Sin responsable, un pedido a Producto A que no nombra a un agente no se envía.». Ajustes de quien pide, en la fila de ese proyecto: «sin responsable: tus agentes tienen que nombrar a quién le piden» | Escalón 1, en línea. **No va a Pendientes** (§12, punto 3) |
| **Relación revocada con pedidos pendientes** (P §3.3: fallan en ese acto y se avisa) | **En T:** la píldora pasa a «↗ Multimedia · falló — se quitó el permiso», y el aviso a `@diseñador` aparece en el hilo como el aviso de «no terminó» que la v2 ya escribe en T (P §3.1 punto 4), con este texto **[R]**: «Shared Terminal · El pedido a @ilustrador (Multimedia) no se hizo: se quitó el permiso de Producto A para pedirle a Multimedia.». Las tarjetas de archivos de Multimedia pasan a «Ya no se puede leer» (§5). **En X:** una nota de sistema en el momento: «Shared Terminal · Se quitó el permiso de Producto A para pedirle a Multimedia (10:42). Los pedidos pendientes fallaron.». El tema queda como registro y la persona puede seguir escribiéndoles ahí a sus agentes. **En el rail de Multimedia:** la segunda línea de X dice «de Producto A · sin permiso» en `--c-muted`, no en rojo: ahí nada falló | Escalón 1. La confirmación previa está en §1 |
| **Destinatario detenido** | La píldora y la fila del menú: «en cola — su sesión está detenida». En el rail de Multimedia, el agente ya dice su estado | Escalón 1. Lo dice `waitReason` **[C]**, que la v2 no cambia; no hace falta una franja |
| **Destinatario borrado, proyecto archivado** | Píldora en «falló — …» con la razón, y el mismo aviso en el hilo | Escalón 1 |
| **Tema derivado archivado** | Píldora en «archivado». El próximo pedido desde T falla con su error (P §3.3) y el agente lo cuenta | Escalón 1; ver §12, punto 6 |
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
- **Píldora de pedidos:** en el teléfono el encabezado no tiene lugar para dos píldoras. Hoy el objetivo
  pasa a la línea del subtítulo («Plataforma web ◆ 1/5» **[V]**), y los pedidos van ahí detrás, con forma
  corta: «↗ Multimedia» (con 2 o más: «↗ 2 proyectos»). El estado va en el nombre accesible y en el menú
  (`CMP-5`, anclado a lo ancho en el teléfono, `MOB-9`). Blanco de 44 px de alto.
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
  una falla real. Ámbar no aparece: nada de esto espera una decisión de la persona, salvo las confirmaciones
  de relacionar y de revocar, que son diálogos.
- **Las oraciones de permisos van completas**, sin abreviar («puede pedirle a», no «→»). Las flechas que
  hay en el hilo («@diseñador → @ilustrador») son las que ya usa («Vos → @qa» **[V]**). La «↗» de la
  píldora es un glifo de texto, no un emoji, y siempre va con el nombre del proyecto.
- Lo que hay que comprobar al implementar: 125 % del tamaño del texto (`TYP-8`) en Ajustes y en la fila
  del rail, nombres al límite (`@agente` de 32, proyecto de 80, tema de 120) y axe en `e2e/a11y.spec.ts`.

## 12. Qué cuestiono de la propuesta

✔ = ya incorporado en la v3 de la propuesta.

| # | Punto de P | Qué propongo | Por qué |
| --- | --- | --- | --- |
| 1 | §4: la tarea de quien pide queda «bloqueada con el motivo "espera a Multimedia"» | **Revisado tras la revisión de `@architect`:** se bloquea (la continuidad lo necesita), pero el bloqueo guarda el proyecto que espera y la tarjeta dice «espera a Multimedia» en gris, no «bloqueada» en rojo (§4). Un dato más (`blocked_project_id`) y un flag de `st task block` | «bloqueada» se pinta en rojo, tapa «trabajando» y dice que algo anda mal. Esperar es lo normal |
| 2 ✔ | §3.1: tema destino con clave (T, destino); el título no está definido | Título = primera línea del primer pedido. El origen va en sus columnas, no en el título | El título de T es texto interno de Producto A que nadie mandó: es la regla de 8C §3.1 («no abrir lo que no se mandó»). Además, un título armado como «Producto A · …» repite la marca y se pierde al renombrar |
| 3 ✔ | §2.2: «sin responsable: error `no-lead` y la persona lo ve en Pendientes» | Error síncrono al agente (ya lo es) y el estado en Ajustes de los dos lados. Fuera de Pendientes | Pendientes es «lo que te espera». Un envío que falló no es una decisión: el agente lo sabe en su turno y lo cuenta. Sumar un tipo de fila a Pendientes cuesta más que la sección de Ajustes, que igual hay que hacer |
| 4 ✔ | §2.3: descripción de hasta 200 caracteres | 120 | Que sea una línea de verdad en `st agents` y en el campo (§2) |
| 5 ✔ | §2.1: «leer lo que `to` publicó» entra con la misma fila | De acuerdo con un solo permiso, con un requisito de interfaz: al crear una relación, mostrar qué entradas publicadas pasan a leerse, **antes** de guardar (§1) | **La v2 lo incorporó** (P §6). Lo que agrego: que sea antes y no un «Deshacer» después |
| 6 | §3.1 y §3.3 (v2): un tema derivado vivo por (T, destino), y con X archivado el envío falla «nunca un tema nuevo en silencio» | Que con X archivado el próximo pedido desde T cree un X nuevo, y que la nota de sistema de ese X diga «Tema nuevo: el anterior se archivó · Ver ›» | Hoy archivar X es una limpieza normal de la lista de Multimedia, pero cierra para siempre el camino de T hacia Multimedia sin que la persona lo sepa, y la salida (desarchivar un tema viejo) no es obvia. Con la nota, el tema nuevo no es «en silencio». Si se mantiene la regla de la v2, la confirmación de archivar X tiene que decirlo: «Producto A no va a poder volver a pedirle a Multimedia desde «Rediseño de la landing»» |

**Lo que confirmo desde UX:** la lista de temas derivados en lugar de una tarjeta por pedido (v2) es más
simple también en la interfaz: un objeto por proyecto, no uno por mensaje. Y que los archivos no crucen
solos deja la Biblioteca de cada proyecto con lo que su equipo eligió. Además: un solo permiso dirigido (D1) se explica en dos encabezados y dos listas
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
| Pestaña «Recibidos» en la Biblioteca, o botón «Agregar a mi Biblioteca» en la tarjeta | Lo recibido se lee desde T; incorporarlo es del equipo (§5, P §5) |
| Entradas publicadas de otros proyectos en mi Conocimiento | §8 |
| Bloque de pedidos entre proyectos en Resumen o en el Manager | §7 |
| Número con tono, o en la píldora de Pendientes, para los pedidos salientes | `STA-11`: los números de señal son solo para lo que espera a la persona. La píldora de §3.2 es inventario |
| Color, icono o emoji por proyecto | `COL-3`, `COL-6`, `DEC-21` |
| Reenviar un pedido, «Delegar a otro proyecto» desde una tarea | Reenviar es otro mensaje del agente. Delegar es Etapa 3 y se pide por mensaje |
| Notificaciones configurables por relación | Las del tema alcanzan (P §3.2) |

## 14. Frontend por etapa y casos de uso

**Cambios de frontend** (la parte de interfaz del entregable 9 del pedido):

| Etapa de P | Archivo | Cambio | Talla |
| --- | --- | --- | --- |
| 1 | `projectSettings.ts` + componente común sacado de `managerPages.ts` | Sección «Colaboración»: responsable, dos listas, qué concede, revocar | M |
| 1 | `acpSettings.ts`, `newSession.ts` | Campo «Descripción» | S |
| 1 | `acpThread.ts`, `chatFold.ts`, `acpModel.ts` | «· Proyecto» en el agente ajeno; nota de sistema del tema derivado y de la revocación; «respuesta al pedido · Ver en Multimedia ›» | M |
| 1 | `acpConversation.ts` | Píldora y menú de temas derivados en el encabezado de T; archivar T deshabilitado con su razón | S–M |
| 1 | `acpConversation.ts`, `projectRail.ts`, `acpInbox.ts`, `searchDialog.ts` | Origen en el subtítulo, la fila, el grupo de Pendientes y la búsqueda; «responsable» en Equipo | S |
| 1 | `sharedMedia.ts` | «de Multimedia · no está en tu Biblioteca» y la razón de «ya no está disponible» | S |
| 1 | `knowledgePage.ts`, `knowledgeDetail.ts` | «desde un pedido de Producto A» en la fila y en Datos | XS |
| 1 | `sharedMedia.ts` (en X) | «de Producto A · enviado en el pedido» | XS |
| 1 | `managerWords.ts` | Dos frases de Acceso | XS |
| 2 | `knowledgePage.ts`, `knowledgeDetail.ts`, `knowledgeForm.ts` | «publicada», filtro, detalle, casilla del formulario. La lista de entradas legibles de §1 va con la sección de Ajustes si la marca entra antes | S–M |
| 1 | `taskDetail.ts` | «Origen: pedido de @diseñador (Producto A) ›» en el objetivo del ejecutor (la v2 lo pasa a la Etapa 1) | XS |
| 1 | `taskModel.ts`, `taskDetail.ts` | «espera a Multimedia» en gris para un bloqueo con proyecto, y «Ver el pedido ›». Necesita `blocked_project_id` y `st task block --project` | S |
| 3 | `taskModel.ts`, `taskDetail.ts` | La palabra sale del pedido asociado; la fila del pedido en «Ahora» | S |
| Docs | DESIGN.md | DEC nuevos: la palabra «espera a ‹proyecto›» de `STA-15` (Etapa 1), el origen en la fila de `CMP-11`, el sufijo de proyecto del agente, la nota de sistema del tema con origen (sobre `DEC-41`), la píldora de temas derivados | — |

Todo lo de la Etapa 1 es el PR 1·5 de P §13 («Interfaz», M). Sumado, este documento lo deja en **M–L**:
la píldora con su menú y la sección de Ajustes con sus dos confirmaciones son lo más grande.

**Lo que ve y hace la persona** en cada caso (la parte de interfaz del entregable 8):

| Caso | La persona |
| --- | --- |
| A, D | Marca «Marketing puede pedirle a Producto A» en Ajustes de cualquiera de los dos. Ve los pedidos de Marketing como temas «de Marketing» en Producto A, y en Marketing la respuesta en el tema de origen |
| B | Marca «Producto A puede pedirle a Multimedia». En T ve avanzar la píldora «↗ Multimedia» y lee los archivos en el hilo. Pasan a su Biblioteca cuando `@diseñador` los incorpora. Las correcciones las pide `@diseñador`. Si la persona quiere hablar con `@ilustrador`, va a Multimedia |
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
  `managerPages.ts` (casillas, «Deshacer»), `projectSettings.ts` (secciones), `acpRecipientPicker.ts`,
  `sharedMedia.ts` (estado `gone` de la tarjeta de archivo), `sharedRefs.ts`.
- **Versión de la propuesta:** v3 (compartido 2195). Cubre la lista de temas derivados (§3.2), los
  archivos leídos desde el tema y, del otro lado, solo los nombrados en el pedido (§5), las entradas
  legibles al relacionar y quién lee cada una (§1, §8), la revocación que hace fallar lo pendiente (§1, §9)
  y la tarea bloqueada que se muestra sin rojo (§4). Sin tope por relación.
- **No inspeccionado:** nada de lo propuesto existe todavía, así que nada se vio. No se probó en Safari ni
  en un iPhone.

— `@designer` (Shared Terminal)
