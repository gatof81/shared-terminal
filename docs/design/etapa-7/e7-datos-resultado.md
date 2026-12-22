# Etapa 7 · 7A·13 — Indicadores finales con el resultado de E7-DATOS (base de datos)

Tarea #887 (historia #802). Convierte en indicadores la salida de la parte de base de datos de E7-DATOS v2 (7A·7,
`e7-datos-v2.md`), publicada por operación en el issue #1246 (c.7922739466, c.7922740058 y c.7922740672). Solo
números y su confianza: no propone cambios. La parte R (recursos del host) y E7-H no están acá.

**Marcas.** Las de 7A·7: **medido** (leído de datos o código, con su fuente), **cotejado** (igual a una medición
independiente), **estimado** (heurística nombrada), **sin medir** (qué haría falta).

**Confianza de cada tabla.** **Alta:** cotejada con otra fuente o conteo directo sin heurística. **Media:** medida, con un
límite conocido que puede mover el número. **Baja:** estimada, o con una muestra que no alcanza para concluir.

## 0. Lo que contradice una conclusión publicada

1. **Acuses: «1 de 895 y 0 de 465, ya resuelto» (7A·2 §0.1 y §1.5) es falso.** Con la base, la regla más estricta de la
   parte T (menos de 30 s **y** menos de 200 tokens de salida) ya da **44 de 895** turnos en la 5.5 y **48 de 465** en la 6
   (4,9 % → 10,3 %). Los transcripts dan más todavía: 12–33 % de los turnos sin trabajo según el agente (7A·8). 7A·8 ya lo
   había corregido con los transcripts; la base lo confirma. En la 6 la suba sale de las **entregas de espera de
   `@developer`**: 29 de 102 son turnos de menos de 30 s y menos de 200 tokens de salida (§3.2).
2. **Agotamientos antes de la 5.5 (7A·9 §0.1): fueron 5, no 2.** 7A·9 recorrió las tareas #150–#900 y no vio las raíces
   #102, #114 y #140. La base agrega #114 (objetivo, 12-06, 37 min parado) y tres de tarea (#102 el 12-02 y #140 dos veces,
   el 12-04 y el 12-05, que es el de #150) (§4.1). En la 5.5, la 6 y después no cambia nada.
3. **La regla de dimensionar de 7A·9 §3.2 falla en 2 de 6 raíces.** Con las tres raíces nuevas, «150, o 20 × tareas al
   aprobar» alcanza en #114, #199, #268 y #489, y no alcanza en **#102** (tope 150, usó 156) ni en **#140** (tope 250, usó
   285). Los pedidos por tarea al aprobar van de 14,1 a 26,0, no de 14 a 21 (§4.3).
4. **El indicador «cortes por límite» dio 0, y es un defecto del pedido, no un dato.** La consulta buscaba
   `hit your limit`; el texto real es `You've hit your monthly spend limit`. Las 31 notas de `uncertain` que puedo leer
   (las mías y las de mensajes que mandé yo) lo dicen todas, incluidas las 12 de la 5.5 y la 6 (§4.4). El defecto viene de
   7A·1 §6.2 (O7) y lo copié en 7A·7.

Lo que **no** cambia: todas las demás cifras de 5.5 y 6 publicadas en 7A·1, 7A·2, 7A·8 y 7A·9 coinciden con la base (§6).

---

## 1. Cómo leer los números

**Copia.** Backup nocturno del 2026-12-21 08:17Z, esquema 57, sin `-wal`; el script corrió con el sha256 pedido, código 0,
1 177 líneas (c.7922739466). **Medido.**

**Fin de la copia: 2026-12-20 13:44:18Z**, y no es un hueco de la copia. Con la API, el último mensaje mío antes de ese
momento es #9315 (13:42:13Z) y el siguiente es #9319, del **12-21 a las 13:30Z**: el equipo no tuvo actividad en esas
24 h. **Medido.** Consecuencias:
- `posterior` dura **43 min** y tiene 21 mensajes: no sirve para concluir nada.
- `30d` va del 11-20 13:44Z al 12-20 13:44Z.

**Ventanas** (las de 7A·7 §1.1): `5.5` 104,6 h · `6` 95,3 h · `piloto-activo` 39,4 h · `posterior` 0,7 h · `30d`.

**Unidades, separadas.**

| Unidad | Qué es | En esta salida |
| --- | --- | --- |
| mensaje = turno | una fila de `agent_messages`, una ejecución | parte A |
| prompt | una entrada de `usage_json`: la del mensaje y, si la hubo, la de `[st-check]` | parte A |
| fila de consumo | un modelo dentro de `model_usage` de un prompt | partes A y M |
| llamada al modelo | una respuesta del modelo dentro de un prompt | **sin medir:** la base no la guarda; solo los transcripts (7A·1 §1.2) |

**Tokens.** Cuatro columnas: entrada, salida, lectura y escritura de caché. `tok_reasoning` vino en **0 en todos los
mensajes**: no se muestra. En millones (M).

---

## 2. Confiabilidad de las métricas (prioridad 1)

### 2.1 Mensajes, prompts y filas de consumo por ventana y agente

| Ventana | Agente | Mensajes | done · cancelados · `uncertain` | Corridos sin tokens | Prompts | Filas de consumo | Horas de ejecución | Sin tarea |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5.5 | architect | 250 | 246 · 0 · 4 | 4 | 246 | 247 | 2,18 | 95 |
| 5.5 | designer | 91 | 90 · 1 · 0 | 0 | 90 | 91 | 1,11 | 5 |
| 5.5 | developer | 356 | 345 · 1 · 10 | 10 | 349 | 375 | 22,73 | 23 |
| 5.5 | qa | 239 | 214 · 21 · 4 | 4 | 217 | 224 | 13,49 | 40 |
| 5.5 | **total** | **936** | 895 · 23 · 18 | 18 | 902 | 937 | 39,51 | 163 |
| 6 | architect | 156 | 152 · 0 · 4 | 4 | 152 | 154 | 1,46 | 50 |
| 6 | designer | 37 | 35 · 0 · 2 | 2 | 35 | 40 | 0,7 | 0 |
| 6 | developer | 186 | 186 · 0 · 0 | 0 | 187 | 198 | 11,39 | 0 |
| 6 | qa | 98 | 92 · 0 · 6 | 6 | 95 | 104 | 7,97 | 14 |
| 6 | **total** | **477** | 465 · 0 · 12 | 12 | 469 | 496 | 21,52 | 64 |
| piloto-activo | architect | 29 | 29 · 0 · 0 | 0 | 29 | 33 | 0,64 | 9 |
| piloto-activo | designer | 3 | 3 · 0 · 0 | 0 | 3 | 5 | 0,16 | 0 |
| piloto-activo | developer | 8 | 8 · 0 · 0 | 0 | 8 | 11 | 0,6 | 0 |
| piloto-activo | qa | 11 | 11 · 0 · 0 | 0 | 11 | 12 | 0,42 | 0 |
| piloto-activo | **total** | **51** | 51 · 0 · 0 | 0 | 51 | 61 | 1,82 | 9 |
| posterior | architect | 10 | 10 · 0 · 0 | 0 | 10 | 11 | 0,16 | 5 |
| posterior | developer | 7 | 7 · 0 · 0 | 0 | 7 | 8 | 0,41 | 0 |
| posterior | qa | 4 | 4 · 0 · 0 | 0 | 4 | 4 | 0,1 | 0 |
| posterior | **total** | **21** | 21 · 0 · 0 | 0 | 21 | 23 | 0,67 | 5 |
| 30d | architect | 1 680 | 1 666 · 0 · 14 | 835 | 846 | 857 | 17,61 | 802 |
| 30d | designer | 440 | 436 · 2 · 2 | 166 | 273 | 296 | 13,17 | 113 |
| 30d | developer | 1 748 | 1 710 · 6 · 28 | 753 | 1 033 | 1 121 | 193,5 | 372 |
| 30d | qa | 1 401 | 1 364 · 21 · 16 | 710 | 705 | 734 | 121,49 | 505 |
| 30d | **total** | **5 269** | 5 176 · 29 · 60 | 2 464 | 2 857 | 3 008 | 345,77 | 1 792 |

`@designer` no tuvo mensajes en `posterior`. «Corridos sin tokens» son mensajes que corrieron y no tienen `usage_json`.

**Confianza: alta en 5.5, 6 y piloto** (conteo directo; 5.5 y 6 cotejadas contra los exportes, §6). **Baja en
`posterior`** (43 min). **En `30d`, alta para mensajes y horas, no para tokens:** **2 464 de 5 269 mensajes (47 %) no
tienen tokens**, porque la base empezó a guardar el uso el **12-04** (el primer día con tokens de la parte D, para los cuatro
agentes). Todo lo de tokens en `30d` cubre del 12-04 al 12-20.

### 2.2 Tokens por ventana y agente (M)

| Ventana | Agente | Entrada | Salida | Lectura de caché | Escritura de caché |
| --- | --- | --- | --- | --- | --- |
| 5.5 | architect | 0,17 | 0,56 | 281 | 4,80 |
| 5.5 | designer | 0,01 | 0,25 | 105 | 4,91 |
| 5.5 | developer | 0,77 | 2,21 | 1 110 | 15,32 |
| 5.5 | qa | 0,63 | 1,44 | 641 | 7,16 |
| 5.5 | total | 1,58 | 4,46 | 2 137 | 32,18 |
| 6 | architect | 0,06 | 0,40 | 149 | 3,44 |
| 6 | designer | 0,02 | 0,22 | 52,81 | 1,30 |
| 6 | developer | 0,11 | 1,63 | 885 | 5,48 |
| 6 | qa | 0,07 | 0,97 | 326 | 5,62 |
| 6 | total | 0,26 | 3,23 | 1 412 | 15,84 |
| piloto-activo | architect | 0,02 | 0,16 | 28,48 | 1,23 |
| piloto-activo | designer | 0,01 | 0,05 | 11,51 | 0,26 |
| piloto-activo | developer | 0,01 | 0,11 | 18,05 | 0,40 |
| piloto-activo | qa | 0,01 | 0,14 | 26,48 | 0,29 |
| piloto-activo | total | 0,04 | 0,46 | 84,53 | 2,18 |
| posterior | architect | 0,03 | 0,04 | 6,98 | 0,48 |
| posterior | developer | 0,00 | 0,04 | 12,44 | 0,25 |
| posterior | qa | 0,00 | 0,03 | 5,87 | 0,31 |
| posterior | total | 0,04 | 0,12 | 25,29 | 1,03 |
| 30d | architect | 0,49 | 1,69 | 702 | 15,11 |
| 30d | designer | 0,11 | 1,34 | 380 | 12,96 |
| 30d | developer | 1,16 | 7,78 | 3 621 | 37,28 |
| 30d | qa | 0,89 | 4,11 | 1 638 | 20,47 |
| 30d | total | 2,66 | 14,93 | 6 340 | 85,82 |

**Confianza: alta para 5.5 y 6** (cotejado: 2 176 M y 1 431 M, iguales a 7A·2; QA igual a 7A·1 §1.3). **Media** como
consumo real: la base suma un 3,2 % más que los transcripts y pierde el tramo posterior a una notificación en segundo plano
y los turnos interrumpidos (7A·1 §1.2: 13,1 M y 6,15 M solo en QA). Esos huecos no se pueden corregir desde la base.

### 2.3 Por modelo (los cuatro agentes juntos)

| Ventana | Modelo | Mensajes | Prompts | Filas | Entrada | Salida | Lectura | Escritura |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 5.5 | `fable-5-2` | 246 | 246 | 246 | 0,06 | 0,55 | 281 | 4,72 |
| 5.5 | `opus-5-5` | 649 | 656 | 656 | 1,34 | 3,89 | 1 856 | 27,39 |
| 5.5 | `haiku-5-5` | 35 | 35 | 35 | 0,18 | 0,02 | 0,00 | 0,07 |
| 6 | `fable-5-2` | 152 | 152 | 152 | 0,05 | 0,40 | 149 | 3,44 |
| 6 | `opus-5-5` | 313 | 317 | 317 | 0,12 | 2,82 | 1 263 | 12,40 |
| 6 | `haiku-5-5` | 27 | 27 | 27 | 0,08 | 0,01 | 0,00 | 0,00 |
| piloto-activo | `fable-5-2` | 29 | 29 | 29 | 0,01 | 0,15 | 28,48 | 1,23 |
| piloto-activo | `opus-5-5` | 22 | 22 | 22 | 0,00 | 0,30 | 56,04 | 0,94 |
| piloto-activo | `haiku-5-5` | 10 | 10 | 10 | 0,03 | 0,00 | 0,00 | 0,00 |
| posterior | `fable-5-2` | 10 | 10 | 10 | 0,00 | 0,04 | 6,98 | 0,48 |
| posterior | `opus-5-5` | 11 | 11 | 11 | 0,00 | 0,07 | 18,31 | 0,56 |
| posterior | `haiku-5-5` | 2 | 2 | 2 | 0,03 | 0,00 | 0,00 | 0,00 |
| 30d | `fable-5-2` | 845 | 846 | 846 | 0,32 | 1,67 | 702 | 15,03 |
| 30d | `opus-5-5` | 1 931 | 2 011 | 2 011 | 1,85 | 13,20 | 5 638 | 70,72 |
| 30d | `haiku-5-5` | 151 | 151 | 151 | 0,48 | 0,06 | 0,00 | 0,07 |

`@architect` usa `fable-5-2`; los otros tres, `opus-5-5`. Las filas de `haiku-5-5` aparecen dentro de mensajes que también
tienen la fila del modelo principal (no son turnos aparte) y no usan caché. **Confianza: alta** para el conteo; qué origina
las filas de haiku sigue **sin verificar** (7A·1 §1.2).

### 2.4 Equivalente de API (USD), aparte de la cuota

Precios de lista por millón, confirmados hoy en la página oficial de precios: `fable-5-2` $8 / $40, lectura $0,20,
escritura $10 (5 min) o $16 (1 h); `opus-5-5` $4 / $20, $0,20, $5 o $8; `haiku-5-5` $0,10 / $0,50, $0,01, $0,125 o $0,20
(y $0,50 / $2,50 por encima de 100 K de prompt).

| Ventana | architect | designer | developer | qa | total |
| --- | --- | --- | --- | --- | --- |
| 5.5 | 126–154 | 51–65 | 345–391 | 195–217 | 717–828 |
| 6 | 81–101 | 22–25 | 237–254 | 113–130 | 452–510 |
| piloto-activo | 24–32 | 5–5 | 8–9 | 9–10 | 46–56 |
| posterior | 8–11 | — | 5–5 | 3–4 | 16–20 |
| 30d | 360–451 | 168–207 | 1070–1182 | 515–577 | 2113–2416 |

Cada celda es un rango: el mínimo con toda la escritura de caché a 5 min y haiku por debajo de 100 K; el máximo, con toda a
1 h y haiku por encima. `model_usage` no separa las dos escrituras.

- **Qué pesa:** en la 5.5 y la 6, la **lectura de caché es el 60–62 %** del equivalente, la escritura el 21–26 %, la salida
  el 14–16 % y la entrada 1 % o menos. En el piloto la escritura sube al 37 %: turnos pocos y aislados, que rearman la caché.
- **`30d`** cubre del 12-04 al 12-20 (16,5 días), no 30.
- **Confianza: media.** No incluye el tramo que la base pierde (§2.2). **No es la cuota**: la base no guarda ni el costo ni
  los límites de la suscripción (7A·7 §6), y los cortes de §4.4 hablan de un límite de gasto mensual que esta salida no mide.

### 2.5 Día más caro y mediana de los días (todos los tokens, M; día UTC por `created_at`)

| Agente | Día más caro en 5.5 | Día más caro en 6 | Mediana de sus días con tokens (12-04 → 12-20) |
| --- | --- | --- | --- |
| `@developer` | 647 (12-11, 164 mensajes) | **676** (12-15, 127) | 244 (14 días) |
| QA | 307 (12-11, 98) | 233 (12-15, 52) | 79 (15) |
| `@architect` | 138 (12-11, 106) | 89 (12-15, 88) | 29 (16) |
| `@designer` | 64 (12-11, 54) | 31 (12-15, 19) | 27 (12) |

En el piloto ningún agente pasó de 27 M en un día. **Confianza: alta** (cotejado con 7A·2: 676 M por `created_at` contra
704 M por `finished_at`, la diferencia ya explicada en 7A·7 §3.2).

### 2.6 Ocupación del slot (parte S: mensajes no interrumpidos)

| Ventana | Agente | Turnos | Horas: unión / suma | 2 o más a la vez | Pico | Misma tarea solapada > 5 min |
| --- | --- | --- | --- | --- | --- | --- |
| 5.5 | `@developer` | 345 | 12,53 / 22,74 | 5,58 h | 4 | 1 |
| 5.5 | QA | 214 | 11,65 / 13,49 | 1,84 h | 2 | 0 |
| 5.5 | `@architect` | 246 | 2,18 / 2,18 | 0 | 1 | 0 |
| 5.5 | `@designer` | 90 | 1,11 / 1,11 | 0 | 1 | 0 |
| 6 | `@developer` | 186 | 7,17 / 11,39 | 4,05 h | 4 | 0 |
| 6 | QA | 92 | 7,86 / 7,98 | 0,12 h | 2 | 0 |
| 6 | `@architect` | 152 | 1,46 / 1,46 | 0,01 h | 2 | 0 |
| 6 | `@designer` | 35 | 0,70 / 0,70 | 0 | 1 | 0 |
| piloto-activo | los cuatro | 51 | 1,40 / 1,82 | 0,38 h | 3 (`@architect`) | 0 |
| posterior | los tres con turnos | 21 | 0,67 / 0,68 | 0 | 2 | 0 |

**Confianza: alta** (cotejado con 7A·2 §1.3; el pico de `@architect` en 5.5 da 1 y no 2, y el de `@designer` en 6 da 1 y no 2,
porque S excluye los interrumpidos). **Límite:** son horas de slot del mensaje. Para `@designer` el trabajo real fue 3,4–3,6
veces eso, porque sigue después de cerrar el mensaje (7A·8 §1.4); esta salida no lo ve.

---

## 3. Activaciones innecesarias (prioridad 2)

### 3.1 Qué abrió cada turno: mensajes y tokens por origen

| Ventana | Origen | Mensajes (cancelados) | Tokens (M) | % de los tokens | Salida (M) |
| --- | --- | --- | --- | --- | --- |
| 5.5 | persona | 86 (0) | 141 | 6,5 % | 0,37 |
| 5.5 | agente-pedido | 143 (7) | 348 | 16,0 % | 1,06 |
| 5.5 | agente-aviso | 385 (16) | 1 094 | 50,3 % | 2,25 |
| 5.5 | respuesta | 151 (0) | 271 | 12,4 % | 0,48 |
| 5.5 | sistema | 171 (0) | 321 | 14,8 % | 0,31 |
| 6 | persona | 62 (0) | 54,55 | 3,8 % | 0,18 |
| 6 | agente-pedido | 75 (0) | 711 | 49,7 % | 2,03 |
| 6 | agente-aviso | 112 (0) | 271 | 19,0 % | 0,45 |
| 6 | respuesta | 76 (0) | 170 | 11,9 % | 0,34 |
| 6 | sistema | 152 (0) | 224 | 15,6 % | 0,22 |
| piloto-activo | persona | 8 (0) | 8,67 | 9,9 % | 0,05 |
| piloto-activo | agente-pedido | 10 (0) | 44,64 | 51,2 % | 0,26 |
| piloto-activo | agente-aviso | 6 (0) | 8,06 | 9,2 % | 0,08 |
| piloto-activo | respuesta | 10 (0) | 11,80 | 13,5 % | 0,04 |
| piloto-activo | sistema | 17 (0) | 14,02 | 16,1 % | 0,03 |
| posterior | persona | 5 (0) | 4,10 | 15,5 % | 0,03 |
| posterior | agente-pedido | 3 (0) | 12,84 | 48,5 % | 0,06 |
| posterior | agente-aviso | 1 (0) | 0,25 | 0,9 % | 0,00 |
| posterior | respuesta | 3 (0) | 2,69 | 10,1 % | 0,01 |
| posterior | sistema | 9 (0) | 6,60 | 24,9 % | 0,02 |

**Confianza: alta** en 5.5 y 6 (cotejado con 7A·2 §1.1: avisos 50,3 % → 18,9–19,0 %, pedidos 16,0 % → 49,7 %). En el piloto los
avisos fueron **6 mensajes y el 9,2 %** de los tokens. `posterior` no alcanza para concluir.

### 3.2 Turnos sin trabajo: la base solo da una horquilla

La parte T clasifica por duración y salida, no por lo que hizo el turno (7A·8 §1.1: precisión 0,50 en el mejor caso). Para
las activaciones que **no** son pedidos ni mensajes de la persona (avisos, respuestas, entregas de espera):

| Ventana | Agente | Activaciones | Estricta: < 30 s y < 200 de salida | Amplia: < 30 s y < 1 000 | Transcript (7A·8) |
| --- | --- | --- | --- | --- | --- |
| 5.5 | `@architect` | 152 | 9 | 81 | 54 |
| 5.5 | `@developer` | 301 | 27 | 133 | 74 |
| 5.5 | `@designer` | 68 | 3 | 29 | 19 |
| 5.5 | QA | 153 | 4 | 61 | 22 |
| 6 | `@architect` | 95 | 9 | 39 | 27 |
| 6 | `@developer` | 158 | 31 | 88 | 51 |
| 6 | `@designer` | 23 | 1 | 12 | 6 |
| 6 | QA | 54 | 5 | 15 | 9 |
| piloto-activo | los cuatro | 33 | 0 | 14 | 3 (`@architect` 1, QA 2) |
| posterior | los tres | 13 | 1 | 5 | — (otra ventana) |

- **En las 8 filas de 5.5 y 6 el valor del transcript cae entre las dos reglas.** La base acota; no cuenta.
- **Entregas de espera de `@developer` en la 6:** 29 estrictas y 70 amplias de 102; el transcript dio 44.
- **Confianza: baja** para cualquier conteo de acuses que salga solo de la base. **Alta** para el rango.

### 3.3 Entregas de espera y continuaciones

| Ventana | Entregas de espera (mensajes) | Continuaciones | Rondas de CI (10 o más esperas de checks en una tarea) |
| --- | --- | --- | --- |
| 5.5 | 162 | 0 | ninguna |
| 6 | 146 | 20 **suprimidas** (observación): E1 1, E2 14 (QA 11, `@developer` 3), E3 4, E4 1 | **#526** 32 (27 entregadas, 5 retenidas) · **#527** 23 (12, 11) |
| piloto-activo | 17 | **9 entregadas**, todas a `@architect`: E2 4, E3 5 | ninguna |
| posterior | 9 | 4 entregadas: E2 1 (`@developer`), E3 3 (QA) | ninguna |

**Confianza: alta** (cotejado con 7A·2 §1.5, 7A·7 §3.2 y la medición del piloto en #1180). **Sin medir desde la base:**
cuáles de las 9 continuaciones del piloto fueron falsas (7A·8 dio 3, por transcript y tablero).

---

## 4. Presupuestos y agotamientos (prioridad 3)

### 4.1 Ampliaciones y agotamientos (parte P1, ventana `30d`)

| Raíz | Alcance | Agotado | Ampliado (por la persona) | Parado | Ventana |
| --- | --- | --- | --- | --- | --- |
| #102 | tarea | 12-02 20:46Z (tope 40) | 12-02 21:54Z → 80; objetivo 150 → 250 a las 21:53Z | 1,1 h | antes de 5.5 · **nuevo** |
| #140 | tarea | 12-04 21:09Z (40) | 12-04 22:28Z → 80 | 1,3 h | antes de 5.5 · **nuevo** |
| #140 (#150) | tarea | 12-05 16:40Z (40) | 12-05 18:58Z → 80 | 2,3 h | antes de 5.5 · en 7A·9 |
| #140 | objetivo | — | 150 → 350 en 2 pasos, 12-04 12:01Z y 22:28Z | — | antes de 5.5 · **nuevo** |
| #114 | objetivo | 12-06 00:19Z (150) | 00:56Z → 200 | 37 min | antes de 5.5 · **nuevo** |
| #199 | objetivo | 12-08 01:53Z (150) | 12:24Z → 250 | 10,5 h | antes de 5.5 · en 7A·9 |
| #268 | objetivo | — | 150 → 650 en 5 pasos (12-10 14:00Z → 12-11 15:03Z) | — | 5.5 |
| #489 | objetivo | 12-15 04:00Z (150) | 10:06–10:09Z → 450 en 3 pasos | 6,1 h | 6 |
| #489 (#526) | tarea | 12-15 12:12Z: **sin evento** `budget-exhausted`, solo una entrega retenida por `task-budget` | 12:55Z → 80 → 120 | 43 min | 6 |

- En `piloto-activo` y `posterior`: **ninguno**.
- **Hallazgo de confiabilidad (medido):** el agotamiento de tarea de #526 no dejó el evento `budget-exhausted`; se ve solo en
  la retenida (U3). Contar agotamientos por evento pierde los que se dan al retener una entrega.
- **Confianza: alta** (eventos del tablero; #199, #268 y #489 cotejados con 7A·9).

### 4.2 Uso actual de las raíces (parte P2)

| Raíz | Tope | Usados | % |
| --- | --- | --- | --- |
| #268 Etapa 5.5 | 650 | 605 | 93 % |
| #489 Etapa 6 | 450 | 297 | 66 % |
| #140 | 350 | 285 | 81 % |
| #199 Etapa 5 | 250 | 226 | 90 % |
| #114 | 200 | 181 | 91 % |
| #102 | 250 | 156 | 62 % |
| Las otras 20 raíces con uso, todas con tope 150 | 150 | de 3 a 70 (#74) | ≤ 47 % |

#801 (Etapa 7) tenía 28 al fin de la copia. **Confianza: alta** (cotejado: #268 y #489 iguales a 7A·9).

**Composición, de la parte P3 (cotejado con 7A·9 §2.2):** #268 · avisos 57 %, pedidos 20 %, entregas 23 %; #489 · avisos 34 %,
pedidos 22 %, entregas 44 %. Los tokens por raíz dan 1 831 M (#268) y 1 325 M (#489), iguales al árbol de 7A·1.

### 4.3 La regla de 7A·9 con las seis raíces que se agotaron o se ampliaron

Tareas al aprobar = tareas (sin bugs) del subárbol creadas hasta una hora después de `scope-approved` (API, hoy).

| Raíz | Tareas al aprobar | Tope con la regla | Usados | Usados por tarea al aprobar | ¿Habría alcanzado? |
| --- | --- | --- | --- | --- | --- |
| #102 | 6 | 150 | 156 | 26,0 | **No**, por 6 |
| #114 | 9 | 200 | 181 | 20,1 | Sí |
| #140 | 12 | 250 | 285 | 23,8 | **No**, por 35 |
| #199 | 16 | 350 | 226 | 14,1 | Sí |
| #268 | 31 | 650 | 605 | 19,5 | Sí |
| #489 | 14 | 300 | 297 | 21,2 | Sí, al 99 % |

**Confianza: baja** (n = 6, y la regla se ajustó sobre tres de estas mismas raíces).

### 4.4 Cortes por límite (`uncertain`)

| Ventana | `uncertain` | Por agente | Cuándo | Notas leídas con «hit your monthly spend limit» |
| --- | --- | --- | --- | --- |
| antes de 5.5 (en `30d`) | 30 | — | entre ellos, 12-03 00:53–01:29Z | 19 de 19 legibles |
| 5.5 | 18 | `@developer` 10, `@architect` 4, QA 4 | 12-11 ≈ 04:27Z | 5 de 5 |
| 6 | 12 | QA 6, `@architect` 4, `@designer` 2 | 12-16 ≈ 20:57Z | 7 de 7 |
| piloto y posterior | 0 | — | — | — |

- **Medido** en las 31 notas que puedo leer; **estimado** para las otras 29, porque caen en los mismos minutos.
- Los 30 de 5.5 y 6 quedaron revisados. **Confianza: media.**

---

## 5. Intervenciones humanas (prioridad 4)

| Ventana | Mensajes de la persona | Por día UTC | Preguntas respondidas (p50 / máx.) | Interrumpidos revisados (p50 hasta revisar) | Retenidas vistas (p50 / máx.) | Ampliaciones de presupuesto |
| --- | --- | --- | --- | --- | --- | --- |
| 5.5 | 86: `@architect` 62, QA 24 | `@architect` 16 · 27 · 1 · 0 · 18; QA 8 · 10 · 0 · 0 · 6 (12-10 → 12-14) | 1 (354 s) | 18 (≈ 8,9 h: corte de madrugada) | 1 `task-deps` sin destinatario (69 min) | 5 (#268) |
| 6 | 62: `@architect` 49, QA 13 | `@architect` 31 · 5 · 9 · 4; QA 6 · 4 · 3 · 0 (12-15 → 12-18) | 0 | 12 (≈ 6 min) | 15 `goal-budget` (5,6 h / 6,1 h) + 1 `task-budget` (131 s) | 5 (#489: 3 de objetivo, 2 de tarea) |
| piloto-activo | 8, todos a `@architect` | 4 · 1 · 3 | 3 (129 s / 226 s) | 0 | 0 | 0 |
| posterior | 5, a `@architect` | — | 0 | 0 | 0 | 0 |

- **Mensajes de la persona por día:** 19,7 en la 5.5, 15,6 en la 6 y 4,9 en el piloto.
- **En `30d`:** 597 mensajes de la persona; 17 de ellos a `@developer` y `@designer`, todos antes del 12-10. Preguntas:
  15 (`@architect` 10, QA 5).
- **Confianza: alta** para los conteos. **Media** para los tiempos: se mide hasta que la persona marca algo como visto, no
  cuándo lo leyó.
- **Sin medir desde la base:** a qué tarea va cada mensaje de la persona (todos tienen `task_id` NULL, 7A·1 P4), las
  aprobaciones de alcance (API) y las de deploy (texto).

---

## 6. Diferencias con lo estimado antes

| Fuente | Cifra publicada | Base | Resultado |
| --- | --- | --- | --- |
| 7A·2 §1.1 | mensajes 936 / 477; pedidos 143 (7) / 75 (0); avisos 385 (16) / 112 (0); respuestas 151 / 76; persona 62+24 / 49+13 | iguales | cotejado |
| 7A·2 §1.1 | tokens 2 176 M / 1 431 M y su reparto por origen | iguales | cotejado |
| 7A·2 §1.1 y §1.5 | acuses 1 / 895 y 0 / 465, «ya resuelto» | la regla estricta de T ya da 44 y 48 | **contradicho** (§0.1) |
| 7A·2 §1.3 | slots de los cuatro agentes | iguales, salvo el pico de `@architect` 5.5 y de `@designer` 6 (2 → 1) | cotejado |
| 7A·2 §1.4 y §1.5 | #489, #526/#527, 15 retenidas, día más caro | iguales | cotejado |
| 7A·1 §1.3 | QA 5.5 / 6: mensajes, estados, tokens, horas | iguales | cotejado |
| 7A·1 §1.3 | persona en la 6: «sin medir» | 62 (`@architect` 49, QA 13) | medido ahora |
| 7A·1 §1.3 | tokens del subárbol 1 831 M / 1 323 M | 1 831 M / 1 325 M (P3) | cotejado |
| 7A·1 §6.2 O7 | contar cortes por «hit your limit» | 0, por el patrón | **defecto** (§0.4) |
| 7A·8 §1.3 | turnos de piloto: `@architect` 29, `@developer` 8, `@designer` 3, QA 11; 5.5 y 6 por agente | iguales | cotejado |
| 7A·8 §1.3 | `posterior` hasta el 12-21 15:30Z (46 / 26 / 4 / 17 turnos) | la copia termina el 12-20 13:44Z (10 / 7 / 0 / 4) | no comparable |
| 7A·9 §0.1 | antes de la 5.5, 2 agotamientos | 5 | **corregido** (§0.2) |
| 7A·9 §3.2 | la regla habría evitado todos los agotamientos | falla en #102 y #140 | **corregido** (§0.3) |
| 7A·9 §2.2 | composición de #268 y #489; 605 y 297 | iguales | cotejado |
| `@architect`, #1246 c.7916738393 | 1 683 turnos del 11-19 al 12-15; 95 desde el 12-16; acuses 22,5 % → 6,3 % | 1 680 mensajes en `30d`; 76 con tokens del 12-16 al fin de la copia | **no se puede cotejar** (§7) |

---

## 7. Lo que no se puede calcular con esta salida

| Qué | Por qué | Qué haría falta |
| --- | --- | --- |
| La ventana `posterior` | 43 min y 21 mensajes: la copia termina el 12-20 13:44Z | Otra corrida sobre una copia posterior |
| La medición de `@architect` antes y después del 12-16 (acuses, relevos) | La parte T es por ventana, no por fecha; y la base no separa acuses (§3.2) | Los transcripts de cada agente (`turn-classify.py` o `activaciones.mjs`) |
| Tokens y equivalente de los 30 días | Sin uso guardado antes del 12-04 (47 % de los mensajes) | Nada: el período no tiene dato |
| Llamadas al modelo | La base no las guarda | Transcripts |
| Consumo real (tramo perdido, interrumpidos) | La base no lo tiene (7A·1 §1.2) | Transcripts |
| Cuota o límite de gasto de la suscripción | No se guarda | 7A·7 §6, pregunta abierta |
| Cortes por límite, por consulta | El patrón era otro | `note LIKE '%spend limit%'` en una próxima corrida |
| Mensajes de la persona por tarea | `task_id` NULL | — |
| Continuaciones falsas | Hace falta el transcript o el tablero | 7A·8 §2 |

## 8. Lo que no cambia ninguna conclusión

- `tok_reasoning` vale 0 en toda la base: la duda de 7A·7 §1.3 no importa hoy.
- Las filas de haiku son 151 mensajes en `30d` y ≈ $0 de equivalente.
- Los cancelados siguen en 0 desde la 6. Mensajes de agentes sin tarea: 2 en la 6, 1 en el piloto y 0 después (los de la
  persona van siempre sin tarea).
- El turno más largo de la 5.5 sigue siendo de 86 min (`@developer`, un aviso).
- Ningún mensaje `uncertain` quedó sin revisar.

**Scripts.** La agregación (sin datos) está en la biblioteca del proyecto (shared:1167: lee la salida de #1246 pegada en un archivo). Los números salen de los comentarios
de #1246 citados arriba.

— `@qa` (Shared Terminal)
