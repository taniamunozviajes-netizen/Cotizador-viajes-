/**
 * Matriz de precios IDA×VUELTA (grid 2-D estilo "date grid" de Google Flights).
 *
 * A diferencia del calendario 1-D (una tira de fechas de ida con estadía fija),
 * la matriz varía AMBAS fechas: filas = fechas de ida, columnas = fechas de
 * vuelta. Cada celda (ida, vuelta) es el round-trip más barato para ese par.
 *
 * Tipos + helpers puros y testeables. La fuente de datos (sidecar `fli`) vive en
 * providers/gflightsMatrix.ts.
 */

import { shiftDate } from "./cheapest";

/** Una celda de la matriz: el par (ida, vuelta) y su precio. */
export interface MatrixCell {
  /** Fecha de ida (YYYY-MM-DD) — eje de filas. */
  outboundDate: string;
  /** Fecha de vuelta (YYYY-MM-DD) — eje de columnas. */
  returnDate: string;
  /** Índice de la fila (en outboundDates). */
  outboundOffset: number;
  /** Índice de la columna (en returnDates). */
  returnOffset: number;
  /** Precio round-trip más barato del par, o null si no hay/inválido. */
  price: number | null;
  currency: string | null;
}

export interface FlightMatrixResult {
  /** Fechas de ida (filas), en orden. */
  outboundDates: string[];
  /** Fechas de vuelta (columnas), en orden. */
  returnDates: string[];
  /** Celdas de la grilla (solo pares válidos: vuelta > ida). */
  cells: MatrixCell[];
  /** Par más barato de toda la matriz (null si nada tuvo precio). */
  cheapest: { outboundDate: string; returnDate: string; price: number } | null;
  currency: string | null;
  /** Fecha de ida base (la elegida). */
  baseOutboundDate: string;
  /** Fecha de vuelta base (la elegida). */
  baseReturnDate: string;
  /**
   * Fuente que produjo la grilla: "liteapi" (matrix nativo reservable),
   * "gflights" (Google Flights referencia) o "ignav" (fan-out reservable real,
   * loop pago). Lo setea la ruta según qué fuente respondió; sirve para avisar
   * en la UI de dónde salen los precios. Opcional (compat).
   */
  source?: string;
}

/** Precio crudo por par (ida|vuelta) que devuelve la fuente. */
export interface MatrixPriceRow {
  outboundDate: string;
  returnDate: string;
  price: number;
  currency?: string | null;
}

/**
 * Genera una ventana de fechas [base-flex .. base+flex] (YYYY-MM-DD, en orden).
 * Si `notBefore` se pasa, descarta las fechas anteriores a esa (ej. hoy).
 */
export function buildDateWindow(
  base: string,
  flex: number,
  notBefore?: string,
): string[] {
  const out: string[] = [];
  for (let i = -flex; i <= flex; i++) {
    const d = shiftDate(base, i);
    if (notBefore && d < notBefore) continue;
    out.push(d);
  }
  return out;
}

/**
 * Ensambla la matriz a partir de las fechas de los ejes y un mapa de precios por
 * par. Marca offsets, el par más barato y la moneda. Solo crea celdas para pares
 * válidos (vuelta > ida).
 */
export function assembleMatrix(
  baseOutboundDate: string,
  baseReturnDate: string,
  outboundDates: string[],
  returnDates: string[],
  rows: MatrixPriceRow[],
): FlightMatrixResult {
  const priceByPair = new Map<string, MatrixPriceRow>();
  for (const r of rows) priceByPair.set(`${r.outboundDate}|${r.returnDate}`, r);

  const cells: MatrixCell[] = [];
  let cheapest: FlightMatrixResult["cheapest"] = null;
  let currency: string | null = null;

  outboundDates.forEach((outboundDate, outboundOffset) => {
    returnDates.forEach((returnDate, returnOffset) => {
      if (returnDate <= outboundDate) return; // par inválido: vuelta no posterior a ida
      const hit = priceByPair.get(`${outboundDate}|${returnDate}`);
      const price = hit && hit.price > 0 ? hit.price : null;
      const cellCurrency = hit?.currency ?? null;
      cells.push({ outboundDate, returnDate, outboundOffset, returnOffset, price, currency: cellCurrency });
      if (price !== null && (cheapest === null || price < cheapest.price)) {
        cheapest = { outboundDate, returnDate, price };
        currency = cellCurrency;
      }
    });
  });

  return { outboundDates, returnDates, cells, cheapest, currency, baseOutboundDate, baseReturnDate };
}
