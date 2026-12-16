/**
 * Proveedor de hoteles LiteAPI / Nuitée envuelto en el contrato `HotelProvider`.
 * Mantiene `liteApiClient` sin cambios de comportamiento como primer proveedor.
 */

import { liteApiClient } from "../client";
import type { HotelProvider, HotelRate, HotelSearchContext, HotelSearchParams } from "../types";

export const liteApiHotelProvider: HotelProvider = {
  id: "liteapi",
  label: "LiteAPI",
  bookable: true,

  async searchRates(params: HotelSearchParams, _ctx?: HotelSearchContext): Promise<HotelRate[]> {
    const rates = await liteApiClient.searchRates(params);
    return rates.map((r) => ({
      ...r,
      provider: r.provider ?? "liteapi",
    }));
  },
};
