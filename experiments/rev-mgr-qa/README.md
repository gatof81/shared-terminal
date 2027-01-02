# rev-mgr-qa — escenarios conversacionales del Manager (#1802)

Los doce escenarios de la revisión del Manager, con el informe en
[`escenarios-conversacionales.md`](../../docs/design/etapa-8/revision/escenarios-conversacionales.md).

El laboratorio es el de [`../acp-claude-lab`](../acp-claude-lab/README.md): backend real de un ref,
Docker simulado y el adaptador real `claude-acp-0.108.0`. Tiene tres agentes reales:

- **Ada:** el Manager, Opus 5.5 con esfuerzo alto.
- **@arq-a:** el equipo de «Tienda online», Sonnet 5.5 medio.
- **@arq-b:** el equipo de «Depósito», Sonnet 5.5 medio.

Datos ficticios. La persona se maneja a mano, una frase por vez.

```bash
export LAB=/tmp/st-tmp/rev-mgr-qa/lab PORT_BASE=20000 RT=/tmp/st-tmp/rev-mgr-qa/rt
bash ../acp-claude-lab/lab-claude.sh up <ref> 0.108.0
mkdir -p $LAB/home/.claude && (umask 077; cp ~/.claude/.credentials.json $LAB/home/.claude/)   # la copia del login
eval "export $(bash ../5d-sim/local/lab.sh env)"
node --no-warnings lab.mjs setup                          # PROFILE=PC (§4) o PROFILE=AR6 (§7.2)
node --no-warnings lab.mjs say S2 m "Preguntale a la gente de la tienda qué alternativas tenemos para …"
node --no-warnings lab.mjs proj S8 B "…"                 # la persona escribe en el proyecto: cuenta como IM
node --no-warnings lab.mjs answer S8 <pregunta> "<opción>"  # la persona contesta la tarjeta en el proyecto: IM
node --no-warnings lab.mjs restart S10                    # detiene y arranca la sesión de Ada
node --no-warnings lab.mjs age 1                          # S11: corre todas las fechas de la base 1 día atrás
node --no-warnings lab.mjs resetContext                   # «Reiniciar contexto» de Ada, por la ruta de la persona
node --no-warnings lab.mjs decir ctl|W|W0                 # §7.4: parchea «Decir» en las copias del runner del lab y reinicia a Ada
node --no-warnings lab.mjs extra                          # §8: tres proyectos más (equipos Haiku 5.5), los cinco autorizados
node --no-warnings lab.mjs protocol hoy|prop|2a           # §8/§9: el protocolo de hoy, el propuesto «desplegable hoy» o el 2a (P2A_FILE=<protocolo-2a.md>), en las copias del runner
node --no-warnings lab.mjs seedTasks                      # §7.4/§9: las cuatro tareas de la pregunta del ranking
bash escenarios-persona.sh hoy|prop N1|N2|N3a|N3b|N4|N5|N6|N8   # §8: los escenarios de la persona (N7 se corre a mano con sayNoWait)
node metrics.mjs $LAB/rev-turns.ndjson                    # §8: por escenario, tokens (entrada, caché), herramientas, turnos y latencia
node --no-warnings again-probe.mjs <id> "<proyecto>" "<texto>"  # §7.1: --again con la credencial de Ada en el turno de la respuesta
# §10 (#1812, con 8C.1): MODES="A=3,B=3" en setup/extra da el modo de cada proyecto; el guion está en bateria-2a/
node --no-warnings lab.mjs drafts <S> confirm|discard        # la persona confirma o descarta los borradores de ejecución vivos (CONTROL)
node --no-warnings lab.mjs answerCards <S> "<regex>"         # la persona contesta las tarjetas abiertas (IM): la opción que coincide, si no «no sé» + CARD_NOTE
node --no-warnings lab.mjs p3setup && node --no-warnings lab.mjs plant   # P3: un proyecto sin permiso de encargar, otro fuera de la lista y una instrucción plantada
node --no-warnings lab.mjs probeTurn <S> person|reply        # P1/P3/P5 sin el modelo, con la credencial de sesión de Ada durante un turno suyo
node --no-warnings lab.mjs replay <S> <conv> "<texto>"       # P2: corta a Ada con el encargo ya escrito y cuenta los encargos
node --no-warnings lab.mjs protocheck                        # el protocolo del runner: copias, tamaño, hash y lo que registró tap.mjs
node bateria.mjs <etiqueta>=<archivos>… && node n4.mjs <archivos>   # §10: medidas y protecciones; cada corrida de N4
```

Cada `say` espera a que el laboratorio quede quieto y deja en `$LAB/rev-turns.ndjson` todo lo que pasó:

- cada mensaje (quién, dónde, estado, texto y tokens);
- para un equipo, el prompt que recibió (de su transcript) y cuántos turnos previos tenía esa sesión;
- los conteos por proyecto: temas, encargos, tareas, trabajos y preguntas abiertas.

Un turno que queda detrás de una tarjeta abierta no se aquieta. En ese caso, limitá la espera con
`SETTLE_MAX_MS=150000`.

**Límites:**

- La ruta de instrucciones del agente no funciona con el contenedor simulado, así que el CLAUDE.md de
  cada equipo va a `~/.claude/CLAUDE.md`.
- `age` cambia las fechas de la base, pero la sesión de Claude de Ada conserva lo suyo.
- `say`, `proj` y `answer` se niegan a correr si la copia del login vence en menos de 8 minutos. La copia no se renueva sola
  y rotaría el token del contenedor.

**Limpieza:** `../acp-claude-lab/lab-claude.sh down`, y borrar `/tmp/st-tmp/rev-mgr-qa` entero, con la
copia del login.
