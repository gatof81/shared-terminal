# Etapa 5.5 — S1 (#269) y S13 (#306): laboratorio

Scripts de validación funcional contra un backend real (SQLite real, rutas reales,
runner real con el agente determinista `st-test-agent`) y un **Docker simulado**
(`../5a-faults/local/fakedock.mjs`: los "contenedores" son directorios y sus procesos
corren en este host). Los resultados están en `docs/REGRESSIONS.md` (columna
Evidencia) y en los comentarios de #1067.

```bash
cd experiments/5a-faults
LAB=/tmp/e55r PORT_BASE=20060 local/lab.sh build HEAD ../../backend/node_modules
# previews (area15*): el dispatcher real con un dominio de lab y el nombre del
# contenedor resuelto a este host
printf 'PORT_PROXY_BASE_DOMAIN=lab.test\nNODE_OPTIONS=--require=%s\n' \
  "$PWD/../e55-audit/lab/dnsshim.cjs" >> /tmp/e55r/env
LAB=/tmp/e55r PORT_BASE=20060 local/lab.sh reset
cd ../e55-audit
LABSH="env LAB=/tmp/e55r PORT_BASE=20060 $PWD/../5a-faults/local/lab.sh" node area1.mjs
node area12.mjs; node area12w.mjs; node area13.mjs
LABSH=… node area14.mjs; node area15.mjs; node area15w.mjs; node area16.mjs
node races.mjs [escenario…]           # S1: carreras, datos inválidos por API y por st
BE="$LABSH be" node reconnect.mjs     # navegador (Chromium); frontend en vite con
                                      # VITE_API_URL=http://localhost:20070, puerto 20080
```

Variables: `ST` (backend, 20070), `BASE` (frontend, 20080), `DB_PATH`, `WORKSPACE_ROOT`,
`DOCKER` (fakedock, 20063). `lab.sh fakedock-stop|fakedock-start` corta y repone el
daemon simulado (fila 1.04).

Límites del Docker simulado (filas que quedan BLOCKED): el pty no lleva el teclado ni
el resize a tmux, y los scripts que corren dentro del contenedor con rutas del
contenedor (git, disco del agente) ven las rutas del host. Para eso hace falta Docker
real (#351).

`pages-smoke.mjs` (S11 #349, bloque E; fila 19.11) no usa el laboratorio: abre la app **publicada**
sin login, en escritorio y en dos perfiles de teléfono, y comprueba la página, el formulario de
login, el `connect-src` del CSP, `/api/auth/status` desde el origen de Pages y la consola.
`URL` y `API` cambian el destino. Para atar la publicación a un commit, compará el `index-*.js` que
informa con el de `vite build` de ese commit y el mismo `VITE_API_URL`.

`stars.mjs` (cierre de la 5.5, #468; filas ★ 18.01, 6.15 y 3.01) usa el laboratorio de `5d-sim/local/lab.sh` y
el frontend **de producción** de origen cruzado, como Pages → Tunnel. El `VITE_API_URL` va en el build y
también en el preview, porque el preview sirve la CSP:

```bash
cd experiments/5d-sim && LAB=/tmp/e55c PORT_BASE=20000 local/lab.sh build HEAD ../../backend/node_modules
LAB=/tmp/e55c PORT_BASE=20000 local/lab.sh reset
cd ../../frontend && VITE_API_URL=http://localhost:20010 npx vite build --outDir /tmp/e55c/fe-dist
VITE_API_URL=http://localhost:20010 npx vite preview --outDir /tmp/e55c/fe-dist --port 20020 --strictPort &
cd ../experiments/e55-audit && ST=http://127.0.0.1:20010 BASE=http://localhost:20020 \
  DB_PATH=/tmp/e55c/db/n.sqlite LAB=/tmp/e55c BE="env LAB=/tmp/e55c PORT_BASE=20000 $PWD/../5d-sim/local/lab.sh be" \
  node stars.mjs [L] [R] [B]
```

`st-echo.mjs` es el servidor de eco del paso C de `docs/MANUAL-CHECKS.md`, para la cookie de #293. Muestra
solo los nombres de las cookies que le llegan, por HTTP y por WebSocket.
