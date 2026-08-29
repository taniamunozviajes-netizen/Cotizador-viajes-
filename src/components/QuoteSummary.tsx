"use client";

import type { FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";
import { legEndpoints, stopsLabel } from "@/lib/flights/format";

function money(n: number, currency: string) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(n);
}

interface Props {
  flight?: FlightResult | null;
  hotel?: HotelRate | null;
}

/**
 * Resumen del presupuesto (vuelo + hotel) en pantalla.
 * NOTA: el export a PDF / HTML copiable queda fuera de esta iteración (pedido
 * del usuario). Este componente muestra el resumen combinado y la ganancia.
 */
export default function QuoteSummary({ flight, hotel }: Props) {
  if (!flight && !hotel) return null;

  // Un vuelo de REFERENCIA (no reservable) no debe cotizarse como vendible.
  const referenceFlight = Boolean(flight && !flight.bookable);
  const sellableFlight = flight && !referenceFlight ? flight : null;

  const flightCurrency = sellableFlight?.currency ?? "USD";
  const hotelCurrency = hotel?.price.currency ?? "USD";
  const flightPrice = sellableFlight?.price ?? 0;
  const hotelPrice = hotel?.price.gross ?? 0;
  // Ganancia = markup del hotel + markup del vuelo (si el vuelo es vendible).
  const profit = (hotel?.price.markup ?? 0) + (sellableFlight?.priceBreakdown?.markup ?? 0);
  // Si vuelo y hotel vienen en la MISMA moneda, sumamos un total. Si difieren
  // (Ignav a veces devuelve otra moneda), no sumamos: mostramos cada uno.
  const sameCurrency = !sellableFlight || !hotel || flightCurrency === hotelCurrency;
  const total = flightPrice + hotelPrice;
  const totalCurrency = sellableFlight ? flightCurrency : hotelCurrency;

  return (
    <div className="card pad">
      <div className="card-head" style={{ padding: 0, border: 0, marginBottom: 6 }}>
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v16M8 8h8M8 12h8" /></svg>
          <h2>Presupuesto combinado</h2>
        </div>
      </div>

      {sellableFlight && (
        <div className="summary-line">
          <span>
            Vuelo {legEndpoints(sellableFlight.outbound).from} →{" "}
            {legEndpoints(sellableFlight.outbound).to} · {sellableFlight.outbound.carrier}
            {sellableFlight.inbound ? " · ida y vuelta" : ""} ·{" "}
            {stopsLabel(sellableFlight.outbound.stops)}
          </span>
          <span className="price">{money(flightPrice, flightCurrency)}</span>
        </div>
      )}

      {referenceFlight && (
        <p className="muted" style={{ marginTop: 8 }}>
          El vuelo seleccionado es un <strong>precio de referencia</strong> (no reservable) y no se
          incluye en el total. Elegí un vuelo de Ignav para cotizarlo.
        </p>
      )}

      {hotel && (
        <div className="summary-line">
          <span>
            Hotel {hotel.hotelName}
            {hotel.roomName ? ` · ${hotel.roomName}` : ""}
          </span>
          <span className="price">{money(hotelPrice, hotelCurrency)}</span>
        </div>
      )}

      {(sellableFlight || hotel) &&
        (sameCurrency ? (
          <div className="summary-total">
            <div>
              <div className="cap">Total al cliente</div>
              {profit > 0 && (
                <div className="sub">Ganancia agencia: {money(profit, totalCurrency)}</div>
              )}
            </div>
            <div className="amount">{money(total, totalCurrency)}</div>
          </div>
        ) : (
          <p className="muted" style={{ marginTop: 12 }}>
            El vuelo ({flightCurrency}) y el hotel ({hotelCurrency}) están en monedas
            distintas, no se suman automáticamente.
          </p>
        ))}

      {sellableFlight?.bookingUrl && (
        <p style={{ marginTop: 14 }}>
          <a href={sellableFlight.bookingUrl} target="_blank" rel="noopener noreferrer">
            Link de reserva del vuelo ↗
          </a>
        </p>
      )}

      <p className="muted" style={{ marginTop: 14 }}>
        El export a PDF / texto copiable se agregará en una próxima iteración.
      </p>
    </div>
  );
}
