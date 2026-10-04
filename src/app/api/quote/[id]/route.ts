/**
 * /api/quote/[id] — una cotización guardada puntual (Fase 0).
 *
 *   - GET    /api/quote/:id  → recupera la cotización completa (con su QuoteSession).
 *   - DELETE /api/quote/:id  → la borra.
 *
 * En Next 15 los `params` de un route handler llegan como Promise.
 */

import { NextResponse } from "next/server";
import { fsQuoteStore } from "@/lib/quote/store";
import { withRequest } from "@/lib/requestContext";

const ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;

function isValidId(id: unknown): id is string {
  return typeof id === "string" && ID_PATTERN.test(id);
}

export const GET = withRequest<{ params: Promise<{ id: string }> }>("quote/[id]", async (_req, _rc, ctx) => {
  const { id } = await ctx.params;
  if (!isValidId(id)) {
    return NextResponse.json(
      { error: { code: "invalid_id", message: "ID de cotización inválido." } },
      { status: 400 },
    );
  }
  const quote = await fsQuoteStore.get(id);
  if (!quote) {
    return NextResponse.json(
      { error: { code: "not_found", message: "No se encontró la cotización." } },
      { status: 404 },
    );
  }
  return NextResponse.json({ quote });
});

export const DELETE = withRequest<{ params: Promise<{ id: string }> }>("quote/[id]", async (_req, _rc, ctx) => {
  const { id } = await ctx.params;
  if (!isValidId(id)) {
    return NextResponse.json(
      { error: { code: "invalid_id", message: "ID de cotización inválido." } },
      { status: 400 },
    );
  }
  const ok = await fsQuoteStore.delete(id);
  if (!ok) {
    return NextResponse.json(
      { error: { code: "not_found", message: "No se encontró la cotización a borrar." } },
      { status: 404 },
    );
  }
  return NextResponse.json({ ok: true });
});
