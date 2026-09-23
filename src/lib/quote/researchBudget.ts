/**
 * ResearchBudget — guarda de ingeniería del research (Fase 1).
 *
 * El costo NO es el driver, pero el research masivo necesita un tope DURO para no
 * dispararse (cada movida en modo mes = varias llamadas a un proveedor reservable
 * pago + un sweep nativo lento). El tope se mide donde está el radio de explosión
 * real: LLAMADAS por proveedor y TIEMPO de reloj, no "cantidad de movidas".
 *
 * Antes de correr una movida, el orquestador pregunta `canAfford(provider, n)`; si
 * no entra, la movida NO se dispara y el research devuelve lo acumulado (nunca
 * cuelga). PURO respecto del tiempo: el reloj entra por parámetro (testeable).
 */

/** Límites del research. Un proveedor ausente en `maxCallsByProvider` = sin tope. */
export interface ResearchBudgetLimits {
  /** Tope de llamadas por proveedor (ej. `{ ignav: 40 }`). Ausente = ilimitado. */
  maxCallsByProvider: Record<string, number>;
  /** Tope de tiempo de reloj (ms). Alcanzado ⇒ `expired()` corta el loop. */
  maxWallClockMs: number;
  /** Tope de destinos a explorar (acota la amplitud de Fase 1). */
  maxDestinations: number;
  /** Tope máximo de gasto en USD (ej. 1.0). */
  maxSpendUsd?: number;
  /** Costo por llamada en USD por proveedor (default ignav: 0.002). */
  costPerCallUsd?: Record<string, number>;
}

/**
 * Presupuesto por defecto de Fase 1: conservador para que la ruta síncrona termine
 * dentro del timeout HTTP. Se relaja en Fase 2 cuando haya streaming.
 */
export const DEFAULT_RESEARCH_BUDGET: ResearchBudgetLimits = {
  maxCallsByProvider: { ignav: 40 },
  maxWallClockMs: 25_000,
  maxDestinations: 3,
  maxSpendUsd: 1.0,
  costPerCallUsd: { ignav: 0.002, apify: 0.001 },
};

/** Foto del gasto (para la traza / respuesta de la ruta). */
export interface BudgetSnapshot {
  callsByProvider: Record<string, number>;
  elapsedMs: number;
  expired: boolean;
  spendUsd: number;
}

/**
 * Contador mutable de gasto contra unos límites. Se instancia una vez por research.
 * El reloj se inyecta (default `Date.now`) para que los tests controlen el tiempo.
 */
export class ResearchBudget {
  private readonly spent: Record<string, number> = {};
  private readonly startedAt: number;

  constructor(
    private readonly limits: ResearchBudgetLimits,
    private readonly now: () => number = Date.now,
  ) {
    this.startedAt = now();
  }

  /** Cuántos destinos permite explorar el presupuesto. */
  destinationsAllowed(): number {
    return Math.max(0, this.limits.maxDestinations);
  }

  /** true si ya pasó el tope de tiempo de reloj (corta el loop entre movidas). */
  expired(): boolean {
    return this.now() - this.startedAt >= this.limits.maxWallClockMs;
  }

  /** Tiempo de reloj restante (ms), nunca negativo. Acota la cota por movida. */
  timeLeftMs(): number {
    return Math.max(0, this.limits.maxWallClockMs - (this.now() - this.startedAt));
  }

  /** Fracción [0..1] de llamadas que quedan de un proveedor (1 si no tiene tope). */
  callsLeftFrac(provider: string): number {
    const max = this.limits.maxCallsByProvider[provider];
    if (max === undefined || max <= 0) return 1;
    return Math.max(0, (max - this.spentOf(provider)) / max);
  }

  /** Fracción [0..1] de tiempo de reloj restante. */
  timeLeftFrac(): number {
    if (this.limits.maxWallClockMs <= 0) return 1;
    return this.timeLeftMs() / this.limits.maxWallClockMs;
  }

  /** Llamadas ya gastadas de un proveedor. */
  spentOf(provider: string): number {
    return this.spent[provider] ?? 0;
  }

  /** Gasto total acumulado en USD. */
  totalSpendUsd(): number {
    let total = 0;
    for (const [p, calls] of Object.entries(this.spent)) {
      const rate = this.limits.costPerCallUsd?.[p] ?? 0.002;
      total += calls * rate;
    }
    return Number(total.toFixed(4));
  }

  /**
   * ¿Entran `calls` llamadas más de `provider` sin pasar el tope? Un proveedor sin
   * tope declarado se considera ilimitado (siempre entra). El tiempo o gasto agotado
   * bloquea cualquier gasto.
   */
  canAfford(provider: string, calls: number): boolean {
    if (this.expired()) return false;
    const max = this.limits.maxCallsByProvider[provider];
    if (max !== undefined && this.spentOf(provider) + calls > max) {
      return false;
    }
    if (this.limits.maxSpendUsd !== undefined) {
      const callCost = (this.limits.costPerCallUsd?.[provider] ?? 0.002) * calls;
      if (this.totalSpendUsd() + callCost > this.limits.maxSpendUsd) {
        return false;
      }
    }
    return true;
  }

  /** Registra el gasto de `calls` llamadas de `provider`. */
  spend(provider: string, calls: number): void {
    this.spent[provider] = this.spentOf(provider) + calls;
  }

  /** Foto del gasto para la traza / respuesta. */
  snapshot(): BudgetSnapshot {
    return {
      callsByProvider: { ...this.spent },
      elapsedMs: this.now() - this.startedAt,
      expired: this.expired(),
      spendUsd: this.totalSpendUsd(),
    };
  }
}
