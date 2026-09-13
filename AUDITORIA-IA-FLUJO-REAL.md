# Cómo funciona HOY la IA del Cotizador — flujo real, sobre el código actual

> Análisis basado en el código real (rama `master`, 8-sep-2026). No es una propuesta ni una versión idealizada: describe lo que ejecuta el sistema hoy.
>
> **La frase que resume todo:** el "cerebro" del cotizador es **código determinista**. El LLM (Kimi K2 vía OpenRouter) aparece solo en **los bordes**: entender el pedido en lenguaje natural y redactar una explicación corta. **Nunca** busca vuelos, nunca calcula precios, nunca rankea, nunca reserva. Y si el LLM se cae o no está configurado, **todo sigue funcionando** con un fallback determinista.

---

## 0. El dato que cambia todo: no hay SDK de LLM ni "agente"

- En `package.json` **no hay** `@anthropic-ai/sdk`, `openai`, LangChain ni nada parecido. Las dependencias de IA son: **cero librerías de LLM** + el `@modelcontextprotocol/sdk` (para exponer el MCP).
- La única llamada a un modelo es un `fetch` crudo a OpenRouter en un archivo de 76 líneas: [`src/lib/ai/openrouter.ts`](src/lib/ai/openrouter.ts).
- No existe un "loop de agente" dentro de la app. No hay tool-calling autónomo, no hay planificación por IA, no hay memoria conversacional. El LLM se llama **una vez por request, en modo pedido-respuesta**, y su salida se valida y se descarta si no sirve.

Todo lo que "parece inteligente" (comparar destinos, elegir la mejor combinación, decidir qué estrategia probar) es **un motor de reglas**.

---

## 1. FLUJO COMPLETO — paso a paso, con archivo y función

Tomemos el ejemplo real: *"Buscame el mejor viaje a Madrid en octubre, quiero gastar lo menos posible pero no quiero hacer demasiadas escalas."*

| # | Etapa | Archivo / función | Recibe | Devuelve | Quién llama | ¿LLM o código? |
|---|-------|-------------------|--------|----------|-------------|----------------|
| 1 | **Usuario escribe** el brief | UI [`TripBrief.tsx`](src/components/TripBrief.tsx) → `interpret()` | texto libre | — | vendedor | — |
| 2 | **UI → backend** | `fetch("/api/ai/parse-intent")` | `{ brief }` | `{ intent, weights, constraints, source, aiConfigured }` | `TripBrief.interpret()` | — |
| 3 | **Interpretar intención** | [`parseIntent()`](src/lib/ai/parseIntent.ts) | `brief`, `callLLM` | `{ intent, profile, source }` | ruta `parse-intent` | **LLM** (con fallback) |
| 3b | ↳ Llamada al modelo | [`callOpenRouter()`](src/lib/ai/openrouter.ts) | `system, user` | texto JSON | `parseIntent` | **LLM** (Kimi K2) |
| 3c | ↳ Validación de formato | Zod (`llmIntentSchema`) | JSON del LLM | intención tipada o **throw** | `parseIntent` | código |
| 3d | ↳ Fallback si el LLM falla | [`heuristicIntent()`](src/lib/ai/parseIntent.ts) | `brief` | intención por regex | `parseIntent` | código |
| 4 | **Humano confirma** los chips "Qué entendí" | `TripBrief.tsx` (chips editables) | intención | intención corregida | vendedor | — |
| 5 | **Planificar la búsqueda** | [`planSearch()`](src/lib/quote/planSearch.ts) o [`planResearch()`](src/lib/quote/planResearch.ts) | `QuoteIntent` | `SearchPlan` (forma month/search, costo estimado) | `TripBrief.runPrimary()` | código puro |
| 6 | **Confirm de costo** (Ignav es pago) | `TripBrief.tsx` (`pendingPlan`) | plan | disparo o cancelación | vendedor | — |
| 7 | **Buscar** (1 destino: grilla) | `POST /api/flights/discovery` → [`runMonthDiscovery()`](src/lib/flights/monthDiscovery.ts) | params + ejes mes×noches | `{ grid, source }` | ruta | código |
| 7' | **Buscar** (2+ destinos: research) | `POST /api/quote/research` → [route.ts](src/app/api/quote/research/route.ts) | `{ intent }` | pool + campeones | ruta | código (+ opcional LLM en el orden) |
| 8 | **Proveedores** | [`registry.ts`](src/lib/flights/providers/registry.ts) → cada `provider.search()` | params | `FlightResult[]` | orquestador de mes | código |
| 9 | **Normalización a USD + procedencia** | [`withUsdRows()`](src/lib/flights/monthDiscovery.ts), `annotate.ts` | filas crudas | filas en USD con `confidence` | orquestador | código (tabla FX) |
| 10 | **Exploración de alternativas** | [`researchDirector.ts`](src/lib/quote/researchDirector.ts) (`buildLadder` + `runResearchDirector`) | intent, presupuesto | pasos + pool | ruta research | código de reglas |
| 11 | **Scoring / ranking** | [`scoring/engine.ts`](src/lib/scoring/engine.ts) → `score()` | candidatos USD + perfil | 4 rankings nombrados | pool / ruta score | código puro |
| 12 | **Explicar** | [`explain()`](src/lib/ai/explain.ts) / [`explainResearch`](src/lib/ai/explainResearch.ts) / [`gridChat`](src/lib/ai/gridChat.ts) | `RankingResult` | frase | ruta `explain*` | **LLM** (con guarda + fallback) |
| 13 | **Respuesta final** | UI (`ResearchResults.tsx`, grilla, etc.) | rankings + texto | render | React | — |

**Lectura clave:** de 13 pasos, el LLM interviene en **solo 2 momentos** (paso 3 = interpretar; paso 12 = explicar) y, opcionalmente, en reordenar la lista de estrategias (paso 10, checkbox "IA dirige la estrategia"). Todo lo demás es determinista.

---

## 2. ¿QUÉ HACE REALMENTE LA IA? (LLM) vs. ¿QUÉ HACE EL CÓDIGO?

| Tarea | ¿La hace el LLM hoy? | Dónde vive |
|-------|----------------------|------------|
| Interpretar lenguaje natural | ✅ **Sí** (con fallback regex) | `parseIntent.ts` |
| Detectar fechas | 🟡 Parcial: el LLM propone `dateWindow`; el fallback **solo** toma fechas ISO explícitas, no interpreta "octubre" | `parseIntent.ts` |
| Detectar presupuesto | ✅ LLM y también 🟡 el fallback (regex `~USD 5000`) | `parseIntent.ts` / `parseBrief.ts` |
| Detectar preferencias ("lo más barato", "sin escalas") | ✅ LLM (pesos %) y 🟡 fallback heurístico | `parseBrief.ts` |
| Mapear ciudad → IATA ("Madrid" → MAD) | ✅ **Solo el LLM**. El fallback NO lo hace (deja el chip vacío para que el humano lo complete) | `parseIntent.ts` |
| Decidir qué buscar | ❌ **No.** Lo decide una regla (`planSearch`: si hay ventana+noches → modo mes) | `planSearch.ts` |
| Decidir qué herramienta/proveedor usar | ❌ **No.** Lo decide el contrato de capacidades | `registry.ts`, `monthDiscovery.ts` |
| Comparar resultados | ❌ **No.** Normalización min-max + suma ponderada | `scoring/engine.ts` |
| Explicar resultados | ✅ **Sí** (1-2 frases, con guarda anti-alucinación) | `explain.ts`, `factsheet.ts` |
| Rankear opciones | ❌ **No.** `argmax` del score determinista | `scoring/engine.ts` |
| Calcular precios | ❌ **Nunca.** Vienen del proveedor | providers |
| Convertir monedas | ❌ **No.** Tabla FX determinista, controlada por la agencia | `pricing/fx.ts` |
| Buscar vuelos | ❌ **No.** `provider.search()` | providers |
| Buscar hoteles | ❌ **No.** LiteAPI | `lib/hotels` |
| Determinar la mejor combinación | ❌ **No.** Es el `bestOverall` = argmax del score | `scoring/engine.ts` |
| Generar la respuesta final | 🟡 Solo la **frase de narración**; el resto de la UI es render de datos calculados | `explain*.ts` + React |
| Elegir el **orden** de estrategias del bot | 🟡 **Opcional** (checkbox "IA dirige"): reordena/poda, pero solo índices que ya existen | `rankLadder.ts` |
| Elegir entre responder o "desplegar el bot" | ✅ En el chat de la grilla (con fallback por regex de intención) | `gridChat.ts` |

> **En una línea:** la IA **entiende el pedido** y **redacta la conclusión**. El sistema **busca, normaliza, compara, rankea y decide**.

---

## 3. ARQUITECTURA DEL ORQUESTADOR — ¿hay un agente de IA de verdad?

**No hay un agente/orquestador de IA.** Hay dos "orquestadores", pero ambos son **motores deterministas**:

1. **`runMonthDiscovery`** ([monthDiscovery.ts](src/lib/flights/monthDiscovery.ts)) — orquesta la búsqueda de un destino (mes × noches). Código puro.
2. **`researchDirector`** ([researchDirector.ts](src/lib/quote/researchDirector.ts)) — orquesta el "bot" que compara destinos. El comentario del propio archivo lo dice: *"NO es un agente LLM: es un motor de REGLAS determinista."*

Punto por punto, lo que pediste:

- **Entry point del LLM:** único, [`callOpenRouter()`](src/lib/ai/openrouter.ts). Lo invocan 7 rutas/adaptadores (ver §7).
- **Modelo usado:** `moonshotai/kimi-k2` vía OpenRouter (`OPENROUTER_MODEL`, default en [config.ts:243](src/lib/config.ts)). Temperatura 0.3, `max_tokens` 220 por defecto (900 para intención).
- **Cómo recibe contexto:** por `system` + `user` armados a mano en cada archivo. Contexto **acotado y cerrado** (un FactSheet o un brief). **No** recibe historial de conversación ni memoria.
- **Cómo recibe las herramientas disponibles:** **no las recibe.** Dentro de la app el LLM no tiene herramientas: devuelve texto/JSON y listo. (Las "tools" existen solo en el MCP externo — §7.)
- **Cómo decide qué herramienta usar:** **no decide.** El único parecido es `gridChat` eligiendo `answer` vs `deploy_bot` (una bifurcación binaria, validada por Zod).
- **Cómo se ejecutan las tools:** N/A dentro de la app.
- **Cómo vuelve el resultado a la IA:** N/A — no hay loop. Cada llamada es one-shot.
- **¿Loop de tool calling?** ❌ No (dentro de la app).
- **¿Planificación?** 🟡 Sí, pero **determinista**: `buildLadder()` arma una escalera fija de estrategias por valor esperado. La IA solo puede *reordenarla* (opt-in).
- **¿Memoria?** ❌ No hay memoria persistente ni historial (ver §6).
- **¿Estado de sesión?** 🟡 Sí, pero en memoria del cliente: [`QuoteSession`](src/lib/quote/session.ts) + `quoteReducer`. No se le manda al LLM.
- **¿Retries / fallback?** ✅ Retries: `parseIntent` reintenta 2 veces el LLM. ✅ Fallback determinista en **todos** los usos del LLM. Providers: `withReferenceFallback` (gflights→searchapi).
- **¿Control de costos/tokens?** 🟡 Del LLM: `max_tokens` + timeout (12-30 s). Del **proveedor pago** (Ignav): sí y fuerte — `ResearchBudget` (llamadas + tiempo) y el confirm de costo en la UI. No hay contador de gasto en tokens de LLM.

---

## 4. BÚSQUEDA DE VIAJES — `departure window × nights range`

Este es el corazón del producto y es **100% determinista**. La IA **no** orquesta el motor: recibe resultados ya calculados.

**Pipeline (`runMonthDiscovery`, [monthDiscovery.ts](src/lib/flights/monthDiscovery.ts)):**

1. **Genera las combinaciones:** `buildDepartureRange(start, windowDays)` × `buildNightsRangeExplicit(min, max)` → la grilla salida×noches. (Código, en `discovery.ts`.)
2. **Consulta proveedores en cascada:**
   - **Capa 1 (referencia barata):** barre `gflights` (rápido, a veces bloqueado por Google) → `itamx` (real, lento). Precios `estimated`.
   - **Capa 2 (verificación vendible):** `verifyTopK` toma las **8 celdas más baratas** (`MONTH_TOP_K`) y las re-consulta en el proveedor **reservable** (Ignav). Esas pasan a `confidence: "confirmed"`.
   - **Capa 3 (fallback):** si el nativo no trajo precios, fan-out reservable capeado.
3. **Normaliza:** `withUsdRows` convierte a USD con la tabla FX y etiqueta `estimated`/`confirmed`.
4. **Compara / score:** el research solo mete al pool celdas **`confirmed`** ([research/route.ts:220](src/app/api/quote/research/route.ts)); luego `scoring/engine.score()`.
5. **Buena oportunidad = ** el `bestOverall` del score (argmax), y la más barata (`cheapest`) siempre queda expuesta con su delta.
6. **Dónde entra la IA:** solo **después**, para narrar (`explainResearch`/`explainGrid`) o, opcionalmente, para reordenar la escalera de estrategias (`rankLadder`).
7. **Dónde NO debe entrar (y no entra):** en generar combinaciones, elegir proveedor, convertir moneda, decidir la mejor celda.

> ⚠️ **Ojo con el calendario nativo (memoria del proyecto):** el `minPrice` del calendario de ITA es **estimado** (3-24% arriba de la tarifa real). Por eso la capa 2 re-preca las top-K en Ignav antes de tratarlas como vendibles. Nunca se rankea un precio estimado como si fuera confirmado.

**Respuesta directa:** la IA **recibe resultados ya calculados**. No orquesta el motor de búsqueda (salvo el reordenamiento opcional de estrategias, que igual no toca precios).

---

## 5. RANKING

Sistema en [`scoring/engine.ts`](src/lib/scoring/engine.ts) + pesos en [`weights.ts`](src/lib/scoring/weights.ts). **Determinista y reproducible.**

- **Variables:** `price`, `duration`, `stops`, `schedule`, `hotel` (este solo si hay paquete).
- **Pesos por defecto (agencia, liderado por precio):** `price 50, duration 15, stops 15, schedule 10, hotel 10` ([weights.ts:16](src/lib/scoring/weights.ts)).
- **Perfiles fijos adicionales:** `VALUE_WEIGHTS` y `SCHEDULE_WEIGHTS` para las vistas "Best Value" y "Best Schedule".
- **Cómo funciona:** filtra por restricciones duras (`passesConstraints`) → normaliza cada criterio min-max a 0..1 → suma ponderada re-normalizada (`weightedOverall`) → `argmax` para producir **4 rankings nombrados**: Cheapest, Best Value, Best Schedule, **Best Overall**.
- **¿Configurables?** ✅ Sí, son **datos**, no código: panel (`.runtime-settings.json`) → env (`SCORING_WEIGHTS`) → default ([config.ts:207](src/lib/config.ts)).
- **¿Determinísticos?** ✅ Total, incluso el desempate (`argmaxBy`: por precio asc, luego id).
- **¿La IA puede modificar los pesos?** 🟡 Puede **proponerlos** desde el brief (`parseIntent` → `weights`), pero el humano los ve/edita en los chips y el motor los aplica. La IA no los cambia en runtime por su cuenta.
- **¿La IA solo interpreta el ranking?** ✅ Exacto: lo **explica** después (`explain`).
- **"Más barato" vs "mejor opción":** `cheapest` = precio mínimo; `bestOverall` = argmax del score con los pesos activos. Una opción >+25% sobre la más barata se marca `premium` y **no** se autoselecciona (`DEFAULT_PREMIUM_UPLIFT`).

> **Optimización matemática (determinista):** filtrado, normalización, suma ponderada, argmax, delta vs. barata. **Juicio de IA:** ninguno en el ranking; solo la redacción posterior.

---

## 6. CONTEXTO Y MEMORIA

| Tipo | ¿Existe? | Dónde vive | ¿Llega al LLM? |
|------|----------|------------|-----------------|
| Estado de sesión | ✅ | [`QuoteSession`](src/lib/quote/session.ts) (React reducer, en memoria del navegador) | ❌ No |
| Datos del usuario/agencia | 🟡 config | `.runtime-settings.json` / env ([config.ts](src/lib/config.ts)) | ❌ No (salvo `market` a los planes) |
| Preferencias del cliente | ✅ | `intent.preferences` (pesos+restricciones) | 🟡 Parcial: el brief crudo sí; el estado no |
| Resultados de búsqueda | ✅ | grid/pool en la respuesta HTTP | 🟡 Solo comprimidos en un **FactSheet cerrado** para `explain` |
| "contextoPack" | ❌ **No existe** en el código | — | — |
| Memoria persistente | ❌ **No existe** | — | — |
| Historial de conversación | ❌ **No existe** (cada llamada es one-shot) | — | — |
| Info del proyecto | ❌ No se le pasa al modelo | — | — |

**Lo que realmente recibe el LLM en cada llamada:** un `system` fijo + un `user` acotado (o el brief, o un FactSheet JSON cerrado). Nada más. No hay estado que se acumule entre turnos.

---

## 7. TOOLS / MCP

**Dentro de la app web NO hay tools de LLM.** Las "tools" existen en el servidor MCP [`mcp-server/index.mjs`](mcp-server/index.mjs), pensado para **Claude Desktop** (u otro cliente MCP). Filosofía declarada: *"Dos superficies, un cerebro determinista"* — el MCP **no duplica lógica**, cada tool llama la **misma API HTTP** que usa la web.

Tools expuestas:

| Tool | Qué hace | Parámetros | Devuelve | Llama a |
|------|----------|------------|----------|---------|
| `search_flights` | Vuelos reales (compactados) | origin, destination, fechas, pax, cabina | precio USD, escalas, duración, confirmed/estimated | `POST /api/flights` |
| `explore_dates` | Barrido mes × noches | origin, destination, startDate, windowDays, nights | cheapest + bestValue de la grilla | `POST /api/flights/discovery` |
| `search_hotels` | Hoteles con markup | destination, país, check-in/out, guests | lista con stars/precio | `POST /api/hotels` |
| `score_options` | Ranking determinista | candidatos USD, pesos, restricciones | 4 vistas nombradas | `POST /api/flights/score` |
| `parse_intent` | NL → intención estructurada | brief | intent + pesos/restricciones | `POST /api/ai/parse-intent` |
| `run_research` | Research a lo ancho (comparar destinos) | orígenes, destinos, ventana, noches, presupuesto | campeones por destino (solo confirmados) | `POST /api/quote/research` |

- **¿Quién puede llamarlas?** El cliente MCP externo (Claude Desktop). Ahí **sí** hay un loop de tool-calling real, pero lo hace **Claude Desktop, no la app**.
- **Internas vs. MCP:** las 6 son "hacia afuera". Las rutas HTTP son la superficie interna que ambas caras comparten.
- **¿Claude Desktop podría usar el mismo sistema?** ✅ Sí, ya está: `npm run mcp` levanta el server por stdio contra `COTIZADOR_BASE_URL`.
- **Qué falta para reutilizarlo fuera de esta app:** requiere que la app Next esté **corriendo** (el MCP es un proxy HTTP, no un paquete autónomo); auth/roles (hoy no hay); y desacoplar de `localhost:3000`.

### Los usos reales del LLM en el backend (verificado con grep):

1. `POST /api/ai/parse-intent` → `parseIntent` (interpretar) — **900 tokens, 30 s**
2. `POST /api/ai/parse-brief` → `parseBrief` (solo pesos/restricciones; legacy)
3. `POST /api/ai/explain` → `explain` (narrar ranking)
4. `POST /api/ai/explain-grid` → narrar la grilla
5. `POST /api/ai/explain-research` → narrar campeones del research
6. `POST /api/ai/grid-chat` → `routeGridChat` (answer vs deploy_bot)
7. `runResearch.ts` → `rankLadder` (reordenar la escalera — modo híbrido opt-in)

Los 7 tienen **fallback determinista** y validación (Zod o guarda numérica).

---

## 8. PROVIDERS

La IA **no sabe ni elige** el proveedor. Hay una **capa de abstracción por capacidades** ([`FlightCapabilities`](src/lib/flights/types.ts), [registry.ts](src/lib/flights/providers/registry.ts)):

| Proveedor | Rol | `bookable` | Capacidad clave |
|-----------|-----|------------|-----------------|
| **Ignav** | Único **reservable** (emite boleto) | ✅ | `reservableSearch` |
| **LiteAPI** | Hoteles (+ vuelos reservables, opcional) | ✅ vuelos | `reservableSearch` |
| **itamx** (ITA Matrix) | Precio de **referencia** (sidecar Python) | ❌ | `nativeMatrix` |
| **gflights** (Google Flights interno `fli`) | Referencia rápida (a veces bloqueada) | ❌ | `nativeMatrix` |
| **searchapi** | Referencia sin muro anti-bot (**fallback de gflights**) | ❌ | referencia |
| **apify-gflights** | Scraper pago de Google Flights (fallback, **off por defecto**) | ❌ | referencia |
| **Travelpayouts** | Calendario de precios (gratis, cacheable) | ❌ | `priceCalendar` |

- **Quién decide el proveedor:** el orquestador, **por capacidad** (`p.capabilities.reservableSearch`, `.nativeMatrix`), no por `if (id === ...)`. Lo confirma `monthDiscovery.ts:139,174,187`.
- **Selección/orden:** `flightsProviders()` (panel → env `FLIGHTS_PROVIDERS` → default `ignav`). Ignav siempre presente.
- **Híbrido de referencia:** `withReferenceFallback(gflights, searchapi)` — si el primario viene vacío (muro de Google), cae al fallback.

> ⚠️ **Footgun conocido (memoria del proyecto):** `.runtime-settings.json` (panel) **pisa** `FLIGHTS_PROVIDERS`. Ante lentitud rara en dev, revisar ese archivo primero.

---

## 9. EJEMPLO REAL, paso a paso

Pedido: *"Quiero viajar a Madrid desde Córdoba en octubre. Somos 2 personas. Buscame la mejor combinación entre precio, duración y cantidad de escalas."*

1. **Qué interpreta la IA** (`parseIntent` → `callOpenRouter`, JSON): `route {origins:[COR], destinations:[MAD]}`, `dateWindow {start:"2026-10-01", windowDays:30}`, `passengers {adults:2}`, `weights` con price/duration/stops repartidos, `constraints` (sin presupuesto explícito). Zod valida el **formato**; si algo falla, reintenta y si no cae a `heuristicIntent` (que, ojo, **no** mapea "Madrid"→MAD ni "octubre"→fecha: dejaría esos chips vacíos).
2. **Confirmación humana:** el vendedor ve los chips "Qué entendí" y corrige/valida COR y MAD.
3. **Tool / plan:** como hay **1 destino**, `runPrimary()` → `planSearch` → forma **"month"** (hay ventana + noches). *(Si fueran 2+ destinos, iría a `/api/quote/research`.)*
4. **Parámetros que se mandan:** a `POST /api/flights/discovery`: `origin COR, destination MAD, startDate, windowDays 30, nightsMin/Max, adults 2, cabin economy`.
5. **Qué devuelve la búsqueda:** `runMonthDiscovery` → grilla salida×noches; barrido de referencia (estimated) + verificación de las 8 más baratas en Ignav (confirmed), todo en USD.
6. **Ranking:** `scoring/engine.score()` con los pesos activos → `cheapest`, `bestValue`, `bestSchedule`, **`bestOverall`** (argmax). Determinista.
7. **Qué recibe de vuelta la IA:** un **FactSheet cerrado** (`buildFactSheet`) con solo los números citables de las 4 vistas.
8. **Cómo decide qué recomendar:** **no decide la IA** — `bestOverall` ya salió del motor. La IA solo redacta el trade-off.
9. **Respuesta final:** `explain()` llama al LLM con el FactSheet; el texto pasa la guarda `validateNumbers` (todo número debe existir en el FactSheet). Si aparece un número inventado o el LLM falla → `templateExplanation()` (fallback determinista, siempre correcto). La UI muestra la grilla + las 4 vistas + la frase.

---

## 10. DIAGRAMA de la arquitectura actual

```
                          VENDEDOR (lenguaje natural)
                                    │
                                    ▼
                        UI  TripBrief.tsx  "Contame el viaje"
                                    │  POST /api/ai/parse-intent
                                    ▼
        ┌───────────────── INTERPRETACIÓN ──────────────────┐
        │  parseIntent()                                     │
        │   ├─ callOpenRouter (Kimi K2) → JSON → Zod  [LLM]  │
        │   └─ si falla ⇒ heuristicIntent() (regex) [CÓDIGO] │
        └────────────────────────┬───────────────────────────┘
                                  ▼
                    CHIPS "Qué entendí"  ── HUMANO CONFIRMA/CORRIGE ──┐
                                  │                                    │ (nada se busca
                                  ▼                                    │  sin confirmar)
                    planSearch / planResearch  [CÓDIGO]  ◄─────────────┘
                                  │  (forma month/search + costo estimado + confirm)
                 ┌────────────────┴─────────────────┐
        1 destino│                                   │2+ destinos
                 ▼                                   ▼
   /api/flights/discovery                  /api/quote/research
   runMonthDiscovery [CÓDIGO]              researchDirector [CÓDIGO de REGLAS]
                 │                          ├─ buildLadder (escalera fija)
                 │                          └─ rankLadder [LLM opt-in: reordena]
                 ▼                                   │
      ┌────────── MOTOR DE BÚSQUEDA (determinista) ──┘
      │  PROVIDERS (por CAPACIDAD, no por IA):
      │   gflights/itamx (referencia, estimated)
      │   → verifyTopK en Ignav (reservable, confirmed)
      ▼
   NORMALIZACIÓN a USD + procedencia  (tabla FX)   [CÓDIGO]
      ▼
   SCORING  scoring/engine.score()                 [CÓDIGO]
      → Cheapest · Best Value · Best Schedule · Best Overall (argmax)
      ▼
   FactSheet CERRADO (buildFactSheet)              [CÓDIGO]
      ▼
   EXPLICACIÓN  explain / explainGrid / explainResearch
      ├─ callOpenRouter (Kimi K2)  [LLM]
      ├─ validateNumbers (guarda anti-alucinación) [CÓDIGO]
      └─ si falla/inventa ⇒ templateExplanation() [CÓDIGO]
      ▼
   RESPUESTA / RECOMENDACIÓN (UI: grilla, ResearchResults, frase)

   ── Superficie paralela ──
   Claude Desktop  ──(MCP stdio)──►  mcp-server/index.mjs  ──(HTTP)──►  las MISMAS rutas /api/*
   (acá SÍ hay tool-calling, pero lo hace Claude Desktop, no la app)
```

---

## 11. AUDITORÍA DE LA IA

**Clasificación por componente:**

| Componente | Estado |
|-----------|--------|
| Motor de scoring/ranking (`scoring/engine.ts`) | 🟢 Bien implementado (puro, testeado, configurable) |
| Interpretación de intención (`parseIntent`) | 🟢 Bien (LLM + Zod + retries + fallback) |
| Guarda anti-alucinación (`factsheet.ts`/`validateNumbers`) | 🟢 Bien — patrón sólido |
| Motor de búsqueda mes×noches (`monthDiscovery`) | 🟢 Bien (cascada + verificación top-K) |
| Capa de proveedores por capacidad (`registry`) | 🟢 Bien — extensible |
| Research director (escalera determinista) | 🟢 Bien como motor de reglas |
| Explicación por LLM (`explain*`) | 🟢 Funciona con fallback correcto |
| Fallback heurístico de intención | 🟡 No mapea ciudad→IATA ni fechas relativas ("octubre") — degrada sin la key |
| Cerebro híbrido (`rankLadder`) | 🟡 Existe pero es opt-in y marginal (solo reordena, no mejora precios) |
| Memoria / historial conversacional | ⚪ No implementado |
| "contextoPack" | ⚪ No existe |
| Loop de agente / tool-calling en la app | ⚪ No existe (solo vía Claude Desktop + MCP) |
| Control de gasto en tokens de LLM | 🟡 Solo `max_tokens`+timeout; sin contador |
| Comparar vuelo+hotel por IA | ⚪ El paquete se arma determinista; la IA no lo compara |

**Respuestas directas:**

1. **¿Tenemos un agente/orquestador de IA?** ❌ No. Tenemos orquestadores **deterministas**; el LLM es una función de borde. El único agente real es Claude Desktop hablándole al MCP.
2. **¿La IA decide qué buscar?** ❌ No. Propone parámetros; el humano confirma; una regla (`planSearch`) decide la forma.
3. **¿La IA explora alternativas?** 🟡 La *exploración* la hace el `researchDirector` (reglas). La IA solo puede reordenar la escalera (opt-in).
4. **¿La IA puede usar el motor de fechas flexibles?** 🟡 Indirecto: interpreta la ventana/noches; el motor mes×noches lo corre el código. Vía MCP, Claude Desktop sí puede invocar `explore_dates`.
5. **¿La IA compara vuelos + hoteles?** ❌ No. El paquete y su score son deterministas.
6. **¿Entiende preferencias ambiguas?** ✅ Sí ("barato", "sin escalas largas" → pesos/restricciones), con fallback más pobre.
7. **¿Explica por qué eligió una opción?** ✅ Sí, pero explica una elección que **hizo el motor**, no la IA.
8. **¿Detecta malos resultados y vuelve a buscar?** 🟡 Sí, pero **por reglas**: el `researchDirector` reintenta con palancas (widen-dates, alt-airports…) hasta meseta o presupuesto. No es la IA la que "se da cuenta".
9. **¿Existe memoria real?** ❌ No.
10. **¿Arquitectura lista para más proveedores?** ✅ Sí — contrato de capacidades + registry.
11. **¿Arquitectura lista para MCP?** ✅ Sí — el server MCP ya existe y funciona.
12. **¿Qué parte de la IA está terminada?** La interpretación de briefs, la narración con guarda anti-alucinación, y el MCP. Son sólidos y testeados.
13. **¿Qué es solo infraestructura para el futuro?** El `QuoteSession` (base para multi-turno), el cerebro híbrido `rankLadder`, y el MCP como puente a un agente externo.

---

## EN UNA FRASE

> Hoy la IA **lee el pedido del vendedor en español y lo convierte en parámetros de búsqueda**, y al final **escribe una o dos frases explicando qué conviene** — y nada más. Todo lo que decide, busca, calcula, convierte y rankea es **código determinista**; si la IA no está disponible, el sistema funciona igual con reglas.

## LA PARTE QUE TODAVÍA NO ES IA (parece inteligente, pero es código)

- **"Elegir la mejor combinación precio/duración/escalas"** → suma ponderada + argmax (`scoring/engine.ts`).
- **"Explorar el mes y encontrar la oportunidad"** → barrido determinista mes×noches + verificación top-K (`monthDiscovery.ts`).
- **"El bot que prueba estrategias y compara destinos"** → escalera fija de palancas con parada por meseta/presupuesto (`researchDirector.ts`). Explícitamente *"NO es un agente LLM"*.
- **"Sabe qué proveedor usar"** → contrato de capacidades + orden de config (`registry.ts`).
- **"Convierte monedas"** → tabla FX que controla la agencia (`pricing/fx.ts`).
- **"Recomienda una opción"** → la recomendación (`bestOverall`) la calcula el motor; la IA solo la narra.
- **"Decide reintentar cuando hay malos resultados"** → regla de meseta/presupuesto, no juicio de IA.
- **"Chat de la grilla que despliega el bot"** → 🟡 medio-y-medio: el LLM elige `answer`/`deploy_bot`, pero hay un fallback por regex (`gridChat.ts`) que hace lo mismo sin IA.

Esto te deja el terreno claro para decidir, sobre datos reales, **qué responsabilidades querés mover a la IA** (¿que orqueste el research de verdad? ¿que compare vuelo+hotel? ¿memoria de cliente?) y **cuáles conviene mantener deterministas** (precio, ranking, conversión, selección de proveedor).
