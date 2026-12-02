# Skills externas de diseño

Qué skills de terceros usa cada agente, de qué repo y commit salen y cómo se instalan, para poder reproducir la configuración. La revisión y la decisión están en el issue #907 (objetivo #114). La skill propia del proyecto, `shared-terminal-design`, no es externa: vive en el repo (`.claude/skills/`).

**No se actualizan sin revisión.** Cambiar de commit es repetir la revisión de #907 archivo por archivo (que siga siendo solo Markdown, sin scripts, hooks, subagentes ni comandos de instalación) y actualizar esta página en el mismo PR. Nada de `npx skills update`, `git pull` ni instaladores.

## Repos y commits fijados

Revisados por @architect el 2026-12-02, sin ejecutar nada.

| Repo | Commit | Qué se instala | Notas de la revisión |
|---|---|---|---|
| `emilkowalski/skills` | `f2a50de0df80919bea4a498af1c7d2b38bce5ebf` | Las carpetas `skills/<nombre>` de la tabla de abajo | Solo Markdown; sin scripts, hooks ni comandos de instalación. `improve-animations` sugiere subagentes y un modo `execute`: no se usan. `learn-taste`, `prototype` y `review-animations` traen `disable-model-invocation: true` (no se invocan con la herramienta Skill). |
| `pbakaus/impeccable` | `4832897cc8393c2000e5f0c6d92b85bb1cd7940a` (4.13.0) | Solo `.claude/skills/impeccable/SKILL.md` y `reference/` | El repo trae además un lanzador (`scripts/`) que descarga y ejecuta un binario nativo con acceso a red, tres hooks (SessionStart, PostToolUse, Stop) y cinco subagentes. **Nada de eso se instala**; queda a decisión del owner. |
| `vercel-labs/skills` | `e097e34892e30a76539f93a228a84a321321c2f7` (1.10.0) | **No se usa** | Envía telemetría de instalación por defecto y trae comandos de actualización. Se copia a mano desde el commit fijado. |

No instaladas (decisión del owner): Taste Skill, Intentional Easing.

## Por agente

Se instalan a nivel de usuario, en `~/.claude/skills/<nombre>/`. En los contenedores de los agentes ese directorio vive en `workspace/.st/claude-state`: persiste al recrear el contenedor y lo comparten todos los slots y worktrees del agente. Una skill nueva aparece en la sesión ACP sin reiniciar el adaptador.

| Agente | Skills |
|---|---|
| @designer | `impeccable` (solo texto), `emil-design-eng`, `animate`, `improve-animations`, `find-animation-opportunities`, `remove-animations`, `mobile-native`, `learn-taste`, `prototype`, `gestures`, `choreograph`, `break-ui` |
| @developer | `emil-design-eng`, `animate`, `animation-performance`, `mobile-native`, `gestures` |
| @qa | `break-ui`, `review-animations`, `animation-performance`, `mobile-native` |
| @architect | ninguna |

La evidencia de cada instalación (sha256 de cada `SKILL.md`, `diff -r` contra el commit, versiones de Node y de Claude Code, carga por ACP) está en los comentarios de #907.

## Instalación

Dentro del contenedor del agente, con la lista de skills de su fila. Clona en un directorio temporal, fija el commit, copia solo lo indicado y no ejecuta nada del repo.

```bash
set -euo pipefail
SKILLS="emil-design-eng animate mobile-native"   # ← la fila del agente, sin impeccable
DEST="$HOME/.claude/skills"
tmp=$(mktemp -d)

# Emil Kowalski
git clone --quiet --no-checkout https://github.com/emilkowalski/skills "$tmp/emil"
git -C "$tmp/emil" checkout --quiet f2a50de0df80919bea4a498af1c7d2b38bce5ebf
for s in $SKILLS; do
	rm -rf "${DEST:?}/$s"
	cp -r "$tmp/emil/skills/$s" "$DEST/$s"
done

# Impeccable (solo @designer): SKILL.md + reference/, nunca scripts/
git clone --quiet --no-checkout https://github.com/pbakaus/impeccable "$tmp/imp"
git -C "$tmp/imp" checkout --quiet 4832897cc8393c2000e5f0c6d92b85bb1cd7940a
rm -rf "$DEST/impeccable" && mkdir -p "$DEST/impeccable"
cp    "$tmp/imp/.claude/skills/impeccable/SKILL.md"  "$DEST/impeccable/"
cp -r "$tmp/imp/.claude/skills/impeccable/reference" "$DEST/impeccable/"

rm -rf "$tmp"
```

**Verificar** después de instalar:

```bash
chk=$(mktemp -d)
git clone --quiet --no-checkout https://github.com/emilkowalski/skills "$chk/emil"
git -C "$chk/emil" checkout --quiet f2a50de0df80919bea4a498af1c7d2b38bce5ebf
# Idénticas al commit: sin salida = iguales
for s in $SKILLS; do diff -r "$chk/emil/skills/$s" "$HOME/.claude/skills/$s"; done
# Solo texto: no debe listar nada
for s in $SKILLS impeccable; do find "$HOME/.claude/skills/$s" -type f ! -name '*.md' 2>/dev/null; done
sha256sum "$HOME"/.claude/skills/*/SKILL.md
rm -rf "$chk"
```

Después, que el agente confirme por ACP que las skills aparecen en su lista y que una invocable carga con la herramienta Skill.

## Estado conocido (2026-12-02)

En el HOME de @designer hay una instalación anterior y completa de Impeccable (v0.1.27, del 2026-11-20): `scripts/` con el lanzador, el binario en `~/.impeccable/bin/`, los subagentes `~/.claude/agents/impeccable-*` y tres hooks en `~/.claude/settings.json`. No coincide con lo fijado arriba. Quitarla y reemplazar `SKILL.md` + `reference/` por los del commit fijado está **pendiente de la decisión del owner** (#907); mientras tanto @designer no ejecuta el lanzador ni usa esos subagentes.
