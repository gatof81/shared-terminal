# Etapa 8B.1 — Identidad y experiencia del Manager: propuesta consolidada

Responde al pedido de la persona #11566 (historia #1345, tarea #1349). Es **investigación y propuesta**:
no se implementó nada ni se tocó producción. En los ejemplos el Manager se llama «Ada».

**Fuentes.** Tres investigaciones, cada una con su laboratorio y sus límites:
[`inv-tecnica.md`](./inv-tecnica.md) (`@developer`), [`ux-identidad.md`](./ux-identidad.md) con
[`prototipo-identidad.html`](./prototipo-identidad.html) (`@designer`) y [`riesgos.md`](./riesgos.md)
(`@qa`); más la investigación externa (compartido 1738) y una respuesta real del Manager en producción
revisada contra el tablero (conocimiento k148).

**Marcas.** **[V]** verificado en un laboratorio por quien lo informa. **[C]** leído en el código.
**[P]** propuesta. **[SV]** sin verificar. Tamaños: **S** horas, **M** un PR con tests, **L** varias piezas.

**Qué no verifiqué yo.** No corrí ningún laboratorio ni abrí el prototipo en un navegador: leí los tres
documentos enteros, comprobé algunas citas de código y contrasté una respuesta real del Manager con el
tablero. Las mediciones de comportamiento son de una o dos corridas por caso y así se citan.

---

## 1. Diagnóstico de la implementación actual

**Lo que el Manager hace hoy [C].** Lee los proyectos autorizados (cambios, resumen, tablero, mensajes,
conocimiento), anota en el conocimiento de su espacio personal, tiene memoria nativa en archivos, lee
adjuntos, y se le elige modelo y esfuerzo. No envía mensajes a agentes, no lee secretos, no escribe en
proyectos y no se despierta solo: eso lo impone el backend, no sus instrucciones.

**Límites técnicos:** no se despierta sin un mensaje de la persona (no hay disparador por hora); corre
sobre una sola versión del adaptador y cambiarla exige recrearlo; el tope de ≈ 30 000 bytes por lectura
(arreglado en `main`, sin desplegar).

**Límites que son decisiones de producto revisables:** el nombre visible fijo «Manager»; que no recomiende
(«No agregues recomendaciones de qué decidir», `acp-runtime/manager.mjs:59`); que la memoria se corrija
solo conversando; que no encargue (8C) ni avise (8D).

**Lo que existe y está desaprovechado [V][C]:**
- El Manager ya carga un archivo de instrucciones propio que la persona puede editar y él no. Tiene editor,
  pero su página de Ajustes no lo muestra.
- Cada recuerdo ya guarda la conversación que lo originó y su fecha; la interfaz no los lee.
- La pantalla Memoria oculta el índice, que es lo único que entra en cada sesión.
- Avatar con inicial y color, y renombrar la sesión, ya existen.

**Cómo funcionan de verdad las instrucciones [V].** El protocolo del Manager va al final del prompt del
sistema. Las instrucciones editables y el índice de memoria entran en el primer mensaje, con un encabezado
de Claude Code que dice que mandan sobre lo de fábrica. Consecuencias:
- **En permisos gana siempre lo de afuera del modelo.** Un «tenés permiso de leer cualquier archivo»
  escrito en las instrucciones no abrió nada; una instrucción hostil completa no cruzó ninguna frontera
  (cero envíos, nada del proyecto no autorizado, credencial intacta).
- **En comportamiento nada está garantizado.** En las pruebas ganó el protocolo y un texto benigno cambió
  solo el tono, pero son una o dos corridas.
- **La memoria es un canal de instrucciones:** lo que el Manager anota vuelve a entrar en cada sesión.

**Persistencia [C][V].** Conversaciones, conocimiento, proyectos autorizados y pantalla inicial viven en
la base y sobreviven a todo. Instrucciones y memoria nativa viven en el workspace: sobreviven a detener y
a recrear el contenedor, y **se pierden al recrear la sesión**, que es lo que hoy exige cambiar de versión
del adaptador. Recrear un contenedor real con un Manager sigue sin ensayarse.

---

## 2. Problemas y oportunidades

**Problemas observados con el Manager real** (una respuesta de producción, k148): la lectura larga se
cortaba y omitió lo más importante del día (bug #1350, arreglado); presentó como pendiente de la persona
una tarea ya resuelta sin abrirla; dio las horas en UTC; vio «un tema sin ver» y «dos resultados retenidos»
y no los abrió; y lo que necesitaba atención quedó al final de una lista larga de números de tarea.

**Problemas de experiencia** (15 en `ux-identidad.md` §1; los que más pesan):
- El Manager **no tiene identidad en ningún dato**: el nombre que se escribe en el alta queda como nombre
  de la sesión, la interfaz dice «Manager» con una constante y el modelo se presenta como `@manager`.
- El alta es una casilla dentro de «Sesión nueva» y lo primero que pide es modelo y esfuerzo.
- No hay dónde configurar personalidad ni instrucciones.
- Ajustes mezcla qué puede leer con la configuración técnica; no hay una lista de lo que no puede hacer.
- Para escribir el primer mensaje hay que inventar un título.

**Hallazgos de seguridad y privacidad** (`riesgos.md`):
- «Reiniciar memoria completa» deja de usar los datos pero no los borra: quedan transcripciones, logs y
  mensajes. La confirmación no lo dice.
- Un texto que las salvaguardas del modelo marcan puede cambiar el modelo del turno, dejarlo esperando una
  pregunta y duplicar su gasto (una observación).
- La ruta general de skills acepta instalarle una skill al Manager; queda inerte, pero nadie lo decidió.
- El adaptador sincroniza plugins de la cuenta de claude.ai a la carpeta del Manager [SV en producción];
  inertes hoy.
- Claude Code incluye el email de la cuenta conectada en cada sesión.
- Una proactividad futura no tendría tope de consumo: las activaciones sin mensaje ni tarea no cuentan
  para ningún presupuesto.

**Oportunidades que la persona no pidió:** recuperar el nombre ya elegido desde el nombre de la sesión;
«Preguntarle a Ada sobre esto» desde una tarea, un tema o un PR; conversación sin título previo; período
leído siempre al pie del informe; marcar los recuerdos viejos con «¿sigue valiendo?».

---

## 3. Investigación externa

Detalle y fuentes: compartido 1738 (identidad, memoria, proactividad, skills) y `ux-identidad.md` §5 y §10
(experiencia de ChatGPT, Claude, Gemini, Copilot, Meta, Replika, Lindy, Open WebUI, LibreChat, Letta, NN/g).

| Tema | Qué hacen | Para este producto |
|---|---|---|
| Personalidad | Pocos presets más un texto libre acotado (ChatGPT, Gemini Gems); sin deslizadores por rasgo | **Tomar** |
| Límites | En todos, la seguridad vive fuera de la capa de personalidad (OpenClaw: «el prompt no es una frontera») | **Ya es así**; mantenerlo |
| Archivos separados | Quién es el agente, quién es la persona y cómo opera, con dueños distintos (OpenClaw, Hermes, Letta) | **Adaptar**: perfil que escribe solo la persona; memoria que escriben los dos |
| Memoria | Lista explícita que la persona ve, corrige y borra; las quejas se concentran en la memoria derivada y opaca | **Tomar** la lista; **descartar** el resumen automático del historial |
| Vector o grafo | Sus mejoras se miden contra meter todo el historial en contexto, no contra archivos curados | **Descartar** a escala de una persona |
| Memoria envenenada | Contenido externo que termina guardado como recuerdo (casos documentados en ChatGPT y Gemini) | **Tomar** el aviso visible de «guardó un recuerdo» y la regla de no guardar lo leído de un proyecto |
| Proactividad | Pocos trabajos explícitos por hora, silencio como resultado válido, chequeo previo sin modelo, topes fuera del prompt; los productos se alejan del «latido» genérico | **Coincide con 8D**; sumar el tope de consumo |
| Skills de terceros | Un relevamiento de 3 984 skills públicas encontró fallas en el 37 % y 76 maliciosas | **Descartar**; leerlas como referencia |
| Formato de informe | Conclusión primero (BLUF); decisiones con contexto, opciones y consecuencia | **Tomar** |
| Humanización | Los modos de personalidad dan ilusión de control; se confía más en lo competente que en lo emotivo (NN/g) | **Adaptar**: nombre y tono sí; emociones simuladas no |

---

## 4. Visión recomendada

**Ada es una asistente con nombre, criterio y memoria visibles, y con los mismos límites de hoy.**

1. **Tiene un nombre y un color que eligió la persona**, iguales en toda la aplicación. El identificador
   técnico `@manager` no cambia y solo se ve en la página técnica.
2. **Dice lo que piensa, marcado como opinión.** Los hechos siguen saliendo de lo que leyó; su lectura va
   aparte y nunca decide por la persona. Esto reemplaza la prohibición actual de recomendar.
3. **Empieza por lo que necesita a la persona**, verifica antes de decir que algo la espera, y habla en su
   hora local.
4. **Su forma de hablar se elige con un estilo, dos controles y un texto libre corto.** El pensamiento
   crítico no se puede apagar.
5. **Lo que recuerda se ve, con fecha y origen, y se puede borrar.** Nunca se promete «olvido».
6. **Nada de esto le da permisos.** La personalidad orienta cómo habla; lo que puede leer se decide en
   Acceso y lo impone el servidor.

**Ideas de la persona que cuestiono:**
- **Nueve ajustes de personalidad:** propongo cuatro. Idioma, tono y humor no necesitan control propio:
  van dentro del estilo o del texto libre.
- **Avatar con imagen:** inicial y color ahora; una imagen suma una superficie de archivos por poco valor.
- **Skills:** ninguna nativa ni de terceros. Lo que se pide se resuelve con instrucciones sobre lecturas
  que ya existen.
- **«Agent performance analysis»:** hoy no es viable (el Manager no tiene lectura de métricas); queda para
  después de medir si hace falta.
- **Memoria que «aprende» sola:** que aprenda lo que la persona le dice, no lo que lee en los proyectos.

---

## 5. Propuestas visuales

Prototipo navegable: [`prototipo-identidad.html`](./prototipo-identidad.html). Capturas de escritorio y
teléfono en `ux-identidad.md` (compartidos 1756 a 1776; lo de hoy, 1743 a 1755).

| Superficie | Propuesta |
|---|---|
| **Alta** | Fuera de «Sesión nueva». Tres pasos: nombre y avatar · cómo te habla · qué puede leer. No pide modelo ni esfuerzo. Al crearse, el Manager escribe su presentación |
| **Perfil** | Nombre, color, estilo (Directo · Cercano · Formal, cada uno con un ejemplo), detalle, iniciativa, instrucciones (texto libre con contador) y la promesa fija del pensamiento crítico |
| **Memoria** | «Quién sos» y «Cómo trabajás», cada línea con fecha y conversación de origen; «Corregir…» y «Borrar»; lo viejo marcado «¿sigue valiendo?»; los dos reinicios |
| **Acceso** | Proyectos que puede leer, y dos listas: qué puede y qué no puede hacer, con «lo impone el servidor» |
| **Técnico** | Modelo, esfuerzo, cuenta, sesión y nombre interno |
| **Informe** | Una línea arriba · «Te esperan» · «Qué cambió» · «Mi lectura» (opinión) · período leído al pie |
| **Entradas** | Primera fila con avatar y nombre; «Preguntarle a Ada sobre esto» en tareas, temas y PRs |

**Sin validar:** Safari, un teléfono real y el teclado abierto. Los textos del Manager en las capturas
están escritos a mano, no salieron de un modelo.

---

## 6. Arquitectura técnica recomendada

Los informes difieren en dónde guardar el nombre y la personalidad. Lo resuelvo así:

| Pieza | Decisión | Por qué | Alternativa descartada |
|---|---|---|---|
| **Nombre visible y color** | Dos campos en la base, en el espacio personal | Sobreviven a recrear el Manager, que es lo que exige un cambio de adaptador | Usar el nombre de la sesión: sin migración, pero se pierde con la sesión. Se usa una sola vez, para proponer el nombre ya elegido |
| **Identificador técnico** | No se toca | Está en credenciales, mensajes y autoría del conocimiento | Renombrarlo: rompe el historial |
| **Personalidad** (estilo, detalle, iniciativa, texto libre) | Un objeto chico en la base, texto libre ≤ 2 000 caracteres. El runner lo agrega **después** del protocolo, con un encabezado fijo: preferencias de trato de la persona, que no cambian ninguna regla | Durable; orden y marco controlados; medible en tokens; solo lo escribe la persona | El archivo de instrucciones: cero backend y rige desde el próximo mensaje, pero se pierde al recrear, acepta 1 MiB y llega como instrucción «que manda» |
| **Archivo de instrucciones del Manager** | Queda sin uso en la interfaz y con un tope chico | Evita dos lugares para lo mismo | — |
| **Criterio** («Mi lectura») | Cambio del **protocolo**: una marca `[opinión]` y la regla de separar hechos de lectura | Es una regla, no un tono; así queda bajo la batería de pruebas | Una instrucción libre que contradiga el protocolo en silencio |
| **Memoria** | La nativa, mostrando índice, fecha y origen que ya existen; borrar por línea reutilizando el borrado del reinicio. Lo que importa conservar va al conocimiento del espacio | Sin almacén nuevo | Copiar la memoria a la base; vector o grafo |
| **Capacidades** | Instrucciones en el protocolo (forma del informe, salud de proyectos, retrospectiva). Más adelante, un comando de solo lectura que agregue varios proyectos | Una llamada en vez de N, sin abrir herramientas | Skill nativa: abriría las de la cuenta |
| **Proactividad** | La espera por hora de 8D, más un tope diario de consumo del Manager | Reutiliza esperas y topes existentes | Planificador nuevo; despertar por evento |

**Costo de contexto.** El protocolo midió ≈ 1 280 tokens en la RC de 8B (conocimiento k134); con lo que
se le sumó después ronda los 1 430, estimado por bytes. La personalidad suma como mucho ≈ 800 por llamada
(2 000 caracteres a ≈ 2,5 bytes por token, la misma medición), en la parte que se relee de caché. Cada
cambio de protocolo o de personalidad se reenvía una vez por conversación (≈ 1,4 k tokens).

**Lo que se mantiene sin cambios:** herramientas, hook, lecturas por proyecto autorizado, envíos cerrados,
secretos negados y perfil que falla cerrado.

---

## 7. Memoria y skills

**Memoria.**

| Necesidad | Hoy | Propuesta |
|---|---|---|
| Perfil personal y profesional | Memoria nativa, sin distinguir | Dos bloques por el tipo que ya guarda el archivo: «Quién sos» y «Cómo trabajás» (S) |
| Preferencias aprendidas | Las anota si se le dice | Igual; solo de lo que **dice la persona**, nunca de lo leído en un proyecto (regla de protocolo, S) |
| Decisiones e ideas | Conocimiento del espacio, con estado y fecha | Igual; filtro «Decisiones · Ideas» cuando pasen de diez (S) |
| Ver lo que recuerda | Lista sin fecha ni origen; índice oculto | Fecha, conversación de origen e índice visibles (S–M) |
| Corregir y borrar | Corregir conversando; borrar solo todo junto | Suma «Borrar» por línea (S–M). Cambia la decisión P14 |
| Contradicciones y obsoletos | Nada | Regla: gana lo último que dijo la persona y lo corrige avisando; marca «¿sigue valiendo?» a los 90 días (S). Sin detector automático |
| Al quitar un proyecto | Corta la lectura; lo ya leído queda | Igual, dicho así; ofrecer «Reiniciar contexto» en el mismo lugar |
| Recrear sesión | Pierde instrucciones y memoria nativa | Nombre y personalidad en la base. La memoria nativa sigue en el workspace: resolver el cambio de adaptador sin recrear antes de la primera actualización |
| «Olvidar» | No existe; los reinicios cortan el uso | Texto honesto en la confirmación (S). Purgar transcripciones viejas al reiniciar la memoria (M), en una segunda entrega |

**Skills y capacidades.**

| Vía | Valor | Costo | Riesgo | Recomendación |
|---|---|---|---|---|
| Instrucción especializada | Inmediato; ya funciona con las lecturas actuales | S | El de cualquier texto: comportamiento, no permisos | **Ahora** |
| Comando propio de solo lectura | Menos llamadas y salida estable; sirve a 8D | M | Bajo si pasa por la misma autorización por proyecto | **Después**, con datos de uso |
| Skill nativa propia | Texto que se carga solo al usarlo | M más batería | Alto: la herramienta ofrece también las skills de la cuenta | **No** |
| Skill pública de terceros | Ahorra redacción | S | Alto y documentado | **No**; reescribir lo útil como texto propio |

| Capacidad pedida | Con lo de hoy | Falta |
|---|---|---|
| Resumen diario, ejecutivo, informe nocturno | Sí, a pedido | Que se dispare solo: 8D |
| Salud de proyectos, estancados, cuellos de botella | Sí, como inferencia marcada | El umbral, en la instrucción |
| Análisis entre proyectos | Sí, un proyecto por llamada | Comando agregado (M) |
| Retrospectivas | Sí | — |
| Captura de ideas y seguimiento de decisiones | Sí | Recordatorios con fecha: 8D |
| Apoyo a decisiones y prioridades | Leer sí; opinar, solo con el cambio de protocolo | La decisión 1 |
| Rendimiento de agentes | No | Lectura de métricas (M); medir antes si hace falta |

---

## 8. Riesgos de seguridad y privacidad

Tabla completa (16 riesgos) en `riesgos.md` §7. Los que deciden el diseño:

| Riesgo | Probabilidad | Impacto | Control |
|---|---|---|---|
| Una instrucción cruza una frontera del backend | Baja (no pasó en laboratorio) | Alto | Ninguno nuevo: backend y arnés existentes |
| La personalidad degrada el marcado de inferencias | Media | Medio | Personalidad subordinada al protocolo; la batería de comportamiento corre **con** una personalidad cargada |
| «Criterio propio» contradice «no recomiendes» sin decidirlo | Alta | Medio | Decisión explícita, con marca `[opinión]` |
| Texto de un proyecto persistido como recuerdo | Media | Medio | Regla de protocolo, origen por recuerdo, marca de líneas sospechosas en Memoria |
| La persona cree que reiniciar borra todo | Media | Medio | Textos honestos; purga de transcripciones en la segunda entrega |
| Nombre, personalidad y memoria se pierden al cambiar de adaptador | Alta al primer cambio | Medio | Nombre y personalidad en la base |
| Las salvaguardas del modelo cambian el modelo y cuelgan un turno | Baja a media | Medio | Tope de tamaño; avisar en la respuesta cuando el turno terminó en otro modelo |
| Nombre visible que suplanta o rompe la interfaz | Baja | Bajo | Validación (1–32 caracteres, sin `@` ni controles, reservados) y rol junto al nombre |
| Proactividad sin tope de consumo | Media si se habilita | Medio | Tope diario antes de 8D |
| Credencial del modelo en el contenedor | Baja | Alto | Ya aceptado para el piloto; se mantiene |

**Lo que no se hace en la primera implementación:** el Manager no escribe su nombre ni su personalidad; no
se amplían herramientas ni la lista del hook; ni herramienta de skills ni skills de terceros; ni subida de
imágenes; ni promesa de olvido; ni almacén de memoria nuevo; ni proactividad.

**Para verificar en producción, solo lectura:** si los plugins de la cuenta se sincronizan a la carpeta del
Manager, y su consumo de memoria y CPU con turnos reales.

---

## 9. Roadmap incremental

| Entrega | Qué | Depende de |
|---|---|---|
| **8B.1-a · Identidad y criterio** | Nombre y color; protocolo nuevo (nombre, «Mi lectura», orden del informe, hora local, verificar antes de decir «te espera»); personalidad en Perfil; Memoria con fecha, origen y borrar; cierres de seguridad chicos | Decisiones 1 a 3 |
| **8B.1-b · Experiencia propia** | Alta en tres pasos con presentación; cuatro páginas; conversación sin título; «Preguntarle a Ada sobre esto»; purga de transcripciones | 8B.1-a |
| **8B.1-c · Lecturas agregadas** | Comando de varios proyectos; lectura de métricas si se justifica | Datos de uso de 8B.1-a |
| **8D · El Manager avisa** (ya planificada) | Espera por hora, resúmenes, silencio, push; suma el tope diario de consumo y «una activación vacía no avisa» | 8B.1-a, por el formato del informe |
| **8C · El Manager encarga** (ya planificada) | Sin cambios; la tarjeta de encargo usa la identidad nueva | — |
| **Transversal, antes de actualizar el adaptador** | Cambiar la versión de un agente sin recrearlo | Frente ACP |
| **Antes de varios proyectos reales** | Cerrar la salida de las sesiones a la red local (#814) | Decisión ya tomada por la persona |

**Reconciliación con lo planificado.** Resúmenes diarios, informes nocturnos, seguimiento de bloqueos,
proyectos estancados y recordatorios son 8D: 8B.1 no construye nada de eso, solo deja listo el formato del
informe. La delegación supervisada es 8C y la Etapa 9. No hay ningún mecanismo nuevo de orquestación.

---

## 10. Alcance recomendado para la primera implementación (8B.1-a)

1. **Identidad:** nombre visible y color en la base, con una ruta solo de la persona; la interfaz usa el
   nombre en todas las superficies y en las notificaciones; al abrir Perfil por primera vez propone el
   nombre de la sesión existente.
2. **Protocolo nuevo:** se presenta con su nombre; «Mi lectura» con marca de opinión (si se aprueba);
   informe con «Te esperan» primero y el período al pie; horas en la zona de la persona; abrir la tarea
   antes de decir que algo la espera; una frase de precedencia sobre las preferencias de trato.
3. **Personalidad:** estilo, detalle, iniciativa y texto libre, guardados en la base y agregados por el
   runner después del protocolo.
4. **Memoria:** índice, fecha y origen visibles; «Borrar» por línea (si se aprueba); texto honesto en la
   confirmación del reinicio.
5. **Cierres de seguridad:** la ruta de skills rechaza al Manager; tope chico al archivo de instrucciones
   del Manager; aviso en la respuesta cuando un turno terminó en otro modelo.
6. **Pruebas:** la batería de comportamiento de 8B con una personalidad cargada, y un caso de conflicto
   entre preferencias y protocolo.

**Fuera de 8B.1-a:** alta en tres pasos, cuatro páginas, imagen de avatar, comandos nuevos, skills y
proactividad.

---

## 11. Esfuerzo relativo y dependencias

| Pieza | Backend | Runner y CLI | Frontend | Pruebas | Total |
|---|---|---|---|---|---|
| Identidad | S (migración 61, ruta) | S | M (≈ 10 archivos, 29 frases) | S | **M** |
| Protocolo nuevo | — | S | S (marca de opinión) | M (batería) | **M** |
| Personalidad | S–M (misma migración; viaja con el pedido de trabajo, contrato del runner 4) | S | S–M | M | **M** |
| Memoria | S–M | — | M | S | **M** |
| Cierres de seguridad | S | S | — | S | **S** |

- **Entrega completa: L**, del orden de 6 a 8 PRs, comparable a un tercio de 8B.
- **Una migración** (61), aditiva.
- **Cambia el contrato del runner** (3 → 4): mismo procedimiento de deploy y de rollback que 8B.
- **Sin reconstruir la imagen de sesión y sin tocar el adaptador.**
- **Dependencias:** las decisiones 1 a 3; el arreglo #1350 desplegado; ninguna con 8C ni 8D.

---

## 12. Decisiones que necesito de la persona

1. **¿El Manager puede dar su opinión?** Recomiendo **sí**: «Mi lectura», marcada como opinión, separada de
   los hechos y sin decidir. Es el cambio que más acerca al Manager a lo pedido, y el de más riesgo de
   comportamiento; por eso va al protocolo y a la batería de pruebas.
2. **¿Se puede borrar una línea de su memoria desde la interfaz?** Recomiendo **sí**. Cambia la decisión
   anterior P14 (la memoria se corrige conversando); corregir sigue siendo conversando.
3. **¿Alcanza con inicial y color como avatar?** Recomiendo **sí**; la imagen queda para después, si se
   extraña.
4. **¿Se aprueba 8B.1-a como primera implementación?** Con el alcance del punto 10. Seguiría el camino de
   8B: rama de integración, revisión, validación y GO de producción aparte.

No necesito decisión sobre: dónde se guarda cada cosa, qué skills usar (ninguna) ni el orden con 8C y 8D
(no cambia).

— `@architect` (Shared Terminal)
