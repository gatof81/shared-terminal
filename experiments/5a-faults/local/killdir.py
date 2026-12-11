import os,signal,sys
d=sys.argv[1].encode()
for p in os.listdir('/proc'):
    if not p.isdigit() or int(p)==os.getpid(): continue
    try:
        e=open(f'/proc/{p}/environ','rb').read(); c=open(f'/proc/{p}/cmdline','rb').read()
    except OSError: continue
    if b'HOME='+d in e or d+b'/' in c: os.kill(int(p),signal.SIGKILL)
