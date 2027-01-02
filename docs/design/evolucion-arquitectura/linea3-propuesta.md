# Línea 3 · Plano de control y plano de ejecución: propuesta

Tarea #1841 (historia #1833, épica #1830). Solo investigación y planificación: nada de esto se
implementó, instaló ni corrió. Base: `origin/main` en `475e94d`.

## Resumen (una pantalla)

**Recomendación: no separar los planos ahora.** Endurecer tres cosas chicas del código de hoy y
dejar el worker en diseño hasta que exista una segunda máquina concreta.

- **El problema que la separación vendría a resolver en los deploys ya está casi resuelto.** Un
  reinicio del Core no mata turnos, procesos ni terminales; los agentes no pueden tomar trabajo
  nuevo 21–23 s y el Core no contesta 3,4–3,9 s por release [medido].
- **Las horas de un release no están ahí.** Son backup, copia fuera del host, laboratorio, prueba de
  restauración, esperas y rehechos, todo con los agentes trabajando [medido]. Un worker separado no
  acorta ninguna: eso es la línea 4.
- **Lo único que la separación habilita de verdad es ejecutar en otra máquina.** Hoy no hay una
  segunda máquina definida; construir el worker antes es pagar el costo sin el beneficio.
- **Sí hay huecos reales en lo de hoy**, y son baratos: una pregunta puede quedar duplicada, `st`
  falla si el Core no contesta, y tres casos de reinicio no tienen test.
- **Cuando llegue la segunda máquina**, el camino es un worker chico que maneja Docker y el disco de
  su máquina, que inicia él la conexión con el Core y tiene credencial propia. El runner actual ya
  es la mitad de ese worker.

**Sobre «Distributed Execution»:** no está registrada en este proyecto (ni en el repo, ni en el
tablero, ni en el conocimiento). Se le preguntó a la persona dónde está. Este documento sale solo de
lo que describe su pedido; cuando aparezca, se reconcilia (decisión 8).

### Cómo leer las marcas

- **[medido]**: línea base de @ops sobre R52, R53 y R54 (archivo compartido interno de la tarea
  #1842; no está en el repo porque trae datos del host).
- **[comprobado en código]**: con ancla, o citando el documento de evidencia que la trae.
- **[inferido]**: sale del código, pero ningún test ni corrida lo recorre entero.
- **[sin verificar]**: no lo comprobó nadie.

Evidencia citada, que no se repite acá:

- **L3-ev**: [linea3-estado-y-reinicio.md](./linea3-estado-y-reinicio.md) (PR #1603).
- **L2-ev**: [linea2-mapa-y-acoplamientos.md](./linea2-mapa-y-acoplamientos.md) (PR #1604).
- **L1-ev**: [linea1-contrato-actual.md](./linea1-contrato-actual.md) (PR #1602).

## 1. Punto de partida: qué se cumple hoy de los siete objetivos

«Core» es el proceso del backend. «Runner» es el programa que corre cada turno dentro del
contenedor de sesión.

1. **Deploy del backend sin detener agentes — a medias.**
   - El turno en curso sigue; el runner reintenta el resultado cada 2 s sin tope [comprobado en
     código, L3-ev §2 y §3]. Solo la mitad del apagado tiene test; la entrega del resultado a un
     Core nuevo no [inferido, L3-ev §2].
   - Nadie toma trabajo nuevo 21–23 s; el Core no contesta 3,4–3,9 s [medido].
   - De esos ~21 s, solo ~4 s son el reinicio: el resto es el build con la pausa ya puesta
     [medido]. Eso se arregla en el kit, sin tocar la arquitectura (línea 4).
   - Lo que sí frena es el procedimiento: el release espera a que no haya nadie trabajando (1 h 58
     min en R52) [medido]. Es una regla del kit, no un límite técnico (L2-ev §3).
2. **Ejecución en varias máquinas — no.** Siete supuestos atan la ejecución al host del Core
   [comprobado en código, L3-ev §6].
3. **Máquinas temporales con capacidades especiales — no.** Depende del punto 2.
4. **Reinicio independiente de workers — a medias.**
   - Un runner se reinicia solo (bucle de reinicio y vigilancia) y un contenedor de sesión también
     [comprobado en código, L2-ev §1 y §4].
   - Pero un runner que cae a mitad de turno deja el mensaje `uncertain`, que nunca se reenvía y
     espera la revisión de la persona [comprobado en código, L2-ev §3]. Es una garantía, no un
     defecto: se conserva.
5. **Actualización selectiva — a medias.**
   - Ya son independientes: frontend, imagen de sesión (por contenedor), adaptador ACP (por
     versión) [comprobado en código, L2-ev §4].
   - No lo es el runner ni `st`: viajan en la imagen del backend, así que cambiarlos es un release
     del backend [comprobado en código, L2-ev §2 y §3].
6. **Recuperación ante desconexiones — se cumple, con dos huecos.**
   - Runner sin Core: no hay tope; ningún camino del runner falla un turno por eso [comprobado en
     código, L3-ev §3]. No se midió en vivo [sin verificar].
   - Huecos: cada `st` que el agente corre en el corte falla, y el alta de una pregunta puede
     duplicarse (§6).
7. **Reconexión de sesiones y procesos — se cumple en gran parte.**
   - La terminal vuelve con lo que hay en pantalla; los procesos en segundo plano siguen
     [inferido, L3-ev §2; la terminal, sin verificar en vivo].
   - Se pierde: la actividad en vivo del corte y el estado de un exec del exec API, que pasa a
     `unknown` [comprobado en código, L3-ev §1].

**Lectura:** el objetivo 1 es de procedimiento (línea 4). Los objetivos 2 y 3 son los únicos que
exigen separar planos. Los 4 a 7 se cierran endureciendo lo que hay.

## 2. Qué ata la ejecución al host del Core, y el corte más chico

Los siete puntos son los de L3-ev §6 [comprobado en código]. Los cortes son propuesta [inferido].

1. **El Core maneja los contenedores por el socket de Docker local.**
   Corte: un proceso en cada máquina (el «worker») ejecuta una lista cerrada de operaciones que le
   pide el Core: lanzar y sondear un runner, abrir una terminal, correr git, escribir un archivo,
   crear un worktree. Nunca exponer la API de Docker por la red: equivale a dar root de esa máquina.
2. **El Core lee el workspace y los compartidos del disco local.**
   Corte: las mismas lecturas pasan a ser operaciones del worker (§5). La identidad del contenedor
   por su bind la comprueba el worker, que es quien ve el disco.
3. **El runtime del runner es un directorio del host del Core.**
   Corte: el worker baja el runtime del Core al conectarse, identificado por su contenido, y lo
   monta local. Sigue habiendo una sola fuente: el Core.
4. **Una sola red Docker y un alias fijo.**
   Corte: el runner ya llega al Core por una dirección configurable (`ACP_BACKEND_URL`,
   `backend/src/acp/agents.ts:109`) [comprobado en código]. Los puertos expuestos de una sesión
   remota pasan por el worker o, al principio, no se ofrecen.
5. **Los procesos en segundo plano solo existen en la memoria del runner.**
   Corte: ninguno. Ya se informan en cada toma de trabajo; alcanza.
6. **La credencial del runner es un HMAC con la clave de cifrado del Core.**
   Corte: el runner conserva la suya. El worker recibe otra, propia (§3, permisos).
7. **«Un solo runner por slot» es un `flock` dentro del contenedor.**
   Corte: queda del lado del worker. Entre máquinas lo garantiza el Core: una sesión pertenece a un
   solo worker.

### Un worker mínimo

- **Qué es:** un proceso por máquina con acceso al Docker local. No tiene base ni decide nada: es
  el manejo de contenedores de hoy, del otro lado de una conexión.
- **Qué posee:** los contenedores de sesión, sus workspaces, la copia del runtime y, dentro de los
  contenedores, los runners y tmux.
- **Qué no posee:** mensajes, tareas, esperas, preguntas, permisos. Eso queda en el Core y en su
  única base.
- **Quién inicia la conexión:** el worker, hacia el Core, igual que hoy el runner (L3-ev §3). Así
  una máquina temporal no necesita abrir puertos.
- **Credencial:** una por worker, emitida por el Core, guardada como resumen y revocable una por
  una. Hoy la del runner no vence ni se revoca por agente [comprobado en código, L1-ev §4].
- **Versión de contrato:** un entero, como el del runner: si no coincide, el worker no recibe
  trabajo y no rompe nada [comprobado en código para el runner, L2-ev §5].

**El runner ya es medio worker:** habla con el Core solo por HTTP, inicia él la conexión, reintenta
y tiene contrato [comprobado en código, L3-ev §3]. Lo que falta es solo la parte que maneja
contenedores y disco.

## 3. Un worker que conserva procesos sin el Core y reconcilia después

**Lo que ya funciona así** [comprobado en código, L3-ev §2 y §5]: el turno sigue; el resultado se
acepta una sola vez porque va condicionado al número de intento; una toma de trabajo cuya respuesta
se perdió se libera sola; esperas y recordatorios viven en la base y se entregan al volver.

**Los problemas que aparecen al ir más lejos** (otra máquina, cortes largos):

- **Consistencia.** Un mensaje `running` no vence: solo lo cierra el runner de su slot [inferido,
  L3-ev §5]. En un solo host el Core puede mirar si el runner vive. Con un worker remoto no: un
  corte de red y una máquina muerta se ven igual. Si el Core reasignara solo, un corte de red
  terminaría en dos ejecuciones del mismo mensaje. **Propuesta:** el Core nunca reasigna por su
  cuenta; muestra «worker sin señal desde…» y decide la persona, como hoy con `uncertain`.
- **Permisos.** Un worker solo puede operar sus sesiones y pedir el runtime. No lee la base ni las
  sesiones de otro. El punto delicado es otro: una sesión en una máquina temporal lleva ahí el repo,
  los secretos que se le entreguen y la cuenta de Claude, que vive en el workspace [comprobado en
  código, L1-ev §4.1]. Es una decisión de confianza sobre la máquina (decisión 7).
- **Eventos.** Hoy no hay cola del lado del runner: cada llamada se reintenta o se descarta. La
  actividad en vivo se pierde a propósito [comprobado en código, L3-ev §3]. Un buzón local en el
  worker que guarde y reenvíe todo traería orden y repetición como problemas nuevos.
  **Propuesta:** no agregarlo; seguir con reintento de llamadas idempotentes.
- **Duplicación.** Idempotente hoy: envío de mensajes, toma, resultado, liberación, informe de
  interrupción, respuesta de una pregunta, esperas [comprobado en código, con tests, L3-ev §5]. No
  lo es: el alta de una pregunta (§6). Dudosos: los comandos `st` que no son `send`, que no llevan
  clave [sin verificar, L3-ev §5], y las continuaciones al arrancar, una por arranque: dos
  arranques seguidos pueden despertar dos veces al mismo agente [inferido, L3-ev §2].
- **Identidad.** Sesión, agente, slot, sesión ACP y trabajo ya tienen identidad propia; el proceso
  no [comprobado en código, L3-ev §4]. Falta una sola cosa: a qué worker pertenece una sesión. El
  trabajo queda atado a ese worker porque su worktree está en ese workspace.
- **Propiedad de procesos.** Los procesos son del worker. El Core no mata nada por su cuenta: lo
  pide, y si no hay respuesta no da la operación por hecha. Es la regla de hoy para el borrado
  (teardown fail-closed), extendida.
- **Recuperación.**
  - *Worker perdido para siempre:* se pierde lo que no estaba en un backup ni subido a git. Un
    workspace remoto fuera del backup debilita la garantía actual: o entra al backup, o la sesión se
    declara descartable y se muestra así (§5).
  - *Partición:* los dos lados siguen. Al volver, el resultado entra si el mensaje sigue `running`
    con ese intento; si la persona lo cerró antes, se rechaza [inferido de L3-ev §5].
  - *Dos workers con el mismo workspace:* solo es posible si el disco se comparte entre máquinas.
    Se evita con una regla: un workspace es local a un worker, y el worker no arranca una sesión que
    el Core no le asignó.

## 4. Alternativas

### (a) No separar: endurecer lo de hoy

- **Qué es:** clave de idempotencia en el alta de preguntas; `st` que reintenta si no pudo
  conectar; tests de los tres casos de reinicio sin cobertura (resultado contra un Core nuevo,
  pregunta abierta, terminal); corregir el comentario que afirma que toda ruta del runner es
  idempotente (`acp-runtime/runner.mjs:456-457`).
- **Costo:** chico. Una migración de una columna y cambios acotados en el runner, `st` y tests.
- **Habilita:** reinicios del Core sin efectos visibles para los agentes; cierra los objetivos 6 y
  7 y prepara el 1.
- **No habilita:** otra máquina.

### (b) Un worker local, en el mismo host

- **Qué es:** el manejo de Docker y del disco sale del Core a un proceso aparte en la misma máquina.
- **Costo:** medio-alto. Un segundo proceso que desplegar, un protocolo nuevo, un par de versiones
  más, y cada operación de Files, Git y terminal atraviesa esa frontera. El kit pasa a desplegar dos
  cosas.
- **Habilita:** que el Core no tenga el socket de Docker (menos alcance si el Core se ve
  comprometido) y deja probado el protocolo sin riesgos de red.
- **No habilita:** nada medible en los deploys. La pausa ya es de ~21 s y baja a ~4 s moviendo el
  build, sin worker [medido + inferido].

### (c) Workers remotos

- **Qué es:** (b) más red, credencial por worker, y resolver workspaces, backups, Files, Git,
  puertos y secretos en otra máquina (§5).
- **Costo:** alto. Es el cambio más grande desde que existe el producto, y agrega modos de falla que
  hoy no existen: partición, worker perdido, versiones cruzadas.
- **Habilita:** los objetivos 2 y 3, y completa el 4 y el 5.

### Recomendación

- **Ahora: (a).** Es lo único con beneficio medible hoy.
- **(b) sola no conviene:** cuesta casi como la mitad de (c) y no mejora ningún número. Vale como
  primer paso de (c), no antes.
- **(c) cuando haya una segunda máquina real y un uso concreto.** Hasta entonces queda este diseño
  y, como mucho, un inventario de solo lectura (§7, paso 2).

## 5. Workspaces, backups y Files/Git con workers remotos

**Qué se rompe**, porque el Core lee el disco local [comprobado en código salvo que diga otra cosa]:

- Files: listar y leer (L3-ev §4).
- Archivos compartidos: el Core los toma del workspace (L3-ev §4).
- Memoria e instrucciones del agente: lectura por el disco montado (L1-ev §1.3).
- Backup y restauración: archivan desde la raíz local de workspaces
  (`backend/src/backup.ts:71`).
- El control de disco libre antes de crear un trabajo (`backend/src/acp/works.ts:364`): mira el
  disco del Core [inferido].
- La identidad del contenedor por la ruta de su bind (L3-ev §4).

**Qué no se rompe si existe el worker:** Git y las escrituras de Files, que ya corren dentro del
contenedor; pasarían por el worker en lugar del socket local [inferido].

**Opciones, sin elegir infraestructura:**

1. **El workspace queda en el worker y el Core lo lee por el worker.** Files, compartidos y memoria
   pasan a ser operaciones del contrato. El backup de ese workspace lo hace el worker y lo entrega.
   Es la opción coherente con «un workspace es local a un worker». Costo: el contrato crece y el
   backup pasa a tener dos orígenes.
2. **Disco compartido entre máquinas.** El código del Core casi no cambia. Costo: abre la puerta a
   dos máquinas sobre el mismo workspace, y git y las instalaciones sobre un disco de red rinden
   distinto [sin verificar].
3. **Sesiones remotas descartables.** Sin Files desde el Core ni backup: lo que vale se sube a git
   o se comparte antes de apagar la máquina. Es lo más chico y sirve para la máquina temporal, pero
   tiene que verse en la interfaz: esa sesión no tiene la recuperación de las demás.

**Condición para cualquiera de las tres:** la prueba de restauración de cada release tiene que
seguir cubriendo todo lo que se promete recuperar. Lo que quede fuera se dice, no se asume.

## 6. Dos hallazgos del código actual (decisión de la persona)

Tocan mensajería, por eso no se abrió un bug: lo decide la persona (decisiones 2 y 3).

### Una pregunta puede quedar duplicada

- El alta inserta sin clave de idempotencia (`backend/src/acp/agents.ts:3575-3595`,
  `backend/src/routes/acp.ts:3497-3510`) [comprobado en código].
- El runner repite la llamada si no recibe respuesta: por error de conexión o por pasar 30 s sin
  contestación (`acp-runtime/runner.mjs:452-483`, `:659`) [comprobado en código].
- Consecuencia: si la respuesta se pierde después de guardarse (un reinicio del Core, un corte, un
  Core lento), quedan dos preguntas abiertas y una no la espera nadie [inferido; no hay test ni se
  vio en producción].
- **Arreglo propuesto:** el runner manda una clave por pregunta y la base no admite dos con la
  misma. Una columna y un índice (una migración).
- Descartado: deduplicar por contenido igual. Dos preguntas iguales hechas en paralelo se fundirían
  en una y la respuesta se entregaría a una sola.

### `st` no reintenta si el Core no contesta

- Una sola llamada, sin reintento ni tiempo límite (`acp-runtime/bin/st:196-200`) [comprobado en
  código].
- En cada release el Core no contesta 3,4–3,9 s [medido]. Un `st` en ese lapso falla y el modelo
  decide qué hacer con el error: reintentar, informar mal o seguir sin haber enviado [inferido].
- **Arreglo propuesto:** reintentar unos 30 s solo cuando la conexión no llegó a establecerse; ahí
  el pedido no se procesó y repetirlo es seguro para cualquier comando. Ante un corte a mitad de
  respuesta, reintentar solo lo que lleva clave (`send`) y las lecturas; el resto sigue fallando
  hasta revisar ruta por ruta [sin verificar, L3-ev §5].

## 7. Estrategia incremental y laboratorio de validación

Cada paso es útil aunque el siguiente no se haga.

1. **Endurecer (alternativa a).** Los dos arreglos de §6 y los tests que faltan. Necesita la
   autorización de la persona y un release de backend.
2. **Inventario de solo lectura.** Contar cada punto donde el Core toca Docker o el disco de un
   workspace, agrupado por operación. Da el tamaño real del contrato del worker. Entra en la
   investigación ya autorizada; no cambia código.
3. **Reducir la pausa del deploy** sin tocar la arquitectura: es la línea 4.
4. **Con una segunda máquina definida:** diseño fino del worker → worker local en el mismo host
   (prueba el protocolo) → un worker remoto con una sola sesión nueva y descartable → recién después
   Files, Git y backup remotos. Ninguna sesión existente se muda.

**Relación con la investigación de releases (épica #1725):** no se repite. Sigue vigente y pendiente
de medir la prueba de restauración en paralelo con la copia fuera del host (PR #1579 mergeado;
medición en #1796). Reutilización de imágenes (#1729) y alternativas de backup (#1730) atacan las
horas y ninguna necesita separar planos. La propuesta priorizada (#1732) se retoma en el documento
de la línea 4; no la reevalué acá [sin verificar].

### Laboratorio (solo diseño; no se corrió nada)

Dónde: el laboratorio de releases, que es una copia aislada. Nunca producción. Correrlo necesita
autorización (decisión 4).

- **A. Reinicio del Core con un turno en curso.** Esperado: el mensaje sigue `running` y el
  resultado entra una vez.
- **B. Reinicio con una pregunta abierta.** Esperado: se responde después y se entrega una vez.
- **C. Reinicio con un proceso en segundo plano** (uno declarado con `st keep` y uno sin declarar).
  Esperado: siguen vivos y el slot vuelve a figurar retenido en la toma siguiente.
- **D. Un `st` del agente durante el corte.** Hoy: falla. Con el arreglo: espera y pasa.
- **E. Core apagado 5 y 30 minutos.** Esperado: nada se pierde. Es el caso que nunca se midió.
- **F. Corte de red entre el runner y el Core, sin reiniciar nada.** Esperado: los dos lados vivos
  y, al volver, ni pérdidas ni repeticiones.
- **G. Dos reinicios seguidos.** Contar las continuaciones que recibe cada agente.
- **H. Respuesta perdida después de guardar** (un intermediario que descarta respuestas), en la
  toma, el resultado y el alta de una pregunta. Hoy se esperan dos preguntas: confirma o descarta
  el hallazgo de §6.

**Criterio de aprobación:** cero mensajes perdidos, cero duplicados, cero `uncertain`, y el tiempo
de cada corte anotado. A–D y H validan la alternativa (a); E–G dicen cuánto margen hay antes de
pensar en un worker.

## 8. Riesgos y recuperación

**Lo que no se toca en ninguna alternativa:**

- Backup antes de cada release, copia fuera del host, prueba de restauración y prueba de vuelta
  atrás.
- Un mensaje interrumpido queda `uncertain` y no se reenvía solo.
- El borrado no se da por hecho si falló.
- Una sola base y un solo proceso que escribe en ella.

**Riesgos de (a):**

- Una migración sobre la tabla de preguntas: chica y aditiva, pero «aditiva no siempre es
  compatible» con la vuelta atrás [comprobado en código, L2-ev §5]. Se prueba en el laboratorio
  como cualquier release.
- Un `st` que reintenta de más podría repetir un efecto. Por eso el reintento se limita a «no
  conectó».

**Riesgos de (b) y (c):**

- Deploy a medias: Core nuevo con worker viejo. Lo cubre el entero de contrato, al precio de que ese
  worker no trabaje hasta actualizarse.
- Un workspace fuera del backup: pérdida real si la máquina muere.
- Secretos y la cuenta de Claude en una segunda máquina.
- Doble ejecución si alguna vez se reasigna solo un `running`.
- Más estados intermedios que diagnosticar desde el teléfono.

**Recuperación por alternativa:**

- **(a):** igual que hoy; la vuelta atrás es la del release.
- **(b):** si el worker local falla, los contenedores siguen (no dependen de él, como hoy no
  dependen del Core), pero no hay terminal, Files ni Git hasta que vuelva.
- **(c):** lo anterior, más el caso del worker que no vuelve: lo que no esté en el backup o en git
  se pierde, y sus mensajes `running` quedan para que la persona los cierre.

## Decisiones para la persona

Cada una se contesta con una línea.

1. **¿Separamos los planos ahora?** Recomiendo **no**: endurecer lo de hoy (alternativa a).
2. **¿Autorizás arreglar la pregunta duplicada?** Toca mensajería y lleva una migración chica.
   Recomiendo **sí**, en el próximo release de backend.
3. **¿Autorizás que `st` reintente cuando el Core no contesta?** Recomiendo **sí**, limitado a
   cuando no llegó a conectar.
4. **¿Autorizás correr el laboratorio A–H en el laboratorio de releases?** Recomiendo **sí**; no
   toca producción.
5. **¿Hay una segunda máquina concreta, y para qué uso?** Sin eso, recomiendo **no construir** el
   worker: queda este diseño.
6. **Si algún día hay workers remotos: ¿un mensaje en curso de un worker sin señal se reasigna
   solo?** Recomiendo **nunca**: lo decidís vos, como hoy con lo interrumpido.
7. **¿Una máquina temporal puede recibir secretos del proyecto y la cuenta de Claude?** Recomiendo
   decidirlo **cuando exista la máquina**, y por defecto solo lo elegido para esa sesión.
8. **¿Dónde está registrada «Distributed Execution»?** Con eso reviso si cambia algo de esta
   propuesta.
