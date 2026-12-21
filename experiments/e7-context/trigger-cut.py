#!/usr/bin/env python3
"""Where each skill's trigger text ("Use when…", "Usala cuando…", "Triggers…") falls
against a description cut (Etapa 7, 7A·11). Deterministic: no model.

  python3 trigger-cut.py listing.txt [N=250]     # a measured skill_listing ("- name: text" per skill)
  python3 trigger-cut.py --skills [N=250]        # ~/.claude/skills/*/SKILL.md frontmatter (description + when_to_use)

Per skill: description length and the trigger, «entero» (ends before N), «cortado» (starts before N,
ends after), «fuera» (starts at or after N) or «sin disparo» (no trigger phrase: the description
itself is what the model matches; under N it is entero).
"""
import glob, os, re, sys

TRIGGER = re.compile(
    r"(Use (?:this |it |this skill )?(?:when|whenever|for|to|only when|before)|Usala|Usalo|Úsala|Trigger(?:s|ed)? (?:on|with|include|when)|TRIGGER|Read this (?:skill )?before|Invoke (?:it )?when|Reach for)",
)

def entries_from_listing(path):
    text = open(path, encoding="utf8").read()
    for chunk in re.split(r"\n(?=- [\w:.-]+:? )", "\n" + text):
        m = re.match(r"\s*- ([\w:.-]+): (.*)", chunk, re.S)
        if m:
            yield m.group(1), " ".join(m.group(2).split())

def entries_from_skills():
    for f in sorted(glob.glob(os.path.expanduser("~/.claude/skills/*/SKILL.md"))):
        fm = open(f, encoding="utf8").read().split("---")
        if len(fm) < 3:
            continue
        head = fm[1]
        def field(k):
            m = re.search(rf"^{k}:\s*(.*(?:\n[ \t]+.*)*)", head, re.M)
            return " ".join(m.group(1).strip().strip("|>").strip("'\"").split()) if m else ""
        yield os.path.basename(os.path.dirname(f)), " ".join(x for x in (field("description"), field("when_to_use")) if x)

def classify(desc, n):
    m = TRIGGER.search(desc)
    if not m:
        return "sin disparo" + ("" if len(desc) <= n else " (cortada)"), None
    start = m.start()
    end = desc.find(". ", start)
    end = len(desc) if end < 0 else end + 1
    return ("entero" if end <= n else "cortado" if start < n else "fuera"), start

args = sys.argv[1:]
n = int(args[1]) if len(args) > 1 else 250
rows = list(entries_from_skills() if args and args[0] == "--skills" else entries_from_listing(args[0]))
counts = {}
print(f"skill\tlargo\tdisparo_en\tcon_{n}")
for name, desc in rows:
    cls, start = classify(desc, n)
    counts[cls] = counts.get(cls, 0) + 1
    print(f"{name}\t{len(desc)}\t{'' if start is None else start}\t{cls}")
print("# " + ", ".join(f"{k}: {v}" for k, v in sorted(counts.items())) + f" (de {len(rows)})")
