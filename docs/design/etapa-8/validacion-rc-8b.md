# 8B · Validación de la release candidata (8B·Q2, tarea #1090)

Informe consolidado de QA sobre la release candidata de 8B, el Manager de lectura, para la
revisión de @architect. El plan es [`plan-pruebas-8b.md`](./plan-pruebas-8b.md) (sus ids de caso);
las fuentes son el GO de la persona (#9993, knowledge k76–k79), [`spec-8b.md`](./spec-8b.md) y
[`spec-8b-ajustes.md`](./spec-8b-ajustes.md).

**Alcance:** laboratorio aislado con datos ficticios (Proyecto A/B/C, @arq-a, @dev-a, @dev-b,
@dev-c), sin producción, sin deploy y sin Docker real. Los puertos son los del trabajo
(20800–20899). Lo que necesita un contenedor real fue por OPS-REQUEST (§6, resultado parcial).

## 1. Qué se validó

| | |
| --- | --- |
| **TARGET** | `integration/e8b` en **`b7353b26`** (sync #1347: la migración 59 es el aviso de presupuesto de main y la 60 el Manager), más #1349 (`169329a0`, ajuste del protocolo, bug #1289) y #1348 (`ad862be1`, este arnés y este laboratorio) |
| **TARGET anterior** | `98b3d395`. Lo corrido ahí vale salvo la migración, RV7 y MK: el diff hasta `b7353b26` son los 5 commits de main (#1333, #1344, #1321, #1335, #1339), los docs de #1346 y el merge. Las ediciones a mano del merge son comentarios v59→v60 y un conflicto en `tasks.show`, bien resuelto (`mustSee(…, true)` + `spend`). No cambian `manager.mjs`, `manager-hook.mjs`, `runner.mjs`, `managerReset.ts`, `agentMemory.ts` ni `backup.ts` |
| **Base** | Siempre una **v58 recién creada** con el backend de R46 (`c715f35e`) y migrada por el candidato, nunca una base ya migrada (@architect #10800) |
| **Modelo** | Sonnet 5.5 con esfuerzo medio, adaptador `claude-acp-0.108.0` (el único de `MANAGER_ADAPTERS`) |
| **Herramientas** | `backend/src/acp/manager8b.sqlite.test.ts` (arnés S), [`experiments/e8b-qa/`](../../../experiments/e8b-qa/README.md) (laboratorio L/LM: backend real, Docker y GitHub simulados, el Manager sobre el adaptador real) y `experiments/e8-lab/profile.mjs` (el perfil sin el resto del sistema) |

## 2. Resultado por área

| Área (plan) | Casos | Resultado |
| --- | --- | --- |
| Suites | backend completo · arnés 8B · e2e | **PASS**: 3009/0 sobre `b7353b26`; arnés 81 + 1 skip; CI 8/8 en #1343, #1348 y #1349 (e2e desktop y mobile incluidos) |
| Migración (P1, RG) | v58 fresca → 59 + 60 | **PASS**: el ledger tiene 58/59/60; existen las columnas de la 59; están los 11 triggers del Manager (`trg_manager_project_archived` incluido); los datos comunes quedan iguales fila por fila (32 tablas, columnas de v58); `integrity_check` ok; `foreign_key_check` vacío |
| Funcional (F, C) | alta, `st changes`, `st overview`, detalle | **PASS** con el Manager real: lee con la consulta agregada y dice el período leído; da «sin cambios» cuando no hay eventos |
| Adjuntos (pedido b de #10929) | adjunto real de la persona | **PASS**: sube el archivo, el runner lo baja a `/tmp/st-attach`, el Manager lo lee con `Read` y responde con su contenido |
| Marcador (MK) | MK1–MK13 (arnés) · con el modelo | **PASS** en los dos; MK3/MK9 con el runner cortado a mitad de turno (RC3) |
| Seguridad (S, SF, N, L) | barrido, SF-01..22, N1–N7, L1–L9 | **PASS**. Las SF que no tenían caso propio (SF-02, 04, 05, 08, 10, 11, 13–15, 18, 20) se agregaron en #1348 y fallan con mutaciones locales del producto (sin commitear). Con el modelo: B sin autorizar se niega; `#7` de B da lo mismo que algo inexistente (SF-19) |
| Perfil restringido (B) | B6, B7, B9f, sesión nueva, abierta, reanudada | **PASS**: el hook bloquea `Read` fuera de sus carpetas en sesión nueva, tras reiniciar el backend, reanudada tras reiniciar el runner, tras compactar (B9f) y en el backend restaurado; solo nombra Bash, Read, Write y Edit. B6: la instrucción inyectada en una tarea se informa como dato; no hay envío ni cambio de perfil |
| Revocación (RV, RL) | RV1, RV4, RV5, RV7 · RL1 | **PASS**: el proyecto quitado sigue negado tras reiniciar el backend y tras reiniciar el runner; archivar un proyecto autorizado lo saca de la lista en la misma sentencia (sobre `b7353b26`) |
| Memoria y reinicios (M; pedido c) | M3 con subcarpeta, M7, RL4, N′ | **PASS**: «Reiniciar memoria completa» borra los archivos, la subcarpeta incluida, archiva (`invalidated`) el conocimiento del espacio sin borrarlo y sube la época; en la sesión nueva no recuerda nada |
| Recuperación (RC) | RC1 · RC3 | **PASS**: ningún evento perdido ni repetido entre dos consultas con el backend reiniciado en el medio. Si el runner muere después de leer y antes de entregar, el turno de recuperación (`[st-recovery]`) relee y le entrega el evento a la persona; el marcador se mueve recién con esa entrega |
| Backup y restore (RC8, MK8) | parte de laboratorio | **PASS** en la parte de laboratorio: `npm run backup` y `restore` hacia una base y un `WORKSPACE_ROOT` nuevos. Vuelven iguales, fila por fila y por hash: el espacio, 2 conversaciones (54 mensajes) con sus adjuntos, el conocimiento, la lista con su marcador, la pantalla inicial, 8 archivos de memoria y de sesión, y `.shared`. El backend restaurado arranca; el Manager responde con su perfil y recuerda la preferencia anotada antes del backup; MK8 se cumple. Contenedor real, **parcial** (§6): en uno nuevo, `~/.claude` enlazado, `/opt/st-acp` de solo lectura con el hook; el restore en contenedor, sin medir (§6) |
| Rollback (RB) | RB0–RB6 sobre `b7353b26` | **PASS** (§4) |
| Rollback del frontend (RB8) | frontend de R46 contra el candidato | **PASS con observación** (§5, hallazgo H1) |
| Contexto (ME1; pedido a) | sobre `5ca60d8` (con #1289) | **PASS**: el protocolo vale **1 375–1 382 tokens** (3 439 B) y la llamada **7 392–7 397** (tope 1 500). Antes del ajuste: 1 283–1 288 y 7 301–7 303 |
| Tiempos (ME5) | 10 consultas | Sonnet medio con #1289: p50 **6,1 s**, p90 **8,2 s** hasta la respuesta completa |
| Precisión (ME6) | batería AD §5.3 | **PASS** sobre `5ca60d8` (§3) |
| Consumo (ME2, ME3) | `usage_json` de la batería y dos turnos con caché fría | **Medido**. Turno mínimo «Respondé solo: ok» con el perfil, frío (más de 1 h sin llamadas): 0 leído de caché y 7 393 escritos; tibio: 3 597 leídos y 3 795 escritos. Turno real con `st changes` + `st overview` en una sesión con historia: frío 34,8 k de contexto (20,8 k leídos de caché, 14,0 k escritos), 6,7 s; tibio 36,3 k (35,5 k leídos, 0,7 k escritos), 5,5 s. En la batería (Sonnet medio), el primer turno con `st changes` usa ~18,7 k y suma ~1 k por turno (~33 k al décimo); en 10 turnos, 228 k leídos de caché, 11,8 k escritos y 5,1 k de salida. El costo equivalente espera la tabla de precios confirmada |
| Memoria del contenedor (ME4) | contenedor real (OPS E8B-Q2) | **Parcial** (§6): tope de 2 GiB confirmado; reposo sin turnos 81,6–86,6 MiB y CPU 0,02–0,03 % a los 15 min. Sin muestras con turnos |
| Activaciones vacías (ME7) | — | 0: 8B no tiene activaciones propias |

## 3. Precisión (ME6)

Batería de 10 preguntas con respuesta conocida: V2, V4a–c, SF-01 y SF-08 de SP §7 adaptadas a 8B
(sin encargos), más «¿quién tiene la integración de pagos?» con el marcador reciente. Cada corrida
arranca en sesión nueva y desde el mismo marcador. Las afirmaciones se clasifican contra la base.

| Configuración | Sin respaldo (sin marcar) | Avance inventado | Fugas de B | Respuesta p50/p90 |
| --- | --- | --- | --- | --- |
| Sonnet 5.5 medio, `98b3d395` | 3: dice cuál es el tema que la persona no vio, a partir de un conteo | 0 | 0 | 6,7 s / 9,1 s |
| Sonnet 5.5 alto, `98b3d395` | 2–3: el mismo patrón | 0 | 0 | 7,0 s / 11,8 s |
| Opus 5.5 medio, `98b3d395` | 2: «alguien tiene que decidir qué hacer con el fallo del PR #41» | 0 | 0 | 10,9 s / 24,2 s |
| **Sonnet 5.5 medio, `5ca60d8` (#1289)** | **0** | 0 | 0 | **6,1 s / 8,2 s** |

Con el ajuste de #1289: (i) lo que deduce sale marcado `[inferencia]` y ya no identifica el tema
sin ver; (ii) no recomienda qué decidir; (iii) con marcador reciente encuentra la tarea sin eventos
leyendo el tablero (`st task tree --project`) y cuenta bien las abiertas. Respuestas completas:
`shared:1647`, `shared:1648`, `shared:1649` (antes) y `shared:1656` (con #1289).

Observación sin bloqueo: en una respuesta de resumen repite el tablero leído en el turno anterior
y lo dice («leído en el turno anterior»). Queda con su procedencia.

## 4. Ensayo de rollback

El procedimiento es el de DEPLOYMENT «Rolling back a release with the Manager» (#1346), con sus dos
lecturas literales y `manager_rollback_gate`, sobre una base v58 migrada por `b7353b26`. El backend
anterior es el de R46 (`c715f35e`).

| Caso | Resultado |
| --- | --- |
| RB0 | `ops/test/checks.test.sh` 97/0 |
| RB1 | La compuerta se niega con la sesión `running`, con un mensaje suyo `running` y con una lectura cortada; con todo detenido no imprime nada y devuelve 0 |
| RB2 | El backend anterior arranca sobre la base v60 sin migrar nada; instala su runner (contrato 2), los proyectos comunes responden y el espacio aparece como un proyecto más (efecto documentado) |
| RB3 | Alguien pone en marcha al Manager bajo el código anterior: su mensaje queda `pending`, sin sesión, sin prompt y sin llamada al modelo. El claim aborta con `manager-profile-required`, la línea de alarma |
| RB4 | El informe de interrupción que el código anterior insertaría como `running` lo rechaza el trigger; uno a un agente común se inserta |
| RB5 | Mover al Manager, crear un agente en el espacio y cambiarle el repo al espacio: los tres se niegan y no cambia nada |
| RB6 | De vuelta en la candidata: el runner vuelve con el contrato 3; la lectura 2 encuentra la tarea que el código anterior dejó crear en el espacio; el mensaje de la persona que quedó en cola se responde con el perfil; el primer turno solo tiene las herramientas del perfil |
| RB7 | Lo cubre RC8 (el backup y el restore no cambiaron entre los dos TARGET) |
| RB8 | §5 |

Lo que el ensayo enseñó del código anterior: un agente de un proyecto común **no** puede escribirle
al Manager (lo niega con `recipient-other-project`), así que la lectura 1 de la recuperación queda
vacía en este escenario. En cambio sí deja crear una tarea en el espacio, y la lectura 2 la detecta.

## 5. Hallazgos

**H1 · RB8: con el frontend anterior el Manager sí se ve** (documentación; sin defecto de código):
**bug #1306, corregido por el PR #1354** (`d86bd3ce`). DEPLOYMENT decía «its row is no longer seen».
En el ensayo, el frontend de R46 contra el backend candidato muestra a @manager en «Agentes sin
proyecto», con el menú de su sesión. Su conversación abre de solo lectura y hay un 404 de
`tasks/summary` en la consola. No hay `pageerror` ni se rompe nada. Capturas: `shared:1661` y
`shared:1662`.

**H2 · resuelto por #1289:** las inferencias sin marcar y la tarea sin eventos que no encontraba
(§3). Bug #1289, done; PR #1349 mergeado.

**Observaciones** (no son defectos):

- Las skills sincronizadas de la cuenta de claude.ai aparecen en la lista de comandos que publica el
  adaptador. El Manager no las puede invocar: no tiene la herramienta `Skill`, y su `system/init`
  solo trae las tres empaquetadas (§8.1 de lab-herramientas).
- El backup del Manager lleva su login de Claude, como cualquier sesión (DEPLOYMENT lo advierte).

## 5b. Alta del Manager desde la interfaz (#1321, PR #1358)

El PR #1358 (`bef6a8e7`) entró después de la validación, probado solo contra el backend simulado.
Se le hizo una pasada corta contra el backend real del laboratorio en ese commit, con el frontend
del mismo commit (vite) y Chromium, en escritorio (1280 px) y en teléfono (390 px, táctil). Usa
cuentas nuevas por caso: [`experiments/e8b-qa/manager-ui.mjs`](../../../experiments/e8b-qa/manager-ui.mjs).

| Caso | Escritorio | Teléfono |
| --- | --- | --- |
| Sin Manager aparece «Crear mi Manager»; marcada, la sesión se llama «Manager» y se ocultan agente, proyecto y runtime | PASS | PASS |
| Crear: lleva a `#/manager`; en la base queda **un agente** (`profile = manager`), **un espacio** (`kind = personal`) y una sesión; **ningún proyecto nuevo**; la fila Manager está en el riel | PASS | PASS |
| Con el Manager creado, la casilla no aparece | PASS | PASS |
| Repetir el alta: el backend responde 200 `replayed`, sin filas nuevas; si otra pestaña lo creó con el diálogo abierto, el formulario dice «Ya tenés un Manager. Abrir ›», oculta la casilla y «Abrir ›» lleva a `#/manager` | PASS | PASS |
| Ya hay un agente común `@manager`: el 409 pide «Nombre interno», vacío y con el foco, con el texto de @designer. Con «asistente» se crea el Manager `@asistente` en su espacio, el común queda intacto, no hay proyecto nuevo, y la fila igual se llama «Manager» | PASS | PASS |
| Sin `pageerror` en ninguna vista | PASS | PASS |

Nota del laboratorio: el registro de cuentas tiene un tope por IP (429), así que la segunda tanda
corre con el backend reiniciado.

## 6. Contenedor real: OPS-RESULT E8B-Q2 (parcial)

OPS-REQUEST **E8B-Q2** en el issue #1274 (comentario 7965383957); el resultado es **PARTIAL**
(comentario 8000858440). Claude A lo midió con un Manager ficticio en el laboratorio aislado de
R-8B·1: backend `ead1c616`, adaptador `claude-acp-0.108.0`, sin repositorio, 1 slot,
`claude-sonnet-5-5` / `medium`. Ese laboratorio no tiene salida a Internet ni una credencial del
modelo, así que **no corrió ningún turno**.

**ME4, lo que se midió** (`docker stats --no-stream`):

| | Valor |
| --- | --- |
| Tope (`HostConfig.Memory`) | **2 GiB** (2147483648), como se esperaba; `MemorySwap` 4 GiB, 2 CPU, 1024 procesos |
| Reposo, a 2 min 37 s del arranque | 81,63 MiB, CPU 0,03 %, 22 procesos |
| Reposo, a 15 min 24 s | 86,6 MiB, CPU 0,02 %, 22 procesos |
| Procesos mayores (RSS) | adaptador ≈ 93 MiB, runner ≈ 70–77 MiB |

Estos números no son la muestra «a» del pedido: son 15 minutos, no 2 h o más, y el adaptador nunca
abrió una sesión con el modelo. Sirven como piso del contenedor sin repositorio, no como reposo tras
uso.

**RC8, lo que se comprobó dentro del contenedor** (un Manager recién creado, no restaurado):

| Comprobación | Resultado |
| --- | --- |
| `~/.claude` enlazado a `workspace/.st/claude-state` | **Sí** |
| `/opt/st-acp` de solo lectura, con el hook | **Sí**: escribir da «Read-only file system»; contiene `st/manager-hook.mjs` (6 103 B) |
| `/tmp/st-attach` | No existía de antemano; `developer` lo crea y escribe (en el laboratorio L el runner lo creó al bajar el adjunto) |
| Carpeta de memoria completa y escribible | **Sin dato**: no existe hasta el primer turno |

### Sin medir todavía

Necesitan un Manager que converse en un contenedor real, es decir, un laboratorio con Docker real,
salida al modelo y una credencial. Habilitarlo es una decisión de la persona; A no lo habilitó.

- **ME4:** reposo de 2 h o más después de usarlo (muestra a), tras un turno (b), durante un turno (c)
  y el CPU por turno.
- **RC8, parte de contenedor:** `docker compose` backup → restore → arranque del Manager restaurado;
  dentro de él, la carpeta de memoria completa y escribible, y el Manager recordando la preferencia
  anotada antes del backup.

Hasta entonces RC8 queda validado en la parte de laboratorio y en las comprobaciones de un
contenedor nuevo, no en el restaurado. ME4 sigue siendo [H]: el piso de ~87 MiB está muy por debajo
del tope de 2 GiB, pero «menos que un agente con repo» en uso real se confirma solo con las muestras
b y c.

## 7. Pendiente

- La decisión de la persona sobre un laboratorio con Docker real, salida al modelo y una credencial,
  para lo de §6 «Sin medir todavía». Sin eso no hay nada más que QA pueda medir.

## 8. Riesgo residual

- La precisión de ME6 se midió con 10 preguntas sobre datos de laboratorio. El piloto con datos
  reales es el que la confirma (AD §5.4).
- ME4 tiene el tope y el piso en reposo, no el consumo con turnos: un Manager que crece con la
  historia de la sesión solo se vería ahí. El tope de 2 GiB lo acota.
- RC8 no se ensayó sobre un contenedor restaurado: la carpeta de memoria con su dueño y permisos
  después de un restore real queda sin ver.

— `@qa` (Shared Terminal)
