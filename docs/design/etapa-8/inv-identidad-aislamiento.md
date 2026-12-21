# Etapa 8 · 8A·4 — Identidad, autorización y aislamiento del Manager

Investigación de `@architect` para la tarea #866 (épica #863). No cambia código, configuración ni
producción. Los ejemplos son ficticios: la colaboradora se llama «Ana» y su proyecto «Huerta Escolar».

**Etiquetas.** Cada afirmación es VERIFICADA (leída en el código de `main` en `d0692490`, con su ancla),
HIPÓTESIS (razonable, sin comprobar) o RECOMENDACIÓN. En esta parte no hay nada MEDIDO: no se corrió ningún
experimento. Lo que el Manager puede hacer hoy con el runtime y el CLI lo cubre 8A·1 (#868); la
sincronización y la proactividad, 8A·2 (#864); la interfaz, 8A·3 (#865).

## 0. Resumen

1. **El Manager puede ser un agente ACP sin proyecto, con una marca en su fila y una lista de proyectos
   autorizados.** Las dos cosas las lee el backend en cada pedido; el modelo no decide su propio alcance.
   Hoy un agente sin proyecto casi no lee nada (§2.1), así que la lectura transversal es un cambio de
   plataforma chico y acotado, no algo que se resuelva con instrucciones.
2. **El Manager no tiene autoridad propia.** Cada pedido suyo ya queda atado por el backend al mensaje de la
   persona que lo originó (`root_id`). Lo que tiene efecto determinista —aprobar un alcance, responder una
   pregunta, dar por hecha una tarea, un GO— sigue siendo un acto de la persona con su sesión del
   navegador, aunque se muestre dentro del chat del Manager (§3).
3. **Los colaboradores (8.5) no encajan en el modelo de usuarios actual.** Un usuario invitado hoy es un
   inquilino completo: crea sesiones con terminal y contenedor, y no comparte nada de ACP con nadie (§2.2).
   La recomendación es un único universo de datos (el del dueño) con colaboradores como miembros
   restringidos de proyectos concretos, y un Manager con contenedor propio por persona (§4).
4. **Dos condiciones previas de seguridad para 8.5:** el filtro de salida de las sesiones (#814) es
   bloqueante; el cifrado de variables de sesión (#763) lo es solo si el Manager de cada persona recibe
   credenciales propias después de creado (§4.6).
5. **Para la Etapa 9, la regla que hay que respetar desde ahora** es que el Manager nunca recibe una
   credencial que valga más que sus permisos: las operaciones administrativas son rutas del backend que
   proponen, y la persona aprueba (§5).
6. **Memoria:** preferencias en la memoria nativa del Manager; decisiones de un proyecto en el conocimiento
   de ese proyecto. El ámbito «global» del conocimiento no sirve para lo personal: lo leen los agentes de
   todos los proyectos (§6).

## 1. Qué hay hoy (VERIFICADO)

### 1.1 Usuarios y sesiones

| Hecho | Fuente |
| --- | --- |
| `users` tiene `is_admin` y tres cuotas; no hay otro rol, ni estado «deshabilitado», ni borrado de usuarios | `backend/src/db.ts:526-532`, `:971-977`; no existe `DELETE FROM users` en `backend/src` |
| Alta solo por invitación (el primer usuario es admin) | `backend/src/db.ts:575`, `backend/src/auth.ts:149,227` |
| Todo usuario registrado puede crear sesiones; la cuota mínima configurable es 1 | `backend/src/userQuotas.ts:234` (`min(1)`) |
| El login es un JWT de 7 días que no se revalida contra la base | `backend/src/auth.ts:24`, `:652-667` |
| Una sesión es de su `user_id`. Leerla: dueño, admin o líder de un grupo que contenga al dueño. Operarla: dueño o admin | `backend/src/sessionManager.ts:384-399`, `:453-461` |
| Archivos y escritura del workspace usan la pertenencia estricta, no observe/operate | `backend/src/routes/files.ts:20-24` |
| Los contenedores de sesión comparten una red sin filtro de salida | `backend/src/dockerManager.ts:898`; tarea #814 |
| Las variables de sesión cargadas después de crearla quedan en claro en la base y en los respaldos | tarea #763 |

### 1.2 ACP: todo cuelga de un único dueño

- Cada tabla de ACP lleva `owner_user_id` y cada lectura filtra por él: agentes, mensajes, proyectos,
  temas, tareas, conocimiento, compartidos, secretos, búsqueda (`backend/src/db.ts:3134-3160`, `:3207`,
  `:2937`; `backend/src/acp/search.ts:456-715`). Son unas 730 apariciones en `backend/src/acp`,
  `routes/acp.ts` y `db.ts`.
- El «dueño» de un pedido es el usuario de la cookie, o el dueño del agente cuyo token llega
  (`backend/src/routes/acp.ts:209-232`). No hay ninguna ruta de ACP en la que el admin vea datos de otro
  usuario: `is_admin` no aparece en `routes/acp.ts` ni en `backend/src/acp/`.
- La persona se escribe como el literal `'owner'` en `from_id`. De ese literal dependen la respuesta
  automática (trigger vigente en `db.ts:2882-2891`), la cadena que habilita secretos (`acp/agents.ts:1644-1654`) y la
  aprobación de alcance (`acp/tasks.ts:1917`). Unas 70 apariciones.
- Push va por `user_id` (`backend/src/pushSubscriptions.ts:63-150`); `/ws/acp` empuja a los navegadores
  del dueño (`backend/src/acp/agents.ts:279`).

Consecuencia: dos usuarios de la misma instalación son hoy dos universos ACP sin ningún punto en común.
No existe «proyecto compartido».

### 1.3 Qué puede un agente con su credencial

La credencial de un agente es un HMAC recomputable que nombra al agente y a su sesión ACP; no se guarda y
no elige alcance (`backend/src/acp/agents.ts:1134-1157`). Con ella:

| Recurso | Regla | Fuente |
| --- | --- | --- |
| Mensajes | Lee solo los dirigidos a él o enviados por él | `routes/acp.ts:317-318`, `:899-908` |
| Otros agentes | Los de su proyecto, completos; del resto, solo nombre y proyecto | `routes/acp.ts:401-412` |
| Enviar | El alcance se hereda del mensaje en curso; desde un tema no sale del proyecto; sin tema, a un agente de otro proyecto sale como mensaje directo | `routes/acp.ts:648-662` |
| Tareas | Solo las de su proyecto; sin proyecto, `409 no-project` | `acp/tasks.ts:443`, `:525-526`, `:779-781` |
| Conocimiento | Su proyecto y lo global; sin proyecto, `409 no-project` (tampoco lee lo global) | `acp/knowledge.ts:279-283` |
| Secretos | Solo los de su proyecto, mientras corre un mensaje, y solo si la cadena nació en ese proyecto | `routes/acp.ts:1805-1831` |
| Temas, bandeja, búsqueda, plantillas, biblioteca, preguntas | Solo la persona (token de agente: 403) | `routes/acp.ts:1240-1244`, `:1874-1877`; `docs/ACP_AGENTS.md` §6 |
| Trabajos | Delega solo un trabajo de su propio proyecto | `routes/acp.ts:571-586` |

Dos reglas existentes que el diseño del Manager debe conservar:

- **La raíz de la cadena la pone el backend.** Cada pedido entre agentes guarda `root_id`: el mensaje de la
  persona del que salió todo (`routes/acp.ts:629`). El modelo no lo escribe ni lo puede cambiar.
- **Un pedido que llega desde fuera del proyecto no abre los secretos del proyecto.** Si un agente trabaja
  sobre un pedido directo de un agente de otro proyecto, `st secret run` responde
  `403 chain-outside-project` (`acp/agents.ts:1635-1654`). Hoy esto alcanzaría también a un pedido del
  Manager: el Architect que lo atienda no puede usar los secretos de su proyecto en esa cadena.

## 2. Qué falta, visto desde la identidad

### 2.1 Para el Manager del dueño (8B–8D)

Un agente sin proyecto ya existe como concepto y puede escribirle a cualquier agente del dueño. Lo que no
puede es **leer**: tareas, conocimiento, temas y búsqueda le responden `no-project`, 404 o 403. Tampoco
puede usar `--task` ni `--work` en sus pedidos. Eso no se arregla con instrucciones: es autorización.

### 2.2 Para colaboradores (8.5)

Invitar a Ana hoy le daría un universo propio y vacío, con derecho a crear contenedores con terminal en
la máquina del dueño, salida a la red local, y ningún acceso a «Huerta Escolar». Es lo contrario de lo
pedido. Además:

- No hay forma de dar de baja a un usuario: ni estado ni borrado, y su cookie sigue valiendo hasta 7 días.
  Cambiar `JWT_SECRET` cierra la sesión de todos.
- El dueño, como admin, puede abrir la terminal de cualquier sesión (§1.1). La privacidad de Ana frente al
  dueño no existe en lo técnico: el dueño administra la máquina, la base y los respaldos.

## 3. El Manager como identidad (RECOMENDACIÓN)

### 3.1 Representación

Un agente ACP más del usuario, sin proyecto, con:

- una marca en su fila (`acp_agents.kind = 'manager'`, a lo sumo uno por usuario mediante un índice único
  parcial);
- una tabla `manager_projects (owner_user_id, project_id)` con los proyectos que la persona le autorizó.

Las rutas de lectura que hoy resuelven «el proyecto del agente» desde su credencial pasan a resolver, para
esa marca, «un proyecto de su lista», nombrado en el pedido y comprobado en la misma consulta. Un proyecto
fuera de la lista responde el mismo 404 que uno inexistente, como ya pasa entre proyectos. La lista se lee
en cada pedido (igual que `is_admin`): quitar un proyecto tiene efecto inmediato.

Sigue siendo un agente normal en todo lo demás: sesión, contenedor, slots, modelo y esfuerzo
configurables, instrucciones, skills, memoria nativa, cola, presupuestos, recuperación. No hace falta
ninguna representación nueva.

**Dónde viven sus conversaciones: costo de «sin proyecto» (VERIFICADO).** Un Manager sin proyecto no
puede tener temas ni esperas con el esquema actual:

- `conversations.project_id` es `NOT NULL REFERENCES projects` (`backend/src/db.ts:2940`); quitarlo es
  reconstruir la tabla.
- Las lecturas de temas exigen un proyecto vivo: el filtro `LIVE_PROJECT`
  (`backend/src/acp/conversations.ts:143-144`), que atraviesa listas, Pendientes y lotes, y el JOIN de
  `get` (`:295-297`). 8A·1 §5b las estima en unas 15 consultas.
- `external_waits.project_id` también es `NOT NULL` (`backend/src/db.ts:2012`): los recordatorios por hora
  de 8A·2 §4.3 no son «sin migración» para un agente sin proyecto.

**Divergencia con 8A·1.** `inv-backend-runtime.md` §5a recomienda lo contrario para el piloto: un
proyecto «personal» del Manager, oculto en la interfaz, que reutiliza temas, lectura, Pendientes, push y
esperas sin migrar nada, al precio de que el Manager tenga `project_id`. La marca y la lista de proyectos
autorizados de esta sección valen con cualquiera de las dos. Este documento no elige: la decisión se
presenta en el informe (#867).

### 3.2 Alternativas descartadas

| Alternativa | Por qué no |
| --- | --- |
| Proyecto artificial «Manager» | Aparece como un proyecto más; el Manager seguiría sin leer los otros (el alcance es un proyecto, no varios); la persona pidió expresamente evitarlo |
| Un agente Manager dentro de cada proyecto | N contextos, N memorias y N costos; ninguna vista transversal; el nombre de agente es único por dueño (`db.ts:3142`) |
| Función del backend sin agente (resúmenes por código) | No conversa ni delega; para hacerlo habría que construir el motor de orquestación que el pedido excluye. Sí sirve como complemento determinista para la proactividad (8A·2) |
| Darle al Manager la sesión de la persona (cookie o un token equivalente) | Es entregar la credencial maestra al modelo: podría responder preguntas, aprobar alcances, borrar temas y leer secretos. Incompatible con 8.5 y 9 |
| Resolverlo con instrucciones («solo consultá los proyectos X e Y») | El backend debe imponer el permiso; una instrucción no resiste una inyección de texto |

### 3.3 Qué puede y qué no la credencial del Manager

| | Permitido | Negado |
| --- | --- | --- |
| Leer | Tareas, temas, conocimiento y estado de agentes de los proyectos autorizados; sus propios mensajes | Proyectos no autorizados y sus metadatos; secretos; terminales; archivos de otros workspaces; memoria nativa de otros agentes |
| Escribir | Pedidos y avisos privados a agentes de proyectos autorizados; conocimiento (nace «sin verificar», como el de cualquier agente) | Responder preguntas; aprobar alcance; dar por hecha una tarea; mover o reasignar tareas ajenas; borrar o archivar; cambiar agentes, modelos o proyectos |
| Infraestructura | — | Deploy, GitHub, secretos, variables de sesión, operaciones de admin |

Tres decisiones de detalle:

- **Tareas: lectura sí, escritura no** (salvo, a evaluar en 8C, crear una tarea raíz con coordinador = el
  Architect del proyecto). El Architect conserva la responsabilidad: recibe el pedido y lo convierte en
  tareas. Así un encargo hecho al Manager queda registrado en el proyecto por quien lo coordina.
  **Dependencia verificada:** el origen de un objetivo es la raíz de la cadena
  (`backend/src/acp/tasks.ts:668-669`) y es único por dueño; si el Manager reparte un mismo mensaje de
  la persona a los Architects de dos proyectos, el segundo que abre su objetivo recibe
  `409 origin-other-project` (`:882-883`; 8A·1 §3.2). Este flujo, y la decisión D4, necesitan que el
  origen se identifique por mensaje y proyecto.
- **Secretos: se mantiene cerrado.** La cadena que nace en el chat del Manager no abre secretos de ningún
  proyecto (regla actual, §1.3). Es una limitación real —un trabajo que necesite un secreto hay que pedirlo
  en el proyecto— y es la opción segura para el piloto. Abrirlo sería una decisión explícita (§7, D3).
- **Destinatarios:** solo agentes de proyectos autorizados. Hoy un agente sin proyecto puede escribirle a
  cualquier agente del dueño; para el Manager el backend lo restringe a su lista.

### 3.4 Autoridad delegada

El Manager transmite; no decide. Tres clases de acción:

1. **Consultar e informar.** No requiere autoridad.
2. **Transmitir un encargo o una decisión de la persona** (funcionalidad, arreglo, prioridad, cancelación).
   El pedido del Manager lleva la raíz que puso el backend. Extensión mínima: el destinatario de un pedido
   del Manager puede leer el mensaje raíz de esa cadena (hoy `st get` le respondería 404 porque no es un
   mensaje suyo), y su encabezado lo dice: «pedido del Manager por el mensaje #N de la persona». El
   Architect contrasta el encargo con las palabras literales de la persona, no con la paráfrasis del
   modelo. Solo se expone ese mensaje, no el resto del chat privado.
3. **Actos con efecto determinista**: aprobar un alcance, responder una pregunta de un agente, `done`,
   un GO. **Nunca los hace el Manager.** El chat del Manager puede mostrar el pendiente como una tarjeta, y
   el clic lo envía el navegador de la persona a la ruta que ya existe (`POST /questions/:id/answer`, que
   rechaza todo token de agente). No se crea autoridad nueva: se acerca el botón.

Un hueco verificado para la clase 3: la aprobación de alcance por mensaje exige un mensaje de la persona
**publicado en el proyecto de la tarea** (`acp/tasks.ts:1904`, `:1917`). «Sí, aprobá ese alcance» escrito
en el chat del Manager es un mensaje directo y no sirve como evidencia. Para el piloto alcanza con la
tarjeta (la aprobación se registra en el proyecto). Aceptar la raíz de una cadena del Manager como
evidencia es posible, pero conviene decidirlo con uso real (§7, D2).

En 8.5 la misma regla escala sola: la autoridad de un pedido es la del **usuario autor de la raíz**, y el
backend la evalúa contra los permisos de ese usuario en el proyecto destino.

### 3.5 Contra duplicados y bucles

Ya existen y aplican al Manager sin cambios (VERIFICADO): presupuesto de rondas por raíz
(`routes/acp.ts:638-642`), profundidad máxima (`:643-647`), idempotencia del envío dentro de una ejecución
(`:619-623`) y prohibición de escribirse a sí mismo (`:596-608`). La respuesta de un agente a un pedido del
Manager vuelve solo al Manager.

## 4. Colaboradores y Manager por usuario (8.5)

### 4.1 Modelo recomendado: un universo, miembros restringidos

Los datos siguen siendo todos del dueño de la instalación (`owner_user_id` no cambia de significado). Se
agrega:

| Pieza | Para qué |
| --- | --- |
| `users.role` (`owner` · `collaborator`) y `users.disabled_at` | Un colaborador no crea sesiones, proyectos ni agentes; la baja se comprueba en cada pedido |
| `project_members (project_id, user_id, permisos)` | Qué proyectos ve Ana y qué puede hacer en cada uno |
| `author_user_id` en los mensajes de personas (NULL = el dueño) | Saber quién escribió; es la base de la autoridad delegada |
| Un tercer tipo de llamador en `routes/acp.ts`: `member` | Lista corta de rutas permitidas, cada una filtrada por membresía; todo lo demás, 404 |
| `acp_agents.serves_user_id` en el Manager de Ana | Su chat, sus temas privados y su lista de proyectos son los de Ana |

El Manager de Ana es un agente del universo del dueño, con sesión y contenedor propios. La sesión es del
dueño, así que Ana no tiene terminal, archivos ni Git sobre ella: `assertOwnership` ya se lo niega.

**Alternativa descartada: cada usuario con su universo y permisos cruzados.** Rompe el supuesto de que
toda consulta filtra por un único dueño (unas 730 apariciones), un `@nombre` pasa a ser ambiguo
entre usuarios (los nombres son únicos solo dentro de cada dueño, `db.ts:3142`), hay que enrutar mensajes entre universos, y Ana sería dueña de la sesión de su Manager: tendría
terminal y, con ella, el token del agente y la red local.

### 4.2 Qué se aísla por usuario

| | Cómo |
| --- | --- |
| Contexto | Sesiones ACP del contenedor de su Manager |
| Memoria | La memoria nativa vive en el workspace de ese contenedor (`acp/agentMemory.ts:1-22`) |
| Ejecución | Contenedor propio; sin él, dos personas compartirían proceso, disco y memoria |
| Credenciales | Token del agente propio, con su lista de proyectos. Login del modelo: ver D6 |
| Conversaciones | Temas privados del Manager marcados con el usuario al que sirve |
| Identidad visual | El mismo nombre y aspecto «Manager» para todos: es presentación, no identidad |

### 4.3 Lo que hay que cuidar en cada superficie

- **Conocimiento.** Lo global es solo del dueño y hoy lo leen todos sus agentes: el Manager de Ana no debe
  leerlo. Una entrada escrita por Ana no puede nacer «vigente, verificada por la persona» (hoy esa
  condición es la que hace que se ofrezca sola a los agentes): nace sin verificar, o con verificación de
  colaboradora que no cuenta para el ofrecimiento automático.
- **Búsqueda.** El filtro por membresía va en la misma consulta, por índice, sin filtro opcional
  (invariante del repo; `acp.sqlite.test.ts` comprueba los planes).
- **Adjuntos.** Un adjunto se valida contra el alcance del mensaje (`acp/shared.ts:435-459`). Los del chat
  privado tienen alcance «directo», que hoy es un único cajón por dueño: hay que separarlo por usuario
  para que los de Ana y los del dueño no compartan almacén ni cuota.
- **Notificaciones.** La suscripción push ya es por usuario. El envío tiene que resolver membresía en el
  momento de enviar, no al suscribirse. `/ws/acp` necesita el mismo filtro por socket.
- **Preguntas y aprobaciones.** Hoy «solo la persona» significa «el dueño». Pasa a ser «un usuario con ese
  permiso en ese proyecto», y la respuesta guarda quién fue.
- **Secretos, terminales, código, infraestructura.** Ninguna ruta para miembros. No es un permiso que se
  apaga: no existe.

### 4.4 Revocación y datos retenidos

| Qué | Al quitar un proyecto a Ana | Al dar de baja a Ana |
| --- | --- | --- |
| Acceso por API, búsqueda, push, socket | Inmediato (membresía leída en cada pedido) | Inmediato (`disabled_at`, también leído en cada pedido: la cookie dura 7 días) |
| Lo que escribió en el proyecto | Queda: es historia del proyecto | Queda |
| Sus adjuntos en el proyecto | Quedan en el almacén del proyecto | Quedan |
| Su chat privado con el Manager | Queda | Decisión del dueño: archivar o borrar (D5) |
| Contexto y memoria de su Manager | **Residuo**: ya contienen lo leído y no se puede purgar por proyecto. Opción: reiniciar su contexto y vaciar su memoria | Se borra la sesión del Manager (el borrado definitivo purga el workspace) |
| Respaldos anteriores | Lo conservan todo, como hoy con los temas borrados | Igual |

### 4.5 Límite que hay que decir en voz alta

En una instalación personal, el dueño administra el servidor, la base y los respaldos, y como admin puede
abrir cualquier sesión. La interfaz puede no mostrarle el chat privado de Ana, pero no se le puede
garantizar a Ana privacidad técnica frente al dueño. Conviene que Ana lo sepa al ser invitada.

### 4.6 Dependencias de seguridad

- **#814 (las sesiones alcanzan la red local y el NAS) — bloqueante para 8.5.** El Manager de Ana ejecuta
  herramientas dentro de un contenedor con esa salida; un pedido suyo, o un texto inyectado en lo que el
  Manager lee, llegaría a la red de la casa. Para el Manager del dueño (8B) no agrega un riesgo que no
  tengan ya los demás agentes, pero es el agente que más texto ajeno lee: conviene resolverlo antes del
  piloto integral.
- **#763 (variables de sesión en claro) — condicional.** Un colaborador no tiene ninguna ruta hacia las
  variables de sesión. Bloquea solo si el Manager de cada persona necesita una credencial propia cargada
  después de crear la sesión: esa vía la deja en claro en la base y en los respaldos. Las variables
  tipadas como secreto al crear la sesión sí se cifran. Y es bloqueante para la Etapa 9 si alguna
  credencial administrativa fuera a vivir en una sesión (no debería: §5).
- **Herramientas del Manager (respondido en 8A·1 §1):** hoy no se le puede quitar ninguna herramienta a
  un agente en particular. El runner pone toda sesión en `bypassPermissions`
  (`acp-runtime/runner.mjs:848`) y `st` se ejecuta por shell. La única vía existente sería un
  `permissions.deny` en la configuración sembrada al crear la sesión; que ese modo lo respete dentro del
  adaptador ACP sigue sin verificar (HIPÓTESIS).

## 5. Administración autónoma (Etapa 9)

Regla de diseño: **el Manager pide; el backend ejecuta; la persona aprueba.**

- Cada operación administrativa es una ruta específica del backend (crear proyecto, crear agente desde
  una plantilla, crear repositorio, invitar a alguien), con parámetros validados y un permiso con nombre.
- El Manager tiene una lista de capacidades, como tiene una lista de proyectos. Una capacidad lo habilita
  a **proponer** la operación, no a ejecutarla.
- La propuesta queda registrada y la persona la aprueba con su sesión, igual que una pregunta. El backend
  ejecuta con credenciales que guarda él. El modelo nunca ve un token de GitHub o de Cloudflare.
- Ya hay dos precedentes en el repo: el token de GitHub reservado que el backend usa y ningún agente
  recibe (`docs/ACP_AGENTS.md` §4d, `RESERVED_SECRETS`), y la cuenta restringida de deploy en la que cada
  paso que escribe necesita la firma del dueño (`ops/st-ops/README.md`).

Decisiones de la Etapa 8 que serían **incompatibles** con esto, y por eso se evitan:

| Decisión a evitar | Por qué rompe la 9 o la 8.5 |
| --- | --- |
| Que el Manager actúe con la cookie o un token equivalente al de la persona | En la 9 sería una credencial maestra en manos del modelo |
| Guardar tokens de proveedores en variables de sesión o en secretos legibles por el Manager | El modelo los puede imprimir; además #763 |
| Permisos del Manager escritos en sus instrucciones o en su memoria | No son imponibles ni revocables; la Etapa 6 ya movió los permisos «creídos» fuera de la memoria |
| Modelar «proyectos autorizados» como pertenencia del Manager a un proyecto | Un agente participa en un solo proyecto; no escala a varios ni a colaboradores |
| Asumir en código nuevo que la persona es siempre `'owner'` | En 8.5 hay más de una persona; conviene que lo nuevo ya guarde el usuario autor |
| Un Manager único compartido entre personas | Mezcla contexto y memoria; no hay forma de aislarlo después |

## 6. Memoria

VERIFICADO: el conocimiento tiene dos ámbitos, proyecto y global; lo global lo escribe solo la persona y lo
leen los agentes de todos sus proyectos, y hasta se les ofrece solo con sus tareas
(`docs/ACP_AGENTS.md` §4i). La memoria nativa de un agente es una carpeta de su workspace, común a sus
slots, que la persona puede leer desde la interfaz (`acp/agentMemory.ts`).

RECOMENDACIÓN, sin construir nada nuevo para el piloto:

| Qué recordar | Dónde | Por qué |
| --- | --- | --- |
| Preferencias de la persona, forma de trabajo | Memoria nativa del Manager | Ya existe, es privada de ese agente y por usuario en 8.5 |
| Decisiones sobre un proyecto | Conocimiento de ese proyecto, con su fuente | Fuente única: la ven también los agentes del proyecto |
| Encargos y seguimientos de un proyecto | Tareas del proyecto | El tablero ya es la verdad; el Manager lo lee, no lo copia |
| Compromisos personales, ideas postergadas, recordatorios con fecha | Memoria nativa para el texto; el disparo por fecha lo define 8A·2 | Necesitan un disparador determinista, no solo un lugar |

Límites conocidos de la memoria nativa: no entra en la búsqueda de la persona, no tiene historial ni
verificación, la persona no la edita desde la interfaz, y su índice se carga en cada sesión (costo de
contexto que crece). Regla que se mantiene de la Etapa 6: la memoria informa, no autoriza.

Un ámbito «personal» del conocimiento (visible solo para la persona y su Manager) es la primera extensión
razonable si el piloto muestra que eso no alcanza. No se recomienda usar el ámbito global para lo
personal.

## 7. Decisiones para la persona

| | Decisión | Recomendación |
| --- | --- | --- |
| D1 | ¿El Manager como agente con marca y lista de proyectos autorizados? Dónde viven sus conversaciones (sin proyecto o proyecto personal, §3.1) se decide en el informe | Sí a la marca y la lista |
| D2 | ¿Una aprobación de alcance dicha en el chat del Manager vale como evidencia? | No en el piloto: se aprueba con la tarjeta, que registra en el proyecto |
| D3 | ¿Un encargo hecho por el Manager puede usar los secretos del proyecto destino? | No en el piloto; medir cuántas veces estorba |
| D4 | ¿El Manager puede crear tareas raíz en un proyecto, o solo pedirle al Architect? (depende de corregir `origin-other-project`, §3.3) | Solo pedir, en 8C; revisar con uso |
| D5 | 8.5: al dar de baja a una colaboradora, ¿su chat privado se archiva o se borra? ¿Se le avisa que el dueño administra los datos? | Borrar con la sesión de su Manager; avisar al invitar |
| D6 | 8.5: ¿con qué cuenta del modelo corre el Manager de una colaboradora, y quién paga ese consumo? | Sin recomendación técnica: es costo y condiciones del proveedor |
| D7 | ¿Resolver #814 antes del piloto integral (8E) y, en todo caso, antes de 8.5? | Sí |
| D8 | ¿Ámbito «personal» del conocimiento ahora o después del piloto? | Después |

## 8. Riesgos

- **El Manager como intermediario engañado.** Lee texto de muchos proyectos y de fuentes externas, y puede
  escribirle a todos. Una instrucción inyectada en un proyecto podría intentar que pida algo en otro.
  Mitigan: la lista de proyectos, la ausencia de autoridad propia, los secretos cerrados, el presupuesto
  por raíz, y que el destinatario lea las palabras literales de la persona.
- **Residuo tras revocar.** El contexto y la memoria del Manager conservan lo leído (§4.4).
- **Ampliar el significado de «la persona».** Es el cambio más delicado de 8.5: toca la respuesta
  automática, la cadena de secretos y la aprobación de alcance. Conviene hacerlo en una entrega propia, con
  sus pruebas, y no mezclado con el Manager del dueño.
- **Privacidad aparente.** Prometerle a una colaboradora más de lo que la instalación garantiza (§4.5).

## 9. Qué no se verificó

- Si `permissions.deny` se respeta bajo `bypassPermissions` dentro del adaptador ACP (§4.6, 8A·1 §1).
- Cuánta memoria y disco cuesta un contenedor de Manager por persona: hay datos de base en
  `docs/design/etapa-7/inv-recursos.md`; no se midió un Manager.
- Los planes de consulta de las lecturas con lista de proyectos o membresía: se comprueban al implementar.
