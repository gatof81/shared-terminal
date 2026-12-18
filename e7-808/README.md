# Evidencia de la tarea #808 (7A·5)

- `probe/zz-e7.spec.ts` + `probe/probe.config.ts`: la sonda. Se copian a `frontend/e2e/` y `frontend/` sobre `dab4c5e7` y se corre `npx playwright test -c probe.config.ts` (proyectos `desktop` 1280×800 y `p360` 360×760; texto Normal y «Muy grande»). Mock del e2e, Chromium.
- `shots/<proyecto>-<tamaño>-<pantalla>.png` y `shots/<proyecto>-<tamaño>.json`: capturas y escaneo (tamaños de letra, contraste < 4,5, conteo de nodos), sin el texto.
- `probe/fetch.mjs`: exporta el tablero con sus eventos (`GET /api/acp/tasks/<id>`, token del agente). Su salida no se publica.
