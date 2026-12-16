/**
 * GET/PUT /api/settings — configuración editable del panel (/configuracion).
 *
 * GET  → config efectiva (override del panel aplicado sobre el .env) + qué campos
 *        están overrideados.
 * PUT  → guarda un patch de overrides (whitelisted). Devuelve la config efectiva.
 *
 * Los cambios impactan de inmediato (config.ts relee el override en cada request).
 */

import { NextResponse } from "next/server";
import { z } from "zod";
import { agencyConfig, copilotConfig, EXPLORATION_SOURCE_IDS, explorationSources, flightsProviders, hotelsProviders, itamxConfig, olaConfig } from "@/lib/config";
import { getSettings, saveSettings } from "@/lib/settings";
import { withRequest } from "@/lib/requestContext";

function effective() {
  const agency = agencyConfig();
  return {
    flightsProviders: flightsProviders(),
    hotelsProviders: hotelsProviders(),
    olaMarkupFixedUsd: olaConfig().markupFixedUsd,
    markupDefaultPercent: agency.defaultMarkupPercent,
    flightMarkupPercent: agency.defaultFlightMarkupPercent,
    defaultMarket: agency.defaultMarket,
    defaultCurrency: agency.defaultCurrency,
    cacheTtlMinutes: Math.round(agency.cacheTtlMs / 60000),
    itamxSalesCity: itamxConfig().salesCity,
    explorationSources: explorationSources(),
    copilotBudgetUsd: copilotConfig().budgetUsd,
    copilotSavingsUsd: copilotConfig().savingsThresholdUsd,
    copilotPriceTtlHours: copilotConfig().priceTtlHours,
  };
}

export const GET = withRequest("settings", async () => {
  return NextResponse.json({ effective: effective(), overrides: getSettings() });
});

const patchSchema = z.object({
  flightsProviders: z.array(z.string().trim().min(1)).optional(),
  hotelsProviders: z.array(z.string().trim().min(1)).optional(),
  olaMarkupFixedUsd: z.number().min(0).max(5000).optional(),
  markupDefaultPercent: z.number().min(0).max(100).optional(),
  flightMarkupPercent: z.number().min(0).max(100).optional(),
  defaultMarket: z.string().trim().max(4).optional(),
  defaultCurrency: z.string().trim().max(4).optional(),
  cacheTtlMinutes: z.number().int().min(0).max(240).optional(),
  itamxSalesCity: z.string().trim().max(4).optional(),
  explorationSources: z.array(z.enum(EXPLORATION_SOURCE_IDS)).max(EXPLORATION_SOURCE_IDS.length).optional(),
  copilotBudgetUsd: z.number().min(0).max(5).optional(),
  copilotSavingsUsd: z.number().min(0).max(5000).optional(),
  copilotPriceTtlHours: z.number().min(0).max(240).optional(),
});

export const PUT = withRequest("settings", async (req) => {
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json(
      { error: { code: "bad_request", message: "El cuerpo no es JSON válido." } },
      { status: 400 },
    );
  }
  const parsed = patchSchema.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: {
          code: "validation_error",
          message: "Configuración inválida.",
          details: parsed.error.flatten().fieldErrors,
        },
      },
      { status: 422 },
    );
  }
  saveSettings(parsed.data);
  return NextResponse.json({ effective: effective(), overrides: getSettings() });
});
