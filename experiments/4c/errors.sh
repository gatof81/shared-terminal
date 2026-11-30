#!/bin/sh
set -eu
cd "$(dirname "$0")"
gcc -shared -fPIC -O1 -o /tmp/iofault.so iofault.c -ldl
IOFAULT_SO=/tmp/iofault.so node --disable-warning=ExperimentalWarning errors.mjs
