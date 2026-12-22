#!/bin/bash
# tests/vars.test.sh — every UPPERCASE variable a bin/ script reads is assigned in that script or in lib/.
# The shellcheck tool only reports an unassigned LOWERCASE name (it takes uppercase ones for environment), and `bash -n`
# reports none: R16's verify died at `"$S"` under `set -u` after the line that assigned S was removed (777aab1).
# Static and deliberately simple: quoted here-documents and single-quoted text are skipped (other languages).
set -uo pipefail
HERE=$(cd "$(dirname "$0")/.." && pwd)
python3 -I - "$HERE" <<'PY'
import glob, os, re, sys
here = sys.argv[1]
ENV = set("HOME PATH PWD IFS EUID UID USER HOSTNAME RANDOM SECONDS LINENO OPTARG OPTIND PIPESTATUS FUNCNAME LC_ALL "
          "BASH_SOURCE BASH_REMATCH BASH_COMMAND SSH_ORIGINAL_COMMAND".split())

def shell_text(path):
    out, end = [], None
    for line in open(path, encoding="utf-8"):
        if end is not None:
            if line.strip() == end: end = None
            continue
        m = re.search(r"<<-?\s*'(\w+)'", line)
        if m: end = m.group(1)
        if line.lstrip().startswith("#"): continue
        out.append(re.sub(r"'[^']*'", "''", line))
    return "".join(out)

ASSIGN = [r"(?:^|[\s;(&|{])(?:local |declare (?:-\w+ )?|export |readonly )?([A-Z][A-Z0-9_]*)\+?=",
          r"\bfor ([A-Z][A-Z0-9_]*) in\b", r"\bread (?:-\w+ )*((?:[A-Za-z_][A-Za-z0-9_]* ?)+)",
          r"\bconf_into ([A-Z][A-Z0-9_]*)", r"\bdeclare -g?A ([A-Z][A-Z0-9_]*)", r"\blocal -n ([A-Z][A-Z0-9_]*)",
          r"\bmapfile (?:-\w+ )*([A-Z][A-Z0-9_]*)"]

def assigned(text):
    names = set()
    for pat in ASSIGN:
        for m in re.finditer(pat, text, re.M):
            names.update(n for n in m.group(1).split() if n.isupper() or re.fullmatch(r"[A-Z][A-Z0-9_]*", n))
    return names

lib = set()
for f in glob.glob(os.path.join(here, "lib", "*.sh")): lib |= assigned(shell_text(f))
bad = 0
scripts = sorted(glob.glob(os.path.join(here, "bin", "*.sh")))
for f in scripts:
    text = shell_text(f)
    known = lib | assigned(text) | ENV
    for i, line in enumerate(text.splitlines(), 1):
        for m in re.finditer(r"\$\{?[#!]?([A-Z][A-Z0-9_]*)", line):
            n = m.group(1)
            # ${NAME-default} / ${NAME:-default}: reading an unset name is the point.
            if n in known or re.match(r"\$\{%s(:?-|\+)" % n, line[m.start():]): continue
            print("FAIL %s: $%s is read but never assigned (script or lib/)" % (os.path.relpath(f, here), n)); bad += 1
print("vars tests: %d scripts, %d unassigned" % (len(scripts), bad))
sys.exit(1 if bad else 0)
PY
