/**
 * /api/quote — cotizaciones guardadas (Fase 0, single-user local).
 *
 *   - POST  /api/quote      → guarda (o actualiza si viene `id`) y devuelve la cotización.
 *   - GET   /api/quote      → lista resúmenes (más recientes primero).
 *
 * El GET/DELETE/GET-by-id de una cotización puntual viven en `[id]/route.ts`.
 * Persistencia: `fsQuoteStore` (archivo JSON en `.quotes/`, gitignoreado).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { fsQuoteStore } from "@/lib/quote/store";
import { withRequest } from "@/lib/requestContext";

/**
 * Validación del body. La `session` es un objeto de dominio complejo (FlightResult /
 * HotelRate anidados); se valida su ESTRUCTURA de primer nivel y lo profundo pasa
 * como `passthrough`. Acepta v2 (actual) y v1 (cotizaciones previas al 2026-09-13);
 * el store normaliza todo a v2 con `migrateSession`.
 */
const sessionV2Schema = z
  .object({
    schemaVersion: z.literal(2),
    intent: z.object({}).passthrough(),
    options: z
      .array(
        z
          .object({
            id: z.string(),
            label: z.string(),
            items: z.array(z.object({ id: z.string(), kind: z.string(), netUsd: z.number() }).passthrough()),
            markupPercent: z.number(),
          })
          .passthrough(),
      )
      .min(1),
    activeOptionId: z.string(),
    currency: z.literal("USD"),
  })
  .passthrough();

const sessionV1Schema = z
  .object({
    intent: z.object({}).passthrough(),
    selection: z.object({
      flight: z.unknown().nullable(),
      hotel: z.unknown().nullable(),
      package: z.unknown().nullable(),
    }),
    hotelSearch: z.unknown().nullable(),
    commercial: z.object({
      markupPercent: z.number(),
      currency: z.literal("USD"),
    }),
  })
  .passthrough();

const sessionSchema = z.union([sessionV2Schema, sessionV1Schema]);

const saveSchema = z.object({
  id: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,80}$/, "id inválido")
    .optional(),
  label: z.string().max(120).optional(),
  session: sessionSchema,
});

export const POST = withRequest("quote", async (req) => {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { error: { code: "bad_request", message: "El cuerpo del pedido no es JSON válido." } },
      { status: 400 },
    );
  }

  const parsed = saveSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "validation_error",
          message: "Cotización inválida para guardar.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }

  try {
    // La sesión se validó en su forma; el store la normaliza a v2 (migrateSession).
    const saved = await fsQuoteStore.save({
      id: parsed.data.id,
      label: parsed.data.label,
      session: parsed.data.session,
    });
    return NextResponse.json({ quote: saved });
  } catch (err) {
    return NextResponse.json(
      {
        error: {
          code: "save_failed",
          message: err instanceof Error ? err.message : "No se pudo guardar la cotización.",
        },
      },
      { status: 500 },
    );
  }
});

export const GET = withRequest("quote", async () => {
  try {
    const quotes = await fsQuoteStore.list();
    return NextResponse.json({ quotes });
  } catch {
    return NextResponse.json({ quotes: [] });
  }
});
