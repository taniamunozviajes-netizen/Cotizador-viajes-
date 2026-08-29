/**
 * Matriz de precios IDA×VUELTA con LiteAPI (`searchFlightsMatrix`).
 *
 * LiteAPI expone un matrix NATIVO reservable: `POST /flights/rates/matrix` con el
 * mismo `legs` de `/flights/rates` + `flexDays` (1–3, default 3). Devuelve, para
 * cada combinación (ida±flex, vuelta±flex), el precio más barato del par —con el
 * margen de la cuenta ya incluido. Es la fuente PRIMARIA de la matriz cuando la
 * cuenta tiene "matrix enablement" (si no, responde 403 y la ruta cae a la
 * siguiente fuente).
 *
 * Contrato real (verificado en docs): respuesta
 *   { data: [{ baseOutboundDate, baseReturnDate, cells: [{ outboundDate,
 *     outboundOffset, returnDate, returnOffset, price, currency, success,
 *     cached }], cheapest, currency, flexDays, roundTrip }] }
 *
 * Función independiente y testeable (mock incluido para dev sin acceso a matrix).
 */

import { liteApiFlightsConfig } from "@/lib/config";
import { ApiError } from "@/lib/errors";
import {
  assembleMatrix,
  buildDateWindow,
  type FlightMatrixResult,
  type MatrixPriceRow,
} from "../matrix";
import type { FlightSearchParams } from "../types";

/** Hoy en YYYY-MM-DD (UTC), para no ofrecer fechas de ida pasadas. */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Cabina del dominio → enum de LiteAPI (por si el matrix lo acepta en el futuro). */
const CABIN_MAP: Record<string, string> = {
  economy: "ECONOMY",
  premium_economy: "PREMIUM_ECONOMY",
  business: "BUSINESS",
  first: "FIRST",
};

/** Una celda cruda de la respuesta de LiteAPI matrix. */
interface LiteMatrixCell {
  outboundDate?: string;
  returnDate?: string | null;
  price?: number | null;
  currency?: string | null;
  success?: boolean;
  cached?: boolean;
}

/** Precio mock determinista para un par (ida, vuelta), en el rango de referencia. */
function mockPrice(params: FlightSearchParams, out: string, ret: string): number {
  let h = 0;
  const s = `lam-${params.origin}-${params.destination}-${out}-${ret}`;
  for (let i = 0; i < s.length; i++) {
    h = (h << 5) - h + s.charCodeAt(i);
    h |= 0;
  }
  return 360 + (Math.abs(h) % 260);
}

/** Filas de precios mock (dev sin acceso a matrix de LiteAPI). */
function mockRows(
  params: FlightSearchParams,
  outboundDates: string[],
  returnDates: string[],
): MatrixPriceRow[] {
  const rows: MatrixPriceRow[] = [];
  for (const out of outboundDates) {
    for (const ret of returnDates) {
      if (ret <= out) continue;
      rows.push({ outboundDate: out, returnDate: ret, price: mockPrice(params, out, ret), currency: params.currency });
    }
  }
  return rows;
}

/** Extrae las filas de precios de la respuesta cruda de LiteAPI matrix. */
export function mapLiteApiMatrixRows(raw: unknown, params: FlightSearchParams): MatrixPriceRow[] {
  const root = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : undefined;
  const data = (root?.data ?? []) as Array<Record<string, unknown>>;
  const block = Array.isArray(data) ? data[0] : undefined;
  const cells = ((block?.cells ?? []) as LiteMatrixCell[]) || [];
  const rows: MatrixPriceRow[] = [];
  for (const c of Array.isArray(cells) ? cells : []) {
    const price = Number(c.price);
    if (!c.outboundDate || !c.returnDate || !(price > 0)) continue;
    rows.push({
      outboundDate: c.outboundDate,
      returnDate: c.returnDate,
      price,
      currency: c.currency ?? params.currency,
    });
  }
  return rows;
}

/**
 * Matriz de precios IDA×VUELTA vía LiteAPI. `flexDays` = ± días alrededor de las
 * fechas base en AMBOS ejes (LiteAPI usa una sola ventana simétrica, 1–3).
 * Requiere returnDate. Lanza ApiError (código `matrix_not_enabled` en 403) para
 * que la ruta caiga a la siguiente fuente.
 */
export async function liteApiMatrix(
  params: FlightSearchParams,
  flexDays: number,
): Promise<FlightMatrixResult> {
  if (!params.returnDate) {
    throw new ApiError("bad_request", "La matriz ida×vuelta requiere fecha de vuelta.");
  }
  const flex = Math.max(1, Math.min(3, flexDays));
  const outboundDates = buildDateWindow(params.departureDate, flex, todayUtc());
  const returnDates = buildDateWindow(params.returnDate, flex, params.departureDate);

  const cfg = liteApiFlightsConfig();
  let rows: MatrixPriceRow[];
  if (cfg.useMock) {
    rows = mockRows(params, outboundDates, returnDates);
  } else {
    if (!cfg.privateKey) {
      throw new ApiError("invalid_api_key", "Falta configurar LITEAPI_PRIVATE_KEY en el server.");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    let res: Response;
    try {
      res = await fetch(`${cfg.baseUrl}/flights/rates/matrix`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          accept: "application/json",
          "X-API-Key": cfg.privateKey,
        },
        body: JSON.stringify({
          legs: [
            { origin: params.origin, destination: params.destination, date: params.departureDate, direction: "OUTBOUND" },
            { origin: params.destination, destination: params.origin, date: params.returnDate, direction: "INBOUND" },
          ],
          adults: params.adults,
          children: params.children,
          infants: params.infantsInSeat + params.infantsOnLap,
          currency: params.currency,
          country: params.market,
          cabinClass: CABIN_MAP[params.cabinClass] ?? "ECONOMY",
          flexDays: flex,
        }),
        cache: "no-store",
        signal: controller.signal,
      });
    } catch {
      throw new ApiError("network_error", "No se pudo conectar con LiteAPI (matrix).");
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      // 403 = la cuenta no tiene "matrix enablement" habilitado (add-on aparte).
      const code =
        res.status === 401
          ? "unauthorized"
          : res.status === 403
            ? "matrix_not_enabled"
            : res.status === 429
              ? "rate_limit"
              : "liteapi_error";
      throw new ApiError(code, `LiteAPI /flights/rates/matrix respondió ${res.status}`, res.status);
    }
    rows = mapLiteApiMatrixRows(await res.json(), params);
  }

  return assembleMatrix(
    params.departureDate,
    params.returnDate,
    outboundDates,
    returnDates,
    rows,
  );
}
