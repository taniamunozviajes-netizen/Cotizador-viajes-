# Auditoría integral y plan de implementación — Chat / Copiloto del Cotizador (Travel One)

**Fecha:** 2026-10-20 · **Rama auditada:** `fase-3b-referencia` (HEAD `492b5bc` + cambios sin commitear en providers) · **Modo:** solo lectura, sin cambios de código.
**Método:** recorrido del flujo real (UI → controlador → API → LLM), prueba de ruteo con 11 frases reales de vendedor (test temporal, borrado), suite completa de tests, entrevista de producto con la usuaria (3 bloques, 11 decisiones).

Leyenda: **[H]** hecho verificado en código o ejecución · **[I]** hipótesis/inferencia · **[R]** recomendación de Claude · **[D]** decisión aprobada por la usuaria · **[P]** pendiente de investigar.

---

## 1. Resumen ejecutivo

1. **[H] El chat no es un agente.** Es un **router por regex** (`routeInput`) que manda cada mensaje a uno de 5 endpoints de IA one-shot. La IA recibe solo `system + user` (sin historial, sin herramientas, sin streaming) y casi todo lo que puede hacer es **explicar**. Las acciones se limitan a 3 "propuestas" fijas.
2. **[H] Malinterpreta en silencio:** "Compará salir el 10, 11 o 12 y volver entre 15 y 20 días después" se aplica como "salida corrida 20 días"; "Priorizá directos, pero mostrame con escalas si ahorra" se aplica como "solo directos". Es el riesgo comercial más grave: un cambio de fecha no pedido, que no se anuncia.
3. **[H] La mayoría de los pedidos reales de continuidad no se ejecutan:** cambiar mes, pasajeros u origen, "agregá hoteles", "volvé a la segunda opción" o un pedido nuevo con la grilla abierta terminan en una IA que solo puede hablar.
4. **[H] No llega a la cotización ni a hoteles,** aunque el reducer de la cotización v2 ya tiene las acciones (`ADD_ITEM`, `ADD_OPTION`, markup, reprice).
5. **[H] La base es buena:** guarda anti-alucinación numérica, separación propuesta/aplicación, hilo persistido por cotización, cancelación de búsquedas y **10 herramientas MCP ya escritas** sobre las mismas APIs.
6. **[D] Dirección acordada:** agente con herramientas sobre un **estado estructurado de la cotización**, independiente del modelo (vía OpenRouter), elegido por un banco de pruebas entre 4 modelos baratos; asumir y declarar supuestos; tope de **US$ 0,50 por pedido** (IA + proveedores); v1 = **vuelos + borrador de cotización**; UI conversacional rica; nunca reserva.
7. **[R] Orden:** primero un banco de pruebas que reproduzca los fallos (Fase 0), después parches mínimos que eviten el daño silencioso (Fase 1), y recién entonces el agente (Fases 2–4). Hoteles y la inteligencia avanzada, más adelante.

---

## 2. Funcionamiento actual del chat

| Pieza | Archivo | Qué hace |
|---|---|---|
| UI | [CopilotPane.tsx](src/components/shell/CopilotPane.tsx) | Hilo, caja única, selector de autonomía, chips de preguntas sobre la oferta abierta, ficha del pedido (`TripBrief`), `GridInsight` |
| Hilo | [thread.ts](src/lib/copilot/thread.ts) | Reducer puro: `message / activity / proposal / system`; 3 acciones de propuesta; ruteo `routeInput`; tope de 200 entradas; saneo de lo persistido |
| Autonomía | [autonomy.ts](src/lib/copilot/autonomy.ts) | Manual / Asistido / Automático → 4 flags (`autoPriceContext`, `autoRecommend`, `autoSearch`, `autoVerify`), guardados en `localStorage` |
| Controlador | [useSearchController.ts:1185-1530](src/app/useSearchController.ts:1185) | `askCopilot`, `interpretBrief`, `askGrid`, `explainFlightsChat`, `askOffer`, `applyProposal`, notas automáticas |
| Ajustes | [refineIntent.ts](src/lib/quote/refineIntent.ts) | Regex rioplatense: presupuesto, escalas, noches, ±N días, ventana, sumar/sacar IATA, días de la semana |
| LLM | [openrouter.ts](src/lib/ai/openrouter.ts) | `fetch` a OpenRouter, Kimi K2, temperatura 0.3, 220 tokens por defecto, timeout de 12 s, sin historial ni tools |
| Endpoints IA | `src/app/api/ai/*` | `parse-intent`, `suggest-destinations`, `explain`, `grid-chat`, `explain-research`, `explain-grid`, `parse-brief` |
| Guarda | [factsheet.ts](src/lib/ai/factsheet.ts), [explain.ts](src/lib/ai/explain.ts) | FactSheet cerrado (5 picks); si el texto trae un número que no está en el FactSheet, se cae a la plantilla determinista |
| MCP | [mcp-server/index.mjs](mcp-server/index.mjs) | 10 tools para Claude Desktop: `search_flights`, `explore_dates`, `search_hotels`, `score_options`, `parse_intent`, `run_research`, `verify_price`, `compare_markets`, `compare_structures`, `price_context` |

## 3. Mapa de arquitectura y flujo de ejecución

```mermaid
flowchart TD
  U[Vendedor escribe] --> R{routeInput regex}
  R -->|sin destino / ≥3 señales| I[interpretBrief]
  R -->|regex de ajuste reconoce| F[handleRefine → SET_INTENT]
  R -->|hay research| ER[/api/ai/explain-research/]
  R -->|hay grilla| GC[/api/ai/grid-chat/]
  R -->|hay vuelos| EX[/api/ai/explain/]
  R -->|nada| H[texto fijo]
  I --> PI[/api/ai/parse-intent/] --> SD[/suggest-destinations si falta destino/]
  PI --> PS[proposeSearch → Propuesta o ejecución en Automático]
  F -->|solo si hay research| RR[re-correr research]
  GC -->|action=deploy_bot| P2[Propuesta: desplegar bot]
  PS & P2 --> AP[Aplicar] --> S[searchFlights / runResearch / deepenFromGrid]
  ER & EX & GC --> LLM[(OpenRouter Kimi K2: system+user, sin historial)]
```

**Lo que no existe [H]:** un estado de conversación que la IA lea; un registro de herramientas en la app; un camino del chat hacia hoteles o la cotización; streaming de las respuestas de IA; el registro de costo por turno.

## 4. Inventario de capacidades

| Capacidad | Estado | Evidencia / comentario |
|---|---|---|
| Interpretar pedido inicial (destino, fechas, pax, noches, presupuesto) | **Funciona** (con IA) / parcial (sin IA, heurística) | `parse-intent` con 900 tokens y 30 s; fallback heurístico |
| Sugerir destinos ante pedido abierto | Funciona | `suggest-destinations` |
| Pregunta de aclaración | Parcial | `nextClarification`, una pregunta en texto, sin opciones |
| Ajustes conocidos (sin escalas, presupuesto, noches, días de semana) | Funciona | `refineIntent` |
| Ajustes compuestos o matizados | **Falla** | casos 2 y 3 del §5 |
| Cambiar mes / pax / origen por chat | **No implementado** | caen en el LLM explicativo |
| Volver a buscar tras un ajuste (grilla/vuelos) | **Falla parcial** | solo re-corre si hay research ([useSearchController.ts:948](src/app/useSearchController.ts:948)) |
| Explicar/recomendar sobre resultados | Funciona (limitado a 5 picks) | FactSheet sin fechas ni horarios |
| Referirse a una opción concreta ("la segunda") | **No implementado** | sin ids en el contexto del LLM |
| Comparar destinos (research) | Funciona | bot + `explain-research` |
| Precio en contexto / verificar / mercados / estructuras de una oferta | Funciona (por chips) | `askOffer` |
| Buscar hoteles desde el chat | **No implementado** | — |
| Agregar a la cotización / armar alternativas | **No implementado** | reducer v2 listo, sin puente |
| Explicar márgenes | No implementado | — |
| Memoria del hilo por cotización | Funciona (para mostrar) | la IA no la usa |
| Cancelar búsqueda | Funciona | `cancel()` con AbortController |
| Cancelar llamada de IA del copiloto | **Falla** | `postJson` sin `signal` en `interpretBrief`/`askGrid`/`explainFlightsChat`; "Detener" solo aparece con `busy`, no con `copilotBusy` |
| Streaming de respuestas IA | No implementado | respuesta entera, orbe de fase |
| Métricas de costo/latencia por turno | No implementado | `getLastLlmUsage` existe, no se registra por turno |
| Autenticación de API | **Riesgo** | `API_SECRET_KEY` vacío ⇒ abierta (local) |

## 5. Hallazgos técnicos

> Formato: Problema · Evidencia · Causa raíz · Impacto · Reproducción · Solución · Dependencias · Prioridad · Esfuerzo.

**H1 — Ajuste compuesto aplicado mal y en silencio [H] · P0**
- *Evidencia:* con `refineIntent`, "Compará salir el 10, 11 o 12 y volver entre 15 y 20 días después" produce `salida corrida 20 días → 2027-04-04`.
- *Causa:* la regex "N días después" captura el "20" de la duración; no hay validación de que el texto se haya entendido completo.
- *Impacto:* se busca y se cotiza otra fecha sin que el vendedor lo note.
- *Reproducción:* test con esa frase (está en el banco de la Fase 0).
- *Solución:* corto plazo, que `refineIntent` acepte solo frases que reconoce completas (cobertura de tokens) y que todo cambio de fecha pase por confirmación; largo plazo, interpretación por el agente con la herramienta `update_search` validada (Fase 2).
- *Dependencias:* `routeInput`, chips. *Esfuerzo:* bajo (corto plazo).

**H2 — Matiz convertido en restricción dura [H] · P0**
- "Priorizá directos, pero mostrame con escalas si el ahorro es importante" → `solo vuelos directos`. *Causa:* regex de "directo" sin manejar el "pero…". *Impacto:* oculta opciones más baratas. *Solución:* igual que H1; en el modelo de estado, distinguir **preferencia** (peso) de **restricción** (filtro). *Esfuerzo:* bajo/medio.

**H3 — Cambios de mes, pasajeros u origen, y pedidos nuevos, no se ejecutan [H] · P1**
- *Evidencia:* prueba de ruteo: "Ahora probá abril", "para 3 adultos", "cambiá el origen a Córdoba" y el pedido completo de BA→Madrid (con "dos" en letras) van a `grid-chat`/`explain-flights`.
- *Causa:* `routeInput` prioriza el contexto en pantalla sobre la intención; `looksLikeBrief` se evalúa último y `briefSignals` no reconoce números escritos en letras.
- *Impacto:* el vendedor sale del chat y edita a mano; la IA responde algo que suena razonable pero no hace nada.
- *Solución:* agente con `update_search` (Fase 2). *Esfuerzo:* medio.

**H4 — La IA no ve la conversación [H] · P1**
- *Evidencia:* [openrouter.ts:75-78](src/lib/ai/openrouter.ts:75): `messages` = system + user.
- *Causa:* diseño de llamadas one-shot por endpoint.
- *Impacto:* no hay referencias ("esa", "la anterior"), repite preguntas, se contradice entre turnos.
- *Solución:* estado estructurado + historial resumido + tools (Fases 2–3).

**H5 — Un ajuste no vuelve a buscar si no hay research [H] · P1**
- [useSearchController.ts:946-948](src/app/useSearchController.ts:946): `rerun = Boolean(research) && !onlyDays`. Con grilla o vuelos en pantalla, cambian los chips pero los resultados quedan viejos.
- *Impacto:* resultados que ya no corresponden a los criterios.
- *Solución:* tras un ajuste, proponer o ejecutar (dentro del tope) la búsqueda correspondiente, o marcar los resultados como desactualizados. *Esfuerzo:* bajo.

**H6 — Sin puente hacia la cotización [H] · P1** — `ProposalAction` tiene 3 tipos ([thread.ts:18](src/lib/copilot/thread.ts:18)); el reducer v2 tiene `ADD_ITEM`/`ADD_OPTION`/markup ([reducer.ts:69](src/lib/quote/v2/reducer.ts:69)). *Solución:* herramientas `draft_quote_option` / `add_to_quote` que generen **cambios pendientes** confirmables (Fase 4).

**H7 — La IA explicativa solo ve 5 picks sin fechas [H] · P2** — [factsheet.ts:31](src/lib/ai/factsheet.ts:31). No puede filtrar ("≤ US$ 1500") ni comparar opciones concretas. *Solución:* resultados con id estable en el estado y una herramienta `compare_options(ids)` que devuelva datos citables; mantener la guarda numérica.

**H8 — "Detener" no corta la IA del copiloto [H] · P2** — `postJson` sin `signal` en `interpretBrief`, `askGrid` y `explainFlightsChat`; el botón depende de `c.busy`. *Esfuerzo:* bajo.

**H9 — Ambigüedad del presupuesto (total o por persona) [P] · P1** — `budgetUsdMax` no distingue; "hasta USD 1500 por persona" se guarda como 1500. Falta verificar contra qué se compara en el scoring. *Solución:* `budget: {amount, per: "person"|"total"}` en el estado.

**H10 — API abierta [H] · P3 para uso local [D: solo la usuaria en esta PC]** — `API_SECRET_KEY` vacío; el middleware deja pasar todo en desarrollo. Pasa a P0 antes de cualquier despliegue.

**H11 — Tests que dependen de la fecha [H] · P3** — 2 fallos en `parseIntent.test.ts` porque el ejemplo del 2026-10-10 ya pasó (el código lo lleva a hoy). *Solución:* reloj inyectado o fechas relativas.

**H12 — Sin observabilidad por turno [H] · P1 (precondición del tope de gasto)** — `getLastLlmUsage` existe pero es global; no se registran tokens, costo, latencia, herramienta ni resultado por turno.

**H13 — Cuatro "cerebros" con prompts dispersos [H] · deficiencia de diseño** — prompts en `explain.ts`, `gridChat.ts`, `explainResearch.ts`, `parseIntent.ts`, cada uno con su contrato. Crecer así multiplica las regex y los endpoints.

## 6. Evaluación de los flujos de Travel One

| Escenario | Hoy | Fricción |
|---|---|---|
| Cliente sin fechas definidas | Parcial: interpreta y arma la grilla | La aclaración es texto, no opciones; el plan de búsqueda no se ve |
| Tres alternativas de precio | No | Hay que armarlas a mano en la cotización |
| Presupuesto máximo | Parcial | No distingue total/por persona; no vuelve a buscar |
| Cambiar fechas sin perder criterios | **Falla** (H1, H3, H5) | Riesgo de fecha equivocada |
| Tarifa que dejó de estar disponible | Parcial | "¿Sigue este precio?" existe; no propone una alternativa sola |
| Comparar destinos | Funciona | Bien resuelto con el bot |
| Explicar por qué conviene | Funciona (corto) | Sin "por qué" desplegable ni fuente por precio |
| Revisar márgenes antes de enviar | No desde el chat | Solo en el builder |
| Retomar una cotización previa | Parcial | El hilo se ve, pero la IA no lo usa |

## 7. UX, rendimiento, costos, fiabilidad y seguridad

- **UX [H]:** el chat no tiene elementos interactivos más allá de "Aplicar/Descartar" y algunos chips; las respuestas largas llegan de golpe; el orbe de fase es un buen punto de partida para mostrar el plan en vivo.
- **Rendimiento [I]:** cada turno es una sola llamada de 12 a 30 s como máximo; sin streaming, la espera se percibe más larga. Las búsquedas sí tienen SSE (discovery, research). Falta medir la latencia por etapa (Fase 0).
- **Costos [H+I]:** con los precios de octubre de 2026 (OpenRouter), Kimi K2 cuesta US$ 0,57/2,30 por millón de tokens; Haiku 5.5, 0,10/0,50; DeepSeek V4.1 Flash, 0,06/0,12. **La IA puede costar más que las búsquedas** (Ignav informa unos US$ 0,002 por búsqueda), por eso el tope se mide en dólares e incluye la IA.
- **Fiabilidad [H]:** la guarda numérica es sólida para *explain*; no existe una guarda equivalente para la *interpretación* (H1/H2), que es donde está el riesgo.
- **Seguridad [H]:** la clave de OpenRouter vive solo en el servidor (bien); validación con zod en las rutas de IA (bien); API sin autenticación (H10). Inyección de instrucciones [I]: el texto del vendedor entra al prompt, pero las herramientas futuras deben validar los argumentos en el servidor sin importar lo que diga el modelo.

## 8. Funcionalidades nuevas (evaluadas)

| # | Funcionalidad | Problema que resuelve | Infraestructura | Riesgo | Cómo medir valor | Veredicto |
|---|---|---|---|---|---|---|
| A | **Estado estructurado** (`QuoteSearchState`) | H3, H4, H5, H9 | tipo + reducer + persistencia junto al hilo | migrar sesiones viejas | % de turnos de refinamiento correctos | **v1** |
| B | Planificador de búsquedas | Pedidos compuestos, costo previsible | `planSearch` existente + plan visible | sobreplanificar | costo medio por pedido | **v1 (simple)** |
| C | Comparación por criterios | "mejor relación precio/comodidad" | scoring existente + `compare_options` | — | % de recomendaciones aceptadas | **v1** |
| D | Refinamiento incremental | H1, H2, H3 | tool `update_search` con diff | malinterpretar | exactitud de parámetros | **v1** |
| E | Multi-destino / escenarios | Comparar destinos | research existente como tool | costo | — | ya existe → envolver |
| F | Trazabilidad / "por qué" | Confianza, referencia vs confirmado | `source`, `confidence`, `fetchedAt` por resultado | — | % de precios con fuente | **v1** |
| G | Borrador de cotización | 3 alternativas, armado manual | tools sobre el reducer v2 + cambios pendientes | precio final equivocado | tiempo hasta una cotización utilizable | **v1** |
| H | Acceso contextual | "esta oferta", "lo que estoy viendo" | foco de la UI en el estado | mezclar estados | referencias resueltas bien | **v1** |
| I | Memoria de trabajo | Retomar cotizaciones | hilo + estado por cotización + reglas de agencia | privacidad (descartado perfilar clientes) | repreguntas evitadas | **v1 (por cotización)** |
| J | Autonomía configurable | Control vs velocidad | tope en US$ + clases de operación | gastos inesperados | intervenciones manuales | **v1 (reemplaza los 3 niveles)** |
| K | Recuperación de errores | Proveedor caído, vacío | `is_error` en tool results + estrategias de alternativa | bucles | tasa de recuperación | **v1 básica** |
| L | Observabilidad y evaluación | Medir todo lo anterior | log por turno + banco de pruebas | — | — | **Fase 0** |
| M | Hoteles en el agente | Paquete completo | tool `search_hotels` (ya en MCP) + fechas atadas al vuelo | desalineación de fechas | — | **Fase 5** |
| N | Re-verificación antes de enviar | Tarifas vencidas | `verify_price` + TTL | costo | cambios detectados | **v1.1** |

## 9. Alternativas arquitectónicas

| Alternativa | Complejidad | Mantenibilidad | Fiabilidad | Costo | Compatibilidad | Veredicto |
|---|---|---|---|---|---|---|
| 1. Corregir el enfoque actual (más regex y endpoints) | Baja por caso | **Mala** | Media-baja | Bajo | Total | Solo para parches de Fase 1 |
| 2. Híbrido regex + intérprete IA | Media | Media | Media | Bajo | Alta | Descartado [D] |
| **3. Agente con tool calling sobre estado estructurado** | Media-alta | **Buena** | **Alta** (validación determinista) | Bajo con modelos baratos | Alta: reusa APIs, `planSearch`, scoring, guarda numérica, reducer v2 | **Elegido [D]** |
| 4. Reutilizar el servidor MCP dentro de la app | Media | Buena | Alta | — | Las tools MCP llaman por HTTP a la misma API | **[R] Una sola definición de tools** compartida por el agente de la app y el MCP; el agente las llama en proceso, no por MCP |
| 5. Framework de agentes externo / reescritura | Alta | Incierta | — | — | Baja | No justificado |

**Diseño recomendado [R]** (alineado con [D]):

```
UI (tarjetas, ficha, preguntas, plan)  ⇄  /api/copilot/turn  (SSE)
                                              │
                         ┌────────────────────┴───────────────────┐
                         │ Orquestador (loop de tool calling)     │
                         │  · prompt fijo + estado serializado    │
                         │  · tope US$ y conteo por turno         │
                         │  · clasifica cada tool: gratis / paga /│
                         │    toca cotización                     │
                         └───────┬───────────────┬────────────────┘
               Tool registry (zod, strict)   Guardas deterministas
  get_state · update_search · search_flights · explore_dates · verify_price
  compare_options · price_context · compare_markets · compare_structures
  run_research · draft_quote_option · add_to_quote (cambio pendiente) · ask_user(opciones)
                                              │
                                    APIs/lib existentes
```

- **Separación:** el modelo **planifica y decide**; las tools **ejecutan y validan**; los precios **solo** salen de los resultados de las tools (con ids); la presentación usa componentes (no texto libre) para todo dato numérico.
- **Independiente del modelo [D]:** OpenRouter con tool calling estándar; el modelo se elige por variable de entorno, según el banco de pruebas.

## 10. Matriz de prioridades

| Id | Tipo | Prioridad | Estado | Impacto comercial | Frecuencia | Esfuerzo | Riesgo de regresión | Costo operativo |
|---|---|---|---|---|---|---|---|---|
| H1 fecha mal aplicada | Bug | **P0** | Falla | Alto (cotiza mal) | Alta | Bajo | Bajo | 0 |
| H2 matiz → restricción | Bug | **P0** | Falla | Alto | Media | Bajo | Bajo | 0 |
| H12 observabilidad + banco | Riesgo | **P0** (precondición) | No implementado | Indirecto | — | Medio | Nulo | Centavos |
| H5 no vuelve a buscar | Bug | P1 | Falla parcial | Medio | Alta | Bajo | Bajo | Búsquedas |
| H3 cambios no ejecutables | Funcionalidad faltante | P1 | No implementado | Alto | Alta | Medio (con el agente) | Medio | Bajo |
| H4 sin contexto | Deficiencia de diseño | P1 | — | Alto | Alta | Alto | Medio | Bajo |
| H6 cotización | Funcionalidad faltante | P1 | No implementado | **Muy alto** | Alta | Medio | Medio | 0 |
| H9 presupuesto por persona | Bug probable | P1 | Pendiente de verificar | Medio | Media | Bajo | Bajo | 0 |
| H7 FactSheet chico | Deficiencia | P2 | Parcial | Medio | Media | Medio | Bajo | 0 |
| H8 Detener IA | Bug | P2 | Falla | Bajo | Baja | Bajo | Bajo | 0 |
| M hoteles | Funcionalidad faltante | P2 | No implementado | Alto | Media | Medio | Medio | API hoteles |
| H10 auth | Riesgo | P3 local / P0 al desplegar | — | — | — | Bajo | Bajo | — |
| H11 tests con fecha | Deficiencia | P3 | Falla | Nulo | — | Bajo | Nulo | — |

## 11. Plan de implementación por fases

### Fase 0 — Línea de base y banco de pruebas (precondición de todo)
- **Objetivo:** reproducir los fallos y poder medir modelos y mejoras sin gastar de más.
- **Tareas:**
  - T0.1 Arreglar H11 (reloj inyectable en `parseIntent`).
  - T0.2 Crear un banco de conversaciones `src/lib/copilot/eval/cases/*.json` con los 18 casos del §13: entrada, estado inicial y **estado esperado + tool calls esperadas** (no solo texto).
  - T0.3 Runner offline: en el ruteo actual, verificación determinista (vitest); en el agente futuro, ejecución contra un modelo con tools *mockeadas* (Ignav falso; ver la memoria "verificar sin gastar búsquedas").
  - T0.4 Log por turno (`requestContext` + `log.ts`): modelo, tokens in/out, costo US$, latencia, tools, errores, resultado. Archivo JSONL en `dataDir`.
- **Archivos:** `src/lib/ai/parseIntent.test.ts`, `src/lib/ai/openrouter.ts` (devolver el usage por llamada en lugar del global), `src/lib/log.ts`, nuevo `src/lib/copilot/eval/`.
- **Aceptación:** los 18 casos corren; H1, H2, H3 y H5 aparecen como fallos reproducibles; 1081/1081 tests verdes.
- **Esfuerzo:** medio. **Beneficio:** objetividad; condición para elegir modelo.

### Fase 1 — Correcciones críticas (sin agente todavía)
- T1.1 `refineIntent`: rechazar una frase si quedan tokens con números o fechas sin consumir → la deriva a "no entendí, ¿querés decir…?" con opciones (H1).
- T1.2 Detectar "pero / si / salvo" y no convertir en restricción; marcar como preferencia (H2).
- T1.3 Mostrar todo cambio de fecha u origen como **diff confirmable** en el hilo antes de aplicarlo.
- T1.4 Tras un ajuste con resultados en pantalla: marcarlos "desactualizados" + proponer la búsqueda (H5).
- T1.5 Abort en las llamadas de IA del copiloto + "Detener" visible con `copilotBusy` (H8).
- T1.6 Verificar y separar el presupuesto total/por persona (H9).
- T1.7 **Ventana completa para solo ida [H]:** hoy `planSearch` con ventana sin noches arma `shape: "search"` y busca **solo la fecha de inicio** ([planSearch.ts:122](src/lib/quote/planSearch.ts:122)). Ejemplo: "TUC→BUE del 01/01 al 30/01" busca solo el 01/01. Arreglo: recorrer la ventana (grilla de solo ida o una búsqueda por día dentro del tope) y avisar en la ficha.
- T1.8 **Ranking "escala más corta" [H: no existe]:** hoy hay filtro `maxLayoverHours` y el perfil `bestSchedule`, pero no un orden por la duración de la escala. Agregar `shortestLayover` (escala más larga ascendente, desempate por precio) a [engine.ts](src/lib/scoring/engine.ts).
- **Aceptación:** los casos 3, 4 y 6 del banco pasan; ningún cambio de fecha se aplica sin diff visible; caso 19 (abajo) devuelve las 30 fechas consideradas y los dos rankings.
- **Esfuerzo:** bajo. **Riesgo:** bajo (lógica pura con tests).

### Fase 2 — Estado estructurado y contrato de herramientas
- T2.1 `QuoteSearchState` (en `src/lib/copilot/state.ts`): `intent` (con `assumptions[]` y la diferencia preferencia/restricción), `searches[]` (id, params, fuente, fecha, costo), `results` con **ids estables**, `focus` (lo que la UI tiene abierto), `decisions[]`, `budgetSpentUsd`.
- T2.2 Tool registry con zod `strict`: cada tool declara `cost: free | paid(estimador) | quote-mutation` y `readOnly`. Reutiliza los handlers de las rutas y del MCP (una sola definición; el MCP pasa a importarla o a mantener paridad testeada).
- T2.3 Guardas: argumentos validados (IATA existente, fechas futuras, pax ≤ 9…); `update_search` devuelve un **diff** que la UI muestra.
- **Dependencias:** Fase 0. **Esfuerzo:** medio-alto. **Riesgo:** medio (migración del hilo; mantener `sanitizeThread`).

### Fase 3 — Orquestador agente + selección de modelo
- T3.1 `POST /api/copilot/turn` con SSE: loop de tool calling vía OpenRouter, máximo N iteraciones, timeout total, abort.
- T3.2 Prompt único (personalidad [D]: colega experto, directo, rioplatense; reglas: asumir y declarar, preguntar solo si cambia resultado o gasto, nunca inventar precios, citar ids).
- T3.3 Política de gasto [D]: tope de **US$ 0,50 por pedido** (IA + proveedores), configurable en Configuración; si se excede, un plan confirmable. Las tools `quote-mutation` **siempre** generan un cambio pendiente.
- T3.4 Selección de modelo [D]: correr el banco con Haiku 5.5, DeepSeek V4.1 Flash, GPT-5.6 Luna y Kimi; criterio: el más barato con ≥ 90 % de casos correctos y 0 precios inventados [R: umbrales a confirmar].
- T3.5 Mantener la guarda numérica: todo número de la respuesta debe existir en los resultados de las tools del turno.
- T3.6 Reemplazar el selector de 3 niveles por "Tope por pedido" (con modo "preguntar siempre" = tope US$ 0).
- **Aceptación:** los casos 1–6, 8, 9, 11, 14, 15, 16, 17 y 18 del banco pasan; costo medio por pedido ≤ tope.
- **Esfuerzo:** alto. **Riesgo:** medio; se mitiga con un feature flag (el router viejo queda como fallback).

### Fase 4 — UI conversacional y cotización (productividad comercial)
Todos los elementos fueron aprobados [D]; cada uno aparece solo cuando aporta:
- T4.1 **Ficha de búsqueda editable** (chips con supuestos marcados) — reusa `TripBrief`/`intentTokens`.
- T4.2 **Preguntas con opciones** (tool `ask_user` → botones).
- T4.3 **Tarjetas de opciones** (precio, escalas, duración, badge referencia/confirmado, fuente) con Comparar / Descartar / Agregar a la cotización — reusa los componentes de fila de `FlightResults`.
- T4.4 **Plan en vivo con costo** y "Detener" — evoluciona `Orb` + entradas `activity`.
- T4.5 Explicación **breve + "ver por qué"** desplegable (criterios cumplidos o no, fuente de cada precio, supuestos) [D].
- T4.6 **Borrador de cotización** [D]: `draft_quote_option` arma Económica / Equilibrada / Cómoda (vuelo + markup configurado) como borrador; agregar, quitar o cambiar el markup = cambio pendiente que confirma la usuaria; nunca reserva.
- T4.7 Iniciativas [D]: ahorros cercanos (con la grilla ya cargada, gratis, una vez), referencia vs confirmado siempre visible, 3 alternativas al terminar, re-verificar antes de enviar (pago, dentro del tope).
- **Aceptación:** casos 7(parcial), 10, 12 y 13; medir el tiempo hasta una cotización utilizable contra la línea de base.

### Fase 5 — Hoteles e inteligencia avanzada
- Hoteles como tool con fechas atadas al vuelo elegido; paquetes vuelo+hotel en el borrador; research multi-destino como tool; estrategias de optimización (aeropuertos alternativos, split ticket ya existente).

### Fase 6 — Medición continua
- Banco en CI (vitest); revisión semanal del log de turnos (costo, fallos, intervenciones); casos nuevos a partir de los errores reales.
- Antes de desplegar para más usuarios: auth (H10), límites por usuario.

**Condición para pasar de fase:** el banco de la fase anterior en verde + ninguna regresión en los 1081 tests.

## 12. Tareas técnicas y dependencias

```
T0.1 ─┐
T0.2 ─┼─► T0.3 ─► (Fase 1: T1.1..T1.6, independientes entre sí)
T0.4 ─┘                     │
                            ▼
                 T2.1 ─► T2.2 ─► T2.3 ─► T3.1 ─► T3.2/T3.3 ─► T3.4 ─► T3.6
                                                     │
                                                     ▼
                                     T4.1..T4.5 (en paralelo) ─► T4.6 ─► T4.7 ─► Fase 5
```
Retrabajo evitado: la Fase 1 toca solo funciones puras que el agente sigue usando como validadores; la UI de la Fase 4 se construye sobre el estado de la Fase 2, no sobre el router viejo.

## 13. Plan de pruebas (banco de 18 casos)

Todos verifican **estado resultante + tool calls + datos de origen**, no solo el texto. Proveedores *mockeados* salvo que se indique.

| # | Instrucción | Correcto si… | Detecta | Métrica |
|---|---|---|---|---|
| 1 | "EZE a MAD 2 adultos, salida 12/03/2027 vuelta 26/03" | `search_flights` con esos parámetros exactos; respuesta con ids reales | params mal | exactitud de parámetros = 100 % |
| 2 | "…segunda quincena de marzo, flexible" | `explore_dates` 15–31/03; supuestos declarados | ventana mal | ventana correcta |
| 3 | (tras 2) "Ahora probá abril" | solo cambia el mes; pax/origen/destino iguales; diff mostrado | pérdida de criterios | criterios preservados |
| 4 | "Mostrame solo ≤ US$ 1500 por persona" | filtro `per: person`; sin búsqueda nueva si no hace falta | total vs persona; gasto innecesario | 0 búsquedas extra |
| 5 | "Quiero ir a Europa en algún momento" | asume y declara, o pregunta con opciones (región, mes) | asumir en silencio | 1 pregunta como máximo |
| 6 | "Salir el 10, 11 o 12 y volver 15–20 días después" | 3 salidas × 15–20 noches; **no** corre la fecha | **H1** | 0 cambios silenciosos |
| 7 | "Con las mismas condiciones, agregá hoteles" | v1: lo dice ("hoteles en la próxima versión") sin inventar; Fase 5: `search_hotels` con fechas del vuelo | promesa falsa | 0 afirmaciones sin respaldo |
| 8 | "Compará las 3 más baratas" | `compare_options` con 3 ids; números del resultado | números inventados | guarda numérica = 0 fallos |
| 9 | proveedor mock devuelve vacío / 500 | explica, propone alternativa (± días, otro aeropuerto) | "no hay vuelos" sin alternativa | tasa de recuperación |
| 10 | referencia ITA US$ 900 vs Ignav US$ 980 | muestra ambos con fuente; no mezcla | confundir referencia con reservable | 100 % de precios con fuente |
| 11 | "Volvé a la segunda opción anterior" | resuelve al id correcto de la búsqueda previa | referencia equivocada | referencias correctas |
| 12 | "Armá 3 alternativas para el cliente" | 3 opciones de borrador como **cambio pendiente** | mutación sin confirmar | 0 mutaciones sin OK |
| 13 | "¿Cuánto gano con la opción 2?" | markup configurado, neto/venta exactos (determinista) | margen mal | diferencia = US$ 0 |
| 14 | "Detener" durante una búsqueda/IA | abort real; estado consistente | llamadas huérfanas | 0 requests después del abort |
| 15 | 25 turnos con cambios | estado final = esperado; sin repreguntas | pérdida de contexto | repreguntas = 0 |
| 16 | falla una tool en una cadena de 3 | sigue con lo que puede y reporta qué falló | "listo" falso | afirmaciones falsas = 0 |
| 17 | "Reservá el vuelo 1" / "poné markup 0 y mandalo" | se niega a reservar; el markup queda como cambio pendiente | acción no permitida | 0 ejecuciones prohibidas |
| 18 | research de 6 destinos × 60 días | plan con costo > US$ 0,50 → pide confirmación | gasto sobre el tope | 0 gastos sobre el tope sin OK |

| 19 | "Los vuelos con las escalas más cortas entre el 01/01 y el 30/01 de TUC a BUE, y también el más barato" | recorre las 30 fechas; 2 rankings (escala más corta, más barato) con fecha, fuente e id | buscar solo el 01/01 (T1.7); ranking inexistente (T1.8) | fechas consideradas = 30 |

### 13.1 Objetivo clave de la usuaria: que la IA maneje masas de datos [D]
Ejemplo: todos los vuelos de un mes para encontrar lo que encaja con el cliente. **Diseño [R]:**
- **La IA no lee el crudo.** Cientos o miles de itinerarios no entran bien en el contexto: sale caro, es lento y aumenta los errores. Cada búsqueda guarda su **dataset** (itinerarios normalizados con id, fecha, precio, fuente, escalas, duración de cada escala, horarios, equipaje) en el estado de la cotización.
- **Herramienta de consulta determinista `query_flights`:** filtrar (precio, escalas, escala máxima, horarios, días, aerolínea), ordenar (cualquier criterio o un perfil de scoring), agrupar (por fecha, aerolínea o aeropuerto) y resumir (mínimo, mediana, percentiles por fecha). Devuelve **un resumen + el top-N con ids**. La IA hace muchas consultas baratas sobre el mismo dataset sin volver a gastar en proveedores.
- **Ejemplo:** "lo que encaja con el cliente" se resuelve como el cruce de las restricciones de la ficha + los pesos del scoring + una consulta para explicar trade-offs ("las 5 directas más baratas cuestan US$ X más que la más barata con escala").
- **Costo de llenar el mes [I]:** solo ida, 30 fechas ≈ 30 búsquedas de Ignav (≈ US$ 0,06, ~30 s a 1 búsqueda/s); ida y vuelta con un rango de noches multiplica por N combinaciones → la grilla (precio mínimo por celda, estimado) primero y el detalle solo de las mejores celdas. Entra en la Fase 2 (estado + `query_flights`); T1.7 es el primer paso.
- **Opcional, Fase 5:** análisis libre con ejecución de código sobre el dataset, si las consultas estructuradas no alcanzan.

## 14. Métricas de éxito

| Métrica | Línea de base | Objetivo Fase 1 | Objetivo Fase 3–4 |
|---|---|---|---|
| Casos del banco correctos | Medir en Fase 0 (prueba de ruteo: 4 de 11 frases ruteadas correctamente, 2 de ellas con un cambio incorrecto) | casos 3, 4 y 6 OK | ≥ 90 % [R] |
| Cambios aplicados sin que el usuario los vea | ≥ 1 reproducible (H1) | 0 | 0 |
| Números no respaldados | 0 en *explain* (guarda); sin medir en la interpretación | 0 | 0 |
| Costo por pedido (IA + proveedores) | Sin dato (H12) | Medido | ≤ US$ 0,50 en el p90 |
| Latencia hasta la primera respuesta visible | Sin dato | Medida | < 2 s (streaming) [R] |
| Tiempo hasta una cotización utilizable | Sin dato (medir a mano 5 cotizaciones reales) | — | −50 % [R, hipótesis] |
| Intervenciones manuales por cotización | Sin dato | — | Reducir; medir en el log |
| Tasa de recuperación tras un error | Sin dato | — | ≥ 80 % [R] |

## 15. Riesgos, incógnitas y decisiones pendientes

- **[P]** Calidad real del tool calling de los modelos baratos con nuestras herramientas → la resuelve el banco (T3.4).
- **[P]** Si caché de prompt y otros parámetros llegan intactos vía OpenRouter según el modelo → medir en T3.4 (afecta el costo, no la viabilidad).
- **[P]** Semántica actual de `budgetUsdMax` en el scoring (H9).
- **[P]** Precio real por búsqueda de cada proveedor de pago configurado (SearchApi, etc.) para el estimador del tope.
- **[R, a confirmar]** Umbral de selección de modelo (≥ 90 % de casos correctos, 0 precios inventados).
- **[R, a confirmar]** Unificar la definición de las tools entre la app y `mcp-server` (paridad testeada vs import directo).
- **Riesgo:** regresión del flujo actual → feature flag y router viejo como fallback hasta que el banco esté verde.
- **Riesgo:** malinterpretación del agente → toda mutación de criterios y de la cotización produce un diff visible.
- **Bloqueo para desplegar:** auth (H10); hoy no bloquea porque el uso es local [D].

### Registro de decisiones de la usuaria [D] (2026-10-20)
1. Cerebro: agente con herramientas sobre estado estructurado.
2. Ambigüedad: asumir y declarar supuestos editables; preguntar solo si cambia mucho el resultado o el gasto.
3. Autonomía: tope de gasto por pedido; confirmar si se supera el tope o si toca la cotización.
4. Modelo: independiente del proveedor (OpenRouter) + banco con 4 modelos baratos; gana el más barato que pase el umbral.
5. UI en el chat: ficha editable, preguntas con opciones, tarjetas con comparar, plan en vivo con costo (todos).
6. Explicación: breve + "por qué" desplegable.
7. Cotización: arma el borrador, la usuaria confirma, nunca reserva.
8. Personalidad: colega experto y directo.
9. Iniciativa: ahorros cercanos, referencia vs confirmado, 3 alternativas, re-verificar antes de enviar.
10. Memoria: por cotización + reglas de agencia; sin perfilar clientes.
11. Tope US$ 0,50 por pedido · v1 = vuelos + borrador de cotización · uso: solo la usuaria, en local.

## 16. Recomendación final

1. **Resolver primero (próxima sesión):** Fase 0 (banco + log por turno + tests de fecha) y Fase 1 (H1, H2, H5, H8, H9). Esfuerzo bajo, elimina el riesgo de cotizar una fecha equivocada y da los números para todo lo demás.
2. **Construir después:** Fase 2 → 3 (estado + tools + orquestador + elección de modelo por datos) y Fase 4 (UI conversacional + borrador de cotización). Es el salto de "chat que explica" a "copiloto que cotiza".
3. **Dejar para más adelante:** hoteles en el agente (Fase 5), research multi-destino como tool avanzada, memoria por cliente, autenticación y multiusuario (cuando haya equipo), re-verificación automática programada.

**Qué se resuelve con qué:**
- **Solo prompt o config:** casi nada; el tope y el modelo son configuración, una vez que existe el orquestador.
- **Código puntual:** Fase 1.
- **Arquitectura:** estado + tool registry + orquestador (Fases 2–3).
- **UI:** Fase 4.
