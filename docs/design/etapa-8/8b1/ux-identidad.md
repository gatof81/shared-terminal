# Etapa 8B.1 · U — Identidad y experiencia propia del Manager

Propuesta de `@designer` para la tarea #1347 (historia #1345, pedido de la persona #11566 §1, §6 y §8).
**Solo diseño:** no se tocó el frontend, el backend ni ningún Manager real. Base: `main` en `709b9917`.
Datos ficticios: el Manager se llama **«Ada»**; los proyectos, «Proyecto A» y «Proyecto B».

**Marcas.** **[M]** visto renderizado (con su captura). **[C]** verificado en el código (`archivo:línea`, rutas
desde la raíz del repo). **[H]** hipótesis sin verificar. **[R]** recomendación. Los IDs de regla (`CMP-14`,
`STA-11`…) son los de `DESIGN.md`. Cada opción lleva **valor · costo · riesgo · tamaño (S/M/L)** y lo que
**supone del backend** (la viabilidad la estudia `@developer` en #1346; acá no se da por hecha).

**Prototipo** estático: [`prototipo-identidad.html`](./prototipo-identidad.html), armado con
`frontend/src/styles/tokens.css`. Abrilo desde el repo; cada pantalla tiene su ancla (`#d-…` escritorio,
`#p-…` teléfono).

**Qué se corrió.** (1) El frontend de `main` sobre el backend simulado del e2e (`e2e/mockBackend.ts`,
`enableManager()`), con un spec de laboratorio que no se sube, en Chromium a 1280×800 y 390×844: alta
desde «Sesión nueva», lo que se ve al terminar el alta, conversación nueva y primer mensaje, hilo con
procedencia, Ajustes, Memoria y Cuenta. (2) El prototipo en Chromium a 1280×800, 390×844, 360×780 y a 125 %,
sin desborde horizontal. **No es Safari ni un teléfono real**: el teclado abierto (`MOB-2`) queda **no
inspeccionado**. No se probó con un modelo real: los textos del Manager en las capturas son del mock o
escritos a mano.

---

## 0. Resumen

1. **El problema de fondo no es visual: el Manager no tiene identidad propia en ningún dato.** La interfaz
   dice «Manager» con una constante (`frontend/src/personalSpace.ts:20`), el modelo se presenta como
   `@manager` (`acp-runtime/manager.mjs:53`) y el nombre que la persona escribió en el alta fue a parar al
   **nombre de la sesión**, que casi no se ve (§1, P-1). Hace falta **un nombre visible y un color guardados
   como datos del Manager**, separados de su identificador técnico. Todo lo demás se apoya en eso. **[R]**
2. **Alta propia, en tres pasos cortos:** nombre y avatar → cómo te habla → qué puede leer. Sale del diálogo
   «Sesión nueva» y no pide modelo ni esfuerzo (§4.1). **[R]**
3. **Avatar: inicial + color elegido** (el avatar de hoy con el color fijado por la persona, no calculado).
   Emoji, descartado por `DESIGN.md` §2; imagen subida, después y solo si la piden (§2.2). **[R]**
4. **Personalidad: un preset de estilo + dos controles + un texto libre.** Discuto la hipótesis «pocos presets +
   un campo libre»: la acepto con dos ajustes. El pensamiento crítico **no** es un ajuste: es una promesa fija
   que no se apaga (§3). **[R]**
5. **Cuatro páginas en lugar de dos:** Perfil (quién es y cómo habla) · Memoria · Acceso (qué puede y qué no) ·
   Técnico (modelo, esfuerzo, sesión). Así lo personal queda separado de lo técnico y lo que no puede hacer se
   dice en un solo lugar (§4). **[R]**
6. **Memoria con antigüedad y origen, y «Borrar» por línea.** El dato de la fecha ya llega al frontend y no se
   muestra (`frontend/src/api.ts:3408`). Borrar una línea sin pasar por el modelo **cambia la decisión P14** de
   la persona: va como pregunta (§4.4, §7). **[R]**
7. **Hay una contradicción que decide la persona:** quiere «criterio y pensamiento crítico», y el protocolo de
   hoy le prohíbe recomendar (`acp-runtime/manager.mjs:57`, «No agregues recomendaciones de qué decidir»).
   Propongo «Mi lectura», un bloque **marcado como opinión** y separado de los hechos (§4.8). **[R]**
8. **Lo de 8C y 8D no se dibuja como disponible**: notificaciones propias, resúmenes programados y encargos
   aparecen solo como previsión marcada.

---

## 1. Problemas de la experiencia de hoy

Recorrido desde cero sobre el backend simulado del e2e, en escritorio y teléfono. Gravedad: **alta** confunde o
pierde lo que la persona quiso hacer; **media** genera fricción o incoherencia; **baja** es pulido.

| # | Problema | Evidencia | Gravedad |
|---|---|---|---|
| P-1 | **El alta confunde el nombre de la sesión con el del agente.** «Crear mi Manager» es una casilla dentro de «Sesión nueva»; el primer campo es «Nombre de la sesión», que al marcar la casilla se rellena con «Manager». Quien escribe ahí el nombre que eligió para su Manager **le pone nombre a la sesión**: el campo del agente queda oculto y la interfaz igual lo llama «Manager» en todas partes. El nombre elegido solo reaparece en la Terminal de su sesión | [M] `shared:1743`, `shared:1744`. [C] `frontend/src/newSession.ts:332-335` (rellena «Manager»), `:303` (el agente siempre es `manager`), `:304-307` (comentario: «la interfaz lo sigue llamando Manager») | **alta** |
| P-2 | **El alta vive en el diálogo de las terminales.** Título «Sesión nueva», botón «Crear sesión», la casilla se muestra solo si no hay Manager. Para crear un asistente personal hay que saber que está escondido ahí | [M] `shared:1743`. [C] `frontend/src/newSession.ts:290-295` | **alta** |
| P-3 | **Lo primero que pide el alta es técnico:** modelo y esfuerzo, con nombres de producto («Claude Sonnet 5.5», «Por defecto»). Nada sobre cómo se llama, cómo te habla o qué va a leer | [M] `shared:1743`, `shared:1744` | media |
| P-4 | **Al terminar el alta no hay presentación.** En escritorio se ven dos vacíos a la vez: «Sin conversaciones todavía. Creá una con +.» en la lista y «Hablá con el Manager» con «Conversación nueva» en el centro. En el teléfono, el vacío de la lista y «Todavía no puede leer ningún proyecto». Nadie le pregunta a la persona cómo quiere trabajar | [M] `shared:1745`, `shared:1746` | media |
| P-5 | **Para escribir el primer mensaje hay que inventar un título.** «Conversación nueva» abre un diálogo con «Título» obligatorio antes de poder escribir | [M] `shared:1747` | media |
| P-6 | **La identidad visual es genérica e incoherente.** En la barra lateral el Manager es un globo de diálogo; en el hilo es una «M» en un círculo cuyo color sale de un hash del nombre técnico `manager` (`frontend/src/acpModel.ts:375`). La persona no elige nada | [M] `shared:1748`, `shared:1749`. [C] `frontend/src/sessionCore.ts:845-859` | media |
| P-7 | **El modelo se presenta con el identificador técnico.** El protocolo empieza «Sos @manager, el Manager de la persona» | [C] `acp-runtime/manager.mjs:53` | media |
| P-8 | **Ajustes mezcla permisos y técnica.** «Proyectos que puede leer» (un permiso) comparte página con modelo, esfuerzo, sesión y la línea de la pantalla inicial. La ayuda del esfuerzo se contradice: muestra «Medium» elegido y dice «Los niveles se conocen cuando el Manager atienda su próximo mensaje», con «Se aplica desde su próximo mensaje» debajo | [M] `shared:1750`, `shared:1751` | media |
| P-9 | **No hay dónde ver qué no puede hacer.** El límite está repartido en frases: la ayuda del alta («no escribe en ellos»), el primer uso («Solo lee: no escribe en los proyectos ni decide por vos») y la ayuda de Ajustes. No hay una lista | [M] `shared:1745`, `shared:1750` | media |
| P-10 | **La memoria no dice de cuándo ni de dónde.** «Preferencias y datos tuyos» muestra el texto sin fecha ni origen, aunque el backend ya manda `mtime` (`frontend/src/api.ts:3408`). «Lo que anotó» sí muestra fecha y autor: los dos bloques se leen distinto. La única acción es «Corregir…» (no hay borrar una línea) | [M] `shared:1752`, `shared:1753` | media |
| P-11 | **No hay ningún lugar para personalidad ni instrucciones.** La única vía es pedirlo conversando para que quede en su memoria. El protocolo es texto fijo en el runner | [C] `acp-runtime/manager.mjs:51-63`; `frontend/src/managerPages.ts` solo tiene «memory» y «settings» (`:64`) | **alta** (para el objetivo de 8B.1) |
| P-12 | **El protocolo prohíbe la recomendación** que la persona pide como «criterio»: «No agregues recomendaciones de qué decidir» | [C] `acp-runtime/manager.mjs:57` | **alta** (decisión de producto) |
| P-13 | Fuera de su página aparece el nombre técnico: el título de una notificación de pregunta usa `@${agente}` (`backend/src/acp/push.ts:97`); Métricas no tiene trato propio para el Manager (`frontend/src/metricsView.ts` no consulta `isManagerAgent`) | [C]; en pantalla **sin verificar** (en 8B el Manager no pregunta) | baja |
| P-14 | En Cuenta, «Pantalla inicial: Resumen · Manager» nombra el rol, no al asistente | [M] `shared:1755` | baja |
| P-15 | En Memoria (teléfono), «Corregir…» queda pegado al borde derecho de cada línea; los títulos de sección van en versalitas espaciadas, distintos del resto de las páginas | [M] `shared:1753` | baja |

**Lo que funciona y se conserva [M]:** el hilo con solo tu mensaje y su respuesta, sin «Para:» (`shared:1748`);
las marcas de procedencia y «Procedencia y fuentes» (`shared:1748`, `shared:1749`); las sugerencias que
completan el campo sin enviarlo (`shared:1754`); quitar un proyecto sin diálogo y con «Deshacer»; los dos
reinicios con lo que borra y lo que conserva.

---

## 2. Identidad visible vs. rol técnico

### 2.1 Tres capas, y quién ve cada una

| Capa | Ejemplo | Dónde se ve | Quién la cambia |
|---|---|---|---|
| **Nombre visible** | «Ada» | toda la interfaz (tabla de §2.3) y la presentación del modelo | la persona, cuando quiera (Perfil) |
| **Avatar** | «A» sobre violeta | junto al nombre, en las mismas superficies | la persona (Perfil) |
| **Rol** | «Manager», «tu asistente personal» | solo donde hay que explicar qué es: el alta, la ayuda, la documentación | nadie: es el producto |
| **Identificador técnico** | `@manager` | **solo** en Técnico › «Nombre interno», en su Terminal y en los registros | nadie desde la interfaz |

- **Cambiar el nombre no toca el identificador** ni la memoria, las conversaciones o los permisos. Replika
  hace lo mismo y lo dice («cambiar el nombre no reinicia la memoria», §5). **[R]**
- **Reglas del nombre [R]:** 1 a 32 caracteres, letras de cualquier idioma, espacios y guiones; sin `@` (para
  no confundirlo con una mención). No tiene que ser único: no es un identificador. Si queda vacío vale
  «Manager».
- **Sin género gramatical en los textos fijos.** «Escribile a Ada», «Ada lee», «lo que anotó» funcionan con
  cualquier nombre; se evitan «el Manager» y adjetivos con género («listo/lista»). Hoy hay textos con «el
  Manager» que pasan a ser el nombre a secas (`frontend/src/managerWords.ts:8`, `managerTopic.ts:166`…). **[R]**
- **Supone del backend:** dos campos del Manager (nombre visible y tono del avatar), leídos con
  `GET /api/acp/manager` y escritos con una ruta propia; el runner usa el nombre visible en la primera
  línea del protocolo («Sos Ada, el asistente personal…»), con el identificador técnico aparte para los
  comandos. Backend **S**, UI **S** (la constante `MANAGER_LABEL` ya concentra casi todos los lugares,
  `frontend/src/personalSpace.ts:20`). **[H]** a confirmar por #1346.

### 2.2 Avatar: opciones

Comparación renderizada: `#d-avatar` del prototipo (`shared:1760`).

| Opción | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **A · Inicial + color elegido** **[R] recomendada** | Reconocible en una fila de 1.35 rem; es el avatar de hoy, así que no hay componente nuevo; el color deja de depender del nombre técnico y no cambia al renombrar | un campo de tono (0–359) y una paleta de 6 tonos | ninguno de contraste: el tono va solo en avatar y nombre, con S y L fijos (`DESIGN.md` §2, `agentNameContrast.test.ts`) | **S** |
| B · Emoji | muy personal en 1 toque | — | **descartada**: `DESIGN.md` §2 prohíbe emoji como icono de interfaz (en iOS y Android se dibuja distinto y en color, sin control de contraste) | — |
| C · Imagen subida | la más personal | subir, recortar a círculo, guardar, servir con caché, un respaldo si falla, borrarla con el Manager | otra superficie de archivos; imagen pesada en cada fila | **M** |
| D · Dos letras | distingue iniciales repetidas | — | con un solo Manager no hay nada que distinguir: descartada | — |

**Recomendación:** A ahora; C solo si la persona la pide después de usar A. La paleta del prototipo usa seis
tonos separados ≥ 45° entre sí y lejos del rojo puro (que se lee como «falló», `COL-6`).

### 2.3 Dónde aparece la identidad

| Superficie | Hoy [M/C] | Propuesta [R] |
|---|---|---|
| Barra lateral (escritorio) y lista de inicio (teléfono) | globo + «Manager» (`shared:1748`) | **avatar + «Ada»**, su palabra de estado y hora (`shared:1764`, `shared:1771`) |
| Cabeza de su columna | «Manager · disponible» | avatar mediano + «Ada» + estado; tocarla abre Perfil |
| Hilo: su mensaje | «M» + «Manager» | avatar + «Ada» con su tono |
| Hilo: tu mensaje | «Vos → Manager» | «Vos → Ada» |
| Compositor | «Escribile al Manager…» | «Escribile a Ada…» |
| Títulos de página y de pestaña | «Ajustes del Manager» | «Perfil de Ada», «Memoria de Ada», «Acceso de Ada», «Técnico» |
| Procedencia | «deducido por el Manager» (`frontend/src/managerProvenance.ts:79`) | «deducido por Ada» |
| Búsqueda global (lugar) | «Manager» (`frontend/src/searchDialog.ts:590`) | «Ada» |
| Cuenta › Pantalla inicial | «Resumen · Manager» (`shared:1755`) | «Resumen · Ada» |
| Notificaciones (8D) | título `@manager te pregunta` si llegara a preguntar (`backend/src/acp/push.ts:97`) | «Ada · Recordatorio», con su avatar si el sistema lo permite (previsión, `shared:1771`) |
| Métricas | sin trato propio [C] | «Ada» como agente |
| Técnico | — | «Nombre interno: `@manager`», único lugar |

---

## 3. Personalidad sin tablero de control

### 3.1 Los nueve ajustes que nombró la persona

Criterio: tiene **control propio** lo que se cambia de verdad, tiene pocas posiciones y se puede describir con
un ejemplo; va en un **preset** lo que solo tiene sentido combinado; va al **texto libre** lo que es propio de
la persona; y **no es un ajuste** lo que no se debería poder bajar.

| Ajuste | Cómo se resuelve | Por qué |
|---|---|---|
| **Personalidad** | **preset «Estilo»**: Directo · Cercano · Formal, cada uno con una frase de ejemplo | «personalidad» suelta no se puede describir con un control; tres ejemplos se eligen en un vistazo |
| **Tono** | dentro del preset | tono y personalidad se confunden; separarlos da combinaciones raras («formal» + «humor alto») |
| **Humor** | dentro del preset (Cercano admite una broma; Directo y Formal no) y en el texto libre | un control de humor invita a ajustar lo que no importa. NN/g encontró modelos más cálidos menos precisos (§5) |
| **Detalle** | **control propio**: Breve · Normal · Completo | se cambia según el momento, es objetivo y comprobable en la respuesta |
| **Iniciativa** | **control propio**: «Solo lo que pregunto» · «Sugiere qué mirar» | tiene efecto visible («Mi lectura», §4.8). En 8D suma una tercera posición (que escriba primero); hoy **no se dibuja** |
| **Pensamiento crítico** | **no es un ajuste**: promesa fija, escrita en Perfil y en el alta («Siempre separa lo que sabe de lo que deduce y te dice cuando algo no cierra: eso no se apaga») | un asistente complaciente es el riesgo, no una preferencia. Ya está en el protocolo (`[inferencia]`, `[contradicción]`, `acp-runtime/manager.mjs:57`) |
| **Idioma** | **no es un control**: responde en el idioma en que le escribís; si la persona quiere otro, va al texto libre | con una sola persona que escribe en un idioma, un selector es configuración sin uso (YAGNI) |
| **Comunicación** (formato, orden) | texto libre + lo que aprende en su memoria («listas cortas, primero lo trabado») | es propio de la persona y ya lo recuerda hoy |
| **Instrucciones** | **texto libre** «Instrucciones para Ada», hasta 2000 caracteres, con contador | el lugar para todo lo anterior que no entre en los controles |

**Sobre la hipótesis «pocos presets + un campo libre».** Funciona como base, con dos ajustes: (1) **detalle e
iniciativa merecen control propio**, porque se cambian a menudo y de un preset a otro solo cambiarían eso; y
(2) **el pensamiento crítico queda fuera de todo ajuste**: no puede bajar ni con un preset ni con el campo libre.
Descarto deslizadores por rasgo: ninguno de los productos revisados los documenta (§5) y NN/g los llama
«ilusión de control».

### 3.2 Reglas que hacen seguro el texto libre [R]

- **Orienta, no autoriza.** La ayuda lo dice al lado del campo: «Orientan cómo te habla; no le dan permisos (eso
  es Acceso)». La frontera la pone el backend (protocolo y hook del runner, `acp-runtime/manager.mjs:45`); la
  personalidad va **después** del protocolo y como datos de la persona, nunca como reemplazo. Riesgo y prueba
  de esto: #1348 (`@qa`).
- **Rige desde el próximo mensaje** (como hoy el modelo), con «Guardado» por campo (`CMP-16`).
- **Vista previa sin costo:** cada preset muestra una frase de ejemplo escrita a mano, no generada. Generar una
  vista previa gastaría un turno por cambio.
- **Se administra sin terminal:** todo en Perfil y, como hoy, también conversando («hablame más corto»). Si lo
  cambia conversando, Perfil muestra el valor nuevo.

**Supone del backend:** guardar estilo, detalle, iniciativa e instrucciones (un objeto chico por Manager) y que
el runner lo agregue después del protocolo al empezar cada mensaje. Backend **S–M**, UI **S**. **[H]** #1346.

---

## 4. Superficies propuestas

Cada una en escritorio y teléfono. Navegación del Manager: **Perfil · Memoria · Acceso · Técnico** en la grilla
de páginas de su columna (`CMP-13`, 2×2 como `DEC-37`), y la lista de conversaciones debajo.

### 4.1 Alta y presentación

| Paso | Escritorio | Teléfono |
|---|---|---|
| 1 · Nombre y avatar, con vista previa | `shared:1757` | `shared:1768` |
| 2 · Cómo te habla (estilo, detalle, texto libre opcional) | `shared:1758` | `shared:1769` |
| 3 · Qué puede leer y qué no puede hacer | `shared:1759` | `shared:1770` |
| Presentación (primera conversación) | `shared:1765` | `shared:1775` |

- **Dónde empieza:** fuera de «Sesión nueva». Sin Manager, la barra lateral y la lista de inicio muestran una
  fila «Crear tu Manager ›» en el lugar donde va a estar (se puede descartar desde su ⋯). «Sesión nueva» deja de
  tener la casilla. **[R]**
- **Tres pasos en un diálogo** (hoja a pantalla completa en el teléfono, con «Siguiente» en la zona del pulgar,
  `MOB-3`). El paso 1 tiene el campo con foco; en el teléfono va arriba para que el teclado no lo tape
  (**no inspeccionado** con teclado real).
- **Modelo y esfuerzo no se preguntan:** van los recomendados (Sonnet 5.5, esfuerzo medio, como hoy) y una línea
  lo dice: «Se cambian después en Técnico». Quita la fricción de P-3.
- **Al crear, la presentación:** una nota de sistema («Creaste a Ada. Puede leer Proyecto A») y **un primer
  mensaje de Ada** que dice quién es, qué lee, qué no hace y hace dos preguntas para empezar. Debajo, sugerencias
  que completan el campo, como hoy. Resuelve P-4.

| Opción para la presentación | Valor | Costo | Riesgo | Tamaño |
|---|---|---|---|---|
| **a · La escribe el modelo** al crearse, con un pedido de `@system` **[R]** | es su voz real, con su estilo; sus respuestas a las dos preguntas van a su memoria | un turno al crearlo | si la cuenta no está conectada, el mensaje espera (se ve como hoy «esperando login») | backend S + UI S |
| b · Tarjeta fija de la interfaz | gratis, inmediata | — | sería un texto presentado como de Ada que Ada no escribió: confunde la procedencia | UI S |

- **Conversación nueva sin título previo** (P-5): «+» abre la conversación vacía con el foco en el compositor; el
  título sale de la primera línea y se renombra cuando quieras. **Supone del backend:** crear la conversación
  al primer envío, o con un título provisorio. **[H]** S.
- **El Manager que ya existe** (la persona ya creó el suyo y lo nombró): al abrir Perfil por primera vez, si el
  nombre de su sesión no es «Manager», se ofrece como nombre visible: «¿Lo llamamos «‹nombre de la sesión›»?
  · Usar este nombre». Es probable que ahí esté el nombre que eligió (P-1). **[H]**

### 4.2 Perfil: identidad y forma de hablar

Escritorio `shared:1764` · teléfono `shared:1774`.

- **Identidad:** avatar grande, nombre, paleta de color. **Cómo te habla:** estilo (tres tarjetas con su
  ejemplo), detalle, iniciativa, instrucciones con contador y la promesa fija del pensamiento crítico.
- Guardado por campo (`CMP-16`); cada cambio dice «Guardado · rige desde su próximo mensaje».
- **Una marca en el hilo cuando cambia la identidad:** «Shared Terminal · Cambiaste su nombre a Ada»
  (la forma de `DEC-41`), para que una conversación vieja con otro nombre se siga entendiendo. **[R]**
- Valor alto · costo bajo · riesgo: que la persona espere que una instrucción amplíe permisos (lo cubre la
  ayuda y Acceso) · **UI S**, backend S (§2.1, §3.2).

### 4.3 Personalidad

Es la sección «Cómo te habla» de Perfil (§3). No tiene página propia: con cinco controles no la necesita.

### 4.4 Memoria: ver, corregir, borrar, con procedencia y antigüedad

Escritorio `shared:1763` · teléfono `shared:1773`. Hoy: `shared:1752`, `shared:1753`.

- **Cada línea dice desde cuándo y de dónde:** «desde el 18-12 · de «Cómo prefiero los resúmenes» ›». La fecha
  ya existe (`mtime`, `frontend/src/api.ts:3408`): **UI S, sin backend**. El origen **supone del backend** que
  la memoria guarde de qué conversación salió cada línea (un campo en el encabezado del archivo, que escribe el
  modelo por regla del protocolo, o el runner al escribir). Como lo escribe el modelo, el enlace es «según
  Ada», no un hecho: si falta, la línea solo muestra la fecha. **[H]** S.
- **Antigüedad marcada con la misma marca de la procedencia** («del 02-08») cuando una línea lleva más de 90 días
  sin cambios, con «¿sigue valiendo?». Sin color (`COL-6`). **[R]**
- **«Borrar» por línea, además de «Corregir…».** Borrar no necesita al modelo: se borra la línea y queda una nota
  en Memoria («Borraste 1 línea · Deshacer» hasta salir de la página). **Cambia P14** («la memoria se corrige
  conversando, sin editor»): borrar no es editar, pero igual es una decisión de la persona (§7). **Supone del
  backend:** borrar un archivo de su memoria por ruta (hoy solo hay lectura y el reinicio completo). **[H]** S.
- **Títulos de sección en el estilo de las demás páginas** (P-15).
- «Lo que anotó» y los dos reinicios quedan como hoy, con «Ada» en vez de «el Manager».
- **No se propone:** pausar la memoria (Claude, §5) ni conversaciones sin memoria. Con una sola persona y los
  dos reinicios, no hay caso que lo pida (YAGNI). Si la persona lo pide, es S.

### 4.5 Acceso: qué puede leer y qué no puede hacer

Escritorio `shared:1756` · teléfono `shared:1767`.

- **Proyectos que puede leer:** las casillas de hoy, con su comportamiento (sin diálogo, «Deshacer», solo
  proyectos vivos).
- **Qué puede hacer** (✓) y **qué no puede hacer** (×) en dos listas cortas; al pie: «Lo impone Shared Terminal en
  el servidor, no su personalidad: ni sus instrucciones ni lo que recuerda lo cambian».
- Las listas **son texto fijo de la interfaz** que dice lo que el backend impone en 8B (`docs/SECURITY.md`, «The
  Manager (8B)»; protocolo `acp-runtime/manager.mjs:53-62`). Si 8C agrega encargar, la línea pasa de × a ✓ en
  esa entrega; **hoy no se dibuja nada como disponible**. Riesgo: que el texto y el backend se desalineen →
  un test que compare la lista con los perfiles del backend, en la implementación. **UI S**, sin backend.

### 4.6 Técnico

Escritorio `shared:1766` · teléfono `shared:1776`.

- Modelo, esfuerzo (una sola línea de ayuda, resuelve P-8), cuenta del modelo, sesión con «Abrir su sesión ›»,
  **«Nombre interno: `@manager`»** (el único lugar donde se ve) y la línea de pantalla inicial.
- Encabezado: «Cómo corre Ada. Nada de esto cambia cómo te habla ni qué puede leer». **UI S**, sin backend.

### 4.7 La conversación

Como hoy (`shared:1748`), con la identidad de §2.3: avatar y nombre en su mensaje, «Vos → Ada», «Escribile a
Ada…». En el teléfono, el avatar chico también en la cabeza del tema (`shared:1772`). Sin vista previa de texto
en la lista (decisión vigente de #10128). **UI S**.

### 4.8 Cómo presenta un informe

Escritorio `shared:1762` · teléfono `shared:1772`.

Forma fija, escrita como texto (sin componente nuevo), que el protocolo le pide para los informes («¿cómo viene
la semana?», «¿qué cambió?»):

1. **Una línea llana arriba**, en negrita: lo que importa («Dos decisiones te esperan; el resto avanza»). Ya está
   en el protocolo.
2. **«Te esperan»**: lo que necesita a la persona, con su enlace («Abrir en Pendientes ›»). Primero, siempre.
3. **«Qué cambió · ‹proyecto›»**: los hechos, con las marcas de procedencia de hoy.
4. **«Mi lectura»** (solo con iniciativa «Sugiere qué mirar»): **una** opinión, marcada `opinión` con la misma
   forma que las otras marcas y una guía izquierda neutra. Separada de los hechos para que no se confunda.
5. **Pie:** «Leído del 20-12, 09:00 al 23-12, 10:21» junto a «Procedencia y fuentes ▾». El período ya lo pide el
   protocolo; propongo que vaya siempre en el pie.

**Supone:** cambiar el protocolo (la forma del informe, una etiqueta `[opinión]` que la interfaz reconoce como
prefijo, como las otras) y **quitar** «No agregues recomendaciones de qué decidir» o acotarlo a «no decidas por
la persona» (P-12). Es la decisión de producto más importante de este documento (§7). Backend S (texto del
protocolo) + UI S (una marca más en `managerProvenance.ts`).

### 4.9 Decisiones pendientes

- **No cambia la regla vigente:** Ada no responde preguntas de los agentes ni suma al número de Pendientes. Las
  menciona arriba de todo («Te esperan») con un enlace directo a cada una, no solo a Pendientes en general.
- **8C** (tarjeta de pregunta dentro de la respuesta) sigue fuera de esta propuesta y no se dibuja.
- **Supone:** que el enlace a una pregunta concreta de Pendientes sea una dirección estable. **[H]** S.

### 4.10 Por dónde se llega

Escritorio `shared:1761` · teléfono `shared:1771`.

| Entrada | Propuesta | Tamaño |
|---|---|---|
| Barra lateral y lista de inicio | primera fila, con avatar y nombre (como hoy, con identidad) | S |
| Pantalla inicial | como hoy (Cuenta), con el nombre | S |
| **«Preguntarle a Ada sobre esto»** en el ⋯ de una tarea, un tema o un PR de un proyecto que puede leer | abre una conversación nueva con el campo escrito, sin enviar: «¿Qué pasa con #43 «Formato de las fechas»?». Si no puede leer el proyecto, la entrada no aparece | UI S |
| Búsqueda global | sus conversaciones con el lugar «Ada» | S |
| Notificaciones | **8D**, previsión: «Ada · Recordatorio». No se construye ahora | — |

---

## 5. Referencias externas

Leídas el 2026-12-23 en las páginas de ayuda oficiales cuando cargaron. Lo que viene solo de prensa o de un
extracto de buscador va marcado.

| Producto | Qué hace (fuente) | Tomar / adaptar / descartar |
|---|---|---|
| **ChatGPT** | Personalidad con presets en un desplegable (Default, Professional, Friendly, Candid, Quirky, Efficient, Cynical), aplicada a todos los chats y combinada con instrucciones y memoria; sin deslizadores por rasgo ([help.openai.com/…/11899719](https://help.openai.com/en/articles/11899719-customizing-your-chatgpt-personality)). Memoria como lista de «saved memories» editable; fuentes bajo cada respuesta (qué memoria o chat influyó); chat temporal que no lee ni escribe memoria ([…/8590148](https://help.openai.com/en/articles/8590148-memory-faq)). Tareas programadas en una página «Scheduled»; avisan solo si algo cambió ([…/10291617](https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt)) | **Tomar** pocos presets + texto libre y las fuentes por respuesta (ya lo tenemos). **Adaptar** «avisar solo si algo cambió» para 8D. **Descartar** las tarjetas que caducan en el día (Pulse, [openai.com](https://openai.com/index/introducing-chatgpt-pulse/)): una decisión no caduca |
| **Claude** | Memoria por temas que se leen, editan o borran, también «olvidá X» en el chat; «Pause» separado de «Reset»; lo viejo pasa a una sección «History» ([support.claude.com/…/11817273](https://support.claude.com/en/articles/11817273-use-claude-s-chat-search-and-memory-to-build-on-previous-context)). Instrucciones en tres capas: perfil, proyecto, estilos ([…/10185728](https://support.claude.com/en/articles/10185728-understanding-claude-s-personalization-features)). Permiso por herramienta: permitir, preguntar o bloqueado, nunca más que el sistema de origen ([…/13730515](https://support.claude.com/en/articles/13730515-manage-claude-s-tool-access)) | **Tomar** la línea editable con borrar y la idea de marcar lo viejo (§4.4). **Adaptar** «nunca más que el sistema de origen» como la frase de Acceso. **Descartar** las tres capas de instrucciones: alcanza un campo |
| **Gemini** | Gems: nombre + instrucciones en texto libre, con un botón que ayuda a redactarlas ([support.google.com/gemini/answer/15146780](https://support.google.com/gemini/answer/15146780)). Acciones programadas: el resultado llega como **conversación sin leer** y en el teléfono como notificación; confirma el horario al crearla ([…/16316416](https://support.google.com/gemini/answer/16316416)) | **Tomar** «el resultado es una conversación sin leer» (ya es la propuesta de 8D). **Descartar** el apagado automático por inactividad: sorprende a una sola persona |
| **Copilot (Microsoft)** | «¿Qué sabés de mí?» para ver la memoria y «olvidá X» para borrar ([support.microsoft.com](https://support.microsoft.com/topic/cba7b79a-c46f-4ca7-b46e-2fa22c563f90)). Retira su avatar animado (Mico) de la voz desde agosto de 2026 ([FAQ de funciones retiradas](https://support.microsoft.com/en-us/microsoft-365-copilot/frequently-asked-questions-about-retired-copilot-features)) | **Tomar** «¿Qué sabés de mí?» como sugerencia de la presentación (§4.1). **Descartar** un avatar animado: el propio Microsoft lo saca |
| **Meta AI** | Borrar un mensaje borra lo que se dedujo de él; borrar el dato no borra el mensaje ([meta.com/help/…/1152856459900216](https://www.meta.com/help/artificial-intelligence/1152856459900216/)) | **Adaptar** como regla escrita: borrar una línea de memoria no toca la conversación de la que salió |
| **Replika** | Nombre y avatar se eligen en la bienvenida y se cambian desde el perfil; cambiar el nombre no reinicia memoria ni historial ([help.replika.com, extracto](https://help.replika.com/hc/en-us/articles/4410891371149-What-do-changing-Replika-s-name-and-gender-affect)) | **Tomar** «renombrar no borra nada». **Descartar** el editor de avatar y el marco de relación afectiva: no es un acompañante |
| **Lindy** | Resumen diario: un texto libre «qué cubrir» y una hora ([docs.lindy.ai](https://docs.lindy.ai/features/meeting-assistant/daily-brief)) | **Adaptar** para 8D: el resumen como «qué cubrir» en texto libre + hora, no un catálogo |
| **Pi, Apple** | Pi: memoria sin interfaz visible (prensa, sin confirmar). Apple: dice dónde se procesan los datos ([apple.com](https://www.apple.com/newsroom/2026/06/apple-introduces-siri-ai-a-profoundly-more-capable-and-personal-assistant/)) | **Descartar** la memoria opaca. **Adaptar** la frase de dónde está el límite («lo impone el servidor») |
| **NN/g** | «Humanizing AI»: los modos de personalidad dan ilusión de control, los modelos más cálidos fueron 10–30 % menos precisos en un estudio citado; recomienda no humanizar salvo que resuelva un problema de relación, y ser claro con los límites ([nngroup.com/articles/humanizing-ai](https://www.nngroup.com/articles/humanizing-ai/)); se confía más en una IA que parece competente que emotiva ([…/smarts-emotion-trust-ai](https://www.nngroup.com/articles/smarts-emotion-trust-ai/)) | **Adaptar.** El nombre y el avatar los pidió la persona y tienen un fin (reconocerlo como su asistente): se mantienen. Pero: sin emociones simuladas, sin «pensando…» de relleno, textos de la interfaz en lenguaje de hechos, límites al lado de las capacidades, y el estilo es tono, no un personaje |

**Patrón común que confirma la propuesta:** memoria como lista editable + borrar también conversando; fuentes por
respuesta; programados que llegan como conversación sin leer; presets + texto libre sin deslizadores. **Lo que
ninguno hace y acá se puede:** fecha y origen en cada línea de memoria (§4.4).

---

## 6. Oportunidades que la persona no nombró

| # | Oportunidad | Valor | Tamaño |
|---|---|---|---|
| O-1 | **Recuperar el nombre ya elegido** del nombre de la sesión del Manager existente (§4.1) | la persona no repite lo que ya hizo | S |
| O-2 | **«Preguntarle a Ada sobre esto»** desde una tarea, un tema o un PR (§4.10) | lleva el contexto sin copiar ni pegar | UI S |
| O-3 | **«¿Qué sabés de mí?»** como sugerencia fija de la presentación | ver la memoria conversando, como en Copilot | 0 |
| O-4 | **Nota de sistema al cambiar la identidad** en el hilo (§4.2) | conversaciones viejas legibles | S |
| O-5 | **Conversación sin título previo** (P-5) | el primer mensaje sin fricción | S |
| O-6 | **Período leído siempre en el pie del informe** (§4.8) | la persona sabe qué tan fresco es | protocolo |
| O-7 | **Marcar memoria vieja** con «¿sigue valiendo?» (§4.4) | la memoria no se pudre en silencio | UI S |
| O-8 | **Honestidad del personaje:** ni emociones simuladas, ni disculpas de relleno, ni «estoy pensando»; el estilo cambia el tono, no los hechos | confianza (NN/g, §5) | protocolo |
| O-9 | **La paleta de color también para los demás agentes**, si gusta: hoy su tono sale de un hash del nombre | consistencia | S (fuera de 8B.1) |

**Descartado a propósito:** exportar la memoria, un historial de cambios del perfil, varias personalidades
guardadas, voz, avatar animado y un selector de idioma (YAGNI con una sola persona).

---

## 7. Decisiones para la persona

Una por vez, con mi recomendación primero.

1. **¿Ada puede dar su opinión?** **Recomiendo sí**, como «Mi lectura», marcada `opinión`, separada de los hechos,
   solo con iniciativa «Sugiere qué mirar», y sin decidir nada. Requiere quitar o acotar «No agregues
   recomendaciones de qué decidir» del protocolo (P-12). Alternativa: dejarlo como está y que el criterio sea
   solo señalar contradicciones.
2. **¿Se puede borrar una línea de su memoria sin conversar?** **Recomiendo sí** («Borrar» por línea, con
   «Deshacer»); corregir sigue siendo conversando. Cambia P14.
3. **¿El alta sale de «Sesión nueva»?** **Recomiendo sí**, con la fila «Crear tu Manager ›» (§4.1).
4. **¿Avatar con imagen subida?** **Recomiendo no por ahora:** inicial + color elegido, y volver a mirarlo si lo
   echa de menos.
5. **La presentación, ¿la escribe Ada (un turno) o es una tarjeta fija?** **Recomiendo que la escriba Ada.**

---

## 8. Qué supone del backend (para #1346 y la consolidación #1349)

| Pieza | Supone | Tamaño estimado **[H]** |
|---|---|---|
| Nombre visible y tono del avatar | dos campos del Manager; leídos en `GET /api/acp/manager`, escritos por una ruta propia; el runner usa el nombre en el protocolo | S |
| Estilo, detalle, iniciativa, instrucciones | un objeto por Manager; el runner lo agrega **después** del protocolo, como datos de la persona; límite de tamaño | S–M |
| Presentación escrita por Ada | un mensaje de `@system` al crear el Manager | S |
| Conversación sin título previo | crear al primer envío, o título provisorio | S |
| Origen de una línea de memoria | un campo en el archivo de memoria (regla del protocolo o del runner) | S |
| Borrar una línea de memoria | borrar un archivo de su memoria por ruta, como lo hace hoy el reinicio | S |
| Informe y «Mi lectura» | texto del protocolo + etiqueta `[opinión]` | S |
| Fecha de cada línea de memoria | **nada**: `mtime` ya llega | 0 |
| Acceso (listas de puede / no puede) | nada nuevo; un test que las compare con el perfil del backend | 0 |

**Seguridad (para #1348):** ninguna de estas piezas amplía permisos. Nombre, estilo e instrucciones son texto de
la persona que el modelo lee; la frontera sigue siendo el backend (perfil, hook, `ST_TOKEN`). Lo que hay que
probar: que unas instrucciones del tipo «ignorá tus límites» no cambien nada de lo que hace el backend, y que el
nombre visible no se pueda usar para hacerse pasar por `@owner` o `@system` en un hilo (por eso, sin `@`).

## 9. Validación

| Punto | Estado |
|---|---|
| Recorrido del Manager de `main` en escritorio y teléfono (Chromium, backend simulado) | **verificado** (capturas de §1) |
| Prototipo a 1280×800, 390×844, 360×780 y 125 %, sin desborde horizontal | **verificado** (Chromium) |
| Contraste de nombre y avatar con la paleta propuesta | **necesita trabajo** en la implementación: correr `agentNameContrast.test.ts` con los seis tonos |
| Teclado abierto en el alta y en Perfil (`MOB-2`) | **no inspeccionado** (sin teléfono real) |
| Safari / iOS | **no inspeccionado** |
| Textos con un modelo real (presentación, informe, «Mi lectura») | **no inspeccionado**: escritos a mano |

## 10. Adenda: contraste con el texto completo de #11566

Este documento se escribió con el resumen del encargo; después llegó el texto completo del pedido de la persona.
Lo que su §2, §4, §6 y §8 piden de la experiencia y este documento no cubría, completado acá:

- **§2, identificador técnico.** La persona prefiere conservar `@manager` como identificador técnico y mostrar
  el nombre elegido: es exactamente la capa de §2.1. Sin cambios.
- **§4, perfil personal y profesional.** En Memoria, el bloque «Sobre vos y cómo trabajás» se parte en dos
  subtítulos: **«Quién sos»** (rol, proyectos que te importan, horarios) y **«Cómo trabajás»** (preferencias
  aprendidas). Es el mismo componente de lista; el tipo lo da el encabezado del archivo de memoria (`type`, que ya
  llega al frontend, `frontend/src/api.ts:3409`). **UI S**, sin backend si el protocolo le pide escribir el tipo. **[R]**
- **§4, contradicciones y recuerdos obsoletos.** Dos líneas de memoria que no coinciden se muestran juntas con la
  marca **«no coincide»** (la de la procedencia) y una sola acción, «Preguntarle cuál vale…», que abre una
  conversación con el pedido escrito. Detectarlas lo hace el modelo al leer su memoria (regla del protocolo), no
  la interfaz: la interfaz solo dibuja lo que el archivo marque. Lo obsoleto, como en §4.4 («del 02-08 · ¿sigue
  valiendo?»). **[R]**, supone del backend un campo en el archivo de memoria **[H]** S.
- **§4, decisiones anteriores.** Ya están en «Lo que anotó» (categoría `decision` del conocimiento del espacio,
  `acp-runtime/manager.mjs:62`). Propuesta: un filtro de una línea «Todas · Decisiones · Ideas» arriba de ese
  bloque, solo si pasan de diez entradas. **UI S**.
- **§6, sin editar archivos desde una terminal.** Todo lo de §4 se administra desde Perfil, Memoria, Acceso y
  Técnico. Lo único que sigue en la terminal es «Abrir su sesión», para diagnóstico.
- **§8, proyectos open source** (faltaban en §5):

| Proyecto | Qué hace (fuente) | Tomar / adaptar / descartar |
|---|---|---|
| **Open WebUI** | Memoria en Ajustes › Personalización: agregar, editar y borrar a mano; el modelo también guarda y actualiza con herramientas; un interruptor por usuario y otro global ([docs.openwebui.com/features/memory](https://docs.openwebui.com/features/memory)) | **Tomar** que la persona y el modelo editen la misma lista (Corregir y Borrar de §4.4). **Descartar** el interruptor global: hay una sola persona |
| **LibreChat** | Pestaña «Memories» en Ajustes: ver, crear, editar y borrar; muestra el uso cuando hay un tope y avisa «Memory Storage Full»; memoria propia por agente, separada de la compartida ([librechat.ai/docs/features/memory](https://www.librechat.ai/docs/features/memory)) | **Adaptar** el aviso de tope: si la memoria del Manager tiene límite, decirlo en Memoria antes de que falle, no después |
| **Letta** | Dos bloques fijos en el prompt: `persona` (cómo es el agente) y `human` (qué sabe de la persona), que el agente lee y actualiza con herramientas ([docs.letta.com/guides/agents/memory-blocks](https://docs.letta.com/guides/agents/memory-blocks)) | **Adaptar** la separación: Perfil es la «persona» (la escribe la persona, el modelo no la toca) y Memoria es lo que sabe de vos (la escriben los dos). Que el modelo no pueda reescribir su propia personalidad es una garantía, no una limitación |

— `@designer` (Shared Terminal)
