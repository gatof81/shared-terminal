# Guía de prueba del Manager en un iPhone real (8B)

Una recorrida de 10 a 15 minutos por el Manager desde tu iPhone, en Safari, con el teclado abierto. Es la
única prueba que el equipo no puede hacer: nosotros probamos en Chromium con un teléfono simulado, y eso
no es Safari ni el teclado real del iPhone. Cómo se acomoda la pantalla cuando aparece el teclado, el zoom
al tocar un campo, el gesto para volver y el tamaño real de los botones bajo el dedo solo se ven en el
teléfono.

**Si tenés 5 minutos:** hacé solo los pasos **0, 4, 5, 6, 7, 14 y 17** (crear el Manager si todavía no tenés uno, el teclado abierto, la confirmación
de «Reiniciar memoria completa» y el gesto atrás), en cualquier conversación de prueba. Es lo que solo se
puede ver en el teléfono. El resto es el recorrido completo.

No hace falta saber nada técnico: en cada paso dice qué hacer y qué tiene que pasar. Si algo no coincide,
marcá «Falla», sacá una captura y seguí con el paso siguiente.

> Cómo se ve cada paso: el equipo sacó capturas de referencia en una computadora (Chromium, no Safari),
> en escritorio y en un teléfono simulado, una por paso, en `shared:1547` (cada archivo lleva el número de
> paso en el nombre); las del paso 0, en `shared:1709`. Ahí el teclado no es real: se simuló achicando la pantalla. Si un nombre de botón no
> coincide exactamente con lo que dice esta guía pero la función es la misma, no es una falla: anotalo y
> seguí.

## Antes de empezar

**1. Anotá tu equipo** (Ajustes › General › Información):

| Dato | Valor |
|---|---|
| Modelo del iPhone | |
| Versión de iOS (la de Safari es la misma) | |
| ¿Abrís la app desde Safari o desde un ícono en la pantalla de inicio? | Safari ☐ · Pantalla de inicio ☐ |
| Fecha y hora de la prueba | |

Hacé la recorrida en una pestaña de Safari. Si además usás la app desde un ícono en la pantalla de inicio,
repetí al final los pasos 4 a 7 desde ahí: el teclado se comporta distinto en los dos casos.

**2. Cómo llega tu iPhone al Manager de laboratorio.** _Lo completa el equipo en la validación (#1090)._

| Dato | Valor |
|---|---|
| Dirección | |
| Cómo entrar | |

**3. Usá solo datos de prueba.** El Manager de laboratorio o de la versión candidata tiene proyectos y
conversaciones ficticios. No uses la instalación de todos los días ni escribas
nada real: en esta prueba se crean, renombran, archivan y eliminan conversaciones, se quita un proyecto de
los autorizados y se reinicia la memoria.

**4. Cómo sacar capturas.** Captura: botón lateral + subir volumen. Grabación de pantalla: desde el Centro
de control (si no está el botón, se agrega en Ajustes › Centro de control). Para lo que se mueve (el
teclado que tapa algo, un salto del scroll), una grabación corta sirve más que una captura.

**5. Tené a mano el teclado de siempre** (el de Apple, en castellano). Si usás otro teclado, anotalo.

## La recorrida

Cada paso tiene una casilla. «OK» si pasa todo lo que dice; «Falla» si algo no pasa, con una nota corta.

### Paso 0 · Crear el Manager (si todavía no tenés uno)

Si ya tenés un Manager, la casilla de este paso no aparece: salteá el paso y seguí con el 1.

**Qué hacer:** en la lista de inicio, tocá **+ Sesión nueva** y marcá **Crear mi Manager**. Debajo dice
«Tu asistente personal: lee los proyectos que le autorices y no escribe en ellos. Hay uno por cuenta.»
Dejá **Modelo** y **Esfuerzo** como están y tocá **Crear sesión**.

**Qué tiene que pasar:**
- La casilla se marca al primer toque, tocando el cuadradito o el texto.
- Al marcarla se ocultan las pestañas de configuración; quedan el nombre («Manager»), la casilla, Modelo y
  Esfuerzo.
- Al crear, se abre la pantalla del Manager: arriba ‹ y «Manager»; debajo **Memoria** y **Ajustes**; y
  «Sin conversaciones todavía. Creá una con +.». Todavía no puede leer ningún proyecto: los elegís en el
  paso 13.
- Al volver a la lista de inicio, la fila **Manager** queda primera.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 1 · Abrir el Manager desde la lista

**Qué hacer:** abrí la app. En la lista de inicio, tocá la fila **Manager** (es la primera).

**Qué tiene que pasar:**
- La fila muestra el estado del Manager en una palabra o dos y la hora de su última actividad, por
  ejemplo «disponible · 10:21». No muestra el texto del último mensaje.
- Se abre la pantalla del Manager: arriba ‹, el nombre y una palabra de estado; debajo **Memoria** y
  **Ajustes**; después la lista de conversaciones; y al pie **+ Conversación nueva**, al alcance del pulgar.
- Nada queda cortado a los costados ni hace falta mover la pantalla de lado.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 2 · Lista de conversaciones

**Qué hacer:** deslizá la lista hacia arriba y hacia abajo.

**Qué tiene que pasar:**
- Cada conversación muestra su nombre y la hora de su última actividad, sin el texto del último mensaje.
  La que tiene algo sin ver está en negrita. Si el Manager está respondiendo en una, debajo dice «Manager
  trabajando…».
- Al final de la lista está **Ver archivadas**.
- El scroll es suave; al llegar arriba o abajo no rebota toda la página ni se recarga.
- **+ Conversación nueva** sigue visible al pie y no queda debajo de la barra de inicio del iPhone.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 3 · Conversación nueva

**Qué hacer:** tocá **+ Conversación nueva**, escribí un título de prueba («Prueba iPhone») y tocá **Crear**.

**Qué tiene que pasar:**
- Se abre la conversación, vacía, ocupando la pantalla, con ‹, buscar y ⋯ arriba.
- Abajo está el campo para escribir con el texto «Escribile al Manager…». No hay campo «Para:».
- Si el diálogo de crear tiene un campo de texto, al tocarlo el teclado no tapa el campo ni el botón para
  crear.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 4 · Tocar el campo: sin zoom

**Qué hacer:** tocá el campo «Escribile al Manager…».

**Qué tiene que pasar:**
- Se abre el teclado y **la página no se agranda** (no hay zoom). Si se agranda y tenés que pellizcar
  para volver, es falla.
- El campo y el botón **Enviar** quedan a la vista, justo encima del teclado.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 5 · Escribir y enviar con el teclado abierto (el paso más importante)

**Qué hacer:** con el teclado abierto, escribí «¿En qué está cada proyecto?» y enviá. Después escribí un
mensaje largo, de unas diez líneas (podés pegar un párrafo cualquiera), sin enviarlo todavía.

**Qué tiene que pasar:**
- Mientras escribís, el campo y **Enviar** siguen a la vista y se pueden tocar sin cerrar el teclado.
- Encima del campo se ven al menos dos mensajes de la conversación (el tuyo y, cuando llegue, la
  respuesta).
- Al enviar, tu mensaje aparece y **el último mensaje no queda tapado** por el campo ni por el teclado.
- Con el mensaje largo, el campo crece unas líneas y después hace scroll dentro de él; nunca empuja la
  conversación fuera de la pantalla ni tapa Enviar.
- La pantalla no salta, no queda una franja en blanco entre el campo y el teclado, y la barra de arriba no
  desaparece de golpe.

☐ OK · ☐ Falla — nota:

Grabación de pantalla (recomendada en este paso):

### Paso 6 · Leer hacia atrás con el teclado abierto, y cerrarlo

**Qué hacer:** con el teclado todavía abierto, deslizá la conversación hacia arriba para leer los mensajes
anteriores. Después cerrá el teclado (deslizando hacia abajo o tocando fuera del campo).

**Qué tiene que pasar:**
- Podés leer hacia atrás sin que la conversación vuelva sola al final mientras leés.
- Lo que no hayas enviado sigue en el campo.
- Al cerrar el teclado, el campo vuelve al pie de la pantalla, sin hueco en blanco debajo y sin quedar
  detrás de la barra de inicio del iPhone.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 7 · Rotar el teléfono

**Qué hacer:** con el teclado abierto, girá el iPhone a horizontal; esperá un segundo y volvé a vertical.

**Qué tiene que pasar:**
- En horizontal el campo y Enviar siguen a la vista (aunque se vea menos conversación).
- Al volver a vertical, todo queda como antes: sin zoom, sin desplazamiento de costado, sin el campo
  cortado ni escondido detrás del teclado.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 8 · Adjuntar

**Qué hacer:** tocá el botón de adjuntar del campo, elegí una foto cualquiera que no tenga nada personal
(por ejemplo, una captura de esta misma app) y enviala con una línea de texto.

**Qué tiene que pasar:**
- Se abre el selector de fotos del iPhone; al elegir, el adjunto aparece junto al campo antes de enviar y
  se puede quitar.
- Con el teclado abierto, el adjunto y Enviar siguen a la vista.
- Al enviar, el mensaje aparece con su adjunto.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 9 · Buscar en la conversación

**Qué hacer:** tocá ⋯ (arriba, junto al título) y elegí **Buscar en el tema**; escribí una palabra que esté
en la conversación, por ejemplo «PR». La lupa de arriba a la derecha es la búsqueda general de la app,
no la de esta conversación.

**Qué tiene que pasar:**
- El campo de búsqueda queda a la vista con el teclado abierto, sin zoom.
- Al lado del campo dice cuántas encontró («1 de 1»), se marca el mensaje y las flechas pasan a la
  siguiente.
- Al cerrar la búsqueda, la conversación queda como estaba.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 10 · Renombrar, archivar y eliminar

**Qué hacer:** en «Prueba iPhone», abrí ⋯ y elegí **Renombrar**; cambiale el nombre. Después volvé a ⋯ y
elegí **Archivar**. Buscala en **Ver archivadas** y eliminala desde ahí (es una conversación de prueba).

**Qué tiene que pasar:**
- El menú ⋯ se abre a lo ancho de la pantalla (no como una tarjetita chica), con **Buscar en el tema**,
  **Fijar arriba**, **Renombrar…**, **Archivar…** y **Eliminar…**, y sus opciones se tocan sin errar.
- El nombre nuevo se ve arriba y en la lista.
- Archivada, sale de la lista y aparece en «Ver archivadas».
- Eliminar pide confirmación; al confirmar, desaparece.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 11 · Marcas de procedencia y «Procedencia y fuentes»

**Qué hacer:** abrí la conversación donde el Manager contestó «¿En qué está cada proyecto?» (paso 5, u otra
que el equipo te indique con una respuesta en lista). Mirá las líneas. Después tocá **Procedencia y
fuentes ▾** al pie de la respuesta, y volvé a tocarlo para cerrarlo.

**Qué tiene que pasar:**
- Lo comprobado no lleva marca. Lo que pide cuidado empieza con una etiqueta que se lee bien: **inferencia**,
  **no coincide**, **sin confirmar** o **dato del** y una fecha. La línea se lee igual de bien que las otras.
- Al abrir «Procedencia y fuentes», cada línea dice de dónde sale y aparece la lista de fuentes. Se lee
  sin hacer zoom y se cierra con el mismo control.
- Abrir y cerrar no hace saltar la conversación a otro lugar.

☐ OK · ☐ Falla — nota:

Captura (cerrado y abierto):

### Paso 12 · Una conversación natural, sin nada interno

**Qué hacer:** recorré de arriba abajo las conversaciones que usaste (la del paso 5 y la del paso 11),
incluida una respuesta en la que el Manager haya tenido que consultar algo.

**Qué tiene que pasar:** se lee como un chat entre vos y el Manager, y nada más.
- No aparece «Para:» ni chips o nombres de destinatarios para elegir: le escribís siempre al Manager.
  Que tu mensaje diga arriba «Vos → Manager» y abajo «✓ Manager» (lo recibió) está bien: no se elige nada.
- No aparecen mensajes entre agentes ni tarjetas de consultas a otros agentes.
- No aparecen líneas de herramientas («leyendo…», comandos, archivos), de tareas en segundo plano ni de
  estado interno. Mientras piensa, alcanza con la palabra de estado de arriba.
- Lo único extra es «Procedencia y fuentes ▾» al pie de una respuesta, cerrado hasta que lo abrís.

☐ OK · ☐ Falla — nota (qué apareció y en qué mensaje):

Captura:

### Paso 13 · Ajustes del Manager

**Qué hacer:** volvé con ‹ a la pantalla del Manager y entrá en **Ajustes**. Destildá un proyecto de
**Proyectos que puede leer** y después tocá **Deshacer**. Recorré la página hasta el final.

**Qué tiene que pasar:**
- Cada casilla se toca cómoda con el dedo, sin tocar la de al lado.
- Al destildar, sin pedir confirmación, aparece debajo un aviso parecido a este:
  > Quitaste Proyecto B. Desde ahora el Manager no puede leerlo. **No olvida lo que ya leyó:** puede
  > seguir en sus conversaciones y en su memoria, y aparecer en una respuesta.
  > **Deshacer** · **Ir a Memoria ›**
- El aviso dice las dos cosas: que desde ahora no puede leerlo y que **no olvida lo que ya leyó**. En
  ningún lado se ofrece «olvidar» como algo que se pueda hacer (ni un botón ni una frase como «hasta que
  lo olvide»).
- Deshacer vuelve a tildarlo.
- La página es corta: **Proyectos que puede leer**; **Modelo y esfuerzo** (dos selectores, con la ayuda
  «Se aplica desde su próximo mensaje.»); **Su sesión** («Cuenta del modelo: conectada», «Sesión: en
  marcha · Abrir su sesión ›»); y al pie una línea «Pantalla inicial: Resumen · Cambiar en Cuenta ›».
- **No** muestra configuración avanzada: ni slots, ni herramientas, ni perfil, ni topes.
- En **Proyectos que puede leer** figuran solo proyectos activos: ninguno archivado, ni siquiera atenuado.
  Si el equipo desarchivó uno para la prueba, aparece **destildado**, aunque antes estuviera autorizado.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 14 · Memoria y sus dos reinicios

**Qué hacer:** volvé con ‹ y entrá en **Memoria**. Mirá los bloques y anotá cuál de las dos formas ves
(abajo). Si está «Preferencias y datos tuyos», tocá **Corregir…** en una línea y volvé sin enviar. Después:
- **Reiniciar contexto:** tocalo, leé la confirmación y confirmá. El Manager empieza cada conversación sin
  recordar lo conversado, pero **conserva su memoria y lo que anotó**, y tus conversaciones quedan.
- **Reiniciar memoria completa:** abrí la confirmación, leela, tocá el campo donde se escribe «reiniciar» y
  **cancelá**. Ejecutalo solo si el equipo te confirmó que ese Manager es de laboratorio y no tiene nada
  que quieras conservar.

**Qué tiene que pasar:**
- Memoria se ve de una de estas dos formas; las dos están bien:
  - **A:** «Preferencias y datos tuyos», «Lo que anotó» y «Reiniciar la memoria», en ese orden.
  - **B:** sin «Preferencias y datos tuyos»: solo «Lo que anotó» y «Reiniciar la memoria».
- Todo se lee sin zoom.
- Si está «Preferencias y datos tuyos», «Corregir…» pide el título de una conversación nueva («Corregir mi
  memoria») y, al tocar **Crear**, la abre con el pedido ya escrito en el campo («Corregí en tu memoria:
  «…» → »), sin enviarlo; el campo queda a la vista con el teclado abierto.
- **Reiniciar contexto…** pide una confirmación simple (un botón, sin escribir nada) que dice: «El Manager
  empieza cada conversación sin recordar lo conversado. Se conserva: tus conversaciones, su memoria y lo
  que anotó.» Al confirmar, debajo de los botones dice «Listo: cada conversación empieza de nuevo desde su
  próximo mensaje.»
- **Reiniciar memoria completa…** pide «Escribí «reiniciar» para confirmar» (el botón **Reiniciar
  memoria** no se activa hasta escribirlo), y su confirmación dice:
  - qué **deja de usarse**: lo conversado, su memoria (se borra) y lo que anotó (se archiva, con tus ideas
    y decisiones); en la forma B no menciona la memoria, porque no hay;
  - qué **se conserva**: tus conversaciones, los proyectos que puede leer, sus ajustes y las copias de
    seguridad.
- En esa confirmación, con el teclado abierto, se ven el campo, el texto y los botones para confirmar y
  cancelar, sin tener que adivinar qué quedó tapado. Sin zoom al tocar el campo.
- Después de reiniciar contexto, Memoria sigue mostrando lo mismo que antes y las conversaciones siguen ahí.

Forma que viste: ☐ A · ☐ B

☐ OK · ☐ Falla — nota:

Captura (la confirmación con el teclado abierto):

### Paso 15 · Pantalla inicial (y otro dispositivo)

**Qué hacer:** abrí el menú **Cuenta** y buscá **Pantalla inicial**. Elegí **Manager**. Cerrá la app (o
la pestaña) y volvé a abrirla. Después abrí la app en otro dispositivo (la computadora) con la misma
cuenta. Al terminar, volvé a elegir **Resumen**.

**Qué tiene que pasar:**
- «Pantalla inicial» ofrece **Resumen** y **Manager**, con la nota «Se guarda en tu cuenta». Las opciones
  se tocan cómodas.
- Al volver a abrir en el iPhone, arranca en la lista de conversaciones del Manager, y ‹ lleva a la lista
  de inicio.
- En la computadora, sin tocar nada ahí, arranca en la última conversación del Manager.
- Con **Resumen**, todo vuelve a arrancar como antes.

☐ OK · ☐ Falla — nota:

Captura:

### Paso 16 · Estados visibles

**Qué hacer:** el equipo te deja el Manager de laboratorio en cada uno de estos estados (o te dice cómo
llegar). Para cada uno, abrí una conversación, mirá la parte de arriba y escribí un mensaje corto con el
teclado abierto. Si alguno no se pudo preparar, marcalo «no probado».

**Qué tiene que pasar:**

| Estado | Qué se ve | OK · Falla · No probado |
|---|---|---|
| Sin cuenta conectada | Arriba «Manager · esperando login». Sobre el campo: «El Manager no puede responder hasta que conectes su cuenta. Tu mensaje queda en cola y se responde solo al conectarla.», con **Conectar cuenta · Claude**. Se puede escribir y el mensaje queda en cola | |
| Detenido | Arriba «Manager · detenido». Sobre el campo: «El Manager está detenido: tu mensaje queda en cola.», con **Ponelo en marcha**. Un mensaje tuyo que espera dice «en cola — el Manager está detenido». Se puede escribir | |
| Ocupado | Arriba «ocupado en «…»» (si responde en otra conversación); en la lista, esa conversación dice «Manager trabajando…». Se puede escribir y tu mensaje espera su turno | |

En los tres: con el teclado abierto, el aviso, el campo y Enviar se ven a la vez, o al menos el campo y
Enviar, sin que el aviso tape el último mensaje.

Captura de cada uno:

### Paso 17 · Volver: ‹ y el gesto atrás

**Qué hacer:** desde una conversación, volvé con ‹ hasta la lista de inicio. Entrá de nuevo y volvé, esta
vez deslizando el dedo desde el borde izquierdo de la pantalla hacia la derecha.

**Qué tiene que pasar:**
- ‹ y el gesto llevan al mismo lugar: de la conversación a la pantalla del Manager, y de ahí a la lista.
- El gesto no te saca de la app, no deja la pantalla en blanco y no pierde lo que habías escrito sin
  enviar.
- Si abrís la app desde un ícono en la pantalla de inicio, el iPhone puede no tener gesto atrás: ahí basta
  con que ‹ funcione. Anotá cuál de los dos casos probaste.

☐ OK · ☐ Falla — nota:

Grabación de pantalla:

### Paso 18 · Botones bajo el dedo

**Qué hacer:** nada nuevo: pensá en toda la recorrida.

**Qué tiene que pasar:** ningún botón te costó acertar (‹, ⋯, buscar, adjuntar, Enviar, las casillas,
«Procedencia y fuentes», las opciones de Pantalla inicial), ninguno tocó por error al de al lado, y nada
importante quedó debajo de la barra de inicio del iPhone ni de la isla o el notch.

☐ OK · ☐ Falla — ¿cuáles?:

## Cómo reportar

Mandá un solo mensaje al **Project Chat de Etapa 8** con:

1. Los datos de «Anotá tu equipo».
2. **Una línea por falla**, empezando por el número de paso. Ejemplo:
   «Paso 5 — al enviar, el último mensaje queda detrás del campo hasta que cierro el teclado.»
3. La captura o grabación de cada falla, adjunta en el mismo mensaje.
4. Los pasos que dieron OK, en una sola línea («OK: 1–4, 6–18»), y los que quedaron «no probado».

Si algo te molestó aunque no figure en esta guía, agregalo al final: también sirve.

---

### Para el equipo

- Origen de cada paso: criterios funcionales F1–F7 (alta, conversar, procedencia, pantalla inicial,
  memoria, estados) y aceptación del piloto de la especificación de 8B; adenda 8B de la experiencia del
  Manager (fila, lista, hilo, procedencia, Ajustes, Memoria, estados, pantalla inicial en Cuenta); el
  pedido de la persona de una interfaz de chat natural, sin destinatarios, mensajes internos, herramientas
  ni configuración avanzada (#10010, pasos 3, 12 y 13); los dos reinicios del GO #9993; y la adenda de ajustes a la especificación (§4.3 aviso al quitar un
  proyecto, paso 13; §6.2 confirmaciones de los reinicios y §7 Memoria sin «Preferencias y datos tuyos»,
  paso 14); y los
  criterios móviles del sistema de diseño: teclado abierto (`MOB-2`, pasos 4–9, 14 y 16), sin zoom en
  campos y áreas táctiles (`MOB-4`, pasos 4 y 18), base nativa (`MOB-5`, paso 2), scroll estable
  (`MOB-6`, pasos 6 y 11), gesto atrás (`MOB-7`, paso 17), áreas seguras (`MOB-8`), menús y diálogos
  (`MOB-9`, pasos 10 y 13).
- Paso 0 (alta desde la interfaz, F1 y #1321): solo se ve con una cuenta que todavía no tiene Manager.
  Si el laboratorio ya trae el Manager preparado, la persona lo saltea; para probarlo hace falta otra
  cuenta de prueba sin Manager.
- Antes de pasársela a la persona: dejar el Manager de laboratorio con una conversación que tenga una
  respuesta en lista con las cuatro marcas, al menos un proyecto autorizado ficticio, preferencias en
  Memoria, y los tres estados del paso 16 preparables, y una respuesta que haya pasado por una consulta (paso 12). Revisar que los nombres de botones coincidan con la
  interfaz final y agregar las capturas de escritorio y teléfono de cada paso.
- Lo que no valida esta guía: Android, iPad y otros navegadores del iPhone.

— `@designer` (Shared Terminal)
