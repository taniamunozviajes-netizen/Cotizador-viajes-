"use client";

import { paramsLines, priceTypeLabel, sourceLabel, stampLabel } from "@/lib/copilot/activity";
import type { PriceProvenance } from "@/lib/flights/provenance";

/** La búsqueda del copiloto que trajo un resultado. */
export interface OriginSearch {
  searchId: string;
  /** "search_flights", "explore_dates", "confirm_bookable"… */
  tool: string;
  at: string;
  params: Record<string, unknown>;
}

/** El mismo vuelo en la otra fuente (referencia ↔ reservable). */
export interface OriginTwin {
  provider: string;
  source: "bookable" | "reference";
  priceUsd: number | null;
  at?: string;
}

interface Props {
  provider: string;
  source: "bookable" | "reference";
  /** Cuándo se obtuvo el precio (ISO). */
  at?: string;
  provenance?: PriceProvenance;
  search?: OriginSearch | null;
  twin?: OriginTwin | null;
}

const TOOL_LABEL: Record<string, string> = {
  search_flights: "búsqueda de vuelos del copiloto",
  explore_dates: "grilla de fechas del copiloto",
  price_calendar: "calendario de precios del copiloto",
  confirm_bookable: "confirmación en Ignav del copiloto",
  verify_price: "re-verificación del copiloto",
};

const usd = (n: number) => `US$ ${Math.round(n).toLocaleString("es-AR")}`;

/**
 * "De dónde salió este precio": fuente, si es referencia o reservable, cuándo se
 * consultó, qué tipo de precio es, el punto de venta, la verificación y (si lo buscó el
 * copiloto) con qué parámetros. Es lo que la vendedora mira para comprobar un resultado.
 */
export default function PriceOrigin({ provider, source, at, provenance, search, twin }: Props) {
  const v = provenance?.verification;
  const pos = provenance?.pos;
  return (
    <dl className="price-origin" aria-label="Origen del precio">
      <dt>Fuente</dt>
      <dd>
        {sourceLabel(provider)} ·{" "}
        {source === "bookable" ? <b>reservable</b> : <b>referencia</b>}
        {source === "bookable" ? " (se puede vender)" : " (compara, no se vende)"}
      </dd>
      {(at || provenance?.fetchedAt) && (
        <>
          <dt>Consultado</dt>
          <dd>{stampLabel(at ?? provenance?.fetchedAt)}</dd>
        </>
      )}
      {provenance?.priceType && (
        <>
          <dt>Tipo de precio</dt>
          <dd>{priceTypeLabel(provenance.priceType)}</dd>
        </>
      )}
      {(provenance?.market || pos?.salesCity) && (
        <>
          <dt>Punto de venta</dt>
          <dd>
            {provenance?.market}
            {pos?.salesCity ? ` · ciudad de venta ${pos.salesCity}` : ""}
          </dd>
        </>
      )}
      {v && (
        <>
          <dt>Verificación</dt>
          <dd>
            {v.status === "confirmed" ? "confirmado" : v.status === "changed" ? "cambió de precio" : v.status === "gone" ? "ya no está" : "no verificable"} en{" "}
            {sourceLabel(v.against.provider)} · {stampLabel(v.at)}
            {typeof v.deltaUsd === "number" && v.deltaUsd !== 0 ? ` · ${v.deltaUsd > 0 ? "+" : "−"}${usd(Math.abs(v.deltaUsd))}` : ""}
          </dd>
        </>
      )}
      {twin && twin.priceUsd !== null && (
        <>
          <dt>{twin.source === "bookable" ? "Confirmado en" : "Referencia en"}</dt>
          <dd>
            {sourceLabel(twin.provider)}: {usd(twin.priceUsd)} ({twin.source === "bookable" ? "reservable" : "referencia"})
            {twin.at ? ` · ${stampLabel(twin.at)}` : ""}
          </dd>
        </>
      )}
      {search && (
        <>
          <dt>Buscado por</dt>
          <dd>
            {TOOL_LABEL[search.tool] ?? search.tool} <code>{search.searchId}</code> · {stampLabel(search.at)}
            <span className="price-origin-params">{paramsLines(search.params).join(" · ")}</span>
          </dd>
        </>
      )}
    </dl>
  );
}
