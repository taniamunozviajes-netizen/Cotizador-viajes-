"use client";

import {
  REFERENCE_SPREAD_FLAG,
  rebaseGrid,
  referenceSourcesOf,
  referenceSpread,
  type DiscoveryGrid,
  type DiscoveryCell,
  type ReferenceBase,
} from "@/lib/flights/discovery";
import { useMemo, useState } from "react";
import { isExcludedDate } from "@/lib/quote/constraints";
import { heatScale } from "@/lib/ui/heat";
import { itaMatrixUrl } from "@/lib/flights/itaMatrixLink";
import { attemptSummary } from "@/lib/ui/gridAttempts";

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
  itamx: "ITA (consulta directa)",
  travelpayouts: "Travelpayouts",
  skiplagged: "Skiplagged",
  "ignav-net": "Ignav (neto)",
};

const providerName = (id: string) => PROVIDER_NAMES[id] ?? id;

/** Etiqueta corta de la fuente dentro de la celda. */
const SOURCE_TAG: Record<string, string> = { itamx: "ITA", gflights: "G", travelpayouts: "TP" };
const SPREAD_PCT = Math.round(REFERENCE_SPREAD_FLAG * 100);

/**
 * Etiqueta honesta de la grilla, derivada de SUS CELDAS (no de una lista fija de
 * proveedores): de dónde sale el precio que se compara y, si hay celdas
 * verificadas, quién las verificó.
 */
function sourceLabel(grid: DiscoveryGrid): string | null {
  const priced = grid.cells.filter((c) => c.price !== null);
  if (!priced.length) return null;
  const ids = (grid.source ?? "").split("+").filter(Boolean);
  if (grid.priceBasis === "sellable") {
    const names = [...new Set(priced.map((c) => c.source).filter(Boolean) as string[])];
    return `${(names.length ? names : ids).map(providerName).join(" + ")} · vendible`;
  }
  const verifiers = [
    ...new Set(priced.filter((c) => c.priceSellable != null && c.source).map((c) => c.source as string)),
  ];
  const refIds = ids.filter((id) => !verifiers.includes(id));
  const ref = `${(refIds.length ? refIds : ids).map(providerName).join(" + ")} · referencia`;
  return verifiers.length ? `${ref} · verificado con ${verifiers.map(providerName).join(" + ")}` : ref;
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
/** "2 adultos + 1 niño" */
function paxLabel(q: NonNullable<DiscoveryGrid["query"]>): string {
  const infants = q.infantsInSeat + q.infantsOnLap;
  return [
    `${q.adults} adulto${q.adults === 1 ? "" : "s"}`,
    q.children ? `${q.children} niño${q.children === 1 ? "" : "s"}` : "",
    infants ? `${infants} infante${infants === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(" + ");
}

function stopsQueryLabel(maxStops: number | null): string {
  if (maxStops == null) return "cualquier escala";
  return maxStops === 0 ? "solo directos" : `hasta ${maxStops} escala${maxStops === 1 ? "" : "s"}`;
}

/** Etiqueta compacta de escalas: "directo" / "1 escala" / "N escalas". */
function stopsLabel(stops: number): string {
  if (stops <= 0) return "directo";
  return `${stops} escala${stops === 1 ? "" : "s"}`;
}

/**
 * "ITA Matrix US$ 881 · Google Flights US$ 905 (difieren 2,7 %)": el precio de
 * referencia de cada fuente que cotizó la celda. Vacío si fue una sola.
 */
function refsText(c: DiscoveryCell): string {
  const entries = Object.entries(c.references ?? {});
  if (entries.length < 2) return "";
  const spread = referenceSpread(c);
  const list = entries.map(([id, usd]) => `${providerName(id)} ${money(usd, "USD")}`).join(" · ");
  return spread === null
    ? list
    : `${list} (difieren ${(spread * 100).toLocaleString("es-AR", { maximumFractionDigits: 1 })} %)`;
}

/** true si la celda trae alguna señal de vuelo (Fase 2). */
function hasQuality(c: DiscoveryCell): boolean {
  return c.stops !== undefined || c.overnight !== undefined || c.selfTransfer !== undefined;
}

export default function DiscoveryGrid({ grid: sourceGrid, selected, onPick, excludedDeparture, excludedReturn }: Props) {
  // Base de precios cuando hay más de una referencia: la más baja de cada celda
  // (default) o una sola fuente. Se re-expresa acá; el server manda las dos.
  const refSources = useMemo(() => referenceSourcesOf(sourceGrid), [sourceGrid]);
  const [baseChoice, setBaseChoice] = useState<ReferenceBase>("lowest");
  const base: ReferenceBase = baseChoice === "lowest" || refSources.includes(baseChoice) ? baseChoice : "lowest";
  const grid = useMemo(() => (base === "lowest" ? sourceGrid : rebaseGrid(sourceGrid, base)), [sourceGrid, base]);
  const { departureDates, nightsOptions, cells, cheapest, bestValue, currency } = grid;
  const srcLabel = sourceLabel(grid);
  const sources = attemptSummary(grid);
  // Base única de la grilla: lo que se compara (calor, mínimos) es SIEMPRE el mismo
  // tipo de precio. En base "reference", el vendible verificado va como dato aparte.
  const basis = grid.priceBasis ?? "reference";
  const isReal = basis === "sellable";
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

  // Precio que se muestra y se COMPARA en cada celda: el de la base de la grilla.
  // (Antes una celda verificada mostraba su vendible con margen al lado de vecinas
  // de referencia sin margen: las mejores fechas se veían más caras.)
  const shown = (c: DiscoveryCell): number | null =>
    (c.state ?? (c.price !== null ? "priced" : "uncomputed")) === "priced" && c.currency ? c.price : null;
  // Una celda entra al calor/mínimos solo si su precio es del tipo de la base.
  const inBasis = (c: DiscoveryCell): boolean => (c.priceKind ?? basis) === basis;
  const shownCells = shownDepartures.flatMap((dep) =>
    nightsOptions.map((n) => cellByKey.get(`${dep}|${n}`)).filter((c): c is DiscoveryCell => Boolean(c)),
  );
  const prices = shownCells
    .filter(inBasis)
    .map(shown)
    .filter((p): p is number => p !== null);
  const hasPrices = cells.some((c) => c.price !== null);
  // Rampa por cuantiles (5 bandas, 1 = barato): un outlier caro no aplana el mapa.
  const scale = heatScale(prices);
  const minPrice = prices.length ? scale.min : null;

  function level(c: DiscoveryCell): string {
    const p = shown(c);
    if (p === null || !inBasis(c)) return "";
    return `heat-${scale.level(p)}${p === minPrice ? " is-min" : ""}`;
  }

  // Mínimos marginales: la mejor fecha (por fila) y la mejor duración (por columna).
  const rowMin = new Map<string, number>();
  const colMin = new Map<number, number>();
  for (const c of shownCells) {
    const p = shown(c);
    if (p === null || !inBasis(c)) continue;
    rowMin.set(c.departureDate, Math.min(rowMin.get(c.departureDate) ?? Infinity, p));
    colMin.set(c.nights, Math.min(colMin.get(c.nights) ?? Infinity, p));
  }

  // Contexto de la consulta + link a ITA Matrix (la combinación elegida o la más barata).
  const query = grid.query;
  const linkTarget =
    selected ?? (cheapest ? { departureDate: cheapest.departureDate, returnDate: cheapest.returnDate } : null);
  const itaUrl =
    query && linkTarget
      ? itaMatrixUrl({
          origin: query.origin,
          destination: query.destination,
          departureDate: linkTarget.departureDate,
          returnDate: linkTarget.returnDate,
          adults: query.adults,
          cabinClass: query.cabinClass,
          maxStops: query.maxStops,
        })
      : null;

  // Cruz de hover: fila + columna de la celda apuntada.
  const [cross, setCross] = useState<{ dep: string; n: number } | null>(null);

  // Detalle visible de una celda (la apuntada o, si no, la elegida). El `title` solo
  // existe con mouse: en táctil no había forma de leer escalas, vendible ni referencia.
  const detailCell: DiscoveryCell | undefined = cross
    ? cellByKey.get(`${cross.dep}|${cross.n}`)
    : selected
      ? cells.find((c) => c.departureDate === selected.departureDate && c.returnDate === selected.returnDate)
      : undefined;

  // grid-template-columns: encabezado de fila + N columnas de noches + mínimo de la fila.
  const gridCols = `minmax(84px, auto) repeat(${nightsOptions.length}, minmax(64px, 1fr)) minmax(64px, auto)`;

  return (
    <div className="card pad mx-card">
      <div className="card-head is-bare">
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3" /><path d="M3.5 10h17M8 3.5v3M16 3.5v3M12 13v4M9 15h6" /></svg>
          <h2>Salida × duración</h2>
          <span className="count">{(shownDepartures.length || departureDates.length)}×{nightsOptions.length}</span>
          {srcLabel && <span className="count">{srcLabel}</span>}
        </div>
        {cheapest && currency && (
          <div className="cal-best">
            <span className="dot" />
            {isReal ? "Más barato" : "Más barato (referencia)"}&nbsp;
            <strong>{money(cheapest.price, cheapest.currency ?? currency)}</strong>
            <span className="cal-best-date">
              {shortLabel(cheapest.departureDate).dm} · {cheapest.nights} noche{cheapest.nights === 1 ? "" : "s"}
            </span>
          </div>
        )}
        {!isReal && grid.cheapestSellable && (
          <div className="cal-best" title="El mejor precio ya verificado con una fuente vendible (con margen). Es un dato aparte: no compite con los de referencia.">
            <span className="dot is-accent" />
            Mejor vendible&nbsp;<strong>{money(grid.cheapestSellable.priceUsd, "USD")}</strong>
            <span className="cal-best-date">
              {shortLabel(grid.cheapestSellable.departureDate).dm} · {grid.cheapestSellable.nights} noche{grid.cheapestSellable.nights === 1 ? "" : "s"}
            </span>
          </div>
        )}
        {bestDiffers && bestValue && currency && (
          <div className="cal-best" title="Mejor relación precio / calidad de vuelo (menos escalas, sin autoconexión ni nocturno)">
            <span className="dot is-accent" />
            Mejor vuelo&nbsp;<strong>{money(bestValue.price, currency)}</strong>
            <span className="cal-best-date">
              {shortLabel(bestValue.departureDate).dm} · {bestValue.nights} noche{bestValue.nights === 1 ? "" : "s"}
            </span>
          </div>
        )}
      </div>

      {query && hasPrices && (
        <p className="muted mx-query">
          Consultado con: punto de venta <b>{query.market}</b>
          {query.itaSalesCity ? <> (ITA: <b>{query.itaSalesCity}</b>)</> : null} · <b>{query.currency}</b> · {paxLabel(query)} ·{" "}
          {stopsQueryLabel(query.maxStops)}
          {itaUrl && (
            <>
              {" · "}
              <a
                href={itaUrl}
                target="_blank"
                rel="noreferrer"
                title={`Abre ITA Matrix con esta ruta, fechas, adultos y escalas. Elegí allá Sales City ${query.itaSalesCity ?? query.market} y moneda ${query.currency} para comparar igual.`}
              >
                abrir en ITA Matrix ↗
              </a>
            </>
          )}
        </p>
      )}

      {sources.failedReferences.length > 0 && (
        <p className="warn mx-sources-warn" role="status">
          <b>
            {sources.failedReferences.map((l) => `${l.name}: ${l.text}`).join(" · ")}.
          </b>{" "}
          {hasPrices
            ? `Los precios de esta grilla son solo de ${sources.lines.filter((l) => l.ok).map((l) => l.name).join(" y ") || "otra fuente"}.`
            : "Sin esa referencia no hay precios para mostrar."}
          {sources.sidecarDown && (
            <> Para prenderlo: doble clic en <code>services/start-sidecars.cmd</code> y volvé a buscar.</>
          )}
        </p>
      )}

      {refSources.length > 1 && (
        <div className="mx-base" role="group" aria-label="Base de precios de la grilla">
          <span className="muted">Base:</span>
          {(["lowest", ...refSources] as ReferenceBase[]).map((id) => (
            <button
              key={id}
              type="button"
              className={`mx-base-opt ${base === id ? "is-on" : ""}`}
              aria-pressed={base === id}
              onClick={() => setBaseChoice(id)}
              title={
                id === "lowest"
                  ? "Cada fecha muestra la referencia más baja entre las fuentes"
                  : id === "itamx"
                    ? "Solo precios de ITA por consulta directa. OJO: no es el calendario de la web de ITA; suele dar más caro (ITA entrega un resultado recortado fuera de su web)"
                    : `Solo precios de ${providerName(id)}`
              }
            >
              {id === "lowest" ? "Más baja" : providerName(id)}
            </button>
          ))}
        </div>
      )}

      {sources.lines.length > 0 && (
        <p className="muted mx-query mx-sources">
          Fuentes consultadas:{" "}
          {sources.lines.map((l, i) => (
            <span key={l.id} title={l.detail}>
              {i > 0 && " · "}
              {l.name}: <b className={l.bad ? "is-bad" : undefined}>{l.text}</b>
            </span>
          ))}
        </p>
      )}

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
          <span className="heat-legend-m">
            {isReal ? "· precios vendibles (con margen)" : "· color y mínimos sobre el precio de referencia · ✓ = vendible verificado"}
          </span>
        </div>
      )}

      {!hasPrices && (
        <p className="u-mt16 muted">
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
              <div key={`row-${dep}`} className="mx-row">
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
                  const verified = c.priceSellable != null; // tiene vendible verificado
                  const shownPrice = c.price; // el de la base (el vendible va aparte)
                  // Vendible como dato secundario: solo cuando la base es referencia.
                  const sellableExtra = !isReal && verified && c.priceKind !== "sellable";
                  const sellableCurrency = c.sellableCurrency ?? c.currency;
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
                      (isReal
                        ? ` · vendible ${money(shownPrice as number, c.currency as string)}`
                        : ` · referencia ${money(shownPrice as number, c.currency as string)}`) +
                      (sellableExtra ? ` · vendible verificado ${money(c.priceSellable as number, sellableCurrency as string)}` : "") +
                      (refsText(c) ? ` · ${refsText(c)}` : "") +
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
                      className={`mx-cell ${priced ? level(c) : ""} ${isSel ? "selected" : ""} ${excluded ? "is-excluded" : ""} ${priced && !verified && !isReal ? "is-estimate" : ""} ${sellableExtra ? "has-sellable" : ""} ${cross && (cross.dep === dep || cross.n === n) ? "is-cross" : ""} ${isBest ? "is-best-value" : ""} ${c.currencyMismatch ? "is-mismatch" : ""} ${state === "uncomputed" ? "is-uncomputed" : ""}`}
                      onPointerEnter={() => setCross({ dep, n })}
                      onPointerLeave={() => setCross(null)}
                      disabled={disabled}
                      onClick={() => onPick(dep, c.returnDate)}
                      title={title}
                    >
                      {priced ? (
                        <>
                          <span className="mx-price">
                            {!isReal && !verified && <span className="mx-est" title="Precio de referencia: se confirma al elegir">~</span>}
                            {(referenceSpread(c) ?? 0) > REFERENCE_SPREAD_FLAG && (
                              <span className="mx-diff" title={`Las fuentes de referencia difieren más de ${SPREAD_PCT} % en esta fecha`}>≠</span>
                            )}
                            {base === "lowest" && refSources.length > 1 && c.referenceSource && (
                              <span className="mx-src" title={`Precio de ${providerName(c.referenceSource)}`}>
                                {SOURCE_TAG[c.referenceSource] ?? c.referenceSource}
                              </span>
                            )}
                            {c.opportunity && (
                              <span className="mx-opp" title="Oportunidad: precio anormalmente bajo vs. esta ventana">★</span>
                            )}
                            {money(shownPrice as number, c.currency as string)}
                          </span>
                          {sellableExtra && (
                            <span className="mx-sell" title="Precio vendible verificado (con margen)">
                              ✓ {money(c.priceSellable as number, sellableCurrency as string)}
                            </span>
                          )}
                          {q && (
                            <span className="mx-quality">
                              <span>{(c.stops ?? 0) === 0 ? "directo" : `${c.stops}e`}</span>
                              {c.overnight && <span title="Vuelo nocturno">🌙</span>}
                              {c.selfTransfer && <span title="Autoconexión">⚠</span>}
                            </span>
                          )}
                        </>
                      ) : state === "empty" ? (
                        <span className="mx-empty">—</span>
                      ) : (
                        <span className="mx-empty is-faint">·</span>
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

      {hasPrices && detailCell && detailCell.price !== null && detailCell.currency && (
        <p className="mx-detail" aria-live="polite">
          <b>
            {shortLabel(detailCell.departureDate).dow} {shortLabel(detailCell.departureDate).dm} → {shortLabel(detailCell.returnDate).dm}
          </b>{" "}
          · {detailCell.nights} noche{detailCell.nights === 1 ? "" : "s"} ·{" "}
          {isReal || detailCell.priceKind === "sellable" ? "vendible" : "referencia"}{" "}
          <b>{money(detailCell.price, detailCell.currency)}</b>
          {!isReal && detailCell.priceSellable != null && detailCell.priceKind !== "sellable" && (
            <>
              {" "}· vendible verificado{" "}
              <b>{money(detailCell.priceSellable, detailCell.sellableCurrency ?? detailCell.currency)}</b>
            </>
          )}
          {hasQuality(detailCell) && (
            <>
              {" "}· {stopsLabel(detailCell.stops ?? 0)}
              {detailCell.selfTransfer ? " · autoconexión" : ""}
              {detailCell.overnight ? " · nocturno" : ""}
              {typeof detailCell.durationMinutes === "number" ? ` · ${Math.round(detailCell.durationMinutes / 60)} h` : ""}
            </>
          )}
          {detailCell.source ? ` · ${providerName(detailCell.source)}` : ""}
          {refsText(detailCell) && (
            <>
              <br />
              <span className="mx-detail-refs">Referencias: {refsText(detailCell)}</span>
            </>
          )}
        </p>
      )}

      {hasPrices && trimmedRows > 0 && (
        <p className="muted mx-foot">
          Grilla acotada por costo: mostramos las <strong>{shownDepartures.length}</strong> salidas
          más cercanas a tu fecha (de {departureDates.length}). Para el mes entero (ampliar fechas
          y aeropuertos), pedíselo al copiloto: te propone desplegar el bot.
        </p>
      )}

      {hasPrices && (
        <details className="mx-help">
          <summary>Cómo leer la grilla</summary>
          <ul>
            <li>
              Cada celda es el ida y vuelta más barato para esa salida y esa cantidad de noches
              {isReal ? " (tarifa vendible, con margen)" : " (precio de referencia, sin margen)"}. Tocala para cotizarla con los proveedores.
            </li>
            <li>Más oscuro = más barato; el anillo marca el mínimo. La última fila y columna dan el mínimo por duración y por fecha.</li>
            {bestDiffers && <li>El recuadro marca el mejor vuelo (precio y calidad), que puede no ser el más barato.</li>}
            <li>
              <b>~</b> referencia (se confirma al elegir) · <b>≠</b> las fuentes de referencia difieren más de {SPREAD_PCT} % · <b>✓</b> vendible ya verificado, con margen (no entra en el color ni en los mínimos) · <b>★</b> oportunidad · <b>directo / 1e / 2e</b> escalas · 🌙 nocturno ·
              ⚠ autoconexión · <b>·</b> sin calcular · <b>—</b> sin vuelos.
            </li>
          </ul>
        </details>
      )}
    </div>
  );
}
