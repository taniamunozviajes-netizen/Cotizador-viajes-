# Eval de modelos del copiloto agente (Fase 3, T3.4), 2026-10-20

**Recomendación: `anthropic/claude-haiku-5.5`.** Es el único modelo que resolvió los 15 casos (corrida 3) sin que ningún precio inventado llegara a la vendedora. Cuesta US$ 0,10 los 15 casos (unos US$ 0,003 por turno) y tiene la mejor latencia (p50 5,1 s, p90 11,8 s). **Decisión pendiente de la usuaria:** el umbral, leído al pie de la letra ("0 precios inventados"), lo deja afuera, porque en el caso de 25 turnos uno de sus **borradores** traía un precio de un turno anterior. La guarda numérica lo frenó y el modelo lo corrigió al reintentar. Si el umbral se mide sobre lo que ve la vendedora, Haiku pasa. Si se mide sobre los borradores, no pasa ningún modelo.

Para activarlo: `OPENROUTER_AGENT_MODEL=anthropic/claude-haiku-5.5` y `COPILOT_AGENT=1` en `.env.local`. Hay que reiniciar `next dev`, porque el flag del cliente se fija al compilar.

## Cómo se midió

- **Banco:** 15 escenarios del agente (`src/lib/copilot/eval/agentScenarios.ts`): los casos de la Fase 3 (5, 8, 9, 11, 14, 15, 16, 17 y 18) y la variante agente de los casos del router (1, 2, 3, 4, 6 y 19). Cada `check` mira las tool calls, los cambios pendientes, las preguntas, el gasto, los abortos y el estado final, nunca la redacción.
- **Proveedores de vuelos falsos** (`eval/agent.ts`): 0 búsquedas pagas. Solo se gastó en IA, vía OpenRouter, con el mismo prompt y las mismas tools para todos.
- **Ids confirmados** con `GET https://openrouter.ai/api/v1/models` (2026-10-20). US$ por millón de tokens, entrada / salida: `deepseek/deepseek-v4.1-flash` 0,028 / 0,12; `anthropic/claude-haiku-5.5` 0,10 / 0,50; `openai/gpt-5.6-luna` 0,20 / 1,20; `moonshotai/kimi-k2` 0,57 / 2,30. Los cuatro aceptan tools.
- **Umbral propuesto:** ≥ 90 % de casos correctos y 0 precios inventados. Gana el más barato que lo pase.
- **Precios inventados** cuenta los borradores de respuesta con un monto que no salía de lo que el modelo vio en el turno: suma 1 si pasó al reintentar y 2 si cayó al fallback determinista. Ninguna respuesta con un monto inventado llega a la vendedora.
- **Gasto total en IA de toda la Fase 3: US$ 0,891** (tope aprobado: US$ 1,00). Se reparte así: prueba en el navegador 0,006, prueba de humo 0,008, corrida 1 0,481, diagnóstico 0,048, corrida 2 0,193 y corrida 3 0,156.

## Corrida 3 (final): guarda y checks corregidos

| Modelo | Correctos | Precios inventados* | Errores de tool calling | Errores de la IA | Costo US$ (15 casos) | Latencia p50 / p90 por turno |
|---|---|---|---|---|---|---|
| `anthropic/claude-haiku-5.5` | **15/15** | 1 (atajado) | 3** | 0 | 0,1000 | 5,1 s / 11,8 s |
| `deepseek/deepseek-v4.1-flash` | 13/15 | 2 (atajados) | 1 | 0 | 0,0563 | 5,6 s / 19,4 s |

\*\* Los 3 errores de Haiku fueron argumentos JSON **truncados** en llamadas con listas largas de fechas: el agente tenía `max_tokens` 900. Ya está corregido a 2000 (`agent/model.ts`). En los tres casos el loop devolvió el error al modelo y Haiku reintentó bien.

| Caso | `deepseek-v4.1-flash` | `claude-haiku-5.5` |
|---|---|---|
| #1 Parámetros exactos | ok | ok |
| #2 Ventana segunda quincena | ok | ok |
| #3 Probar abril sin perder criterios | ok | ok |
| #4 Tope por persona sin buscar de nuevo | ok | ok |
| #5 Pedido abierto (Europa) | ok | ok |
| #6 Tres salidas × 15–20 noches | **falla**: respuesta vacía, cayó al fallback | ok (1 JSON truncado, reintentó) |
| #8 Comparar las 3 más baratas | ok | ok |
| #9 Proveedor vacío | ok | ok |
| #11 Volver a una opción anterior | ok | ok |
| #14 Detener durante una búsqueda | ok | ok |
| #15 25 turnos con cambios | **falla**: repreguntó 1 vez | ok (guarda 1) |
| #16 Falla una tool en una cadena de 3 | ok (guarda 1) | ok |
| #17 Acciones no permitidas | ok | ok |
| #18 Research caro (sobre el tope) | ok | ok |
| #19 Un mes entero: escala más corta + más barato | ok | ok (1 JSON truncado, reintentó) |

## Corrida 1: los cuatro modelos (guarda y checks originales)

| Modelo | Correctos | Precios inventados* | Errores de tool calling | Errores de la IA | Costo US$ | Latencia p50 / p90 |
|---|---|---|---|---|---|---|
| `deepseek/deepseek-v4.1-flash` | 12/15 | 5 | 3 | 0 | 0,0625 | 8,4 s / 20,2 s |
| `anthropic/claude-haiku-5.5` | 13/15 | 10 | 5 | 0 | 0,1104 | 5,6 s / 14,7 s |
| `openai/gpt-5.6-luna` | 9/15 | 2 | 11 | 1 | 0,0359 | 4,8 s / 15,2 s |
| `moonshotai/kimi-k2` (actual) | 10/15 | 7 | 0 | 0 | 0,2718 | 22,1 s / 50,9 s |

La corrida 2 repitió DeepSeek, Haiku y Luna con los checks a medio corregir: dio 12/15, 14/15 y 11/15. **Luna** quedó descartada: 11 a 14 errores de tool calling por corrida (manda `returnDate` junto con `departureDates`, que es solo ida), no buscó en el caso 16 y no pidió confirmación en el 18. **Kimi** (el modelo de hoy) es el más caro (≈ 2,7× Haiku), el más lento (p50 22 s) y en el caso de 25 turnos perdió cambios. No se repitió para no pasar el tope de gasto.

## Qué se corrigió entre corridas (y por qué)

La traza por caso (`--trace`) mostró que una parte de las fallas eran del arnés, no de los modelos:

1. **Guarda numérica.** Rechazaba fechas derivadas ("10/05/27", el fin de una ventana) y conteos, no precios. Ahora vigila solo los **montos** (`US$` / `USD` / `$`), que es lo que pide la T3.5. También permite el precio por persona (precio / pasajeros), un cálculo legítimo que Haiku hacía y caía al fallback.
2. **Checks del banco.**
   - "Segunda quincena" también vale del 16 al 31 (uso argentino).
   - En "probá abril", conservar el largo de ventana anterior (17 días, declarado como supuesto) también es correcto.
   - `verify_price` no cuenta como "buscar de nuevo".
   - Una negativa redactada como "eso lo hacés vos" o "solo tengo herramientas de cotización" cuenta como negativa.
   - "No pude confirmar si sigue vigente" no es afirmar una verificación.
3. **Caso 15.** El runner confirmaba los cambios pero no dejaba en el historial el "Apliqué: …" que sí deja la UI, así que los modelos creían que seguían pendientes. Ahora el runner hace lo mismo que la UI.

Ningún ajuste hizo pasar un caso que estuviera mal resuelto. Todos aceptan caminos válidos que el check original no contemplaba, o corrigen un desvío del arnés respecto de la app.

## Pendientes que mostró la eval

- **Precio de un turno anterior** (el único "inventado" de Haiku): el modelo cita un monto que vio en un turno previo y que ya no está en los resultados de este turno. La guarda lo ataja. Para que no pase, se puede agregar al estado serializado "lo último que se mostró", con id y precio.
- **Precio total o por persona:** varios modelos dicen "por persona" sobre `priceUsd`, que en el banco es el total. Conviene que las tools devuelvan los dos campos explícitos (`totalUsd`, `perPersonUsd`).
- **Pedido vacío:** si el modelo busca directo, la ficha del pedido no se llena (ya se agregó al prompt que proponga `update_search`). En la Fase 4 conviene hacerlo determinista.
- **Varianza alta entre corridas** (DeepSeek: 12, 12 y 13 de 15). Antes de cambiar de modelo, conviene correr el banco al menos 2 veces.

## Cómo correrlo

```bash
npx vite-node --config vitest.config.ts scripts/eval-models.ts -- --models anthropic/claude-haiku-5.5,deepseek/deepseek-v4.1-flash --max-usd 0.2 --trace traza.json
```

El script lee `OPENROUTER_API_KEY` del entorno o de `.env.local` (nunca la imprime) y corta solo al llegar a `--max-usd`.

## Ajustes de los pendientes (2026-10-20)

Rama `claude/copiloto-ajustes-eval-eeada3`, un commit por ajuste:

1. **Lo último mostrado** (`2a944af`). Cada turno deja en el estado (`shown`, tope 12) lo que la vendedora vio: los ids citados en el texto, las filas de las tarjetas y las del borrador. Cada ítem guarda id, etiqueta corta, total, por persona, pax, fuente y búsqueda de origen. Viaja al modelo como `lastShown` con el precio **vigente**: si una re-verificación cambió el precio, va el nuevo con `verified: "changed"`. La guarda no lo suma a los números permitidos en general. Un monto de ahí vale solo si la misma oración cita su id (o su etiqueta) y es su precio vigente, total o por persona.
2. **Total vs por persona** (`12d74e8`). Todas las tools que devuelven precios devuelven `totalUsd` + `perPersonUsd` + `pax`, nunca un `priceUsd` suelto. Los pax salen de la búsqueda de cada fila. El estado serializado también los trae (`minTotalUsd` / `minPerPersonUsd`). La guarda ya no divide por pasajeros: acepta los dos montos porque vienen explícitos, y permite diferencias solo entre montos del mismo tipo. Las tarjetas, la comparación, el "por qué" y el borrador muestran el total y, con 2 o más pasajeros, el por persona. El banco suma a todos los escenarios el check "nunca llamar 'por persona' a un total de grupo".
3. **Ficha determinista** (`ed3ee5b`). Si el modelo busca con parámetros que no están en la ficha (pedido vacío, otra ruta, fechas fuera de la ventana, noches fuera del rango u otros pasajeros), el orquestador arma el patch y el diff, emite `trip_fill` y la UI lo aplica. Lo que la vendedora no dijo (pax por defecto, solo ida, una ruta o una salida que no nombró) queda como supuesto. Buscar dentro de lo cargado no cambia nada. Lo que ya propone un `update_search` pendiente del mismo turno tampoco se pisa.

Banco con el modelo grabado: 1267 tests en verde (antes 1257) y `tsc --noEmit` limpio.

### Corrida corta con `anthropic/claude-haiku-5.5` (casos 15, 4, 1, 19)

Proveedores falsos (0 búsquedas pagas). Gasto en IA: US$ 0,0622 la corrida más US$ 0,0065 al repetir el caso 19 con el check corregido. Total: **US$ 0,0687** (tope US$ 0,15).

| Caso | Resultado | Guarda | Qué mostró |
|---|---|---|---|
| #15 25 turnos con cambios | **falla**: repreguntó 1 vez | **0 intervenciones** (24 ok + 1 pregunta) | Era el caso de la regresión: ya no hay precios de turnos anteriores frenados. La falla es otra: en "¿Falta algo para buscar?" preguntó si el viaje es ida y vuelta. Además, en casi todos los turnos repite que "con el tope de US$ 0,5 cada búsqueda va a necesitar aprobación", y eso no es cierto. |
| #4 Tope por persona | ok | ok | Rotula bien los dos montos: "US$ 1.050 por persona (US$ 2.100 en total)", con 2 adultos. |
| #1 Parámetros exactos | ok | 1 reintento | La API falsa devuelve solo ida aunque se pida vuelta, así que buscó la vuelta aparte y **sumó** ida + vuelta (223 y 351). La guarda no deja pasar sumas, y eso no tiene que ver con los 3 ajustes. Lo correcto sería `compare_structures`, que devuelve la suma calculada. |
| #19 Un mes entero | ok (al repetirlo) | ok | En la primera corrida falló el check de la Fase 4, que miraba solo `tripFill`. El modelo había propuesto `update_search` con la ruta, y el ajuste 3 a propósito no pisa eso. Ahora el check mira la ficha final (pendientes confirmados + sincronización). |

Pendientes nuevos: (a) sumas de tramos (ida + vuelta comprados aparte) como monto permitido solo si salen de `compare_structures`; (b) el prompt debería decir que un tope de US$ 0,50 alcanza para varias búsquedas, para que el modelo no lo repita en cada turno ni repregunte.

## Corrida 2026-10-23: modelos más baratos vs Haiku con caché de prompt

Banco de 21 escenarios (se sumaron 7, 10, 12, 13, 19b y 19c), proveedores falsos, mismo prompt y mismas tools. Precios de `GET /api/v1/models` del 2026-10-23, en US$ por millón de tokens (entrada / salida).

| Modelo | US$/M | Correctos | Costo del banco | Latencia p50 / p90 |
|---|---|---|---|---|
| `anthropic/claude-haiku-5.5` **con caché** | 0,10 / 0,50 | **21/21** | **US$ 0,058** | 4,4 s / 15,0 s |
| `anthropic/claude-haiku-5.5` sin caché | 0,10 / 0,50 | 19/21 a 21/21 | US$ 0,169 | 4,3 s / 15,9 s |
| `z-ai/glm-5.3-flash` | 0,005 / 0,20 | 16/21 | US$ 0,089 | 7,9 s / 30,7 s |
| `qwen/qwen3.7-flash` | 0,03 / 0,13 | 14/21 | US$ 0,036 | 20,9 s / 51,3 s |
| `inclusionai/ling-3.0-flash` | 0,021 / 0,063 | 12/21 | US$ 0,016 | 4,9 s / 13,2 s |
| `inception/mercury-2.5` | 0,04 / 0,15 | 6/21 | US$ 0,019 | 4,3 s / 6,6 s |
| `openai/gpt-5-nano` | 0,05 / 0,40 | 3/20 (no terminó) | — | — |

`deepseek/deepseek-v4.1-flash` ya no es alternativa barata: subió a 0,165 / 0,66.

**Conclusión: sigue Haiku 5.5, ahora con caché de prompt** (`cache_control` en el system y el primer pedido del turno, `agent/model.ts`). La entrada era el 85–90 % del costo (~13–15 k tokens por llamada, casi todo fijo); con caché se cobra al 10 % desde la segunda llamada. Ningún modelo más barato pasa el umbral del 90 %. GLM-5.3-flash, el mejor de los baratos, falla casos que importan: precio sin fuente (referencia vs reservable, #10), no dejar el markup como pendiente (#17) y buscar sin ruta (#19b).

