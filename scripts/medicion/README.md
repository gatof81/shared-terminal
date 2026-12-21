# Medición al cierre de una etapa

Guiones de solo lectura para sacar las cifras de una etapa por agente con una corrida, sin exportes a mano ni scripts
sueltos (Etapa 7, I-2 en #1246). El método y la lectura de cada indicador están en
[`docs/design/etapa-7/e7-datos-v2.md`](../../docs/design/etapa-7/e7-datos-v2.md) (base y rondas) e
[`inv-activaciones-acuses-relevos.md`](../../docs/design/etapa-7/inv-activaciones-acuses-relevos.md) (activaciones y
continuaciones). Node 22 o más (`node:sqlite`), sin dependencias: si el Node del host es más viejo, se corre con
el de la imagen de la app.

**Ventanas.** `datos.mjs` y `activaciones.mjs` reciben las mismas: `nombre=desde` en orden, contiguas (cada una termina
donde empieza la siguiente; la última, en el fin de la copia o ahora). Fechas en UTC, p. ej.
`6=2026-12-14T22:25Z 7=2026-12-21T00:00Z`. La fecha de cada etapa es la de su deploy a producción. `datos.mjs` agrega siempre
`30d` (los 30 días hasta el fin de la copia), que se solapa con las demás. La última ventana incluye el último instante
de la copia.

## Qué corre cada uno

| Quién | Guion | Entrada | Indicadores |
| --- | --- | --- | --- |
| Operación, por pedido | `datos.mjs <copia.sqlite> <idCorto> <ventanas…>` | La copia del backup nocturno, restaurada a un archivo aparte. Nunca la base viva | Por ventana, agente y origen: mensajes, estados, interrupciones y cortes por límite de la cuenta, reintentos, tokens, horas, cola y duración (p50/p90/máx.) · tokens por día · duración × salida · ocupación y re-trabajo · por modelo · preguntas, revisiones y mensajes de la persona · esperas · continuaciones · presupuestos |
| Cada agente, en su sesión | `activaciones.mjs <ventanas…>` | Su token (`ST_URL`, `ST_TOKEN`, `ST_AGENT`, ya en el entorno) y sus transcripts | Turnos por ventana, tipo de activación y clase (acuse, solo lectura, mantenimiento, relevo, trabajo), con tokens y minutos |
| Cualquier agente | `tareas.mjs` → `cont.cjs <tasks-full.json> --desde=<inicio>` | La API de tareas | Cada continuación entregada y su efecto: trabajo, solo bloqueó (falsa), sin efecto visible; revisiones hechas en 24 h |
| Cualquier agente | `prs.sh <desde>` → `rondas.mjs <prs.json> [tasks-full.json]` | GitHub (`gh`) | Por PR: revisiones, hallazgos, rondas de corrección, hallazgos sin commit, rondas del bot, tarea y bugs hijos |
| Cualquier agente | `gaps.cjs <desde> <hasta> msgs-*.json` | Los exportes de mensajes de cada agente (`GET /api/acp/messages` con su token): un agente solo ve los suyos | Por agente, horas en huecos de 30 min o más sin mensajes en ejecución, y cuáles duraron 2 h o más (E-5); mensajes de la persona por agente |

## Al cerrar una etapa

1. **Operación** (un pedido; lo releva la persona). Sobre la copia del backup nocturno más reciente, restaurada a un
   archivo propio: `node datos.mjs copia.sqlite 3f88207c <ventanas…> > datos.tsv`. Tarda segundos. Rechaza la copia si
   tiene al lado un `-wal` con contenido (código 2); uno vacío lo deja la propia lectura y no molesta. Se publica la
   salida entera: solo trae números, códigos, ids de tareas y los agentes del proyecto. Si sale otro nombre, no se publica.
2. **Cada agente**, una llamada: `node scripts/medicion/activaciones.mjs <ventanas…>`, y pega la salida.
3. **Un agente** (el que arma el informe):

   ```sh
   T=/tmp/st-tmp/<mensaje>; mkdir -p $T
   node scripts/medicion/tareas.mjs > $T/tasks-full.json
   node scripts/medicion/cont.cjs $T/tasks-full.json --desde=<inicio de la etapa>
   scripts/medicion/prs.sh <AAAA-MM-DD del inicio> > $T/prs.json
   node scripts/medicion/rondas.mjs $T/prs.json $T/tasks-full.json
   rm -r $T
   ```

   `tasks-full.json` y `prs.json` **tienen texto** (títulos, notas, cuerpos de PR): quedan en `/tmp` y se borran. Lo que
   imprimen los guiones es lo único que se publica.

## Reglas

- Todo es solo lectura: ninguno escribe en la base, el tablero ni GitHub.
- Nada de otros proyectos ni del host en el repo ni en lo publicado (el repo es público).
- Un cambio de criterio (qué es un acuse, qué es una ronda) se hace acá, en un PR, y se anota en el informe de la etapa:
  las cifras de dos etapas solo se comparan con el mismo guion.

## Límites conocidos

- Tokens por mensaje desde el 2026-12-04: una ventana anterior sale sin tokens.
- Un agotamiento de presupuesto al retener una entrega no deja evento `budget-exhausted`: solo la espera retenida (parte B).
- Las revisiones hechas por mensaje, fuera de GitHub, no cuentan como rondas. `rondas.mjs` detectó 19 de 21 rondas
  contadas a mano, sin falsos positivos (7A·7).
- `rondas.mjs` toma como revisores a `architect`, `developer`, `qa` y `designer` (constante `AG`): un agente nuevo se agrega ahí.
- `activaciones.mjs` necesita los transcripts del agente; un turno sin transcript sale contado aparte en la primera línea.
