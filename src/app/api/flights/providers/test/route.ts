/**
 * POST /api/flights/providers/test — smoke test de un proveedor.
 *
 * Dispara una búsqueda fija (EZE→MIA, ida, ~30 días adelante) contra UN proveedor
 * y devuelve latencia + cantidad de resultados. Actualiza las métricas (semáforo)
 * del panel. Pensado para el botón "probar" de cada card de proveedor.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig } from "@/lib/config";
import { flightProviderById } from "@/lib/flights/providers/registry";
import { recordProviderCall } from "@/lib/flights/metrics";
import type { FlightSearchParams } from "@/lib/flights/types";
import { withRequest } from "@/lib/requestContext";

const bodySchema = z.object({ provider: z.string().min(1) });

function testParams(): FlightSearchParams {
  const agency = agencyConfig();
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 30);
  return {
    origin: "EZE",
    destination: "MIA",
    departureDate: d.toISOString().slice(0, 10),
    adults: 1,
    children: 0,
    infantsInSeat: 0,
    infantsOnLap: 0,
    cabinClass: "economy",
    maxStops: null,
    market: agency.defaultMarket,
    currency: agency.defaultCurrency,
  };
}

export const POST = withRequest("flights/providers/test", async (req) => {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { error: { code: "bad_request", message: "El cuerpo no es JSON válido." } },
      { status: 400 },
    );
  }
  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      { error: { code: "validation_error", message: "Falta el proveedor." } },
      { status: 422 },
    );
  }

  const provider = flightProviderById(parsed.data.provider);
  if (!provider) {
    return NextResponse.json(
      { error: { code: "not_found", message: "Proveedor desconocido." } },
      { status: 404 },
    );
  }

  const started = Date.now();
  try {
    const results = await provider.search(testParams());
    const latencyMs = Date.now() - started;
    recordProviderCall(provider.id, results.length > 0 ? "ok" : "empty", latencyMs);
    const sample = results[0];
    return NextResponse.json({
      ok: true,
      provider: provider.id,
      latencyMs,
      count: results.length,
      sample: sample
        ? { price: sample.price, currency: sample.currency, carrier: sample.outbound.carrier }
        : null,
    });
  } catch (err) {
    const latencyMs = Date.now() - started;
    const msg = err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200);
    recordProviderCall(provider.id, "error", latencyMs, msg);
    return NextResponse.json({ ok: false, provider: provider.id, latencyMs, error: msg });
  }
});
