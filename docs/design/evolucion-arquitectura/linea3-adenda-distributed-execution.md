# Línea 3 · Adenda: el primer caso de Distributed Execution

Tarea #1856 (historia #1833, épica #1830). Completa a
[linea3-propuesta.md](./linea3-propuesta.md) («la propuesta») sin reescribirla. Solo investigación y
diseño: nada se implementó, instaló ni probó, y el contexto que dio la persona no autoriza
implementar.

## Resumen (una pantalla)

**El caso:** sumar por momentos una estación de trabajo con GPU y herramientas multimedia, que no
está siempre encendida y corre otro sistema operativo, para un agente especializado. Si se apaga,
todo lo demás sigue. Sin traslado de agentes en la primera etapa.

**Qué cambia de la propuesta:**

- Ya hay máquina y uso concretos, así que la ejecución remota deja de ser hipotética y pasa a tener
  un primer paso definido.
- Ese primer paso es **más chico que el worker** de la propuesta: un **agente con runner externo**.
  El runner corre en un contenedor del nodo y habla con el Core como hoy; el Core no maneja ese
  contenedor. No hace falta el protocolo de worker.

**Qué no cambia:**

- Separar planos sigue sin mejorar los deploys.
- Endurecer lo de hoy (alternativa a) sigue yendo primero, y ahora importa más: con un nodo remoto
  los cortes de red son normales, no excepcionales.
- El worker completo (terminal, Files, Git y backup del nodo) y el traslado de agentes quedan para
  la segunda etapa.

**Lo que la persona resigna en la primera etapa, para ese agente:** terminal, Files y Git desde la
web, trabajos con worktree, y backup. Los mensajes, las respuestas y los archivos que comparte sí
quedan en el Core.

### Marcas

- **[comprobado en código]**: con ancla, o citando la evidencia (L1-ev, L2-ev, L3-ev: los mismos
  tres documentos que cita la propuesta).
- **[documentado]**: lo dice la documentación oficial del producto, con enlace. No se probó.
- **[inferido]** y **[sin verificar]**: como en la propuesta.

## 1. Por qué alcanza con un runner externo

Lo que ya sirve tal cual [comprobado en código]:

- El runner inicia siempre la conexión, por HTTP, y el Core nunca le habla (L3-ev §3). Un nodo sin
  dirección fija ni puertos abiertos no es un problema.
- La dirección del Core que usa el runner es configurable (`backend/src/acp/agents.ts:109`).
- El runner aguanta al Core caído sin tope y entrega el resultado una sola vez (L3-ev §3 y §5). Es
  la preferencia de la persona: procesos que siguen en cortes breves y se reconectan.
- Compartir un archivo es una subida por HTTP y queda guardado en el Core, por proyecto
  (`acp-runtime/bin/st:1164`, `backend/src/acp/shared.ts:1-17`). El resultado multimedia llega a la
  persona sin disco compartido.
- «Agente no disponible» ya existe: 90 s sin señales del runner y sin turno en curso (L1-ev §2.2).
  Los mensajes quedan en espera y se toman cuando el runner vuelve.
- Si la versión del runner no coincide con la del Core, no toma trabajo y no rompe nada (L2-ev §5).

Lo que hoy lo impide [comprobado en código salvo que diga otra cosa]:

- Un agente **es** una sesión que el Core creó: la fila lo exige, y el Core lo lanza y lo vigila por
  el Docker local (L1-ev §2.2). Hace falta un agente cuya sesión el Core no maneja.
- El runtime del runner se monta desde un directorio del host del Core (L3-ev §6). El nodo tiene que
  poder bajarlo.
- La credencial del runner no vence ni se revoca por agente (L1-ev §4).
- Nada impide hoy que dos copias del mismo runner, en dos máquinas, pidan trabajo con la misma
  credencial: la exclusión es un candado dentro del contenedor (L3-ev §6) [inferido].
- Si las rutas del runner se pueden alcanzar desde fuera de la red del host [sin verificar].

## 2. El caso contra las opciones de §5 de la propuesta

- **Opción 3, sesión remota descartable: encaja con la primera etapa.** Un solo agente, sin traslado,
  en una máquina que se apaga. Es lo más chico que le da lo que pide.
- **Opción 1, workspace en el worker y leído por el Core:** es la segunda etapa. Hace falta cuando
  la persona quiera terminal, Files o backup de ese nodo, o mover agentes.
- **Opción 2, disco compartido:** no aplica. El nodo no está siempre y corre otro sistema.

«Descartable» acá significa: lo que vale sale del nodo por `st share` o por git. El workspace del
nodo puede conservarse entre encendidos, pero nadie lo promete.

## 3. Lo específico de este caso

### El nodo corre otro sistema operativo

Las sesiones son contenedores Linux. Opciones:

1. **Contenedor Linux con la GPU pasada adentro.**
   - En Windows, Docker Desktop lo admite para GPU NVIDIA, solo con el motor WSL 2 y con drivers que
     lo soporten [documentado:
     [GPU support in Docker Desktop for Windows](https://docs.docker.com/desktop/features/gpu/)].
   - El driver va en el sistema anfitrión, no dentro de Linux, y solo se puede pasar «todas las GPU»,
     no una elegida [documentado:
     [CUDA on WSL User Guide](https://docs.nvidia.com/cuda/wsl-user-guide/index.html)].
   - En macOS no encontré que Docker Desktop lo ofrezca [sin verificar].
   - Que la imagen de sesión actual sirva así, y con qué herramientas adentro [sin verificar]. Las
     herramientas multimedia habría que instalarlas en Linux, aparte de las de escritorio.
2. **Contenedor Linux sin GPU, que usa las herramientas instaladas en el anfitrión** por la interfaz
   local que expongan. El agente coordina; la GPU la usan los programas de siempre. Depende de cada
   herramienta [sin verificar].
3. **Runner directo sobre el sistema anfitrión, sin contenedor.** Descartado: el runner supone
   utilidades de Linux (L2-ev §1) [inferido] y el agente vería todo el disco personal.

Recomendación: contenedor siempre. Entre 1 y 2 decide una comprobación en el equipo (§6).

### Alta, baja y credencial del nodo

- **Alta:** la persona crea el agente externo en el Core y recibe una credencial del nodo. En el
  nodo corre un solo comando que baja el runtime, levanta el contenedor y arranca el runner.
- **Baja:** apagar el contenedor, o la máquina. Para siempre: revocar la credencial en el Core.
- **Credencial:** propia del nodo, guardada como resumen, revocable sola, y que sirve solo para ese
  agente. Revocarla no debe tocar a ningún otro agente ni obligar a rotar la clave del Core.

### Qué ve la persona

- **Nodo encendido:** un agente más, con una marca de que corre fuera del host.
- **Nodo apagado:** «no disponible»; sus mensajes esperan. Igual que hoy con un runner caído.
- **Se apagó a mitad de un turno y vuelve:** el mensaje queda `uncertain` para que la persona lo
  revise; no se reenvía solo [comprobado en código para el reinicio del host, L3-ev §2; en un nodo
  remoto, inferido].
- **Se apagó a mitad de un turno y no vuelve:** el mensaje queda en curso sin fin, porque nada lo
  vence (L3-ev §5) [inferido]. Hace falta una acción de la persona para darlo por interrumpido.
- **Capacidades:** un texto corto que declara el nodo al conectarse («GPU», «generación de imagen y
  video») y que el Core solo muestra. Sin planificador: con un nodo y un agente no hay nada que
  repartir.

## 4. Qué no necesita la primera etapa

- **Traslado de agentes:** el agente nace y vive en ese nodo.
- **Planificador o asignación por recursos:** segunda etapa.
- **Disco compartido.**
- **El protocolo de worker** (terminal, Files y Git desde la web).
- **Backup del nodo.** La recuperación que sí tiene: mensajes, respuestas y archivos compartidos
  están en el Core y entran en su backup. Lo que se pierde si el nodo muere: su workspace, las
  transcripciones y la memoria del agente. Eso tiene que verse en la interfaz, junto al agente.

Las garantías del resto de las sesiones no cambian.

## 5. Riesgos

- **Una máquina personal como ejecutor.** El agente ve lo que se monte en su contenedor y nada más;
  por eso se descarta el runner sin contenedor. Regla propuesta: una carpeta de trabajo elegida, y
  ninguna otra del disco. Con la opción 2 de §3 el agente además puede manejar las herramientas del
  anfitrión: lo que esas herramientas puedan leer, él lo alcanza [inferido].
- **La cuenta del modelo en el nodo.** Hoy la credencial de Claude vive en el workspace de la sesión
  (L1-ev §4.1). En el nodo quedaría en el disco de una máquina de uso general. Los secretos del
  proyecto que se le entreguen, igual.
- **Dos ejecutores para el mismo agente** (el comando de alta copiado a otra máquina, o un
  contenedor viejo que quedó vivo). Regla propuesta: el Core acepta una sola instancia por agente y
  rechaza a la segunda; la nueva solo reemplaza a la anterior cuando esa dejó de dar señales.
- **Cortes frecuentes.** Un equipo que se suspende o cambia de red corta más que un servidor. Los
  dos huecos de §6 de la propuesta (pregunta duplicada, `st` sin reintento) se notarían más.
- **Versiones.** El nodo puede pasar semanas apagado. El entero de contrato lo cubre: al volver, baja
  el runtime nuevo antes de tomar trabajo.

## 6. Pasos y laboratorio

Ninguno está autorizado todavía. Cada uno sirve aunque el siguiente no se haga.

1. **Endurecer lo de hoy** (propuesta, alternativa a).
2. **Comprobación de viabilidad en el equipo**, una sola vez y con la persona en la computadora: que
   un contenedor Linux vea la GPU, y cuál de las opciones 1 o 2 de §3 conviene.
3. **Agente externo en el Core:** sesión no manejada, credencial del nodo revocable, una sola
   instancia, descarga del runtime, acción para dar por interrumpido un turno. Toca autenticación y
   base de datos.
4. **Comando de arranque del nodo.**
5. **Segunda etapa:** worker con terminal, Files y backup; después, traslado y asignación.

**Laboratorio (solo diseño).** Los casos N1–N7 se pueden ensayar con un segundo Docker cualquiera,
sin el equipo real [inferido]:

- **N1.** El nodo arranca y el agente aparece disponible con sus capacidades.
- **N2.** Nodo apagado: sus mensajes esperan y los demás agentes no notan nada.
- **N3.** Nodo apagado a mitad de un turno y vuelto a encender: `uncertain`, una sola vez.
- **N4.** Reinicio del Core con el nodo a mitad de un turno: el resultado entra una vez.
- **N5.** Corte de red de 5 minutos con un turno y una pregunta abierta: sin pérdidas ni duplicados.
- **N6.** Una segunda copia del nodo: rechazada.
- **N7.** Credencial revocada: no toma trabajo; los demás agentes siguen.
- **N8.** Compartir un video grande desde el nodo.
- **N9.** (En el equipo real) la GPU visible y usable desde el contenedor.

## Decisiones para la persona

Una línea cada una.

1. **¿Vale como primera etapa un agente en el nodo sin terminal, Files, Git ni trabajos desde la
   web?** Recomiendo **sí**: es lo más chico que te da el agente con GPU.
2. **¿Aceptás que ese nodo no tenga backup, dicho en la interfaz?** Recomiendo **sí**.
3. **¿El agente del nodo corre siempre en contenedor y ve solo una carpeta elegida?** Recomiendo
   **sí**.
4. **¿La cuenta de Claude puede quedar guardada en ese equipo?** Recomiendo **sí, con un inicio de
   sesión hecho ahí**, y sin secretos de proyecto salvo los que elijas.
5. **¿Orden?** Recomiendo después de endurecer lo de hoy y sin adelantarse a 8C.1, continuidad ni
   Cross-Project.
6. **¿Hacemos la comprobación en tu equipo (necesita computadora, una vez)?** Recomiendo **sí**,
   cuando apruebes el alcance; te paso los pasos juntos.
