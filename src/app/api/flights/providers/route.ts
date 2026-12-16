/**
 * GET /api/flights/providers — estado y métricas de los proveedores de vuelos.
 *
 * Alimenta el panel visual de configuración (Fase 4): por cada proveedor
 * habilitado devuelve su metadata (id, label, reservable) y sus métricas en vivo
 * (latencia media, tasa de éxito, último status/error, semáforo, circuito).
 * Para las fuentes que corren en un sidecar local (ITA Matrix, Google Flights)
 * suma `sidecar: "up" | "down"`: apagado se avisa antes de buscar.
 */

import { NextResponse } from "next/server";
import { enabledFlightProviders } from "@/lib/flights/providers/registry";
import { providerMetric } from "@/lib/flights/metrics";
import { sidecarState } from "@/lib/flights/sidecarHealth";
import { withRequest } from "@/lib/requestContext";
import { gflightsConfig, ignavConfig, itamxConfig, kiwiConfig, liteApiConfig, liteApiFlightsConfig, olaConfig, searchApiConfig, travelpayoutsConfig } from "@/lib/config";
import { agentModelId } from "@/lib/copilot/agent/model";

export const GET = withRequest("flights/providers", async () => {
  const enabled = enabledFlightProviders();
  const sidecars = await Promise.all(enabled.map((p) => sidecarState(p.id)));
  const providers = enabled.map((p, i) => {
    const metrics = providerMetric(p.id);
    const cost = p.capabilities.costPerCallUsd;
    return {
      id: p.id,
      label: p.label,
      bookable: p.bookable,
      capabilities: p.capabilities,
      resolvesBookingLinks: typeof p.getBookingLinks === "function",
      metrics,
      sidecar: sidecars[i],
      // Gasto estimado desde que arrancó el server: requests reales × costo declarado.
      // null = la fuente no declara costo (no se inventa).
      estimatedSpendUsd: cost == null ? null : Math.round(metrics.realCalls * cost * 1000) / 1000,
    };
  });
  // Qué corre en modo de prueba (sin red ni gasto): para comprobarlo antes de probar
  // en local. Solo banderas, ninguna clave.
  const mocks = {
    ignav: ignavConfig().useMock,
    liteapi: liteApiConfig().useMock,
    liteapiFlights: liteApiFlightsConfig().useMock,
    ola: olaConfig().useMock,
    searchapi: searchApiConfig().useMock,
    itamx: itamxConfig().useMock,
    gflights: gflightsConfig().useMock,
    travelpayouts: travelpayoutsConfig().useMock,
    kiwi: kiwiConfig().useMock,
    copilotModel: agentModelId(),
  };
  return NextResponse.json({ providers, mocks });
});
