"use client";

/**
 * GridInsight — la grilla de un destino vista desde el copiloto: un gráfico con los
 * precios reales (fundamenta lo que diga la IA) y preguntas sugeridas.
 *
 * Desde F10 no tiene chat propio: las preguntas van al hilo único del copiloto, y si
 * la IA quiere desplegar el bot lo PROPONE ahí (no lo dispara sola).
 */

import type { DiscoveryGrid } from "@/lib/flights/discovery";
import { topGridOptions } from "@/lib/ai/gridOptions";
import PriceChart from "./PriceChart";

interface Props {
  grid: DiscoveryGrid;
  destination: string;
  /** Manda la pregunta al hilo del copiloto. */
  onAsk: (question: string) => void;
  busy?: boolean;
}

const MONTHS_SHORT = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function shortDate(iso: string): string {
  const [, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS_SHORT[(m ?? 1) - 1]}`;
}
function stopsLabel(stops: number): string {
  return stops === 0 ? "directo" : stops === 1 ? "1 escala" : `${stops} escalas`;
}

export default function GridInsight({ grid, destination, onAsk, busy = false }: Props) {
  const options = topGridOptions(grid);
  const hasOptions = options.length > 0;
  const chartItems = options.map((o) => ({
    label: shortDate(o.departureDate),
    usd: o.priceUsd,
    note: `${o.nights}n · ${stopsLabel(o.stops)}`,
  }));
  const chips = hasOptions
    ? ["¿Qué me conviene?", "¿Conviene estirar noches?", "Buscá algo más barato en todo el mes", "Probá otros aeropuertos"]
    : ["Explorá con el bot", "Probá otras fechas", "Probá otros aeropuertos"];

  return (
    <div className="gi">
      <div className="gi-head">
        <span className="gi-title">Grilla de {destination}</span>
        <span className="gi-hint">
          {hasOptions
            ? "Preguntale al copiloto sobre estos precios; si conviene explorar más, te lo propone."
            : "La grilla no trajo precios para esta ventana: pedile que explore otras fechas o aeropuertos."}
        </span>
      </div>
      {hasOptions && (
        <details className="gi-chart">
          <summary>
            Más barata: {chartItems[0].label} · US$ {Math.round(chartItems[0].usd).toLocaleString("es-AR")}
          </summary>
          <PriceChart items={chartItems} />
        </details>
      )}
      <div className="gi-chips">
        {chips.map((q) => (
          <button key={q} type="button" className="gi-chip" onClick={() => onAsk(q)} disabled={busy}>
            {q}
          </button>
        ))}
      </div>
    </div>
  );
}
