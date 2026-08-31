/**
 * Resolución de los defaults de scoring desde la configuración (Fase F1).
 *
 * Une la config (panel/env) con los defaults del motor y devuelve el perfil base
 * de la agencia + el cap premium. Un futuro parseo-IA del brief produce un perfil
 * por búsqueda que pisa esto; el cálculo del score sigue siendo determinista.
 */

import { scoringConfig } from "@/lib/config";
import { DEFAULT_PREMIUM_UPLIFT, resolveWeights } from "./weights";
import type { PreferenceProfile } from "./types";

/** Perfil base (pesos de agencia) + cap premium efectivo. */
export function resolveScoreDefaults(): {
  profile: PreferenceProfile;
  premiumUplift: number;
} {
  const c = scoringConfig();
  return {
    profile: { weights: resolveWeights(c.weights) },
    premiumUplift: c.premiumUplift ?? DEFAULT_PREMIUM_UPLIFT,
  };
}
