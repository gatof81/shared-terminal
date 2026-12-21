# Per-turn processed tokens from Claude Code transcripts (~/.claude/projects), last 30 days.
# A turn starts at a user message carrying "[st-msg #". Run with: python3 -I turns.py
import json, sys, glob, os, statistics, time
cut = time.time() - 30*86400
rows = []
for f in glob.glob(os.path.expanduser('~/.claude/projects/*/*.jsonl')):
    if os.path.getmtime(f) < cut: continue
    cur = None
    seen = set()
    for line in open(f, errors='ignore'):
        try: e = json.loads(line)
        except: continue
        if e.get('isSidechain'): continue
        t = e.get('type')
        if t == 'user':
            c = e.get('message', {}).get('content')
            txt = c if isinstance(c, str) else ''.join(b.get('text','') for b in c if isinstance(b, dict) and b.get('type')=='text') if isinstance(c, list) else ''
            if '[st-msg #' in txt[:400]:
                if cur: rows.append(cur)
                notice = 'aviso' in txt[:300]
                cur = {'calls':0,'tok':0,'out':0,'first':None,'notice':notice}
        elif t == 'assistant' and cur is not None:
            m = e.get('message', {})
            mid = m.get('id')
            for b in m.get('content') or []:
                if isinstance(b, dict) and b.get('type')=='tool_use': cur['calls'] += 1
            if mid in seen: continue
            seen.add(mid)
            u = m.get('usage') or {}
            tot = sum(u.get(k,0) or 0 for k in ('input_tokens','cache_read_input_tokens','cache_creation_input_tokens','output_tokens'))
            if cur['first'] is None: cur['first'] = tot
            cur['tok'] += tot; cur['out'] += u.get('output_tokens',0) or 0
    if cur: rows.append(cur)
def q(v, p): v=sorted(v); return v[min(len(v)-1,int(p*len(v)))] if v else None
print('turns', len(rows))
for name, sel in [('all', rows), ('<=3 calls', [r for r in rows if r['calls']<=3]), ('4-10 calls', [r for r in rows if 4<=r['calls']<=10]), ('11-30', [r for r in rows if 11<=r['calls']<=30]), ('notices', [r for r in rows if r['notice']])]:
    toks=[r['tok'] for r in sel]; fs=[r['first'] for r in sel if r['first']]
    print(name, 'n=',len(sel), 'tok p50=',q(toks,.5),'p90=',q(toks,.9), 'first-call p50=', q(fs,.5), 'calls p50=', q([r['calls'] for r in sel],.5))
print('--- fresh (first call < 80k)')
fresh=[r for r in rows if r['first'] and r['first']<80000]
for name, sel in [('fresh all', fresh), ('fresh <=3', [r for r in fresh if r['calls']<=3]), ('fresh 4-10', [r for r in fresh if 4<=r['calls']<=10]), ('fresh 11-30', [r for r in fresh if 11<=r['calls']<=30])]:
    toks=[r['tok'] for r in sel]
    print(name, 'n=',len(sel), 'tok p50=',q(toks,.5),'p90=',q(toks,.9),'out p50=',q([r['out'] for r in sel],.5), 'calls p50=', q([r['calls'] for r in sel],.5))
