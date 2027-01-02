# Línea 4 · Ciclo de deploy: qué necesita una pausa de verdad y qué puede ir antes, después o en paralelo

Propuesta para la persona (tarea #1843, historia #1834, épica #1830). Solo investigación y planificación:
nada de esto está implementado ni instalado. Kit y código leídos en `main` `475e94d` (2027-01-02).

**Marcas.** Cada afirmación lleva una:

- **[medido]**: sale de los registros de R52, R53 y R54 que leyó @ops. Informe compartido L4 (2408) y R·1
  (2264), fuera del repo porque traen datos del host. Acá solo van duraciones.
- **[código]**: comprobado por mí en el archivo y línea citados, o en la evidencia de la línea 2
  (`linea2-mapa-y-acoplamientos.md`, «L2 §n») o de la línea 3 (`linea3-estado-y-reinicio.md`, «L3 §n»).
- **[inferido]**: se deduce de lo anterior; nadie lo probó.
- **[estimado]**: un número que no se midió.
- **[sin verificar]**.

Rutas: `01` = `ops/kit/bin/01-preflight.sh`, `04` = `ops/kit/bin/04-deploy.sh`, `common.sh` =
`ops/kit/lib/common.sh`.

## Resumen en una pantalla

- **Los agentes ya se detienen segundos, no horas.** En las tres releases no pudieron tomar trabajo nuevo
  21–23 s y el backend no contestó 3,4–3,9 s [medido]. El objetivo «indisponibilidad del Core de segundos»
  ya se cumple.
- **Las horas son copiar y probar datos con los agentes trabajando:** backup ~43 min, copia al NAS ~55 min,
  prueba de restauración ~20 min, y antes el laboratorio ~70 min [medido].
- **Lo que frena a los equipos no es el reinicio. Es el procedimiento alrededor:**
  1. El texto vigente de la ventana pide no despachar trabajo nuevo desde el inicio hasta el final de la
     cadena: más de 2 h [código, `ops/README.md:72-77`].
  2. El preflight se niega si alguien trabaja: 1 h 58 min de espera en R52 [medido].
  3. Entre el preflight y el deploy (~2 h 25 min en R54 [medido]) nadie puede crear ni parar una sesión ni
     abrir Claude en un panel: el deploy se niega [código, `04:106-107`].
  4. Rehacer: un pedido entero repetido en R52 (~1 h 40 min de host) y 5 h 30 min hasta re-proponer en R53
     [medido].
  5. La persona tiene que estar dos veces, separadas por ~1 h 40 min: el OK y la confirmación del backup.
- **Recomendación: no reestructurar nada para esta línea.** Tres cambios chicos del kit y uno del
  procedimiento sacan los frenos 1 a 3. Uno de ellos (la foto de sesiones en el deploy) cambia un detalle
  de la recuperación y por eso va con una condición y una decisión tuya (§3, B2). El release seguiría
  durando ~1 h 55 min [estimado], pero sin que nadie tenga que parar más que esos ~21 s.
- **Bajar de ahí exige acelerar el backup** (medir primero dónde se van los 43 min) **o aceptar una garantía
  menor** (desplegar antes de que la copia externa esté probada). Lo segundo no lo recomiendo.
- **No hace falta para esto:** imágenes preconstruidas, snapshots del sistema de archivos, ni separar
  componentes. Lo que sí conecta con las líneas 2 y 3: que un turno en curso sobreviva al reinicio sin
  errores, que es lo que permitiría dejar de esperar a los agentes del todo.

## 1. Línea base (R52, R53, R54)

Las tres migran. Todo [medido] salvo lo que diga otra cosa.

| Renglón | R52 | R53 | R54 |
|---|---|---|---|
| 1. Preparación: laboratorio | ~70 min | ~72 min | ~75 min |
| 1. Preparación: proponer y preflight | 5 s (+ espera) | 24 s | < 40 s |
| 2. Espera de agentes (preflight ocupado) | **1 h 58 min** | 0 | 0 |
| 3. Build del deploy (desde caché) | ~8 s | ~8 s | 8,4 s |
| 4. Backup | 43 min | 42,7 min | 45,3 min |
| 5. Copia al NAS, con bajada y restauración | 55,5 min | 54,1 min | 56,0 min |
| 6. Migración en producción | 8 ms | 14 ms | 0,54 s |
| 6. Migración de prueba (con restauración y build) | 20,2 min | 18,7 min | ~20 min |
| 7. Reinicio | 3,4 s | 3,4 s | 3,9 s |
| 8. Verificaciones después del deploy | ≤ 14 min | < 41 s (la aceptación no corrió) | ~14 min |
| 9. Backend sin contestar | **3,4 s** | **3,4 s** | **3,9 s** |
| 10. Agentes sin poder tomar trabajo | **23 s** | **21 s** | **21 s** |

- **Del OK de la persona al final:** ~2 h 15 min, 2 h 8 min y 2 h 35 min. De eso, ~1 h 40 min son backup y
  copia al NAS.
- **Prueba de vuelta atrás (03):** ≤ 63–75 s.
- **Los builds completos** (laboratorio, prueba de restauración) no tienen hora por subpaso [sin verificar].
- **En ninguna hubo que esperar turnos bajo la pausa:** no había mensajes en curso salvo el del operador.

### «El release dura horas» y «los agentes están detenidos segundos» son cosas distintas

- **Detenidos de verdad:** solo dentro del paso 04, desde que ordena la pausa de tomas hasta que el backend
  nuevo escucha. Son 21–23 s; los turnos que ya corrían siguen [medido; código, `common.sh:880-884`].
- **De esos ~21 s, ~4 s son el reinicio.** El resto es checkout, build desde caché y comprobaciones de la
  imagen, que corren con la pausa ya puesta [medido; código, `04:114-185`].
- **Todo lo demás corre con los agentes trabajando** [medido].

### Qué condiciona a los equipos sin detenerlos

- **El aviso de ventana.** El procedimiento dice: antes de proponer, aviso a todos los agentes y «no new
  work is dispatched from that time until the chain ends» [código, `ops/README.md:72-77`]. Es un freno de
  más de 2 h puesto por texto, no por el kit. El texto entró con el PR #1579; si en R52–R54 se mandó un
  aviso así, no consta [sin verificar].
- **El preflight ocupado.** 01 se niega con un mensaje en curso, un `uncertain` sin revisar, un exec en una
  sesión, un backup, una sesión recién creada o una recreación sin resolver [código, `common.sh:766-787`,
  `01:216-226`]. En R52 el release esperó 1 h 58 min [medido].
- **La foto entre 01 y 04.** 01 guarda el estado de los contenedores de sesión, los procesos principales de
  Claude, los paneles, los runners y los agentes [código, `01:182-214`]. 04 se niega si cambió un contenedor
  o un proceso principal [código, `04:106-107`, `:184`], y 05 compara contra esa misma foto, incluida la
  cantidad de sesiones y la lista de agentes [código, `ops/kit/bin/05-verify.sh:63-74`, `:120-127`].
  - En R54 pasaron ~2 h 25 min entre una y otro [medido].
  - Una negativa de 04 por esto es un FAIL (`stop` sale con 1) y st-ops cierra el pedido como fallido
    [código, `04:106-107`, `ops/lib/checks.sh:56-59`, `common.sh:26`, `ops/st-ops/lib/st-ops-lib.sh:465`].
    Rehacerlo es proponer de nuevo: preflight, backup, copia al NAS y prueba de restauración, ~2 h de host
    como en R54 [medido].
- **Los rehechos.** R52: un laboratorio descartado, un pedido cancelado tras la prueba de restauración (~1 h
  40 min de host repetidos). R53: un pedido cerrado por datos incompletos y 5 h 30 min hasta re-proponer; la
  aceptación no corrió. R54: nada [medido].
- **La persona y el operador.** El OK inicial (25 min de espera en R53) y, en un release que migra, la
  confirmación de que el backup fue revisado antes del deploy [código, `docs/DEPLOYMENT.md:262-266`]. En R53
  esa segunda espera fue de 9,4 min, junto con la decisión de la vuelta automática; en R54 hubo ~18 min de
  espera de @qa y la persona, sin desglose [medido]. Entre los dos toques pasa ~1 h 40 min.

## 2. Operación por operación

«Corrección» = sin la pausa se rompe algo. «Procedimiento» = lo pide el kit o el texto, y podría ser de otro
modo. La separación es la de L2 §3.

**Pausa de verdad (corrección)**

- **Reinicio del backend (3,4–3,9 s).** Un solo proceso escribe la base y no pueden convivir el viejo y el
  nuevo [código, L2 §3 «Un solo escritor»].
- **Migración (8 ms – 0,54 s).** Corre en el arranque del proceso nuevo, sin atomicidad entre sentencias
  [código, L2 §3]. No se puede sacar del reinicio sin cambiar cómo se migra.
- **Que nadie tome un mensaje justo antes del corte.** Es la pausa de tomas; lo pendiente lo toma el backend
  nuevo [código, `common.sh:880-896`].
- **Bootstrap de una sesión a medio hacer.** El apagado lo aborta y deja la sesión rota [código, L2 §3].
- **Un backup en curso.** Corre dentro del contenedor que se reinicia [código, L2 §3].

**Pausa solo por procedimiento**

- **Esperar a que termine todo turno en curso** (en 01 y en 04, con drenaje de hasta `CLAIM_DRAIN_SECONDS`).
  - Lo que de verdad se rompe si el backend reinicia a mitad de un turno es acotado: el turno sigue, el
    resultado se reintenta sin límite, y lo único que falla es cada comando `st` que el agente corra en esos
    ~4 s, porque `st` no reintenta [código, L3 §2 «Turno en curso», L3 §3].
  - Se espera por cualquier mensaje de cualquier agente, no por los que el cambio afecta [código, L2 §3].
- **Build, inspección de la imagen y puerta de pins bajo la pausa.** Son ~17 de los ~21 s. Nada de eso
  necesita que los agentes estén quietos [inferido: ninguno escribe en producción; `04:140-180`].
- **La foto tomada en 01.** Lo que la foto protege es que *el deploy* no toque sesiones; para eso alcanza
  con tomarla al empezar 04 [inferido].
- **El aviso de ventana desde el inicio.**

**Puede ir antes (con los agentes trabajando)**

- Laboratorio: ya va antes del OK.
- Backup, copia al NAS, prueba de restauración y prueba de vuelta atrás: ya van antes del deploy.
- Build e inspección de la imagen del deploy: hoy van bajo la pausa; podrían ir antes de ordenarla. Si
  después la puerta se niega, 04 ya sabe dejar todo como estaba [código, `04:50-85`].

**Puede ir en paralelo**

- Copia al NAS y prueba de restauración. Ya estudiado en #1728 y ya en `main` (PR #1579): ningún lock lo
  impedía, el problema era el disco, y la prueba de restauración ahora reserva lo que a la copia le falta
  escribir [código, `ops/kit/bin/restore-test.sh:8-9`]. **No está instalado ni medido:** espera el cierre de
  R54 y el próximo release (#1796).

**Puede ir después**

- Verificación y aceptación (05, 06): ya van después, sin pausa.
- La bajada desde el NAS y la restauración de prueba de un workspace (~33 de los ~56 min de 02b en R54
  [medido]) *podrían* ir después del deploy, pero eso cambia una garantía. Ver §3, grupo D.

## 3. Mejoras sin reestructurar

Ordenadas por lo que destraban y por riesgo. El grupo A no toca la recuperación; del grupo B, solo B2, y
dice cómo.

### Grupo A · Ya decidido o ya en `main`

- **A1. Copia al NAS y prueba de restauración en paralelo** (#1728, PR #1579).
  - Gana ~20 min de ventana: lo que dura la prueba de restauración, que deja de sumarse [estimado; los dos
    leen el mismo disco, puede ser menos].
  - Hoy en R54: del fin del backup al inicio de 03 pasaron 61,5 min (cierre de 02 5,5 + copia al NAS 56,0),
    y la prueba de restauración corrió después, ~20 min [medido].
  - Riesgo: bajo. Falta instalar el kit y medir (#1796).
- **A2. Compresión más rápida del backup** (#1730, PR #1574, en producción desde R54).
  - El backup nocturno bajó 15 % con la copia incluida [medido, por @qa]. El backup de R54 todavía lo hizo
    el backend anterior, así que el primer paso 02 con el cambio es el del próximo release [inferido].
- **A3. Datos del release comprobados al proponer** (#1742, hecho).
  - Evita el tipo de rehecho de R53 (un pedido cerrado, 5 h 30 min).
- **Sigue vigente de #1729: no reutilizar la imagen por id.** El build del deploy sale de caché en ~8 s
  [medido]; no hay nada que ganar.

### Grupo B · Cambios chicos que sacan los frenos (recomendado)

- **B1. El aviso de ventana no congela el trabajo.** Cambiar el texto: los agentes siguen trabajando toda la
  cadena; la pausa de ~21 s la pone el kit sola. El aviso queda como información («va a haber un corte de
  segundos cerca de tal hora»).
  - Gana: más de 2 h de equipos frenados por release, desde la próxima.
  - Riesgo: ninguno sobre los datos. Con agentes trabajando es más probable que 04 tenga que esperar turnos
    (ver B3).
  - Cambia: un párrafo de `ops/README.md` **y las instrucciones del operador**, que escribió la persona y
    no están en el repo: según @ops, dicen que durante un preflight o un deploy no le pide trabajo a otro
    agente [dicho por @ops; no las leí]. Cambiarlas es cosa de la persona (decisión 1).
- **B2. Tomar la foto al empezar 04, no en 01.** Mover el bloque de fotos (`01:182-214`) al principio de 04,
  antes de ordenar la pausa. 03 (la prueba de vuelta atrás) hoy comprueba contra la foto de 01 que su ensayo
  no tocó ninguna sesión [código, `ops/kit/bin/03-rollback-proof.sh:70-71`]; pasaría a tomar su propia foto
  antes y después, como ya hace `rollback.sh` [código, `ops/kit/bin/rollback.sh:116-137`].
  - Gana: desaparece la ventana de ~2 h 25 min en la que crear una sesión o abrir Claude en un panel tumba
    el release. No acorta el release.
  - Qué se conserva: la prueba de que el deploy no tocó ninguna sesión, proceso, panel ni runner (05 compara
    igual, contra una foto de segundos antes del reinicio en lugar de horas).
  - **Qué pierde la recuperación** (hallazgo de @ops en la revisión). Hoy la foto de 01 y la negativa de 04
    garantizan que las sesiones que hay al reiniciar son las mismas que entraron al backup, porque 02 corre
    después de 01. Con la foto en 04, una sesión creada entre el backup y el deploy (~1 h 40 min) existe en
    producción y no en el backup previo. Si hubiera que restaurar ese backup, esa sesión se pierde entera,
    fila y estado, no solo lo escrito desde el backup [inferido]. Qué pasa con su carpeta en disco al
    restaurar no lo verifiqué [sin verificar].
    - Cuándo importa: solo si se restaura el backup previo, que es el camino de una migración destructiva o
      incompatible; la vuelta atrás normal es solo de código y no restaura nada
      [código, `docs/DEPLOYMENT.md:295-300`].
    - Salida barata (propuesta por @ops): 04 lista, como información, las sesiones que no están en el
      manifiesto del backup, y `ROLLBACK.md` dice qué pasa con ellas si se restaura.
  - También se pierde el aviso de que algo cambió entre el preflight y el deploy. Eso no lo causa el deploy.
  - Riesgo: medio-bajo. Toca 04, el único paso que cambia producción; va con tests del kit.
  - **Recomendación: B2 condicionada a esa salida**, no sola. Es decisión de la persona (decisión 3).
- **B3. El preflight informa; no frena por lo que 04 vuelve a comprobar.** 01 lista mensajes en curso, execs
  y sesiones recientes sin negarse. Sigue negándose por lo que afecta al paso siguiente: un backup en curso
  o la ventana del nocturno, y una recreación sin resolver.
  - Por qué es seguro: 04 repite la puerta entera bajo la pausa, dos veces, y si no está limpia no cambia
    nada [código, `04:114-115`, `:185`, `common.sh:904-918`].
  - Gana: la espera tipo R52 (1 h 58 min) antes de empezar.
  - Costo, sin suavizar: la espera se muda a 04. Bajo la pausa, los agentes no toman trabajo nuevo mientras
    terminan los turnos en curso, hasta `CLAIM_DRAIN_SECONDS` (600 en el ejemplo del repo; el valor del host
    no lo verifiqué). Si no terminan, 04 da ocupado; eso no cierra el pedido, el paso vuelve a «no corrido»
    [código, `ops/st-ops/lib/st-ops-lib.sh:416-436`].
  - **Peor caso real, con el procedimiento del operador** (repite el paso a los 5 min, tope de 3 por paso):
    tres intentos de hasta 10 min de pausa cada uno, o sea **~30 min de agentes sin tomar trabajo nuevo
    repartidos en ~45 min**. Después el release queda parado, con el backup y la copia externa ya hechos,
    esperando [dicho por @ops, de su procedimiento; la cuenta es con el 600 del ejemplo].
  - **Parte de B3: un drenaje más corto en 04, de 120 a 180 s.** Con 180 s el peor caso baja a ~9 min de
    pausa repartidos en ~20 min [estimado]. El costo es que 04 dé ocupado más seguido con turnos largos. El
    valor vive en la configuración del host, así que lo fija la persona.
  - Riesgo: bajo para los datos; medio para la previsibilidad hasta tener C1.
- **B4. Build e inspección de la imagen antes de ordenar la pausa.**
  - Gana: la pausa baja de ~21 s a ~5–8 s [estimado].
  - Riesgo: medio-bajo, por reordenar 04. **No la recomiendo sola:** 15 s por release no pagan tocar 04. Sí
    junto con B2, que ya lo toca.

### Grupo C · Un paso más, con laboratorio antes

- **C1. Que un turno en curso sobreviva al reinicio sin errores, y dejar de esperar turnos.**
  - Es el «drenaje selectivo» llevado a su forma mínima: no esperar ningún turno; esperar solo lo que el
    reinicio rompe de verdad (bootstrap, backup, exec de la API, recreación).
  - Qué falta: que `st` reintente unos segundos cuando el backend no contesta. Hoy los envíos ya son
    idempotentes por `clientId`; los demás comandos no está verificado [código y sin verificar, L3 §5].
    Además el alta de una pregunta puede duplicarse si se corta la respuesta [inferido, L3 §5].
  - Gana: nunca más un release esperando a los agentes, ni en 01 ni en 04.
  - Riesgo: medio. Cambia una suposición de corrección. Ningún test recorre hoy «resultado de un turno
    contra un backend nuevo» [código, L3 §2]. Es el mismo trabajo que pide la línea 3; se decide ahí.
- **C2. Acelerar el backup sin cambiar su formato.**
  - Primero medir dónde se van los 43 min: empaquetado, compresión o la verificación posterior. La
    investigación anterior avisó que no está confirmado que el cuello sea la compresión (propuesta de #1730).
    El ritmo fue igual en las tres releases, lo que sugiere un límite de un solo proceso [inferido].
  - Después, una de dos: empaquetar varios workspaces a la vez (sin dependencias nuevas), o compresión en
    paralelo (dependencia nueva en la imagen: decisión de la persona).
  - Gana: de 43 min a quizá 15–25 [estimado, depende del host; sin medir]. Un backup más chico o más rápido
    no acorta la copia al NAS.
  - Riesgo: bajo si el formato y la restauración no cambian.
- **C3. Por qué restaurar un solo workspace desde el NAS lleva ~20 min** (más que copiar todo, 12 min
  [medido]). En R54 el workspace restaurado era una parte chica del total, del orden de una trigésima, y
  aun así tardó 20,5 min [medido, registro de 02b leído por @ops]. Por proporción, el tiempo no viene de ese
  workspace: apunta a que se recorre el backup entero [inferido]. Solo investigación; si hay trabajo
  repetido, son hasta ~15 min de la copia al NAS [estimado].
- **C4. Reglas de compatibilidad de migraciones** (código viejo sobre esquema nuevo):
  1. Solo agregar: tablas, columnas con valor por defecto o que admiten nulo, índices.
  2. Ningún trigger, restricción ni `NOT NULL` nuevo que rechace lo que escribe la imagen anterior.
  3. Quitar o renombrar va un release después de que el código deja de usarlo.
  4. Reescribir datos existentes se declara (ya existe: `changes`).
  - No gana minutos. Es lo que hace que volver atrás sea «solo el código», sin restaurar. En R34 no se
    cumplió y hubo que restaurar el backup [código, `docs/DEPLOYMENT.md:301-307`].
  - Hueco actual: la evidencia para la vuelta automática prueba que la imagen anterior *arranca* sobre el
    esquema nuevo (`/health`), no que *escribe* [código, `ops/kit/bin/restore-test.sh:19-23`]. El caso R34
    era de escritura.
  - Riesgo: ninguno; es una regla de revisión y un texto.

### Grupo D · Cambian una garantía: no recomendados

- **D1. Copia al NAS asíncrona (desplegar antes de que termine).**
  - Qué se pierde, sin suavizar: hoy 04 se niega si el backup de este release no está copiado, idéntico,
    bajado y restaurado desde el NAS [código, `04:95-98`]. Con la copia asíncrona, durante ~55 min después
    del deploy **la única copia de los datos previos al deploy está en el mismo disco que producción**. Si
    en ese rato la migración resulta mala y además se pierde el host, el punto de vuelta es el último backup
    nocturno: hasta un día de trabajo.
  - Variante intermedia: esperar la copia y la suma de control del NAS (~23 min [medido en R54: 6,0 + 12,2
    + 4,7]) y dejar para después la bajada y la restauración (~33 min). Se conserva «hay una copia idéntica
    afuera»; se pierde «probé que se puede bajar y restaurar» antes de cambiar producción. Esa prueba existe
    porque una extracción sola dejó pasar durante semanas backups que la restauración rechazaba
    [código, `ops/kit/bin/02b-offhost.sh:110-113`].
  - Gana: 33–55 min de ventana. No gana nada para los equipos si B1–B3 están hechos.
- **D2. Backup previo solo de la base, apoyado en el nocturno para los workspaces.**
  - La migración solo toca la base; los workspaces son casi todo el tiempo de backup y de copia [medido].
  - Qué se pierde: si el backend nuevo dañara workspaces, el punto de vuelta pasa de «un par de horas antes
    del deploy» a «el último nocturno». Y la restauración parcial es un camino nuevo en el código más
    delicado.
  - Gana: el release bajaría a decenas de minutos [estimado].
- **D3. Backups incrementales.** Mismo beneficio que D2 sin perder el punto de vuelta, pero con una cadena
  de restauración nueva (base + incrementos) que hay que probar tanto como la actual. Quedó fuera de alcance
  en #1730 y sigue sin estudiar [sin verificar]. No es una mejora rápida.
- **D4. Snapshots del sistema de archivos.** Darían una copia consistente en segundos, pero dependen del
  almacenamiento del host (fuera del repo, sin verificar), son infraestructura nueva y no reemplazan la copia
  externa. Fuera de lo autorizado.

### No aplican a esta línea

- **Imagen preconstruida fuera del host.** Ganaría como mucho los ~8 s del build bajo la pausa, que B4
  resuelve sin registro de imágenes ni una fuente de confianza nueva. Hoy el kit prueba que la imagen es el
  build limpio del objetivo antes de reiniciar [código, `04:157-167`].
- **Rollback por componente.** Hoy ya vuelven por separado el frontend, la imagen de sesión, el adaptador y
  el kit [código, L2 §4]. El backend vuelve entero, con el runtime ACP adentro, porque viaja en su imagen
  [código, L2 §2]. Separarlo es de la línea 2. No hubo ningún rollback en R52–R54, así que su duración no
  está medida [sin verificar].

## 4. Qué no tocar

Garantías de recuperación actuales y qué mejora las pondría en riesgo:

1. **Backup completo de este release, hecho por el backend que corre y verificado contra su manifiesto.**
   En riesgo con D2 y D3.
2. **Ese backup copiado al NAS, idéntico, bajado y restaurado de verdad antes de cambiar producción**
   [código, `04:95-98`]. En riesgo con D1.
3. **En un release que migra: la migración probada dos veces sobre las filas reales y la imagen anterior
   arrancando sobre el esquema nuevo, impuesto por el host** [código,
   `ops/st-ops/lib/st-ops-lib.sh:2426-2432`]. A1 la corre en paralelo, no la quita.
4. **La imagen que corre, protegida con su etiqueta de vuelta atrás y el camino probado por release** (03).
   Nada la toca.
5. **La imagen nueva es el build limpio del objetivo, comprobado antes del reinicio** [código, `04:157-167`].
   B4 cambia *cuándo* respecto de la pausa, no *si*: sigue antes del reinicio.
6. **Nada cambia si la puerta no está limpia, y 04 deja todo como estaba si se niega** [código, `04:50-85`].
   B3 y C1 cambian qué mira la puerta: por eso C1 pide laboratorio.
7. **El deploy no toca sesiones, procesos de Claude, paneles ni runners, probado antes y después.** B2 lo
   conserva con una foto más cercana al reinicio.
   - **Y, de la misma foto: las sesiones que hay al reiniciar son las que entraron al backup.** B2 la
     debilita: una sesión creada entre el backup y el deploy no estaría en el backup previo y se perdería
     entera si hubiera que restaurarlo [inferido]. Por eso B2 va solo con el listado en 04 y el texto en
     `ROLLBACK.md`, y con decisión de la persona.
8. **La vuelta atrás nunca es automática salvo con evidencia y un OK propio de la persona.** Nada la toca.
9. **El laboratorio antes del OK.** Nada lo toca: cuesta ~70 min de host y operador, no frena a nadie.

Un límite de hoy que conviene conocer, no una propuesta: el backup se toma ~1 h 40 min o más antes del
deploy y con los agentes trabajando. Restaurarlo pierde lo escrito desde entonces, y un workspace que cambió
mientras se empaquetaba queda anotado en el manifiesto, no congelado [código, `backend/src/backup.ts:244-251`;
inferido].

## 5. Objetivo realista

Para un release que migra y sale limpio. Lo de hoy es [medido]; el resto, [estimado].

| Con | Del OK al final | Equipos frenados | Toques de la persona |
|---|---|---|---|
| Hoy (R53, R54) | 2 h 8 – 2 h 35 | 21 s de pausa, ~2 h 25 sin poder crear sesiones, y toda la cadena si se aplica el aviso de ventana | 2, separados ~1 h 40 |
| + grupo A | ~1 h 50 – 1 h 55 | igual | 2, separados ~1 h 20 |
| + grupo B | ~1 h 50 – 1 h 55 | ~21 s (5–8 s con B4); con turnos largos, hasta ~9 min de pausa en ~20 min con drenaje de 180 s (~30 en ~45 con 600 s) | 2 |
| + C1 | igual | ~5–8 s, siempre | 2 |
| + C2 y C3 | ~1 h 10 – 1 h 30 | igual | 2, separados ~45–60 min |
| + D1 (no recomendado) | ~35–60 min | igual | 2 |

- El laboratorio (~70 min) va aparte y antes; no cambia.
- La atención de la persona son dos mensajes de una línea, más el cierre cuando ya no quiera volver atrás.
  Unificarlos es la decisión 5.
- Lo que más tiempo costó en R52 y R53 fueron los rehechos; A3 y B2 sacan dos de sus causas.

## 6. Validación y orden de adopción

**Cómo se valida cada cosa (solo diseño)**

- **Cambios del kit (B2, B3, B4):** tests del kit (`ops/kit/tests`) para cada negativa nueva y cada una que
  se mueve. El laboratorio solo corre el kit instalado, así que la prueba real es el primer release con el
  kit nuevo, medido con los mismos registros que la línea base (`04-deploy.out`, `deploy-started.txt`,
  `app-after.log`).
  - Un grupo de cambios por release, para saber a cuál atribuir una diferencia.
  - Criterios: la pausa dura lo esperado; crear una sesión durante el backup no tumba el release; 05 pasa
    sin excepciones nuevas.
- **C1 (reinicio a mitad de un turno):** en el laboratorio paralelo de @qa (diseño del PR #1605), con el
  agente de prueba: reiniciar el backend N veces con un turno en curso que usa `st`.
  - Criterios: ningún mensaje `uncertain`, ningún envío ni pregunta duplicados, el resultado entregado una
    vez.
- **C2 (backup):** antes de tocar nada, horas por fase del backup leídas de los registros que ya existen. Si
  se cambia algo: el mismo backup restaurado con la imagen actual y con la anterior, y comparación de tiempo
  y tamaño.
- **C4:** una revisión de las migraciones v60–v68 contra las cuatro reglas, para ver si alguna las habría
  incumplido.

**Orden**

1. Cerrar R54, instalar el kit con A1 y medir en el próximo release (ya es #1796).
2. B1: el texto de la ventana. Sin código.
3. B2 + B4 juntos, y B3, en un solo cambio del kit; medir en el release siguiente.
4. C4: las reglas, como documentación.
5. C2 y C3: medir primero; decidir con el número.
6. C1: con la línea 3.
7. Grupo D: solo si después de todo lo anterior la duración sigue siendo un problema, y con una decisión
   expresa.

## Decisiones para la persona

Cada una se contesta con una línea.

1. **¿Los agentes siguen trabajando durante todo el release, con solo el corte de segundos?** (B1)
   Recomiendo **sí**. Implica que vos cambies las instrucciones del operador, que hoy le piden no encargar
   trabajo durante un preflight o un deploy; el texto del repo lo cambiamos nosotros.
2. **¿Apruebo el cambio del kit B2 + B3 + B4** (foto en 04, preflight que informa, build antes de la pausa)
   **para implementar?** Recomiendo **sí**, en un solo cambio y medido en el release siguiente, con las
   condiciones de las decisiones 3 y 4.
3. **¿Aceptás que una sesión creada entre el backup y el deploy no esté en el backup previo, y se pierda
   entera si hubiera que restaurarlo?** Es el costo de B2. Recomiendo **sí, con la condición** de que el
   deploy liste esas sesiones y la guía de vuelta atrás diga qué pasa con ellas. Si no, B2 no se hace y
   sigue la regla de hoy: no crear ni parar sesiones entre el preflight y el deploy.
4. **¿Aceptás que, hasta tener C1, los turnos largos puedan dejar a los agentes sin tomar trabajo nuevo
   hasta ~30 min repartidos en ~45 min, y el release parado con el backup ya hecho?** Es el peor caso de B3
   con la espera de hoy (600 s por intento, tres intentos). Recomiendo **sí, bajando la espera a 180 s**:
   el peor caso queda en ~9 min repartidos en ~20. La alternativa es seguir esperando antes de empezar,
   como en R52.
5. **¿Mantenemos tu confirmación del backup antes del deploy en los releases que migran?** Recomiendo
   **sí, mantenerla**: es el único control humano sobre el backup y cuesta un mensaje, no tiempo de los
   equipos.
6. **¿Se puede desplegar antes de que la copia externa esté bajada y restaurada?** (D1) Recomiendo **no**.
7. **¿Investigamos el backup (C2, C3) con mediciones de solo lectura antes de proponer un cambio?**
   Recomiendo **sí**. Una dependencia nueva para comprimir en paralelo sería otra decisión, con el número en
   la mano.
8. **¿Adoptamos las cuatro reglas de migraciones como regla de revisión?** (C4) Recomiendo **sí**.
9. **¿Qué es para vos «equipos frenados»: no poder despachar, no poder crear sesiones, o tener que estar
   vos disponible?** Si es lo tercero, la prioridad cambia de B a la decisión 5.
