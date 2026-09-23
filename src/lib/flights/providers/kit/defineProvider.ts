import type { FlightCapabilities, FlightProvider, FlightResult, FlightSearchParams } from "../../types";
import { withAnnotations } from "../../annotate";

export interface ProviderSpec {
  id: string;
  label: string;
  bookable: boolean;
  capabilities: FlightCapabilities;
  search: (params: FlightSearchParams) => Promise<FlightResult[]>;
  getBookingLinks?: FlightProvider["getBookingLinks"];
}

/**
 * Factory centralizada para definir un FlightProvider.
 * Asegura que todo provider tenga capacidades explícitas y esté debidamente
 * envuelto con anotación de procedencia (withAnnotations).
 */
export function defineProvider(spec: ProviderSpec): FlightProvider {
  return withAnnotations({
    id: spec.id,
    label: spec.label,
    bookable: spec.bookable,
    capabilities: spec.capabilities,
    search: spec.search,
    getBookingLinks: spec.getBookingLinks,
  });
}
