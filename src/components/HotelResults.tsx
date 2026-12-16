"use client";

import { RowsSkeleton } from "@/components/shell/Skeleton";

import { useEffect, useState } from "react";
import type { HotelRate } from "@/lib/hotels/types";

function money(n: number, currency: string) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(n);
}

function hotelProviderLabel(id?: string): string {
  if (id === "ola") return "OLA";
  if (id === "liteapi") return "LiteAPI";
  return id ?? "";
}

export interface HotelFormValues {
  destination: string;
  countryCode: string;
  checkIn: string;
  checkOut: string;
  guests: number;
  markupPercent: string; // vacío = usar default de la agencia
}

interface Props {
  loading: boolean;
  rates: HotelRate[];
  selectedId?: string;
  /** Margen global del header, usado como default del markup de hoteles. */
  defaultMarkup?: number;
  onSearch: (values: HotelFormValues) => void;
  onSelect: (rate: HotelRate) => void;
  /** Fechas y huéspedes del vuelo en la cotización: prellenan el formulario. */
  suggested?: { checkIn: string; checkOut: string; guests: number } | null;
}

const initial: HotelFormValues = {
  destination: "Miami",
  countryCode: "US",
  checkIn: "",
  checkOut: "",
  guests: 2,
  markupPercent: "",
};

export default function HotelResults({
  loading,
  rates,
  selectedId,
  defaultMarkup,
  onSearch,
  onSelect,
  suggested,
}: Props) {
  const [values, setValues] = useState<HotelFormValues>({
    ...initial,
    markupPercent: defaultMarkup != null ? String(defaultMarkup) : "",
  });

  // El margen global del header manda como default del markup de hoteles.
  useEffect(() => {
    if (defaultMarkup != null) {
      setValues((v) => ({ ...v, markupPercent: String(defaultMarkup) }));
    }
  }, [defaultMarkup]);

  // El hotel se busca para las fechas del vuelo elegido (check-in = ida, check-out =
  // vuelta): así no queda un hotel de otras fechas en la cotización.
  useEffect(() => {
    if (!suggested?.checkIn) return;
    setValues((v) => ({ ...v, checkIn: suggested.checkIn, checkOut: suggested.checkOut, guests: suggested.guests }));
  }, [suggested?.checkIn, suggested?.checkOut, suggested?.guests]);

  function set<K extends keyof HotelFormValues>(key: K, value: HotelFormValues[K]) {
    setValues((v) => ({ ...v, [key]: value }));
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    onSearch(values);
  }

  return (
    <div className="card flush">
      <div className="card-head">
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 18.5v-11M3.5 12h17v6.5M20.5 12v-1.5a3 3 0 0 0-3-3h-4V12" /><circle cx="8.5" cy="10.5" r="2" /></svg>
          <h2>Hoteles</h2>
          {rates.length > 0 && <span className="count">{rates.length}</span>}
        </div>
        <div className="matrix-legend">
          <span data-seller><i className="lg-dot is-net" />neto</span>
          <span><i className="lg-dot is-sell" />cliente</span>
        </div>
      </div>

      <form onSubmit={submit} className="hr-form">
        <div className="grid grid-form">
          <div>
            <label htmlFor="hdest">Destino (ciudad)</label>
            <input
              id="hdest"
              value={values.destination}
              onChange={(e) => set("destination", e.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="hcountry">País (ISO-2)</label>
            <input
              id="hcountry"
              value={values.countryCode}
              onChange={(e) => set("countryCode", e.target.value.toUpperCase())}
              placeholder="US"
              maxLength={2}
              required
            />
          </div>
          <div>
            <label htmlFor="checkIn">Check-in</label>
            <input
              id="checkIn"
              type="date"
              value={values.checkIn}
              onChange={(e) => set("checkIn", e.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="checkOut">Check-out</label>
            <input
              id="checkOut"
              type="date"
              value={values.checkOut}
              onChange={(e) => set("checkOut", e.target.value)}
              required
            />
          </div>
          <div>
            <label htmlFor="hguests">Huéspedes</label>
            <input
              id="hguests"
              type="number"
              min={1}
              max={12}
              value={values.guests}
              onChange={(e) => set("guests", Number(e.target.value))}
            />
          </div>
          <div>
            <label htmlFor="markup">Markup %</label>
            <input
              id="markup"
              type="number"
              min={0}
              max={100}
              placeholder="default"
              value={values.markupPercent}
              onChange={(e) => set("markupPercent", e.target.value)}
            />
          </div>
        </div>
        <div className="btn-row hr-actions">
          <button type="submit" className="ws-btn-primary" disabled={loading}>
            {loading ? "Buscando…" : "Buscar hoteles"}
          </button>
        </div>
      </form>

      {rates.length > 0 ? (
        <div className="rows">
          {loading && (
            <div className="muted" style={{ padding: "6px 14px", fontSize: 12 }}>
              Buscando opciones adicionales en mayoristas…
            </div>
          )}
          {rates.map((r, idx) => {
            const isSel = r.id === selectedId;
            const taxNotes: string[] = [];
            if (r.taxes?.ivaAgency != null && r.taxes.ivaAgency > 0) {
              taxNotes.push(`IVA ${money(r.taxes.ivaAgency, r.price.currency)}`);
            }
            if (r.taxes?.managementFee != null && r.taxes.managementFee > 0) {
              taxNotes.push(`Gasto gestión ${money(r.taxes.managementFee, r.price.currency)}`);
            }
            if (r.taxes?.rg5617 != null && r.taxes.rg5617 > 0) {
              taxNotes.push(`RG 5617 (ARS) ${money(r.taxes.rg5617, r.price.currency)}`);
            }
            if (r.taxes?.destinationTaxes != null && r.taxes.destinationTaxes > 0) {
              taxNotes.push(`En destino ${money(r.taxes.destinationTaxes, r.price.currency)}`);
            }
            return (
              <div
                key={`${r.id}-${idx}`}
                className={`row ${isSel ? "selected" : ""}`}
                style={{ animationDelay: `${idx * 45}ms` }}
              >
                <div className="row-main hotel-main" onClick={() => onSelect(r)}>
                  <div className="u-minw0">
                    <div className="row-title">
                      <span>{r.hotelName}</span>
                      {r.stars ? (
                        <span className="hr-stars">
                          {"★".repeat(r.stars)}
                        </span>
                      ) : null}
                      {r.provider && (
                        <span
                          className="badge"
                          data-seller
                          title={r.supplier ? `Mayorista: ${hotelProviderLabel(r.provider)} (${r.supplier})` : undefined}
                        >
                          {hotelProviderLabel(r.provider)}
                        </span>
                      )}
                      {r.refundable === false && (
                        <span className="badge is-warn">no reembolsable</span>
                      )}
                      {r.onRequest && (
                        <span className="badge is-warn">bajo petición</span>
                      )}
                    </div>
                    <div className="row-meta">
                      {[r.roomName, r.mealPlan, r.city].filter(Boolean).join(" · ") || "—"}
                    </div>
                    {taxNotes.length > 0 && (
                      <div className="row-meta muted" data-seller style={{ fontSize: 11, marginTop: 2 }}>
                        Aparte: {taxNotes.join(" · ")}
                        {r.suggestedSale != null
                          ? ` · PVP OLA ${money(r.suggestedSale, r.price.currency)}`
                          : ""}
                      </div>
                    )}
                    {r.alsoOffered && r.alsoOffered.length > 0 && (
                      <div className="row-meta muted" data-seller style={{ fontSize: 11, marginTop: 2 }}>
                        También en{" "}
                        {r.alsoOffered
                          .map((alt) => `${hotelProviderLabel(alt.provider)} a ${money(alt.gross, alt.currency)}`)
                          .join(" · ")}
                      </div>
                    )}
                  </div>
                  <div className="pricepair">
                    <div className="col" data-seller>
                      <div className="cap">neto</div>
                      <div className="net">{money(r.price.net, r.price.currency)}</div>
                    </div>
                    <div className="col">
                      <div className="cap accent">cliente</div>
                      <div className="gross">{money(r.price.gross, r.price.currency)}</div>
                    </div>
                  </div>
                  <div className="btn-row" style={{ gap: 6 }}>
                    {r.bookingUrl && (
                      <a
                        href={r.bookingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="ws-btn quiet"
                        data-seller
                        onClick={(e) => e.stopPropagation()}
                        title="Abrir búsqueda prellenada en el portal de OLA Mayorista"
                      >
                        Ver en OLA ↗
                      </a>
                    )}
                    <button
                      type="button"
                      className={isSel ? "ws-btn quiet" : "ws-btn"}
                      data-fly={money(r.price.gross, r.price.currency)}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelect(r);
                      }}
                      title={`Ganancia ${money(r.price.markup, r.price.currency)} (${r.price.markupPercent}%)`}
                    >
                      {isSel ? "✓ En la cotización" : "Agregar"}
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : loading ? (
        <RowsSkeleton rows={3} label="Buscando hoteles" />
      ) : (
        <div className="empty">
          <div className="icon">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 18.5v-11M3.5 12h17v6.5M20.5 12v-1.5a3 3 0 0 0-3-3h-4V12" /><circle cx="8.5" cy="10.5" r="2" /></svg>
          </div>
          <div className="t1">Sin hoteles cargados</div>
          <div className="t2">Las fechas se completan solas con el vuelo de la cotización: elegí el destino y buscá.</div>
        </div>
      )}
    </div>
  );
}
