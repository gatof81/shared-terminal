# Línea 1 · El Manager como servicio independiente: evaluación y recomendación

Tarea #1837 (historia #1831, épica #1830), por el pedido de la persona #15459, «Iniciativa 1».
**Solo investigación: no se construyó, instaló ni corrió nada, y nada de lo que se propone está
autorizado.** El Manager actual no se reemplaza: se compara. En los ejemplos el Manager es «Ada».
Fecha: 2027-01-02. Base: `origin/main` en `475e94d5`.

**De dónde sale cada cosa** (se cita, no se repite):

- **L1C** · `linea1-contrato-actual.md` (PR #1602, `@developer`): qué usa hoy Ada del Core.
- **LAB** · `linea1-laboratorio-paralelo.md` (PR #1605, `@qa`): el laboratorio paralelo y el brazo E.
- **L2** · `linea2-mapa-y-acoplamientos.md` (PR #1604) y **L3** · `linea3-estado-y-reinicio.md`
  (PR #1603), ambos de `@developer`: qué viaja con el backend y qué pasa cuando se reinicia.
- **PROP** · `../etapa-8/revision/propuesta-runtime-arquitectura.md` (PR #1593, `@architect`): la
  recomendación anterior, «adaptar».

Los cinco PR están abiertos a la fecha.

**Marcas**

- **[C]** comprobado en código. Con `archivo:línea`, lo leí yo en `475e94d5`. Con «L1C §4» o
  similar, lo comprobó el autor de ese documento y no lo volví a leer.
- **[I]** inferido: deducción sobre lo comprobado. Nadie lo corrió.
- **[SV]** sin verificar.

## 1. En una pantalla

**Recomendación: no armar ahora un servicio aparte. Separar solo el despliegue del Manager.**

1. **«Adaptar» no cambia.** Dónde corre Ada y qué runtime usa son dos preguntas distintas (§2). Esta
   línea responde la primera. La segunda sigue como en PROP §9.
2. **Tu objetivo tiene tres verbos y dos ya se cumplen:**
   - *reiniciar* a Ada sin parar nada más: hoy ya se puede, es una sesión propia **[I]**;
   - *experimentar* sin tocar a la Ada real: hoy ya se puede, en un mundo de laboratorio **[C]**
     (LAB §1);
   - *actualizar*: **es lo único que falta.** Las instrucciones de protocolo, el perfil, el hook y
     el runner de Ada viajan en la imagen del backend. Cambiarlos es un release de backend, con la
     espera de todos los agentes **[C]** (L2 §2 y §3).
3. **Lo más chico que lo resuelve es la alternativa (i):** instalar el paquete de Ada aparte del
   backend, como ya se hace con el adaptador. Sin repo nuevo, sin servicio, sin migración, sin
   tocar credenciales **[I]** (§5).
4. **Un servicio con repo y runtime propios (iii) no da más que (i) contra ese objetivo**, y pide
   lo que hoy más cuesta: credencial de servicio, migración, mover el login de Claude, un segundo
   pipeline (§6).
5. **Lo que pediste como principio ya está casi entero:** Ada no toca la base; todo lo que hace
   pasa por rutas **[C]** (L1C §0). Y Shared Terminal funciona con Ada apagada, con dos huecos
   (§4).
6. **Qué haría cambiar la recomendación:** que decidas un agente propio con clave de API, o que la
   línea 3 (ejecución en otras máquinas) construya de todos modos la credencial de servicio y el
   agente sin sesión. Ahí (ii) y (iii) salen baratas (§5).

Las decisiones están al final (§8): cinco, de una línea.

## 2. Dos preguntas que el pedido junta

- **(a) Dónde corre y quién lo despliega:** dentro de su sesión, como proceso aparte, o como
  servicio con repo y pipeline propios.
- **(b) Qué runtime usa:** Claude Code + ACP (hoy), Agent SDK, o un agente propio sobre la API.

Son independientes. El brazo E de `@qa` lo muestra: es el runtime de hoy, sin cambiar nada,
arrancado fuera del contenedor (LAB §2).

**Cada opción de (b), puesta como servicio aparte:**

- **Claude Code + ACP (hoy).**
  - Usa la suscripción **[C]** (PROP §5, documentado por el proveedor).
  - Como servicio, el contenedor propio tiene que llevar Node, Claude Code, el adaptador y el
    login de la cuenta: es el mismo contenido que hoy, en otro lugar **[I]**.
  - El runner ya habla solo por HTTP y el Core no mira de dónde viene el pedido **[C]**
    (LAB §2.1).
- **Agent SDK.**
  - También usa la suscripción y lanza el mismo binario de Claude Code **[C]** (PROP §1).
  - Saca el adaptador y el runner para Ada, pero hay que escribir quién reclama los turnos.
  - Como servicio pide lo mismo que la opción anterior: el binario y el login adentro **[I]**.
- **Agente propio sobre la API.**
  - Pide clave de API y se paga por uso: ≈ 0,03 USD por turno conversando **[C]** (PROP §5).
  - Es el único caso donde «runtime propio» es de verdad propio: sin Claude Code, sin login, con
    un contenedor mínimo **[I]**.
  - Obliga a mantener 700–1 300 líneas de transcripción, compactación y memoria **[I]**
    (PROP §4).

**Conclusión [I]:**

- Ser un servicio no obliga a cambiar de runtime, y cambiar de runtime no obliga a ser un
  servicio.
- Con la suscripción, un «servicio independiente» lleva a Claude Code adentro igual. Lo que cambia
  es quién lo lanza y quién lo despliega, no lo que corre.
- El runtime se decide con el laboratorio de PROP §8. El lugar, con este documento.

## 3. Los diez puntos del pedido

### 3.1 Repositorio y proyecto independientes

- **Hoy:** el código de Ada está en tres lugares del mismo repo **[C]** (L2 §1):
  - el runtime: `acp-runtime/manager.mjs`, `manager-hook.mjs` y el runner común;
  - el backend: rutas y barreras;
  - el frontend: sus pantallas.
- **Lo que podría irse a otro repo es solo el runtime.** Las barreras se quedan en el Core por
  diseño: «Everything the Manager "cannot" do is refused by the backend»
  **[C]** (`acp-runtime/manager.mjs:6-7`).
- **Falta:** el repo (no autorizado), su CI, su regla de firma de agentes, y el contrato escrito y
  probado de los dos lados.
- **Costo [I]: alto y permanente para una sola persona.** Un cambio de Ada suele tocar los dos
  lados. De los tres últimos, dos tocaron solo el runtime y sus pruebas, y uno solo el backend
  **[C]** (`git show --stat` de `1501f58f`, `43fe889e`, `41832ccf`). Las etapas grandes (8B.1,
  8C.1) tocaron los dos a la vez y subieron el contrato **[C]** (`backend/src/routes/acp.ts:127-138`).
  Con dos repos, cada una de esas sería dos PR coordinados.
- **Recomendación:** no. Un directorio de este repo con instalación propia da la misma
  independencia de despliegue (§5, alternativa i).

### 3.2 Runtime y contenedor propios

- **Hoy:**
  - Ada ya tiene contenedor propio: su sesión **[C]** (L2 §1).
  - Comparte el runner con todos los agentes: un solo directorio montado en cada sesión
    **[C]** (`backend/src/acp/agents.ts:124-125`, `:4028`).
  - Usa poco de la sesión: bucle del modelo, transcripción, compactación y memoria **[C]**
    (PROP §0).
- **Falta, para un contenedor que no sea una sesión:**
  - un agente sin sesión: hoy `session_id NOT NULL UNIQUE`, es una migración
    **[C]** (`backend/src/migrations.ts:3257`);
  - quién lo lanza y lo vigila: hoy es un `docker exec` del backend más un watchdog
    **[C]** (`backend/src/acp/agents.ts:4046-4079`);
  - el login de Claude en ese contenedor (§3.7).
- **Costo [I]:** medio. Una migración, una imagen más y mover una credencial.

### 3.3 Despliegue independiente

- **Hoy: no.**
  - El runner, `st`, el protocolo y el hook de Ada se copian de la imagen del backend al arrancar
    **[C]** (`Dockerfile:31-34`; `backend/src/acp/agents.ts:932-949`).
  - Un release de backend espera a cualquier mensaje en curso de cualquier agente **[C]**
    (L2 §3).
- **Lo que ya es independiente:**
  - el adaptador, que se instala aparte en un directorio por versión y se elige por agente
    **[C]** (`acp-runtime/install.sh:1-7`; `backend/src/acp/agents.ts:4057`);
  - las instrucciones que vos editás de Ada (su CLAUDE.md), que cambian desde la interfaz sin
    release **[C]** (L1C §1.3).
- **Falta:** que el paquete de Ada se instale como el adaptador. Un runner ya se reinicia solo, en
  reposo, cuando cambia su archivo **[C]** (`acp-runtime/runner.mjs:1675-1679`).
- **Costo [I]:** chico. Es la alternativa (i).

### 3.4 Integración por API y contratos explícitos

- **Hoy, la integración por API ya está:**
  - todo lo que hace el modelo pasa por rutas; ni Ada ni su runner escriben la base **[C]**
    (L1C §0 y §1.4);
  - el Core le llega a Ada por un solo canal, el reclamo **[C]** (L1C §2.1).
- **Lo que no pasa por rutas es el disco:** memoria, transcripciones, CLAUDE.md y el login. El
  backend los toca por `docker exec` o leyendo el workspace **[C]** (L1C §1.3 y §3).
- **El contrato no es explícito:** es un solo número, comparado por igualdad. Los campos del
  reclamo, los encabezados y las respuestas que lee `st` no tienen versión **[C]** (L1C §6).
- **Falta:** la lista escrita de rutas y campos que usa Ada (L1C §1 y §2 ya la tienen) y una
  prueba que falle si uno cambia.
- **Costo [I]:** chico el documento y la prueba. Medio si la memoria pasa a viajar por API.

### 3.5 Independencia del checkout y las terminales de desarrollo

- **Hoy, de las terminales de los equipos no depende:** Ada no tiene repo ni GitHub **[C]**
  (LAB §1).
- **Sí arrastra piezas de agente de programación en su propia sesión [C]** (L1C §7; PROP §0):
  - la sincronización de checkout, que termina en «no es un repositorio»;
  - la instalación de skills que después se borran;
  - el login de la cuenta, que se hace en una pestaña de terminal.
- **Falta:** soltar las dos primeras (ya era la adaptación 2 de PROP §2), y otro camino de login
  si Ada sale de la sesión.
- **Costo [I]:** chico lo primero, medio lo segundo.

### 3.6 Propiedad de memoria, conversaciones y configuración

- **Hoy [C]** (L1C §3):
  - **del Core, en la base:** conversaciones, mensajes, encargos, esperas, recordatorios,
    conocimiento, Perfil, lista de proyectos, modelo y esfuerzo;
  - **del workspace de su sesión:** la memoria nativa, las transcripciones, su CLAUDE.md y el mapa
    conversación → sesión. El Core lee la memoria del disco y la borra por `docker exec`.
- **Reparto que propongo [I]:**
  - el Core es dueño de todo lo que vos ves y de lo que tiene que sobrevivir a Ada;
  - Ada es dueña solo de su estado de trabajo (transcripciones y mapa de sesiones).
- **El caso difícil es la memoria:** hoy la ves y la borrás desde la interfaz. Con Ada fuera de la
  sesión hay tres salidas, ninguna gratis **[I]**:
  - perder esa pantalla;
  - que Ada publique su memoria al Core por una ruta: ruta y tabla nuevas, una migración;
  - que el Core le pregunte al servicio: el Core pasaría a depender de Ada, lo contrario de lo
    que pedís.
- **Costo [I]:** medio. En la alternativa (i) no cambia nada.

### 3.7 Autenticación y permisos específicos del servicio

- **Hoy [C]** (L1C §4; LAB §3.4):
  - la credencial es un HMAC que el backend recalcula: no se guarda, no vence, no se revoca por
    agente;
  - sale del backend solo por el entorno del `docker exec`; ninguna ruta la entrega;
  - el alcance está bien resuelto y sirve tal cual: la del runner entra solo a `/runner/*`, y lo
    que puede hacer Ada lo decide su perfil, releído en cada llamada.
- **Falta para un servicio:** una credencial guardada, emitida una vez, revocable y rotable por
  agente, con registro de uso.
- **La otra credencial es la de Claude.** Hoy es el login del CLI, guardado en el workspace de la
  sesión **[C]** (L1C §4.1). Un servicio necesita la suya:
  - una copia del login no sirve: si se renueva sola, rota el token que usan los agentes reales
    **[C]** (LAB §1);
  - un login aparte lo tenés que crear vos.
- **Costo [I]:** poco código y mucha sensibilidad. Toca autenticación, credenciales y base.

### 3.8 Comportamiento cuando el Manager está desconectado

- **Hoy ya se comporta bien casi en todo.** El detalle y los dos huecos están en §4.
- **Costo [I]:** chico: un aviso nuevo.

### 3.9 Compatibilidad con versiones distintas del Core

- **Hoy [C]** (L1C §6):
  - un entero, `contract: 4`, del lado del backend y del runner (`backend/src/routes/acp.ts:138`);
  - si no coinciden, el runner no recibe nada y nada falla (`backend/src/routes/acp.ts:3247-3250`);
  - nunca quedan desfasados más que unos segundos, porque viajan juntos.
- **En cuanto Ada se despliegue aparte, ese número pasa a importar por primera vez [I].**
- **Falta, en lo mínimo [I]:**
  - que el desfase se vea (hueco 1 de §4);
  - una regla en el procedimiento de deploy: un release que sube el contrato instala el paquete de
    Ada en la misma ventana;
  - la prueba de contrato de §3.4, para los campos sin número.
- **No propongo** que el Core acepte un rango de versiones: es compatibilidad hacia atrás para un
  solo consumidor.
- **Costo [I]:** chico.

### 3.10 Laboratorio paralelo sin afectar al Manager actual

- **Hoy [C]** (LAB §0 y §1): está diseñado y no construido.
  - Un mundo de laboratorio separa datos, claves, GitHub, memoria, avisos e interfaz.
  - Lo único compartido con la Ada real es la cuenta del modelo y sus límites.
  - El brazo E es la Ada de hoy fuera del contenedor, con cuatro pruebas de servicio: apagada,
    reinicio a mitad de turno, versión distinta y credencial revocada.
- **Regla del diseño:** E nunca apunta al backend real. Serían dos runners sobre la misma fila
  **[C]** (LAB §1).
- **Falta:** construir tres piezas, todas en `experiments/`.
- **Costo [I]** (LAB §4): ≈ 3 M tokens de Ada y ≈ 1,6 M de los equipos, del plan, sin gasto en
  dinero. No está autorizado.

## 4. «Shared Terminal funciona con el Manager apagado»: qué se cumple y qué no

**Ya se cumple:**

- Ada es un agente más, en su propia sesión **[C]** (L2 §1). Terminales, Files, Git, proyectos,
  tablero y los demás agentes no pasan por ella **[I]**.
- Un proyecto funciona con Ada apagada. Lo formal va del equipo a vos sin escala **[C]**
  (PROP §2).
- Lo que le escribís queda en cola, y la interfaz dice por qué: «la sesión de Ada está detenida» o
  «Ada no da señal» **[C]** (`frontend/src/acpModel.ts:777-778`).
- Las respuestas de los equipos la esperan en cola **[C]** (LAB §3.1).
- Los recordatorios te llegan igual: no usan el modelo **[C]** (L1C §5).
- El resumen diario no se pierde en silencio: dice «No corrió» y el motivo **[C]** (L1C §5).
- Una espera conjunta vence por su plazo y deja un solo aviso para cuando Ada vuelva **[C]**
  (LAB §3.1).
- Un reinicio del Core no mata un turno de Ada: el runner sigue y entrega al volver **[C]**
  (L3 §2).

**Hueco 1 · Otra versión del contrato: figura viva, sin trabajo y sin aviso.**

- Con otro número, el backend no le da nada, pero cuenta el pedido como señal de vida **[C]**
  (`backend/src/routes/acp.ts:3247-3250`; `backend/src/acp/agents.ts:3976-3979`).
- Tus mensajes esperan y nada te dice por qué **[I]** (LAB §3.3).
- Hoy dura segundos. Con Ada desplegada aparte puede durar hasta que alguien lo note.
- **Arreglo [I]:** un motivo de espera propio («Ada tiene otra versión») en el backend y su texto
  en la interfaz. Chico, sin migración. El motivo de espera espeja las condiciones del reclamo, así
  que se tocan los dos juntos.

**Hueco 2 · No hay revocación por credencial.**

- Solo se invalida borrando la sesión de Ada o rotando la clave de cifrado, que invalida todo
  **[C]** (L1C §4; LAB §3.4).
- Hoy pesa poco: la credencial no sale del backend más que hacia el contenedor de Ada **[C]**
  (L1C §4). Con un servicio fuera de la sesión, pasa a ser un requisito.

**Menor:** con la sesión de Ada detenida, la pantalla de memoria, el reinicio y «Conectar cuenta»
devuelven error **[C]** (L1C §5). Es la gestión de Ada, no el resto de Shared Terminal.

## 5. Alternativas, de menor a mayor

### (i) Dejarlo donde está y separar solo su despliegue

- **Qué es [I]:**
  - el paquete de Ada (runner, `st`, protocolo, perfil y hook) se instala en un directorio propio
    por versión, con un verbo del kit, igual que el adaptador;
  - el backend deja de copiarlo al arrancar para Ada, y lanza su runner desde ese directorio;
  - el runner de Ada toma la versión nueva solo, al quedar en reposo.
- **Qué exige del Core [I]:**
  - que la ruta del runner se elija por agente: hoy es fija para todos
    **[C]** (`backend/src/acp/agents.ts:124-125`, `:4079`);
  - el aviso del hueco 1;
  - un release de backend, una sola vez, para introducirlo. Sin migración.
- **Qué no exige:** repo, servicio, credencial nueva, agente sin sesión, mover memoria ni login.
- **Qué te toca autorizar:** un verbo nuevo del kit y una clase nueva de release. Es configuración
  de producción.
- **Vuelta atrás [I]:** apuntar al directorio de la versión anterior. Segundos, sin base.

### (ii) El mismo runtime como proceso o contenedor propio en el mismo host (brazo E)

- **Qué es:** la Ada de hoy fuera de su sesión, hablando solo por rutas.
- **Qué exige del Core [C]** (L1C §7; LAB §2.1 y §3):
  - agente sin sesión: una migración;
  - credencial de servicio: emitirla sin `docker exec`, con revocación;
  - señal de vida propia. Hoy «caída» se deriva del estado de la sesión: la interfaz diría
    «detenida» mientras Ada contesta;
  - memoria, reinicio, instrucciones y login: hoy van por `docker exec` y dejarían de funcionar.
    Hay que rehacerlos por API o perderlos;
  - quién la lanza y la vigila: un servicio más en el host.
- **Qué te toca autorizar:** credenciales, autenticación, migración, un servicio nuevo en la
  infraestructura y el login de Claude para ese servicio.
- **Qué agrega sobre (i) [I]:** Ada deja de depender de la maquinaria de sesiones (imagen,
  bootstrap). Contra tu objetivo, nada más.
- **Dato que puede cambiar la cuenta:** casi todo lo que (ii) exige está en la lista de lo que
  impide hoy ejecutar un agente en otra máquina **[C]** (L3 §6). Si la línea 3 avanza, esa base
  se construye una vez y (ii) queda barata.

### (iii) Servicio con repo, pipeline y runtime propios

- **Qué es:** (ii) más un repo, su CI, su procedimiento de release y, si el runtime es propio, el
  agente sobre la API.
- **Qué exige además [I]:**
  - contrato versionado y probado en los dos repos;
  - dos procedimientos de release que coordinar;
  - con agente propio: clave de API y el código de PROP §4.
- **Qué te toca autorizar:** todo lo de (ii), más un repo nuevo, un gasto por uso y una decisión
  de producto.

## 6. Qué te daría cada una contra tu objetivo

El objetivo declarado: actualizar, reiniciar y experimentar con Ada sin detener Shared Terminal ni
a los demás agentes.

| | Hoy | (i) | (ii) | (iii) |
| --- | --- | --- | --- | --- |
| Reiniciar | sí | sí | sí | sí |
| Experimentar | en laboratorio | igual | igual | igual |
| Actualizar | no | sí, en parte | sí, en parte | sí, en parte |

- **Reiniciar [I]:** parar y arrancar la sesión de Ada no toca a nadie más. No lo corrí.
- **Experimentar:** el laboratorio aísla igual en las cuatro columnas **[C]** (LAB §1). Una
  segunda Ada al lado de la real, en producción, no la da ninguna sin trabajo nuevo **[I]**.
- **Actualizar, «en parte» [I]:** las tres separan lo mismo, el lado de Ada: protocolo, perfil,
  hook y runner. **Ninguna evita el release de backend cuando el cambio necesita algo nuevo del
  Core** (una ruta, una tabla, una barrera).
- **La más chica que lo logra es (i).** (ii) y (iii) no actualizan nada que (i) no actualice:
  cambian quién la lanza y dónde vive el código.
- **Lo que (i) no resuelve** lo atacan las líneas 2 y 4, del otro lado: que un release de backend
  deje de costar horas a todos. Si eso sale bien, (i) vale menos, y conviene decidirla con esos
  dos documentos a la vista.

## 7. Riesgos, recuperación y laboratorio

**De (i)**

- **Dos versiones del runner en producción,** la de Ada y la del resto. Un arreglo del runner
  habría que instalarlo dos veces **[I]**. Se acota con un solo código fuente en este repo.
- **Un paquete malo no amplía permisos:** el perfil y el hook reducen superficie, no son la
  barrera **[C]** (`acp-runtime/manager.mjs:6-7`). El daño posible queda en su contenedor y en lo
  que su credencial ya permite **[I]**.
- **La batería de protecciones** hoy se corre por versión del adaptador **[C]** (PROP §6). Habría
  que correrla antes de cada instalación del paquete **[I]**.
- **Desfase de contrato:** es el hueco 1. Se arregla antes de separar.
- **Recuperación:** volver al directorio anterior.

**De (ii) y (iii)**

- **Una credencial de larga vida fuera de la sesión,** sin revocación hasta que se construya.
- **El login de Claude:** compartirlo puede dejar sin cuenta a los agentes reales **[C]**
  (LAB §1).
- **La memoria** puede quedar sin pantalla o partida entre dos lugares (§3.6).
- **Más piezas que operar** para una sola persona: un servicio, un pipeline y un contrato.
- **Recuperación [I]:** volver a la Ada de la sesión exige que siga existiendo. Mientras dure la
  comparación no se la borra.

**Comunes**

- **Condiciones de la suscripción:** si cambian, la salida es el agente propio con clave **[C]**
  (PROP §6).
- **Nada de esto se midió:** todo lo de §5 y §6 son deducciones sobre el código.

**Laboratorio**

- Es el de `@qa` (LAB): ≈ 3 M tokens de Ada y ≈ 1,6 M de los equipos, del plan, sin gasto, todo en
  `experiments/`. **No está autorizado.**
- Mide la alternativa (ii), no la (i). No mide el contenedor ni la red: en el laboratorio todo
  corre en un solo equipo **[C]** (LAB §2.2).
- La alternativa (i) no necesita laboratorio con modelo: se prueba con las pruebas del runner y
  una corrida de la batería **[I]**.

## 8. Decisiones para la persona

Cada una se contesta con una línea.

1. **¿Armamos ahora un servicio aparte para Ada, con repo y pipeline propios?**
   Recomiendo: no. Se vuelve a mirar si decidís un agente propio con clave de API, o si la línea 3
   construye la credencial de servicio y el agente sin sesión.
2. **¿Autorizás el diseño detallado de la alternativa (i)** (solo la especificación, sin
   implementar)? Recomiendo: sí, y decidir su implementación junto con las líneas 2 y 4.
3. **¿Arreglamos el hueco 1** (que se vea cuando Ada tiene otra versión)? Recomiendo: sí. Es
   chico y sirve aunque no se haga nada más. Va en un release de backend normal, con tu GO.
4. **¿Construimos ya la revocación por credencial (hueco 2)?** Recomiendo: no todavía. Solo si se
   avanza a (ii) o a la línea 3.
5. **¿Corremos el laboratorio del brazo E** (≈ 3 M tokens de tu plan)? Recomiendo: no por ahora.
   Mide la alternativa que no recomiendo. Se corre si la decisión 1 cambia.

Las siete decisiones de PROP §11 siguen iguales: esta línea no cambia ninguna.

Si más adelante se implementa (i), queda una decisión tuya: si cada actualización del paquete de
Ada necesita tu GO o alcanza con el revisor y la batería.

## Qué no se verificó

- Nada corrió: ni un reinicio de la sesión de Ada, ni una instalación aparte, ni el laboratorio.
- Que (i) no necesite migración: sale de leer dónde se elige la ruta del runner, no de un diseño
  hecho.
- Qué proporción de los cambios futuros de Ada serán solo de su lado. Miré los tres últimos.
- Lo medido del ciclo de deploy (línea 4) y su efecto sobre el valor de (i).
- Las citas a L1C, LAB, L2, L3 y PROP son a PR abiertos: pueden cambiar en su revisión.
- Condiciones y precios del proveedor: ver PROP, «Qué no se verificó».

— `@architect` (Shared Terminal)
