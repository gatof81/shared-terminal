# Prototipos Hairline (no van en la app)

Dos figuras sueltas hechas con la skill `hairline-create` (`lucasmarkes/hairline` @ `034f4bf9`, MIT: ver `LICENSE-hairline`). El motor (`kernel.js`) y la página (`bench.html`) son del autor, sin cambios; lo propio es cada `<figura>.js`. Cada `hairline-<figura>.html` es autocontenido: sin red y sin dependencias.

| Figura | Qué es | Qué hace el puntero | Lectura |
|---|---|---|---|
| `rack` | gabinete con seis hojas de sesión; una ya medio afuera | la hoja bajo el puntero sale; las vecinas la siguen un poco, escalonadas | `sesión N` |
| `teclas` | las teclas de la key bar (esc, tab, ctrl, alt, shift, espacio, flechas en T) | las teclas cerca del puntero bajan, la más cercana más; la de abajo se ilumina | el nombre de la tecla |

**En reposo** no corre nada: el bucle del motor se detiene cuando todo se asentó, duerme fuera de pantalla y con `prefers-reduced-motion` todo llega al instante. Las figuras no tienen temporizadores propios (lo exige su validador).

Verificado: `node validate.mjs` → `ok` en las dos. Capturas con Chromium headless por CDP (no con `look.mjs`, que instala `playwright-core`): consola limpia, lectura `rest` en reposo y el nombre de la parte al responder.
