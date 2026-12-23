# Cambios del kit r12 al kit estable (R13)

El commit `import:` de este repo es el kit r12 tal como estaba instalado en el host. El diff
contra ese commit es lo que hay que revisar.

## Qué cambia en la forma de trabajar

| r12 | Kit estable |
|---|---|
| Una carpeta `rNN/` copiada y editada a mano por release, fuera de git. | Un repo git (de root, 0700), un commit por cambio y `SHA256SUMS`. Los scripts no cambian por release. |
| Los valores de la release (FROM, imagen, manifiesto, ledger, marcadores, pins) escritos dentro de 01, 02, 03, 04 y 05. | Un archivo de datos por release (`releases/rNN.conf`) más `host.conf`. Se parsean y validan, nunca se les hace `source` (`lib/conf.sh`). |
| `env.txt` del LOG cargado con `source <(sed 's/^/export /' …)`. | `<LOG>/run.conf`, leído con el mismo parser. 01 congela copias de `host.conf` y de la release en el LOG, y los pasos siguientes se niegan si alguna cambió o si cambió el HEAD del kit. |
| Cada script verificaba lo suyo y terminaba de distintas maneras. | Mismo protocolo en todos: última línea `RESULT <paso> <OK\|FAIL\|USAGE\|BUSY> rc=<n>` y exit 0, 1, 2 o 3. Ver README. |
| `b_idle`: el estado de las conversaciones de la sesión B. | Gate de operaciones: recreación, backup o franja nocturna, bootstrap, exec y mensajes ACP pending/running/uncertain, con `--exclude-message`. No depende de ninguna sesión. |
| Token de dueño buscado por el prefijo del id de una sesión fija. | `TOKEN_OWNER_USER_ID` en `host.conf`. 01 comprueba que existe y que es admin. |
| Restauración de prueba fija en B; nombres de backups históricos escritos en 02b. | `RESTORE_TEST_SESSION` en `host.conf` (el workspace vivo más chico). 02b maneja solo el backup del run. |
| `NAS_DEST` leído del script nocturno viejo, que ya no corre. | Se lee **solo** `NAS_DEST` de la config del nocturno actual (`NAS_CONF`), con su forma validada. La clave y `known_hosts` siguen siendo los mismos del nocturno, declarados en `host.conf`. |
| 02b con `systemd-run` escrito a mano; 04 en primer plano. | `--detach` en 02b y en 04: unidad `st-kit-r<N>-<paso>`, salida en `<LOG>/<paso>.out` y resultado en `<LOG>/<paso>.result`. |
| Resultado de 02b en un directorio aparte por corrida; 04 recibía ese directorio como argumento. | `<LOG>/offhost/`. 04 recibe solo el LOG. |
| `M-dist-all.txt` y `P-dist-all.txt` dentro de la carpeta del kit. | M en `<LOG>/M-dist-all.txt`. P es el `new-image-dist-all.txt` de la release anterior, con líneas y sha256 fijados en la release. |
| `acp-acceptance.mjs` y `acp-ui-check.mjs` copiados en el kit. | 06 usa el del árbol del TARGET (`<LOG>/src`, que baja 02). El check de navegador corre desde un checkout del repo. |

## Por script

- **01-preflight**
  - **Ahora sale de datos:** imagen, P, ledger y excepción (los hashes de archivo y diff, que antes eran líneas literales del diff).
  - **Nuevo:**
    - nombres de clave de `.env` exactamente iguales a `ENV_KEY`;
    - ninguna clave de `.env` ni del entorno de compose definida en la shell del operador (antes era una lista fija de claves);
    - foto del entorno de compose;
    - identidades de `host.conf` (dueño admin, sesión de WebSocket `running`, sesión de restauración y sesiones de captura);
    - foto del esquema de D1 completo;
    - `NAS_DEST` legible;
    - gate de operaciones al final: las fotos quedan grabadas aunque salga BUSY.
  - **Se sacó:** los checks de flags puntuales (Composer, D1–D3, bg, `PROJECT_CHAT_ENABLED`, origin `observe`, `COMPOSER_CLI_MIN_VERSION`). Ahora los cubren los nombres de `.env` y el entorno hasheado, idéntico antes y después. También se sacaron el check del laboratorio `acplab`, el de `job-*` y pane records del Composer, y la exigencia de que exista `.projects` (si existe, igual se fotografía).
- **02-backup**
  - **Ahora sale de datos:** la herramienta se valida con los marcadores de backend de la release, en vez de una lista de `grep` de R10–R12, y el esquema del manifiesto tiene que ser `LEDGER_VERSION`.
  - **Nuevo:** el backup tiene que contener `RESTORE_TEST_SESSION`.
  - **Se sacó:** los `assert` de tablas P3a y de `projects` en el manifiesto, y el `grep v1.9.3` (si hace falta, ahora va como marcador).
  - **Cambio de comportamiento:** el aviso de cambios concurrentes no volátiles es FAIL (rc 1). Antes salía con 3, que en el protocolo nuevo significaría BUSY.
- **02c-finish:** corre exactamente el mismo código que el final de 02 (`lib/backup.sh`), en vez de una copia.
- **02b-offhost:** como se describe arriba. Ahora termina en FAIL si la fila que exige 04 no está toda en verde. No borra nada, ni en el NAS ni en el host. El destino en el NAS sigue siendo `manual/<backup>/`.
- **03-rollback-proof:** la etiqueta y `ROLLBACK.md` salen de los datos. El texto ahora tiene en cuenta la migración: con migración aclara que el rollback de código queda sobre el esquema nuevo y que el de datos es una restauración destructiva, solo con decisión del dueño.
- **04-deploy**
  - **Gates nuevos:** el gate de operaciones (antes del checkout y otra vez justo antes del `up`) en lugar de `b_idle` y del chequeo de sesiones recientes, el entorno de compose igual al de 01, y los nombres de `.env`.
  - **Ahora sale de datos:** marcadores, migración y pins.
  - **`NEW_IMAGE=may-equal`:** admite que el build devuelva la imagen que corre, cuando la release no toca el backend.
  - **Cambio de comportamiento:** cualquier negativa después del checkout (STOP, BUSY o una señal) deja el checkout en FROM y `:latest` en la imagen que corre. Antes quedaba a medio camino y había que seguir `ROLLBACK.md`.
  - **Se sacó:** la cadena fija de la config de compose (`true||||…|1`). La reemplaza el entorno de compose idéntico al de 01.
- **05-verify**
  - **Ahora sale de datos:** ledger y migración, esquema de D1 idéntico (o un superconjunto si hay migración), marcadores de Pages, sesiones de captura, pruebas de WebSocket (ahora también `/ws/acp`) y runtimes.
  - **Se sacó** (todo histórico):
    - los vínculos de agentes del Pilot;
    - el preflight de recreación de A;
    - las rutas de D1–D3 y del Composer;
    - el conteo de la cola de entregas;
    - la sesión B como sesión de prueba;
    - `EXTERNAL_IDENTIFIED`.
- **06 / 07:** el dueño sale de `host.conf`; 06 corre la aceptación del árbol del target; la última línea de 07 va a stderr.

## Lo que no cambió

- Ningún reintento ni rollback automático después del `up`. Solo se recrea la app (`--no-deps --no-build`).
- La excepción del `session-image/Dockerfile` se respeta y nunca se toca.
- El gate de pins con el código nuevo antes del reinicio; las identidades de sesiones, procesos MAIN de Claude y panes, idénticas antes y después; la prueba de rollback en un proyecto aislado.
- El backup sigue privado (0700/0600), tiene la copia independiente de `.st-control`, y la copia al NAS se prueba descargándola y restaurándola.
- No se borran datos, ni en D1 ni en el disco ni en el NAS.
- No cambian los accesos ni la forma de entrar al host.

## Límites conocidos

- **Gate ACP y mensajes `uncertain`:** un `uncertain` dirigido a un agente existente bloquea los deploys hasta que el dueño lo resuelva (reencolarlo o darlo por terminado). Hoy no hay ninguno. Los 12 abiertos (1 pending y 11 uncertain) son de agentes de prueba borrados: se informan y no bloquean.
- **Cambios de build o config:** una release que cambie compose, `.env.example`, los Dockerfiles o `.dockerignore` no es un caso de este kit. 04 se niega antes de mover nada. Hace falta un cambio del kit, revisado aparte.
- **Migraciones:** el camino con migración está en el código y en los tests de datos, pero todavía no corrió ninguna release con migración en este kit.
- **Lo que solo se prueba en el host:** Docker, D1, NAS y systemd. Los tests locales cubren el parser, el protocolo, los argumentos y shellcheck. El primer run real es R13, supervisado.
- **R13 no cambia el backend:** `257ab1d` y `c397de8` tienen la misma imagen de backend. El build puede devolver la imagen que corre (`may-equal`) y el `up` reinicia la app con esa misma imagen. Sirve para estrenar el kit de punta a punta; los runners ACP no se reinician porque su archivo no cambia.
