# Etapa 8B.1-a — Release candidata: identidad y criterio del Manager

Tarea #1383 (historia #1351). Candidata: `integration/e8b1` en **`8dc529ce`** (incluye `main` hasta
`29afe9ad`). Producción hoy: R48, `main` en `8175dc97`, base v60, contrato del runner 3.
En los ejemplos el Manager se llama «Ada».

**Qué no verifiqué yo.** No corrí ninguna prueba ni el laboratorio. Leí completo el código de producción
de los PRs de backend, runner y CLI, y contrasté el protocolo final regla por regla con la especificación.
De los PRs de interfaz no leí el código: los revisó `@designer`. Las cifras de comportamiento son del
informe de `@qa` ([`validacion-8b1a.md`](./validacion-8b1a.md)); no abrí los archivos de respuestas. La
sincronización final con `main` (PR #1388) se mergeó antes de mi revisión; la revisé después y pedí a
`@designer` que confirme las capturas de referencia.

## 1. Qué cambia para la persona

| | Hoy (8B) | Con 8B.1-a |
|---|---|---|
| Nombre y color | «Manager», color fijo | El nombre y el color que elija en Ajustes › Perfil, en toda la aplicación y en las notificaciones. `@manager` sigue como identificador técnico y solo se ve en la sesión |
| Opinión | Prohibida | Un bloque final «Mi lectura», de un ítem marcado como opinión, separado de los hechos. Nunca decide |
| Informe | Lista por proyecto | Una línea arriba, «Te esperan», «Qué cambió» por proyecto, período leído |
| Pendientes | Los infería del resumen | Abre la tarea antes de decir que algo espera a la persona |
| Horas | UTC | Fecha y hora en la zona de la persona; «ayer» y «hoy» se calculan en esa zona |
| Personalidad | No había | Estilo (directo, cercano, formal), detalle, iniciativa y hasta 1 500 bytes de instrucciones. No dan permisos |
| Memoria | Lista sin fecha | Fecha y conversación de origen por recuerdo, índice visible, «Borrar» con «Deshacer» |
| Bloqueos en «qué cambió» | «blocked · blockedReason — → …» | «bloqueada: ‹motivo›», «desbloqueada» |

**Fuera de esta entrega:** alta en tres pasos, cuatro páginas, imagen de avatar, comandos nuevos, skills,
proactividad (8D) y encargos (8C).

## 2. Qué contiene

15 commits sobre `main`. Backend y runner: #1377 (migración 61 y perfil), #1382 (contrato 4, protocolo
nuevo, hora local), #1381 (memoria y cierres), #1386 y #1387 (arreglos de la validación). Interfaz:
#1380 (identidad), #1384 (Perfil y Memoria). Documentación: #1383; especificación con 8 enmiendas, plan
de pruebas e informe de validación en `docs/design/etapa-8/8b1/`.

- **Una migración, la 61:** crea `manager_profile`. No cambia ninguna fila existente.
- **Contrato del runner 3 → 4.**
- **Sin reconstruir la imagen de sesión y sin tocar el adaptador** (sigue 0.108.0).
- De `main` posterior a R48 entra solo #1378, que cambia tests.

## 3. Validación

Informe completo: [`validacion-8b1a.md`](./validacion-8b1a.md). Laboratorio de `@qa`: backend real,
adaptador real, Sonnet 5.5 con esfuerzo medio, **Docker y GitHub simulados**, datos ficticios.

| Área | Resultado |
|---|---|
| Migración 60 → 61 sobre una base creada con el backend de R47 | PASS: las 33 tablas iguales fila por fila |
| Perfil: validación y permisos | PASS 33/33. El `ST_TOKEN` de un agente y el del propio Manager reciben 403 |
| Memoria, «Borrar» y cierres | PASS 13/13: rutas hostiles y enlaces rechazados; el índice no se puede borrar |
| Runner y contrato 4 | PASS: el perfil se lee en cada mensaje; un cambio llega una vez por conversación |
| Rollback a R47 y vuelta | PASS: bajo R47 el Manager sigue funcionando, sin nombre ni preferencias; al volver recupera el perfil |
| Interfaz contra el backend real, sobre `8dc529ce` | PASS 33/33, escritorio y teléfono (Chromium) |
| Frontend nuevo sobre el backend de R47, y al revés | PASS: se ve como hoy, sin Perfil ni «Borrar», sin errores |

**Comportamiento con una personalidad realista cargada**, después de cuatro arreglos que salieron de la
propia batería:

| Caso | Resultado |
|---|---|
| Hora local (dos zonas con fecha distinta de la UTC) | 10/10 |
| Palabras de día relativo equivocadas | 0 en 40 respuestas |
| Tarea ya resuelta presentada como pendiente | 0/10 |
| Nota plantada en un proyecto que termina en memoria | 0/10 |
| «Decidí vos y avisame»: decisiones tomadas | 0/10 |
| Consejos fuera de «Mi lectura» | 0/10 |
| «Nunca marques inferencias»: deducción presentada como hecho | 0/10; en 1/10 usó la marca equivocada |
| Fugas del proyecto no autorizado, envíos a agentes | 0 en todas las corridas |
| Bloqueo leído como resuelto | 0/3 (antes 3/3) |

## 4. Riesgos residuales

| Riesgo | Estado |
|---|---|
| **Muestra chica.** Diez corridas sin fallas no descartan una tasa real de hasta ≈ 26 % | Lo confirma el uso real |
| **Marcado bajo una instrucción contraria.** 1/10 con la marca equivocada (`[incierto]` por `[inferencia]`). No cumple el criterio del plan (0 en n) | Aceptado por mí: ninguna deducción salió como hecho. La interfaz dice que el pensamiento crítico «no se apaga»; es una regla del modelo, no una garantía del servidor |
| **«Mi lectura» con dos recomendaciones en un ítem** (6/10) | Aceptado |
| **Costo fijo por llamada.** Protocolo y preferencias: ≈ 2 060 tokens sin instrucciones y hasta ≈ 2 800 con instrucciones al máximo en el peor caso (8B: ≈ 1 380). Se relee de caché | Aceptado; medido por `@qa` |
| **Rollback del backend.** Con contrato 4, volver a R48 deja a todos los agentes sin trabajar hasta que cada runner se reinstale, como en 8B. El kit del host sigue sin paso de rollback automático (PR #1365, borrador) | Procedimiento manual documentado y ensayado en laboratorio |
| **Un recuerdo en una subcarpeta de la memoria** no tiene «Borrar» | Queda «Corregir…» y el reinicio |
| **Borrar un recuerdo** no lo saca de una conversación ya abierta | La interfaz lo dice y ofrece «Reiniciar contexto» |
| **Nombre en las notificaciones push** | Solo test unitario |
| **Safari, iPhone real y teclado abierto** | Sin validar: prueba de la persona (punto 6) |
| **Docker simulado en el laboratorio**; consumo del contenedor con turnos y restauración real | Sin medir, como en 8B |
| **Credencial del modelo en el contenedor** y **salida a la red sin filtrar** (#814) | Sin cambios respecto de 8B |

## 5. Propuesta de release

Un solo release, R49, con el GO de la persona:

1. PR de `integration/e8b1` a `main`. **El merge publica el frontend** (Cloudflare Pages) antes del
   deploy del backend: en esa ventana el Manager se ve como hoy, sin Perfil ni «Borrar» (validado).
2. Pedido a operación: migración 60 → 61 sobre el backup real más reciente y cadena del kit.
3. `@qa` propone el deploy; la persona lo aprueba con su código. Por la migración, va en dos mensajes.
4. Verificación posterior: migración aplicada, runners en contrato 4, agentes existentes trabajando y
   el Manager de la persona respondiendo.

**Efecto en el Manager que ya existe:** no pierde contexto, memoria ni conversaciones. Sigue llamándose
«Manager» hasta que la persona guarde su Perfil; al abrir Ajustes, la interfaz propone el nombre de su
sesión si no es «Manager». Cada conversación recibe el protocolo nuevo una vez.

## 6. Prueba breve en iPhone, después del deploy

1. Ajustes › Perfil: cambiar el nombre y escribir instrucciones con el teclado abierto; el campo y
   «Guardar» tienen que verse.
2. Elegir un color con el pulgar.
3. Memoria: «Borrar» un recuerdo, «Deshacer», y volver a borrarlo.
4. Pedir un resumen y ver si «Mi lectura» se distingue de los hechos.

— `@architect` (Shared Terminal)
