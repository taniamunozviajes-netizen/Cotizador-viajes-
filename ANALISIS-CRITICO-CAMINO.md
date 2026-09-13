# Análisis crítico — ¿estamos yendo por el camino correcto?

> Segunda fase, sin diplomacia. Base: el código real (rama `master`, 8-sep-2026) + la auditoría anterior ([AUDITORIA-IA-FLUJO-REAL.md](AUDITORIA-IA-FLUJO-REAL.md)). No hay código ni implementación acá: es una decisión de rumbo.
>
> **Tesis en una línea:** el motor determinista está **muy bien construido** — quizás demasiado bien para lo poco que se validó del producto. El riesgo no es técnico: es que estás **puliendo un motor de exploración antes de saber si alguien quiere el auto**. El camino no es incorrecto, pero está **invertido en prioridades**.

---

## 1. DIAGNÓSTICO GENERAL

| Área | Estado | Por qué |
|------|--------|---------|
| **Arquitectura** | 🟢 sólida | Separación limpia: rutas → lib puro → providers. Todo testeable, funciones puras, ~354 tests. Raro de ver en un MVP. |
| **Motor de búsqueda** | 🟢 sólida | `runMonthDiscovery` (cascada referencia→verificación top-K) es un diseño correcto y no trivial. Bien pensado el "estimado vs confirmado". |
| **Proveedores** | 🟢 sólida | Contrato de capacidades + registry + fallback. Es el componente mejor diseñado del repo. |
| **Normalización** | 🟢 sólida | Todo a USD por tabla FX controlada por la agencia. Determinista, auditable. |
| **Ranking** | 🟡 aceptable | Matemática correcta (min-max + suma ponderada + argmax). Pero **solo vuelos**: `hotel` es un criterio del engine que el flujo real casi nunca alimenta. "Mejor viaje" hoy = "mejor vuelo". |
| **IA** | 🟡 aceptable | Bien acotada (bordes + guarda anti-alucinación). Pero **subutilizada**: hoy es un parser de briefs con un narrador. No razona. |
| **Orquestación** | 🟠 problemática | Dos orquestadores deterministas que funcionan, pero el "research director" es una escalera fija que **no se adapta** a lo que encuentra (solo corta por meseta). Y el modo síncrono corre contra un techo de 25 s. |
| **Memoria/contexto** | 🔴 replantear | No hay **ninguna** persistencia. `QuoteSession` vive en `useReducer` sin localStorage → un refresh borra todo. No hay historial, ni cliente, ni cotización guardada. Para un cotizador comercial esto es un agujero, no un "nice to have". |
| **UX** | 🟠 problemática | El flujo "interpretar → confirmar chips → confirmar costo → buscar → esperar → grilla" tiene demasiados pasos y esperas. El confirm de costo es sano, pero sumado a la latencia hace que "buscar" sea un compromiso, no una exploración. |
| **Performance** | 🟠 problemática | Research síncrono = hasta 3 destinos × 8 verificaciones Ignav + sweeps, dentro de 25 s. Está en el límite del timeout HTTP por diseño. El streaming (Fase 2) existe pero es el que debería ser default, no la excepción. |
| **Escalabilidad** | 🟡 aceptable | El diseño escala en proveedores/destinos. Pero no hay capa de persistencia/DB, ni cola de trabajos, ni caché compartida (el `cached` es in-process). |
| **Mantenibilidad** | 🟢 sólida | Comentarios excelentes, tests, funciones puras. Un dev nuevo entiende esto rápido. Esto es capital real. |

**Nivel real del proyecto:** un **motor de cotización de vuelos flexible, determinista y bien testeado, con IA de bordes** — a nivel de ingeniería está por encima de la media de un MVP. Como **producto de AI Travel Agent**, está en etapa temprana: le falta memoria, hoteles integrados de verdad, razonamiento de IA, y validación con usuarios reales.

---

## 2. ¿ESTAMOS CONSTRUYENDO LA COSA CORRECTA?

Respuestas directas a tus propias preguntas:

- **¿Estamos intentando hacer demasiado?** **Sí, en ingeniería; no, en producto.** Hay 6 proveedores de vuelos, 4 fuentes de referencia, un sidecar Python de ITA, un scraper de Apify, un servidor MCP, un cerebro híbrido opt-in… y todavía **no hay una cotización que se guarde**. Se construyó profundidad donde el producto todavía no la pidió.
- **¿IA donde no corresponde?** Puntualmente sí: **`rankLadder`** (que la IA reordene la escalera de estrategias) es IA-por-que-se-puede. Aporta poco y agrega una llamada al LLM en el camino caliente del research. Es la primera candidata a "sacar".
- **¿Código determinista donde sería mejor IA?** Sí, en **un** lugar importante: la **selección de destinos y de estrategia** cuando el pedido es abierto ("Europa, playa, <USD1500"). Hoy eso simplemente **no existe** — la IA no puede proponer destinos. Ahí la IA sí aportaría.
- **¿Demasiado orientado a proveedores?** Sí. La arquitectura es excelente *para proveedores*, pero el producto se piensa de abajo (proveedor) hacia arriba (cliente). Falta la capa "cliente/viaje/cotización" que le dé sentido comercial.
- **¿El motor está bien abstraído?** Sí, `runMonthDiscovery` es reutilizable y limpio. 🟢
- **¿El ranking representa "mejor viaje"?** **No del todo.** Representa "mejor vuelo". Sin hotel real en la comparación, sin equipaje, sin ubicación, "mejor viaje" es una promesa que el score no cumple todavía.
- **¿La arquitectura permite que la IA razone sobre alternativas?** **No.** La IA recibe un FactSheet cerrado *después* de que el motor ya decidió. No puede pedir "y si busco 3 días antes" ni comparar destinos por su cuenta. Puede narrar, no razonar.
- **¿Estamos construyendo infraestructura antes de validar el producto?** **Sí, y es el punto más importante de todo este documento.** MCP, cerebro híbrido, 6 proveedores, sidecars — es infraestructura para un agente que todavía no existe ni se validó con un vendedor real usándolo un día entero.
- **¿Componentes innecesarios hoy?** El `rankLadder` (híbrido), Apify (off por defecto, mantiene código muerto), y posiblemente `parse-brief` (legacy, duplicado con `parse-intent`).
- **¿Features que parecen interesantes pero no aportan valor real aún?** El "IA dirige la estrategia" (checkbox híbrido). Suena a agente; hace poco.
- **¿Complejidad innecesaria?** El stack de referencia (gflights/itamx/searchapi/apify/travelpayouts) es **cinco maneras** de conseguir el mismo dato estimado. Probablemente con **una buena + una de respaldo** alcanza. Cinco es deuda de mantenimiento y superficie de bugs.

> **La decisión que cuestiono más fuerte:** haber ido a MCP + cerebro híbrido + multi-proveedor de referencia **antes** de tener (a) hoteles en la comparación, (b) una cotización persistente, y (c) un vendedor usándolo en producción. Se optimizó el motor antes de cerrar el lazo del producto.

---

## 3. CUELLOS DE BOTELLA

### Performance

| Cuello | Impacto | Causa | Solución | Prioridad |
|--------|---------|-------|----------|-----------|
| Research síncrono contra 25 s | Alto — cuelga/timeouts, mata la exploración | Modo default es síncrono; verificación top-K secuencial por destino | Hacer el **streaming (SSE) el default**, no la excepción | P0 |
| Verificaciones Ignav (pago + lento) | Alto (costo + latencia) | Cada movida re-preca 8 celdas en Ignav | Ya está acotado por budget; falta **caché persistente** entre búsquedas/sesiones | P1 |
| Caché in-process (`cached`) | Medio | Se pierde al reiniciar; no compartida entre instancias | Caché externa (Redis/KV) cuando haya >1 instancia | P2 |
| Sidecars Python (itamx/gflights) | Medio | Procesos externos, `fli` a veces bloqueado por Google | Reducir a la fuente más confiable + 1 fallback | P1 |
| Apify (scraping pago síncrono) | Bajo (off) | Queda como fallback | Eliminar del código si sigue off | P2 |

### Arquitectura

| Cuello | Impacto | Causa | Solución | Prioridad |
|--------|---------|-------|----------|-----------|
| **Sin capa de persistencia** | Alto | Todo vive en memoria (reducer + cache in-process) | Introducir DB para cotizaciones/clientes/sesiones | P0 |
| `.runtime-settings.json` pisa env | Medio (footgun ya documentado) | Doble fuente de config de proveedores | Regla clara de precedencia + aviso en UI | P1 |
| 5 fuentes de referencia | Medio | Se acumularon por spikes | Consolidar a 2 | P1 |
| Duplicación `parse-brief`/`parse-intent` | Bajo | Legacy no retirado | Deprecar `parse-brief` | P2 |

### Producto

| Cuello | Impacto | Causa | Solución | Prioridad |
|--------|---------|-------|----------|-----------|
| Demasiados pasos para buscar | Alto | interpretar→chips→costo→buscar→esperar | Colapsar pasos; búsqueda progresiva con resultados en vivo | P1 |
| No se guarda la cotización | Alto | Sin persistencia | Guardar/recuperar cotización (el corazón de un cotizador) | P0 |
| Hotel no está en la comparación | Alto | `researchPool` es solo vuelos | Integrar hotel al paquete comparado (o admitir que hoy es cotizador de vuelos) | P1 |
| Grilla difícil de leer para pedidos abiertos | Medio | Grilla vacía = fecha pasada, etc. | Ya se parchó parcialmente; falta guía visual | P2 |

### IA

| Cuello | Impacto | Causa | Solución | Prioridad |
|--------|---------|-------|----------|-----------|
| Sin planificación real | Alto (limita el techo del producto) | LLM one-shot, sin loop | Un loop de razonamiento acotado (ver §6) | P1 |
| Sin memoria/feedback | Medio | No hay estado que persista | Memoria de sesión + preferencias (ver §10) | P1 |
| Llamada extra en `rankLadder` | Bajo | IA-por-que-se-puede en camino caliente | Eliminar hasta que haya evidencia de valor | P1 |
| Fallback heurístico pobre (no mapea ciudad→IATA) | Medio | Sin key, degrada mucho | Diccionario ciudad→IATA determinista de respaldo | P2 |

---

## 4. FEATURES QUE FALTAN (pensado sobre lo que YA hace el sistema)

### CORE (imprescindibles para ser un cotizador real)
- **Persistencia de cotizaciones** — guardar, recuperar, versionar una cotización. Hoy no existe; es el hueco #1.
- **Hotel dentro de la comparación/paquete del research** — el engine ya tiene el criterio `hotel`; falta alimentarlo en el flujo ancho. Sin esto no es "mejor viaje".
- **Export/presentación de la cotización al cliente final** (PDF/link). *Nota: la memoria del proyecto dice "PDF no desarrollar aún" — de acuerdo con postergar el PDF, pero alguna forma de presentar la cotización es CORE.*

### IMPORTANTES (mejoran mucho)
- **Selección de destinos por IA** para pedidos abiertos ("Europa, playa, <USD1500"). Hoy la IA no puede proponer destinos.
- **Memoria de sesión del vendedor** (retomar una búsqueda, no perderla al refrescar).
- **Detección explícita de "oportunidad"** (marcar cuándo un precio es anormalmente bueno vs. su ventana). Hoy solo hay `cheapest`/`premium`.
- **Búsqueda progresiva / streaming como default** (ver resultados apareciendo).

### FUTURAS (interesantes, no ahora)
- Preferencias persistentes por cliente.
- Alertas de precio / re-cotización automática.
- Multi-tramo / multi-ciudad complejo.
- Embeddings de destinos para "parecido a X".

### NO HACER (parecen buenas, agregan complejidad sin retorno hoy)
- **Cerebro híbrido / agente autónomo que dirige el research** — hasta validar el flujo base.
- **Más proveedores de referencia** — ya sobran.
- **Vector DB / RAG de conocimiento de viajes** — no hay problema que lo justifique.
- **Tool-calling autónomo dentro de la app web** — el MCP ya cubre el caso "Claude como agente"; duplicarlo adentro es complejidad doble.

---

## 5. ¿QUÉ DEBERÍA HACER LA IA? (límite correcto)

| Responsabilidad | Código | IA | Ambos | Comentario |
|-----------------|:------:|:--:|:-----:|------------|
| Búsqueda de vuelos | ✅ | | | Nunca IA. |
| Búsqueda flexible (mes×noches) | ✅ | | | Motor determinista. |
| Normalización a USD | ✅ | | | Auditable, controlada por agencia. |
| Scoring / ranking | ✅ | | | Reproducible. **El LLM jamás elige el mejor.** |
| Interpretación del usuario | | ✅ | | Con fallback determinista. |
| **Selección de estrategia de búsqueda** | | | ✅ | Hoy 100% código. Debería ser híbrido: IA propone, código ejecuta y acota. |
| **Selección de destinos (pedido abierto)** | | ✅ | | Falta. Es el caso donde la IA más aporta. |
| Comparación entre opciones | ✅ | | | Matemática. |
| Explicación / narración | | ✅ | | Con guarda anti-alucinación. |
| **Negociación de preferencias** ("¿priorizás precio o directo?") | | | ✅ | Falta. IA pregunta, código pondera. |
| Detección de oportunidades | ✅ | (✅) | | Cálculo determinista; IA solo la comunica. |
| Generación de cotización (números) | ✅ | | | Determinista siempre. |
| Redacción de la cotización (texto al cliente) | | ✅ | | IA con guarda. |

**Decisiones importantes:**
1. **La IA nunca es fuente de número.** Esto ya está bien y hay que blindarlo para siempre.
2. **El territorio nuevo de la IA es el "antes" (qué buscar) y el "durante" (qué re-buscar), no el "cálculo".** Hoy la IA está solo en el "antes-interpretar" y el "después-narrar". Falta el medio: razonar sobre resultados y ajustar la búsqueda.
3. **Preferencias ambiguas → conversación, no adivinanza.** La IA debería poder preguntar una repregunta corta antes de gastar en Ignav.

---

## 6. EL ORQUESTADOR

### ¿Qué tan bueno es el concepto actual?
El concepto está **bien elegido pero a medio construir**. La decisión de "IA propone, motor ejecuta, humano confirma antes de gastar" es **correcta y hay que mantenerla**. El problema es que la IA hoy no propone casi nada: interpreta y narra. El "orquestador" (research director) es una escalera fija.

### Sobre el ejemplo *"Europa en septiembre, no importa dónde, playa increíble, <USD1500"*:

| Capacidad | ¿Hoy? | Nota |
|-----------|:-----:|------|
| Interpretar intención | 🟡 | Interpreta ruta/fechas/pax, pero **no** un destino ABIERTO ("Europa"). |
| Detectar restricciones (<USD1500) | ✅ | `budgetUsdMax`. |
| Detectar preferencias ("playa increíble") | ❌ | No hay concepto de "tipo de destino". |
| Identificar información faltante | 🟡 | La UI marca chips en rojo; la IA no repregunta. |
| Decidir qué buscar | ❌ | Regla fija. |
| **Elegir destinos** | ❌ | No existe. Requiere que el humano tipee los IATA. |
| Generar estrategias de búsqueda | 🟡 | Escalera fija; IA solo reordena (opt-in). |
| Consultar vuelos | ✅ | Motor. |
| Consultar hoteles | 🟡 | Existe endpoint, **no** en el flujo de comparación. |
| Comparar combinaciones | 🟡 | Vuelos sí; vuelo+hotel no. |
| Modificar la búsqueda / re-buscar | 🟡 | El director prueba palancas, pero por regla, no por razonamiento. |
| Detectar oportunidades | 🟡 | `cheapest`/`premium`, sin "esto es anormalmente barato". |
| Explicar trade-offs | ✅ | `explain`. |
| Generar recomendación | ✅ | Motor + narración. |

**Faltan las 3 que definen a un agente:** elegir destinos, razonar sobre resultados para ajustar la búsqueda, y repreguntar cuando falta info.

---

## 7. MOTOR DE EXPLORACIÓN (`departure window × nights range`)

**Elijo: C — motor híbrido, con matices.**

- El motor de exploración en sí (generar combinaciones, barrer, verificar, normalizar, scorear) **debe seguir siendo determinista e independiente de la IA** (A para el núcleo). Es su mayor fortaleza; meterle IA adentro sería un error.
- Pero debe **exponerse como una tool que la IA puede invocar con parámetros** (B en la interfaz). Esto **ya existe** vía MCP (`explore_dates`). Falta que la propia app lo use así internamente para pedidos abiertos.

Es decir: **núcleo determinista blindado + fachada de tool para que la IA lo dispare**. No un motor "controlado por IA" (peligroso, caro), ni uno "totalmente aislado" (limita al agente).

### Sobre la evolución propuesta:
El pipeline que planteás (INTENT → STRATEGY → EXPLORATION → AGGREGATION → NORMALIZATION → SCORING → OPPORTUNITY → AI REASONING → RECOMMENDATION) es **correcto en el orden**, pero le agregaría dos cosas y le corregiría una:
- **Agregar `CLARIFICATION` entre INTENT y STRATEGY** (repreguntar si falta info, antes de gastar).
- **Agregar `DESTINATION SELECTION` dentro de STRATEGY** (para pedidos abiertos).
- **Corregir**: hoy no hay `OPPORTUNITY DETECTION` real ni `AI REASONING`; son las dos piezas a construir, no a "conectar".

---

## 8. RANKING VS IA

Regla dura, no negociable: **el LLM no elige la mejor opción, ni inventa un número.** Ya está bien; hay que sostenerlo.

| Variable | Cómo se decide | Nota |
|----------|----------------|------|
| Precio | **Matemática** | Ya. |
| Duración | **Matemática** | Ya. |
| Escalas | **Matemática** | Ya. |
| Horarios (nocturno/madrugada) | **Matemática** | `schedule` sub-score. Mejorable pero determinista. |
| Equipaje | **Matemática** (cuando exista el dato) | Falta el dato del proveedor; no es un problema de IA. |
| Flexibilidad (cambios/cancelación) | **Matemática** | Falta el dato; determinista. |
| Hotel (precio/estrellas) | **Matemática** | Engine listo; falta alimentarlo. |
| Ubicación del hotel | **Matemática** (distancia) + 🟡 IA para "¿es buena zona?" | La distancia es cálculo; el juicio cualitativo puede ser IA. |
| Calidad (reviews) | **Matemática** (score de reviews) | Determinista. |
| Preferencias del cliente | **IA interpreta → código pondera** | La IA traduce "barato pero cómodo" a pesos; el motor aplica. |

**Conclusión del punto:** casi todo es matemática. La IA solo debe (a) **traducir preferencias ambiguas a pesos/restricciones** (ya lo hace) y (b) **explicar el resultado** (ya lo hace). No hay que dejar que el LLM "sienta" cuál es mejor. El diseño actual acierta acá — el peligro sería empezar a pedirle al LLM que rankee "porque es más flexible". No lo hagas.

---

## 10. MEMORIA

Cuestionando cada tipo, **por valor real para ESTE producto** (un cotizador operado por un vendedor de agencia):

| Tipo de memoria | ¿Aporta valor real? | Veredicto |
|-----------------|---------------------|-----------|
| **Sesión** (no perder la búsqueda al refrescar) | **Sí, mucho** | **CONSTRUIR YA.** Es el mínimo. Hoy un F5 borra todo. |
| **Cotización persistente** (guardar/recuperar) | **Sí, mucho** | **CONSTRUIR.** Es el objeto de negocio central. |
| Conversacional (multi-turno con el vendedor) | Medio | Útil si hay un chat de refinamiento. Después de sesión + cotización. |
| Preferencias del cliente | Medio | Valioso a mediano plazo (clientes recurrentes). No ahora. |
| **contextoPack** | — | No existe y **no lo inventes**: es una abstracción sin problema que la justifique. |
| Persistente global / perfilado | Bajo hoy | Futuro. |
| **Embeddings / Vector DB** | **Bajo/nulo hoy** | **NO.** No hay caso de uso (no hay corpus a buscar semánticamente). Sería infra sin problema. |
| MCP como "memoria" | N/A | MCP no es memoria; es un puente. Mantener, pero no confundir roles. |

> **Regla:** memoria = **estado de negocio que se pierde y duele** (búsqueda en curso, cotización). NO memoria = "porque los agentes tienen memoria". Vector DB y contextoPack caen del lado innecesario **hoy**.

---

## 11. PROVIDERS

| ¿Preparados para…? | Estado | Nota |
|--------------------|:------:|------|
| Agregar proveedores | ✅ | `ALL` + `enabledFlightProviders`. Trivial. |
| Eliminar proveedores | ✅ | Config. |
| Fallback | ✅ | `withReferenceFallback`. |
| Comparar proveedores | 🟡 | Se agregan al pool, pero no hay vista "precio de A vs B por la misma celda". |
| Detectar capacidades | 🟢 | El `FlightCapabilities` es el acierto de diseño del repo. |
| Diferencias de precio | 🟡 | Estimado vs confirmado sí; comparación explícita entre fuentes no. |
| Diferencias de disponibilidad | 🟡 | Implícito. |
| Proveedores sin matrix | ✅ | `nativeMatrix: false` → van por fan-out. |
| Proveedores sin ciertas búsquedas | ✅ | Capabilities lo cubre. |

**Provider Capability Contract:** **mantener, es lo mejor que tienen.** Es el patrón correcto para escalar proveedores sin `if id ===`. Único ajuste: hoy declara capacidades para *vuelos*; cuando entre el hotel en serio, conviene un contrato análogo para hoteles. No lo reemplaces; extendelo.

**La crítica real de providers no es el diseño, es la cantidad:** 5 fuentes de referencia es sobre-ingeniería. El contrato está perfecto; lo que sobra son implementaciones.

---

## 12. FEATURES EN EL ORDEN INCORRECTO — "ESTO NO LO HARÍA TODAVÍA"

- ❌ **Cerebro híbrido `rankLadder` (IA dirige el ladder)** — antes de tener un flujo de research que la gente use. Es optimización de algo no validado.
- ❌ **Más proveedores de referencia** — antes de consolidar a 2 confiables.
- ❌ **MCP como prioridad de producto** — está bien que exista (fue barato), pero **no** invertir más ahí antes de cerrar persistencia + hoteles. El agente externo no sirve si el producto interno tiene agujeros.
- ❌ **PDF / export elaborado** — antes de que la cotización siquiera se guarde. (Coincide con tu memoria: PDF postergado. Correcto.)
- ❌ **Preferencias por cliente / perfilado** — antes de tener sesiones que persistan.
- ❌ **Multi-turno conversacional** — antes de tener estado de sesión sólido.
- ❌ **Vector DB / embeddings** — antes de tener siquiera un problema de búsqueda semántica.
- ❌ **Selección de destinos por IA** — atractiva, pero antes hay que resolver que un pedido de UN destino se guarde y se presente bien. Primero cerrá el lazo simple.

> Patrón detectado: **se está construyendo "amplitud de agente" antes de cerrar "profundidad de cotización".** Un cotizador que no guarda cotizaciones no está listo para ser agente.

---

## 13. ROADMAP CORRECTO (pocas fases, alto impacto)

### FASE 0 — FUNDACIÓN (destrabar lo que sangra)
- **Objetivo:** que nada se pierda y que buscar no cuelgue.
- **Construir:** persistencia de sesión (sobrevivir refresh) + persistencia de cotización (guardar/recuperar); streaming SSE como **default** del research; consolidar fuentes de referencia a 2.
- **NO construir:** nada de IA nueva, nada de agente.
- **Dependencias:** una DB/KV mínima.
- **Terminada cuando:** un vendedor arma una cotización, refresca, cierra el navegador, vuelve mañana y la recupera; y ningún research da timeout.

### FASE 1 — MOTOR (dejar "mejor viaje" ≈ verdad)
- **Objetivo:** que el ranking represente el viaje, no solo el vuelo.
- **Construir:** hotel dentro del paquete comparado; detección de oportunidad explícita (precio vs. su ventana); caché persistente de verificaciones.
- **NO construir:** más proveedores; export PDF.
- **Dependencias:** Fase 0.
- **Terminada cuando:** una recomendación combina vuelo+hotel en USD y marca cuándo un precio es una oportunidad real.

### FASE 2 — IA (razonamiento acotado, no espectáculo)
- **Objetivo:** que la IA proponga y repregunte, sin tocar números.
- **Construir:** selección de destinos por IA (pedido abierto → propone IATA candidatos que el humano confirma); repregunta de clarificación antes de gastar; retirar `rankLadder` si no probó valor.
- **NO construir:** agente autónomo; tool-calling interno duplicando el MCP.
- **Dependencias:** Fases 0-1.
- **Terminada cuando:** "Europa, playa, <USD1500" produce una lista de destinos candidatos confirmables, sin que el vendedor sepa IATAs.

### FASE 3 — ORQUESTACIÓN (loop de razonamiento con barandas)
- **Objetivo:** que la IA ajuste la búsqueda según lo que encuentra.
- **Construir:** un loop acotado (presupuesto de movidas ya existe) donde la IA elige la próxima palanca **mirando resultados**, no una escalera fija; siempre con confirm de costo y tope duro.
- **NO construir:** autonomía sin límite de gasto.
- **Dependencias:** Fases 0-2.
- **Terminada cuando:** la IA, ante malos resultados, elige razonadamente re-buscar (más días / otro aeropuerto) y lo explica.

### FASE 4 — PRODUCTO (lo que lo vuelve un AI Travel Agent)
- **Objetivo:** cerrar el ciclo comercial.
- **Construir:** presentación de la cotización al cliente (link/PDF), multi-turno de refinamiento, historial de cotizaciones por cliente.
- **NO construir:** features de descubrimiento exóticas.
- **Terminada cuando:** el vendedor manda una cotización presentable al cliente y la retoma/edita.

### FASE 5 — ESCALA (dejar preparado)
- **Objetivo:** operar con volumen.
- **Construir:** caché compartida (Redis/KV), colas para research largos, observabilidad de costo (Ignav + tokens), auth/roles en el MCP.
- **NO construir:** microservicios prematuros.

---

## 14. PRIORIDADES

| Problema / Feature | Impacto | Complejidad | Prioridad |
|--------------------|:-------:|:-----------:|:---------:|
| Persistencia de sesión (sobrevivir refresh) | Alto | Baja | **P0** |
| Persistencia de cotización (guardar/recuperar) | Alto | Media | **P0** |
| Streaming SSE como default del research | Alto | Baja | **P0** |
| Consolidar fuentes de referencia a 2 | Medio | Baja | **P1** |
| Hotel dentro de la comparación/paquete | Alto | Media | **P1** |
| Detección explícita de oportunidad | Medio | Media | **P1** |
| Selección de destinos por IA | Alto | Alta | **P1** |
| Repregunta de clarificación antes de gastar | Medio | Baja | **P1** |
| Retirar `rankLadder` (híbrido) | Bajo | Baja | **P1** |
| Diccionario ciudad→IATA de fallback | Medio | Baja | **P2** |
| Loop de razonamiento acotado | Alto | Alta | **P2** |
| Caché persistente/compartida | Medio | Media | **P2** |
| Presentación/export de cotización | Alto | Media | **P2** |
| Preferencias por cliente | Medio | Media | **P3** |
| Vector DB / embeddings | Bajo | Alta | **P3 (probablemente nunca)** |

---

## 15. ARQUITECTURA OBJETIVO (conceptual)

```
                         VENDEDOR / CLIENTE
                                │
                                ▼
                 CONVERSACIÓN / INTENT  (LLM interpreta + fallback)
                                │
                                ▼
                 CLARIFICACIÓN  ◄── ¿falta info o el pedido es abиерto?
                 (LLM repregunta; humano responde)   [NUEVO]
                                │
                                ▼
                 SEARCH STRATEGY
                 ├─ DESTINATION SELECTION (LLM propone destinos)  [NUEVO]
                 └─ FORMA de búsqueda (regla determinista: month/search)
                                │      ── confirm de costo (humano) ──
                                ▼
                 EXPLORATION ENGINE   (determinista, blindado)
                 = departure window × nights range
                                │
                                ▼
                 PROVIDER LAYER   (Capability Contract — MANTENER)
                 reservable (Ignav) + 1-2 referencia
                                │
                                ▼
                 NORMALIZATION (USD, tabla FX)   [determinista]
                                │
                                ▼
                 RECONCILIATION  vuelo ↔ hotel  [NUEVO: hoy falta]
                                │
                                ▼
                 SCORING  (min-max + pesos + argmax)  [determinista]
                                │
                                ▼
                 OPPORTUNITY DETECTION  [NUEVO: precio vs. su ventana]
                                │
                                ▼
                 AI REASONING  ── ¿resultados malos? ──► vuelve a SEARCH STRATEGY
                 (loop ACOTADO por presupuesto; LLM elige palanca, no precio) [NUEVO]
                                │
                                ▼
                 RECOMMENDATION  (motor decide, LLM narra con guarda)
                                │
                                ▼
                 QUOTE / PRESENTATION  (persistida + presentable)  [NUEVO]
                                │
        ┌───────────────────────┴───────────────────────┐
        ▼                                                 ▼
   PERSISTENCIA (sesión + cotización + cliente)    MCP (Claude Desktop)
   [NUEVO: la base que falta]                      [existe — mantener]
```

Es tu diagrama, con **4 piezas nuevas marcadas** (clarificación, selección de destinos, reconciliación vuelo↔hotel, detección de oportunidad + loop de razonamiento) y **una base que hoy no existe** (persistencia). El resto de tu pipeline ya está bien pensado.

---

## 16. LA PREGUNTA MÁS IMPORTANTE

*Si el proyecto fuera mío y tuviera que volverlo un producto comercial serio de AI Travel Agent:*

### Mantendría
- El **motor de exploración determinista** (mes×noches, verificación top-K). Es el activo real.
- El **Provider Capability Contract**. Patrón correcto.
- La regla **"IA nunca es fuente de número"** + guarda anti-alucinación. Blindarla para siempre.
- El **MCP** (ya existe, fue barato, no molesta).
- La disciplina de tests y funciones puras.

### Cambiaría
- El **research síncrono → streaming por default**. Hoy peleás contra un timeout de 25 s por diseño.
- El **orden de prioridades**: dejar de profundizar el motor y **cerrar el lazo de producto** (guardar cotización, presentar al cliente).
- El **alcance del ranking**: que "mejor viaje" incluya hotel, o renombrarlo honestamente "mejor vuelo" hasta que lo incluya.

### Eliminaría
- El **cerebro híbrido `rankLadder`** hasta que haya evidencia de que mejora resultados. Hoy es una llamada al LLM en el camino caliente que aporta poco.
- **3 de las 5 fuentes de referencia.** Quedate con la más confiable + una de respaldo.
- **Apify** si sigue apagado (código muerto = superficie de bugs).

### Agregaría
- **Persistencia** (sesión + cotización). Es el agujero #1.
- **Hotel en la comparación** (o admitir que es cotizador de vuelos).
- **Selección de destinos por IA** + **repregunta de clarificación**. Ahí la IA sí transforma el producto.
- **Detección de oportunidad** explícita.

### Postergaría
- Vector DB / embeddings / contextoPack (probablemente **nunca**).
- Perfilado de clientes, alertas de precio, multi-ciudad complejo.
- Autonomía total del agente.

---

# VEREDICTO (≤10 puntos)

1. **Estado real:** motor de cotización de vuelos **excelente en ingeniería**, temprano como producto. La calidad del código está por encima de lo que el producto validó.
2. **¿Camino correcto?** La **dirección** sí (IA en bordes, motor determinista, humano confirma). Las **prioridades** no: se construyó amplitud de agente antes de cerrar la profundidad de cotización.
3. **Lo más peligroso de la arquitectura:** **no hay persistencia de ninguna clase.** Un cotizador que pierde la cotización al refrescar no es un producto comercial todavía.
4. **Cuello de botella principal:** el **research síncrono contra 25 s** (latencia/timeouts) — hace que "buscar" sea un compromiso caro en vez de una exploración fluida.
5. **Feature más importante que falta:** **guardar/recuperar la cotización** (y, empatada, el hotel dentro de la comparación).
6. **Feature que NO deberíamos construir:** **vector DB / RAG / cerebro autónomo** — infra sin un problema que la justifique.
7. **Próxima fase que debe ejecutarse:** **Fase 0 — Fundación** (persistencia + streaming default + consolidar proveedores). Sin IA nueva.
8. **Riesgo latente:** seguir agregando "capacidades de agente" (híbrido, MCP+) le sube el techo a algo cuyo piso todavía tiene agujeros.
9. **Lo que ya está bien y hay que proteger:** el límite IA↔determinista y el Capability Contract. No los toques.
10. **En una frase:** *dejá de hacer más inteligente el motor y hacé que el producto recuerde, presente y combine — la IA de verdad viene después, y sobre un piso sólido.*

---

> **"Si mañana tuviéramos que continuar desarrollando, estas serían exactamente las 5 cosas que haría primero":**
>
> 1. **Persistir la sesión** (sobrevivir un refresh) — impacto alto, complejidad baja, hoy sangra.
> 2. **Persistir la cotización** (guardar/recuperar) — es el objeto de negocio que hoy no existe.
> 3. **Hacer el streaming SSE el default del research** — mata los timeouts de 25 s sin construir nada nuevo.
> 4. **Consolidar de 5 fuentes de referencia a 2** — menos latencia, menos costo, menos bugs, cero pérdida real.
> 5. **Meter el hotel en la comparación** (o renombrar "mejor viaje" → "mejor vuelo" mientras tanto) — para que el ranking no prometa lo que no cumple.
>
> Nada de esto es IA. Y ese es exactamente el punto.
