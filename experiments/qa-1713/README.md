# #1713: el release de confiabilidad integrado (main 14e61e83)

El backend y el runner reales del ref corren en el laboratorio local de `../acp-claude-lab/lab-claude.sh` (Docker falso, todo en 127.0.0.1). Lo mecánico va con `st-test-agent`; lo que ve el modelo, con `claude-agent-acp` 0.108.0 (haiku) detrás de `proxy.mjs`, copiado de `../qa-1711`, que fuerza `/compact`.

| Archivo | Qué hace |
| --- | --- |
| `lib.mjs` | El de `../checkout-qa`, con `REF`: la rama que sigue el checkout. `main` es origin/HEAD sin referencia; `develop` es la referencia del proyecto. El remoto tiene las dos ramas. |
| `ck.mjs` | `c1`, `c8` y `c9` de `../checkout-qa/lab.mjs` con `REF`. Con `develop` suma un caso: avanza solo origin/HEAD y no se mueve nada. |
| `int.mjs` | `p1`: una sesión real persistente recibe el avance con lockfiles, el cambio de instrucciones a mitad de turno, una compactación real y el borrado junto con otro avance. `k1`: conectores #1705 (común, PATCH de la persona, Manager, token de agente). |
| `probes/` | Las repeticiones de K1, K2 y K3 con 20 s para que conecten los conectores, y el volcado de esquema v63→v66. |

```bash
L=/tmp/st-tmp/qa-1713
export LAB=$L/lab RT=$L/rt PORT_BASE=21600
../acp-claude-lab/lab-claude.sh up HEAD 0.108.0
# Solo de laboratorio: CHECKOUT_EVERY_MS a 30 s en $LAB/src/acp-runtime/runner.mjs y en $LAB/ws/.acp-runtime/st/runner.mjs,
# y el eco de fetch-error en test-agent.mjs (../checkout-qa/README.md).
# Con eso: copia del login en $L/home, upload-pack-count en $L/bin y proxy.mjs como agent de claude-acp-0.108.0 (../qa-1711/README.md).
L=$L REF=main OUT=$L/out-main node ck.mjs c1 c8
L=$L REF=develop OUT=$L/out-dev node ck.mjs c1 c8
L=$L REF=develop OUT=$L/out-int node int.mjs p1 k1
# c9: many.git con main y develop detrás de git daemon (21690) y slowproxy (21691).
# Primero FETCH_S=20 y C9=a, después FETCH_S=120 y C9=b, para cada REF.
```

`int.mjs` y `ck.mjs` cuentan los fetches con `$L/fetches.log`, así que se corren de a uno.

**Limpieza:**

1. `lab-claude.sh down`.
2. Matá el daemon y el proxy.
3. Comprobá que no quede ningún proceso con HOME bajo `$L`.
4. Borrá `$L` entero, también la copia del login.
