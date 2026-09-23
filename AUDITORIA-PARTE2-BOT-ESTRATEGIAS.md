# AUDITORÍA PARTE 2 — Bot + Estrategias + Orquestación

**Fecha:** 2026-09-21
**Alcance:** capa de IA/Bot, orquestación, ladder de estrategias, scoring aplicado.
**Prerrequisito:** este documento asume leída la `AUDITORIA-PARTE1-MOTOR-PROVIDERS-MCP.md`. Las dependencias hacia el motor se citan como `1.x`.

---

## 1. EXECUTIVE SUMMARY

**El bot ya es un orquestador real — y está mejor diseñado de lo que el pliego asume. El problema no es que le falten estrategias: es que las que tiene no pueden verificar lo que encuentran.**

Seis conclusiones:

1. **El "cerebro" ya existe y es determinista por decisión, no por omisión.** `researchDirector.ts` corre un ladder de 5 palancas (`baseline`, `pos-sweep`, `widen-dates`, `alt-airports`, `relax-filters`), alimenta un pool común, recomputa el objetivo tras cada movida, y para por **meseta** (K movidas sin mejora) o **presupuesto** (llamadas + wall-clock). Esto es exactamente la arquitectura que el pliego pide construir. **Ya está construida.**

2. **La IA ya elige estrategias, con barandas correctas.** Con `?directed=true`, `chooseNextMove` le muestra a la IA un contexto **sin precios** (destinos, palancas disponibles, historial `improved/foundConfirmed`, fracción de presupuesto) y recibe la próxima palanca. Si inventa una que no existe → cae al orden determinista (`researchDirector.ts:495`). `baseline` se corre siempre primero por código. **La IA elige el orden; nunca el número.** Esa disciplina es el activo más valioso del proyecto.

3. **La pieza que falta no es una estrategia: es `verify_price`.** Toda palanca nueva (multi-region, one-way combo) encuentra candidatos cuyo precio es `estimated`. El pool solo admite `confirmed` (`researchPool.ts`, regla dura). Resultado: **una estrategia que encuentre una oportunidad real no puede probarlo, y el sistema la descarta.** Sin verificación, agregar estrategias es agregar ruido.

4. **El feedback del loop es demasiado pobre para que la IA decida bien.** La IA ve `improved: boolean` y `foundConfirmed: number` — no ve *cuánto* mejoró ni *dónde*. Decidir "¿sigo explorando MAD o me muevo a BCN?" con un booleano es adivinar. Esto es barato de arreglar y mejora la calidad de las decisiones más que agregar tres palancas nuevas.

5. **El loop no tiene backtracking.** `run` es un `Set`: una palanca corrida nunca se repite. Es un ladder con poda, no un buscador. Para "combinar estrategias" (lo que el pliego pide en PARTE 2.5) hace falta poder correr `pos-sweep` *sobre el resultado de* `widen-dates`, y hoy eso no es expresable.

6. **Hay tres parsers del mismo dominio.** `parseIntent` (LLM), `refineIntent` (regex español, ~120 líneas) y `heuristicIntent` (fallback) extraen **los mismos campos** con reglas distintas. Y las reglas de negocio están **duplicadas en el prompt y en el código**: `parseIntent.ts:100-107` le dice al modelo *"usá windowDays 30 (nunca 0)"* y `intentFromLlm:207-228` vuelve a aplicar `wd >= 1 ? wd : 30`. Misma regla, dos lenguajes, divergencia garantizada.

**Veredicto:** de las 5 ideas del pliego, **una es claramente buena** (multi-region), **una es buena con condiciones** (one-way combination), **una debe descartarse** (skiplagging), **una ya existe y hay que profundizarla** (sistema de estrategias), y **una es un refactor caro disfrazado de feature** (combinación de métodos de reserva).

---

## 2. ESTADO ACTUAL DEL BOT

### 2.1 Qué EXISTE

| Capacidad | Dónde | Calidad |
|---|---|---|
| Ladder de 5 palancas | `researchDirector.ts:27`, `buildLadder:199-268` | **Muy buena** — determinista, parámetros explícitos |
| Loop con pool compartido | `runResearchDirector:344-556` | **Muy buena** — recomputa objetivo tras cada movida |
| Parada por meseta | `:351`, `:418` (`patience` default 2) | **Buena** |
| Parada por presupuesto | `researchBudget.ts` | **Muy buena** — llamadas/proveedor + wall-clock |
| IA elige próxima palanca | `chooseNextMove.ts`, gate `?directed=true` | **Muy buena** — contexto sin precios, baranda dura |
| IA reordena todo el ladder | `rankLadder.ts`, gate `?hybrid=true` | **Parkeado** (código con tests, nunca default) |
| Métrica directed-vs-determinista | `researchMetrics.ts`, `DirectorMetric` | **Excelente decisión** — mide antes de promover |
| Guarda anti-alucinación numérica | `factsheet.ts:115-152` | **Excelente** — set cerrado de números permitidos |
| Fallback determinista en cada punto IA | los 6 prompts | **Muy buena** |
| Scoring aplicado | `scoring/engine.ts` vía `researchPool` | **Muy buena** — solo `confirmed` entra al ranking |
| Detección de oportunidad | `opportunity.ts` (`≤p25 && <mediana-10%`) | **Buena** — determinista |

### 2.2 Qué está PARCIAL o falta

- **`pos-sweep` está off** (`researchDirector.ts:221-226`) — correcto hoy: sin el campo `market` en el resultado (ver Parte 1, §5.1), la palanca produciría dos listas indistinguibles.
- **`rankLadder` / `hybrid` es código muerto** — tiene tests, nunca es default. Decidir: promover o borrar.
- **La ruta no-streaming es one-shot** — `/api/quote/research` sin `?stream` corre `planResearch` → una movida por destino, **sin ladder** (`route.ts:198-286`). Hay dos comportamientos distintos bajo la misma URL.
- **Sin `verify_price`** — ver §1.3.
- **Sin comparación estructural** — no hay forma de comparar "round-trip vs one-way+one-way" como alternativas equivalentes.
- **Sin telemetría de costo LLM** — `callOpenRouter` descarta `data.usage` (`openrouter.ts:70`), que trae tokens y costo. No se sabe cuánto cuesta la IA ni cuán seguido cae al fallback.

### 2.3 El modelo de IA

Un solo provider: **OpenRouter**, default `moonshotai/kimi-k2` (`config.ts:265`). **Sin SDK** — `fetch` crudo. **Sin tool-calling ni function-calling**: el body solo tiene `model, temperature, max_tokens, messages`. Todo el "agentismo" es texto → JSON parseado a mano con `extractJson()` (`indexOf("{")` / `lastIndexOf("}")`) validado con Zod.

**Esto es una limitación relevante para el pliego.** El objetivo declarado es "la IA usa las herramientas del cotizador". Hoy la IA **no llama herramientas**: recibe un contexto y devuelve un JSON con una decisión. El MCP expone tools para *Claude Desktop*, pero el bot interno no las usa — usa el ladder. Son dos caminos distintos que el pliego trata como uno solo.

**Mi recomendación:** **no migrar el bot interno a tool-calling.** El ladder determinista con IA eligiendo el orden es más barato, más predecible, más testeable y más auditable que un agente con tool-calling libre. El tool-calling tiene sentido en el MCP (Claude Desktop, exploración humana), no en el loop de producción que gasta dinero. Mantener los dos caminos separados es la decisión correcta y ya está tomada.

---

## 3. AUDITORÍA — SISTEMA DE ESTRATEGIAS

### 3.1 ¿Dónde vive el concepto de "estrategia"?

En **dos** lugares, y conviene no confundirlos:

**a) Forma de búsqueda** (`planSearch.ts:122`):
```ts
const shape = start && nights ? "month" : "search";
```
Una línea, regla dura. La IA no la toca. El comentario es explícito: *"la FORMA la decide una regla, no la IA"*. **Correcto** — acota el costo.

**b) Palancas de exploración** (`researchDirector.ts:199-268`): las 5 del ladder, construidas de forma 100% determinista con parámetros hardcodeados (`+14 días` de ventana, `nights.min-1 / max+2`, `calls = 8` por movida).

### 3.2 ¿Qué decide la IA y qué decide el código?

| Decisión | Quién | Evidencia |
|---|---|---|
| Forma (month vs search) | **Código** | `planSearch.ts:122` |
| Qué palancas existen | **Código** | `buildLadder` |
| Parámetros de cada palanca | **Código** | `+14 días`, `min-1/max+2` hardcodeados |
| **Orden de las palancas** | **IA** (si `?directed`) | `chooseNextMove.ts` |
| **Cuándo parar** | **IA propone, código decide** | IA puede decir `"stop"`; meseta y presupuesto cortan igual |
| Precio, ranking, conversión | **Código, siempre** | `scoring/engine.ts`, `fx.ts` |

**Esta separación es correcta y no la tocaría.** Es el diseño que el pliego pide, ya implementado.

### 3.3 Lo que la arquitectura permite y lo que no

| Capacidad que pide el pliego | ¿Hoy? | Por qué |
|---|---|---|
| Seleccionar estrategias | ✅ Sí | `chooseNextMove` |
| Crear una secuencia de búsqueda | ✅ Sí | el ladder *es* una secuencia |
| Probar alternativas | ✅ Sí | cada palanca es una alternativa |
| Comparar resultados | ⚠️ Parcial | compara **dentro** del pool por destino; no compara **estructuras** |
| Volver a buscar ante oportunidad | ❌ **No** | `run` es un `Set` — no hay backtracking |
| **Combinar** estrategias | ❌ **No** | las palancas son mutuamente excluyentes, no componibles |
| Detener cuando no tiene sentido | ✅ Sí | meseta + presupuesto |

**Los dos huecos reales son backtracking y composición.** El pliego los nombra ("vuelva a buscar si encuentra una oportunidad", "combinar estrategias") y son legítimos. Pero ambos dependen de `verify_price`: sin poder confirmar que una oportunidad es real, volver a buscar sobre ella es perseguir ruido.

### 3.4 Evaluación de las estrategias propuestas en el pliego

El pliego lista 14 estrategias candidatas. **No todas merecen existir.** Mi lectura:

| Estrategia | Veredicto | Razón |
|---|---|---|
| **Cheapest** | ✅ **Ya existe** | `RankingResult.cheapest` |
| **Best Value** | ✅ **Ya existe** | `VALUE_WEIGHTS` |
| **Fastest** | ⚠️ **Existe a medias** | hay sub-score `duration`; falta el ranking nombrado. Trivial de agregar |
| **Best Schedule** | ✅ **Ya existe** | `SCHEDULE_WEIGHTS` |
| **Flexible Dates** | ✅ **Ya existe** | palanca `widen-dates` |
| **Flexible Duration** | ✅ **Ya existe** | el eje `nights` del discovery **es** esto |
| **Alternative Airports** | ✅ **Ya existe** | palanca `alt-airports` |
| **Multi-region** | 🔨 **Construir** | palanca escrita, bloqueada por Parte 1 |
| **One-way Combination** | 🔨 **Construir, con condiciones** | ver §4.2 |
| **Lowest Total Cost** | 🔨 **Construir** | el paquete vuelo+hotel existe pero no como *estrategia* de búsqueda |
| **Lowest Price With Baggage** | ⚠️ **Investigar** | bloqueado: `bags` se pierde en todas las fuentes de referencia (Parte 1, §3.4) |
| **Multi-city / Open-jaw** | ⚠️ **Investigar** | requiere `slices[]` — el refactor más caro |
| **Mixed Providers** | ❌ **Descartar como estrategia** | ya ocurre por diseño: el agregador consulta todos. No es una estrategia, es el comportamiento base |
| **Skiplagging** | ❌ **Descartar** | ver §4.3 |

**Conclusión: de 14 "estrategias", 7 ya existen, 3 valen la pena construir, 2 hay que investigar, 2 descartar.** El pliego sobreestima cuánto falta. Lo que falta no es cantidad de estrategias: es **profundidad** (verificación, backtracking, composición).

---

## 4. ANÁLISIS DE CADA IDEA

### 4.1 Multi-region / cambio de mercado de venta

**Estado: PARCIAL. Recomendación: IMPLEMENTAR (después de los fixes de Parte 1).**

Del lado del bot **ya está todo**: la palanca existe (`researchDirector.ts:221-226`), `market` viaja hasta el provider (verificado end-to-end), `chooseNextMove` ya la conoce (`"reintenta con otro punto de venta"`). Solo está detrás de un flag.

**Lo que falta es del motor, no del bot** (los 5 bloqueantes de Parte 1 §5.1). El más grave para el bot: **sin campo `market` en `FlightResult`, el pool no puede distinguir un precio de AR de uno de BR** — los mezclaría como si fueran el mismo mercado, y el "campeón" sería arbitrario.

**Riesgo específico del bot:** `pos-sweep` multiplica el costo por cantidad de mercados. Con `maxCallsByProvider: {ignav: 40}`, agregar 3 mercados × 3 destinos consume el presupuesto entero en una sola palanca. **Hay que acotarla**: `pos-sweep` solo sobre el **campeón ya encontrado**, no sobre toda la ventana. Eso la vuelve barata (1-2 llamadas por candidato) y es además la semántica correcta: *"encontré este vuelo, ¿está más barato en otro mercado?"* — exactamente lo que el pliego describe.

**Regla de presentación no negociable:** un precio de mercado alternativo solo se muestra como **vendible** si se verificó contra fuente reservable en ese mercado. Si no, es `reference` y se etiqueta. El sistema ya tiene `confidence`/`kind` para esto.

### 4.2 One-way Combination

**Estado: NO EXISTE. Recomendación: IMPLEMENTAR, pero después de multi-region y verificación.**

**Viabilidad técnica: alta.** Ignav ya expone `/fares/one-way` (`client.ts:162`) y el sistema ya sabe buscar one-way. Construir "EZE→MAD + MAD→EZE por separado y sumar" es mecánicamente simple.

**La dificultad no es buscar: es modelar y presentar.** Tres problemas concretos:

1. **`FlightResult` no puede representar una combinación.** Es `outbound` + `inbound | null`, de **un** provider, con **un** `providerRef`. Una combinación de dos one-way son dos resultados con dos precios y dos links. **No hay tipo para esto.** Se necesita un `CombinedItinerary { legs: FlightResult[], totalUsd, risks[] }` — nuevo tipo, no refactor del existente (más barato que `slices[]`).

2. **El scoring no lo soporta.** `ScoreCandidate` asume un precio y una duración. Una combinación tiene precio sumado, duración sumada, y **riesgo** que hoy no es una dimensión. Habría que agregar un criterio `risk` o penalizar en `schedule`.

3. **El riesgo real de combinar tickets** — y acá la ausencia de emisión propia (Parte 1, §1.3) **ayuda**: la agencia no emite, manda a OTAs. Entonces el riesgo no es de emisión sino operativo y debe declararse al vendedor:
   - Si el tramo 1 se cancela/atrasa, el tramo 2 **no se reacomoda** (son contratos independientes).
   - Equipaje **no se factura hasta destino final**: hay que retirar y re-despachar.
   - Requiere **re-check-in** y a veces salir de la zona estéril (migraciones).
   - Dos cargos en la tarjeta, posiblemente en dos monedas.

**Recomendación de presentación:** mostrar la combinación **siempre con el round-trip al lado** y el ahorro explícito, más un bloque de riesgos no colapsable. Nunca autoseleccionarla como `bestOverall` sin que el vendedor la acepte. El sistema ya tiene el patrón: `premium` marca opciones caras y no se autoselecciona — mismo mecanismo, señal inversa.

**Condición de entrada:** requiere `verify_price` (ambos tramos deben ser `confirmed`, o la suma es ficción).

### 4.3 Skiplagging (hidden-city)

**Estado: NO EXISTE. Recomendación: DESCARTAR.**

Lo evalúo técnicamente y la respuesta es no, por razones acumulativas:

**Viabilidad técnica: baja-media.** Detectar hidden-city requiere buscar `EZE→X` con escala en `MAD` y comparar contra `EZE→MAD` directo. El sistema **puede** hacerlo (tiene los segmentos en `FlightLeg.segments`). Pero el costo de búsqueda se multiplica: hay que probar N destinos-señuelo por cada destino real. Con el presupuesto actual (40 llamadas) es inviable sin recortar todo lo demás.

**Los bloqueantes no son técnicos:**

1. **Solo funciona one-way sin equipaje despachado.** El equipaje va al destino final del ticket. Un viaje de agencia con valija despachada lo hace inaplicable de entrada.
2. **Anula el tramo de vuelta.** Si se usa en un round-trip, la aerolínea cancela el resto del ticket. Para una agencia que vende ida y vuelta, es directamente incompatible.
3. **Violación explícita del contrato de transporte.** Las aerolíneas lo prohíben en sus condiciones. Han cerrado cuentas de programas de pasajero frecuente y han demandado a agregadores que lo promueven (caso Lufthansa vs. Skiplagged). **Una agencia con acuerdos comerciales con aerolíneas se expone a perderlos.**
4. **Responsabilidad profesional.** Una agencia que vende un ticket sabiendo que el cliente no lo va a completar está vendiendo un producto que no funciona como se declara. Si la aerolínea reacciona, el reclamo es contra la agencia.

**El riesgo no es proporcional al beneficio.** El mismo esfuerzo invertido en multi-region + one-way combination produce ahorros comparables **sin exponer a la agencia**.

**Mi recomendación:** no implementarlo, ni siquiera como "experimental con advertencia". Una función experimental en un cotizador interno termina usándose. Si en algún momento se quiere revisar, que sea una decisión de negocio documentada, no una feature que aparece porque estaba en una lista.

### 4.4 Expansión del sistema de estrategias

**Estado: EXISTE. Recomendación: PROFUNDIZAR, no ensanchar.**

Ver §3.4: 7 de 14 ya existen. Lo que falta es profundidad. Cuatro mejoras concretas, en orden de impacto:

**a) Feedback rico en el loop (P1, barato).** Hoy la IA ve `improved: boolean`. Debería ver **magnitud relativa**: `"mejoró ~8% en MAD, no mejoró en BCN"` — sin precios absolutos (mantiene la guarda anti-alucinación). Con eso, "¿sigo acá o me muevo?" pasa de adivinar a decidir. **Es la mejora de mayor relación valor/esfuerzo de toda la PARTE 2.**

**b) Backtracking acotado (P2).** Permitir re-correr una palanca con parámetros distintos cuando aparece una oportunidad verificada. Requiere cambiar `run: Set<lever>` por `Set<lever+params>` y un tope duro de re-entradas (2) para que no cicle.

**c) Composición de palancas (P2).** Hoy son excluyentes. `pos-sweep` sobre el resultado de `widen-dates` no es expresable. Modelar la movida como `{ base, modifiers[] }` en vez de `lever` plano.

**d) Ranking `Fastest` (P3, trivial).** El sub-score existe; falta exponerlo como vista nombrada.

**Lo que NO haría:** agregar palancas nuevas antes de (a). Más palancas con feedback binario = más ruido, no más valor.

### 4.5 Combinación de métodos de reserva

**Estado: NO EXISTE. Recomendación: INVESTIGAR (es un refactor, no una feature).**

El pliego pregunta: *"¿Puede el Bot buscar diferentes estructuras de reserva y compararlas como alternativas equivalentes?"*

**Respuesta directa: no, y el obstáculo es el modelo de datos, no el bot.**

Para comparar round-trip vs one-way+one-way vs multi-city vs open-jaw como alternativas equivalentes hace falta un tipo común que represente **"una forma de armar este viaje"** con su precio total, sus riesgos y sus links. Hoy `FlightResult` representa **una** estructura (RT o OW) de **un** provider.

**Dos caminos, muy distinto costo:**

| Camino | Qué habilita | Costo | Riesgo |
|---|---|---|---|
| **A. `TripStructure` como envoltorio** — nuevo tipo que agrupa 1..N `FlightResult` con total, riesgos y links | RT vs OW+OW, mixed providers, mixed markets | **Medio** — tipo nuevo, no toca los existentes | **Bajo** |
| **B. `slices[]` en el núcleo** — refactor de `FlightSearchParams`/`FlightResult` | Todo lo de A **+ multi-city + open-jaw nativos** | **Alto** — 7 providers, scoring, discovery, quote, UI | **Alto** — 549 tests |

**Recomendación: camino A primero.** Cubre one-way combination y multi-region comparado, que son las dos ideas con valor real del pliego, **sin tocar el tipo núcleo**. El camino B solo se justifica si multi-city resulta ser una necesidad real del negocio — y eso todavía no está demostrado. Hacer B "por si acaso" es el error caro de este roadmap.

---

## 5. TABLA DE SCORING — PARTE 2

Escala 0-10. **Complejidad y Riesgo: más alto = peor.**

| # | Idea | Valor | Viabilidad | Compl. | Depend. | Riesgo | Difer. | Prio | Estado | Recom. |
|---|---|---|---|---|---|---|---|---|---|---|
| 2.1 | **Feedback rico en el loop** | 9 | 10 | 2 | — | 1 | 6 | **P1** | Parcial | **Implementar** |
| 2.2 | **Activar `pos-sweep` acotado al campeón** | 9 | 8 | 3 | 1.2, 1.5, 1.4 | 3 | 9 | **P1** | Parcial | **Implementar** |
| 2.3 | **Telemetría de costo LLM** | 7 | 10 | 1 | — | 0 | 2 | **P1** | No existe | **Implementar** |
| 2.4 | **Unificar los 3 parsers de intención** | 7 | 8 | 4 | — | 3 | 1 | **P1** | Parcial | **Implementar** |
| 2.5 | **Sacar reglas de negocio de los prompts** | 6 | 9 | 3 | 2.4 | 2 | 1 | **P1** | Parcial | **Implementar** |
| 2.6 | **`TripStructure` (camino A)** | 8 | 7 | 5 | 1.3, 1.4 | 4 | 8 | **P2** | No existe | **Implementar** |
| 2.7 | **One-way Combination** | 8 | 7 | 5 | 2.6, 1.4 | 5 | 8 | **P2** | No existe | **Implementar** |
| 2.8 | **Ranking `Fastest`** | 4 | 10 | 1 | — | 0 | 1 | **P2** | Parcial | **Implementar** |
| 2.9 | **Backtracking acotado** | 6 | 7 | 5 | 2.1, 1.4 | 5 | 6 | **P2** | No existe | **Investigar** |
| 2.10 | **Composición de palancas** | 6 | 6 | 6 | 2.9 | 5 | 7 | **P2** | No existe | **Investigar** |
| 2.11 | **Lowest Total Cost (vuelo+hotel)** | 6 | 7 | 5 | 2.6 | 3 | 5 | **P2** | Parcial | **Investigar** |
| 2.12 | **Unificar ruta streaming/no-streaming** | 5 | 9 | 3 | — | 2 | 0 | **P2** | Parcial | **Implementar** |
| 2.13 | **Decidir `rankLadder`: promover o borrar** | 4 | 10 | 1 | 2.1 | 1 | 1 | **P2** | Código muerto | **Implementar** |
| 2.14 | **Lowest Price With Baggage** | 6 | 3 | 6 | Parte 1 §3.4 | 4 | 5 | **P3** | Bloqueado | **Investigar** |
| 2.15 | **Multi-city / Open-jaw (camino B)** | 7 | 4 | **9** | 1.13 | **7** | 9 | **P3** | No existe | **Investigar** |
| 2.16 | **Tool-calling en el bot interno** | 3 | 6 | 7 | — | 6 | 3 | **P3** | No existe | **Descartar** |
| 2.17 | **Skiplagging** | 2 | 4 | 7 | — | **9** | 5 | — | No existe | **Descartar** |

### Justificación de los scorings no obvios

**2.1 (Feedback rico) — Valor 9, Complejidad 2.** Es cambiar `improved: boolean` por una magnitud relativa en `LeverOutcome`. Cambio pequeño y localizado. Pero **toda decisión de la IA depende de esta señal**: mejorarla mejora cada palanca simultáneamente, hoy y las futuras. Mayor relación valor/esfuerzo de la Parte 2.

**2.2 (`pos-sweep`) — Diferenciación 9.** Es la capacidad que ningún cotizador genérico ofrece y que el negocio pidió explícitamente. Viabilidad 8 (no 10) porque depende de 3 ítems de Parte 1. Riesgo 3: acotada al campeón es barata; sin acotar consume el presupuesto entero.

**2.7 (One-way Combination) — Riesgo 5.** No es riesgo técnico sino de producto: presentar mal una combinación de tickets genera un problema operativo con un cliente real. El riesgo se mitiga con presentación (riesgos visibles, nunca autoseleccionada), no con código.

**2.15 (Multi-city, camino B) — Complejidad 9, Riesgo 7, pero Valor 7.** El valor es real. El problema es que **nadie demostró todavía que el negocio lo necesite**. Investigar = averiguar si hay demanda antes de pagar el refactor.

**2.16 (Tool-calling interno) — Descartar.** Ver §2.3: reemplazaría un ladder determinista, testeable y acotado por un agente libre que gasta dinero de forma impredecible. Sería un retroceso.

**2.17 (Skiplagging) — Riesgo 9.** El más alto de toda la auditoría. Ver §4.3.

---

## 6. DEPENDENCIAS — PARTE 2

```
[PARTE 1]
1.2 market en resultado ──┐
1.5 fix POS ──────────────┼──► 2.2 pos-sweep acotado ──┐
1.3 fingerprint ──┐       │                            │
                  ├──► 1.4 verify_price ───────────────┼──► [estrategias verificables]
                  │                                    │
                  └──► 2.6 TripStructure ──► 2.7 one-way combo
                                    │
                                    └──► 2.11 lowest total cost

2.1 feedback rico ──► 2.9 backtracking ──► 2.10 composición
        └──► 2.13 decidir rankLadder

2.4 unificar parsers ──► 2.5 reglas fuera de prompts

[independientes, hacer ya] 2.3 telemetría · 2.8 Fastest · 2.12 unificar rutas
```

**Camino crítico:** `1.4 verify_price` es el nodo del que cuelga todo. **Sin verificación, ninguna estrategia nueva aporta valor real** — solo produce candidatos que el pool descarta por no ser `confirmed`.

**Orden que evita rehacer trabajo:**
1. `2.1` (feedback) **antes** de cualquier palanca nueva — si no, se agregan palancas que la IA no sabe evaluar.
2. `1.4` **antes** de `2.2` y `2.7` — una estrategia que no puede verificar lo que encuentra es ruido.
3. `2.6` (`TripStructure`) **antes** de `2.7` — no hay dónde poner una combinación sin el tipo.
4. `2.9`/`2.10` **al final** — backtracking sobre señales pobres cicla.

---

## 7. RIESGOS — PARTE 2

| # | Riesgo | Prob. | Impacto | Mitigación |
|---|---|---|---|---|
| R10 | **`pos-sweep` sin acotar consume el presupuesto entero** | Alta si se activa tal cual | Alto | Acotar al campeón (1-2 llamadas), no a la ventana |
| R11 | **Estrategia encuentra oportunidad que no puede verificar** → se descarta o, peor, se muestra como vendible | **Alta hoy** | **Crítico** | `1.4 verify_price` como precondición |
| R12 | Combinación de one-way mal presentada → problema operativo con cliente real | Media | Alto | Riesgos visibles, RT al lado, nunca autoseleccionada |
| R13 | **Divergencia entre reglas del prompt y del código** (`windowDays`, rangos de edad) | **Ya ocurre** | Medio | `2.5` — una sola fuente de verdad |
| R14 | `validateNumbers` demasiado agresivo → fallback invisible y frecuente | Media-alta | Medio | `2.3` primero (medir), luego afinar |
| R15 | Backtracking cicla y agota presupuesto | Media si se apura | Alto | Tope duro de re-entradas; `2.1` antes |
| R16 | **Skiplagging dañaría relaciones comerciales con aerolíneas** | Alta si se implementa | **Crítico** | No implementarlo |
| R17 | Dos comportamientos bajo la misma URL (streaming vs no) | Media | Medio | `2.12` |
| R18 | `gridChat` pierde la decisión de ruteo si falla la guarda numérica del texto | Media | Medio | Separar decisión de redacción en dos pasos |

---

## 8. ROADMAP — PARTE 2

> Ninguna tanda arranca antes de la **Tanda B de Parte 1** (`verify_price`). Es la precondición dura.

### Tanda E — Higiene del bot (P1, independiente, hacer ya)

1. **Telemetría de costo LLM** (`2.3`) — leer `data.usage`, contar tokens y tasa de fallback. Una línea de cambio, desbloquea toda medición.
2. **Feedback rico en el loop** (`2.1`) — magnitud relativa sin precios absolutos.
3. **Ranking `Fastest`** (`2.8`) y **unificar rutas** (`2.12`).
4. **Decidir `rankLadder`** (`2.13`) — promover o borrar; no dejar código muerto con tests.

*Criterio de salida: se sabe cuánto cuesta la IA, cuán seguido falla, y la IA decide con señal útil.*

### Tanda F — Consolidación de intención (P1)

5. **Unificar los 3 parsers** (`2.4`) — un parser determinista canónico + LLM que solo completa lo que el determinista no pudo.
6. **Sacar reglas de negocio de los prompts** (`2.5`) — el prompt describe formato; el código aplica reglas.

### Tanda G — Multi-region operativo (P1-P2)

7. **Activar `pos-sweep` acotado al campeón** (`2.2`) — tras Parte 1 Tandas A y B.
8. Regla de presentación: alt-market solo `sellable` si se verificó en ese mercado.

*Criterio de salida: el bot encuentra el mismo vuelo más barato en otro mercado, lo verifica y lo muestra con su procedencia.*

### Tanda H — Estructuras alternativas (P2)

9. **`TripStructure`** (`2.6`) — envoltorio, sin tocar el tipo núcleo.
10. **One-way Combination** (`2.7`) — sobre `TripStructure`, con riesgos visibles.
11. **Lowest Total Cost** (`2.11`) si el paquete vuelo+hotel lo justifica.

### Tanda I — Investigación (P2-P3, no comprometer)

12. **Backtracking acotado** (`2.9`) y **composición** (`2.10`) — solo si la Tanda E muestra que la IA ya decide bien.
13. **Multi-city / `slices[]`** (`2.15`) — solo si el negocio demuestra la necesidad.
14. **Lowest Price With Baggage** (`2.14`) — bloqueado hasta que `bags` sobreviva la normalización.

**Descartados:** Skiplagging (`2.17`), tool-calling en el bot interno (`2.16`), Mixed Providers como estrategia (ya es el comportamiento base).

---

## 9. PROPUESTAS ADICIONALES DEL ARQUITECTO

Derivadas del código, no de un catálogo.

### P-B1. Separar "decidir acción" de "escribir texto" en `gridChat`

**Problema:** `gridChat.ts:38-41` le pide a la IA, en **una sola llamada**, que decida la acción (`answer | deploy_bot`) **y** redacte el texto. Si el texto falla `validateNumbers`, se pierde también la decisión de ruteo y cae a un regex (`DEPLOY_HINTS:36`). **Una decisión de producto se descarta por un problema de redacción.**
**Dónde:** `gridChat.ts`. **Prioridad:** P1. **Impacto:** el ruteo deja de depender de la prosa.

### P-B2. `validateNumbers` debe degradar, no tumbar

**Problema:** `factsheet.ts:115-152` rechaza **toda** la respuesta si aparece un dígito fuera del set permitido. Un año ("2026") o un número de vuelo tumba la explicación al fallback. El código lo admite (*"conservador a propósito"*). Combinado con la falta de telemetría (`2.3`), **nadie sabe cuán seguido pasa**.
**Por qué:** es probablemente la causa de una tasa de fallback alta e invisible.
**Dónde:** `factsheet.ts`. **Dependencia:** `2.3` primero (medir antes de tocar). **Prioridad:** P1.

### P-B3. `response_format: json_object` en lugar de `extractJson` artesanal

**Problema:** `extractJson` usa `indexOf("{")` / `lastIndexOf("}")` (`gridChat.ts:55-59`), replicado en 5 archivos. Falla con prosa que contenga llaves.
**Dónde:** `openrouter.ts` + los 6 call sites. **Prioridad:** P2. **Impacto:** elimina una clase de fallo silencioso y 5 duplicaciones.

### P-B4. Validar `preferences` en `/api/quote/research`

**Problema:** `route.ts:57` usa `preferences: z.any()`. Pesos negativos o `NaN` llegan directo al engine. Las demás rutas sí validan.
**Por qué:** cuando la IA proponga pesos por búsqueda, este es el punto de entrada.
**Dónde:** `research/route.ts`. **Prioridad:** P1. **Impacto:** cierra un agujero de validación en la ruta más cara.

### P-B5. Persistir el `DirectorMetric` y exponerlo

**Problema:** `researchMetrics.ts` escribe `.metrics/research.jsonl` **solo desde la ruta streaming** (`:341`), nunca desde la síncrona ni desde `/api/ai/**`. `summary()` existe **sin ningún consumidor**.
**Por qué:** la decisión "promover `directed` a default" depende de esta métrica. Sin lectura, la medición no cumple su propósito.
**Dónde:** `researchMetrics.ts` + endpoint de lectura. **Dependencia:** `2.3`. **Prioridad:** P1. **Impacto:** convierte una métrica escrita en una decisión informada.

### P-B6. Declarar el costo de cada palanca antes de correrla

**Problema:** `buildLadder` hardcodea `estimatedCalls = 8` para toda movida. Con `pos-sweep` acotado (1-2 llamadas) y `widen-dates` (más caro), esa constante se vuelve falsa y el presupuesto se consume mal.
**Por qué:** cuando haya 7 palancas con costos dispares, un estimador único distorsiona toda la planificación.
**Dónde:** `researchDirector.ts`. **Dependencia:** `2.2`. **Prioridad:** P2. **Impacto:** el presupuesto empieza a reflejar el gasto real.

---

## 10. CONCLUSIÓN ARQUITECTÓNICA — PARTE 2

### ¿La arquitectura está preparada?

**Sí — más de lo que el pliego asume.** El bot ya es un orquestador con ladder, pool compartido, parada por meseta y presupuesto, IA eligiendo orden con barandas duras, y una métrica para decidir si la IA conviene. Eso es la arquitectura que el pliego pide construir, ya construida y con tests.

Lo que falta no es arquitectura del bot: es **verificación** (del motor) y **profundidad de señal** (del loop).

### ¿Qué hay que corregir antes?

1. **`verify_price`** (Parte 1) — sin esto, ninguna estrategia nueva aporta valor verificable.
2. **Feedback rico en el loop** — sin esto, más palancas es más ruido.
3. **Telemetría de costo LLM** — sin esto, no se puede decidir nada con datos.

### ¿Qué conviene construir primero?

`2.3` (telemetría) y `2.1` (feedback rico), en ese orden. Son los cambios más pequeños del roadmap y mejoran **todas** las decisiones de la IA simultáneamente. Construir palancas antes que estas dos es construir sobre señal ciega.

### ¿Qué ideas tienen sentido implementar?

**Multi-region** (acotado al campeón, verificado) y **One-way Combination** (sobre `TripStructure`, con riesgos visibles). Son las dos ideas del pliego con valor real y diferenciación genuina.

### ¿Qué investigar antes?

Backtracking, composición de palancas, multi-city (`slices[]`), equipaje como criterio.

### ¿Qué descartar?

**Skiplagging** — riesgo desproporcionado (comercial, contractual y de responsabilidad profesional) para un ahorro que multi-region y one-way combination consiguen sin exponer a la agencia.
**Tool-calling en el bot interno** — sería cambiar un sistema determinista y acotado por uno impredecible que gasta dinero.
**Mixed Providers como estrategia** — ya es el comportamiento base del agregador.

### Separación de responsabilidades

La regla, ya implícita en el código, que hay que volver explícita y defender cuando se expandan las estrategias:

| Capa | Responsabilidad | Prohibido |
|---|---|---|
| **MOTOR** | Buscar, agregar, deduplicar, normalizar a USD, **scorear**, acotar presupuesto | Elegir qué estrategia probar |
| **MCP** | Fachada delgada sobre capacidades del motor | Cualquier lógica de negocio |
| **BOT** | Elegir **qué** probar, en **qué orden**, **cuándo parar**, y **explicar** | Calcular precios, rankear, convertir moneda |
| **ESTRATEGIAS** | Declarar **qué overrides** aplica una palanca y **cuánto cuesta** | Ejecutar red, interpretar resultados |
| **BOOKING** | Resolver links, **verificar precio** | Decidir qué mostrar |

**La línea que nunca se cruza: la IA no es fuente de precio, ranking ni conversión.** Todo número sale del motor determinista; la IA elige el orden de exploración y redacta la explicación. El código hoy respeta esto con disciplina real (FactSheet cerrado, `validateNumbers`, solo `confirmed` entra al pool, palancas predefinidas).

**Esa disciplina es el activo más valioso del proyecto.** Cada estrategia nueva es una oportunidad de erosionarla — sobre todo las que producen precios compuestos (one-way combination) o de procedencia mixta (multi-region). La regla de defensa es simple y hay que aplicarla sin excepción: **si un precio no se puede verificar contra una fuente reservable, no es vendible; es referencia, y se etiqueta como tal.**

---

*Complementa `AUDITORIA-PARTE1-MOTOR-PROVIDERS-MCP.md`. Ninguna implementación realizada: esto es diagnóstico y plan.*
