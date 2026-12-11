# S5 (#273): costo en reposo y perfil del frontend con historial largo

Laboratorio local: el backend de `5a-isolation/local/lab.sh` (Docker simulado), datos sembrados y Chromium de Playwright. No hace falta Docker. Los puertos van dentro del rango del trabajo (`PORT_BASE`).

```bash
LAB=/tmp/e55perf-lab PORT_BASE=20400 ../5a-isolation/local/lab.sh build HEAD <backend/node_modules>
LAB=/tmp/e55perf-lab PORT_BASE=20400 ../5a-isolation/local/lab.sh reset
# Usuario, proyecto y 4 agentes por la API (register, POST /api/projects, POST /api/sessions con acpAgent);
# la cookie en /tmp/e55perf-lab/cj. Después:
node seed.mjs <projectId> 3000        # 6 temas, 3 épicas › 15 historias › 300 tareas + 100 bugs, ~3750 mensajes
(cd ../../frontend && VITE_API_URL=http://localhost:20410 npx vite --port 20420 --strictPort)
node profile.mjs <projectId> <tema largo> <otro tema>   # tiempos, nodos, listeners tras 15 vueltas, frames, reposo
node idle.mjs <projectId> <tema largo>                  # peticiones por minuto en reposo por vista y al reiniciar el backend
node fakegh.mjs                                         # GitHub simulado (ACP_GITHUB_API_URL=http://127.0.0.1:20430) para el lector de esperas
LAB=/tmp/e55perf-lab PORT_BASE=20400 ../5a-isolation/local/lab.sh down   # siempre, antes de borrar $LAB
```

`seed.mjs` escribe las fechas de los mensajes en ISO, igual que la app. Con el formato de SQLite (`YYYY-MM-DD HH:MM:SS`), `POST /conversations/:id/read` responde 400 y el perfil mide ruido.
