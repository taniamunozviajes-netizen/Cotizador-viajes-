/**
 * GET /api/flights/providers — estado y métricas de los proveedores de vuelos.
 *
 * Alimenta el panel visual de configuración (Fase 4): por cada proveedor
 * habilitado devuelve su metadata (id, label, reservable) y sus métricas en vivo
 * (latencia media, tasa de éxito, último status/error, semáforo, circuito).
 */

import { NextResponse } from "next/server";
import { enabledFlightProviders } from "@/lib/flights/providers/registry";
import { providerMetric } from "@/lib/flights/metrics";
import { withRequest } from "@/lib/requestContext";

export const GET = withRequest("flights/providers", async () => {
  const providers = enabledFlightProviders().map((p) => ({
    id: p.id,
    label: p.label,
    bookable: p.bookable,
    capabilities: p.capabilities,
    resolvesBookingLinks: typeof p.getBookingLinks === "function",
    metrics: providerMetric(p.id),
  }));
  return NextResponse.json({ providers });
});
