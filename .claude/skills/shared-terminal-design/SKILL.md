---
name: shared-terminal-design
description: Cómo aplicar el sistema de diseño de Shared Terminal (DESIGN.md) al crear, cambiar, revisar o validar cualquier UI del frontend — CSS, componentes, textos, estados, responsive, móvil, accesibilidad o motion. Usala antes de tocar frontend/src/styles, components/, ui.ts o cualquier vista, y antes de dar por terminado un cambio visual.
---

# Shared Terminal — aplicar el sistema de diseño

`DESIGN.md` (raíz del repo) es la fuente de verdad; `frontend/src/styles/tokens.css` manda en los valores. Esta skill no repite sus reglas: dice qué leer y qué comprobar.

## Precedencia

`DESIGN.md` > esta skill > las skills externas (Impeccable, Emil, Unslop; registro en `docs/design/external-skills.md`). Si una recomendación externa contradice a DESIGN.md, gana DESIGN.md; si DESIGN.md debería cambiar, se propone (decisión + razón en §15). No se cambian funcionalidades, identidad visual ni flujos establecidos por reglas estéticas genéricas.

## Cuándo usarla

- Cualquier cambio que se vea: CSS, una vista, un componente, un texto de interfaz, un estado nuevo.
- Revisar un PR de frontend o validar una pantalla.
- Diseñar una pantalla o un flujo para que otro agente lo implemente.

No hace falta para cambios de backend ni de lógica sin efecto visible.

## Procedimiento

1. **Leé DESIGN.md §1 (principios), §14 (invariantes) y §16 (antipatrones)** siempre. Son cortos.
2. **Leé las secciones de tu tarea:**

   | Tarea | Secciones |
   |---|---|
   | CSS o un componente nuevo / cambiado | §3 Tipografía, §4 Colores, §5 Espaciado y capas, §6 Componentes |
   | Estados, carga, errores, señales, listas en vivo | §6 (stateBox, re-render), §7 Estados y señales, §13 Rendimiento percibido |
   | Navegación, rutas, layout | §8 Navegación, §9 Responsive |
   | Algo que se usa en el teléfono | §9, §10 Experiencia móvil |
   | Animación o transición | §12 Motion (tokens y recetas) |
   | Textos | §3 (Copy) |
   | Revisión o validación | §11 Accesibilidad + todo lo anterior que toque el cambio |

3. **Buscá antes de crear.** Usá `components/dialog.ts`, `components/actionMenu.ts`, `components/toast.ts`, `ui.ts` (`el`, `button`, `stateBox`, `syncChildren`), `.btn` / `.chip` / `.input` de `base.css`. Si algo no alcanza, extendé lo existente; un componente «parecido» es deuda.
4. **Si el archivo que tocás figura en DESIGN.md §18 (deuda)**, pagá la parte que está a tu alcance en ese PR y borrá la fila si queda cumplida. No abras un PR grande de limpieza.
5. **Si tu cambio contradice DESIGN.md**, no lo resuelvas en silencio: o seguís el documento, o proponés cambiarlo (decisión + razón en §15) y lo coordinás con @designer.
6. **Validá en la app renderizada** (Playwright o navegador sobre el mock del e2e): escritorio 1280×800 y teléfono 390×844, y además 360 px y 125 % de «Tamaño del texto» si el cambio toca texto o layout. No digas que viste una pantalla si solo leíste el código; no digas «Safari» o «iOS» si solo corriste Chromium.

## Checklist antes de dar por terminado un cambio de UI

- [ ] Sin colores, radios, familias ni `font-size` literales; nada por debajo de `--fs-xs`; tamaños en rem.
- [ ] Una sola acción `.primary` por superficie; destructivo con `.danger`; enlaces en acento.
- [ ] Cada estado resuelto: hover (solo puntero fino), foco visible, deshabilitado con razón, cargando, vacío, error.
- [ ] Teclado: se llega con Tab, Escape cierra, el foco vuelve; flechas en menús y segmentados.
- [ ] Táctil: áreas ≥ 44 px (nunca < 40), inputs a 16 px, hover solo bajo `(hover: hover) and (pointer: fine)`, `:active` visible; teclado abierto probado si hay compositor o formulario.
- [ ] Sin desborde horizontal a 360 px; truncado previsto; 125 % sin superposiciones.
- [ ] Contraste ≥ 4.5:1 en todos los fondos donde aparece el texto (fila seleccionada incluida); el color no es la única señal.
- [ ] Motion: solo los tokens `--dur-*` / `--ease-*` de §12; solo `transform`/`opacity` (o `background`/`box-shadow` en resaltes), ≤ 300 ms, nada en cambios de vista ni acciones de teclado, `prefers-reduced-motion` respetado.
- [ ] Datos al límite: `@agente` de 32, proyecto de 80, tema de 120, sesión de 64; ninguna acción se sale de la pantalla; errores con el estado único (sin texto crudo ni en inglés).
- [ ] `e2e/terminal-invariant.spec.ts`, `e2e/a11y.spec.ts` y las capturas (`e2e/__screenshots__/`, regeneradas dentro de la imagen de Playwright si el cambio es intencional) en verde.
- [ ] Capturas antes/después en el PR para todo cambio visible.

## Invariantes (detalle en DESIGN.md §14)

- Ningún cambio de vista envía `resize` ni abre un WebSocket; nunca `display: none` sobre el terminal (usar `inert` / `visibility`).
- Nada le quita al terminal el foco, la selección o el scroll; escribir (terminal y compositor) sin latencia añadida.
- `textContent` siempre, nunca `innerHTML` con datos. Sin framework ni librerías de animación o componentes sin justificación escrita.
