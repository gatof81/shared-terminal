# bateria-2a — condición de salida del paso 2 (#1812)

El guion que corrió §10 de
[`escenarios-conversacionales.md`](../../../docs/design/etapa-8/revision/escenarios-conversacionales.md):
la persona, frase por frase, en tres laboratorios de `../lab.mjs` en paralelo (`PORT_BASE0`, `+30`, `+60`).

```bash
export BASE=/tmp/st-tmp/rev-mgr-qa-2a REF=<ref>          # temporales y el ref del backend y el runner
bash lab-all.sh 1 2 & bash lab-all.sh 2 2 & bash lab-all.sh 3 1 &   # mundo S y después mundo N; N4a/b/c por laboratorio
bash extra.sh 2                                            # P3 dos corridas más y las sondas con la credencial de Ada
node ../bateria.mjs nuevo=$BASE/S-L1.ndjson,$BASE/S-L2.ndjson,$BASE/S-L3.ndjson base=<línea base>   # medidas y P1/P4/P5/P6
node ../n4.mjs $BASE/N-L*.ndjson                           # cada corrida de N4: el turno previo (para validarla) y qué produjo
node means.mjs <archivos nuevos> <archivos base>           # consumo medio por escenario
```

- `up.sh` levanta un laboratorio desde `REF` con `../tap.mjs` delante del adaptador: `$LAB/tap.ndjson` registra el
  tamaño y el hash del prompt de sistema de cada sesión, y `lab.mjs protocheck` lo compara con el runner.
- `ws.sh` corre el mundo S (§6 S1–S12, S1′, P3) y `wn.sh` el mundo N (§8.4 N1–N8, N4a/b/c, S4′, S10′, S8 y el corte de P2).
- Después de cada frase, el guion contesta las tarjetas de los equipos como la persona, con «no sé» y una nota, salvo en S8.
  Cuenta como IM. Confirma el borrador después de un pedido explícito de ejecución y descarta los de N4.
- Si la copia del login vence en menos de 15 min, el guion espera a que el contenedor la renueve, la vuelve a copiar
  (`lab.mjs relogin`) y sigue.

**Limpieza:** `../../acp-claude-lab/lab-claude.sh down` por laboratorio, y borrar `$BASE`.
