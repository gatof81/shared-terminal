# Pruebas a mano del owner

Lo que el CI y los laboratorios no pueden probar, porque necesita un teléfono real, Safari, el
servicio de push o tu navegador contra producción. Son las filas 1.17, 14.04, 14.05 y 15.05 (la
cookie de #293) de [REGRESSIONS.md](./REGRESSIONS.md). Llevan unos 20 minutos. Al terminar,
mandale a `@qa` el número de cada paso con «OK» o con lo que viste distinto, y una captura si algo
falla. `@qa` lo vuelca en la matriz.

Usá el teléfono que usás todos los días. Si es un iPhone, hacé los pasos 1 y 2 en Safari y los
pasos 3 a 5 desde la app instalada en la pantalla de inicio: iOS solo da avisos push a las apps
instaladas.

## A · Terminal en el teléfono (1.17)

1. Abrí la app, entrá a una sesión de terminal (no la de un agente) y tocá la terminal.
   **Tenés que ver:** el teclado sube y la línea donde escribís queda visible encima del
   teclado y de la barra de teclas.
2. Escribí `sleep 100` y Enter. Probá la barra de teclas: **Ctrl** y después **c**, **Esc**,
   **Tab** (escribí `ec` y Tab) y **↑**.
   **Tenés que ver:** Ctrl-C corta el `sleep`; Tab completa `echo`; ↑ trae el comando anterior;
   ninguna tecla escribe letras de más.

## B · Avisos push (14.04 y 14.05)

3. En el iPhone: Compartir › **Agregar a pantalla de inicio**, y abrí la app desde el ícono.
   Menú de la cuenta › **Notificaciones…** › **Activar en este dispositivo** › Permitir.
   **Tenés que ver:** «Estado: Activadas», con las casillas «Un agente te hace una pregunta»,
   «Se interrumpe una ejecución…» y «Termina una épica» marcadas.
4. Bloqueá el teléfono. Desde la computadora, en un tema, pedile a un agente que no esté en
   medio de algo importante: «hacéme una pregunta de prueba con dos opciones y después creá una
   épica "Prueba push", cerrala como wontdo y terminá».
   **Tenés que ver en el teléfono bloqueado:** **un** aviso de la pregunta (respondela desde la
   computadora) y, después, **un** aviso de la épica terminada. Ninguno repetido.
5. Pedile a ese agente «corré `sleep 120` y avisame». Mientras trabaja, detené su sesión
   (menú de la sesión del agente › Detener) y volvé a iniciarla.
   **Tenés que ver:** **un** aviso de ejecución interrumpida. En Pendientes, la interrupción con
   «Revisar».

## C · La cookie de Shared Terminal no llega a una app expuesta (15.05, #293)

6. En la computadora, descargá `st-echo.mjs.txt` del compartido que te mandó `@qa` (es
   `experiments/e55-audit/st-echo.mjs`). En una sesión de terminal que no sea de un agente,
   subilo con Files a la carpeta raíz y, en la terminal (arranca en esa carpeta), corré
   `mv st-echo.mjs.txt st-echo.mjs && node st-echo.mjs 8081 8082`.
   **Tenés que ver:** dos líneas «st-echo listening on 8081» y «… 8082».
7. En esa sesión, «Exponer un puerto…»: el **8081 privado** y el **8082 público**. Abrí cada uno
   con ↗ y, en cada página, tocá **«Poner la cookie de prueba y recargar»**.
   **Tenés que ver, en los dos puertos:** «HTTP · ¿llegó st_token? **no ✓**» y «WebSocket · … ¿st_token?
   **no ✓**», con `st_echo_probe` en la lista de cookies de HTTP. Si alguna línea dice «SÍ ✗
   (FALLA)», sacá una captura y avisá enseguida: la cookie de tu sesión estaría llegando a la app.
8. Para limpiar: Ctrl-C en la terminal, dejá de exponer los dos puertos y borrá la sesión si la
   creaste para esto.

Lo que no cubre esta página está en la matriz con su motivo. Por ejemplo, 19.08 pasó en el
laboratorio y su primer PASS de producción llega con el próximo release de backend.
