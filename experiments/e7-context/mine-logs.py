import json,re,glob,os,statistics as st,sys
L="/home/developer/workspace/.st/acp/log"
# session kind per message, from runner logs
kind={}
for f in glob.glob("/tmp/st-acp-runner*.log"):
    last=None
    for line in open(f,errors="replace"):
        m=re.search(r"(new|resumed) session \S+ \((\S+)\)",line)
        if m: last=m.group(1); continue
        m=re.search(r"message #(\d+) from",line)
        if m:
            kind[int(m.group(1))]=last or "same"; last=None
rows=[]
comp=[]
for f in glob.glob(L+"/m-*.ndjson"):
    mid=int(re.search(r"m-(\d+)",f).group(1))
    first=None; settled=None; model=None; sugg=0
    for line in open(f,errors="replace"):
        try: d=json.loads(line)
        except: continue
        u=d.get("update") or {}
        if u.get("sessionUpdate")=="usage_update" and first is None:
            first=u.get("used"); model=(u.get("_meta") or {}).get("_claude/model")
        if u.get("sessionUpdate")=="session_info_update" and "promptSuggestions" in json.dumps(u): sugg+=1
        s=json.dumps(u)
        if "contextCompaction" in s:
            c=re.search(r'"contextCompaction": (\{[^}]*\})',s)
            if c: comp.append((mid,c.group(1)))
        if "settled" in d: settled=d["settled"]
    rows.append(dict(id=mid,kind=kind.get(mid,"?"),first=first,model=model,settled=settled,sugg=sugg))
os.makedirs("/tmp/st-tmp/e7-context",exist_ok=True)
json.dump(rows,open("/tmp/st-tmp/e7-context/rows.json","w"))
def summ(name,xs):
    xs=[x for x in xs if x is not None]
    if not xs: print(name,"n=0"); return
    xs.sort(); print(f"{name}: n={len(xs)} min={xs[0]} p25={xs[len(xs)//4]} med={st.median(xs):.0f} p75={xs[3*len(xs)//4]} max={xs[-1]}")
for k in ["new","resumed","same","?"]:
    summ("first used "+k,[r["first"] for r in rows if r["kind"]==k])
print("compactions:",len(comp))
for c in sorted(comp): print(" ",c)
