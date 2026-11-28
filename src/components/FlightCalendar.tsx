"use client";

import { isExcludedDate } from "@/lib/quote/constraints";
import { heatScale } from "@/lib/ui/heat";
import type { CalendarDay, FlightCalendarResult } from "@/lib/flights/calendar";
import type { FlightResult } from "@/lib/flights/types";

/** Precio compacto tipo Google Flights: "US$371", sin decimales. */
function money(n: number, currency: string) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    maximumFractionDigits: 0,
  }).format(n);
}

const DOW = ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"];
const MONTHS = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

/** Parte una fecha YYYY-MM-DD en [año, mes(1-12), día] numéricos. */
function parts(dateStr: string): [number, number, number] {
  const [y, m, d] = dateStr.split("-").map(Number);
  return [y, m, d];
}

/** Día de la semana (0=Dom..6=Sáb) en UTC para una fecha YYYY-MM-DD. */
function weekday(dateStr: string): number {
  const [y, m, d] = parts(dateStr);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** Cantidad de días del mes (1-12). */
function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

interface Props {
  calendar: FlightCalendarResult;
  selectedDate?: string;
  onPick: (date: string, flight: FlightResult | null) => void;
  /** Días (0 = domingo) en que el cliente no puede salir: se rayan. */
  excludedDeparture?: number[];
}

interface MonthBlock {
  year: number;
  month: number; // 1-12
  key: string;
}

/**
 * Calendario de precios estilo Google Flights: grilla mensual real (7 columnas =
 * días de la semana), una o varias tarjetas de mes según el rango buscado. Cada
 * día con precio muestra el importe + una barrita de "carestía" relativa; el día
 * más barato se resalta. Al hacer click se elige el vuelo más barato de ese día.
 */
/** Etiqueta honesta de la fuente que produjo el calendario. */
function sourceNote(source?: string): string {
  switch (source) {
    case "gflights":
      return "Precios de referencia de Google Flights; se confirman al elegir el día.";
    case "liteapi":
      return "Precios reservables de LiteAPI; se confirman al elegir el día.";
    case "travelpayouts":
      return "Precios de referencia de Travelpayouts / Aviasales; se confirman al elegir el día.";
    case "itamx":
      return "Precios de referencia de ITA Matrix; se confirman al elegir el día.";
    case "ignav":
      return "Precios reservables reales (Ignav) — cada día fue una búsqueda paga.";
    default:
      return "Los precios del calendario son de referencia; se confirman al elegir el día.";
  }
}

export default function FlightCalendar({ calendar, selectedDate, onPick, excludedDeparture }: Props) {
  const { days, cheapestDate, cheapestPrice, currency, source } = calendar;

  // Índice por fecha para poder pintar mes completo (incluye días fuera de rango).
  const byDate = new Map<string, CalendarDay>(days.map((d) => [d.date, d]));

  // Umbrales para colorear (mínimo / bajo / medio / alto) según el rango.
  const prices = days.filter((d) => d.price !== null).map((d) => d.price as number);
  const min = prices.length ? Math.min(...prices) : 0;
  const max = prices.length ? Math.max(...prices) : 0;
  const span = max - min;
  const scale = heatScale(prices);

  // Rampa por cuantiles compartida (5 bandas, 1 = barato); el mínimo lleva anillo.
  function level(date: string, price: number): string {
    return `heat-${scale.level(price)}${date === cheapestDate ? " is-min" : ""}`;
  }

  /** Alto de la barrita (0.15–1) proporcional al precio dentro del rango. */
  function barHeight(price: number): number {
    if (span <= 0) return 1;
    return 0.15 + 0.85 * ((price - min) / span);
  }

  // Meses que cubre el rango (1 a 3 tarjetas). Los días vienen consecutivos.
  const monthBlocks: MonthBlock[] = [];
  const seen = new Set<string>();
  for (const d of days) {
    const [y, m] = parts(d.date);
    const key = `${y}-${m}`;
    if (!seen.has(key)) {
      seen.add(key);
      monthBlocks.push({ year: y, month: m, key });
    }
  }

  return (
    <div className="card pad">
      <div className="card-head is-bare">
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3" /><path d="M3.5 10h17M8 3.5v3M16 3.5v3" /></svg>
          <h2>Calendario de precios</h2>
          <span className="count">{days.length} días</span>
        </div>
        {cheapestDate && cheapestPrice !== null && currency && (
          <div className="cal-best">
            <span className="dot" />
            Más barato&nbsp;<strong>{money(cheapestPrice, currency)}</strong>
            <span className="cal-best-date">
              {(() => {
                const [, , d] = parts(cheapestDate);
                return `${d} ${MONTHS[parts(cheapestDate)[1] - 1].toLowerCase()}`;
              })()}
            </span>
          </div>
        )}
      </div>

      <div className="cal-months">
        {monthBlocks.map((block) => {
          const totalDays = daysInMonth(block.year, block.month);
          const firstDow = weekday(
            `${block.year}-${String(block.month).padStart(2, "0")}-01`,
          );
          const cells: React.ReactNode[] = [];

          // Huecos iniciales para alinear el día 1 bajo su columna.
          for (let i = 0; i < firstDow; i++) {
            cells.push(<div key={`pad-${i}`} className="cal-cell empty" aria-hidden />);
          }

          for (let dnum = 1; dnum <= totalDays; dnum++) {
            const date = `${block.year}-${String(block.month).padStart(2, "0")}-${String(dnum).padStart(2, "0")}`;
            const day = byDate.get(date);
            const inRange = !!day;
            // Con precio aunque no traiga el vuelo (calendario de varias fuentes del copiloto):
            // elegir el día igual busca esa fecha completa.
            const hasPrice = !!day && day.price !== null;

            if (!inRange) {
              cells.push(
                <div key={date} className="cal-cell out">
                  <span className="d">{dnum}</span>
                </div>,
              );
              continue;
            }

            if (!hasPrice) {
              cells.push(
                <div key={date} className="cal-cell no-price" title="Sin resultados">
                  <span className="d">{dnum}</span>
                  <span className="p">—</span>
                </div>,
              );
              continue;
            }

            const price = day!.price as number;
            const isSelected = date === selectedDate;
            cells.push(
              <button
                key={date}
                type="button"
                className={`cal-cell ${level(date, price)} ${isSelected ? "selected" : ""} ${isExcludedDate(date, excludedDeparture) ? "is-excluded" : ""}`}
                onClick={() => onPick(date, day!.result)}
                title={`${dnum} ${MONTHS[block.month - 1]} · ${money(price, day!.currency ?? currency ?? "USD")}${
                  day!.references
                    ? ` · ${Object.entries(day!.references)
                        .map(([src, usd]) => `${src === "itamx" ? "ITA Matrix" : src === "gflights" ? "Google Flights" : src === "travelpayouts" ? "Travelpayouts" : src} ${money(usd, "USD")}`)
                        .join(" · ")} (referencia)`
                    : ""
                }`}
              >
                <span className="d">{dnum}</span>
                <span className="p">{money(price, day!.currency ?? currency ?? "USD")}</span>
                <span className="bar" style={{ transform: `scaleY(${barHeight(price)})` }} />
              </button>,
            );
          }

          return (
            <div key={block.key} className="cal-month">
              <div className="cal-month-name">
                {MONTHS[block.month - 1]} {block.year}
              </div>
              <div className="cal-dow">
                {DOW.map((d) => (
                  <span key={d}>{d}</span>
                ))}
              </div>
              <div className="cal-grid">{cells}</div>
            </div>
          );
        })}
      </div>

      <p className="u-mt14 muted">
        Hacé click en un día para cotizar el vuelo más barato de esa fecha. {sourceNote(source)}
      </p>
    </div>
  );
}
