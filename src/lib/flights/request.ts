/**
 * Validación y armado de los parámetros de búsqueda de vuelos, compartido por
 * los routes /api/flights, /api/flights/cheapest y /api/flights/calendar.
 */

import { z } from "zod";
import type { agencyConfig } from "@/lib/config";
import type { CabinClass, FlightSearchParams } from "./types";
import type { MultiSearchParams } from "./multiSearch";
import { shiftDate } from "./cheapest";
import { todayInAgencyTz } from "@/lib/dates";

const iata = z.string().trim().min(3).max(4).toUpperCase();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida (YYYY-MM-DD)");

/**
 * Acepta uno o varios aeropuertos: string ("EZE, AEP"), array (["EZE","AEP"]) o
 * un solo código. Devuelve un array de IATA en mayúscula (1 a 4 aeropuertos).
 */
const iataList = z
  .preprocess(
    (v) => {
      if (Array.isArray(v)) return v;
      if (typeof v === "string") return v.split(",");
      return v;
    },
    z.array(z.string().trim().min(3).max(4).toUpperCase()),
  )
  .transform((arr) => {
    const seen = new Set<string>();
    return arr
      .map((c) => c.toUpperCase())
      .filter((c) => c && !seen.has(c) && (seen.add(c), true));
  })
  .refine((arr) => arr.length >= 1 && arr.length <= 4, {
    message: "Ingresá entre 1 y 4 aeropuertos.",
  });

export interface DateCheckOptions {
  /** "Hoy" (YYYY-MM-DD). Default: hoy en la zona de la agencia. Inyectable en tests. */
  today?: string;
  /**
   * Días de ventana HACIA ADELANTE que cubre el pedido desde su fecha de inicio
   * (grilla de mes, calendario). El inicio puede haber pasado mientras la ventana
   * llegue a hoy: "octubre" pedido el 4-oct sigue siendo válido.
   */
  windowDays?: (data: DateCheckInput) => number | undefined;
}

export interface DateCheckInput {
  departureDate: string;
  returnDate?: string;
  startDate?: string;
  [k: string]: unknown;
}

export interface DateIssue {
  path: "departureDate" | "returnDate";
  message: string;
}

/** dd/mm/aaaa para mensajes. */
function pretty(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

/**
 * Coherencia de fechas de un pedido de vuelos: la ida no puede haber pasado y
 * la vuelta no puede ser anterior a la ida. Puro (recibe "hoy").
 */
export function dateRangeIssues(
  data: DateCheckInput,
  today: string,
  windowDays?: number,
): DateIssue[] {
  const issues: DateIssue[] = [];
  const start = data.startDate ?? data.departureDate;
  const lastUsable = windowDays && windowDays > 1 ? shiftDate(start, windowDays - 1) : start;
  if (lastUsable < today) {
    issues.push({
      path: "departureDate",
      message: `La fecha de salida (${pretty(start)}) ya pasó. Hoy es ${pretty(today)}.`,
    });
  }
  if (data.returnDate && data.returnDate < data.departureDate) {
    issues.push({
      path: "returnDate",
      message: `La vuelta (${pretty(data.returnDate)}) no puede ser anterior a la ida (${pretty(data.departureDate)}).`,
    });
  }
  return issues;
}

/**
 * Agrega la validación de fechas a un schema de pedido de vuelos. Va al FINAL
 * (después de los .extend() de cada ruta): un schema refinado ya no se extiende.
 */
export function withDateChecks<S extends z.ZodTypeAny>(
  schema: S,
  options: DateCheckOptions = {},
): z.ZodEffects<S, z.output<S>, z.input<S>> {
  return schema.superRefine((data, ctx) => {
    const d = data as DateCheckInput;
    const today = options.today ?? todayInAgencyTz();
    for (const issue of dateRangeIssues(d, today, options.windowDays?.(d))) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [issue.path],
        message: issue.message,
        params: { kind: "date_range" },
      });
    }
  });
}

/** Mensaje de la primera falla de fechas de un error de Zod, o null si no hubo. */
export function dateIssueMessage(error: z.ZodError): string | null {
  const issue = error.issues.find(
    (i) =>
      i.code === z.ZodIssueCode.custom &&
      (i.params as { kind?: string } | undefined)?.kind === "date_range",
  );
  return issue?.message ?? null;
}

/** Campos base de búsqueda de vuelos (sin rango/calendario). */
export const flightSearchSchema = z.object({
  origin: iata,
  destination: iata,
  departureDate: isoDate,
  returnDate: isoDate.optional(),
  adults: z.number().int().min(1).max(9).default(1),
  children: z.number().int().min(0).max(9).default(0),
  infantsInSeat: z.number().int().min(0).max(9).default(0),
  infantsOnLap: z.number().int().min(0).max(9).default(0),
  cabinClass: z
    .enum(["economy", "premium_economy", "business", "first"])
    .default("economy"),
  maxStops: z.number().int().min(0).max(2).nullable().optional(),
  maxPrice: z.number().min(0).nullable().optional(),
  allowSelfTransfer: z.boolean().optional(),
  currency: z.string().optional(),
  market: z.string().optional(),
});

export type FlightSearchInput = z.infer<typeof flightSearchSchema>;

const MARKET_DEFAULT_CURRENCY: Record<string, string> = {
  AR: "ARS",
  ES: "EUR",
  FR: "EUR",
  IT: "EUR",
  DE: "EUR",
  PT: "EUR",
  NL: "EUR",
  GB: "GBP",
  BR: "BRL",
  CL: "CLP",
  MX: "MXN",
  CO: "COP",
  UY: "UYU",
  PE: "PEN",
  US: "USD",
};

/** Moneda esperada por defecto para un mercado (cuando el provider acopla mercado y moneda). */
export function marketCurrency(market?: string | null): string {
  if (!market) return "USD";
  return MARKET_DEFAULT_CURRENCY[market.trim().toUpperCase()] ?? "USD";
}

/** Convierte el input validado en FlightSearchParams, aplicando defaults de agencia y validando coherencia. */
export function paramsFromInput(
  input: FlightSearchInput,
  agency: ReturnType<typeof agencyConfig>,
  options?: { separatesCurrencyFromMarket?: boolean },
): FlightSearchParams {
  const market = input.market ?? agency.defaultMarket;
  let currency = input.currency ?? agency.defaultCurrency;

  if (options?.separatesCurrencyFromMarket === false) {
    const derived = marketCurrency(market);
    if (input.currency && input.currency.toUpperCase() !== derived) {
      currency = derived;
    }
  }

  return {
    origin: input.origin,
    destination: input.destination,
    departureDate: input.departureDate,
    returnDate: input.returnDate,
    adults: input.adults,
    children: input.children,
    infantsInSeat: input.infantsInSeat,
    infantsOnLap: input.infantsOnLap,
    cabinClass: input.cabinClass as CabinClass,
    maxStops: input.maxStops ?? null,
    maxPrice: input.maxPrice ?? null,
    allowSelfTransfer: input.allowSelfTransfer,
    market,
    currency,
  };
}

/**
 * Schema de la búsqueda COMBINADA (multi-aeropuerto + flexibilidad de días en
 * ida y vuelta). Reutiliza los campos avanzados de flightSearchSchema.
 */
export const multiFlightSearchSchema = flightSearchSchema
  .omit({ origin: true, destination: true })
  .extend({
    origins: iataList,
    destinations: iataList,
    flexOutDays: z.number().int().min(0).max(3).default(0),
    flexReturnDays: z.number().int().min(0).max(3).default(0),
    /** Solo ida con ventana: una búsqueda por cada fecha (tope = combinaciones). */
    departureDates: z.array(isoDate).min(1).max(60).optional(),
    /**
     * Proveedores a consultar (ids). Opcional: si se omite, se usa la config
     * del server (FLIGHTS_PROVIDERS). Ver flightProviderById.
     */
    providers: z.array(z.string().trim().min(1)).optional(),
  });

export type MultiFlightSearchInput = z.infer<typeof multiFlightSearchSchema>;

/** Convierte el input validado en MultiSearchParams, con defaults de agencia. */
export function multiParamsFromInput(
  input: MultiFlightSearchInput,
  agency: ReturnType<typeof agencyConfig>,
): MultiSearchParams {
  return {
    origins: input.origins,
    destinations: input.destinations,
    departureDate: input.departureDate,
    returnDate: input.returnDate,
    // Una ventana de fechas es solo ida (con vuelta, cada fecha sería otra estadía).
    departureDates: input.returnDate ? undefined : input.departureDates,
    flexOutDays: input.flexOutDays,
    flexReturnDays: input.flexReturnDays,
    adults: input.adults,
    children: input.children,
    infantsInSeat: input.infantsInSeat,
    infantsOnLap: input.infantsOnLap,
    cabinClass: input.cabinClass as CabinClass,
    maxStops: input.maxStops ?? null,
    maxPrice: input.maxPrice ?? null,
    allowSelfTransfer: input.allowSelfTransfer,
    market: input.market ?? agency.defaultMarket,
    currency: input.currency ?? agency.defaultCurrency,
  };
}

/** Clave de cache determinista para una búsqueda concreta. */
export function flightCacheKey(p: FlightSearchParams): string {
  return [
    "flights",
    p.origin,
    p.destination,
    p.departureDate,
    p.returnDate ?? "ow",
    `a${p.adults}c${p.children}is${p.infantsInSeat}il${p.infantsOnLap}`,
    p.cabinClass,
    `ms${p.maxStops ?? "x"}`,
    `mp${p.maxPrice ?? "x"}`,
    `st${p.allowSelfTransfer ? 1 : 0}`,
    p.market,
    p.currency,
  ].join("|");
}
