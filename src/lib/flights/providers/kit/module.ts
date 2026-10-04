/**
 * Contrato `ProviderModule`: un proveedor declara QUÉ operaciones sabe hacer
 * (`ops`) y el resto del sistema las pide por nombre, sin `if (id === "itamx")`.
 *
 * Es la forma hacia la que migran los providers (plan maestro F2/F3). Hoy
 * convive con `FlightProvider`: `moduleFromProvider` adapta uno existente, así la
 * migración es de a uno y sin cambios de comportamiento.
 *
 *   providersWith(modules, "durationGrid")  →  quién puede armar la grilla mes × noches
 */

import type { DiscoveryPriceRow } from "../../discovery";
import type { FlightCalendarResult } from "../../calendar";
import type {
  BookingOption,
  FlightCapabilities,
  FlightProvider,
  FlightResult,
  FlightSearchParams,
  SearchContext,
} from "../../types";

/** Ejes de la grilla "mes × noches". */
export interface DurationGridAxes {
  startDate: string;
  windowDays: number;
  nights: number[];
}

/** Operaciones de un proveedor de vuelos. Solo `search` es obligatoria. */
export interface FlightOps {
  /** Búsqueda por fecha concreta. */
  search(params: FlightSearchParams, ctx?: SearchContext): Promise<FlightResult[]>;
  /** Calendario 1-D: precio por fecha de salida en una ventana de `days` días. */
  priceCalendar?(params: FlightSearchParams, days: number, ctx?: SearchContext): Promise<FlightCalendarResult>;
  /** Grilla salida × noches en pocas llamadas (precio de exploración). */
  durationGrid?(params: FlightSearchParams, axes: DurationGridAxes, ctx?: SearchContext): Promise<DiscoveryPriceRow[]>;
  /** Links de reserva de un itinerario. */
  bookingLinks?(ref: string, searchParams?: FlightSearchParams): Promise<BookingOption[]>;
}

export type FlightOp = keyof FlightOps;

export interface ProviderModule {
  id: string;
  label: string;
  kind: "flight";
  /** true si el precio es vendible (emite); false si es solo referencia. */
  bookable: boolean;
  /** Capacidades EFECTIVAS (lo que funciona hoy), no las teóricas. */
  capabilities: FlightCapabilities;
  ops: FlightOps;
}

/**
 * Adapta un `FlightProvider` existente a `ProviderModule`. `extraOps` suma las
 * operaciones que hoy viven en funciones sueltas (barridos, calendarios).
 */
export function moduleFromProvider(
  provider: FlightProvider,
  extraOps: Partial<Omit<FlightOps, "search">> = {},
): ProviderModule {
  const ops: FlightOps = {
    search: (params, ctx) => provider.search(params, ctx),
    ...extraOps,
  };
  if (provider.getBookingLinks && !ops.bookingLinks) {
    ops.bookingLinks = (ref, searchParams) => provider.getBookingLinks!(ref, searchParams);
  }
  return {
    id: provider.id,
    label: provider.label,
    kind: "flight",
    bookable: provider.bookable,
    capabilities: provider.capabilities,
    ops,
  };
}

/** true si el módulo implementa la operación. */
export function supports(module: ProviderModule, op: FlightOp): boolean {
  return typeof module.ops[op] === "function";
}

/**
 * Módulos que implementan `op`, por orden de preferencia declarado
 * (`capabilities.preferenceOrder`, menor = primero; sin declarar, al final).
 */
export function providersWith(modules: readonly ProviderModule[], op: FlightOp): ProviderModule[] {
  return modules
    .filter((m) => supports(m, op))
    .sort((a, b) => (a.capabilities.preferenceOrder ?? 99) - (b.capabilities.preferenceOrder ?? 99));
}
