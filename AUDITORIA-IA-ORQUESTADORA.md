# Auditoría — Cotizador Rápido de Travel One → IA Orquestadora

**Fecha:** 2026-08-31
**Alcance:** auditoría profunda del sistema actual + gap contra la visión de "agente de cotización". **Sin implementar código.**
**Fuente de verdad:** el código del repo (verificado archivo por archivo). Los `.md` de planificación se usaron solo como pistas, no como estado.
**Estado de salud al momento de auditar:** `tsc --noEmit` limpio · **242 tests verdes** (36 archivos vitest).

> **Veredicto en una línea:** el sistema NO es "un buscador con IA superficial". Ya tiene un **motor determinista sólido** (multi-proveedor, descubrimiento por duración, scoring reproducible en USD, FX, procedencia, MCP). Lo que falta para ser **orquestador** no es el cerebro numérico —está— sino la **capa de agencia**: un plan de búsqueda que la IA ejecute con herramientas, un **estado de cotización** de primera clase, conversación multi-turno, y la unión vuelo+hotel como un paquete real. Hoy la IA vive "en los bordes" (interpreta brief → pesos, y narra el ranking); no *hace* la búsqueda.

---

## 1. Resumen ejecutivo

El Cotizador es una app **Next.js 15 (App Router) + TypeScript + Zod**, keys solo en server, con dos sidecars Python (FastAPI) para Google Flights (`fli`, :8791) e ITA Matrix (`itamx`, :8790). Vitest como test runner. No hay base de datos: todo el estado vive en memoria del cliente (`page.tsx`) y en caches TTL en server.

**Lo que está muy bien construido (conservar):**
- **Capa multi-proveedor de vuelos** con contrato de capacidades explícito (`FlightCapabilities`) y decorador central de anotación (procedencia + USD) en el `registry`. 6 proveedores: Ignav y LiteAPI (reservables), itamx/gflights/searchapi/apify (referencia).
- **Motor de descubrimiento por duración** (`discovery.ts`): grilla `salida × noches`, multifuente por celda, top-K vendible, 3 estados de celda, normalización de moneda. Es el modelo correcto para el caso real de la agencia.
- **Motor de scoring determinista** (`src/lib/scoring/`): sub-scores 0..1 min-max en USD, pesos %, restricciones duras como filtros, 4 rankings nombrados reproducibles (Cheapest / Best Value / Best Schedule / Best Overall), cap premium +25%, nivel paquete. **Este es el núcleo correcto y ya existe.**
- **Normalización a USD + FX** (`pricing/fx.ts`) y **procedencia** (`confidence: estimated|confirmed`, `kind`, `fetchedAt`, `priceUsd`) en cada `FlightResult`.
- **Capa IA en los bordes** (`src/lib/ai/`): `parseBrief` (brief→pesos+restricciones), `explain` (narra el ranking) — ambas con **fallback determinista** y **guarda anti-alucinación** (FactSheet cerrado + validación numérica).
- **MCP standalone** (`mcp-server/index.mjs`) que envuelve la API HTTP con 4 tools. "Dos superficies, un cerebro".
- **Orquestador de resiliencia** (`dateSearchOrchestrator.ts`): breaker + métricas + timeout backstop para las rutas de fecha.

**Los gaps estructurales (lo que impide el salto a orquestador):**
1. **No hay estado de cotización de primera clase.** Todo es `useState` suelto en `page.tsx` (~15 estados). No existe `QuoteSession`. La IA no tiene un objeto de sesión que leer/mutar.
2. **La IA no orquesta: aconseja.** `parseBrief` y `explain` son funciones de un turno. No hay bucle agente (interpretar → planificar → llamar tools → re-buscar → comparar → decidir). El "plan de búsqueda" lo arma `page.tsx` con `if/else` sobre el modo del formulario, no la IA.
3. **Vuelo y hotel no forman un paquete.** El scoring soporta hotel a nivel candidato (`hotelStars`/`hotelPriceUsd`), pero **nada construye candidatos-paquete**: hoteles y vuelos se buscan por separado, se seleccionan a mano, y `QuoteSummary` solo suma dos números (y ni siquiera si difieren de moneda). No hay reconciliación vuelo↔hotel por fechas/noches.
4. **El presupuesto es un resumen en pantalla, no un artefacto.** `QuoteSummary` no es serializable, no tiene condiciones tarifarias, no persiste, y el export está fuera de alcance por pedido.
5. **Cascadas de ruta duplicadas.** Aunque existe `dateSearchOrchestrator`, cada ruta (`calendar`/`matrix`/`discovery`) arma su propia cascada de fuentes. No hay UN motor de descubrimiento que reciba `forma + fuentes` como parámetros.
6. **Fuentes de referencia frágiles/caras.** gflights está *walled* por Google (documentado, externo); ITA es lento (~36-55s) y su calendario nativo **sobreestima** (el `minPrice` del calendario es estimado, +3-24% sobre la tarifa real). Ignav (fan-out) es la única fuente confiable hoy y es **paga por celda**.

**Recomendación de rumbo:** NO reescribir. **Consolidar** el motor de descubrimiento en una primitiva única, **introducir `QuoteSession`** como estado central, y **elevar la IA** de "asesor de un turno" a "orquestador con tools + bucle + estado". El 70% de las piezas ya existen; el trabajo es de *cableado y elevación*, no de construcción.

---

## 2. Arquitectura actual

### 2.1 Capas reales (de fuera hacia adentro)

```
UI (React client, page.tsx = 1 God-component)
  ├── SearchForm  (modo: search | calendar; submodo: month | matrix | afinar)
  ├── FlightCalendar / DiscoveryGrid / FlightMatrix   (3 grillas de fecha)
  ├── ScoringPanel  ← aquí vive la "IA" de la UI (brief→pesos, explicar)
  ├── FlightResults / HotelResults
  └── QuoteSummary  (suma vuelo+hotel en pantalla)
        │  fetch()
        ▼
API HTTP (App Router, /api/*)
  ├── /api/flights            → multiSearch (fan-out combos, reservables)
  ├── /api/flights/calendar   → cascada 1-D
  ├── /api/flights/discovery  → grilla salida×noches (mes / ±flex)
  ├── /api/flights/matrix     → matriz ida×vuelta (huérfana en UI salvo calMode=matrix)
  ├── /api/flights/score      → motor de scoring (server-side, autoritativo)
  ├── /api/ai/parse-brief     → brief → PreferenceProfile
  ├── /api/ai/explain         → RankingResult → narrativa
  ├── /api/hotels             → LiteAPI + markup
  └── /api/flights/providers  → catálogo de capacidades + salud
        │
        ▼
Dominio (src/lib)
  ├── flights/providers/*   (6 providers + registry + annotate)
  ├── flights/discovery.ts  (motor salida×duración)
  ├── flights/score.ts      (calidad de vuelo a nivel celda — distinto de scoring/)
  ├── scoring/*             (motor multi-criterio determinista, USD)
  ├── ai/*                  (parseBrief, explain, factsheet, openrouter)
  ├── pricing/*             (markup, fx)
  ├── hotels/*              (client LiteAPI + markup)
  └── flights/dateSearchOrchestrator.ts, metrics.ts, aggregate.ts
        │
        ▼
Fuentes externas
  ├── Ignav (REST, reservable)      ── vía HTTP directo
  ├── LiteAPI/Nuitée (hoteles+vuelos)── vía HTTP directo
  ├── gflights sidecar :8791 (fli)  ── walled por Google
  ├── itamx sidecar :8790 (ITA)     ── lento, estimado
  ├── SearchApi / Travelpayouts     ── referencia/calendario
  └── Apify (scraper pago)          ── fallback, off por default
```

### 2.2 God-nodes (del grafo de conocimiento)

`FlightSearchParams` (39 edges), `shiftDateStr()` (28), `agencyConfig()` (26), `POST()` (20), `cached()` (18), `FlightProvider` (18). Confirma que el **contrato de búsqueda de vuelos** y la **config de agencia** son los ejes del sistema. Sin ciclos de import detectados.

### 2.3 Observaciones de arquitectura

- **Fortaleza:** separación limpia providers-hoja / orquestación / anotación central. El híbrido (gflights→SearchApi) vive en el registry, no escondido en el provider. Correcto.
- **Deuda:** `page.tsx` es un God-component (532 líneas) que mezcla estado, wiring de 4 modos de búsqueda, resolución de links, y selección. Es el punto de mayor fricción para introducir IA orquestadora.
- **Duplicación conceptual:** hay **DOS** nociones de "score" — `flights/score.ts` (calidad de vuelo por celda del calendario, `DEFAULT_SCORE_WEIGHTS`) y `scoring/engine.ts` (motor multi-criterio del panel). Cumplen roles distintos pero comparten vocabulario; conviene unificar o renombrar para no confundir a la IA futura.

---

## 3. Arquitectura objetivo

Las 9 capas del brief son correctas y **el proyecto ya tiene 6 de ellas** (parcial o completo). Objetivo:

```
1. INTENCIÓN         brief NL → QuoteIntent estructurado     [PARCIAL: parseBrief da pesos, no intención completa]
2. PLAN DE BÚSQUEDA  intención → forma + fuentes + ventana    [FALTA: hoy lo decide el form/page.tsx]
3. DISCOVERY         primitiva única salida×duración multi-fuente [EXISTE: discovery.ts, pero 3 rutas separadas]
4. NORMALIZACIÓN     USD + procedencia + calidad              [EXISTE: annotate + fx + confidence]
5. RECONCILIACIÓN    dedup + vuelo↔hotel como paquete         [PARCIAL: dedup sí; paquete NO]
6. FILTRADO          restricciones duras                      [EXISTE: passesConstraints]
7. SCORING           4 rankings reproducibles USD             [EXISTE Y SÓLIDO: scoring/engine.ts]
8. ORQUESTACIÓN IA   bucle: interpretar→plan→tools→comparar→decidir→explicar [FALTA el bucle]
9. PRESUPUESTO       artefacto serializable, no solo pantalla [FALTA]
```

**Principio rector (ya adoptado por la usuaria, mantener):** *IA en los bordes, motor determinista en el núcleo.* La IA elige **qué buscar y qué priorizar** y **explica**; el sistema **busca, precia, filtra y rankea**. La IA nunca es fuente de verdad de precio/FX/booking.

---

## 4. Gap entre actual y objetivo

| Capacidad objetivo | Hoy | Gap | Prioridad |
|---|---|---|---|
| Interpretar brief → intención completa (origen, destino, ventana, noches, pax, restricciones) | `parseBrief` extrae pesos+restricciones, **no** ruta/fechas/pax | Extender a `QuoteIntent` completo | P1 |
| Plan de búsqueda decidido por IA | Lo decide el formulario (`mode`/`calMode`) | Tool-calling: la IA elige forma+fuentes | P1 |
| Motor de descubrimiento único (una primitiva, presets) | 3 rutas con cascadas propias | Consolidar en 1 motor parametrizable | P1 |
| Multi-turno con estado | 0 — cada búsqueda resetea `useState` | Introducir `QuoteSession` + reducer | P1 |
| Paquete vuelo+hotel real | Selección manual + suma en pantalla | `PackageCandidate` + reconciliación fechas | P1 |
| IA que llama tools en bucle | Funciones de 1 turno | Loop agente sobre la tool-layer (ya semi-lista para MCP) | P2 |
| Presupuesto como artefacto | `QuoteSummary` en pantalla | `Quote` serializable (+ export cuando se pida) | P2 |
| Fechas flexibles = capacidad real | ✔ (`discovery.ts` mes×noches) | Solo falta cablearlo al plan de IA | — (ya está) |
| Restricciones duras vs preferencias | ✔ (`Constraints` vs `Weights`) | — | — (ya está) |

---

## 5. Problemas encontrados (verificados en código)

**P0 — bloquean la nueva arquitectura**
- **P0.1 — No existe estado de cotización.** `page.tsx` guarda vuelo/hotel/grillas en `useState` independientes. Cualquier IA orquestadora necesita un objeto `QuoteSession` mutable y observable. *Sin esto, no hay multi-turno ni "modificá solo el hotel".*
- **P0.2 — La IA no tiene bucle ni acceso a tools desde el web.** `parseBrief`/`explain` son un-turno, invocadas por click. El MCP sí expone tools, pero solo para Claude Desktop; la app web no tiene un runner agente. *"Armame un viaje…" hoy no dispara ninguna búsqueda.*

**P1 — necesarios para el salto**
- **P1.1 — Paquete vuelo+hotel inexistente.** `scoring` soporta hotel pero nadie arma candidatos-paquete ni reconcilia fechas (check-in = ida, check-out = vuelta, noches = duración). `QuoteSummary` ni suma si difieren de moneda.
- **P1.2 — Tres cascadas de ruta duplicadas** (`calendar`/`matrix`/`discovery`). `dateSearchOrchestrator` existe pero no unifica la *selección de forma+fuentes*; cada ruta la rearma.
- **P1.3 — Doble concepto de "score"** (`flights/score.ts` vs `scoring/`). Riesgo de confusión al exponer a la IA.
- **P1.4 — `parseBrief` no captura la intención de viaje** (solo pesos/restricciones). Origen, destino, ventana, noches, pax siguen viniendo del formulario.

**P2 — mejoras importantes**
- **P2.1 — Presupuesto no serializable / sin condiciones tarifarias** (equipaje, reembolsable, cambios, validez de tarifa).
- **P2.2 — Calidad de vuelo solo en camino reservable** (Ignav). El sweep nativo (ITA/gflights) no trae escalas/duración → celdas sin badges de calidad.
- **P2.3 — FX manual con refresh opcional.** Correcto como piso, pero sin tabla fresca se excluyen candidatos (riesgo de "vacío" silencioso).

**P3 — pueden esperar**
- **P3.1 — gflights walled** (externo, no bug). Fallback SearchApi/Apify cableado.
- **P3.2 — ITA lento + calendario estimado.** Documentado; usar `/search` para re-preciar la fecha elegida (ya anticipado en código).
- **P3.3 — IDs duplicados de LiteAPI** (React key) — flag preexistente.
- **P3.4 — MCP: 3 vulns transitivas high** en el SDK (no se corrió `audit fix --force`).

---

## 6. Qué conservar (no tocar)

- `src/lib/scoring/*` — motor determinista. **Es el núcleo correcto.** Solo extender a paquete.
- `src/lib/flights/providers/*` + `registry.ts` + `annotate.ts` — capa multi-proveedor con capacidades. Excelente diseño.
- `src/lib/flights/discovery.ts` — modelo salida×duración. Es la primitiva base del motor unificado.
- `src/lib/pricing/*` (markup, fx) — determinista y trazable.
- `src/lib/ai/factsheet.ts` — guarda anti-alucinación (FactSheet cerrado + validación numérica). Patrón a **reusar** para toda salida de IA.
- `dateSearchOrchestrator.ts` + `metrics.ts` — resiliencia. Ampliar, no reemplazar.
- `mcp-server/index.mjs` — la tool-layer. **Es el embrión de la orquestación**: las mismas 4 tools que expone a Claude Desktop son las que un runner agente interno debería llamar.

---

## 7. Qué refactorizar

1. **`page.tsx` → separar estado de presentación.** Extraer un `QuoteSession` + reducer/store (Context o Zustand). El componente queda de vista; el estado se vuelve orquestable por IA.
2. **Unificar las 3 rutas de fecha en UN motor de descubrimiento** que reciba `{ forma, fuentes, ventana }` como parámetros (la "primitiva única con presets" ya acordada en `AUDITORIA-CALENDARIO-MATRIX.md`). `calendar`/`matrix`/`discovery` pasan a ser presets.
3. **Renombrar/absorber `flights/score.ts`** dentro del vocabulario de `scoring/` (o marcar claramente "calidad de celda" vs "ranking de opciones").
4. **Extender `parseBrief` → `parseIntent`**: además de pesos/restricciones, extraer ruta, ventana de salida, rango de noches, pax, presupuesto. Mismo patrón (LLM→Zod→fallback heurístico).
5. **Elevar `explain`/`parseBrief` a una tool-layer común** (interna web + MCP) con un runner agente por encima.

---

## 8. Qué eliminar

- Poco código muerto real. Candidatos a **retirar o consolidar**, no borrar a ciegas:
  - `/api/flights/cheapest` — la UI ya no lo usa (lo dice la memoria; confirmado: `page.tsx` no lo llama). Mantener si el MCP/otros lo necesitan; si no, deprecar.
  - Duplicación `flights/score.ts` vs `scoring/` — consolidar (ver §7.3).
  - Scripts de probe en `services/itamx-sidecar/probe_*.py` — diagnósticos puntuales; archivar fuera de `src` para no ensuciar el grafo.
- **No eliminar** la matriz ida×vuelta ni el ±flex: son **presets válidos** de la primitiva única (decisión ya tomada).

---

## 9. Qué falta (construir nuevo)

1. **`QuoteSession`** — modelo de estado de cotización (ver §12).
2. **`QuoteIntent`** — intención estructurada que produce la IA desde el brief.
3. **`SearchPlan`** — forma + fuentes + ventana que la IA decide y el motor ejecuta.
4. **`PackageCandidate` + reconciliación** vuelo↔hotel (fechas, noches, moneda).
5. **Runner agente interno** (bucle tool-calling) para la web, reusando la tool-layer del MCP.
6. **`Quote`** — presupuesto serializable con condiciones tarifarias (export cuando se pida).
7. **Tools nuevas**: `create_quote` / `update_quote` / `compare_options` / `get_hotel_details` (ver §11).

---

## 10. Modelo propuesto de IA orquestadora

**Forma: IA en los bordes con bucle de herramientas; núcleo determinista.**

```
brief NL
   │
   ▼  [IA · parseIntent]  ──► QuoteIntent {ruta, ventana, noches, pax, pesos, restricciones, presupuesto}
   │
   ▼  [IA · planSearch]   ──► SearchPlan {forma: mes×noches, fuentes: [ignav, itamx-ref], ventana}
   │
   ▼  [SISTEMA · tools]   ──► explore_dates → search_flights (top-K) → search_hotels
   │        (bucle: la IA puede re-buscar si el mejor queda fuera de presupuesto)
   │
   ▼  [SISTEMA · reconcile+score] ──► PackageCandidate[] → RankingResult (4 vistas, USD)
   │
   ▼  [IA · explain]      ──► narrativa validada (FactSheet cerrado, sin nº inventado)
   │
   ▼  espera decisión del vendedor  ──► update_quote (multi-turno)
   │
   ▼  [SISTEMA] ──► Quote final (serializable)
```

**Reglas duras (ya presentes en el diseño actual, mantener):**
- La IA **propone** el perfil y **narra**; nunca calcula score ni inventa precio (guarda numérica).
- Todo se compara en **USD**; FX determinista y trazable.
- "Best Overall" es **argmax del score**, no opinión de la IA.
- Fuentes de referencia (no reservables) **no entran** a la cotización vendible.
- **Restricciones = filtros duros**; **preferencias = pesos**. Ya separadas en `Constraints` vs `Weights`.

**LLM:** OpenRouter + Kimi K2 (HTTP, timeout 12s, mock/fallback). Mantener. El bucle agente puede correr con el mismo cliente inyectable (`LLMCaller`).

---

## 11. Tools necesarias

**Ya existen (MCP + rutas):**
- `search_flights` → `/api/flights`
- `explore_dates` → `/api/flights/discovery` (mes×noches)
- `search_hotels` → `/api/hotels`
- `score_options` → `/api/flights/score`

**Faltan (para orquestar de punta a punta):**
- `parse_intent` — brief NL → `QuoteIntent` (evolución de `parse-brief`).
- `get_hotel_details` — detalle/fotos/condiciones de un hotel (LiteAPI lo soporta).
- `build_packages` — reconcilia vuelo+hotel por fechas → `PackageCandidate[]`.
- `compare_options` — dado un conjunto, devuelve trade-offs estructurados (input del `explain`).
- `create_quote` / `update_quote` — persisten/mutan la `QuoteSession` (multi-turno).
- `calculate_price` / `apply_markup` — hoy embebidos en providers/pricing; conviene exponerlos como tool para que la IA pueda "bajá el margen al 10%" sin re-buscar.

**Principio:** las tools envuelven la API HTTP (no duplican lógica). El MCP ya lo hace bien; extender ese patrón.

---

## 12. Modelo de sesión propuesto

Hoy: **no hay**. Estado disperso en `useState`. Propuesta (evolución, no copia literal del brief):

```ts
interface QuoteSession {
  id: string;
  intent: QuoteIntent;            // lo que la IA entendió del brief
  passengers: PaxCount;           // adults/children/infants
  route: { origins: string[]; destinations: string[] };
  dateWindow: { start: string; windowDays: number };
  nightsRange: { min: number; max: number };
  preferences: { weights: Weights; constraints: Constraints };
  commercial: { markupPercent: number; currency: "USD"; fxAsOf: string };
  search: {
    plan: SearchPlan;             // forma + fuentes elegidas por la IA
    lastGrid?: DiscoveryGrid;
    candidates: PackageCandidate[]; // vuelo(+hotel) reconciliados
    ranking?: RankingResult;
  };
  selection: { flight?: FlightResult; hotel?: HotelRate; package?: PackageCandidate };
  conversation: Turn[];           // historial NL para multi-turno
  quote?: Quote;                  // artefacto final serializable
}
```

**Persistencia:** para arrancar, **estado en memoria del server por sesión** (o incluso client + POST idempotentes). Base de datos **solo si** se decide guardar cotizaciones entre sesiones — hoy NO es necesario (evitar meter DB "porque la IA necesita memoria"). Diferenciar:
- **Contexto de sesión** = `QuoteSession` (efímero).
- **Contexto de negocio** = markup, proveedores, FX, políticas (ya en `config`/`settings`/panel).
- **Memoria persistente** = por ahora, ninguna. Reevaluar si aparece el caso "recuperá la cotización de ayer".

---

## 13. Estrategia de fechas flexibles

**Ya es una capacidad real del sistema, no un prompt.** `discovery.ts` implementa la grilla `salida × noches` con dos modos:
- **Mes (ITA):** ventana completa × rango de noches min-max, nativo-first (barre el mes con 1 llamada por valor de noches vía sweep gflights/itamx).
- **Afinar (±flex):** vecindad `depFlex`/`nightsFlex` alrededor de una fecha.
- **Matriz ida×vuelta:** preset adicional (`/api/flights/matrix`).

**Gap real:** el motor está, pero **la IA no lo maneja** — hoy la forma la elige el formulario. Para orquestar: `planSearch` (IA) decide la forma según la intención ("entre el 10 y el 15, 7-9 noches" → forma mes×noches, ventana 6 días, nights 6-9) y llama `explore_dates`. La primitiva ya devuelve `cheapest` y `bestValue` por celda con procedencia.

**Cuidado documentado:** el `minPrice` del calendario nativo ITA es **estimado** (+3-24%). Regla: usar el calendario para **rankear qué fecha**, y **re-preciar con `/search`** la fecha elegida antes de cotizar. El código ya lo anticipa.

**Costo:** el fan-out Ignav es **pago por celda**; ITA/Travelpayouts son 1 llamada. El plan de búsqueda de la IA debe **elegir fuentes por costo**: referencia barata para barrer el mes → verificación top-K vendible solo en las K mejores celdas (patrón `verifyTopK` ya implementado).

---

## 14. Estrategia de scoring

**Ya implementada y sólida** (`scoring/engine.ts`). Resumen del comportamiento real:
- Sub-scores 0..1 por criterio (price/duration/stops/schedule[/hotel]) con **min-max sobre el conjunto**, todo en USD.
- Pesos **porcentuales**, re-normalizados sobre los criterios presentes (hotel no penaliza vuelos solos).
- **Restricciones duras filtran antes** de scorear (`passesConstraints`).
- **4 rankings reproducibles**: Cheapest (argmax −precio), Best Value (perfil VALUE), Best Schedule (perfil SCHEDULE), Best Overall (argmax del perfil activo). Desempate determinista (precio asc → id).
- **Cap premium +25%**: marca "premium" sin autoseleccionar.
- Deltas vs la más barata siempre expuestos.

**Cambios necesarios para orquestador:**
1. **Nivel paquete**: alimentar `hotelStars`/`hotelPriceUsd` desde `PackageCandidate` (el motor ya lo contempla; falta el adaptador de paquete).
2. **Señal de calidad en fuentes de referencia** (P2.2): hoy escalas/duración solo vienen del camino reservable. Sub-score neutral (0.5) cuando falta señal ya está — pero conviene enriquecer el sweep.
3. **Pesos como datos, no código**: ya resuelto vía `resolveWeights` + panel/env `SCORING_WEIGHTS`. Mantener.

---

## 15. Integración MCP

**Ya existe y funciona end-to-end** (`mcp-server/index.mjs`, SDK v1.30, stdio). 4 tools que envuelven la API HTTP. Config de Claude Desktop documentada (`COTIZADOR_BASE_URL`). Requiere la app Next corriendo.

**Estrategia:** MCP es **superficie secundaria** (Claude Desktop reusa la tool-layer del web). Correcto — **primero** definir bien las capacidades internas (§11), **después** exponerlas. Las tools nuevas (`parse_intent`, `build_packages`, `create_quote`…) deben nacer en la API HTTP y **automáticamente** quedar disponibles para MCP con el mismo patrón `post(path, body)`.

**Pendiente de seguridad:** 3 vulns transitivas high en el SDK (no bloqueante, pero registrar). No exponer tools mutantes (`update_quote`) sin control de sesión.

---

## 16. Plan de implementación por fases

Ajustado a lo que YA existe (no reconstruir):

- **Fase 0 — Consolidación de base.** Unificar las 3 rutas de fecha en la primitiva única (forma+fuentes como parámetros). Renombrar/absorber `flights/score.ts`. Afinar timeouts del orquestador con sidecars en vivo (F0.4b pendiente). *No IA.*
- **Fase 1 — Estado de cotización.** Introducir `QuoteSession` + store; migrar `page.tsx` a leer/mutar la sesión. Base de multi-turno. *No IA.*
- **Fase 2 — Paquete vuelo+hotel.** `PackageCandidate` + reconciliación por fechas/noches/moneda. Adaptador de paquete al scoring. `QuoteSummary` lee del paquete.
- **Fase 3 — Intención completa.** `parseBrief → parseIntent` (ruta+ventana+noches+pax+pesos+restricciones). Tool `parse_intent`.
- **Fase 4 — Plan de búsqueda por IA.** `planSearch` elige forma+fuentes+ventana según intención y costo. La IA arranca a *decidir qué buscar*.
- **Fase 5 — Runner agente (bucle).** Loop tool-calling en la web reusando la tool-layer. La IA ejecuta el plan, re-busca si hace falta, compara y decide. Guarda anti-alucinación en toda salida.
- **Fase 6 — Multi-turno.** `update_quote` sobre `QuoteSession` ("cambiá solo el hotel", "bajá el margen al 10%" → recalcula sin re-buscar).
- **Fase 7 — Presupuesto artefacto.** `Quote` serializable + condiciones tarifarias. (Export a PDF/HTML **solo cuando la usuaria lo pida** — fuera de alcance hoy.)
- **Fase 8 — MCP completo.** Exponer las tools nuevas; auditar vulns del SDK.

> Regla de oro (del brief, respetada): **no construir toda la IA sobre base inestable.** Fases 0-2 estabilizan; 3-6 elevan la IA; 7-8 cierran.

---

## 17. Matriz de prioridades

| ID | Problema | Prio | ¿Bloquea IA? |
|---|---|---|---|
| P0.1 | Sin estado de cotización (`QuoteSession`) | **P0** | Sí (multi-turno) |
| P0.2 | IA sin bucle ni tools en web | **P0** | Sí (orquestación) |
| P1.1 | Sin paquete vuelo+hotel | **P1** | Sí (presupuesto real) |
| P1.2 | 3 cascadas de ruta duplicadas | **P1** | Sí (motor único) |
| P1.4 | `parseBrief` no capta intención completa | **P1** | Sí (plan de búsqueda) |
| P1.3 | Doble concepto de "score" | **P1** | No, pero confunde a la IA |
| P2.1 | Presupuesto no serializable | **P2** | No (mejora) |
| P2.2 | Calidad solo en camino reservable | **P2** | No (mejora ranking) |
| P2.3 | FX manual sin refresh | **P2** | No (riesgo vacío) |
| P3.1 | gflights walled | **P3** | No (externo, con fallback) |
| P3.2 | ITA lento + calendario estimado | **P3** | No (documentado) |
| P3.3 | IDs duplicados LiteAPI | **P3** | No |
| P3.4 | Vulns SDK MCP | **P3** | No |

**Bloqueadores de IA:** P0.1, P0.2, P1.1, P1.2, P1.4.
**Mejoras post-IA:** todo lo P2/P3.

---

## 18. Riesgos técnicos

1. **Costo de búsqueda descontrolado.** El fan-out Ignav es pago por celda; un bucle agente que re-busca sin límite puede disparar el gasto. *Mitigación:* presupuesto de llamadas por sesión + preferir referencia barata para barrer + top-K verificación (patrón ya existe).
2. **Latencia de fuentes de referencia.** ITA ~36-55s; gflights walled. Un plan de IA que las use en el hot-path degrada la UX. *Mitigación:* timeouts backstop (ya en orquestador), referencia fuera del camino crítico, mostrar reservables primero.
3. **Alucinación de la IA en el bucle.** Más superficie de IA = más riesgo. *Mitigación:* FactSheet cerrado + validación numérica **en toda salida**, no solo en `explain`. La IA nunca escribe precios finales.
4. **Estado inconsistente en multi-turno.** Mutar `QuoteSession` mal puede mezclar vuelo viejo con hotel nuevo. *Mitigación:* reducer con invariantes (cambiar hotel no toca vuelo/fechas; recalcular deriva del estado, no lo pisa).
5. **Divergencia precio estimado vs real** (ITA). Cotizar sobre el estimado del calendario = presupuesto equivocado. *Mitigación:* re-preciar la fecha elegida con `/search` antes de fijar el `Quote` (regla ya conocida).
6. **FX obsoleto → exclusiones silenciosas.** Sin tasa, el candidato se excluye. *Mitigación:* marcar "no comparable" visible, no descartar mudo; refresh de tabla.
7. **Deploy sin decidir** (VM vs serverless). Los sidecars Python y los timeouts largos favorecen **VM** (asunción actual). Serverless choca con procesos de ~1 min. *Mitigación:* confirmar VM antes de Fase 5.
8. **Seguridad de tools mutantes vía MCP.** `update_quote` sin scoping de sesión = riesgo. *Mitigación:* sesión explícita, no exponer mutaciones sin control.

---

## 19. Criterios de aceptación

El sistema alcanza "IA orquestadora" cuando, dado:

> *"Buscame para 4 personas, Córdoba → Madrid, entre el 5 y el 12 de octubre, entre 10 y 14 noches. Priorizá precio, pero no quiero escalas de más de 4 horas. Hoteles 4★ bien ubicados, alrededor de USD 5.000. Mostrame la más barata, la de mejor valor y la más cómoda."*

se cumple **todo** lo siguiente:

1. **Interpreta** el brief → `QuoteIntent` con ruta, ventana (5-12 oct), noches (10-14), pax (4), pesos (precio alto), restricción dura (escala ≤ 4h), presupuesto (~USD 5.000), hotel (4★).
2. **Planifica** la forma (mes×noches) y las fuentes (referencia barata + verificación vendible), respetando el tope de costo.
3. **Explora fechas** con la primitiva única y encuentra el mínimo real del período (no un mínimo local).
4. **Busca hoteles** 4★ en Madrid para las fechas candidatas y **arma paquetes** vuelo+hotel reconciliados por noches.
5. **Filtra** por restricción dura (escala > 4h se elimina) y **rankea** en USD → 4 vistas (Cheapest / Best Value / Best Schedule / Best Overall).
6. **Explica** la recomendación en lenguaje natural **sin inventar ningún número** (validado contra FactSheet).
7. **Espera decisión** y acepta modificaciones multi-turno ("cambiá el hotel", "bajá el margen al 10%") **mutando la `QuoteSession`** y recalculando sin re-buscar todo.
8. **Genera** un `Quote` con vuelos, hotel, fechas, pax, precios en USD, margen, condiciones y total — **serializable**.
9. Ningún precio final proviene de un estimado sin re-preciar; ninguna cifra la inventó la IA.

**Estado hoy contra estos criterios:** 5 y 6 ✔ (motor + explain existen); 3 ✔ (motor de fechas existe pero desconectado del brief); 1, 2, 4, 7, 8 ✗ (faltan intención completa, plan por IA, paquete, multi-turno y artefacto).

---

## 20. UX / UI de la IA (a desarrollar)

**Diagnóstico:** hoy toda la IA de la interfaz vive en un solo componente, `ScoringPanel` ("Recomendación"), y ese componente es un **panel de configuración de un algoritmo de scoring**, no una experiencia de agente. Es exactamente el anti-patrón que el brief marca ("no quiero configurar manualmente un algoritmo de scoring"). Además el **flujo está invertido**: el `SearchForm` es la puerta y la IA aparece abajo como accesorio; en el producto objetivo la IA es la puerta.

### Inventario de la UI-IA actual (`ScoringPanel.tsx`)

| Control | Qué es | Decisión propuesta |
|---|---|---|
| Input "Pedido del cliente" + botón **Interpretar** | brief → pesos/restricciones (F3) | **Promover** a entrada principal (arriba de todo). El botón "Interpretar" **desaparece**: interpretar es parte del bucle. |
| 4 **sliders** (Precio/Duración/Escalas/Horarios) | config manual del scoring | **Bajar** a "Ajustar prioridades" colapsable, **poblado con lo que la IA eligió** (transparencia + override). No es la interacción principal. |
| **Chips** de restricciones | lo que la IA entendió | **Conservar** como "esto entendí" editable. |
| 4 **tarjetas** nombradas | salida del ranking | **Conservar**. Ahora las alimenta el orquestador. |
| Botón **Explicar recomendación** | IA que narra (F2) | **Automático/inline**, sin click. |

### Experiencia objetivo: "front door" brief-first

Principio: *"le digo qué viaje necesito y se encarga"*, no *"configuro un algoritmo"*. El formulario estructurado **no desaparece**: pasa a "búsqueda avanzada / afinar a mano".

```
┌─ "Contame el viaje"  [ Córdoba→Madrid, 4 pax, 5-12 oct, 10-14 noches, barato sin escalas largas ]
│
├─ Entendí:  [ruta] [pax] [ventana] [noches] [≤4h escala] [~USD 5.000]   ✎ editar
│            ▸ Ajustar prioridades (sliders, colapsado)   ▸ Búsqueda avanzada (form actual)
│
├─ Exploré: mes×noches · N combinaciones · mejor salida X   (mini-grilla clickeable, fuentes+costo honestos)
│
├─ Te recomiendo:  [Más barata] [Mejor valor] [Más cómoda]   + narrativa IA inline
│
└─ "cambiá el hotel por uno 4★ más céntrico" / "bajá el margen al 10%"   ← refinamiento multi-turno
```

**Tres superficies nuevas que la UI hoy NO tiene:**
1. **"Qué entendí"** — el `QuoteIntent` como chips editables (intención transparente y corregible).
2. **"Qué plan corrí"** — forma + fuentes + fechas exploradas, con costo/latencia honestos (no ocultar que ITA tardó o que gflights está walled).
3. **Hilo de refinamiento multi-turno** — acciones rápidas + input de ajuste que muta la `QuoteSession` sin re-empezar.

### Decisión de producto: UNA superficie adaptativa (sin modos)

**NO hay dos sistemas ni dos modos** (brief-first "vs" chat). Se descartó explícitamente: dos UIs se duplican, se desincronizan y obligan al vendedor a elegir de entrada. En cambio: **una sola superficie brief-first con conversación PROGRESIVA**, sobre un único motor + una única `QuoteSession` + una única tool-layer.

- **Arranca como brief + resultados estructurados** (el ~90% cotidiano): escribís un pedido, ves la recomendación, listo.
- **Crece un hilo cuando el caso lo pide**: si el vendedor encadena pedidos ("no, mejor Barcelona… con escala en Lisboa") o si la IA necesita varias vueltas, la conversación **aparece debajo** de lo mismo. No es cambiar de modo: la misma pantalla se estira.
- El vendedor **nunca elige "simple" o "chat"**. La complejidad la revela el uso, no un toggle.
- El "hilo" no es un producto aparte: es el `conversation: Turn[]` que **ya hay que persistir** para el multi-turno (§12) quedándose a la vista cuando la cosa se alarga. Mostrarlo es casi gratis.

```
Cotidiano:                          Se complejiza (misma pantalla):
┌ "Contame el viaje"               ┌ "Contame el viaje"
├ Entendí: [chips]                 ├ Entendí: [chips]
├ Te recomiendo: [3 cards]         ├ Te recomiendo: [3 cards]
└ (hilo colapsado)                 ├ 💬 "buscá con escala en Lisboa…"
                                   ├ ✓ listo, acá está
                                   └ 💬 "no, mejor Barcelona"  ← el hilo creció solo
```

### Los 4 canales de comunicación de la IA (cómo "habla" sin ser un chat aparte)

La IA responde **anclada al contexto y con acción**, no solo en un log:
1. **Explicar la recomendación → narrativa inline** junto a las tarjetas (F2 `explain`, automática, sin botón, sin números inventados).
2. **Necesita un dato → pregunta acotada**: marca el hueco en "qué entendí" y ofrece opciones rápidas (chips/campo), no un ida-y-vuelta de mensajes. Es un formulario que se auto-completó y pide solo lo que falta.
3. **Algo salió distinto → aviso con acción**: banner accionable ("no hay nada bajo USD 5.000; la más barata es X — [Mostrármela] [Ampliar a 5.500] [Probar 8-11 noches]"). Reemplaza el estado vacío mudo de hoy.
4. **Refinás → confirma y recalcula**: nota corta de confirmación ("✓ Cambié el hotel: Meliá 4★ · +USD 180 · total 5.320"), mutando la `QuoteSession` sin re-buscar todo.

Cuando el caso se alarga, esos mismos 4 mensajes **se quedan a la vista** = eso es el "hilo". No hay un segundo sistema conversacional: es la misma IA hablando, que a veces deja rastro.

### Encaje con las fases (§16)

- La UI-IA **no se construye antes** que el motor: sin `QuoteIntent`/plan/paquete (Fases 3-5) el front-door no tiene qué mostrar.
- Secuencia sugerida: la nueva UI acompaña **Fase 3** (mostrar "qué entendí"), **Fase 4** (mostrar "qué plan corrí"), **Fase 5** (recomendación + narrativa inline) y **Fase 6** (hilo multi-turno). El `ScoringPanel` actual se **refactoriza in situ** (sliders → colapsable, brief → arriba), no se tira.

---

## Anexo — Inventario de piezas clave (verificado)

| Pieza | Archivo | Estado |
|---|---|---|
| Contrato de búsqueda | `src/lib/flights/types.ts` | ✔ sólido (procedencia+USD+capabilities) |
| Registry + híbrido | `src/lib/flights/providers/registry.ts` | ✔ |
| Anotación central | `src/lib/flights/annotate.ts` | ✔ |
| Motor descubrimiento | `src/lib/flights/discovery.ts` | ✔ (3 rutas, consolidar) |
| Scoring determinista | `src/lib/scoring/engine.ts` | ✔ **núcleo correcto** |
| FX / USD | `src/lib/pricing/fx.ts` | ✔ |
| IA brief→pesos | `src/lib/ai/parseBrief.ts` | ✔ parcial (falta intención) |
| IA explica | `src/lib/ai/explain.ts` + `factsheet.ts` | ✔ con guarda anti-alucinación |
| Orquestador resiliencia | `src/lib/flights/dateSearchOrchestrator.ts` | ✔ (afinar F0.4b) |
| MCP | `mcp-server/index.mjs` | ✔ 4 tools |
| Estado de cotización | — | ✗ **no existe** |
| Paquete vuelo+hotel | — | ✗ **no existe** |
| Runner agente (bucle) | — | ✗ **no existe** |
| Presupuesto artefacto | `src/components/QuoteSummary.tsx` | ✗ solo pantalla |

---

*Fin de la auditoría. No se modificó código. Próximo paso sugerido: validar prioridades P0/P1 y aprobar Fases 0-2 antes de tocar IA.*
