# Plan — Fase final de IA del Cotizador (Travel One) · v2

> Sesión de diseño (2026-08-30). Plan validado con la usuaria. **No implementado aún.**
> Contexto y análisis de ideas en `AUDITORIA-IA.md`. Complementa `AUDITORIA-TECNICA-PRE-IA.md`,
> `PLAN-PISO-PRE-IA-v2.md` y `PENDIENTES-CONFIG-Y-ITA-CALENDAR.md`.

---

## 1. Idea rectora

La IA vive en los **bordes** y **nunca** es fuente de verdad de precio, disponibilidad, FX ni
booking. Su rol es doble:
1. **Entrada:** interpretar el brief del cliente → **preferencias estructuradas (pesos +
   restricciones)**.
2. **Salida:** **analizar/explicar** sobre datos y scores ya computados por el sistema.

El cálculo (exploración, FX a USD, scoring, rankings) es **determinista y reproducible**.

**Flujo objetivo:**
```
   BRIEF DEL CLIENTE → IA → PREFERENCIAS + PESOS + RESTRICCIONES (Zod)
        → MOTOR DE EXPLORACIÓN (discovery.ts) → RESULTADOS normalizados a USD
        → SCORING DETERMINISTA (pesos %) → RANKING USD
          (Cheapest · Best Value · Best Schedule · Best Overall)
        → TOP OPTIONS → IA (analiza/explica) → VENDEDOR
```

---

## 2. Decisiones

| Tema | Decisión |
|---|---|
| Orden | Fundamentos de datos (F0) primero. |
| Núcleo | **Motor de scoring determinista con pesos % + restricciones** = pieza central. |
| Moneda base | **USD** para comparar, scorear y presentar. Conversión determinista y trazable; la IA nunca convierte. |
| Rankings | Nombrados y **reproducibles**: Cheapest, Best Value, Best Schedule, **Best Overall** (score, no opinión). |
| Nivel de score | **Paquete** (vuelo + hotel) cuando hay hotel; solo-vuelo si no. |
| Primera capacidad IA | **Explicación/recomendación de resultados**. |
| LLM | **OpenRouter + Kimi K2** (HTTP, sin SDK). |
| MCP | **Sí** — superficie secundaria para **Claude Desktop**; reutiliza la tool layer. |
| FX | **Híbrido**: tabla manual (base) + refresh opcional desde API; sin tasa = excluido. |
| Cap premium | **+25%** sobre Cheapest para marcar Best Overall como premium (no autoselecciona). |
| Deploy | **VM/contenedor** (provisional, revisable). |
| Descartado | Bot de exploración nuevo, multi-agente, memoria entre sesiones, UI de chat. |

---

## 3. Preferencias, pesos y restricciones (el núcleo)

- **Restricciones (hard filters):** eliminan opciones. `maxStops`, `maxLayoverHours`, `budgetUsdMax`,
  ventanas horarias, cabina. Se aplican ANTES del score. No se ponderan.
- **Pesos (soft priorities):** ordenan a los sobrevivientes. Porcentajes que suman 100.
  Ej. `{ price:50, duration:15, stops:15, schedule:10, hotel:10 }`.
- **`PreferenceProfile = { weights, constraints }`**: de defaults de agencia, de sliders en la UI, o
  propuesto por la IA desde el brief.
- **Modificable sin tocar el modelo:** los pesos son **datos** (JSON en config/`.runtime-settings.json`,
  overrideables por búsqueda). El motor los lee como parámetro. Cambiar prioridades = cambiar un
  objeto, nunca recompilar ni reentrenar.

---

## 4. Motor de scoring determinista (multi-criterio, USD)

Generaliza el `scoreCell` actual (penalización absoluta) a **scoring normalizado y ponderado** en USD:

1. **Sub-scores 0..1** (1 = mejor) sobre los candidatos:
   `price` (min-max invertido) · `duration` (min-max invertido) · `stops` · `schedule`
   (red-eye/horarios/autoconexión) · `hotel` (estrellas + precio USD, si aplica).
2. **Score global** = Σ(weightᵢ × subScoreᵢ), pesos normalizados a 1. Reproducible; se persiste el
   desglose por criterio (auditable).
3. **Rankings nombrados (calculados):**
   - **Cheapest** = menor precio USD.
   - **Best Value** = perfil "value" (hereda la intención de `scoreCell`).
   - **Best Schedule** = perfil con `duration+stops+schedule` altos.
   - **Best Overall** = argmax con el `PreferenceProfile` activo. La IA solo lo **explica** después.
4. **Precio fundamental:** `price` con peso alto por defecto (≈50%). Guarda: Best Overall no oculta
   la más barata — Cheapest siempre visible + **delta USD vs Cheapest** expuesto. **Cap de
   sobreprecio = +25%** (configurable): si Best Overall cuesta más de +25% (o `+USD Y`) sobre
   Cheapest, se marca **premium**, la explicación debe justificar el delta y **no se autoselecciona**
   (la selección default queda en Cheapest/Best Value; el vendedor decide).

**Archivos:** nuevo `src/lib/scoring/engine.ts` (+ `types.ts`, `weights.ts`). Reutiliza
`flightQualityOf`/`isOvernight` (`score.ts`) y `stars`/`price` de `HotelRate` (`hotels/types.ts`).

---

## 5. USD como moneda base (FX determinista y trazable)

- Nuevo `src/lib/pricing/fx.ts`: `toUsd(amount, currency)` / `convert(amount, from, to)`.
  **Fuente híbrida:** tabla manual en config/`.runtime-settings.json` (la agencia carga/ajusta, es
  la base confiable) + **refresh opcional** desde una API FX (ej. exchangerate.host) cuando se
  dispare, que solo actualiza la tabla. Cada tasa lleva `asOf`. Determinista, sin IA.
- **Regla dura:** moneda sin tasa en la tabla → el ítem queda `currencyMismatch` y **fuera del
  ranking** (nunca se adivina). Tasa con `asOf` viejo (> N horas) → se marca `stale` y se avisa.
- Cada resultado lleva `priceUsd`, `currencyOriginal`, `fxRate`, `fxAsOf`. **Scoring y comparación
  siempre sobre `priceUsd`.**
- Reemplaza `dominantCurrency` de `discovery.ts` por conversión real; `currencyMismatch` solo para
  monedas sin tasa (marcadas, fuera del ranking). Presentación por defecto en USD.

---

## 6. Roadmap v2

| Fase | Objetivo | IA | Validación |
|---|---|---|---|
| **F0** | Datos: USD base + envelope + procedencia `estimado\|confirmado` + orquestador único + capabilities honestas | No | Ver §7 |
| **F1** | **Motor de scoring determinista (núcleo)**: sub-scores, pesos %, restricciones, 4 rankings, nivel paquete; sliders manuales | No | Reproducibilidad; mover peso re-ordena Best Overall |
| **F2** | IA **explica/recomienda** sobre scores reales (validación anti-alucinación) | Sí | 0 números inventados; distingue estimado/confirmado |
| **F3** | IA: **brief → `PreferenceProfile`** (pesos+restricciones, editable) que alimenta F1 | Sí | Frases reales → perfil correcto |
| **F4** | **MCP** para Claude Desktop (tools compartidas) | — | Claude Desktop ejecuta search/explore reales |
| **F5** | Narrativa de presupuesto (pitch al cliente) | Sí | Solo datos confirmados |
| **F6** | Optimización (cache IA, streaming, modelo chico para parseo, observabilidad) | — | Latencia/costo |

**Paralelizable:** F1 puede empezar apenas exista USD+envelope de F0.
**Después:** memoria, export PDF (ya marcado), calendario comparativo multi-fuente.

---

## 7. F0 — detalle ejecutable

- **F0.1 USD + FX:** `pricing/fx.ts`; aplicar en normalización y en `discovery.ts` (reemplaza
  `dominantCurrency`); añadir `priceUsd`/`currencyOriginal`/`fxRate`/`fxAsOf`.
- **F0.2 Envelope:** `flights/envelope.ts` — `SearchEnvelope = { query, results, grid?,
  perProviderStatus, meta:{ baseCurrency:"USD", fetchedAt, shape } }`; adaptadores en las 4 rutas;
  migración gradual de la UI. Reutiliza `ProviderStatus` (`metrics.ts`).
- **F0.3 Procedencia:** extender `FlightResult` (`types.ts`) con `fetchedAt`,
  `confidence:"estimated"|"confirmed"`, `kind:"sellable"|"reference"`, `currencyNormalizedFrom?`.
  Mapear por provider (Ignav/LiteAPI→confirmed; itamx/gflights→estimated). En `DiscoveryCell`:
  `priceSellable`→confirmed, referencia/sweep ITA→estimated (ataca el problema del calendario ITA).
- **F0.4 Orquestador único:** `flights/dateSearchOrchestrator.ts` con timeout+breaker+métricas
  (reutiliza `aggregate.ts`); migrar `calendar`/`matrix`/`discovery`; sacar el fallback Apify de
  `gflights.ts` a la orquestación (P7).
- **F0.5 Capabilities honestas:** `supported` vs `enabled` en `registry.ts` (P8).

**Archivos F0:** nuevos `envelope.ts`, `pricing/fx.ts`, `dateSearchOrchestrator.ts`; modificar
`types.ts`, `discovery.ts`, `providers/*`, las 4 rutas de vuelos, `registry.ts`, `gflights.ts`.

---

## 8. Dos superficies, un cerebro determinista

```
   Web UI → IA (parse/explica) → Tools ─┐
                                        ├─► SCORING + EXPLORACIÓN + PROVIDERS (motor único)
   Claude Desktop → MCP → Tools ────────┘
```

---

## 9. Riesgos y mitigaciones

| # | Riesgo | Mitigación (mecanismo) | Fase |
|---|---|---|---|
| R1 | IA inventa precios/scores | **FactSheet cerrado** (la IA solo recibe números ya computados + ids) + **guarda numérica** (todo número de la salida debe existir en el FactSheet; si no, se rechaza) + **fallback por plantilla** determinista (nunca se muestra un número inventado) | F2 |
| R2 | Best Overall "caro por features" | Cheapest siempre visible + delta USD; `price` con peso alto; **cap +25%** → premium marcado, justificado y **no autoseleccionado** (default = Cheapest/Best Value) | F1 |
| R3 | FX incorrecto/viejo | **Fuente híbrida** (tabla manual base + refresh opcional API), cada tasa con `asOf`; **sin tasa = excluido, nunca adivinado**; tasa vieja = marcada `stale` | F0.1 |
| R4 | Estimado ITA como real | `confidence` end-to-end; celda estimada **marcada visualmente**; el precio real siempre sale de un search al seleccionar; la IA rotula "aprox." y prefiere confirmados | F0.3/F2 |
| R5 | Costo/latencia IA | Explicación **fuera del hot-path** (no bloquea reservables); **cache por hash (envelope + perfil)**; se dispara al asentar resultados, no por tecla; **tope de gasto diario** con kill-switch al fallback de R1 | F2/F6 |
| R6 | Deploy | **Decidido: VM/contenedor** (sidecars + cache + MCP co-ubicados). No bloquea F0/F1; se revisa si el volumen crece | — |

## 10. Verificación
- `npm run test` (135+) + typecheck limpios por sub-fase.
- Tests nuevos: `fx.test.ts` (a USD + `asOf` + mismatch); `scoring/engine.test.ts` (reproducibilidad;
  Cheapest≠Best Overall cuando corresponde; pesos cambian ranking; nivel paquete con hotel); envelope
  adapters; orquestador (breaker en las 3 rutas); mapeo `confidence`.
- Manual (`npm run dev:all`): mes×noches EZE→MIA en USD; celdas ITA `estimado` vs top-K `confirmado`;
  4 rankings coherentes; mover un peso re-ordena el Best Overall.
