#!/usr/bin/env python3
"""What an agent actually used, from its own ACP message logs (Etapa 7, 7A·11).

Run inside the agent's own container:  python3 capability-usage.py [log-dir]
(default: $HOME/workspace/.st/acp/log). Prints counts only: no message text,
no paths beyond skill names, no MCP URLs. Also lists, by name only, the skills
and MCP servers the agent has installed so unused ones show up with 0.
"""
import collections, glob, json, os, re, subprocess, sys

log_dir = sys.argv[1] if len(sys.argv) > 1 else os.path.expanduser("~/workspace/.st/acp/log")
files = glob.glob(os.path.join(log_dir, "m-*.ndjson"))
skills, tools, mcp, skill_reads = (collections.Counter() for _ in range(4))
first = last = None
for f in files:
    for line in open(f, errors="replace"):
        try:
            d = json.loads(line)
        except ValueError:
            continue
        if "createdAt" in d:
            c = d["createdAt"]
            first = c if first is None or c < first else first
            last = c if last is None or c > last else last
        u = d.get("update") or {}
        if u.get("sessionUpdate") == "tool_call":
            name = ((u.get("_meta") or {}).get("claudeCode") or {}).get("toolName") or "?"
            tools[name] += 1
            if name.startswith("mcp__"):
                mcp[name.split("__")[1]] += 1
        ri = u.get("rawInput")
        if isinstance(ri, dict):
            if isinstance(ri.get("skill"), str) and len(ri) <= 3:
                skills[ri["skill"]] += 1
            p = ri.get("file_path") or ri.get("command") or ""
            for m in re.findall(r"skills/([\w.-]+)/SKILL\.md", str(p)):
                skill_reads[m] += 1

def names(path):
    try:
        return sorted(e for e in os.listdir(os.path.expanduser(path)) if not e.startswith("."))
    except OSError:
        return []

# "synced" holds the account's skills (listed as anthropic-skills:*), not a skill.
installed_skills = [s for s in names("~/.claude/skills") if s != "synced"]
try:
    out = subprocess.run(["claude", "mcp", "list"], capture_output=True, text=True, timeout=60).stdout
    servers = sorted({l.split(": ")[0].strip() for l in out.splitlines() if ": " in l and not l.startswith("Checking")})
except Exception:
    servers = []
print(json.dumps({
    "agent": os.environ.get("ST_AGENT"),
    "messages": len(files), "from": first, "to": last,
    "skill_invocations": skills.most_common(),
    "skill_md_reads": skill_reads.most_common(),
    "installed_user_skills": {s: skills.get(s, 0) for s in installed_skills},
    "tools": tools.most_common(),
    "mcp_calls_by_server": mcp.most_common(),
    "mcp_servers_configured": servers,
}, ensure_ascii=False, indent=1))
