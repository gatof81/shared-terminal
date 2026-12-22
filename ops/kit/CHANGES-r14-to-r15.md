# Kit: cambios para R15 (releases que cambian build/config)

**Por qué.** R15 (`4d61658` → `7070c5d`, programa de simplificación #731–#734) frenó en 04:
`STOP: a build/config file changed between FROM and TARGET … nothing moved`. El kit negaba toda release que
tocara `docker-compose.yml`, `.env.example`, `Dockerfile`, `.dockerignore` o `backend/Dockerfile`, y lo
descubría recién en 04, después del backup.

**Qué cambia.** La release puede declarar sus cambios de build/config y el kit los comprueba exactos:

- `BUILD_FILE_CHANGED` (lista): los archivos de ese grupo que cambian. Conjunto exacto, en 01 (sobre una copia
  de los árboles de FROM y TARGET en el LOG; el checkout desplegado no se toca) y en 04 (sobre el repo
  desplegado, antes del checkout). Sin declarar nada, el comportamiento es el de antes.
- `COMPOSE_ENV_REMOVED` / `COMPOSE_ENV_ADDED` (listas de nombres): las variables que salen / entran del entorno
  de la app en compose. 01 resuelve el `docker-compose.yml` del TARGET contra el `.env` actual
  (`compose_env_snapshot_of`, `--project-directory` = el checkout) y exige que difiera del actual solo en esas
  claves, con el mismo hash en todas las demás (`env_delta_check`; nunca imprime valores). 04, tras el checkout,
  exige el entorno que 01 resolvió y la misma diferencia; 05 la exige sobre el entorno del contenedor nuevo y el
  de compose. Antes los tres pedían igualdad total.
- Reglas en `release_coherent`: sin duplicados, una clave no puede estar en las dos listas, y declarar claves
  exige `BUILD_FILE_CHANGED=docker-compose.yml`.
- 01 también comprueba que ninguna clave del compose del TARGET esté puesta en el shell del operador.
- 01 exige que no haya `docker-compose.override.yml` (ni `compose.yml`/override) en el checkout ni `COMPOSE_FILE`
  en `.env` o en el entorno: 01 resuelve el compose del TARGET con `-f` explícito y 04 con el `dc config`
  normal, y así los dos resuelven lo mismo (NIT de @architect).
- 01 comprueba que el archivo de la excepción del worktree (`WORKTREE_EXCEPTION_PATH`, hoy
  `session-image/Dockerfile`, el pin local del CLI) sea el mismo en FROM y TARGET: si cambia, el checkout de 04
  se niega (git no pisa un cambio local), y ahora se sabe en el preflight. **R15 tiene este caso** (#734 cambia
  `session-image/Dockerfile`): hay que resolver la excepción antes, decisión del owner.

**Lo que no cambia.** `.env` no se toca ni se compara de otra forma (sha igual al de 01). El rollback
(`ROLLBACK.md`) ya hacía el checkout de FROM antes del `up`, así que vuelve también al compose de FROM.
La imagen de sesión sigue fuera del kit.

**Tests.** `tests/conf.test.sh` 79, `tests/common.test.sh` 83 (nuevos: tipo `buildfile`, reglas de coherencia,
`build_files_check` sobre un repo git real, `env_delta_check` en cada caso), shellcheck limpio. Prueba en el host
(directorio temporal, solo lectura) con los datos de R15: build files `[.env.example Dockerfile
docker-compose.yml]` ok; compose del TARGET 29 claves = las 36 actuales menos las 7 declaradas, ok; sin declarar
una de ellas, FAIL nombrándola.

**R15 declara:**

```
BUILD_FILE_CHANGED=.env.example
BUILD_FILE_CHANGED=Dockerfile
BUILD_FILE_CHANGED=docker-compose.yml
COMPOSE_ENV_REMOVED=ACP_AGENTS_ENABLED
COMPOSE_ENV_REMOVED=CONVERSATION_ALLOW_USERS
COMPOSE_ENV_REMOVED=CONVERSATION_ENABLED
COMPOSE_ENV_REMOVED=INGEST_REQUIRE_SESSION_ORIGIN
COMPOSE_ENV_REMOVED=PROJECT_CHAT_ENABLED
COMPOSE_ENV_REMOVED=RECREATE_DOCKER_FS_PATH
COMPOSE_ENV_REMOVED=UI_SHELL
```

## Después de R15 (para R16 en adelante)

R15 se desplegó bien (04 OK; 05 con 59 ok) pero 05 dio FAIL en 10 controles que esperaban lo que R15 retiró.
El pedido venció sin aceptación (st-ops corre 06 solo tras un 05 OK y un pedido no cambia de kit).

- **Captura retirada (05, 01, host.conf).** Fuera: la línea de arranque de captura, "captura efectiva" por
  sesión, la lista de conversaciones y su control de paneles, los PATCH de conversaciones, el ingest desde
  sessions-net, el WebSocket de conversación esperando 101, la línea "ACP agents ENABLED" (#720) y
  `CAPTURE_SESSION` (host.conf y esquema). Quedan: los archivos de captura intactos, y que lo retirado siga
  retirado (`/api/sessions/:id/conversations` y `/ws/conversation/:id` dan 404); ACP se prueba con la línea
  `[acp] runner installed`.
- **Excepción del worktree retirada (host.conf).** #735 pone el pin 2.1.314 en main: sin
  `WORKTREE_EXCEPTION_*`, 01/04/05 exigen el checkout limpio. Al instalar este commit, A restaura
  `session-image/Dockerfile` en el checkout del host (`git checkout --`): hasta el próximo deploy el archivo dice
  2.1.308 (no se construye ninguna imagen de sesión en el medio).
