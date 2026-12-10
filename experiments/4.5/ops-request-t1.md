## OPS-REQUEST: línea base de 4.5 (T1, #841)

Solo lectura. Nada se detiene, se recrea ni se configura. La salida trae nombres de agentes, tiempos y conteos: ningún texto, título ni id de mensaje.

**1. Script sobre el último backup con `db.sqlite`** (manifest `version: 2`, posterior al corte a SQLite). Si el último nocturno es anterior al corte, esperar al próximo: no tomar la base viva ni copiarla.

```bash
git -C <checkout> fetch origin work/e45-qa && git -C <checkout> worktree add --detach /tmp/e45-qa <SHA>
IMG=$(docker inspect -f '{{.Image}}' <contenedor del backend>)
MAX=$(docker exec <contenedor del backend> printenv ACP_MAX_RUNNING || echo 6)   # 6 = el default del código
B=<WORKSPACE_ROOT>/.backups/<último>; mkdir -p ~/e45
docker run --rm --network none -v "$B:/b:ro" -v /tmp/e45-qa/experiments/4.5:/q:ro --entrypoint node "$IMG" \
  --disable-warning=ExperimentalWarning /q/baseline.mjs /b/db.sqlite --max-running "$MAX" --days 14 | tee ~/e45/baseline.md
```

Si `max_concurrency` de algún agente o `ACP_MAX_RUNNING` cambiaron dentro de los 14 días, decirlo con la fecha: el script usa los de hoy. Reportar `baseline.md` entero, el nombre del backup y su `createdAt`.

**2. Límites reales**

- `ACP_MAX_RUNNING` ($MAX) y `max_concurrency` por agente (columna «slots» de la salida).
- Por contenedor de agente ACP:

```bash
for c in <contenedores de agentes>; do
  docker inspect -f '{{.Name}} nanoCpus={{.HostConfig.NanoCpus}} mem={{.HostConfig.Memory}} pids={{.HostConfig.PidsLimit}}' $c
  docker exec $c sh -c 'cd /sys/fs/cgroup; echo peak $(cat memory.peak) cur $(cat memory.current) pids $(cat pids.current)/$(cat pids.peak); grep -E "^(max|oom|oom_kill) " memory.events; grep -E "nr_throttled|throttled_usec" cpu.stat'
done
nproc; free -m; uptime
```

- El contenedor de @qa pasó de 6 a 12 GiB mientras yo medía (2026-12-01, entre las 11:17 y las 11:55 UTC): confirmar si fue un cambio pedido. Con 6 GiB tuvo `memory.peak` 6144 MiB, 41.665 eventos `max` y 1 `oom_kill`.

**3. Memoria residente por adaptador, ocioso y trabajando.** 15 muestras, una por minuto, en horario de uso:

```bash
for i in $(seq 15); do for c in <contenedores de agentes>; do echo "== $(date -u +%FT%TZ) $c"
  docker top $c -eo pid,ppid,rss,etimes,cputimes,comm,args | cut -c1-140 | grep -E 'RSS|runner.mjs|claude-agent-acp|claude-agent-sdk'
done; docker stats --no-stream --format '{{.Name}} {{.CPUPerc}} {{.MemUsage}} {{.PIDs}}'; sleep 60; done > ~/e45/rss.txt
```

Adjuntar `rss.txt` (revisar antes que los argumentos cortados no traigan texto de prompts). Trabajando = su `cputimes` sube más de 3 s entre dos muestras; el resto, ocioso.

Limpieza: `git -C <checkout> worktree remove /tmp/e45-qa`.
