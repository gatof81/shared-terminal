# lab-runtime — `st` como servidor MCP para los brazos A1, C′ y C

Tarea #1857 (historia #1854). Diseño: `docs/design/etapa-8/revision/lab-runtime-diseno.md`, §1, §5 y
§6 (piezas 1 y 2). Solo laboratorio: nada de esto entra al producto, y `acp-runtime/` no se toca.

| Archivo | Qué hace |
|---|---|
| `st-mcp.mjs` | Servidor MCP por stdio, sin dependencias. 16 herramientas, una por comando de `ALLOWED` en `acp-runtime/manager-hook.mjs` (menos `page`): `changes`, `overview`, `agents`, `status`, `get`, `list`, `send`, `encargos`, `task_show`, `task_tree`, `know_search`, `know_show`, `know_add`, `wait_at`, `wait_list`, `wait_cancel` |
| `a1-hook.mjs` | El hook `PreToolUse` de A1: deja correr `mcp__st__<herramienta>`, niega `Bash` y pasa todo lo demás (memoria, adjuntos) por el `refusal` del hook real |
| `lab-a1.mjs` | Lo que A1 cambia en la sesión del Manager: `tools` sin `Bash`, el hook de A1 y el servidor en `mcpServers` |
| `a1-runtime.mjs <dest>` | Copia `acp-runtime/` a `<dest>` y parchea solo `<dest>/runner.mjs`: cuatro reemplazos exactos, cada uno una sola vez, o falla |
| `fake-backend.mjs` | `/api/acp` de mentira, con lo que leen las herramientas |
| `st-mcp.test.mjs` | `node --test experiments/lab-runtime/st-mcp.test.mjs` |
| `probe.mjs [out] [adaptador]` | A1 de punta a punta contra el adaptador real, **sin modelo**: API de Anthropic falsa, backend falso, clave inventada |

## Cómo cumple lo pedido

- **Misma salida, mismas rutas, misma clave de envío.** Cada llamada ejecuta el `bin/st` real, con
  `execFile`, los argumentos como lista y sin shell. Usa `ST_URL`, `ST_TOKEN`, `ST_AGENT`,
  `ST_PROFILE` y `ST_TZ`. El texto, los rechazos y el `clientId` de `send` son los de `st`: el
  servidor no arma salida ni llama a la API. Los tests comparan cada herramienta con `st` corrido
  directo. `bin/st` no cambió.
- **Lecturas largas.** Con `ST_PROFILE=manager`, `st` corta en partes. El servidor pide las demás
  con `st page` y devuelve la lectura entera.
- **Las restricciones del hook.** Los esquemas no tienen `work`, `task`, archivo ni `all`, y
  `know_add` exige `text`. Además, se rechaza todo valor que `st` leería como una opción: `-f=/x`
  como texto sería un `-f` para el parser de `st`. Una lista (`- uno`) pasa.
- **Credencial.** El runner de A1 le pasa al servidor el `ST_TOKEN` de la sesión, el mismo del
  `sessionEnv` de `openSession`, más `ST_URL` y `ST_AGENT` del runner. Va con su nombre en el `env`
  de la entrada de `mcpServers`, no heredado.

## Registro en el runner (A1)

```bash
node experiments/lab-runtime/a1-runtime.mjs /tmp/st-tmp/<id>/rt-a1
# el backend del laboratorio con ACP_RUNNER_SRC=/tmp/st-tmp/<id>/rt-a1 (como ../5d-sim/local/lab.sh)
```

El parche cambia tres cosas y deja igual el resto de `managerOptions`:

- el servidor va en `mcpServers` de `session/new` y de `session/resume`;
- `tools` queda en `Read`, `Write` y `Edit`;
- el hook es `a1-hook.mjs`.

El backend instala solo `RUNNER_FILES` (`backend/src/acp/runnerFiles.ts`). Por eso el runner parcheado
importa `lab-a1.mjs` por su ruta absoluta en este checkout, y tiene que correr donde la vea: en el
laboratorio local, sin contenedor, la ve.

## Medido con `probe.mjs` (claude-agent-acp 0.108.0, sin modelo)

- **Herramientas.** El pedido al modelo lleva `Edit`, `Read`, `Write` y las 16 `mcp__st__*`, sin
  diferir, sin `Bash` y sin `ToolSearch`. La llamada guionada a `mcp__st__agents` volvió con el texto
  de `st`. El backend vio `GET /agents` y `GET /changes`, con el token de la sesión.
- **`alwaysLoad`.** El adaptador lo descarta de una entrada ACP (`dist/mcp-servers.js` copia solo
  `command`, `args` y `env`). Por eso va por herramienta, en el `_meta` de `tools/list`
  (`anthropic/alwaysLoad`). Contraste, agregando `ToolSearch` a `tools` a mano:
  - sin el `_meta`, las 16 quedaron diferidas;
  - con el `_meta`, las 16 se cargaron.

  Con las `tools` de A1 no se difiere nada, con el `_meta` o sin él, porque no hay `ToolSearch`.
- **El hook está en el camino.** Con el hook real del Manager en lugar del de A1, la llamada falló:
  «mcp__st__agents no está permitida». Por eso existe `a1-hook.mjs`.
- **Sin explicar.** El pedido lleva también una `DeferredToolPlaceholder` con `defer_loading: true`.
  La fase 0 (#1859) tiene que ver si A0 la lleva igual. Si no la lleva, es una diferencia de tokens
  entre A0 y A1.

**No medido:**

- el runner parcheado corriendo contra un backend real;
- la API real: con una URL propia, Claude Code podría decidir distinto sobre la búsqueda de
  herramientas;
- el límite de salida MCP de Claude Code con una lectura enorme.

Eso queda para la fase 0 de @qa (#1859).

**Fuera de alcance:**

- el protocolo 2a con los nombres de herramienta (§5: el diff publicado con la corrida);
- el conductor del SDK (#1858);
- el arnés (#1859).

Lo temporal va en `/tmp/st-tmp/lab-mcp-st/`. Borralo al terminar.
