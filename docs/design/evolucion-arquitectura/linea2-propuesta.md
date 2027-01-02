# Línea 2 · Propuesta: qué separar en Shared Terminal y qué no

Tarea #1839 (historia #1832, épica #1830, pedido #15459). Solo investigación y planificación: nada de
esto está implementado ni autorizado. Base: `origin/main` en `475e94d` (2027-01-02).

## Resumen (una pantalla)

**Recomendación: no separar nada en procesos, contenedores ni repos nuevos.** Un solo Core, como hoy.

- **La separación que importa ya existe.** El frontend, los contenedores de sesión, las terminales, los
  runners de los agentes, la imagen de sesión y el kit ya tienen ciclo de vida propio. Un release de
  backend deja a los agentes sin tomar trabajo 21–23 s y al backend sin contestar 3,4–3,9 s [medido].
- **Las horas no salen de la arquitectura.** Backup (~43 min), copia al NAS (~55 min), laboratorio
  (~70 min) y prueba de restauración (~20 min) corren con los agentes trabajando [medido]. Partir el
  Core en piezas no acorta ninguna: es procedimiento, y es de la línea 4.
- **Hay un solo acoplamiento con costo medido que sí es de diseño:** el release espera a que ningún
  agente esté trabajando (1 h 58 min en R52) [medido], porque un turno en curso no tolera bien que el
  Core se reinicie. Se arregla **endureciendo el borde que ya existe** entre el runner/`st` y el Core,
  no creando un servicio.
- **El runtime ACP viaja en la imagen del backend.** Darle entrega propia es el único candidato real
  a «pieza con deploy propio», pero en las tres releases medidas no habría ahorrado nada. Queda
  condicionado a lo que decidan las líneas 1 y 3.
- **Repos:** todo queda en el actual. El único candidato a repo propio es el Manager, y lo decide la
  línea 1.

Las decisiones están al final; cada una se contesta con una línea.

## Cómo leer las marcas

- **[medido]**: número tomado de un registro o del historial. Los de releases son de la línea base de
  @ops (R52–R54; archivo compartido interno, no está en el repo porque tiene datos del host). Los del
  historial los medí yo con `git log` sobre `origin/main`, del 2026-12-03 al 2027-01-02 (426 commits).
- **[comprobado en código]**: con ancla `archivo:línea` en `475e94d`, o citado de un documento de
  evidencia: **L2-mapa** (`linea2-mapa-y-acoplamientos.md`, PR #1604), **L3**
  (`linea3-estado-y-reinicio.md`, PR #1603), **L1** (`linea1-contrato-actual.md`, PR #1602).
- **[inferido]**: se deduce de lo anterior; nadie lo probó entero.
- **[sin verificar]**: no lo sé.

No repito la evidencia: la cito.

## 1. Cada componente: qué tan independiente es hoy y qué se ganaría

**Backend Core** (REST, WebSocket, auth, proyectos, tablero)
- Hoy: un proceso, una base SQLite, un escritor (L2-mapa §1, §3) [comprobado en código].
- Separarlo más: nada medible. Su reinicio cuesta 3,4–3,9 s [medido].

**Frontend**
- Hoy: independiente. Se publica solo en cada merge, fuera del kit (L2-mapa §4) [comprobado en código].
  113 de los 426 commits del mes tocaron solo el frontend y no necesitaron release [medido].
- Separarlo más: nada.

**Runtime ACP** (runner, `st`, skills, archivos del Manager)
- Hoy: a medias. Corre en la sesión y sobrevive al reinicio del Core, pero **se entrega con la imagen
  del backend** (`Dockerfile:34`, `backend/src/acp/agents.ts:933-949`) [comprobado en código]. Cambiar
  el runner o `st` es un release de backend.
- Separarlo más: un arreglo solo de runtime no pasaría por la cadena de ~2 h. Ver candidato (a).

**Procesos y terminales** (contenedores de sesión, tmux)
- Hoy: independientes. No son de compose, el reinicio no los toca y tmux vive en el contenedor
  (L2-mapa §2, §4) [comprobado en código].
- Separarlo más: nada.

**Ejecución de agentes** (slots, tomas, watchdog)
- Hoy: la coordinación vive en el Core; la ejecución, en la sesión. Un turno en curso sigue corriendo
  durante el reinicio y entrega el resultado cuando el Core vuelve (L3 §2) [inferido: la mitad del
  apagado tiene test; el resultado contra un Core nuevo, no].
- El punto débil: cada `st` que el agente llama mientras el Core no contesta falla sin reintento
  (`acp-runtime/bin/st:196-201`) [comprobado en código]. Por eso el kit espera a que nadie trabaje.
- Ganancia: hasta 1 h 58 min por release (R52) [medido]. Es la única ganancia grande de esta línea y
  no requiere separar procesos. Ver §3.

**Workers locales y remotos**
- Hoy: no existen como pieza. Todo supone el mismo host que el Core: el socket de Docker, el disco
  del workspace, el runtime montado, una sola red (L3 §4, §6) [comprobado en código].
- Ganancia hoy: ninguna medible en tiempo de release. Ejecutar en otra máquina es una capacidad nueva:
  la evalúa la línea 3.

**Eventos, esperas y reactivaciones**
- Hoy: dentro del Core, con todo el estado en SQLite. Tras un reinicio hay una ronda enseguida y se
  entrega lo que se cumplió mientras tanto, sin duplicar (L3 §2, con test) [comprobado en código].
- Separarlo más: nada medible. Ver candidato (d).

**Manager**
- Hoy: un agente ACP más, en su propia sesión, con el mismo runner (L2-mapa §1; L1 §2.2)
  [comprobado en código]. Apagarlo no afecta a los demás agentes [inferido]. Sus archivos viajan con
  el runtime, así que actualizarlo es un release de backend.
- Ganancia: la evalúa la línea 1. Acá solo se referencia.

**Backups y copia al NAS**
- Hoy: el backup ya es un proceso aparte, de solo lectura, con los agentes trabajando
  (`backend/src/backup.ts:13-14`; L2-mapa §4) [comprobado en código]. Su código viaja en la imagen del
  backend. La copia al NAS es del kit.
- Separarlo más: nada medible. Lo que pesa es cuánto dura (~43 + ~55 min) [medido], no dónde corre.
  Ver candidato (b).

**Kit de deploy**
- Hoy: independiente. Es un clon en el host con su propia actualización y su propia aprobación
  (L2-mapa §1) [comprobado en código]. 40 commits del mes tocaron solo el kit [medido].
- Separarlo más: nada.

**Auxiliares** (barredores de inactividad y de campana, push, despacho de puertos, exec API,
navegadores de `st browser`, latido)
- Hoy: dentro del Core (L2-mapa §1) [comprobado en código]. En el reinicio se corta un exec en curso
  (queda `unknown`), se borran los navegadores de `st browser` y se aborta un bootstrap a medio hacer
  (L2-mapa §2; L3 §1).
- Separarlo más: se evitaría un corte de ~4 s en operaciones poco frecuentes. Cuántas veces ocurrió:
  [sin verificar]. No es medible hoy.

## 2. Cuatro grados de separación, solo donde hay candidato

Los grados: **módulo** (mismo proceso, borde explícito), **proceso** (otro proceso, misma imagen),
**contenedor** (otra imagen y otro servicio), **repo** (otro repositorio y otro pipeline).

### (a) Runtime ACP con entrega propia

Datos:
- El mecanismo de relevo ya existe: un runner que ve su archivo cambiado se reinicia solo cuando queda
  ocioso (`acp-runtime/runner.mjs:1675-1679`), y el Core solo reescribe los archivos si cambiaron
  (`agents.ts:933-959`) [comprobado en código].
- En el mes, 44 commits tocaron el runtime: 25 cambiaron también código del backend, 14 solo tests
  del backend y 5 nada del backend [medido]. O sea, **19 de 44 (43 %) podrían haber ido solos**.
- Pero las tres releases medidas (R52, R53, R54) llevaban migraciones [medido]: en ninguna el runtime
  era lo único que cambiaba. **Ahorro en esas tres: cero.**
- El runtime y el backend comparten un entero de contrato (hoy 4); `st` no lleva versión (L2-mapa §5)
  [comprobado en código].

| Grado | Qué sería | Costo | Gana |
|---|---|---|---|
| Módulo | como hoy, más versión en `st` | chico | avisos claros si quedan desfasados |
| Proceso | ya lo es (corre en la sesión) | — | — |
| Entrega propia | un paso del kit que copia el runtime de un commit verificado, con su aprobación | medio: el Core deja de pisarlo al arrancar; hay que decidir qué versión gana; vuelta atrás propia | un arreglo solo de runtime sin la cadena de ~2 h |
| Repo | runtime en otro repo | alto: 16 archivos de test del backend lo ejercitan [medido]; dos pipelines; contrato entre repos | nada más que lo anterior |

Conclusión: **módulo hoy; entrega propia solo si se cumple una condición** (§5, paso 4).

### (b) Backup como proceso o contenedor aparte

Datos:
- Ya es un proceso aparte. Lo dispara el kit o el script nocturno dentro del contenedor del backend
  (L2-mapa §1) [comprobado en código].
- El kit no despliega mientras hay un backup corriendo o dentro de la ventana nocturna (L2-mapa §3)
  [comprobado en código]. Cuántas veces eso demoró un release: [sin verificar]; en R52 la espera fue
  por agentes trabajando, no por un backup [medido].
- 6 commits del mes tocaron el código del backup [medido]. Uno (compresión más rápida, #1730)
  necesitó un release de backend para llegar.

| Grado | Qué sería | Costo | Gana |
|---|---|---|---|
| Módulo | como hoy | — | — |
| Proceso | ya lo es | — | — |
| Contenedor | el backup corre en un contenedor suyo, con la misma imagen | medio: otro servicio que operar; acceso a la base, los workspaces y los compartidos; qué versión del backup corre | el reinicio del Core no lo cortaría; no acorta ni el backup ni la copia |
| Repo | — | alto | nada |

Conclusión: **no separar.** No acorta los ~98 min de backup y copia [medido]. Lo que sí los acorta
(incremental, copia asíncrona, paralelo) es de la línea 4 y de la épica #1725.

### (c) Manager

Lo evalúa la línea 1 (tarea #1837) con su evidencia (L1). Desde esta línea, dos datos:
- Hoy actualizar el Manager es un release de backend, por lo mismo que (a).
- Si la línea 1 decide un Manager externo, sus archivos salen del paquete del runtime y (a) pierde
  parte de su motivo.

### (d) Esperas de GitHub y auxiliares fuera del proceso

Datos:
- Todo su estado está en SQLite; tras un reinicio no hay nada que reconciliar
  (`backend/src/acp/externalWaits.ts:12-16`) [comprobado en código].
- El Core admite un solo proceso escritor, y cada escritura de mensajes publica su evento dentro del
  proceso: una escritura hecha desde otro proceso sería invisible para la interfaz, el push y el
  despertar de los agentes (`CLAUDE.md`, invariantes; L2-mapa §3) [comprobado en código].
- 17 commits del mes tocaron las esperas [medido]: cambian seguido, pero junto con el resto del Core.

| Grado | Qué sería | Costo | Gana |
|---|---|---|---|
| Módulo | como hoy | — | — |
| Proceso o contenedor | un proceso que sondea GitHub y escribe por la API del Core | alto: API interna nueva, credencial de servicio, otra cosa que vigilar | evita un hueco de ~4 s en un sondeo que corre cada 60 s: nada |
| Repo | — | alto | nada |

Conclusión: **no separar.** Lo mismo vale para los auxiliares.

## 3. Arquitectura mínima recomendada

**Las mismas piezas que hoy**, con un borde endurecido:

1. **Core**: un proceso, una base, un escritor. Adentro siguen las tomas, las esperas, los auxiliares
   y el disparo del backup.
2. **Frontend** en Pages, **contenedores de sesión** con tmux y runners, **imagen de sesión** y
   **kit**: como hoy, cada uno con su camino.
3. **El borde runner/`st` ↔ Core** (HTTP, ya existe) pasa a tolerar un reinicio del Core:
   - `st` reintenta unos segundos cuando no logra conectar, en vez de fallar;
   - las escrituras de `st` que hoy no son idempotentes pasan a serlo (cuáles: [sin verificar], L3 §5);
   - el alta de una pregunta lleva clave de idempotencia (hoy un reintento podría duplicarla, L3 §5)
     [inferido];
   - un test recorre entero «turno en curso mientras el Core se reinicia» (hoy [inferido], L3 §2).
4. Con eso, el release **deja de necesitar que nadie esté trabajando**. Ese cambio del kit es de la
   línea 4; esta línea le quita la causa.

**Qué NO separar y por qué**

- **El Core en servicios**: su indisponibilidad ya es de segundos [medido]. Más procesos son más
  versiones entre piezas y más operación para una sola persona.
- **La base**: un escritor único es lo que hace simples las garantías actuales (L2-mapa §3). Dos
  escritores o dos bases abren problemas de consistencia sin ganar minutos.
- **Backup, esperas y auxiliares**: ver (b) y (d).
- **El kit**: ya es independiente.

## 4. Repositorios

**Todo queda en el repo actual.** Razones:

- Una sola persona opera todo: cada repo suma un pipeline, una protección de rama y un fijado de
  versiones entre repos.
- El release se apoya en un solo `main`: el kit se niega a desplegar un commit que no esté en `main`
  con CI verde (`docs/DEPLOYMENT.md`, «Deploying a release») [comprobado en código]. Con dos repos esa
  garantía habría que rehacerla.
- El runtime se prueba con los tests del backend (16 archivos) y cambia con él en más de la mitad de
  los casos [medido].
- El repo es público y no lleva nada del host: separar no mejora eso.

**Único candidato a repo propio: el Manager**, si la línea 1 recomienda un agente propio con contrato
explícito. Es decisión de esa línea.

**No merecen repo propio:** frontend, runtime ACP, kit, imagen de sesión, backup.

## 5. Estrategia incremental

Cada paso es chico y se puede parar ahí. Los de procedimiento del deploy (construir antes de la pausa,
que el preflight avise sin frenar, copia en paralelo) son de la línea 4 y de #1725: no se repiten.

**Paso 0 — mejoras rápidas, sin reestructurar**
- `st` reintenta por un tiempo corto solo cuando **no logró conectar** (no se envió nada, así que no
  puede duplicar) [inferido].
  - Beneficio: un agente que llama a `st` durante los ~4 s del reinicio deja de ver un error.
  - Vuelta atrás: revertir un archivo.
- Los tres hallazgos menores (§7).

**Paso 1 — probar lo que hoy se supone**
- Un test que reinicia el Core con un turno en curso y con una pregunta abierta.
  - Beneficio: convierte dos [inferido] en probados; es la condición del paso 3. No toca producción.
  - Vuelta atrás: no aplica.

**Paso 2 — idempotencia del borde**
- Relevar qué escrituras de `st` no son idempotentes y corregirlas; clave en el alta de preguntas.
  - Beneficio: un reintento tras una respuesta perdida no duplica nada.
  - Vuelta atrás: revertir el cambio. Toca mensajería: necesita el GO de la persona.

**Paso 3 — el release deja de esperar a los agentes** (línea 4 lo implementa)
- El kit deja de exigir que no haya turnos en curso; sigue exigiendo lo demás.
  - Beneficio: la espera de agentes pasa de hasta 1 h 58 min (R52) a cero [medido el antes].
  - Medición: turnos en curso durante un release y cuántos terminan `uncertain` (objetivo: ninguno).
  - Vuelta atrás: volver a exigir el drenaje (una opción del kit).

**Paso 4 — entrega propia del runtime ACP** (solo si se cumple una condición)
- Condición: la línea 3 recomienda workers en otra máquina (el runtime ya no puede ser un directorio
  del host del Core, L3 §6), **o** en un mes hubo dos o más arreglos urgentes solo de runtime que
  esperaron un release.
  - Beneficio: esos arreglos sin la cadena de ~2 h.
  - Vuelta atrás: la copia anterior del runtime.

**Lo que sigue vigente de #1725** (no lo repito):
- Hecho: prueba de restauración en paralelo con la copia al NAS (#1728) y compresión más rápida
  (#1730, 15 % menos en el nocturno, medido por @qa: nota de la tarea) [medido].
- Cerrado sin cambio: reutilizar la imagen por su ID (#1729): el deploy ya sale de caché.
- Pendiente: medir la ventana con el paralelo en el próximo release (#1796) y la escalabilidad (#1731).

## 6. Riesgos y recuperación

**Lo que no se toca.** Ningún paso cambia el backup, la copia al NAS, la restauración real desde el
NAS, la prueba de restauración, la prueba de rollback ni las aprobaciones. Las garantías de
recuperación quedan igual.

**Riesgos de lo recomendado**

- **Paso 3, turno en curso durante una migración.** El backend viejo ya terminó cuando arranca el
  nuevo (L2-mapa §3) y el runner solo habla por HTTP, así que el turno no toca la base durante el
  cambio [inferido]. Mitigación: el test del paso 1, y empezar por releases sin migración.
- **Paso 3, mensajes `uncertain`.** Si un turno se corta de verdad, queda para revisión de la
  persona y nunca se reenvía solo (L2-mapa §3) [comprobado en código]. Esa garantía no cambia; el
  riesgo es que aparezcan más. Se mide y, si aparecen, se vuelve atrás.
- **Pasos 0 y 2, reintentos que duplican.** Por eso el paso 0 reintenta solo si no conectó, y los
  reintentos tras una respuesta perdida esperan al paso 2.
- **Cambio de contrato.** Con un contrato distinto nadie toma trabajo hasta el relevo, sin pérdida
  (L2-mapa §5) [comprobado en código]. No cambia.

**Riesgos de lo no recomendado** (por si se decide distinto)

- **Entrega propia del runtime:** runtime y backend en versiones que nunca se probaron juntas; un
  rollback del backend dejaría un runtime más nuevo. Haría falta probar cada par.
- **Backup en contenedor propio:** un backup hecho con una versión distinta de la que corre en
  producción; una pieza más que puede fallar en silencio en la noche.
- **Esperas fuera del proceso:** escrituras que no publican su evento, invisibles para la interfaz y
  para los agentes.

## 7. Hallazgos menores (del documento de evidencia)

1. **Comentario desactualizado.** `backend/src/index.ts:553-554` dice que el kit todavía no pausa las
   tomas; sí lo hace [comprobado en código]. Arreglo: corregir el comentario.
2. **Etiqueta que nadie pone.** `backend/src/imagePins.ts` lee la etiqueta `io.shared-terminal.session`
   en los contenedores, pero la creación no la pone; la función cae en el nombre del contenedor
   (`imagePins.ts:124-129`) [comprobado en código]. Efecto real: [sin verificar]. Arreglo: confirmar
   que el nombre alcanza y borrar la lectura de la etiqueta, o ponerla.
3. **Conexión de escritura del kit.** Para las lecturas de la puerta de operaciones, el kit abre la
   base con el módulo del backend, que abre una conexión de escritura, con el backend en marcha
   (`ops/kit/lib/common.sh:279-282`) [comprobado en código]. El camino con el backend parado ya usa
   solo lectura (`common.sh:274`). Arreglo: usar solo lectura también en marcha. Riesgo hoy: bajo
   [inferido]; es un segundo escritor potencial donde el diseño supone uno.

## Decisiones para la persona

1. **¿Seguimos con un solo Core, sin procesos, contenedores ni bases nuevas?**
   Recomiendo: **sí**.
2. **¿Planifico el endurecimiento del borde runner/`st` ↔ Core (pasos 0 a 2), para que un release no
   tenga que esperar a que nadie trabaje?** Solo plan; la implementación se aprueba aparte.
   Recomiendo: **sí**. Es el único cambio de diseño con ahorro medido.
3. **¿Le damos al runtime ACP una entrega propia ahora?**
   Recomiendo: **no ahora**; revisar cuando cierren las líneas 1 y 3.
4. **¿Pasamos el backup a un contenedor propio?**
   Recomiendo: **no**. Acortarlo es tema de la línea 4.
5. **¿Todo queda en el repo actual, salvo lo que la línea 1 decida para el Manager?**
   Recomiendo: **sí**.
6. **¿Abro tres tareas chicas para los hallazgos menores?**
   Recomiendo: **sí**; ninguna necesita release propio.
