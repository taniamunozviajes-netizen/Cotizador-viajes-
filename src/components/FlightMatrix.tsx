"use client";

import { isExcludedDate } from "@/lib/quote/constraints";
import type { FlightMatrixResult, MatrixCell } from "@/lib/flights/matrix";

const DOW = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const MONTHS_SHORT = [
  "ene", "feb", "mar", "abr", "may", "jun",
  "jul", "ago", "sep", "oct", "nov", "dic",
];

function money(n: number, currency: string) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 0,
  }).format(n);
}

/** "vie 14 sep" a partir de YYYY-MM-DD. */
function shortLabel(dateStr: string): { dow: string; dm: string } {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return { dow: DOW[dow], dm: `${d} ${MONTHS_SHORT[m - 1]}` };
}

interface Props {
  matrix: FlightMatrixResult;
  selected?: { outboundDate: string; returnDate: string };
  onPick: (outboundDate: string, returnDate: string) => void;
  /** Días (0 = domingo) en que el cliente no puede salir / volver: se rayan. */
  excludedDeparture?: number[];
  excludedReturn?: number[];
}

/**
 * Matriz de precios IDA×VUELTA (grid 2-D estilo "date grid" de Google Flights):
 * filas = fechas de ida, columnas = fechas de vuelta. La celda más barata se
 * resalta. Click en una celda con precio elige ese par (ida, vuelta) para cotizar.
 */
/** Etiqueta honesta de la fuente que produjo la grilla. */
function sourceLabel(source?: string): string | null {
  switch (source) {
    case "liteapi":
      return "LiteAPI · reservable";
    case "gflights":
      return "Google Flights · referencia";
    case "ignav":
      return "Ignav · reservable real";
    default:
      return null;
  }
}

export default function FlightMatrix({ matrix, selected, onPick, excludedDeparture, excludedReturn }: Props) {
  const { outboundDates, returnDates, cells, cheapest, currency, source } = matrix;
  const srcLabel = sourceLabel(source);
  // Con Ignav (fan-out) las celdas son precios reservables REALES (con margen);
  // con LiteAPI/gflights son de referencia (se confirman al elegir).
  const isReal = source === "ignav" || source === "liteapi";

  const cellByPair = new Map<string, MatrixCell>();
  for (const c of cells) cellByPair.set(`${c.outboundDate}|${c.returnDate}`, c);

  const prices = cells.filter((c) => c.price !== null).map((c) => c.price as number);
  const hasPrices = prices.length > 0;
  const min = prices.length ? Math.min(...prices) : 0;
  const max = prices.length ? Math.max(...prices) : 0;
  const span = max - min;
  const lowCut = min + span / 3;
  const midCut = min + (2 * span) / 3;

  function level(c: MatrixCell): string {
    if (c.price === null) return "";
    if (cheapest && c.outboundDate === cheapest.outboundDate && c.returnDate === cheapest.returnDate)
      return "is-cheap";
    if (c.price <= lowCut) return "lvl-low";
    if (c.price <= midCut) return "lvl-mid";
    return "lvl-high";
  }

  // grid-template-columns: 1 encabezado de fila + N columnas de vuelta.
  const gridCols = `minmax(72px, auto) repeat(${returnDates.length}, minmax(64px, 1fr))`;

  return (
    <div className="card pad">
      <div className="card-head" style={{ padding: 0, border: 0 }}>
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3" /><path d="M3.5 10h17M8 3.5v3M16 3.5v3M3.5 15h17" /></svg>
          <h2>Matriz ida × vuelta</h2>
          <span className="count">{outboundDates.length}×{returnDates.length}</span>
          {srcLabel && <span className="count">{srcLabel}</span>}
        </div>
        {cheapest && currency && (
          <div className="cal-best">
            <span className="dot" />
            Más barato&nbsp;<strong>{money(cheapest.price, currency)}</strong>
            <span className="cal-best-date">
              {shortLabel(cheapest.outboundDate).dm} → {shortLabel(cheapest.returnDate).dm}
            </span>
          </div>
        )}
      </div>

      {!hasPrices && (
        <p className="muted" style={{ marginTop: 16 }}>
          No se pudieron obtener precios para estas fechas en este momento (ninguna fuente
          disponible respondió: LiteAPI, Google Flights ni Ignav). Probá de nuevo en unos
          minutos, achicá la ventana de días, o hacé una búsqueda normal eligiendo ida y vuelta.
        </p>
      )}

      {hasPrices && (
      <div className="mx-scroll">
        <div className="mx-grid" style={{ gridTemplateColumns: gridCols }}>
          {/* Fila de encabezado: esquina + fechas de vuelta */}
          <div className="mx-corner">
            <span className="ax-out">ida ↓</span>
            <span className="ax-ret">vuelta →</span>
          </div>
          {returnDates.map((ret) => {
            const l = shortLabel(ret);
            return (
              <div key={`h-${ret}`} className="mx-head">
                <span className="dow">{l.dow}</span>
                <span className="dm">{l.dm}</span>
              </div>
            );
          })}

          {/* Filas: encabezado de ida + celdas */}
          {outboundDates.map((out) => {
            const lo = shortLabel(out);
            return (
              <div key={`row-${out}`} className="mx-row" style={{ display: "contents" }}>
                <div className={`mx-rowhead ${isExcludedDate(out, excludedDeparture) ? "is-excluded" : ""}`}>
                  <span className="dow">{lo.dow}</span>
                  <span className="dm">{lo.dm}</span>
                </div>
                {returnDates.map((ret) => {
                  const c = cellByPair.get(`${out}|${ret}`);
                  if (!c) {
                    return <div key={`${out}|${ret}`} className="mx-cell void" aria-hidden />;
                  }
                  const isSel =
                    selected?.outboundDate === out && selected?.returnDate === ret;
                  const disabled = c.price === null;
                  const excluded = isExcludedDate(out, excludedDeparture) || isExcludedDate(ret, excludedReturn);
                  return (
                    <button
                      key={`${out}|${ret}`}
                      type="button"
                      className={`mx-cell ${level(c)} ${isSel ? "selected" : ""} ${excluded ? "is-excluded" : ""}`}
                      disabled={disabled}
                      onClick={() => onPick(out, ret)}
                      title={`Ida ${lo.dm} · Vuelta ${shortLabel(ret).dm}${excluded ? " · fuera de lo que pidió el cliente" : ""}`}
                    >
                      {c.price !== null && c.currency
                        ? money(c.price, c.currency)
                        : "—"}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      )}

      {hasPrices && (
      <p className="muted" style={{ marginTop: 14 }}>
        Cada celda es el ida×vuelta más barato para ese par de fechas
        {isReal
          ? source === "ignav"
            ? " (Ignav, reservable real con margen)"
            : " (LiteAPI, reservable)"
          : " (Google Flights, referencia)"}
        . Hacé click para cotizar esas fechas con los proveedores reales.
      </p>
      )}
    </div>
  );
}
