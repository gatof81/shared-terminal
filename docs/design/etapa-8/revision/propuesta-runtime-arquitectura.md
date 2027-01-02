# Arquitectura y runtime del Manager · Propuesta consolidada

Tarea #1814 (historia #1810, épica #1808), por el pedido de la persona #15304. Responde, en su
orden, los diez entregables de su §10. **Solo investigación y diseño: no se instaló ni se ejecutó
ninguna alternativa, no se gastó nada y nada de lo que se propone está autorizado.** En los
ejemplos el Manager es «Ada». Fecha: 2027-01-02.

**De dónde sale cada cosa**

| Documento | Autor | Qué tiene |
| --- | --- | --- |
| `inv-runtime-alternativas.md` (PR #1590) | `@architect` | Las cinco alternativas con documentación oficial, costos, jerarquía, enrutamiento, intercambios autónomos |
| `inv-runtime-actual.md` (PR #1589) | `@developer` | Qué usa hoy el Manager de su sesión, con anclas al código; qué se iría y qué habría que mantener |
| `lab-runtime-diseno.md` (PR #1592) | `@qa` | El laboratorio comparativo: brazos, fases, medidas, costo |

Los tres PR están aprobados por su revisor y sin mergear a la fecha.

Marcas: **[D]** documentado por el proveedor (enlaces en `inv-runtime-alternativas.md` §9) ·
**[M]** medido, en el código o en un laboratorio publicado · **[I]** inferido, sin comprobar ·
**[SV]** sin verificar.

## 0. En una pantalla

**La respuesta corta: continuar con el runtime de hoy y adaptarlo. No reemplazarlo.**

1. **El runtime no es lo que limita la experiencia.** Lo que la persona notó viene del modelo de
   datos, de las instrucciones y de reglas del backend. Ningún SDK lo arregla **[M]**.
2. **El Manager usa muy poco de su sesión:** el bucle del modelo, la transcripción, la compactación
   y la memoria. El contenedor, la terminal, el checkout, las skills y el hook los arrastra por
   haber nacido como agente de programación **[M]**.
3. **Sus herramientas ya son rutas del backend, con las barreras del lado del backend.** El shell
   es solo la forma en que las llama **[M]**.
4. **Adaptación que recomiendo:** que llame herramientas tipadas en vez de escribir comandos en un
   shell, y soltar lo que arrastra y no cuesta una migración. Mismo modelo, misma suscripción, sin
   gasto.
5. **Reemplazar el runtime no simplifica:** saca 700–900 líneas de defensa y obliga a mantener
   700–1 300 de comportamiento (transcripción, compactación, memoria) que hoy hace un producto que
   se actualiza solo **[I]**.
6. **La suscripción de Claude solo sirve con Claude Code por dentro** (lo de hoy o el Agent SDK).
   Un agente propio, Vercel u OpenAI exigen clave de API y se pagan por uso **[D]**.
7. **El costo por uso sería bajo:** ≈ 0,03 USD por turno conversando, a precio de lista **[M + D]**.
   Los planes Max y Ultra incluyen crédito mensual de API; Pro no **[D]**. No sé qué plan tiene la
   persona.
8. **Prueba mínima que propongo:** comparar hoy, hoy con herramientas tipadas y el Agent SDK
   directo, en una pasada chica. ≈ 3,6 M tokens del plan, sin gasto en dinero. Todo lo demás son
   ampliaciones que decide la persona.
9. **La jerarquía persona → Ada → responsable → especialistas ya existe casi entera.** Faltan dos
   cambios chicos.
10. **La continuidad cambia en una línea:** el backend elige el tema cuando es inequívoco; Ada
    elige de una lista solo si hay varios. Lo demás queda igual y **no depende del runtime**.
11. **Qué haría cambiar la recomendación:** que el laboratorio muestre una diferencia grande a
    favor del Agent SDK directo, o un cambio en las condiciones de la suscripción (§9).

Las decisiones que necesita la persona están al final (§11): siete, cada una de una línea.

## 1. Comparación objetiva de alternativas

Detalle, con los quince criterios uno por uno: `inv-runtime-alternativas.md` §2 y §3.

| | Qué es para nosotros | ¿Suscripción? | Lo decisivo |
| --- | --- | --- | --- |
| **A** · Claude Code + ACP | Lo de hoy | Sí **[D]** | Nada que construir. Arrastra piezas de agente de programación **[M]** |
| **B** · Agente propio sobre la API | Un bucle en el backend | No: clave de API **[D]** | Único que saca Claude Code. Segundo runtime a mantener **[I]** |
| **C** · Claude Agent SDK | Lo de hoy sin el adaptador ni el runner | Sí, para uso propio **[D]** | Lanza el mismo binario como subproceso **[D]**: misma huella, misma cuenta |
| **D** · Vercel AI SDK | B con una librería para el bucle | No **[D]** | Solo ESM; nuestro backend es CommonJS **[D]**. No guarda ni compacta |
| **E** · OpenAI Agents SDK | B con otro proveedor | No **[D]** | Cambia el modelo: obliga a repetir toda la batería. Trazas hacia OpenAI por defecto **[D]** |

Tres conclusiones:

- **Ninguna trae lo que Shared Terminal ya tiene:** guardar la conversación, despertar por eventos,
  permisos, límites. En las cinco eso sigue siendo el backend **[M]**.
- **«Agents as Tools» valida el diseño actual.** Un encargo ya es eso: el equipo recibe solo el
  texto de Ada y su respuesta vuelve a Ada. La nuestra es la versión durable (un equipo tarda
  horas, no segundos). No justifica adoptar el SDK (`inv-runtime-alternativas.md` §3.7).
- **D y E quedan fuera de la prueba.** D es B con una dependencia; E mezcla modelo y runtime y no
  deja atribuir nada.

## 2. Arquitectura mínima recomendada

**Continuar con A y adaptarlo en dos cosas.** Ninguna cambia el modelo, la cuenta ni el backend.

**Adaptación 1 · Herramientas tipadas en vez de shell.**

- Hoy Ada escribe `st changes "Tienda" --since 7d` y lee texto; un hook decide si el comando pasa.
- Con la adaptación llama `cambios(proyecto, desde)` y recibe datos con forma. Es un servidor MCP
  de `st` que registra el runner, sin `Bash` (≈ 15 herramientas sobre las rutas que ya existen)
  **[M: `inv-runtime-actual.md` §2.1]**.
- Da lo que la persona pidió en su §5: herramientas chicas con contratos claros, errores con forma
  y un modelo que no ve comandos.
- **Es una hipótesis hasta medirla [I]:** es el brazo A1 del laboratorio.

**Adaptación 2 · Soltar lo que arrastra y sale gratis.**

- La sincronización del checkout en cada turno, que hoy termina en «no es un repositorio»
  **[M]**.
- La instalación de skills que después se borran **[M]**.
- El envío por nombre de agente y la lista completa de agentes (§2 de la jerarquía, abajo).
- El contenedor **se queda**: sacarlo pide una migración y mover la credencial de Claude, y lo
  medido no lo justifica **[I]**. La huella del Manager todavía no está medida **[SV]**.

**La jerarquía: persona → Ada → responsable del proyecto → especialistas**

- Ya existe: un responsable por proyecto, el encargo al proyecto, el reparto interno del
  responsable, y ningún equipo depende de Ada **[M]**.
- Cambio 1: Ada encarga **solo a un proyecto**. Se retira escribirle a un agente por nombre.
- Cambio 2: Ada ve **una fila por proyecto** (propósito, si tiene responsable, si puede encargar,
  si está disponible, qué espera a la persona), no los agentes del equipo.
- Regla de reparto: los hechos registrados los lee Ada directo; lo que pide conocer el proyecto va
  al responsable. Despertar a un responsable cuesta ≈ 49 k tokens por encargo **[M]**.
- **Ada no es intermediario obligatorio.** Un proyecto funciona con Ada apagada; lo formal va del
  equipo a la persona sin escala; entre proyectos se habla de responsable a responsable.

Detalle: `inv-runtime-alternativas.md` §4.

## 3. Qué infraestructura existente reutilizaríamos

Toda. Con la recomendación no se agrega ningún servicio, proceso, cola ni tabla **[M/I]**.

- **Backend del Manager entero:** el envío con sus barreras, la espera conjunta y el borrador de
  8C.1, «qué cambió», avisos, resumen, Perfil.
- **Cola y reclamo:** orden, reintento sin repetir efectos, recuperación de un turno incierto.
- **Eventos:** la respuesta de un proyecto despierta a Ada por un disparador; los avisos no usan el
  modelo.
- **Runner, adaptador y login de la cuenta**, como hoy.
- **Interfaz de las conversaciones.**
- **Las rutas**, que pasan a ser también las herramientas tipadas.

## 4. Qué complejidad podríamos eliminar

**Con la adaptación recomendada [I]:**

- La lista de subcomandos del hook y sus pruebas (parte de 139 + 250 líneas **[M]**). El hook de la
  memoria queda.
- Probablemente el paginado de lecturas largas, que existe por un límite de `Bash`. Qué límite
  tiene una herramienta MCP no está verificado **[SV]**.
- La sincronización de checkout y el ida y vuelta de skills, para el Manager.
- Jerga: Ada deja de ver comandos, agentes y números.

**Con un reemplazo del runtime (no recomendado) [I, de `inv-runtime-actual.md` §2.2–§2.3]:**

- Se van 700–900 líneas: hook, lista de adaptadores admitidos, purga en disco, la batería por
  versión del adaptador.
- Entran 700–1 300 líneas más sus pruebas: bucle, herramientas, transcripción, compactación,
  memoria. Y una migración.
- **No es una reducción: es cambiar defensa por comportamiento.** Y el runner sigue igual para
  todos los demás agentes.

## 5. Costos y mecanismos de autenticación

Detalle y citas textuales: `inv-runtime-alternativas.md` §2.

**Autenticación [D]**

- **A y C:** la suscripción de Claude, con el login de la cuenta. Es lo de hoy.
- **B, D y E:** clave de API, facturación por uso. No hay forma oficial de usarlas con una
  suscripción. El login de un plan de ChatGPT tampoco alcanza al Agents SDK.
- **Puente oficial:** los planes Max y Ultra de Claude incluyen crédito mensual de API (100 y
  200 USD); Pro no. Va con una clave aparte, no se acumula, y al agotarse los pedidos se detienen
  sin cobrar al plan.

**Costo, a precio de lista de Opus 5.5, con los tokens medidos por `@qa` [M + D]**

- Seis escenarios completos (30 turnos de Ada): **≈ 0,90 USD** con la caché caliente. Techo sin
  caché: entre 4 y 5 USD según cómo se calcule.
- Por turno: ≈ 0,03 USD conversando; 0,10 a 0,18 USD en lecturas amplias de estado.
- Con Sonnet 5.5, la mitad.
- **El costo mensual no está calculado:** falta cuántos turnos hace la persona por mes **[SV]**.

**Con A y C no hay gasto en dinero, pero los tokens salen del plan**, que Ada comparte con los
agentes de los proyectos.

## 6. Riesgos y limitaciones

- **Condiciones de la suscripción (A y C).** El uso personal entra en lo que Anthropic describe,
  pero ninguna página lo nombra. En junio de 2026 anunció cambios al uso del SDK con suscripción y
  los pausó **[D]**. Si cambian, la salida es B con el crédito del plan o con clave.
- **Dependencia de una versión del adaptador.** Ada abre sesión solo con la versión probada; cada
  versión nueva pide repetir una batería **[M]**. La adaptación no lo quita.
- **Las herramientas tipadas pueden no mejorar nada.** Es lo que mide la prueba.
- **Traducir el protocolo** a nombres de herramienta es tocar un texto recién validado: hay que
  repetir las protecciones.
- **Lo que esta investigación no puede dar:** nada se ejecutó; la huella del Manager, su consumo
  mensual y la calidad de una compactación propia no están medidos **[SV]**.
- **Con n de 3 a 10 por escenario, el laboratorio ve diferencias grandes, no chicas** **[I]**.

## 7. Compatibilidad con Colaboración entre proyectos y con la ejecución distribuida

- **Colaboración entre proyectos:** comparte con el Manager la pieza de continuidad (el tema
  derivado de un pedido) y el camino de vuelta, si algún día se abre. No pasa por Ada. Ninguna
  alternativa de runtime la toca **[M: `reconciliacion.md` §3]**.
- **Ejecución distribuida:** el runner ya habla con el backend por rutas (reclamo, resultado,
  actividad) **[M]**, así que dónde corre la sesión de Ada no condiciona el diseño **[I]**. La
  ficha de un proyecto (§10.3) es un dato del proyecto, no de una sesión ni de un host.
- **Otros proyectos de la persona:** aparecen para Ada cuando ella los autoriza en su lista, sin
  tocar instrucciones **[M]**.

## 8. Diseño del laboratorio comparativo

Detalle: `lab-runtime-diseno.md`.

**Brazos.** Cada paso cambia una sola cosa:

- **A0:** hoy, con el protocolo nuevo.
- **A1:** hoy con herramientas tipadas. Aísla las herramientas.
- **C:** Agent SDK directo, con las mismas herramientas. Aísla el runtime. (Un brazo intermedio,
  C′, separa el runtime del prompt de Claude Code solo si A1 y C difieren.)
- **B:** bucle propio sobre la API. Condicional.

**Mismos escenarios** de la línea base, más una prueba de memoria nueva, y las siete protecciones.
**Mismas herramientas** de backend en todos. Los factores modelo, instrucciones, memoria y
arquitectura se miden con variantes de A0 que no piden construir nada.

**Prueba mínima que se propone: fases 0 y 1.**

- Fase 0: comprobar que los brazos son iguales en todo lo demás, sin llamar al modelo.
- Fase 1: una pasada chica de A0, A1 y C, y la huella de cada uno.
- **Consumo: ≈ 3,6 M tokens de Ada, del plan. Sin gasto en dinero.**
- Hay que construir tres piezas, **solo en `experiments/`, nunca en el producto**: el servidor de
  herramientas, el conductor del SDK y cambios al arnés.

**Ampliaciones, que decide la persona después de ver la fase 1:**

- Fases 2 y 3 (batería completa y factores): hasta ≈ 39 M tokens de Ada en total, unas tres veces
  lo que gastaron los laboratorios de esta revisión.
- B: ≈ 1,2 USD la pasada chica y ≈ 6,5 USD la batería, con una clave de API suya o con el crédito
  de su plan.

**Lo que el laboratorio no puede simular:** el enrutamiento nuevo, la fila por proyecto, los
intercambios autónomos, la compactación y la carga de producción.

## 9. Recomendación: continuar, adaptar o reemplazar

**Adaptar.** Continuar con Claude Code + ACP, pasar a herramientas tipadas si la fase 1 lo
sostiene, y soltar lo que se arrastra sin migración (§2).

Por qué:

- Lo que Ada usa de verdad (bucle, transcripción, compactación, memoria) hoy funciona y lo mantiene
  otro **[M]**.
- Es la única opción sin gasto, sin segundo runtime y sin tocar la cuenta.
- La mejora que se busca (contratos claros, sin shell) no depende de cambiar de runtime **[I]**.

**Condición para adoptar las herramientas tipadas:** en la fase 1, A1 no falla ninguna protección
y no resuelve menos ni gasta claramente más que A0.

**Qué dato la haría cambiar a «reemplazar solo el runtime»:**

- **Hacia C (Agent SDK directo):** que C resuelva más escenarios o converse claramente mejor que
  A1, con rangos que no se tocan; o que la huella de Ada con A resulte un problema real en el host.
- **Hacia B (bucle propio):** que Anthropic cambie las condiciones de la suscripción para Claude
  Code o el SDK; o que el laboratorio muestre que Claude Code mismo empeora la conversación (C
  contra B), con el gasto aprobado.
- **Si A1 y C salen parecidos**, que es lo que espero **[I]**, la recomendación queda como está.

## 10. Impacto sobre la propuesta de continuidad

**Estado real hoy**

- Backend de 8C.1 (espera conjunta, tipos, ejecución con confirmación): en `main` (PR #1580).
- Instrucciones nuevas con el párrafo de 8C.1: PR #1591, abierto.
- Criterio visual definitivo de 8C.1: PR #1588, abierto.
- **Continuidad y pendientes (paso 4): sin implementar, a la espera de que la persona vea este
  documento.**

### 10.1 Qué cambia

- **Enrutamiento.** La propuesta decía «un envío que nombra un encargo existente cae en su tema».
  Pasa a ser: **el backend elige el tema cuando es inequívoco** (el turno nace de la respuesta de
  un equipo, la persona marcó el asunto en la interfaz, o hay un solo encargo vivo a ese proyecto
  en la conversación). **Con varios, no se envía nada:** vuelve una lista corta y Ada elige de ahí
  o le pregunta a la persona. El primer caso y el tercero salen de lo que el backend ya guarda, por
  columnas indexadas **[M: `inv-runtime-actual.md` §3]**. El segundo no existe todavía: hay que
  construirlo en la interfaz y en la ruta del mensaje. El responsable sigue resolviendo lo interno
  de su proyecto.
- **Destino.** Ada escribe solo a un proyecto.
- **Tope.** Lo que Ada contesta sola baja de 5 a 2 por mensaje y asunto (ya estaba sugerido).

### 10.2 Qué queda igual

- El encargo es el tema del proyecto destino; sin entidad nueva.
- Una sola pieza de continuidad, común con Colaboración entre proyectos.
- A lo sumo un tema nuevo por mensaje de la persona y proyecto.
- La pregunta formal se ve en la conversación y la contesta la persona.
- Las migraciones chicas previstas y todas las protecciones.
- **No depende del runtime ni espera al laboratorio.**

### 10.3 Tres propuestas nuevas, ninguna autorizada

**Pendiente único.**

- Una pregunta de un equipo **ya es una sola fila**: la tarjeta del proyecto y Pendientes leen la
  misma, y una segunda respuesta se rechaza **[M]**.
- Falta dibujarla en la conversación con Ada y contestarla por la misma ruta, con la sesión de la
  persona. Ada no gana ningún permiso. **Sin migración.** Ya estaba en el paso 4.
- Falta que el borrador de ejecución de 8C.1 aparezca también en Pendientes. Chico, sin migración
  **[I]**.
- **El GO de un deploy no es una fila:** es un mensaje en el chat de operaciones. Unificarlo toca
  la verificación de producción. **Recomiendo dejarlo donde está.**
- Límite: una pregunta cuyo turno se perdió se ve pero ya no se puede contestar **[M]**.

**Descubrimiento de capacidades.**

- Hoy un proyecto guarda nombre, responsable, instrucciones y rama; no guarda propósito **[M]**.
- Propuesta: **una columna de texto corto por proyecto** («para qué es y qué sabe hacer»). Es una
  migración chica que solo agrega; puede ir con la de continuidad.
- La disponibilidad se deriva de lo que ya existe, sin guardar nada.
- Un proyecto nuevo aparece para Ada cuando la persona lo autoriza, sin tocar instrucciones.
- **No propongo** que Ada vea proyectos que la persona no le autorizó: ampliaría lo que lee.
- Decisión de permisos: quién escribe ese texto, la persona o también el responsable.

**Intercambios autónomos entre Ada y un responsable.**

- **Paso 1, sin cambio de backend:** cuando la respuesta de un equipo trae una duda, Ada puede
  contestarla en ese mismo intercambio. El backend ya lo permite **[M]**; hoy el protocolo le dice
  que se lo proponga a la persona. Pide: cambiar el protocolo, el tope de 2, y que lo que Ada diga
  vaya marcado con su procedencia («lo dijo la persona» o «lo supone Ada»), que es una columna ya
  prevista en la migración de continuidad.
- **Paso 2, amplía permisos:** que un responsable le pregunte a Ada fuera de su respuesta. Hoy
  está cerrado por diseño. **Riesgo alto:** un agente de un proyecto podría preguntar por otro
  proyecto **[M: `inv-runtime-actual.md` §4]**. Si se abriera, solo desde el tema de un encargo, y
  Ada contestaría **solo con lo que la persona dijo de ese asunto y con datos de ese mismo
  proyecto**. Esto corrige mi documento anterior, que admitía datos de cualquier proyecto
  autorizado.
- **Lo que no cambia en ningún caso:** nada de lo que Ada dice por su cuenta lleva autoridad.
  Alcances, preguntas formales, GO y secretos siguen teniendo una sola puerta: la sesión de la
  persona.
- Límites, todos contadores del backend: 2 seguidas por asunto, una pregunta abierta a la vez, el
  tope diario que ya existe.

Detalle: `inv-runtime-alternativas.md` §5 y §6; `inv-runtime-actual.md` §3 a §6.

## 11. Decisiones que necesita la persona

Cada una se contesta con una línea.

1. **¿Aprobás la prueba mínima** (fases 0 y 1: tres brazos, ≈ 3,6 M tokens de tu plan, sin gasto,
   todo en `experiments/`)? Recomiendo: sí.
2. **¿Qué plan de Claude tenés** (Pro, Max o Ultra)? Define si B podría probarse sin gasto.
3. **¿Dejamos B fuera por ahora?** Recomiendo: sí; se decide con la fase 1 a la vista.
4. **¿Seguimos con la continuidad (paso 4) sin esperar al laboratorio**, con el enrutamiento
   ajustado? Recomiendo: sí.
5. **¿Ada encarga solo a proyectos y ve una fila por proyecto, con un texto corto de propósito**
   (una columna más en la migración de continuidad)? Recomiendo: sí, escrito por vos.
6. **¿El borrador de ejecución aparece también en Pendientes, y el GO de deploy queda donde
   está?** Recomiendo: sí.
7. **¿Puede Ada contestar sola una duda de un equipo dentro del mismo pedido** (paso 1: tope de 2,
   marcado como informativo)? Recomiendo: sí, con la continuidad. **El paso 2 (que un equipo le
   pregunte a Ada) recomiendo no abrirlo todavía.**

El deploy de cada pieza de backend sigue necesitando tu GO.

## Qué no se verificó

- Ninguna alternativa se instaló ni corrió. Las estimaciones de líneas son de `@developer`, sin
  verificar; las de consumo del laboratorio, de `@qa`, escaladas sobre medidas previas.
- El plan de la persona, su consumo mensual y la huella del Manager.
- Que las herramientas tipadas mejoren algo, y el límite de salida de una herramienta MCP.
- Que el adaptador deje cargar las herramientas de entrada y no diferidas.
- Condiciones y precios son de terceros y pueden cambiar: releer la fuente antes de decidir un
  gasto.
- Nada en producción ni en un iPhone.

— `@architect` (Shared Terminal)
