#!/usr/bin/env python3
"""Per run: each tool call (title, final status, output) and each turn's usage.
Usage: python3 summarize.py <out-dir>/*.jsonl"""
import json, sys

for f in sys.argv[1:]:
    print("=====", f.rsplit("/", 1)[-1])
    calls, order, text = {}, [], ""
    for line in open(f):
        o = json.loads(line)
        if o.get("chunk") == "agent_message_chunk":
            text += o.get("text") or ""
        u = o.get("update")
        if u and u.get("sessionUpdate") in ("tool_call", "tool_call_update"):
            c = calls.setdefault(u["toolCallId"], {})
            if u["toolCallId"] not in order:
                order.append(u["toolCallId"])
            for k in ("title", "status"):
                if u.get(k):
                    c[k] = u[k]
            if u.get("rawInput"):
                c["in"] = u["rawInput"]
            if u.get("rawOutput") is not None:
                c["out"] = u["rawOutput"]
            elif u.get("content"):
                c["out"] = [(x.get("content") or {}).get("text") for x in u["content"] if x.get("type") == "content"]
        for k in ("error", "permission"):
            if k in o:
                print("  ", k.upper(), o[k], o.get("data", ""))
        if "turn" in o:
            us = o["usage"] or {}
            print(f"   TURN {o['ms']} ms  in={us.get('inputTokens')} cacheRead={us.get('cachedReadTokens')} cacheWrite={us.get('cachedWriteTokens')} out={us.get('outputTokens')}")
    for i in order:
        c = calls[i]
        print(f"   TOOL {c.get('title')!r} {c.get('status')}: {json.dumps(c.get('out'), ensure_ascii=False)[:260]}")
    print("   FINAL:", text[-500:].replace("\n", " | "))
