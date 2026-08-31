# Auditoría IA — Contexto del sistema + análisis de ideas para la fase de IA

> Sesión de diseño (2026-08-30). Rol: arquitecto de IA + producto + UX. Basado en el código
> REAL del repo + el grafo `graphify-out/` + los planes/auditorías existentes. **No se modificó
> código.** Este documento es diagnóstico + análisis; el plan de acción vive en `PLAN-FASE-IA.md`.
> Complementa `AUDITORIA-TECNICA-PRE-IA.md`, `AUDITORIA-CALENDARIO-MATRIX.md` y
> `PENDIENTES-CONFIG-Y-ITA-CALENDAR.md`.

---

## 1. Estado real encontrado

**Stack:** Next.js 15 (App Router) + React 19 + TS 5.7 + Zod. 135+ tests. Estado en memoria/archivo.
Dos sidecars Python en localhost: `gflights:8791`, `itamx:8790`.

**Grafo `graphify` (confirma la estructura):** 1032 nodos / 2160 aristas. Nodos-dios:
`FlightSearchParams` (39 aristas, el centro del dominio), `agencyConfig()`, `cached()`,
`FlightProvider`, y las `POST()` de rutas. Comunidad de markup muy cohesiva (0.47). Sin ciclos de
import. Es decir: providers como hojas, `FlightSearchParams` como contrato central, cache y config
transversales. La arquitectura documentada coincide con la real.

### 1.1 Lo que YA existe y funciona (clave para la fase de IA)

| Capa | Estado | Dónde |
|---|---|---|
| Multi-proveedor con contrato de capacidades | ✅ Sólido | `types.ts` (`FlightProvider`/`FlightCapabilities`), `registry.ts` |
| Agregador con timeout + circuit-breaker + métricas | ✅ (solo búsqueda principal) | `aggregate.ts`, `metrics.ts` |
| **Motor de exploración masiva salida×noches** | ✅ **Ya construido, determinista** | `discovery.ts` (`fillDiscoveryGrid`, `centeredDurationPairs`, cap de combos) |
| **Verificación top-K vendible** (explora barato → confirma real con Ignav) | ✅ | `discovery.ts` (`topKDepartureNights`, `applyVerification`) |
| **Ranking "mejor que el más barato"** (escalas/duración/red-eye/autoconexión) | ✅ **Determinista, con pesos absolutos** | `score.ts` (`scoreCell`, `flightQualityOf`) |
| Estado de celda (`priced\|empty\|uncomputed`) | ✅ | `discovery.ts` |
| Markup/pricing determinista | ✅ Cohesivo | `pricing/markup.ts` |

### 1.2 Lo que NO existe / está a medias (deuda que condiciona la IA)

- **Sin orquestador único de fecha** (P4/P5): `/calendar`, `/matrix`, `/discovery` reimplementan su
  cascada con `catch {}` silencioso, sin breaker ni métricas.
- **Sin envelope uniforme** entre rutas; **sin procedencia rica** (`fetchedAt`, `estimated|confirmed`,
  `sellable|reference`). Hoy `FlightResult` solo codifica `provider` + `bookable`.
- **Sin FX real / sin moneda base**: `discovery.ts` usa "moneda dominante" (heurística), no conversión.
- **Scoring de penalización absoluta** (stop≈$40), no **pesos porcentuales configurables**.
- **Calendario nativo de ITA = precio ESTIMADO** (3–24% arriba, con huecos) mezclado con precios
  reales, sin marca honesta (ver `PENDIENTES-CONFIG-Y-ITA-CALENDAR.md §3`).

---

## 2. Análisis de las ideas iniciales (idea por idea)

### 2.1 Correctas
- **Separar el motor de exploración de la IA.** Sí — y mejor de lo esperado: ese motor **ya existe**
  (`discovery.ts`). No hay que construir un "bot".
- **La IA no inventa ningún dato factual.** Regla de oro. Precio/disponibilidad/horarios/equipaje
  siempre del sistema.
- **La IA trabaja a nivel superior, no controla cada búsqueda.** Correcto: la IA en los bordes.

### 2.2 A modificar
- **"IA decide/planifica qué explorar":** solo la FORMA (1-D / mes×noches / matriz) y las
  restricciones, no la grilla celda-por-celda. `centeredDurationPairs` + `topKDepartureNights` ya
  eligen bien y barato; que el LLM lo micro-gestione agrega latencia, costo y no-determinismo.
- **"La IA detecta la más barata / mejor horario / mejor relación":** eso lo **calcula el sistema**
  de forma determinista y reproducible. El rol real de la IA: (a) **fijar los pesos** del score
  desde el brief, y (b) **narrar** el trade-off ya computado. El número lo calcula el motor.

### 2.3 A descartar (por ahora)
- **"Bot de exploración" nuevo** — redundante con `discovery.ts`.
- **IA en el hot-path de cada búsqueda** — los reservables deben renderizar instantáneos y
  deterministas; la IA se monta encima, asíncrona y cacheada.
- **Multi-agente, memoria entre sesiones, UI de chat** — complejidad sin necesidad real hoy.

### 2.4 Problemas técnicos
- La IA es tan buena como el dato: sin envelope + USD + procedencia `estimado|confirmado`, narraría
  precios incorrectos (ej. el estimado de ITA como real). **Bloqueante #1.**
- Alucinación de números: hay que **validar que todo número emitido ∈ los datos/score**, no solo
  pedirlo en el prompt.
- Determinismo de la comparación y del "Best Overall": deben salir del motor, no del LLM.

### 2.5 Problemas de UX
- El vendedor necesita velocidad y confianza, no conversación. Mejor: caja NL que **pre-rellena el
  formulario** (editable) + **sliders de pesos** + **panel de explicación** sobre resultados.
- Riesgo "forma engañosa": el mapa estimado de ITA (huecos + caro) debe mostrarse marcado
  `estimado`, distinto de `confirmado`.

### 2.6 Riesgos de costo/latencia
- LLM en cada búsqueda = $ y segundos. Mitigación: 1 llamada de parseo (entrada) + 1 de narrativa
  (salida), separadas, cacheadas por query normalizada, **fuera del render de reservables**.
  Kimi K2 (vía OpenRouter) es barato y de contexto amplio.

### 2.7 Arquitectura alternativa (adoptada)
El diagrama `LLM → Orchestrator → Tools → System` pone al LLM como controlador en el medio. Se da
vuelta: el sistema determinista es la verdad; el LLM es un intérprete/narrador **en los bordes**
(entrada: brief → pesos+restricciones; salida: explicación sobre scores reales). Ver el flujo y el
roadmap en `PLAN-FASE-IA.md`.

---

## 3. Evaluación de componentes (resumen; detalle en el plan)

| Componente | Veredicto | Por qué |
|---|---|---|
| LLM / AI Core | ✅ OpenRouter + Kimi K2 | Function-calling por HTTP, sin SDK. |
| AI Orchestrator | 🟡 mínimo | Rutas `/api/ai/*`, no servicio aparte. |
| MCP / Tool Layer | ✅ | Razón concreta: exponer el cotizador a **Claude Desktop**. Reutiliza la tool layer. |
| Tools / Functions | ✅ | Envolver discovery/search/hotels/scoring (ya puras); compartidas web+MCP. |
| Exploration Engine | ✅ ya existe | `discovery.ts`. No reconstruir. |
| **Scoring / Preference Engine** | ✅ NÚCLEO | Determinista, pesos %, rankings nombrados. |
| Bot de exploración | ❌ | Redundante. |
| AI Context | ✅ | Envelope USD + política agencia + `PreferenceProfile`. |
| Memory | ❌ (aún) | Nada lo requiere. |
| AI Analysis/Recommendation | 🟡 | Ranking determinista; IA fija pesos + explica. |
| AI UI | ✅ integrada | Caja NL + sliders + panel de explicación. No chat. |
| Observabilidad | ✅ | Métricas/semáforo + llamadas IA + validaciones. |

---

## 4. Qué permanece determinista vs qué es IA

- **Determinista (fuente de verdad):** llamadas a proveedores, exploración, dedupe, cache, **FX a
  USD**, cálculo de precio/markup, **scoring y rankings** (Cheapest/Best Value/Best Schedule/Best
  Overall), emisión/reserva (Ignav), disponibilidad.
- **IA (bordes):** brief del cliente → preferencias estructuradas (pesos + restricciones); y
  análisis/explicación en lenguaje natural sobre los datos y scores ya computados.

El plan de fases (F0–F6), el detalle de F0, el motor de scoring y la normalización USD están en
**`PLAN-FASE-IA.md`**.
