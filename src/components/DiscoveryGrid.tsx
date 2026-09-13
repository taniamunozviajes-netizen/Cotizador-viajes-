"use client";

import type { DiscoveryGrid, DiscoveryCell } from "@/lib/flights/discovery";
import { useState } from "react";
import { isExcludedDate } from "@/lib/quote/constraints";
import { heatScale } from "@/lib/ui/heat";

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

const PROVIDER_NAMES: Record<string, string> = {
  ignav: "Ignav",
  liteapi: "LiteAPI",
  gflights: "Google Flights",
};

/** Etiqueta honesta de la fuente (o fuentes) que rellenaron la grilla. */
function sourceLabel(source?: string): string | null {
  if (!source) return null;
  // Puede venir combinado ("ignav+liteapi") en el fan-out reservable merge.
  const ids = source.split("+").filter(Boolean);
  const names = ids.map((id) => PROVIDER_NAMES[id] ?? id);
  if (!names.length) return null;
  const isRef = ids.length === 1 && ids[0] === "gflights";
  return `${names.join(" + ")} · ${isRef ? "referencia" : "reservable"}`;
}

/** true si la grilla se armó con precios reservables (Ignav/LiteAPI). */
function isReservable(source?: string): boolean {
  if (!source) return false;
  return source.split("+").some((id) => id === "ignav" || id === "liteapi");
}

interface Props {
  grid: DiscoveryGrid;
  selected?: { departureDate: string; returnDate: string };
  onPick: (departureDate: string, returnDate: string) => void;
  /** Días (0 = domingo) en que el cliente no puede salir / volver: se rayan, no se ocultan. */
  excludedDeparture?: number[];
  excludedReturn?: number[];
}

/**
 * Grilla de descubrimiento SALIDA × DURACIÓN: filas = fechas de salida, columnas =
 * cantidad de noches. Cada celda es el ida×vuelta más barato de esa combinación
 * (vuelta = salida + noches). La más barata se resalta; al hacer click se elige
 * esa combinación (salida, vuelta) para cotizar.
 */
/** Etiqueta compacta de escalas: "directo" / "1 escala" / "N escalas". */
function stopsLabel(stops: number): string {
  if (stops <= 0) return "directo";
  return `${stops} escala${stops === 1 ? "" : "s"}`;
}

/** true si la celda trae alguna señal de vuelo (Fase 2). */
function hasQuality(c: DiscoveryCell): boolean {
  return c.stops !== undefined || c.overnight !== undefined || c.selfTransfer !== undefined;
}

export default function DiscoveryGrid({ grid, selected, onPick, excludedDeparture, excludedReturn }: Props) {
  const { departureDates, nightsOptions, cells, cheapest, bestValue, currency, source } = grid;
  const srcLabel = sourceLabel(source);
  const isReal = isReservable(source);
  // La celda "mejor valor" solo se marca aparte si difiere de la más barata.
  const bestDiffers =
    bestValue != null &&
    (cheapest == null ||
      bestValue.departureDate !== cheapest.departureDate ||
      bestValue.nights !== cheapest.nights);

  const cellByKey = new Map<string, DiscoveryCell>();
  for (const c of cells) cellByKey.set(`${c.departureDate}|${c.nights}`, c);

  // El barrido se CAPEA por costo (solo las ~N combinaciones más cercanas a tu
  // fecha se cotizan; el resto queda "uncomputed"). Mostrar la ventana entera con
  // decenas de celdas en "·" parece que "no completó la grilla". Ocultamos las
  // filas de salida que quedaron ENTERAS sin calcular y avisamos cuántas.
  const rowComputed = (dep: string): boolean =>
    nightsOptions.some((n) => {
      const c = cellByKey.get(`${dep}|${n}`);
      if (!c) return false;
      const state = c.state ?? (c.price !== null ? "priced" : "uncomputed");
      return state !== "uncomputed";
    });
  const shownDepartures = departureDates.filter(rowComputed);
  const trimmedRows = departureDates.length - shownDepartures.length;

  // Precio que se muestra en cada celda: el vendible verificado si existe.
  const shown = (c: DiscoveryCell): number | null =>
    (c.state ?? (c.price !== null ? "priced" : "uncomputed")) === "priced" && c.currency
      ? (c.priceSellable ?? c.price)
      : null;
  const shownCells = shownDepartures.flatMap((dep) =>
    nightsOptions.map((n) => cellByKey.get(`${dep}|${n}`)).filter((c): c is DiscoveryCell => Boolean(c)),
  );
  const prices = shownCells.map(shown).filter((p): p is number => p !== null);
  const hasPrices = cells.some((c) => c.price !== null);
  // Rampa por cuantiles (5 bandas, 1 = barato): un outlier caro no aplana el mapa.
  const scale = heatScale(prices);
  const minPrice = prices.length ? scale.min : null;

  function level(c: DiscoveryCell): string {
    const p = shown(c);
    if (p === null) return "";
    return `heat-${scale.level(p)}${p === minPrice ? " is-min" : ""}`;
  }

  // Mínimos marginales: la mejor fecha (por fila) y la mejor duración (por columna).
  const rowMin = new Map<string, number>();
  const colMin = new Map<number, number>();
  for (const c of shownCells) {
    const p = shown(c);
    if (p === null) continue;
    rowMin.set(c.departureDate, Math.min(rowMin.get(c.departureDate) ?? Infinity, p));
    colMin.set(c.nights, Math.min(colMin.get(c.nights) ?? Infinity, p));
  }

  // Cruz de hover: fila + columna de la celda apuntada.
  const [cross, setCross] = useState<{ dep: string; n: number } | null>(null);

  // grid-template-columns: encabezado de fila + N columnas de noches + mínimo de la fila.
  const gridCols = `minmax(84px, auto) repeat(${nightsOptions.length}, minmax(64px, 1fr)) minmax(64px, auto)`;

  return (
    <div className="card pad">
      <div className="card-head" style={{ padding: 0, border: 0 }}>
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3" /><path d="M3.5 10h17M8 3.5v3M16 3.5v3M12 13v4M9 15h6" /></svg>
          <h2>Salida × duración</h2>
          <span className="count">{(shownDepartures.length || departureDates.length)}×{nightsOptions.length}</span>
          {srcLabel && <span className="count">{srcLabel}</span>}
        </div>
        {cheapest && currency && (
          <div className="cal-best">
            <span className="dot" />
            Más barato&nbsp;<strong>{money(cheapest.price, currency)}</strong>
            <span className="cal-best-date">
              {shortLabel(cheapest.departureDate).dm} · {cheapest.nights} noche{cheapest.nights === 1 ? "" : "s"}
            </span>
          </div>
        )}
        {bestDiffers && bestValue && currency && (
          <div className="cal-best" title="Mejor relación precio / calidad de vuelo (menos escalas, sin autoconexión ni nocturno)">
            <span className="dot" style={{ background: "var(--accent, #4b9fff)" }} />
            Mejor vuelo&nbsp;<strong>{money(bestValue.price, currency)}</strong>
            <span className="cal-best-date">
              {shortLabel(bestValue.departureDate).dm} · {bestValue.nights} noche{bestValue.nights === 1 ? "" : "s"}
            </span>
          </div>
        )}
      </div>

      {prices.length > 1 && currency && (
        <div className="heat-legend" aria-label="Escala de precios">
          <span className="heat-legend-v">{money(scale.min, currency)}</span>
          <span className="heat-ramp" aria-hidden>
            <i className="heat-1" />
            <i className="heat-2" />
            <i className="heat-3" />
            <i className="heat-4" />
            <i className="heat-5" />
          </span>
          <span className="heat-legend-v">{money(scale.max, currency)}</span>
          <span className="heat-legend-m">mediana {money(scale.median, currency)}</span>
          <span className="heat-legend-m">· ~ = estimado, se confirma al elegir</span>
        </div>
      )}

      {!hasPrices && (
        <p className="muted" style={{ marginTop: 16 }}>
          No se pudieron obtener precios para esta ventana de salida y rango de noches en
          este momento. Probá de nuevo en unos minutos, achicá la ventana/el rango, o hacé
          una búsqueda normal eligiendo ida y vuelta.
        </p>
      )}

      {hasPrices && (
      <div className="mx-scroll">
        <div className="mx-grid" style={{ gridTemplateColumns: gridCols }}>
          {/* Fila de encabezado: esquina + cantidad de noches */}
          <div className="mx-corner">
            <span className="ax-out">salida ↓</span>
            <span className="ax-ret">noches →</span>
          </div>
          {nightsOptions.map((n) => (
            <div key={`h-${n}`} className={`mx-head ${cross?.n === n ? "is-cross" : ""}`}>
              <span className="dm">{n}</span>
              <span className="dow">noche{n === 1 ? "" : "s"}</span>
            </div>
          ))}
          <div className="mx-head mx-marginal-head">
            <span className="dm">mín.</span>
            <span className="dow">de la fecha</span>
          </div>

          {/* Filas: encabezado de salida + celdas (solo las salidas efectivamente cotizadas) */}
          {shownDepartures.map((dep) => {
            const l = shortLabel(dep);
            const rowExcluded = isExcludedDate(dep, excludedDeparture);
            return (
              <div key={`row-${dep}`} className="mx-row" style={{ display: "contents" }}>
                <div
                  className={`mx-rowhead ${rowExcluded ? "is-excluded" : ""} ${cross?.dep === dep ? "is-cross" : ""}`}
                  title={rowExcluded ? "El cliente no puede salir este día" : undefined}
                >
                  <span className="dow">{l.dow}</span>
                  <span className="dm">{l.dm}</span>
                </div>
                {nightsOptions.map((n) => {
                  const c = cellByKey.get(`${dep}|${n}`);
                  if (!c) {
                    return <div key={`${dep}|${n}`} className="mx-cell void" aria-hidden />;
                  }
                  const isSel =
                    selected?.departureDate === dep && selected?.returnDate === c.returnDate;
                  // Estado de la celda (Fase 3): priced / empty / uncomputed.
                  const state = c.state ?? (c.price !== null ? "priced" : "uncomputed");
                  const verified = c.priceSellable != null; // precio vendible confirmado
                  const shownPrice = c.priceSellable ?? c.price;
                  const priced = state === "priced" && shownPrice !== null && c.currency;
                  const disabled = !priced;
                  const isBest =
                    bestDiffers &&
                    bestValue != null &&
                    c.departureDate === bestValue.departureDate &&
                    c.nights === bestValue.nights;
                  const excluded = rowExcluded || isExcludedDate(c.returnDate, excludedReturn);
                  const q = hasQuality(c) && priced;
                  const qualityText = q
                    ? `${stopsLabel(c.stops ?? 0)}${c.selfTransfer ? " · autoconexión" : ""}${c.overnight ? " · nocturno" : ""}${typeof c.durationMinutes === "number" ? ` · ${Math.round(c.durationMinutes / 60)}h` : ""}`
                    : "";
                  const title = priced
                    ? `Salida ${l.dm} · ${n} noche${n === 1 ? "" : "s"} · vuelta ${shortLabel(c.returnDate).dm}` +
                      (verified ? ` · vendible ${money(c.priceSellable as number, c.currency as string)}` : " · referencia") +
                      (c.priceSellable != null && c.price != null ? ` (ref ${money(c.price, c.currency as string)})` : "") +
                      (qualityText ? ` · ${qualityText}` : "") +
                      (c.currencyMismatch ? " · ⚠ otra moneda (no comparable)" : "") +
                      (excluded ? " · fuera de lo que pidió el cliente" : "")
                    : state === "empty"
                      ? `Salida ${l.dm} · ${n} noche${n === 1 ? "" : "s"} · sin vuelos`
                      : `Salida ${l.dm} · ${n} noche${n === 1 ? "" : "s"} · no calculado`;
                  return (
                    <button
                      key={`${dep}|${n}`}
                      type="button"
                      className={`mx-cell ${priced ? level(c) : ""} ${isSel ? "selected" : ""} ${excluded ? "is-excluded" : ""} ${priced && !verified ? "is-estimate" : ""} ${cross && (cross.dep === dep || cross.n === n) ? "is-cross" : ""}`}
                      onPointerEnter={() => setCross({ dep, n })}
                      onPointerLeave={() => setCross(null)}
                      disabled={disabled}
                      onClick={() => onPick(dep, c.returnDate)}
                      style={{
                        ...(isBest ? { outline: "2px solid var(--accent, #4b9fff)", outlineOffset: -2 } : {}),
                        ...(c.currencyMismatch ? { opacity: 0.5 } : {}),
                        ...(state === "uncomputed" ? { opacity: 0.35 } : {}),
                      }}
                      title={title}
                    >
                      {priced ? (
                        <>
                          <span style={{ display: "inline-flex", gap: 2, alignItems: "center", justifyContent: "center" }}>
                            {!verified && <span className="mx-est" title="Precio de referencia estimado: se confirma al elegir">~</span>}
                            {c.opportunity && (
                              <span title="Oportunidad: precio anormalmente bajo vs. esta ventana" style={{ fontSize: 10, color: "var(--accent)" }}>★</span>
                            )}
                            {money(shownPrice as number, c.currency as string)}
                          </span>
                          {q && (
                            <span
                              style={{
                                display: "flex",
                                gap: 3,
                                justifyContent: "center",
                                alignItems: "center",
                                fontSize: 9,
                                opacity: 0.8,
                                marginTop: 2,
                                lineHeight: 1,
                              }}
                            >
                              <span>{(c.stops ?? 0) === 0 ? "directo" : `${c.stops}e`}</span>
                              {c.overnight && <span title="Vuelo nocturno">🌙</span>}
                              {c.selfTransfer && <span title="Autoconexión">⚠</span>}
                            </span>
                          )}
                        </>
                      ) : state === "empty" ? (
                        <span style={{ opacity: 0.55 }}>—</span>
                      ) : (
                        <span style={{ opacity: 0.5 }}>·</span>
                      )}
                    </button>
                  );
                })}
                <div className={`mx-marginal ${minPrice !== null && rowMin.get(dep) === minPrice ? "is-best" : ""}`}>
                  {rowMin.has(dep) && currency ? money(rowMin.get(dep) as number, currency) : "—"}
                </div>
              </div>
            );
          })}

          {/* Fila de mínimos por duración */}
          <div className="mx-rowhead mx-marginal-rowhead">
            <span className="dm">mín.</span>
            <span className="dow">por noches</span>
          </div>
          {nightsOptions.map((n) => (
            <div key={`min-${n}`} className={`mx-marginal ${minPrice !== null && colMin.get(n) === minPrice ? "is-best" : ""}`}>
              {colMin.has(n) && currency ? money(colMin.get(n) as number, currency) : "—"}
            </div>
          ))}
          <div className="mx-marginal" aria-hidden />
        </div>
      </div>
      )}

      {hasPrices && trimmedRows > 0 && (
        <p className="muted" style={{ marginTop: 12, fontSize: 12 }}>
          Grilla acotada por costo: mostramos las <strong>{shownDepartures.length}</strong> salidas
          más cercanas a tu fecha (de {departureDates.length}). Para el mes entero (ampliar fechas
          y aeropuertos), pedile a la <strong>IA</strong> que explore y ella despliega el bot.
        </p>
      )}

      {hasPrices && (
      <p className="muted" style={{ marginTop: 14 }}>
        Cada celda es el ida×vuelta más barato para esa salida y esa cantidad de noches
        {isReal ? " (reservable real, con margen)" : " (referencia)"}
        . Hacé click para cotizar esa combinación con los proveedores reales.
        {bestDiffers && (
          <> El recuadro azul marca el <strong>mejor vuelo</strong> (mejor relación precio/calidad),
          que puede no ser el más barato.</>
        )}
        {" "}Más oscuro = más barato; el anillo marca el mínimo. <strong>~</strong> = precio de referencia estimado (se confirma al elegir) · <strong>★</strong> = oportunidad · <strong>directo/1e/2e</strong> = escalas · 🌙 = nocturno · ⚠ = autoconexión · la última fila y columna muestran el mínimo por duración y por fecha.
        {" "}Celdas <strong>·</strong> = no calculadas · <strong>—</strong> = sin vuelos.
      </p>
      )}
    </div>
  );
}
