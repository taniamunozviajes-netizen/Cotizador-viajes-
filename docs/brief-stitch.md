# Brief para Stitch — Rediseño del Cotizador Travel One

> Prompts listos para pegar. Derivados de `AUDITORIA-UX-ARQUITECTURA.md` (secciones E, F, I, M)
> y del prototipo de referencia en `docs/prototipo-rediseno.html`.

---

## 0 · Estado de la conexión (leer primero)

`claude mcp get stitch` devuelve hoy:

```
Status: ! Connected · tools fetch failed
Issue:  can't resolve reference #/$defs/ScreenInstance from id #
```

**No es un problema de autenticación ni de configuración.** La key funciona y el servidor
conecta y responde. Lo que falla es que **el JSON Schema de una de las tools de Stitch está mal
formado**: declara un `$ref` a `#/$defs/ScreenInstance` que no se resuelve desde la raíz del
esquema. El cliente descarta el set de tools completo por eso, y por lo tanto Stitch queda
inutilizable como MCP.

> Diagnóstico previo, corregido: en la primera pasada supuse que el header estaba mal
> (`X-Goog-Api-Key` vs `Authorization: Bearer`) porque el token no tenía forma de API key
> `AIza…`. Era incorrecto — el detalle del error lo descarta.

**Qué se puede hacer:**

- Nada del lado de la config. No hay header, scope ni URL que arregle un esquema inválido.
- Reintentar cada tanto: es un bug del servidor de Google y puede resolverse sin aviso.
- Mientras tanto, usar **Stitch por su interfaz web** y pegar ahí los prompts de las
  secciones 2–6 a mano.
- La referencia visual ya existe y no depende de Stitch: `docs/prototipo-rediseno.html`.

**Nota de higiene:** hoy hay dos entradas `stitch` registradas, una en scope *user* y otra en
scope *local* de este proyecto, ambas con el mismo resultado. Para dejar una sola:

```bash
claude mcp remove stitch -s local
```

Y recordar que un MCP recién agregado **no aparece en la sesión en curso**: los servidores se
cargan al arrancar, así que hay que reiniciar Claude Code.

---

## 1 · Contexto de marca (prefijo para todos los prompts)

```
Internal B2B travel-quoting tool for a travel agency. Desktop-first (1440px).
Monochrome design system: warm off-white ground #f4f3f1, white surfaces #ffffff,
near-black ink #0b0b0a, borders #e3e1dc. No brand color, no gradients, no emoji.
Typography: Public Sans (UI) + IBM Plex Mono (all numbers, tabular).
Generous radii (12-20px), flat surfaces, hairline borders, minimal shadow.
Dense but calm - this is a professional tool operated all day, not a consumer OTA.
All prices in USD with tabular figures. Spanish (Argentina) UI copy.
```

---

## 2 · Pantalla principal — el workspace de 3 zonas

```
Design a desktop workspace screen (1440x900) for a travel quote builder.

Three persistent zones:

1. TOP - two stacked bars, both sticky:
   - App bar (54px): wordmark "TRAVEL ONE", breadcrumb "Pérez · Brasil octubre",
     a subtle "Guardado 14:32" status with a small dot, a ⌘K key hint,
     settings and theme icon buttons on the right.
   - Context bar (46px): the search summary as inline text, NOT a form -
     "EZE → GIG, SSA, GRU · desde 20 sep, ventana 30 d · 7-10 noches · 2 adultos · POS US"
     with an "Editar búsqueda" pill button on the far right.

2. CENTER - the canvas, the only scrolling region.
   A pill tab row at the top: "Explorar" (active) / "Comparar destinos" / "Vuelos".
   Below it, a price heatmap grid (see prompt 3).

3. RIGHT - a 316px sticky rail titled "COTIZACIÓN", never scrolls away:
   - A "Vuelo" slot card: "EZE → GIG · LATAM", meta line
     "20 sep · directo · 9h 40 · ida y vuelta", price "US$ 1.240" in mono.
   - A "Hotel" slot card: "Windsor Copa · 4★", "27 sep · 7 noches · 2 huéspedes",
     "US$ 970".
   - An empty dashed "Traslados — Sin agregar" slot.
   - Three summary lines: Neto US$ 1.768 / Margen 25% US$ 442 (green) / Redondeo US$ 0.
   - A solid black total box: label "TOTAL AL CLIENTE", sublabel "2 pasajeros · USD",
     and the amount "2.210" large in mono, white on black.
   - Two buttons side by side: "Vista previa" (filled) and "Guardar" (outlined).

The total must be visible without any scrolling. That is the point of the layout.
```

---

## 3 · El cuadro — heatmap salida × duración

```
Design a price heatmap grid for a travel tool.

Rows = departure dates (8 rows: "sáb 20 sep" through "sáb 27 sep", weekday small
and uppercase above the date). Columns = number of nights (7, 8, 9, 10, 11).
Each cell shows a price in mono tabular figures plus a tiny quality line
("directo" or "1 esc") underneath. Cells are ~74x46px, radius 9px.

CRITICAL - the color scale:
Use a MONOTONIC 5-step grey ramp where DARKER = CHEAPER, binned by quantile:
  #121211 (cheapest 20%) → #a8a49b → #cfccc5 → #e8e6e1 → #ffffff (most expensive 20%).
Text color flips to white on the two darkest steps.
The single cheapest cell gets a 2px accent ring - it does NOT leave the ramp.
Cells with a verified sellable price get a 3px green bottom border (#2f6250).
Cells with no data are dashed outlines with an em dash.

Above the grid, a one-line scale legend:
  "US$ 1.180" ▬▬▬▬▬ (the 5-step ramp as a small 132x9px bar) "US$ 2.640"
  then "mediana US$ 1.520" in muted text.

The row header column is sticky on horizontal scroll, with a soft right-edge shadow.
Below the grid, a single-line legend - never a paragraph.
```

---

## 4 · El bot — línea de progreso

```
Design a single-line live status bar for a background research agent,
inside a travel quoting tool. Not a chat, not a log.

One rounded rectangle (radius 13px, white surface, 1px accent-tinted border,
about 11px vertical padding) containing, left to right:
  - a small circular spinner (15px)
  - text: "Explorando SSA · movida 3 de 8 · mejor hasta ahora US$ 2.210"
    where "SSA" and "3" are semibold and the price is green semibold mono
  - a thin determinate progress bar (4px tall, pill shaped, ~38% filled, black fill)
  - a quiet text button "Ver detalle"
  - an outlined button "Detener"

The stop button is essential - this operation is metered and takes about 50 seconds.
No API call counts, no elapsed milliseconds, no algorithm names in this bar.
```

---

## 5 · El research — tabla de comparación

```
Design a destination comparison table for a travel quoting tool.

Columns: Destino | Total v+h | Vuelo | Hotel | Escalas | Duración | Salida | (action)
Header row: 10.5px uppercase letterspaced muted labels, hairline bottom border,
numeric columns right-aligned. All figures in IBM Plex Mono, tabular.

Three rows:
  GIG ★ oportunidad | 2.210 | 1.240 | 970 | directo  | 9h 40 | 20 sep · 7n | [Cotizar]
  SSA               | 2.380 | 1.390 | 990 | 1 escala | 12h 10| 22 sep · 7n | [Cotizar]
  GRU               | 2.640 | 1.520 | 1.120| directo | 8h 55 | 21 sep · 8n | [Cotizar]

The first row is selected (soft tint) and expanded: beneath it, a row of three small
option cards showing alternative flight+hotel combos for that destination
(price large in mono, two muted meta lines each).
Only the selected row's action button is filled; the others are outlined.

Below the table, a DOT PLOT (not bars) on a single shared horizontal axis
labelled 2.100 and 2.700, with three dots placed proportionally at
2.210 (filled black), 2.380 and 2.640 (muted grey), each with the destination
code above it and the value above that. Thin axis line with end ticks.

Do not use bar charts here - the values are close together and bars from zero
would flatten the difference that matters.
```

---

## 6 · Copiloto (drawer) — opcional, fase 4

```
Design a right-side docked drawer (420px) for an AI copilot inside a travel
quoting tool. It PUSHES the content, it does not float over it.

Header: "Copiloto" with a pin toggle and a close X.
Body: a single conversation thread, agency-side messages right-aligned in a
soft tinted bubble, assistant messages left-aligned on the plain surface.

The key element - an inline PROPOSAL CARD in the thread:
  a bordered card reading
    "Probé 3 días antes → US$ 1.240 (−US$ 240)"
    "1 escala · 14h · confirmado"
  with three buttons: [Aplicar] (filled) [Ver] [Descartar] (both outlined).

Proposals are diffs with evidence and a price, never paragraphs of prose.
Bottom: a single text input with a send button.
```

---

## 7 · Orden sugerido

1. Prompt 2 (workspace) — define el marco; todo lo demás vive adentro.
2. Prompt 3 (cuadro) — el arreglo de mayor impacto visual.
3. Prompt 5 (research) — el arreglo de mayor impacto en la tarea.
4. Prompt 4 (bot) — chico y rápido.
5. Prompt 6 (copiloto) — recién cuando el layout esté cerrado (fase 4 del roadmap).
