import sys
p = sys.argv[1]; s = open(p).read()
old = '\tconst [header, ...rest] = text.split("\\n");\n'
assert old in s, "header anchor not found"
new = old + '\tappendFileSync(`${DIR}/headers.ndjson`, `${JSON.stringify({ at: new Date().toISOString(), session: sessionId, header, body: rest.join("\\n").slice(0, 4000) })}\\n`);\n'
open(p, 'w').write(s.replace(old, new, 1))
