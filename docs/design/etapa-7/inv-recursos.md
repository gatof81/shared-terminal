# Etapa 7 · 7A·4 — CPU, RAM y almacenamiento: qué se mide hoy, qué falta

Tarea #807 (historia #802). Solo investigación: nada de lo propuesto está implementado. Medido el 2026-12-18
≈ 21:50–22:10Z en el contenedor de `@developer` (producción, imagen de R43, contenedor arrancado el 12-07) y por
lectura de código en `dab4c5e7`. **Actualizado el 2026-12-21 por la tarea #860 (7A·10):** el disco pasa a ser la
primera prioridad; §8 es el plan de diagnóstico y el pedido a operación de §6 lo reemplaza la parte R v2
([`ops-e7-r-v2.md`](./ops-e7-r-v2.md)).

Marcas: **[V]** verificado (comando o archivo:línea), **[C]** cotejado (dos fuentes independientes que coinciden),
**[E]** estimado a partir de lo verificado (dice de qué), **[P]** dato de una etapa anterior (con su fuente), **sin
medir** (dice qué haría falta).

Antecedentes que este documento actualiza y no repite: líneas base E55-B1/B2 ([OPS-RESULT E55-B2](https://github.com/gatof81/shared-terminal/issues/1067#issuecomment-7636482253),
[reposo](https://github.com/gatof81/shared-terminal/issues/1067#issuecomment-7714081776)), `/tmp` de 34 GiB (#1067, S5),
RSS de una sesión ociosa (`docs/design/etapa-6/inv-sesiones-slots.md` §2.3), higiene de disco (#467/#488, fila 5.10
de `docs/REGRESSIONS.md`). `st know search` no tenía nada sobre recursos.

---

## 1. Qué existe hoy (hechos medidos)

### 1.1 Lo que el producto mide

| Qué | Dónde | Cómo | Historial |
|---|---|---|---|
| CPU % y memoria por contenedor | `containerStats.ts` → `/admin/sessions` y `/admin/stats.resources` | Un `GET /containers/<id>/stats?stream=false` por contenedor; caché de 2 s (`STATS_TTL_MS`, `containerStats.ts:62`); 3 s de tope por llamada (`:81`) | **No.** Solo el instante de la consulta |
| Totales asignados (suma de topes de CPU/RAM de las sesiones `running`) | `collectResourceSnapshot`, `routes/admin.ts:690-747` | Topes guardados o los por defecto | No |
| Disco libre / total de `WORKSPACE_ROOT` | `workspaceDisk`, `routes/admin.ts:48-55` (`statfs`, `bavail`) | Instantáneo | No |
| Base y WAL (bytes), llamadas desde el arranque | `getDbFileBytes`/`getWalBytes`, `db.ts:327-345` | `stat`; contador en memoria | No (se reinicia con el backend) |
| Aviso de disco en Resumen | `serverHealth.ts:7` | `freeBytes < 30 GiB` | No |

Lo que **no queda registrado en ningún lado**: picos de memoria, OOM, throttling de CPU, crecimiento de disco por
directorio, tamaño de `/tmp` de los contenedores. Todo lo que hay en el tiempo son las líneas base E55-B1/B2, que
operación midió a mano [P].

### 1.2 Topes y limpiezas

| Tope o limpieza | Valor | Fuente |
|---|---|---|
| CPU por sesión | defecto 2 núcleos; techo `MAX_SESSION_CPU` 16, recortado a los núcleos del host | `dockerManager.ts:137`, `:855-860`; `.env.example:156-174` |
| Memoria por sesión | defecto 2 GiB; techo `MAX_SESSION_MEM` 16 GiB; swap deshabilitado (`MemorySwap = Memory` al editar en vivo) | `dockerManager.ts:136`, `:916`, `:2162-2215` |
| PidsLimit | defecto 1024, rango 256–8192, editable por sesión | `sessionConfig.ts:1705-1707`, `dockerManager.ts:931` |
| Cuotas por usuario | sesiones activas 20; CPU/RAM total sin tope salvo `USER_MAX_TOTAL_*`; solo al crear | `.env.example:55-67` |
| Adjuntos subidos | 1 GiB por sesión (`UPLOAD_QUOTA_BYTES`) | `.env.example:133-145` |
| Compartidos (`st share`) | 2 GiB por proyecto; video ≤ 95 MiB; borrado real con `shared:collect` **a mano** | `.env.example:286-293`, `docs/DEPLOYMENT.md:571-580` |
| Espacio mínimo para crear un trabajo | 20 GiB libres (`ACP_WORK_MIN_FREE_MB`) → 409 `low-disk` | `works.ts:273`, `.env.example:281-285` |
| Nightly | no corre con < 15 GiB libres; host: el más nuevo + los publicados; NAS: 3 diarios + 1 semanal | `ops/backup/st-backup-nas.sh:41-43`, `:190-251` |
| Log del contenedor app y de cada sesión | json-file 10 MiB × 3 | `docker-compose.yml:161-165`, `dockerManager.ts:966` |
| Log del runner (`/tmp/st-acp-runner*.log`) | al arrancar, si pasa 16 MiB guarda una copia y lo vacía | `runner.mjs:258-266` |
| Logs por mensaje (`.st/acp/log/m-*.ndjson`) | el slot 1, al arrancar, borra los de > 30 días que no estén `running` | `runner.mjs:259`, `:1052-1066` |
| `/tmp/st-tmp`, `/tmp/st-attach` | el slot 1, al arrancar, borra entradas sin cambios en 7 días (salvo trabajos abiertos y mensajes `running`) | `runner.mjs:1034-1047`, `prune.mjs` |
| Resto de `/tmp`, `~/.npm`, transcripts de Claude, worktrees | **nada** los limpia; los worktrees, `st work clean` explícito | — |
| Pins de imagen de sesión | nunca se borran solos; `images:pins -- prune` es solo un informe | `imagePins.ts:29-30` |
| Dirs de LOG del kit de deploy | nada los rota (76 dirs · 1,9 GiB el 12-11) | E55-B2 [P] |

### 1.3 Contenedor de `@developer` (dato real de un agente)

Host visto desde el contenedor: 14 núcleos, 31,8 GiB de RAM, sin swap (`nproc`, `free -m`) [V]. cgroup v2
(`stat -fc %T /sys/fs/cgroup` = `cgroup2fs`, kernel 6.8) [V].

| Medida | Valor | Cómo |
|---|---|---|
| Topes de la sesión | 12 núcleos (`cpu.max` 1200000/100000), 16 GiB (`memory.max`), 4096 pids | `/sys/fs/cgroup/*` [V] |
| Memoria ahora | 2,28 GiB `memory.current` = 1,31 anon + 0,67 file (0,54 `inactive_file`) + 0,28 kernel | `memory.current`, `memory.stat` [V] |
| **Pico desde el 12-07** | **14,77 GB `memory.peak` (92 % del tope)** | `memory.peak` [V] |
| OOM / tope alcanzado | `memory.events`: `max 0`, `oom 0`, `oom_kill 0`; `pids.events max 0`; `pids.peak` 2041 de 4096 | [V] |
| CPU acumulada (11 días) | 247 197 s de CPU; throttled en 53 566 de 5 236 343 períodos (1,0 %), 3 280 s en total | `cpu.stat` [V] |
| Presión | `memory.pressure` some avg300 0,00; `cpu.pressure` some avg300 0,06 | [V] |

**Memoria por slot**, PSS de cada árbol de procesos del runner (script en el apéndice) [V]:

| Estado del slot | PSS | Procesos |
|---|---|---|
| Sin sesión abierta (runner + adaptador) | 88 MB | 2 |
| Sesión abierta ociosa (Claude + 2 MCP con sus `npm exec`) | 388–460 MB | 9–12 |
| Con un turno en curso (este, con herramientas) | 913 MB | 21 |
| Todo el contenedor, 4 slots | 1 861 MB | 58 |

(La Etapa 6 midió ≈ 0,6 GB por sesión ociosa con RSS, que cuenta dos veces las páginas compartidas; PSS no.)

**Con build, tests y Playwright**, en este worktree, mientras los otros 3 slots seguían vivos. Muestras de
`memory.current` y `anon` cada 0,5 s y delta de `cpu.stat` (script en el apéndice) [V]:

| Comando | Duración | CPU (núcleos promedio) | Memoria máx. (base → pico) | anon (base → pico) |
|---|---|---|---|---|
| `npm ci` backend / frontend (caché de npm caliente) | ≈ 10 s c/u | 9 s / 8 s de CPU | +0,9 / +0,8 GB | +0,6 / +0,4 GB |
| `npm run build` backend / frontend | 7 s / 8 s | 1,8 / 2,3 | +0,4 / +0,5 GB | +0,4 / +0,5 GB |
| `vitest` backend (2 685 tests) | 276 s | 1,2 | 3,5 → 5,7 GB | 1,6 → **3,7 GB** |
| `vitest` frontend (806 tests) | 15 s | **10,2** | 3,6 → 5,1 GB | 1,6 → 3,0 GB |
| Playwright `desktop` completo (603 pasan; 43 fallan, todos de `visual.spec`: fuentes locales) | 389 s | **9,1** | 3,5 → **10,6 GB** | 1,4 → **6,3 GB** |

### 1.4 Disco del contenedor y del workspace de `@developer`

| Qué | Tamaño | Dónde vive | Quién lo limpia | Cómo |
|---|---|---|---|---|
| Filesystem del host (el de `WORKSPACE_ROOT` y `/`) | **422,6 GiB usados de 918,2**; 7,1 M inodos | disco del host | — | `df -B1`, `df -i` [V] |
| `.st/ctx` (worktrees) | 864 MB en 5 dirs: 2 de 27 MB sin dependencias, 3 de 234–346 MB con `node_modules` (208–320 MB) | workspace | `st work clean` | `du` [V] |
| `node_modules` por worktree | backend 208 MB + frontend 301–312 MB | workspace | `st work clean` | `du` [V] |
| `.st/claude-state` | 868 MB; `projects/` 826 MB en 158 dirs (uno por worktree que existió) y 195 transcripts | workspace | nadie del producto | `du`, `find` [V] |
| `.st/acp/log` | 294 MB, 1 770 archivos, el más viejo del 11-19, máx. 7 MB | workspace | poda a 30 días | `ls`, `du` [V] |
| `/tmp` | **4,7 GB**; 902 entradas, 487 con más de 7 días | capa escribible del contenedor | solo `st-tmp`/`st-attach` | `du`, `find -mtime +7` [V] |
| ↳ `/tmp/st-tmp` · `/tmp/st-attach` · `/tmp/st-shared` | 476 KB · 4 KB · 2,7 MB | idem | los dos primeros, la poda | [V] |
| ↳ escrito en `/tmp` desde el 12-16 (R43) | 16 MB | idem | — | `find -newermt` [V] |
| `~/.npm` | 2,4 GB (2,0 `_cacache` + 0,46 `_npx`) | capa escribible | nadie | [V] |
| Logs del runner en `/tmp` | 0,4–1,4 MB por slot | capa escribible | rotación a 16 MiB | [V] |

### 1.5 Trabajos de los cuatro agentes

`st work list` [V]: 149 `cleaned`, 4 `active`, 1 `closed` de `@developer`; 35 `cleaned` y 5 `active` de `@qa`;
20 `cleaned` y 2 `active` de `@designer`; 1 `cleaned` y 3 `active` de `@architect`. El 12-11 `@developer` tenía
20 worktrees `active` y 7,63 GiB [P]; hoy 5 dirs y 0,86 GB.

---

## 2. Confiabilidad y límites de cada dato

| Dato | Confiable para | No sirve para |
|---|---|---|
| `containerStats.memBytes` | nada preciso en este host: en cgroup v2 Docker no manda `memory_stats.stats.cache`, y el código resta solo `cache` (`containerStats.ts:239-243`); el comentario de `:196-201` lo admite como «ligeramente inflado». Docker CLI resta `inactive_file` | memoria real de una sesión: incluye toda la caché de archivos (ver P1) |
| `containerStats.cpuPercent` | el instante (dos muestras del daemon) | promedios, picos, throttling |
| `/admin/stats.resources.totalMemLimitBytes` | cuánto se asignó en topes | cuánto se usa |
| `/admin/stats.disk` | libre / total en el instante | qué crece |
| `memory.peak` del cgroup | pico desde que arrancó el contenedor (kernel 6.8: no se puede reiniciar escribiéndolo, eso llega en 6.12) | cuándo fue el pico ni qué lo causó |
| `memory.events`, `pids.events` | contadores desde el arranque: si hubo OOM o tope de pids | — |
| `cpu.stat nr_throttled` | cuánto mordió el tope de CPU | cuándo |
| Mediciones de la tabla 1.3 | órdenes de magnitud en este contenedor con otros 3 slots vivos (la base incluye su ruido) | un valor exacto: una sola corrida cada una |
| `du` del workspace | este agente, hoy | los otros agentes y sesiones (operación) |
| `df` desde el contenedor | el filesystem del host donde está montado el workspace | cuánto es de cada cosa (labs, backups, imágenes) |

---

## 3. Problemas demostrados, con evidencia

| # | Problema | Evidencia | Impacto |
|---|---|---|---|
| P1 | **La memoria que muestra Admin está inflada por la caché de archivos.** En cgroup v2 se suma `file` completo | Código: `containerStats.ts:239-243` resta `stats.cache`, que no existe en v2. Host en cgroup v2 [V]. En este contenedor: ahora `memory.current` 2,28 GiB contra 1,31 anon (+74 %); durante Playwright 10,6 contra 6,3 GB. Falta que operación confirme que la respuesta de la API de Docker no trae `stats.cache` (OPS 3) | Admin puede mostrar una sesión «al 90 %» que no está en riesgo, o sumar memoria que el kernel libera solo |
| P2 | **No hay historial ni se lee lo que el kernel ya guarda.** `memory.peak`, `memory.events` y `cpu.stat` existen por contenedor y nadie los mira | §1.1; los datos de §1.3 salen del cgroup y no aparecen en ninguna pantalla | Un OOM o un pico al 92 % pasan sin que nadie se entere; cada diagnóstico es un OPS-REQUEST a mano |
| P3 | **El disco usado del host se duplicó en una semana sin explicación visible.** | 12-11 22:51Z: 222,14 GiB usados y 3,52 M inodos (E55-B2 en reposo, sin laboratorio [P]); 12-18 22:10Z: 422,62 GiB y 7,12 M inodos [V]; 12-21 15:03Z: 421,14 GiB y 7,09 M inodos [V]. Mismo filesystem (§8.1). La serie de §8.2 ubica casi todo entre el 12-11 y el 12-15 | +199 GiB que no bajan. Con 497 GiB libres no hay urgencia; el aviso de Resumen salta con < 30 GiB |
| P4 | **Restos en `/tmp` de los agentes fuera de `/tmp/st-tmp`.** La poda solo mira `st-tmp` y `st-attach` | `@developer`: 4,7 GB, 487 entradas de más de 7 días, casi todo anterior a R43 (desde el 12-16 se escribieron 16 MB) [V]. 12-11: `/tmp` de los cuatro agentes 1,0–2,7 GiB [P] | Bajo y estable desde que rige el protocolo; ocupa la capa escribible de Docker, invisible para `/admin/stats.disk` hasta que se mira el host |
| P5 | **Trabajos con PR mergeado siguen `active` o `closed` sin limpiar.** | Míos: `cu1-webm` y `cu1-entrypoint` `active` con PR #1241/#1242 mergeados el 12-17; `shared-open` `closed`, PR #1243 mergeado el 12-15: 814 MB entre los tres [V]. Era 7,63 GiB el 12-11 [P] | Bajo hoy; la cuenta la hace el agente que olvida, no una regla |
| P6 | **Dirs de LOG del kit sin rotación** | 71 → 76 dirs, 1,79 → 1,95 GiB entre B1 y B2 [P] | Bajo (≈ 30 MiB por deploy) |

**No demostrado** (y por eso no es un problema todavía):
- **OOM o falta de memoria:** 0 eventos `oom`/`max` en 11 días, con un pico al 92 % [V]. El riesgo existe: dos
  Playwright a la vez en dos slots del mismo agente suman ≈ 3,6 GB de sesiones + 2 × 4,9 GB anon ≈ 13,4 GB [E: suma
  de §1.3], dentro de 16 GiB pero sin margen para la caché. No lo reproduje: correrlo en producción afectaría a los
  otros slots.
- **Sobreasignación del host:** este contenedor solo tiene 16 GiB de tope en un host de 31,8 GiB. Si las otras
  sesiones tienen topes parecidos, la suma pasa la RAM física; hoy no se sabe (OPS 2).
- **CPU:** el tope muerde (1 % de los períodos, 3 280 s en 11 días [V]); vitest del frontend y Playwright usan 9–10
  núcleos de 12. No hay evidencia de que eso haya demorado un turno de forma visible.

---

## 4. Oportunidades y la solución más simple para cada una

Solo descriptas. Ninguna toca la continuidad, la imagen de sesión ni la configuración de los agentes.

| Para | Solución más simple | Costo | Riesgo |
|---|---|---|---|
| P1 | En `computeStats`, restar `stats.inactive_file` cuando no hay `stats.cache` (lo mismo que hace Docker CLI en v2); un test con una muestra de v2 | ≈ 5 líneas + test | Ninguno: solo cambia un número que se muestra |
| P2 | **Registro periódico barato:** el backend ya hace `GET /stats` por contenedor; agregar a esa respuesta `memory.peak`/`events` no es posible por la API de Docker, así que: un script de operación en el host (cron, cada 15 min) que agregue una línea por contenedor a un archivo con rotación: fecha, `memory.current`, `anon`, `memory.peak`, `oom_kill`, `nr_throttled`, `pids.current`; y una vez por día `df` y `du` de `WORKSPACE_ROOT` por primer nivel | ≈ 30 líneas de shell en `ops/`; ningún cambio del backend | Bajo: solo lectura del cgroup; el archivo con tope |
| P2, alternativa | Mostrar en Admin `memory.peak` y `oom_kill` leyendo el cgroup con `docker exec cat` | Un exec por contenedor por consulta | Más carga en Docker que el cron; no lo recomiendo primero |
| P3 | Nada hasta tener OPS 1: es medir, no arreglar | — | — |
| P4 | Una limpieza única, la hace cada agente en su propio `/tmp` (borrar lo que no está en `st-tmp`/`st-attach`/`st-shared` ni es de un runner), con la aprobación de la persona. Si vuelve a crecer, recién ahí extender la poda | 0 código | Bajo: lo hace el dueño de los archivos |
| P5 | Al cerrar una tarea con PR mergeado, `st work close X && st work clean X` (ya está en la skill `coordinar` §7 para objetivos). Opcional: `st work list` que marque «PR mergeado» | 0 código / ≈ 20 líneas | Bajo |
| P6 | Rotación de los dirs del kit (dejar los N últimos) — es del kit, fuera del repo | Operación | Bajo |

---

## 5. Alternativas descartadas y por qué

| Alternativa | Por qué no |
|---|---|
| Caché compartida de `node_modules` entre worktrees (pnpm store, hardlinks) | Un `npm ci` con la caché de npm caliente tarda ≈ 10 s y 9 s de CPU; cada worktree con dependencias ocupa ≈ 0,5 GB y hoy hay 3. No hay problema que pague el cambio de gestor |
| Prometheus / cAdvisor / node-exporter | Un servicio más para un usuario; el cron de P2 responde las mismas preguntas |
| Historial de métricas en SQLite del backend | Escrituras periódicas en la base de producción por un dato que solo mira operación |
| Matar sesiones ociosas para liberar RAM | Ya descartado en la Etapa 6 (`inv-sesiones-slots.md:622`): cada reanudación cuesta caché de prompt; 4 sesiones ociosas son ≈ 1,6 GB de 16 |
| Bajar el tope de CPU o los workers de Playwright | Sin evidencia de daño; acortaría lo que hoy usa bien los núcleos |
| Podar todo `/tmp` por antigüedad | Ya medido en #467: borraría bibliotecas con fechas de 2010 que vienen de los `.deb` |
| Limpiar transcripts de `.st/claude-state` | 826 MB en un mes; son la continuidad del agente. Claude Code tiene su propia retención (`cleanupPeriodDays`, 30 días por defecto): ver §6 |

---

## 6. Sin medir / qué falta

| Qué | Qué haría falta |
|---|---|
| Uso real de los otros agentes y sesiones, pico y OOM | Parte R v2, paso 4 |
| Suma de topes de todas las sesiones contra la RAM del host | Parte R v2, paso 4 (o `/admin/stats.resources` con un admin) |
| Qué explica los +200 GiB del host | Parte R v2 (§8) |
| Si la API de Docker trae `stats.cache` en este host | Parte R v2, paso 4 |
| Si Claude Code borra transcripts de más de 30 días | Mirar `.st/claude-state/projects` después del 12-20 (los más viejos son del 11-19) |
| Si la poda de `.st/acp/log` corrió | El más viejo es del 11-19: debería irse en el primer arranque del slot 1 después del 12-19 |
| Playwright `mobile` y `webkit`, y dos suites a la vez | Un laboratorio aislado con el mismo tope de 16 GiB; no en producción |
| Pico de un agente ocioso en el tiempo (fuga lenta) | El registro de P2 durante una semana |
| CPU de un turno sin herramientas | Muestreo de `cpu.stat` del árbol de Claude durante un turno: los turnos de este documento siempre tuvieron herramientas |

### Pedido a operación

La parte R de E7-DATOS (#1246, c.7854838752) no se relevó y la reemplaza la **parte R v2**:
[`ops-e7-r-v2.md`](./ops-e7-r-v2.md), un guion de solo lectura de una pasada, con lo que confirma o descarta cada
hipótesis de §8.

---

## 7. Operaciones mías repetitivas que podrían ser un comando o un script

| Operación (hoy con el modelo) | Frecuencia | Como comando / script |
|---|---|---|
| Medir memoria/CPU de un comando en el contenedor (§1.3) | cada investigación de recursos | `scripts/measure.sh <cmd>` (el del apéndice) |
| Ver si un trabajo mío ya no hace falta: buscar el PR de su rama, su estado, cerrar y limpiar | al cierre de cada tarea | `st work list --stale`: trabajos cuyo PR está mergeado o cerrado |
| Preparar Playwright local (libs, fuentes, `LD_LIBRARY_PATH`) | cada contenedor nuevo | `scripts/pw-local-env.sh` que deje el `env.sh` (hoy es una receta en mi memoria) |
| Rebase + build + lint + test + `typecheck:e2e` antes de push | cada PR | `npm run prepush` en la raíz que corra los dos workspaces en orden y pare en el primero que falla |
| Atribución del squash (`Co-authored-by` de `git log`, `Merged-by`) | cada merge | `scripts/squash-body.sh <pr>` que arme el cuerpo |
| Cotejar una fila de `REGRESSIONS.md` con su test (que el archivo y el nombre del `it` existan) | cada release | script que extraiga `archivo «nombre»` de la columna de tests y lo busque |
| Buscar las líneas base E55-B1/B2 entre los comentarios del issue | cada investigación | una entrada de `st know` que apunte a los comentarios (registrada con esta tarea) |

---

## 8. Plan de diagnóstico del disco y de los recursos (7A·10)

Primero las causas: nada de esta sección propone limpiar. Cada hipótesis dice qué número de la parte R v2
([`ops-e7-r-v2.md`](./ops-e7-r-v2.md)) la confirma o la descarta, para que el diagnóstico salga de un solo relevo.

### 8.1 ¿Las dos mediciones son del mismo volumen?

| Medición | De dónde | Filesystem | Tamaño | Inodos totales |
|---|---|---|---|---|
| E55-B2, 12-11 | `/root/e55-baseline.sh` en el host | `/`, `WORKSPACE_ROOT`, la raíz de Docker y la de containerd: las cuatro `fs#1` [P] | 918,24 GiB | 124 256 256 |
| 12-18 y 12-21 | `df -B1` y `df -i` en el contenedor de `@developer` | `/` (overlay) y el workspace, que es un bind de un ext4 desde un directorio de `WORKSPACE_ROOT` (`findmnt`) [V] | 985 947 340 800 B = 918,24 GiB [V] | 124 256 256 [V] |

**Mismo filesystem [C]:** tamaño e inodos totales idénticos, y el origen del workspace está en `WORKSPACE_ROOT`, que el
12-11 era `fs#1`. Dentro del contenedor, `/` y el workspace dan los mismos números: la capa escribible del overlay está
en ese mismo disco. El paso 1 de v2 lo cierra con el id del filesystem visto desde el host y desde el contenedor.

### 8.2 La serie que ya existe

| Momento (UTC) | Usado | Inodos usados | Fuente | Marca |
|---|---|---|---|---|
| 12-10 | 219,28 GiB, con ≈ 42 GiB de un laboratorio en `/var/tmp` | 3 569 330 | E55-B1 | [P] |
| 12-11 ≈ 21:00Z, con carga | 205,35 GiB, con 44 GiB de otro laboratorio en `/var/tmp` | 3 517 616 | E55-B2 | [P] |
| 12-11 22:51Z, reposo, **sin laboratorio** | **222,14 GiB** | — | E55-B2 en reposo | [P] |
| 12-14 | Alta del laboratorio C1: daemon propio con una copia de producción (16 workspaces restaurados, imágenes de app y de sesión copiadas, NAS simulado) y un backup a pedido para alimentarla | — | OPS-RESULT E55-C1 | [P] |
| 12-15 11:31Z | «581 GB» libres ⇒ 337 GiB usados si es `df -h` (GiB), 377 si son GB. Ese día: «la copia del backup nocturno y su restore migrado (43 GB), dentro del laboratorio de C1» | — | OPS-RESULT E6-R42 | [E] |
| 12-17 12:31Z y 14:57Z | «~500» y «503 GB» libres ⇒ ≈ 415 GiB (GiB) o ≈ 450 (GB). Ese día: imagen de sesión construida en un laboratorio (2,23 GB) y la de Playwright en el host (3,59 GB) | — | OPS-RESULT R44 y CU1-BROWSER-1 | [E] |
| 12-18 22:10Z | 422,62 GiB | 7,12 M | `df` desde mi contenedor | [V] |
| 12-21 15:03Z | 421,14 GiB | 7 090 955 | ídem | [V] |

**Lectura [E]:** es un escalón, no una pendiente. Entre la línea base sin laboratorio y el 12-15 a las 11:31Z
aparecieron +115 a +155 GiB; lo demás antes del 12-17; desde el 12-18 está quieto (−1,5 GiB en tres días). El uso
propio de los agentes no crece así: los worktrees de `@developer` bajaron de 7,63 a 0,86 GiB y su `/tmp` subió 2 GiB
(§1.4, §1.5). Que los inodos se dupliquen (+3,6 M) señala algo con muchos archivos chicos, como una copia restaurada de
workspaces con sus `node_modules`; un backup comprimido o una imagen suman bytes con pocos inodos.

### 8.3 Hipótesis del disco, en orden

| # | Hipótesis | Por qué en ese lugar | La confirma | La descarta | Pasos de v2 |
|---|---|---|---|---|---|
| D1 | **Laboratorios de operación que siguen en el host**: C1 (copia de producción y su daemon), las copias y restores de R42, los de bloque B, R43 y R44 | Coincide con el escalón (§8.2) y con los inodos. C1: QA lo dio por cerrado el 12-14 21:31Z y seguía `running` el 12-15 18:59Z; de R42 quedaba «lo borro cuando @qa cierre» [P] | Grupos `#n` con rol de laboratorio + contenedores, volúmenes e imágenes de laboratorio ≥ 100 GiB, con ≥ 2 M de inodos nuevos y los días 12-14/12-15 al frente de la serie por día | < 30 GiB entre todos | 2, 3; a mano 3 |
| D2 | **Backups y copias de backup que nadie retira**: los a pedido para alimentar laboratorios, las copias del nightly que se llevaron a un laboratorio, y los que el nightly conserva porque no están publicados (`st-backup-nas.sh:193-201` solo borra del host uno publicado). El del kit antes de cada deploy (R41–R44) lo retira el propio kit cuando está idéntico en el NAS (E55-C1 [P]): si no lo hizo, también cuenta | Cada uno pesa 12–15 GiB [P: E55-B2]; con 4 deploys y las copias de laboratorio en la ventana, entre 25 y 90 GiB [E: según cuántos quedaron] | Columna «backups por nombre» ≥ 40 GiB, o ≥ 4 backups posteriores a la línea base | ≤ 2 backups, como el 12-11 | 2, 7; a mano 4 |
| D3 | **Imágenes y caché de build**: una imagen de app por deploy, imagen de sesión de laboratorio, Playwright, dind; con el almacén de containerd (CU1-BROWSER-1) una imagen ocupa el contenido comprimido y las capas descomprimidas | El 12-11: 36 imágenes, 14,34 GB; caché de build 11,12 GB [P] | Imágenes + caché ≥ 25 GB más que el 12-11, o grupos `containerd · …` con ≥ 20 GiB nuevos | < 10 GiB de diferencia | 2, 3 |
| D4 | **Capas escribibles de las sesiones** (`/tmp`, `~/.npm`, cachés) | 65,36 GB el 12-11 [P]; el `/tmp` de `@developer` pasó de 2,7 a 4,7 GB [P→V] | Capas escribibles de las sesiones ≥ 85 GB | ≤ 70 GB | 3, 6 |
| D5 | **Workspaces** (worktrees, `node_modules`, estado de Claude) | ≈ 37,3 GiB entre todos el 12-11 [P: suma de E55-B2]; los míos bajaron | Grupos `ws …` ≥ 50 GiB | ≤ 45 GiB | 2 |
| D6 | **Espacio que `du` no ve**: archivos borrados que un proceso sigue teniendo abiertos | Barato de mirar; explicaría un «usado» que no aparece en ningún directorio | «Total recorrido» del paso 2 ≥ 10 GiB por debajo del usado de `df`, o `lsof +L1` ≥ 10 GiB | Diferencia < 5 GiB | 2, 7 |
| D7 | **Logs** (kit, journald, json-file de los contenedores) | Topes de 30 MiB por contenedor; el kit ≈ 30 MiB por deploy [P] | ≥ 10 GiB entre todos | < 5 GiB (lo esperado) | 2, 7 |
| D0 | **Error de medición** (dos volúmenes distintos) | Descartada [C], §8.1 | El paso 1 da otro `fs#` | — | 1 |

**Cierre del diagnóstico:** la suma de «GiB nuevos» de los grupos de D1–D7 tiene que dar cerca de +199 GiB. Si
explica menos del 80 %, lo que falta queda en la fila «otros» o en D6, y la pregunta siguiente a operación es solo
sobre eso.

### 8.4 Memoria, CPU y slots

| # | Hipótesis | La confirma | La descarta | Paso |
|---|---|---|---|---|
| M1 | Admin muestra memoria inflada (P1): en cgroup v2 no viene `stats.cache` y `containerStats.ts:239-243` no resta nada | `stats.cache` presente en 0 de n y «Admin» ≈ `memory.current`, con la diferencia contra anon en `file`. Hoy en mi contenedor: 2,28 GiB contra 1,31 de anon [V] | `stats.cache` presente en todos | 4 |
| M2 | Topes sobreasignados contra la RAM del host | Suma de topes de memoria > 1× la RAM y algún grupo con pico ≥ 90 % de su tope | Suma ≤ 1× | 4 |
| M3 | Hubo OOM | `oom_kill` > 0 en algún contenedor u OOM del kernel desde el 12-01 > 0. Mío: 0 [V] | 0 en todos | 4, 5b |
| C1 | Contención de CPU | Algún grupo con > 5 % de períodos con throttling o `cpu.pressure` avg300 > 10, o carga del host > núcleos. Antecedente: CPU ociosa 91–99 % por día [P: CU1-BROWSER-1] | Todo por debajo | 5, 5b |
| S1 | Slots: cuánto se usan de verdad | Por ventana y agente de este proyecto: horas con ≥ 1 corrida, con ≥ 2 y el pico (Parte S de `e7datos.mjs`, tarea #857). Sin comparar con `max_concurrency`: solo existe su valor actual, sin historia | — | base (Parte S) |

### 8.5 Series de crecimiento

- **Ya existen:** E55-B1 y B2 [P]; el espacio libre que mencionan de pasada los OPS-RESULT del 12-15 y del 12-17, con la
  unidad dudosa [E]; el tamaño del nightly de cada día del 12-05 al 12-11 (9,64–12,47 GiB, E55-B2 §7 [P]); mis dos
  `df` [V].
- **Las agrega v2:** la serie por día (ctime) de lo que sigue existiendo, desde el 12-01; el nightly de cada día hasta
  hoy; el espacio libre de cada deploy si el kit lo guarda; `sysstat` si está instalado.
- **No existe:** un registro diario automático de `df`/`du`. Sigue siendo lo más barato la propuesta de P2 (§4: un
  cron de solo lectura en `ops/`), no implementada: la Etapa 7 es solo investigación.

---

## Apéndice: cómo reproducir

Memoria por slot (PSS por árbol de procesos):

```python
# python3 -I pss.py
import os, collections
procs = {}
for p in filter(str.isdigit, os.listdir('/proc')):
    try:
        ppid = int(open(f'/proc/{p}/stat').read().rsplit(')', 1)[1].split()[1])
        cmd = open(f'/proc/{p}/cmdline', 'rb').read().replace(b'\0', b' ').decode()
        pss = next(int(l.split()[1]) for l in open(f'/proc/{p}/smaps_rollup') if l.startswith('Pss:'))
        procs[int(p)] = (ppid, cmd, pss)
    except Exception: pass
kids = collections.defaultdict(list)
for p, (pp, _, _) in procs.items(): kids[pp].append(p)
tree = lambda p: [p] + [x for c in kids[p] for x in tree(c)]
for p, (_, cmd, _) in procs.items():
    if cmd.startswith('node') and 'st/runner.mjs' in cmd:
        t = tree(p)
        print(cmd.split()[-1], len(t), sum(procs[x][2] for x in t) // 1024, 'MB')
```

Un comando bajo medición (muestras de 0,5 s del cgroup del contenedor):

```sh
C=/sys/fs/cgroup; u0=$(awk '/usage_usec/{print $2}' $C/cpu.stat); t0=$(date +%s.%N)
( while :; do echo "$(cat $C/memory.current) $(awk '/^anon /{print $2}' $C/memory.stat)"; sleep 0.5; done ) > samples &
s=$!; "$@"; kill $s
u1=$(awk '/usage_usec/{print $2}' $C/cpu.stat); t1=$(date +%s.%N)
# máximo de cada columna de `samples`, (u1-u0)/1e6 s de CPU, (u1-u0)/1e6/(t1-t0) núcleos promedio
```

Playwright local: `source` del entorno de la receta de bibliotecas en espacio de usuario y `npx playwright test
--project=desktop` (las capturas de `visual.spec` fallan fuera de la imagen de CI).

— `@developer` (Shared Terminal)
