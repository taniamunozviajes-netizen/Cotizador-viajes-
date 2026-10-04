/**
 * POST /api/flights/booking-link — resuelve el link de reserva de un itinerario.
 * Solo los proveedores RESERVABLES (Ignav) resuelven links; las fuentes de
 * referencia (itamx/Apify) no tienen y devuelven [].
 *
 * Ignav no devuelve el booking_url en la búsqueda; se pide aparte con el ignavId.
 * Se llama on-demand (cuando el vendedor hace click en "Reservar").
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig } from "@/lib/config";
import { mapIgnavError, toFriendlyError } from "@/lib/errors";
import { flightProviderById } from "@/lib/flights/providers/registry";
import { flightSearchSchema, paramsFromInput } from "@/lib/flights/request";
import { withRequest } from "@/lib/requestContext";

const bodySchema = z.object({
  // Compat: `ignavId` sigue aceptándose; `ref` es el genérico multi-proveedor.
  provider: z.string().min(1).default("ignav"),
  ref: z.string().min(1).optional(),
  ignavId: z.string().min(1).optional(),
  // Contexto de búsqueda del itinerario (para fuentes que re-ejecutan la
  // búsqueda, como gflights). Opcional: Ignav no lo necesita.
  search: flightSearchSchema.optional(),
});

export const POST = withRequest("flights/booking-link", async (req) => {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { error: { code: "bad_request", message: "El cuerpo del pedido no es JSON válido." } },
      { status: 400 },
    );
  }

  const parsed = bodySchema.safeParse(json);
  const ref = parsed.success ? parsed.data.ref ?? parsed.data.ignavId : undefined;
  if (!parsed.success || !ref) {
    return NextResponse.json(
      { error: { code: "validation_error", message: "Falta el identificador del vuelo." } },
      { status: 422 },
    );
  }

  const provider = flightProviderById(parsed.data.provider);
  // Fuente sin links de reserva (referencia): devolvemos lista vacía, no error.
  if (!provider || !provider.getBookingLinks) {
    return NextResponse.json({ options: [] });
  }

  try {
    const ctx = parsed.data.search
      ? paramsFromInput(parsed.data.search, agencyConfig())
      : undefined;
    const options = await provider.getBookingLinks(ref, ctx);
    return NextResponse.json({ options });
  } catch (err) {
    const friendly = toFriendlyError(err, mapIgnavError);
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
});
