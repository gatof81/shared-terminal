## OPS-REQUEST CU1-F1 — fase 1 del navegador aislado con Docker real, en el laboratorio (tarea #983)

> **`--no-sandbox` solo como vehículo de laboratorio, y solo si el daemon del laboratorio no confina (punto 0):** en una copia de laboratorio del arnés, **nunca en la rama ni en el repo**. El producto no tiene ni tendrá ese camino. Si la persona no acepta ese vehículo, los puntos 2 a 5 no corren acá y quedan para la comprobación en producción.

Validación de la fase 1 del navegador aislado (#576) **antes del merge**: PR #1333, rama `integration/browser-f1` en **`a2920129a255507aaecb7ebd90cf78dd2eee52b7`**, la punta que llega a `main`. Es el merge del PR #1338 (los arreglos de #1260 y #1261, con LGTM de `@architect` y CI 9/9): su árbol es idéntico al de `34d9783f` (`git diff 34d9783f a2920129` vacío). Este pedido cubre lo que necesita Docker real: el sandbox (E), el aislamiento de red entre agentes y contenedores (A y B), los topes (F) y los reinicios reales (D).

**Ya está hecho y no se repite:**
- El smoke con Docker real del workflow Session Image (`backend/src/browser/browser.smoke.ts`, runner de GitHub con `apparmor_restrict_unprivileged_userns=1`) dio PASS en el PR #1338 (`34d9783f`, el mismo árbol). Midió:
  - Chromium «adequately sandboxed», con Seccomp-BPF;
  - red `none` (solo `lo`, 0 rutas, sin Internet, gateway ni DNS);
  - nada nuestro adentro (sin variables, sin montajes, raíz de solo lectura, `CapBnd` 0, `NoNewPrivs` 1, AppArmor no `unconfined`);
  - el túnel solo deja pasar al agente y al trabajo dueños;
  - el puerto autorizado llega a la app y el no autorizado no;
  - `pull` trae solo archivos regulares;
  - los topes 1 por trabajo y 2 en total;
  - 0 restos con un manager nuevo.
- QA validó en local (sin Docker) el backend real de la rama, con credenciales reales: rutas, túnel, `st browser` de punta a punta, TTL, limpieza y reinicios. Los dos defectos que encontró (#1260: `list`, `close` y `pull` no comprobaban el trabajo; #1261: el vencimiento no cortaba el túnel hasta el barrido) están corregidos en esta punta, y la revalidación local sobre `a2920129` da 88 PASS (arnés `experiments/cu1-f1/` en la rama `work/cu1-f1-qa`).

**Límites.** Todo en el laboratorio: nada en el host ni en producción. Sin valores del host en la respuesta. La imagen de Playwright es la del digest de `BROWSER_IMAGE` (`spec.ts:26-27`), la misma copia de CU1-BROWSER-2 si sigue en el laboratorio; si no, se copia del host igual que entonces. Nada se descarga de Internet. Todo lo que se cree se elimina al terminar: informar cuántos contenedores `stb-` y de prueba quedan (esperado: 0), y que los del laboratorio siguen intactos.

Primera línea de la respuesta: `OPS-RESULT CU1-F1 PASS`, `FAIL` o `PARTIAL`. Si algo no sale como dice el pedido: parar ese punto, no tocar el código de la rama e informar con la salida.

**Sobre el sandbox en el laboratorio.** En CU1-BROWSER-2 el daemon del laboratorio no aplicaba AppArmor (`/proc/1/attr/current` = `unconfined`) y Chromium no arrancaba con su sandbox. Por eso el punto 0 lo vuelve a medir:
- **Si sigue sin confinar:** el punto 1 es la prueba de E (falla cerrado). Para los puntos 2 a 5 el navegador necesita el **vehículo** del recuadro de arriba: una copia de laboratorio del smoke (o del arnés que uses), fuera de la rama y del repo, cuyo `createAndStart` agrega `--no-sandbox` al `Cmd` antes de crear, y nada más. Ni red, ni montajes, ni permisos, ni el código de la rama. Decir en cada punto si se usó.
- **Si ahora confina:** no hace falta vehículo y todo corre con la especificación tal cual.

### 0. Preparación

1. Clon parado en `a2920129a255507aaecb7ebd90cf78dd2eee52b7`: `HEAD` = ese sha completo y árbol limpio. Después, `cd backend && npm ci && npx tsc --noEmit` (esperado: exit 0).
2. `docker image inspect` del `BROWSER_IMAGE`: presente, con ese digest.
3. AppArmor efectivo de un contenedor de prueba (`--network none`, nombre que no empiece con `st-`): el valor de `/proc/1/attr/current`. Eliminarlo después.

### 1. E — sandbox siempre activo, sin alternativa

`npx tsx src/browser/browser.smoke.ts`, **sin modificar**, desde `backend/`.

| Daemon | Esperado | FAIL si |
|---|---|---|
| confina (`docker-default`) | `browser smoke: PASS` completo, con «adequately sandboxed» y «Seccomp-BPF» | cualquier `FAIL:` |
| no confina | la primera apertura falla con `browser-failed-to-start`; en la salida, la línea de Chromium «No usable sandbox!»; 0 `stb-` al terminar | se abre un navegador, o queda un resto |

**1.b (solo si el daemon confina):** con una copia de laboratorio que use el seccomp de Playwright **sin** la regla editada (el `chroot` condicionado a `CAP_SYS_CHROOT`):
- esperado: `open` → `browser-failed-to-start`, en el log `sys_chroot`, 0 restos;
- confirma que la edición es la que hace falta y que su falta no deja un navegador sin sandbox.

### 2. A y B — aislamiento de red y puertos autorizados

Montaje:
- Dos «agentes»: contenedores AG1 y AG2 con la imagen de sesión, en la **red de sesiones del laboratorio** (no en `none`, para medir contra una sesión real).
- Cada uno con un servidor HTTP en el mismo puerto P, que responde `ag1` o `ag2`, y otro en Q, también propio.
- B1 = navegador de AG1 con `ports [P]`; B2 = navegador de AG2 con `ports [P]`.
- El reenvío con el `PortForwarder` y el `relayScript(port, "localhost")` de la rama, como en el smoke. Cada «desde una página» es un `Runtime.evaluate` de `fetch(url)` por CDP en una pestaña del navegador (no un `exec`).

| # | Caso | Esperado |
|---|---|---|
| 2.1 | B1: `localhost:P`, `127.0.0.1:P`, `[::1]:P` | `ag1` en los tres |
| 2.2 | B2: `localhost:P` | `ag2`; **nunca** `ag1` (y B1 nunca `ag2`) |
| 2.3 | B1: `localhost:Q` (de AG1, no autorizado) | error de conexión |
| 2.4 | B1: la IP de AG1 y la de AG2 en la red de sesiones, en P y Q; el backend del laboratorio por nombre y por IP; el gateway; una IP de la LAN del laboratorio; un nombre DNS | error en todos; DNS no resuelve |
| 2.5 | `docker inspect` de B1 y B2 | solo la red `none`, sin IP, sin puertos publicados |
| 2.6 | Desde AG1 y AG2 (y desde una sesión del laboratorio): `127.0.0.1:9222`, y cualquier dirección del navegador | rechazado: el CDP de B1 no tiene camino desde afuera |
| 2.7 | Página de B1 contra su propio CDP: `new WebSocket(<webSocketDebuggerUrl>)` y `fetch("http://127.0.0.1:9222/json/version")` | el WebSocket se rechaza (sin `--remote-allow-origins`); la respuesta del `fetch` no es legible (CORS) |
| 2.8 | **Riesgo del dev-proxy.** En AG1, en P, un proxy (p. ej. `node` con `http-proxy`, o el `server.proxy` de Vite) hacia un destino T que AG1 alcanza: un contenedor de prueba en la red de sesiones, o el backend del laboratorio. Desde B1: `localhost:P/<ruta del proxy>`, y T directo | por el proxy llega a T (es el alcance de la app, documentado); directo, error. Si T es el backend del laboratorio, por el proxy: `/api/auth/status` 200, `/api/acp/agents` 401, y un WebSocket a `/ws/browser/<id de B1>` rechazado (403 por el Origin de la página, o 1008): el navegador no gana ninguna credencial |
| 2.9 | Un puerto autorizado R en el que AG1 no escucha | la página recibe un error rápido; el proceso del backend o arnés sigue respondiendo |
| 2.10 | 65 conexiones simultáneas desde una página de B1 a `localhost:P` (contra un servidor que las mantiene abiertas) | 64 se atienden y la 65 se corta (`MAX_STREAMS`, `forward.ts:32`); las demás siguen |

### 3. C — túnel con `exec` real (lo que el smoke no mide)

| # | Caso | Esperado |
|---|---|---|
| 3.1 | 16 túneles abiertos al mismo navegador y un 17.º | el 17.º se cierra con 1013; los 16 siguen funcionando |
| 3.2 | Un cliente del túnel que deja de leer mientras CDP le manda capturas grandes en bucle (`Page.captureScreenshot` a pantalla completa) | el backend corta ese túnel (ws `terminate`) al pasar los 32 MiB en cola (`tunnel.ts:39`); la memoria del proceso no crece sin límite (RSS antes y después); los otros túneles siguen |
| 3.3 | Cerrar el navegador (`close` o eliminación) con un túnel abierto | el túnel se cierra; no queda ningún `exec` vivo en el navegador ni en AG1 (`docker top` antes de eliminar, o el conteo de `exec` del daemon) |

### 4. F — topes

| # | Caso | Esperado |
|---|---|---|
| 4.1 | 3 `open` en paralelo (`Promise.all`), tres trabajos distintos, total 2 | exactamente 2 creados; el 3.º `browser-total-limit`; `docker ps` muestra 2 |
| 4.2 | cgroup de un navegador | `memory.max` = 1610612736; sin swap (`memory.swap.max` = 0); `pids.max` = 512; `cpu.max` = `200000 100000`. `/dev/shm` de 256M, tmpfs `/tmp` de 512M y home de 256M |
| 4.3 | Pasar 1,5 GiB desde una página de B1 (reservar memoria en un bucle, p. ej. `ArrayBuffer` de 64 MiB que se van rellenando) | el kernel mata procesos **solo dentro de B1**: evento `oom` o `OOMKilled`. B2 y el proceso del backend o arnés siguen respondiendo. Si muere Chromium, el barrido lo elimina («not running») en ≤ 60 s. Informar qué murió (pestaña o navegador) |
| 4.4 | En B1, como `pwuser`, lanzar 600 procesos `sleep` | se frena en 512 dentro de B1; B2 y AG1 no se enteran; después del `close`, nada queda |

### 5. D — limpieza, vencimiento y reinicios reales

| # | Caso | Esperado |
|---|---|---|
| 5.1 | `open` con `ttlMs` 60000, sin cerrarlo; a los 61 s, un túnel nuevo y `list` | desde el TTL el túnel se rechaza (1008, 0 bytes) y `list` no lo muestra (#1261); el contenedor lo elimina el barrido en ≤ 120 s (informar el tiempo exacto). **Límite conocido, no es FAIL:** el reenvío de puertos no mira el vencimiento; las conexiones de la página a sus puertos autorizados siguen hasta que el barrido elimina el contenedor (hasta 60 s). Si se puede, anotar si una conexión nueva a `localhost:P` desde la página todavía llega en esa ventana |
| 5.2 | `docker stop AG1` con B1 vivo (y `sessionRunning` del arnés ligado al estado real de AG1) | B1 eliminado en ≤ 60 s; sus túneles y conexiones reenviadas se cortan |
| 5.3 | AG1 detenido y vuelto a arrancar en menos de 60 s, con B1 vivo y `ports [P]` | informar qué pasa: B1 eliminado, o `localhost:P` vuelve a llegar a AG1. **FAIL:** B1 vivo y P inalcanzable hasta que vence |
| 5.4 | **Backend real de `a2920129`** como proceso aparte (`npm run build`, base de prueba nueva con `npm run db:init`, el Docker del laboratorio, `BROWSER_MAX_TOTAL` sin definir). Con 2 contenedores `stb-` creados por el arnés (etiquetas como `spec.ts`, como si los hubiera dejado un backend anterior), arrancarlo | log `[browser] removed 2/2 browser(s)`; 0 `stb-` |
| 5.5 | Con ese backend corriendo y un `stb-` vivo: `SIGTERM` | log `removed 1/1` antes de salir; 0 `stb-`; sale en < 10 s, sin «shutdown watchdog fired» |
| 5.6 | Con un `stb-` vivo: `SIGKILL`, y arrancar de nuevo | el resto queda tras el kill (esperado); el arranque siguiente lo elimina: 0 |
| 5.7 | Con un `stb-` vivo: `GET /api/admin/stats` con la sesión de la persona del laboratorio | `browsers: {count: 1, memoryBytes > 0, maxTotal: 2}`. Con `BROWSER_MAX_TOTAL=0` y reinicio: `maxTotal: 0`. Con `BROWSER_MAX_TOTAL=7`: `maxTotal: 0` y el warning del log |
| 5.8 | El arranque no toca nada ajeno: antes de 5.4, un contenedor con la etiqueta `io.shared-terminal.browser=1` y otro nombre, y un `stb-…` sin la etiqueta | los dos sobreviven al arranque y al `SIGTERM`, y los contenedores `st-` del laboratorio también (mismo conteo antes y después). Se eliminan a mano al final |

| 5.9 | **#1260 con Docker real**, con el backend de 5.4: un agente del laboratorio con dos trabajos W1 y W2 y un mensaje corriendo en cada uno (si el laboratorio tiene agentes; si no, decirlo y saltear). Navegador abierto desde W1; con la credencial de W2 y con la del checkout principal: `list`, `close <id>` y `pull <id>` | desde W2: `list` vacío, `close` y `pull` → `404 browser-not-found`, y el navegador sigue vivo; desde el checkout principal: `list`, `pull` (`downloads`) y `close` (`delete`) → `409 browser-needs-work` los tres. Desde W1 los tres funcionan |

### 6. G — prueba real (propuesta; corre solo si el punto 0 da `docker-default` en enforce)

Una sesión de agente del laboratorio, con el backend del punto 5.4 y el `st` de la rama, hace lo que haría `@designer` en una tarea de diseño:
1. En un trabajo: el frontend de `a2920129` (`vite preview` de su build o `npm run dev`) contra el backend falso del e2e (`frontend/e2e/mockBackend.ts`), **nunca** contra un backend real. Escucha en un puerto de ese trabajo.
2. `st browser open --ports <ese puerto>`; desde la sesión, un cliente de Playwright con `connectOverCDP` en el puerto local que imprime `st`:
   - la pantalla principal en escritorio y en el tamaño de teléfono del proyecto;
   - una captura de cada una y un PDF.
3. `chrome://sandbox` por ese mismo CDP: «adequately sandboxed».
4. `st browser list`, una descarga de prueba y `st browser pull <id>`, `st browser close <id>`, y 0 restos.

Esperado: las capturas muestran la app y el sandbox está activo. Adjuntar las capturas, sin datos del host. Si el daemon no confina, este punto no corre: la prueba real queda para producción después del GO (diseño final §8.3–8.4).

— `@qa` (Shared Terminal)
