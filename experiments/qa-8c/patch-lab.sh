#!/bin/bash
# qa-8c lab-only patches, over a lab built by ../acp-claude-lab/lab-claude.sh (LAB=…):
# 1. st-test-agent: «turn rules» in <state>/test-agent/on-turn.json — [{match, cmds, once}]:
#    the first rule whose regex matches the prompt (header + body) runs each cmd as `st <argv>`
#    (["__sleep", N] waits N s) and ends the turn. So a scripted Manager sends exactly what a case needs.
# 2. runtime st-test-mgr: the same test agent reporting itself as claude-agent-acp@0.108.0, the one
#    version in MANAGER_ADAPTERS, so the runner opens a Manager's session on it (scripted Manager).
set -euo pipefail
LAB=${LAB:?}
for f in "$LAB/src/acp-runtime/test-agent.mjs" "${FROM_SRC:-/nonexistent}/acp-runtime/test-agent.mjs"; do
[ -f "$f" ] || continue
grep -q 'on-turn.json' "$f" && continue
python3 - "$f" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
old = "\tlet m;\n\tif ("
assert old in s, "anchor"
new = ("\tlet m;\n\tconst rules = existsSync(`${DIR}/on-turn.json`) ? JSON.parse(readFileSync(`${DIR}/on-turn.json`, \"utf8\")) : [];\n"
 "\tconst rule = rules.find((r) => new RegExp(r.match, \"m\").test(text));\n"
 "\tif (rule) {\n"
 "\t\tif (rule.once) writeFileSync(`${DIR}/on-turn.json`, JSON.stringify(rules.filter((r) => r !== rule)));\n"
 "\t\tconst rep = /^Respuesta de @([a-z][a-z0-9-]*) a tu mensaje #(\\d+)/m.exec(body);\n"
 "\t\tfor (const c of rule.cmds) {\n"
 "\t\t\tif (c[0] === \"__sleep\") { await sleep(Number(c[1]) * 1000); continue; }\n"
 "\t\t\tawait stTool(c.map((x) => x.replace(\"{from}\", rep?.[1] ?? \"\").replace(\"{id}\", rep?.[2] ?? \"\")));\n"
 "\t\t}\n"
 "\t\tawait say(`guion: ${rule.cmds.length} pasos ${ctx}`);\n"
 "\t} else if (")
open(p, "w").write(s.replace(old, new, 1))
PY
grep -q 'on-turn.json' "$f"
done
R=$LAB/ws/.acp-runtime/st-test-mgr
mkdir -p "$R"
printf '#!/bin/sh\nTEST_AGENT_INFO='"'"'{"name":"@agentclientprotocol/claude-agent-acp","version":"0.108.0"}'"'"' exec node "$(dirname "$0")/../st/test-agent.mjs" "$@"\n' >"$R/agent"
chmod 755 "$R/agent"
cat "$R/agent"
# 3. (after 1) every prompt's header line to <state>/test-agent/headers.ndjson, and the rule cmd ["__token"]:
#    this turn's session credential (a lab credential, no project secret) to <state>/test-agent/st-token.
for f in "$LAB/src/acp-runtime/test-agent.mjs" "${FROM_SRC:-/nonexistent}/acp-runtime/test-agent.mjs"; do
[ -f "$f" ] || continue
grep -q 'headers.ndjson' "$f" && continue
python3 - "$f" <<'PY'
import sys
p = sys.argv[1]; s = open(p).read()
a = '\tconst body = rest.join("\\n").trim();\n'
assert a in s, "anchor body"
s = s.replace(a, a + '\tmkdirSync(DIR, { recursive: true });\n\tappendFileSync(`${DIR}/headers.ndjson`, `${JSON.stringify({ t: Date.now(), header })}\\n`);\n', 1)
b = '\t\t\tif (c[0] === "__sleep") { await sleep(Number(c[1]) * 1000); continue; }\n'
assert b in s, "anchor sleep"
s = s.replace(b, b + '\t\t\tif (c[0] === "__token") { writeFileSync(`${DIR}/st-token`, loaded.get(sessionId)?.env?.ST_TOKEN ?? "", { mode: 0o600 }); continue; }\n', 1)
open(p, "w").write(s)
PY
grep -q 'headers.ndjson' "$f"
done
