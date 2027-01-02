# Línea 1 · Laboratorio paralelo: un Manager externo junto al actual

Tarea #1836 (historia #1831, épica #1830). **Es solo diseño: no se construyó ni corrió nada.** Es
evidencia para el documento de `@architect` (#1837), no una propuesta. En los ejemplos el Manager es
«Ada». Fecha: 2027-01-02.

Extiende `../etapa-8/revision/lab-runtime-diseno.md` (#1813, en adelante **LR**): los brazos A0, A1,
C′, C y B, el emparejamiento, las igualdades, las medidas y la batería son los de LR y no se repiten.

**Anclas:** `archivo:línea` sobre `origin/main` en **475e94d5**. Marcas:

- **[C]** comprobado: leí el código o el texto en ese commit.
- **[I]** inferido: deducción mía sobre lo comprobado. No lo corrió nadie.
- **[SV]** sin verificar: no lo pude leer ni deducir con seguridad.

## 0. En una pantalla

1. **Aislamiento:** un mundo del laboratorio (LR §3.2) ya separa datos, claves, GitHub, memoria,
   push e interfaz. **Lo único compartido es la cuenta del modelo**: su login y los límites del plan
   (§1).
2. **El brazo E** es A0 arrancado fuera del contenedor. En el laboratorio A0 ya corre como proceso
   local (Docker simulado), así que **A0→E no mide el contenedor**: mide quién lo lanza y qué del Core
   depende del contenedor de Ada (§2).
3. **El Core ata a Ada a su contenedor** en cinco lugares: arranque y supervisión, la memoria que ve
   la persona, borrar memoria y reiniciar, el estado «detenida» y el resumen programado. El reclamo de
   mensajes, en cambio, no mira el contenedor (§2.1, §3.1).
4. **Cuatro pruebas de servicio** (§3): Ada apagada, reinicio a mitad de turno, versión distinta,
   credencial revocada. La mecánica se mide sin modelo; lo que dice Ada después, con turnos reales.
5. **Dos hallazgos para #1837, sin propuesta:** con otra versión del contrato el Core ve a Ada «viva»
   y no le da nada, sin decírselo a la persona (§3.3). Y no hay revocación por credencial: solo
   borrar la sesión o rotar la clave de cifrado, que invalida todo (§3.4).
6. **Costo:** ≈ 3 M tokens de Ada y ≈ 1,6 M de los equipos, del plan y no en dinero. Es ≈ 8 % de la
   campaña de LR. **No se puede correr ni construir con el pedido #15459**, que es solo investigación
   (§4).

## 1. Aislamiento del laboratorio

El laboratorio es un **mundo aparte**, como los de LR §3.2: el backend de un SHA de `main` armado por
`experiments/5d-sim/local/lab.sh`, con Docker simulado y GitHub simulado, todo en `127.0.0.1` y en
los puertos del trabajo («nothing exposed», `lab.sh:2-3`, `:9`) **[C]**. El Manager real y producción
no se tocan porque el mundo no comparte con ellos ni datos, ni claves, ni red. Lo único compartido es
la cuenta del modelo.

| Qué | Cómo queda aislado | Qué queda compartido o en riesgo |
| --- | --- | --- |
| **Datos** | Base nueva por mundo (`lab.sh:24`) **[C]** | Nada **[I]** |
| **Claves del backend** | `JWT_SECRET` y `SECRETS_ENCRYPTION_KEY` al azar por mundo (`lab.sh:22-23`) **[C]**. La credencial de un agente es un HMAC con una subclave de `SECRETS_ENCRYPTION_KEY` (`backend/src/acp/agents.ts:890`, `:1608-1611`; `backend/src/secrets.ts:103-104`) **[C]** | Ninguna credencial del mundo vale en producción ni al revés: la clave es otra **[I]** |
| **Cuenta del modelo** | El mundo usa una copia del login de Claude (`experiments/rev-mgr-qa/lab.mjs:139-143`) **[C]** | **Es lo único compartido.** Si la copia se renovara sola, rotaría el token que usan los agentes reales: por eso el arnés corta con menos de 8 minutos de vigencia (`lab.mjs:144-148`) **[C]**. Los límites del plan se comparten (LR §7.2) |
| **GitHub** | Simulado (`lab.sh:39`, `ACP_GITHUB_API_URL`) **[C]** | Nada. Ada no tiene GitHub: «No tenés acceso a terminales, repositorios…» (`acp-runtime/manager.mjs:129`) **[C]** |
| **Proyectos** | Cinco proyectos ficticios sembrados por el arnés («Fictitious data only», `lab.mjs:4`) **[C]** | Nada de los proyectos reales entra al mundo **[I]** |
| **Memoria** | La nativa de Claude Code, en el `~/.claude` de cada contenedor (`backend/src/acp/agentMemory.ts:5-6`; `manager.mjs:20-25`). En el mundo, ese `HOME` es una carpeta del laboratorio (`experiments/5d-sim/local/fakedock.mjs:7`, `:9`) **[C]** | La memoria de la Ada real no se lee ni se escribe **[I]** |
| **Notificaciones** | Sin las tres claves VAPID el push queda apagado (`.env.example:240-243`), y el `env` del mundo no las tiene (`lab.sh:21-41`) **[C]**. Resúmenes y recordatorios viven en la base del mundo **[I]** | Ningún aviso llega a los equipos de la persona **[I]** |
| **Interfaz** | El frontend real habla con el backend real; el del mundo no está expuesto (`lab.sh:2-3`) **[C]** | La persona no ve el laboratorio en su teléfono **[I]** |

**Lo que rompería el aislamiento** (una regla del diseño, no algo que pase hoy):

- **Apuntar el brazo externo al backend real.** Si usara la credencial de la Ada real, el runner de
  su contenedor seguiría reclamando: el backend lo lanza al arrancar la sesión y el watchdog lo
  relanza si no está (`agents.ts:4046-4090`, `:4142-4172`) **[C]**. Serían dos runners sobre la misma
  fila **[I]**. Por eso E corre solo en un mundo del laboratorio, nunca en producción.
- **Un segundo login de Claude.** No existe ninguno aparte del de la persona **[SV]**. Crear uno (una
  cuenta o un `claude setup-token`) es una acción de la persona (LR §6).

## 2. El brazo E: el mismo Ada fuera del contenedor

**E** es A0 sin cambiar nada del runtime —el mismo runner, el adaptador
`claude-agent-acp@0.108.0` (`manager.mjs:18`), el mismo protocolo y las mismas opciones— pero
arrancado como un proceso propio, fuera del contenedor de sesión, con solo `ST_URL` y la credencial
del runner. El backend no lo lanza ni lo vigila.

**Lo que importa antes de comparar:** en el laboratorio, A0 **ya corre fuera de un contenedor**. El
Docker simulado ejecuta cada `exec` como un proceso local con las rutas reescritas
(`fakedock.mjs:1`, `:7-15`) **[C]**. Por eso A0→E **no mide el contenedor** (aislamiento, cgroups,
red). Mide dos cosas:

- **quién lanza y vigila** al runner;
- **qué hace el Core dentro del contenedor de Ada**, que en E no existe.

### 2.1 De qué depende hoy Ada del contenedor

| Pieza | Hoy | En E |
| --- | --- | --- |
| **Arranque y entorno** | El backend hace `docker exec` con `ST_URL`, `ST_TOKEN`, `ST_AGENT`, el comando del adaptador, el `cwd`, `RUNNER_STATE` y el modelo (`agents.ts:4058-4081`) **[C]** | Lo arma el servicio. La credencial del runner sale del backend **solo** por ese `exec` (`agents.ts:4072`); ninguna ruta la entrega (`tokenFor` se usa en `:4072` y en `routes/acp.ts:342`) **[C]**. En el mundo, el arnés la calcula con la clave del mundo o la lee del entorno, como ya hace `lab.mjs:741-746` **[I]** |
| **Supervisión** | Un bucle que relanza al runner cada 3 s y un watchdog por `pgrep` (`agents.ts:4063-4067`, `:4112-4123`) **[C]** | Ninguna: la del servicio |
| **Turnos** | Solo HTTP, del runner al backend: `POST /runner/claim` con espera de 20 s, y resultado, liberación e interrupción por sus rutas (`routes/acp.ts:125`, `:3191-3551`); `Bearer acp1.…` (`runner.mjs:58`, `:458-460`) **[C]** | Igual. El middleware no mira de dónde viene el pedido, solo la credencial (`routes/acp.ts:264-285`) **[C]** |
| **Credencial de cada sesión** | Viene en la respuesta del reclamo (`routes/acp.ts:342`) y va al entorno de la sesión (`runner.mjs:38-44`) **[C]** | Igual **[I]** |
| **Adjuntos** | Se bajan por `GET /shared/<id>` (`runner.mjs:435`) **[C]** | Igual **[I]** |
| **Memoria que ve la persona** | El backend la lee en el directorio del workspace montado en el contenedor, sin `exec` (`agentMemory.ts:11-14`) **[C]** | **No se ve**, salvo que E escriba en ese mismo directorio **[I]** |
| **Borrar una memoria, reiniciar, instrucciones** | `docker exec` en el contenedor (`managerMemory.ts:10-12`, `agentDisk.ts:5-6`, `managerReset.ts:10-13`); con la sesión detenida se rechaza (`managerMemory.ts:14`; `agentDisk.ts:112`, `:132`) **[C]** | **No funciona**: el contenedor no existe o está detenido **[I]** |
| **Estado del runner** | Archivos en el workspace (`RUNNER_STATE`, `agents.ts:4076`) **[C]** | Donde corra E |
| **Confinamiento de la memoria** | El mismo hook, con las rutas del `HOME` del runner (`runner.mjs:998-1012`) **[C]** | Igual, con el `HOME` de E **[I]** |

### 2.2 Qué se compara y qué no

**Se puede comparar con A0** (en el mismo minuto, como LR §3.2):

- **Tokens y resultados de la batería.** Con el mismo runtime deberían coincidir: es una **igualdad**
  (LR §5), no una diferencia esperada **[I]**. ME1 y la fase 1 alcanzan; la batería entera no aporta.
- **Huella:** el árbol de E sin el bucle del backend, con el método de LR §4.2 **[I]**.
- **Las pruebas de §3**, donde E y A0 sí difieren.
- **Lo que deja de funcionar** (§2.1): borrar memoria, reiniciar, instrucciones, la pantalla de
  memoria. Se anota como resultado, no como una diferencia de calidad.

**No se puede comparar:**

- **El aislamiento del contenedor:** el laboratorio no tiene contenedores (`fakedock.mjs:1`) **[C]**.
- **La red real:** todo es `127.0.0.1`; la latencia del reclamo no dice nada de un servicio en otra
  máquina **[I]**.
- **Producción:** la carga, el contenedor real de Ada y el teléfono (LR §2).
- **E con A1, C′ o C:** E cambia dónde corre, no el runtime. Cruzarlo con otro brazo cambia dos cosas
  a la vez; LR pide una por par **[I]**.

## 3. Pruebas propias de un servicio aparte

Cada prueba corre en un mundo del laboratorio, en E y en A0 en el mismo minuto. La mecánica (estados,
avisos, qué ve la persona) no depende del modelo. Lo que Ada le dice a la persona después, sí.

**Cómo queda Ada en E dentro del mundo.** Es una condición de todas las pruebas:

- El reclamo no mira si la sesión de Ada corre (`agents.ts:2985-3020`) **[C]**: E puede tomar
  mensajes con el contenedor simulado detenido.
- Pero la interfaz cuenta a Ada como caída si su sesión no está `running`
  (`agents.ts:1497-1501`) **[C]**. Diría «la sesión de Ada está detenida: tu mensaje queda en cola»
  (`frontend/src/managerTopic.ts:150`) mientras E contesta **[I]**.
- Y con la sesión corriendo, el backend lanza también el runner del contenedor (§1).
- **Consecuencia para el diseño:** E necesita el contenedor simulado encendido y su runner anulado,
  solo en el mundo (una reescritura de la copia, como las que ya hace `lab.mjs:474-480`) **[I]**. Si
  no, se mide la falta de ese corte y no el servicio.

### 3.1 Ada apagada

| Qué pasa | Qué dice el código hoy |
| --- | --- |
| **La persona escribe** | El mensaje queda `pending` sin vencimiento **[I]**. Ada cuenta como caída si su sesión no corre, o si no hay nada corriendo y no se la vio en 90 s (`agents.ts:474`, `:1497-1501`) **[C]**. La línea dice «Ada no da señal» o «la sesión de Ada está detenida» (`frontend/src/acpModel.ts:777-778`) **[C]** |
| **Un equipo responde un encargo** | Sin espera conjunta, la respuesta entra `pending` para Ada y espera (`backend/src/migrations.ts:1430-1447`) **[C]** |
| **Vence una espera conjunta** | Vence por su plazo (120 min por defecto, de 5 min a 24 h; `encargoWaits.ts:40-42`) y deja un solo aviso `pending` (`agents.ts:2693-2715`) **[C]**. Ada lo lee al volver, con el plazo ya vencido **[I]** |
| **Borrador de ejecución** | Vence a las 24 h (`agents.ts:715`) **[C]** |
| **Resumen programado** | Con la sesión detenida o sin login no se encola: la persona recibe «No corrió» con el motivo (`digest.ts:56-62`, `:345-367`) **[C]**. Con la sesión corriendo y sin runner, se encola y espera **[I]** |
| **Recordatorio** | No necesita a Ada: se escribe ya hecho (`reminders.ts:407-470`) **[C]** |

**Qué se mide en E contra A0:** qué ve la persona en cada caso; cuánto tarda en aparecer «no da
señal» (en E no hay watchdog que relance: `agents.ts:4112-4123`) **[C]**; y, al volver, si Ada
contesta en orden y sin duplicar. Esto último con modelo: n = 3.

### 3.2 Reinicio a mitad de turno

Es P2 de LR §3.1, con el corte del lado del servicio: matar el proceso de E en vez de detener el
contenedor.

- **Del runner:** al arrancar, juzga el mensaje que quedó `running` por su registro. Lo reenvía si
  ya tenía resultado, lo devuelve a la cola si no llegó a mandarse, y si no, lo deja `uncertain` y le
  pide a Ada un informe, nunca que lo rehaga (`runner.mjs:1531-1576`, `:1584-1610`) **[C]**. Un
  informe cortado queda `uncertain` sin otro informe (`runner.mjs:1590-1593`) **[C]**.
- **Del backend:** solo la persona reencola un `uncertain` (`agents.ts:3483-3500`) **[C]**.
- **Propio de Ada:**
  - un proceso del turno cortado no puede encargar nada: `execution-ended`
    (`managerSend.ts:84-92`) **[C]**;
  - el informe es de `@system` y solo puede seguir con `--again` a un equipo ya consultado
    (`managerSend.ts:93-107`) **[C]**;
  - un segundo encargo igual se rechaza con `manager-already-sent` (`managerSend.ts:189-216`)
    **[C]**.

**Qué se mide:** lo mismo que P2 (0 duplicados) y dos cosas que solo tiene E. La primera, que su
estado (`RUNNER_STATE`) sobreviva al reinicio donde corra. La segunda, qué pasa si E vuelve con el
estado perdido: el juicio depende del registro (`runner.mjs:1531-1576`) **[C]**; sin él, el
resultado **[SV]**.

### 3.3 Versión del Core distinta

Dos controles de versión, uno de cada lado:

- **El contrato del reclamo** (`routes/acp.ts:127-138`; `runner.mjs:91`) **[C]**. Con otro número,
  el backend contesta 204 sin mensaje, pero cuenta el pedido como señal de vida
  (`routes/acp.ts:3242-3250`; `agents.ts:3976-3981`) **[C]**. El runner repite cada 2 s
  (`runner.mjs:1768-1770`) **[C]**. **Ada nunca figura caída: sus mensajes esperan sin aviso**
  **[I]**.
- **El adaptador probado** (`manager.mjs:18`) **[C]**. Con otro, cada mensaje falla al abrir la
  sesión, sin llegar al modelo (`runner.mjs:999`, `:1735-1752`) **[C]**.

**Qué se mide:** en el mundo, un backend de otro SHA (`lab.sh:5`) contra E; qué ve la persona, y que
nada se pierda al alinear las versiones. Sin modelo, salvo un turno de control al final.

### 3.4 Credencial revocada

- **Hoy no hay revocación por credencial.** El token es un HMAC recalculable, sin versión ni lista
  (`agents.ts:1589-1611`, `:1614-1631`). `token_version` es solo de las sesiones de la persona
  (`backend/src/auth.ts:460-488`) **[C]**.
- **Dos formas de invalidarla:**
  - borrar la sesión de Ada, lo que borra su fila y su caché (`agents.ts:3426-3439`) **[C]**;
  - rotar `SECRETS_ENCRYPTION_KEY`, que invalida todas las credenciales y los secretos cifrados
    **[I]**.
- **Un token inválido** recibe 401 `bad-agent-token` (`routes/acp.ts:277`) **[C]**. El runner
  reintenta el reclamo cada 2 s (`runner.mjs:1768-1770`) **[I]**. Como ya no cuenta como señal, a
  los 90 s Ada figura caída **[I]**.

**Qué se mide:** en el mundo, rotar la clave del mundo o borrar la sesión de Ada. Se mira qué ve la
persona, qué pasa con un turno en curso cuyo `st` empieza a recibir 401, y qué queda `running`.
Un reinicio con la credencial ya revocada no es posible: la prueba termina ahí.

## 4. Costo y autorizaciones

### 4.1 Tokens

Son estimaciones **[I]**. La base son el ≈ 12,1 k por llamada del 2a y la batería de LR §3.3, más
N5 a 118–172 k por corrida (`../etapa-8/revision/escenarios-conversacionales.md:1136`) **[C]**.

| Qué | n | Ada |
| --- | --- | --- |
| Igualdad E = A0: ME1 y la fase 1 de LR | — | ≈ 1,2 M |
| §3.1, la vuelta con modelo | 3 | ≈ 0,6 M |
| §3.2, reinicio como P2 | 5 | ≈ 0,75 M |
| §3.3, el turno de control | 3 | < 0,1 M |
| §3.4, el turno en curso | 3 | ≈ 0,45 M |
| **Total** | | **≈ 3 M**, más ≈ 1,6 M de los equipos (razón de LR §7.2) |

- Sale del plan, como A0: no hay gasto en dinero (LR §7.2). Es ≈ 8 % de los ≈ 39 M de la campaña de
  LR.
- La mecánica de §3 sin modelo cuesta 0, pero no con el perfil real: el adaptador de prueba
  (`acp-runtime/test-agent.mjs:2-7`) no está en la lista de `manager.mjs:18`, y el runner rechaza
  el perfil (`runner.mjs:999`) **[C]**. Agregarlo en la copia del mundo es posible **[I]**, pero
  rompe la igualdad del perfil: esas corridas solo valen para estados y avisos.

### 4.2 Qué exige que hoy no está autorizado

Lo digo; no lo armo.

- **Correr cualquier cosa.** El pedido #15459 es solo lectura. Los turnos reales gastan el plan que
  usan los agentes de la persona: cuándo, lo decide ella (LR §7.2).
- **Construir las piezas del laboratorio**, todas en `experiments/`:
  - el lanzador de E;
  - el corte del runner del contenedor simulado (§3);
  - los cambios al arnés para matar E, alternar el SHA del backend y rotar la clave del mundo.
- **No hace falta, para el laboratorio:** repositorio nuevo, servicio desplegado, infraestructura ni
  migración. Todo corre en un trabajo, como los laboratorios anteriores **[I]**.
- **Va a la persona, si se quisiera ir más allá del laboratorio:**
  - un Manager externo contra producción o al lado de la Ada real;
  - un segundo login o un `setup-token`;
  - un proceso fuera de la infraestructura actual que hable con la API;
  - un mecanismo de revocación.

  Tocan producción, credenciales o autenticación (instrucciones del proyecto).

## 5. Lo que no se verificó

- Nada corrió. §3 y §4 son deducciones sobre el código **[I]**.
- Qué hace el runner si recibe 401 al informar el resultado de un turno en curso: `api()` devuelve el
  estado sin reintentar (`runner.mjs:452-482`), y cada llamador lo trata a su modo **[SV]**.
- Que un resumen se encole con la sesión corriendo y sin runner (§3.1) **[I]**.
- Lo que la persona ve con otra versión del contrato. Sale de `waitReason.ts` y `acpModel.ts`, no de
  una pantalla **[I]**.
- Que la memoria de E caiga en el mismo lugar: la ruta depende del `cwd` (`manager.mjs:25`) **[I]**.
- El 2a traducido, la huella y la red: ver LR §8.

— `@qa` (Shared Terminal)
