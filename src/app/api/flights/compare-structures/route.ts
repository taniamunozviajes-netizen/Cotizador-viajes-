/**
 * POST /api/flights/compare-structures (Fase F6).
 *
 * Compara formas de armar el MISMO viaje: el ida y vuelta contra la combinación
 * de dos one-way. Devuelve precio total, condiciones combinadas (lo peor de cada
 * tramo) y los riesgos de cada forma.
 *
 * No elige por el vendedor: devuelve las dos al lado con el ahorro explícito. Una
 * combinación con un tramo sin verificar sale `sellable: false`.
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { buildComparableStructures } from "@/lib/quote/strategies/oneWayCombo";
import { detectHiddenCity, hiddenCityEnabled } from "@/lib/quote/strategies/hiddenCity";
import type { FlightResult } from "@/lib/flights/types";
import { withRequest } from "@/lib/requestContext";

const offerSchema = z
  .object({
    id: z.string(),
    provider: z.string(),
    price: z.number(),
    currency: z.string(),
    outbound: z.any(),
    inbound: z.any().optional().nullable(),
  })
  .passthrough();

const bodySchema = z.object({
  /** El ida y vuelta de referencia. Sin él no hay contra qué comparar el ahorro. */
  roundTrip: offerSchema.optional().nullable(),
  outbounds: z.array(offerSchema).max(50).default([]),
  inbounds: z.array(offerSchema).max(50).default([]),
  /** Ids de ofertas ya verificadas. Lo que no esté acá no es vendible. */
  verifiedIds: z.array(z.string()).max(200).optional(),
  minSavingUsd: z.number().min(0).optional(),
  /** F8b: destino pedido + solo-idas que lo pasan como escala. Ignorado sin SKIPLAGGING_ENABLED. */
  destination: z.string().regex(/^[A-Za-z]{3}$/).optional(),
  hiddenCandidates: z.array(offerSchema).max(50).default([]),
});

export const POST = withRequest("flights/compare-structures", async (req) => {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { error: { code: "invalid_json", message: "JSON inválido en el cuerpo de la solicitud." } },
      { status: 400 },
    );
  }

  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "validation_error",
          message: "Parámetros de comparación de estructuras inválidos.",
          details: parsed.error.format(),
        },
      },
      { status: 400 },
    );
  }

  try {
    const structures = buildComparableStructures({
      roundTrip: (parsed.data.roundTrip ?? null) as unknown as FlightResult | null,
      outbounds: parsed.data.outbounds as unknown as FlightResult[],
      inbounds: parsed.data.inbounds as unknown as FlightResult[],
      verifiedIds: parsed.data.verifiedIds ? new Set(parsed.data.verifiedIds) : undefined,
      minSavingUsd: parsed.data.minSavingUsd,
    });

    // Hidden-city va aparte: nunca se mezcla con las formas vendibles.
    const d = parsed.data;
    const outbounds = d.outbounds as unknown as FlightResult[];
    const hiddenCity =
      hiddenCityEnabled() && d.destination && d.hiddenCandidates.length
        ? detectHiddenCity({
            destination: d.destination,
            candidates: d.hiddenCandidates as unknown as FlightResult[],
            directUsd: outbounds.length
              ? Math.min(...outbounds.map((o) => o.provenance?.usd.amount ?? o.priceUsd ?? o.price))
              : null,
          })
        : [];

    return NextResponse.json({
      structures,
      hiddenCity,
      // La forma de referencia siempre es la primera: la combinación se lee al lado.
      note:
        structures.length > 1
          ? "La combinación son dos tickets separados. Mostrala siempre junto al ida y vuelta, con sus riesgos a la vista."
          : "No hay combinación que mejore lo suficiente al ida y vuelta.",
    });
  } catch (err) {
    return NextResponse.json(
      {
        error: {
          code: "compare_structures_failed",
          message: err instanceof Error ? err.message : "Error comparando estructuras.",
        },
      },
      { status: 500 },
    );
  }
});
