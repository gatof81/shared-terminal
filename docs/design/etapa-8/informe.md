# Etapa 8 — Personal Manager: informe de investigación y propuesta

Síntesis de `@architect` para la tarea #867 (épica #863). Responde los 15 puntos del pedido, en su orden.
No cambia código, configuración ni producción, y se detiene antes de implementar.

> **Adenda (2026-12-21).** Las decisiones de la persona sobre este informe y los ajustes que pidió
> están en [`adenda-decisiones.md`](./adenda-decisiones.md). Donde difieren, vale la adenda.

**Documentos de base** (este informe los cita y no los repite):

| Sigla | Documento | Autor |
|---|---|---|
| **BR** | [`inv-backend-runtime.md`](./inv-backend-runtime.md) — backend, runtime y CLI | `@developer` |
| **SP** | [`inv-sincronizacion-proactividad.md`](./inv-sincronizacion-proactividad.md) — sincronización, proactividad, costo | `@qa` |
| **UX** | [`ux-manager.md`](./ux-manager.md) y [`prototipo-manager.html`](./prototipo-manager.html) — experiencia | `@designer` |
| **ID** | [`inv-identidad-aislamiento.md`](./inv-identidad-aislamiento.md) — identidad, permisos, 8.5 y 9 | `@architect` |

**Marcas.** **[M]** medido, **[C]** verificado en código, **[H]** hipótesis, **[R]** recomendación. Los
ejemplos son ficticios («Proyecto A», «Proyecto B», `@arquitecto-a`, la colaboradora «Ana»).

## Resumen

1. **El Manager se puede construir como un agente ACP más**, sin motor nuevo, sin otra cola y sin copiar
   el estado de los proyectos. Lo que ya existe cubre la conversación, la memoria, el historial de
   cambios, la entrega de avisos y los límites contra bucles. **[C]**
2. **Sin tocar la plataforma, el Manager conversa y recuerda, pero no lee ni encarga.** Leer otros
   proyectos y encargar desde su chat son permisos que hoy el backend niega. No se resuelven con
   instrucciones. **[C]**
3. **El cambio de plataforma es chico y acotado:** una lista de proyectos autorizados, unos diez
   controles de lectura, que un encargo se escriba en un tema del proyecto destino, y una espera por
   hora para recordatorios. Ninguno modifica el runtime de Claude. **[R]**
4. **El primer piloto útil es un Manager que solo lee** (8B): «¿en qué está cada proyecto?», «¿qué cambió
   desde ayer?», «¿qué me espera?». Ya cubre la mitad de la sincronización pedida: lo que encargues
   directamente a un Architect, el Manager lo ve. **[R]**
5. **Costo esperado:** entre 4 y 15 millones de tokens por día con resumen diario y activaciones
   agrupadas, parecido a un día mediano del Architect. Despertarlo por cada evento costaría unos 50
   millones. **[M] más extrapolación (SP §5)**
6. **La decisión principal es tuya:** dónde viven las conversaciones del Manager (punto 3). El resto de
   las decisiones tienen recomendación y están en el punto 15.

## 1. Capacidades actuales reutilizables

| Capacidad | Estado | Fuente |
|---|---|---|
| Agente sin proyecto ni repositorio, con modelo, esfuerzo, slots, instrucciones y skills propias | Ya funciona **[C]** | BR §1 |
| Hilo de conversación, compositor, adjuntos, búsqueda, archivar, retomar | Ya existe para los temas **[C]** | UX §2 |
| Memoria nativa por agente, visible para vos | Ya existe **[C]** | ID §6 |
| Historial de todo lo que cambia (tareas, mensajes, esperas, conocimiento, compartidos) | Ya queda registrado por la base **[C]** | SP §1 |
| Origen de cada pedido (`root_id`) fijado por el backend | Ya existe; el modelo no lo puede falsificar **[C]** | BR §4, ID §1.3 |
| Límites contra bucles: profundidad 6, 40 rondas por mensaje tuyo, presupuestos de tarea | Ya aplican al Manager **[C]** | SP §6.1 |
| Entrega diferida con retención, tope diario y recuperación tras reinicio | Existe para las esperas de GitHub **[C]** | SP §4.1 |
| Decisiones tuyas pendientes (preguntas, interrupciones, retenidos) con notificación | Pendientes y push, sin gastar turnos **[C]** | SP §4.1 |
| Tarjeta de pregunta, tarjetas plegadas entre agentes, vista de memoria | Componentes existentes **[C]** | UX §2, §6 |

## 2. Limitaciones verificadas en el código

| Limitación | Consecuencia | Fuente |
|---|---|---|
| Un agente solo lee su proyecto; sin proyecto, tareas y conocimiento responden «sin proyecto»; temas, búsqueda y Pendientes son solo tuyos | El Manager no puede leer nada transversal | BR §2 |
| Desde un tema, un pedido a un agente de otro proyecto se rechaza | Un Manager con conversaciones no puede encargar | BR §3.1 |
| Un pedido entre proyectos sin tema llega como mensaje directo: sin tema, sin tarea, fuera de Pendientes | El encargo no queda gestionado en el proyecto destino | BR §3.1 |
| Una cadena nacida fuera del proyecto no abre sus secretos | Un encargo del Manager que necesite un secreto falla | BR §3.1, ID §1.3 |
| La aprobación de alcance exige un mensaje tuyo publicado en el proyecto de la tarea | Aprobar «desde el chat del Manager» no vale como evidencia | BR §3.2, ID §3.4 |
| Un mismo mensaje tuyo no puede originar objetivos en dos proyectos (`origin-other-project`) | Defecto latente si el Manager reparte un pedido a dos equipos | BR §3.2 |
| Los temas exigen proyecto; las esperas también (`backend/src/db.ts:2012`) | Chat y recordatorios «sin proyecto» requieren reconstruir tablas | BR §5; punto 3 |
| No hay ningún disparador por hora que despierte a un agente | No hay recordatorios ni resúmenes programados | SP §4.1 |
| El protocolo de desarrollo y la skill de coordinación se cargan en todos los agentes | El Manager pagaría ese contexto en cada turno | BR §1 |
| La actividad de herramientas vive solo en memoria | La trazabilidad se arma con lo registrado, no con las herramientas | BR §6 |
| Un usuario invitado es un inquilino completo y aislado; no hay baja de usuarios | Los colaboradores necesitan un modelo nuevo | ID §1.1, §2.2 |
| La interfaz solo publica en temas de proyecto | No hay hoy un chat con un agente sin proyecto | `docs/ACP_AGENTS.md` §4 |

## 3. Arquitectura más sencilla

**El Manager es un agente ACP del usuario con tres cosas propias** **[R]**:

1. **Una marca** en su fila (a lo sumo uno por usuario) y **una lista de proyectos autorizados**, que
   escribís vos y el backend consulta en cada pedido (ID §3.1, BR §2a).
2. **Un espacio personal** donde viven sus conversaciones, sus adjuntos y sus recordatorios (ver abajo).
3. **Su propio protocolo e instrucciones de gestión**, sin el protocolo de desarrollo (BR §1).

Todo lo demás es lo que ya hay: sesión, contenedor, cola, memoria, presupuestos, recuperación.

| Necesidad | Cómo se resuelve | Fuente |
|---|---|---|
| Leer los proyectos | Las lecturas existentes aceptan «su proyecto o uno autorizado» | BR §2 |
| «Qué cambió desde…» | Una consulta agregada del CLI sobre los historiales; el marcador es un archivo del Manager | SP §2 |
| Encargar | El backend escribe el pedido en un tema del proyecto destino, con tus palabras citadas | BR §3.3, ID §3.4 |
| Decidir | Siempre vos: la tarjeta de Pendientes aparece en el chat y el clic lo manda tu navegador | ID §3.4, UX §3 |
| Recordar | Memoria nativa para preferencias; conocimiento para decisiones | ID §6 |
| Avisar | Una espera por hora sobre la tabla y la entrega existentes | SP §4.3 |

**Dónde viven las conversaciones del Manager.** Pediste «sin proyecto artificial». Las opciones reales:

| | A. Espacio personal oculto | B. Conversaciones sin proyecto |
|---|---|---|
| Qué es | Una fila de proyecto marcada como personal, que nunca se muestra como proyecto | Temas y esperas con proyecto vacío |
| Qué reutiliza sin cambios | Temas, lectura, búsqueda, Pendientes, push, adjuntos, esperas, conocimiento **[C]** | El hilo y la búsqueda de mensajes |
| Costo | Una marca y ocultarlo en las listas de proyectos (chico) | Reconstruir dos tablas y revisar unas 15 consultas (mediano a grande) **[C]** (BR §5b) |
| Memoria personal | El conocimiento de ese espacio ya es privado del Manager: no hace falta un ámbito nuevo | Requiere un ámbito «personal» nuevo |
| Colaboradores (8.5) | Un espacio por persona aísla sus temas y adjuntos sin código extra | Hay que separar por usuario el cajón de adjuntos directos (ID §4.3) |
| Contra | Técnicamente existe una fila de proyecto; hay que excluirla de listas, métricas y límites | Más cambio en la base para el mismo resultado visible |

**Recomiendo A.** Para vos el Manager queda por encima de los proyectos y no aparece ningún proyecto de
más; la diferencia es interna. Es la decisión P1.

## 4. Alternativas consideradas y descartadas

| Alternativa | Por qué no | Fuente |
|---|---|---|
| Un Manager dentro de cada proyecto | N contextos, memorias y costos; ninguna vista transversal | ID §3.2 |
| Resúmenes generados por el backend, sin agente | No conversa ni delega; llevaría a un motor de orquestación | ID §3.2 |
| Que el Manager actúe con tu sesión | Es darle la credencial maestra al modelo | ID §3.2 |
| Tratarlo como dueño en todas las lecturas | Sin límite por proyecto; incompatible con colaboradores | BR §2b |
| Limitar su alcance con instrucciones | No resiste un texto inyectado; el permiso lo impone el backend | ID §3.2 |
| Leer siempre a través de cada Architect | Cada lectura gasta un turno del otro lado | BR §2c, SP §5 |
| Planificador, tabla de eventos o cola de notificaciones nuevos | Duplican las esperas y su entrega | SP §4.3 |
| Usar la marca de lectura de tus temas como marcador del Manager | Te borraría tus «no leídos» | SP §2.1 |
| Despertar al Manager con cada evento | Unos 50 millones de tokens por día | SP §5 |
| Un campo «autorizado por la persona» que escriba el Manager | Autoridad fabricable | BR §4 |
| Cada usuario con su universo y permisos cruzados | Rompe el filtro por dueño y le da terminal a la colaboradora | ID §4.1 |
| Imagen de contenedor propia para el Manager | Lo caro es lo que corre, no la imagen | BR §1, §8 |

## 5. Cambios mínimos necesarios

**Sin modificar nada** (solo crear el agente y escribir sus instrucciones): conversar dentro de un
proyecto común, memoria nativa, modelo y esfuerzo configurables. No lee otros proyectos ni encarga. **[C]**

**Sin modificar el runtime de Claude, con cambios en la plataforma** (todo lo demás):

| Capa | Cambio | Tamaño | Entrega |
|---|---|---|---|
| Persistencia | Marca de Manager, lista de proyectos autorizados, marca de espacio personal | Chico | 8B |
| Backend | «Su proyecto o uno autorizado» en unos 10 controles de lectura | Mediano | 8B |
| Runner | Protocolo y skills compartidas según la marca del agente | Chico | 8B |
| CLI | Consulta agregada «qué cambió», con procedencia por línea | Chico a mediano | 8B |
| Frontend | Fila «Manager», lista de conversaciones e hilo, Ajustes, Memoria | Mediano | 8B |
| Backend | Pedido del Manager escrito en un tema del proyecto destino | Mediano | 8C |
| Backend + runner | Raíz legible y citada en el encabezado del destinatario | Chico | 8C |
| Persistencia | Origen de objetivo por mensaje y proyecto (corrige `origin-other-project`) | Chico, con migración | 8C |
| Backend + frontend | Lectura de la cadena por raíz, «Cómo llegó a esto», tarjeta de encargo | Chico + chico | 8C |
| Backend | Espera por hora, con tope diario | Mediano | 8D |
| Backend + frontend | «Resúmenes», horario de silencio, tipo de push del Manager | Chico + chico | 8D |

Los tamaños son los de BR §7 y UX §10. Nada de esto toca el adaptador ni el modelo.

**Herramientas del Manager.** El runner pone toda sesión en modo sin permisos (BR §1). Probé en un
directorio temporal, con Claude Code 2.1.328 y ese modo, una regla de denegación en la configuración del
proyecto: el comando denegado se rechazó y no se ejecutó **[M]**. Falta repetirlo dentro del adaptador
ACP, que trae su propia versión **[H]**. Sirve para quitar herramientas enteras (editar archivos, web); no
es una barrera de seguridad para el shell, donde un patrón se esquiva.

## 6. Identidad, autorización y aislamiento

Detalle en ID. En corto **[R]**:

- El alcance del Manager es su lista de proyectos, leída por el backend en cada pedido. Quitar un
  proyecto tiene efecto inmediato.
- El Manager no tiene autoridad propia. Lee y pide; no aprueba alcances, no responde preguntas, no cierra
  tareas, no accede a secretos, terminales ni infraestructura.
- La autoridad de un pedido es la del autor del mensaje que lo originó, que el backend conoce.
- Colaboradores: un solo universo de datos (el tuyo), con personas invitadas como miembros restringidos
  de proyectos concretos y un Manager con contenedor propio por persona (ID §4).

## 7. Comunicación interna privada

- **Privada para vos:** las consultas del Manager a otros agentes no aparecen en tu conversación; quedan
  plegadas en «Cómo llegó a esto» (UX §3).
- **Visible para el equipo:** un encargo se escribe en un tema del proyecto destino, donde el Architect lo
  convierte en tareas y vos podés seguirlo como cualquier tema (BR §3.3, UX §4).
- **Verificable:** el destinatario ve tus palabras literales, puestas por el backend, y no la paráfrasis
  del modelo (ID §3.4).
- **Sin eco:** el Architect no le informa progreso al Manager; el Manager lo lee del historial. La única
  respuesta es la automática, una por pedido (SP §6.2).
- **Contra duplicados:** antes de encargar, el Manager mira el tablero del proyecto y nombra la tarea
  existente. Es protocolo; ninguna protección del backend detecta dos encargos parecidos **[C]** (SP §6.2).

## 8. Sincronización y recuperación de contexto

- **Sin copias:** «qué cambió desde…» es una consulta sobre los historiales que la base ya escribe. Lo
  único propio del Manager es un marcador de pocos números en su disco (SP §2.1).
- **En los dos sentidos:** lo que encargues directo a un Architect aparece en la siguiente lectura del
  Manager, sin que nadie le avise (SP §7, prueba V2).
- **Procedencia:** cada línea sale etiquetada por su origen en la base: comprobado, lo dijiste vos, según
  un agente, dato viejo. La inferencia la escribe el Manager y se marca como tal (SP §2.2, UX §3).
- **Recuperación:** reinicios del backend y del runner, compactación y restauración de un respaldo están
  analizados; la regla es repetir antes que perder (SP §3).

## 9. Proactividad sin consumo permanente

Tres pasos separados (SP §4):

1. **Registrar:** ya ocurre, gratis.
2. **Activar al Manager:** solo por una hora programada (resumen, recordatorio) o por un mensaje tuyo.
   Nunca por evento. Tope sugerido: 6 activaciones propias por día; lo que exceda queda retenido.
3. **Notificarte:** las decisiones pendientes ya te llegan por push sin pasar por el Manager. El Manager
   suma un solo tipo de aviso, apagado por defecto salvo los recordatorios (UX §5).

«Proyecto detenido» es una consulta dentro del resumen, no un evento. El horario de silencio lo respeta
el Manager al programarse.

## 10. Experiencia y prototipo

Detalle en UX, con prototipo navegable y capturas de escritorio y teléfono (`shared:1148` a
`shared:1157`) **[M]**.

- Manager como primera fila de la navegación, por encima de Resumen y Proyectos.
- El chat es un tema sin destinatarios, con varias conversaciones.
- Tres piezas nuevas: procedencia por línea, «Cómo llegó a esto» y tarjeta de encargo.
- Lo que inicia el Manager va a una conversación fija, «Resúmenes».
- Agrego un estado que faltaba en UX §8: **sin cuenta conectada**. El Manager muestra «falta conectar la
  cuenta» con el mismo acceso que ya tienen los agentes, y tus mensajes quedan en cola.
- No se validó en un teléfono real ni con el teclado abierto.

## 11. Dependencias con las Etapas 7, 8.5 y 9

- **Etapa 7.** El turno es la unidad de costo y una sesión larga cuesta 3 a 4 veces más que una nueva
  **[M]** (SP §5). De ahí salen tres reglas del diseño: pocas activaciones, una consulta agregada por
  turno, y un protocolo propio sin lo de desarrollo. Lo que la Etapa 7 decida sobre contexto y skills bajo
  demanda se aplica al Manager sin rediseño.
- **Etapa 8.5.** Requiere antes: cerrar la salida de las sesiones a la red local (#814, bloqueante), el
  rol de colaboradora y la baja de usuarios, y ampliar «la persona» a más de un usuario (ID §4). El
  cifrado de variables de sesión (#763) bloquea solo si cada Manager recibe credenciales propias después
  de creado.
- **Etapa 9.** El Manager propone, el backend ejecuta con credenciales que guarda él, y vos aprobás. La
  Etapa 8 evita seis decisiones que lo impedirían (ID §5).

## 12. Riesgos

| Riesgo | Mitigación |
|---|---|
| **Intermediario engañado:** el Manager lee texto de muchos proyectos y puede escribirle a todos | Lista de proyectos, sin autoridad propia, secretos cerrados, tus palabras citadas por el backend, límite de rondas (ID §8) |
| **Progreso inventado** | Procedencia por línea desde la base; pruebas V4 del piloto (SP §7) |
| **Costo por contexto acumulado** | Conversaciones separadas, activaciones con tope, medirlo en el piloto (SP §5) |
| **Encargos duplicados** entre el Manager y un pedido directo tuyo | Protocolo: mirar el tablero antes de encargar; sin garantía del backend (SP §6.2) |
| **Seguimientos improductivos** hacia los Architects | Protocolo: no preguntar lo que el historial ya dice; medirlo (SP §6.2) |
| **Encargos que necesitan secretos** | Cerrado en el piloto; puede estorbar. Decisión P4 |
| **Residuo al revocar** un proyecto: el contexto y la memoria conservan lo leído | Reiniciar contexto y memoria; decirlo (ID §4.4) |
| **Privacidad aparente** de una colaboradora frente al dueño de la instalación | Avisarlo al invitar (ID §4.5) |
| **Salida a la red local** desde el contenedor del agente que más texto ajeno lee | Resolver #814 antes del piloto integral |
| **Espacio personal visible por error** en alguna lista de proyectos | Una prueba por cada lista; es el costo de la opción A |

## 13. Plan incremental

Propongo tres entregas de construcción y convertir 8E en la validación final, no en una entrega aparte.

| Paso | Qué entrega | Se valida con |
|---|---|---|
| **0. Laboratorio** (sin tocar el producto) | Confirmar la denegación de herramientas dentro del adaptador; redactar el protocolo del Manager; tres datos de producción de solo lectura | — |
| **8B. El Manager lee** | Espacio personal, lista de proyectos, lecturas, «qué cambió», fila y chat, memoria | SP §7: V2, V4, V5, V6 |
| **8C. El Manager encarga** | Pedido en el tema del proyecto, cita de origen, tarjeta de encargo, «Cómo llegó a esto», corrección de `origin-other-project` | V1, V3, V8 |
| **8D. El Manager avisa** | Espera por hora, «Resúmenes», silencio, push | V7 |
| **Piloto integral** (antes 8E) | Una o dos semanas de uso real con medición de costo y activaciones vacías | V8 con datos reales |

Cada entrega pasa por el camino habitual: rama de integración, revisión, validación y tu GO para producción.

**Datos de producción que faltan** (SP §8). Propongo pedirlos a operación en un único pedido de solo
lectura, que no publico hasta que lo autorices:

- cantidad de filas del historial de tareas y tiempo de recorrerlo para un período de 7 días;
- eventos por día de tablero y de esperas, por proyecto, en los últimos 30 días (solo conteos);
- memoria en reposo de una sesión de agente sin repositorio.

## 14. Alcance mínimo del primer piloto utilizable

**8B, y nada más:** un Manager para vos, con uno o dos proyectos autorizados, que responde por
conversación en qué está cada proyecto, qué cambió desde tu última consulta y qué te espera, con
procedencia en cada línea, y que recuerda tus preferencias.

- **Incluye:** varias conversaciones, búsqueda, adjuntos, escritorio y teléfono.
- **No incluye:** encargar, recordatorios, resúmenes programados, colaboradores.
- **Criterio de éxito:** durante una semana podés seguir los proyectos autorizados sin abrir sus chats, y
  el Manager no afirma ningún avance que la base no respalde.
- **Antes de construirlo** no hay un piloto útil sin backend: sin la lista de proyectos el Manager no lee,
  y desde un tema no puede consultar a otro equipo **[C]**. Lo único adelantable es el paso 0.

## 15. Decisiones que necesito de vos

Numeración única (entre paréntesis, la decisión original de cada documento).

| | Decisión | Recomendación |
|---|---|---|
| **P1** | ¿Dónde viven las conversaciones del Manager: espacio personal oculto o temas sin proyecto? (punto 3) | Espacio personal oculto |
| **P2** | ¿El Manager como agente con marca y lista de proyectos autorizados? (ID D1) | Sí |
| **P3** | ¿Una aprobación de alcance dicha en el chat del Manager vale como evidencia en el proyecto? (ID D2, BR §4) | No al principio: aprobás con la tarjeta |
| **P4** | ¿Un encargo del Manager puede usar los secretos del proyecto destino? (ID D3) | No en 8C; medir cuánto estorba y decidir |
| **P5** | ¿El Manager crea tareas en un proyecto o solo le pide al Architect? (ID D4) | Solo pide |
| **P6** | ¿Orden de entregas 8B lee → 8C encarga → 8D avisa, con 8E como validación? (punto 13) | Sí |
| **P7** | ¿Autorizás el paso 0 de laboratorio y el pedido de datos a operación? | Sí |
| **P8** | ¿Cerrar la salida a la red local (#814) antes del piloto integral y de 8.5? (ID D7) | Sí |
| **P9** | ¿La pantalla inicial en escritorio pasa a ser el Manager? (UX D1) | Sí |
| **P10** | ¿Resumen se queda? (UX D2) | Sí: no gasta turnos y funciona sin el Manager |
| **P11** | ¿Lo que inicia el Manager va a «Resúmenes», y el recordatorio adonde se pidió? (UX D3) | Sí |
| **P12** | ¿Push del Manager solo para recordatorios por defecto? (UX D4) | Sí |
| **P13** | ¿Etiquetas de procedencia siempre a la vista? (UX D5) | Sí |
| **P14** | ¿La memoria se corrige conversando, sin editor? (UX D6) | Sí |
| **P15** | ¿Nombre «Manager»? (UX D7) | Sí |
| **P16** | ¿Memoria personal: memoria nativa más el conocimiento del espacio personal? (ID D8) | Sí, si P1 es el espacio personal; si no, después del piloto |
| **P17** | 8.5: al dar de baja a una colaboradora, ¿su chat se borra o se archiva? ¿Se le avisa que administrás los datos? (ID D5) | Borrar; avisar al invitar |
| **P18** | 8.5: ¿con qué cuenta del modelo corre el Manager de una colaboradora y quién paga? (ID D6) | Sin recomendación técnica |

P1, P6 y P7 son las que hacen falta para seguir. Las demás pueden esperar a la entrega que las usa.

— `@architect` (Shared Terminal)
