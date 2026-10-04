/**
 * POST /api/flights — búsqueda de vuelos combinada y multi-proveedor:
 *  - varios aeropuertos de ida y de vuelta,
 *  - flexibilidad de días independiente en ida y vuelta,
 *  - más parámetros avanzados (pasajeros por tipo, cabina, escalas, precio máx),
 *  - fuentes de precio de REFERENCIA (itamx / Apify = Google Flights) además de
 *    Ignav (la única reservable).
 *
 * Hace fan-out en paralelo sobre todas las combinaciones y fusiona los
 * resultados. Cada combinación/proveedor usa cache TTL para no repetir requests.
 *
 * Control de costo/latencia: las fuentes de referencia SOLO se consultan cuando
 * hay pocas combinaciones (búsqueda simple). En un fan-out grande (muchos
 * aeropuertos/fechas) se usa únicamente Ignav.
 */

import { NextResponse } from "next/server";
import { agencyConfig, flightsProviders } from "@/lib/config";
import { mapIgnavError, toFriendlyError } from "@/lib/errors";
import { aggregateSearcher } from "@/lib/flights/aggregate";
import { buildEnvelope } from "@/lib/flights/envelope";
import {
  enabledFlightProviders,
  flightProviderById,
} from "@/lib/flights/providers/registry";
import type { FlightProvider } from "@/lib/flights/types";
import { buildSearchCombos, runMultiSearch } from "@/lib/flights/multiSearch";
import {
  dateIssueMessage,
  multiFlightSearchSchema,
  withDateChecks,
  multiParamsFromInput,
} from "@/lib/flights/request";
import { withRequest } from "@/lib/requestContext";

/**
 * Máximo de combinaciones para las que se consultan también las fuentes de
 * referencia. Por encima de esto, solo Ignav (evita costo/latencia del scraping).
 */
const REFERENCE_COMBO_CAP = 4;

export const POST = withRequest("flights", async (req, rc) => {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { error: { code: "bad_request", message: "El cuerpo del pedido no es JSON válido." } },
      { status: 400 },
    );
  }

  const parsed = withDateChecks(multiFlightSearchSchema).safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "validation_error",
          message:
            dateIssueMessage(parsed.error) ??
            "Datos de búsqueda inválidos. Revisá aeropuertos y fechas.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  const agency = agencyConfig();
  const params = multiParamsFromInput(parsed.data, agency);

  // Proveedores solicitados (UI) o, si no vienen, la config del server. Se
  // respeta EXACTAMENTE lo pedido: así la UI puede pedir solo Ignav (rápido) o
  // solo las fuentes de referencia (lentas) en llamadas separadas, sin que una
  // bloquee a la otra. Se ignoran ids desconocidos.
  const requestedIds =
    parsed.data.providers && parsed.data.providers.length
      ? parsed.data.providers
      : flightsProviders();
  const idSet = new Set(requestedIds.map((s) => s.toLowerCase()));
  let allProviders = [...idSet]
    .map((id) => flightProviderById(id))
    .filter((p): p is FlightProvider => Boolean(p));
  if (allProviders.length === 0) allProviders = enabledFlightProviders();

  // Cuántas combinaciones se van a disparar: decide si incluir fuentes de referencia.
  const { planned } = buildSearchCombos(params);
  const isExplicitRequest = Boolean(parsed.data.providers && parsed.data.providers.length);
  const onlyReferenceRequested = allProviders.every((p) => !p.bookable);

  // Si la UI pidió explícitamente solo fuentes de referencia, se respetan siempre.
  // Si fue una búsqueda general automática con muchas combinaciones, se filtran a reservables.
  let providers = allProviders;
  let effectiveCap = undefined;
  if (!isExplicitRequest && planned > REFERENCE_COMBO_CAP) {
    providers = allProviders.filter((p) => p.bookable);
  } else if (isExplicitRequest && onlyReferenceRequested && planned > REFERENCE_COMBO_CAP) {
    // Si la UI pidió fuentes de referencia pero hay muchas fechas/aeropuertos,
    // acotamos a la combinación principal para no saturar scrapers ni bloquear la UI.
    effectiveCap = 1;
  }

  try {
    const client = aggregateSearcher(providers, {
      bookableTtlMs: agency.cacheTtlMs,
      // Referencia: TTL más largo (dato de mercado, y en Apify se paga por request).
      referenceTtlMs: agency.cacheTtlMs * 3,
    });
    const result = await runMultiSearch(client, params, effectiveCap, {
      signal: rc.signal,
      requestId: rc.requestId,
    });
    const envelope = buildEnvelope("search", providers.map((p) => p.id));
    return NextResponse.json({ ...result, envelope });
  } catch (err) {
    const friendly = toFriendlyError(err, mapIgnavError);
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
});
