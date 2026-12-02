---
name: shared-terminal-design
description: Cómo aplicar el sistema de diseño de Shared Terminal (DESIGN.md) al crear, cambiar, revisar o validar cualquier UI del frontend — CSS, componentes, textos, estados, responsive, móvil, accesibilidad o motion. Usala antes de tocar frontend/src/styles, components/, ui.ts o cualquier vista, y antes de dar por terminado un cambio visual.
---

# Shared Terminal — aplicar el sistema de diseño

`DESIGN.md` (raíz del repo) es la fuente de verdad; `frontend/src/styles/tokens.css` manda en los valores. Esta skill no repite sus reglas: dice qué leer, qué comprobar y cómo informar. Cada regla tiene un ID (`TYP-2`, `CMP-4`, `INV-1`…): citalo en el PR y en la revisión en vez de parafrasearla. Tope de esta skill: ~80 líneas.

## Precedencia

`DESIGN.md` > esta skill > las skills externas (Impeccable, Emil, Unslop; registro en `docs/design/external-skills.md`), DEC-18. Si una recomendación externa contradice a DESIGN.md, gana DESIGN.md; si DESIGN.md debería cambiar, se propone como borrador en §15. No se cambian funcionalidades, identidad visual ni flujos por reglas estéticas genéricas. Una sola auditoría por pantalla (DEC-19): Unslop y Emil le aportan su lista, no informes aparte.

## Procedimiento

1. **Leé DESIGN.md §1 (principios), §14 (`INV`) y §16 (antipatrones)** siempre.
2. **Leé las secciones de tu tarea:**

   | Tarea | Secciones |
   |---|---|
   | CSS o un componente nuevo / cambiado | §3 `TYP`, §4 `COL`, §5 `SPC`, §6 `CMP` (la ficha y la tabla «patrón crudo → componente») |
   | Estados, carga, errores, señales, listas en vivo | §6 `CMP-7`, `CMP-12`; §7 `STA`; §13 `PRF` |
   | Navegación, rutas, layout | §8 `NAV`, §9 `RSP` |
   | Algo que se usa en el teléfono | §9 `RSP`, §10 `MOB` |
   | Animación o transición | §12 `MOT` |
   | Textos | `TYP-7` |
   | Revisión o validación | §11 `A11Y` + todo lo anterior que toque el cambio |

3. **Buscá antes de crear.** La tabla «patrón crudo → componente» de §6 dice qué usar en lugar de qué. Si algo no alcanza, extendé lo existente; un componente «parecido» es deuda.
4. **Si el archivo que tocás figura en §18**, pagá la parte a tu alcance en ese PR, borrá la fila si queda cumplida y, si es una excepción de `lint:design`, bajá su «Máximo» o borrá la fila.
5. **Si tu cambio contradice DESIGN.md**, no lo resuelvas en silencio: seguí el documento o proponé cambiarlo (decisión en §15) y coordinalo con @designer.
6. **Validá en la app renderizada** (Playwright o navegador sobre el mock del e2e): escritorio 1280×800 y teléfono 390×844, y además 360 px y 125 % si el cambio toca texto o layout.

## Cómo se informa una validación

Cada punto del checklist se informa como **verificado** (lo viste renderizado o lo prueba un test que corriste), **necesita trabajo** (con el ID de la regla y la evidencia) o **no inspeccionado**. Lo que no probaste nunca cuenta como aprobado: no digas que viste una pantalla si solo leíste el código, ni «Safari» o «iOS» si solo corriste Chromium.

## Cuándo consultar al owner

Se le pregunta por: identidad visual, flujos establecidos, eliminar o agregar funciones, arquitectura, dependencias nuevas y riesgos (datos, seguridad). Una pregunta por vez, con una recomendación. El resto se resuelve con DESIGN.md, el código, los tests y el navegador.

## Checklist antes de dar por terminado un cambio de UI

- [ ] `TYP-1`, `TYP-2`, `COL-1`, `SPC-4`: sin colores, radios, familias ni `font-size` literales; nada por debajo de `--fs-xs`; tamaños en rem. `lint:design` en verde (cuando exista).
- [ ] `CMP-1`, `CMP-2`: una sola acción `.primary` por superficie; destructivo con `.danger`; enlaces en acento.
- [ ] `STA-1`…`STA-9`: hover (solo puntero fino), presionado, foco visible, deshabilitado con razón, cargando, vacío, error, éxito.
- [ ] `A11Y-2`, `A11Y-3`: se llega con Tab, Escape cierra, el foco vuelve; flechas en menús y segmentados.
- [ ] `SPC-3`, `MOB-4`, `MOB-5`: áreas ≥ 44 px (nunca < 40), inputs a 16 px, `:active` visible; teclado abierto probado si hay compositor o formulario (`MOB-2`).
- [ ] `RSP-3`, `RSP-4`: sin desborde horizontal a 360 px; truncado previsto; 125 % sin superposiciones; datos al límite (`@agente` de 32, proyecto de 80, tema de 120, sesión de 64).
- [ ] `A11Y-1`, `COL-3`: contraste ≥ 4.5:1 en todos los fondos donde aparece el texto; el color no es la única señal.
- [ ] `MOT-2`…`MOT-7`: solo tokens de §12; solo `transform`/`opacity`; ≤ 300 ms; nada en cambios de vista ni acciones de teclado; reduced-motion respetado.
- [ ] `CMP-7`: errores con el estado único, sin texto crudo ni en inglés.
- [ ] `INV-1`, `A11Y-9`: `e2e/terminal-invariant.spec.ts`, `e2e/a11y.spec.ts` y las capturas (`e2e/__screenshots__/`, regeneradas dentro de la imagen de Playwright si el cambio es intencional) en verde.
- [ ] Capturas antes/después en el PR para todo cambio visible.

## Invariantes (detalle en DESIGN.md §14)

- `INV-1`, `INV-2`: ningún cambio de vista envía `resize` ni abre un WebSocket; nunca `display: none` sobre el terminal (`inert` / `visibility`).
- `INV-3`, `INV-4`: nada le quita al terminal el foco, la selección o el scroll; escribir sin latencia añadida.
- `INV-6`, `INV-7`: `textContent` siempre, nunca `innerHTML` con datos. Sin framework ni librerías de animación o componentes sin justificación escrita.
