# Skills externas de diseño

Qué skills de terceros usa cada agente, de qué repo y commit salen y cómo se instalan, para poder reproducir la configuración. La revisión y la decisión están en el issue #907 (objetivo #114). La skill propia del proyecto, `shared-terminal-design`, no es externa: vive en el repo (`.claude/skills/`).

**No se actualizan sin revisión.** Cambiar de commit es repetir la revisión de #907 archivo por archivo (que siga siendo solo Markdown, sin scripts, hooks, subagentes ni comandos de instalación) y actualizar esta página en el mismo PR. Nada de `npx skills update`, `git pull` ni instaladores.

## Repos y commits fijados

Revisados por @architect el 2026-12-02, sin ejecutar nada (Unslop y Hairline: tarea #133).

| Repo | Commit | Qué se instala | Notas de la revisión |
|---|---|---|---|
| `emilkowalski/skills` | `f2a50de0df80919bea4a498af1c7d2b38bce5ebf` | Las carpetas `skills/<nombre>` de la tabla de abajo | Solo Markdown; sin scripts, hooks ni comandos de instalación. `improve-animations` sugiere subagentes y un modo `execute`: no se usan. `learn-taste`, `prototype` y `review-animations` traen `disable-model-invocation: true` (no se invocan con la herramienta Skill). |
| `pbakaus/impeccable` | `4832897cc8393c2000e5f0c6d92b85bb1cd7940a` (4.13.0) | Solo `.claude/skills/impeccable/SKILL.md` y `reference/` | El repo trae además un lanzador (`scripts/`) que descarga y ejecuta un binario nativo con acceso a red, tres hooks (SessionStart, PostToolUse, Stop) y cinco subagentes. **Nada de eso se instala**; queda a decisión del owner. |
| `heydamir/unslop` | `620163eedb3529d9cd23a3994ed8d287d06f760d` (CC BY 4.0, autor Damir Sokolovsky) | Solo `skills/unslop/SKILL.md` y `references/` | `scripts/` no se instala: un generador de video «antes/después» (Playwright + ffmpeg, abre un puerto local) y un capturador de páginas — para verificar se usa el Playwright del repo. `agents/` (`openai.yaml`) tampoco. La skill sugiere conectar generadores de imágenes (fal, Replicate, OpenAI): no se conecta ninguno; las pantallas de la app no los necesitan. Al citar texto suyo se conserva el crédito al autor (lo pide la licencia). |
| `lucasmarkes/hairline` | `034f4bf9902c6adcf3cf39d82f85e6010cb4e094` (MIT) | `skills/hairline-create` y `skills/hairline-adopt`, completas | `hairline-create` trae scripts locales sin red (`build.mjs`, `validate.mjs`, `read.mjs`, `kernel.js`, `bench.html`) que arman un HTML autocontenido por figura. Excepción: `look.mjs` instala `playwright-core` sin versión fija con npm en una caché la primera vez — **no se corre**; se valida con `node validate.mjs` y se mira la figura con el Playwright del repo. Uso acotado: prototipos sueltos en `assets/hairline/` de un trabajo, nunca en superficies de trabajo habituales ni como dependencia del frontend (`@lucasmarkes/hairline` no se agrega); cualquier uso en la app es una propuesta que decide el owner. |
| `vercel-labs/skills` | `e097e34892e30a76539f93a228a84a321321c2f7` (1.10.0) | **No se usa** | Envía telemetría de instalación por defecto y trae comandos de actualización. Se copia a mano desde el commit fijado. |

No instaladas (decisión del owner): Taste Skill, Intentional Easing.

## Precedencia

`DESIGN.md` > la skill del proyecto `shared-terminal-design` > Impeccable / Emil / Unslop. Si una recomendación externa contradice a DESIGN.md, gana DESIGN.md; si parece que DESIGN.md debería cambiar, se propone (decisión + razón en §15). No se cambian funcionalidades, identidad visual ni flujos establecidos para satisfacer reglas estéticas genéricas. Estas skills refinan superficies concretas; no reemplazan la auditoría (#118) ni justifican una nueva.

## Por agente

Se instalan a nivel de usuario, en `~/.claude/skills/<nombre>/`. En los contenedores de los agentes ese directorio vive en `workspace/.st/claude-state`: persiste al recrear el contenedor y lo comparten todos los slots y worktrees del agente. Una skill nueva aparece en la sesión ACP sin reiniciar el adaptador.

| Agente | Skills |
|---|---|
| @designer | `impeccable` (solo texto), `unslop` (solo texto), `hairline-create`, `hairline-adopt`, `emil-design-eng`, `animate`, `improve-animations`, `find-animation-opportunities`, `remove-animations`, `mobile-native`, `learn-taste`, `prototype`, `gestures`, `choreograph`, `break-ui` |
| @developer | `emil-design-eng`, `animate`, `animation-performance`, `mobile-native`, `gestures` |
| @qa | `break-ui`, `review-animations`, `animation-performance`, `mobile-native` |
| @architect | ninguna |

`learn-taste`, `prototype` y `review-animations` traen `disable-model-invocation: true`: no se invocan con la herramienta Skill. El owner autorizó leer su `SKILL.md` con Read y aplicarlo (#3348); `learn-taste` es el método con que se registran las preferencias del owner en DESIGN.md §17.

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

Unslop y Hairline (solo @designer), sin pisar una instalación existente:

```bash
tmp=$(mktemp -d)
git clone --quiet --no-checkout https://github.com/heydamir/unslop "$tmp/unslop"
git -C "$tmp/unslop" checkout --quiet 620163eedb3529d9cd23a3994ed8d287d06f760d
mkdir "$HOME/.claude/skills/unslop"   # falla si ya existe
cp    "$tmp/unslop/skills/unslop/SKILL.md"   "$HOME/.claude/skills/unslop/"
cp -r "$tmp/unslop/skills/unslop/references" "$HOME/.claude/skills/unslop/"   # nunca scripts/ ni agents/

git clone --quiet --no-checkout https://github.com/lucasmarkes/hairline "$tmp/hairline"
git -C "$tmp/hairline" checkout --quiet 034f4bf9902c6adcf3cf39d82f85e6010cb4e094
for s in hairline-create hairline-adopt; do cp -r "$tmp/hairline/skills/$s" "$HOME/.claude/skills/$s"; done
rm -rf "$tmp"
```

Verificación: `diff -r --exclude=scripts --exclude=agents` contra `skills/unslop` y `diff -r` contra cada `skills/hairline-*` sin salida; en `unslop/`, fuera de los `.md`, solo las imágenes `.webp` de `references/refs/` (ejemplos de referencia, sin código).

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

La instalación anterior y completa de Impeccable en el HOME de @designer (v0.1.27: lanzador, binario, subagentes y tres hooks) se limpió con el OK del owner (#907): queda solo `SKILL.md` + `reference/` del commit fijado, sin hooks en `~/.claude/settings.json` ni subagentes `impeccable-*`.

Unslop y Hairline están instalados en el HOME de @designer e idénticos a sus commits (sha256 de `SKILL.md`: unslop `54e74d73…5e9`, hairline-create `8675ceec…41`, hairline-adopt `0b53d688…f42`); ninguna trae `disable-model-invocation`.
