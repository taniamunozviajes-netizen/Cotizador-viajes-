"use client";

import type { FlightResult } from "@/lib/flights/types";
import type { HotelRate } from "@/lib/hotels/types";
import type { PackageCandidate } from "@/lib/quote/package";
import { legEndpoints, stopsLabel } from "@/lib/flights/format";

function money(n: number, currency: string) {
  return new Intl.NumberFormat("es-AR", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(n);
}

/** Formatea un importe en USD (base del sistema para el paquete). */
function usd(n: number) {
  return money(n, "USD");
}

/**
 * Ganancia en USD de un componente: `priceUsd` es el gross convertido; la fracción
 * markup/gross es unitless, así que markupUsd = priceUsd · (markup/gross). No inventa
 * FX: reusa la conversión que ya trae el componente. null si falta el dato.
 */
function markupUsd(priceUsd: number | null | undefined, gross: number, markup: number): number | null {
  if (typeof priceUsd !== "number" || gross <= 0) return null;
  return (priceUsd * markup) / gross;
}

interface Props {
  flight?: FlightResult | null;
  hotel?: HotelRate | null;
  /** Paquete vuelo+hotel reconciliado en USD (Fase 2), si vuelo y hotel están elegidos. */
  pkg?: PackageCandidate | null;
}

/**
 * Resumen del presupuesto (vuelo + hotel) en pantalla.
 *
 * Con paquete (vuelo vendible + hotel): muestra el TOTAL en USD (base del sistema),
 * el desglose vuelo/hotel, la ganancia de agencia y un aviso si el hotel se buscó con
 * fechas distintas a las del vuelo (`dateMismatch`). Sin paquete: conserva el caso
 * "solo vuelo" / "solo hotel" / vuelo de referencia.
 * NOTA: el export a PDF / HTML copiable queda fuera de esta iteración (pedido).
 */
export default function QuoteSummary({ flight, hotel, pkg }: Props) {
  if (!flight && !hotel) return null;

  // Un vuelo de REFERENCIA (no reservable) no debe cotizarse como vendible.
  const referenceFlight = Boolean(flight && !flight.bookable);
  const sellableFlight = flight && !referenceFlight ? flight : null;

  // Paquete válido: hay vuelo vendible + hotel y el constructor pudo armarlo (USD).
  const usePackage = Boolean(pkg && sellableFlight && hotel);

  return (
    <div className="card pad">
      <div className="card-head" style={{ padding: 0, border: 0, marginBottom: 6 }}>
        <div className="title">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--text-2)" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M12 4v16M8 8h8M8 12h8" /></svg>
          <h2>Presupuesto combinado</h2>
        </div>
      </div>

      {usePackage && pkg && sellableFlight && hotel ? (
        <PackageView pkg={pkg} flight={sellableFlight} hotel={hotel} />
      ) : (
        <SingleView flight={flight} hotel={hotel} referenceFlight={referenceFlight} sellableFlight={sellableFlight} />
      )}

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

/** Vista de paquete vuelo+hotel: todo en USD (base del sistema). */
function PackageView({
  pkg,
  flight,
  hotel,
}: {
  pkg: PackageCandidate;
  flight: FlightResult;
  hotel: HotelRate;
}) {
  const flightUsd = typeof flight.priceUsd === "number" ? flight.priceUsd : null;
  const hotelUsd = typeof hotel.priceUsd === "number" ? hotel.priceUsd : null;
  const flightProfit = markupUsd(flightUsd, flight.priceBreakdown?.gross ?? 0, flight.priceBreakdown?.markup ?? 0);
  const hotelProfit = markupUsd(hotelUsd, hotel.price.gross, hotel.price.markup);
  const profit = (flightProfit ?? 0) + (hotelProfit ?? 0);

  return (
    <>
      {pkg.dateMismatch && (
        <div className="error" style={{ marginTop: 4, marginBottom: 10 }}>
          El hotel se buscó para otras fechas (check-in/out ≠ ida/vuelta del vuelo).
          Reajustá las fechas del hotel para que coincidan con {pkg.checkIn} → {pkg.checkOut}.
        </div>
      )}

      <div className="summary-line">
        <span>
          Vuelo {legEndpoints(flight.outbound).from} → {legEndpoints(flight.outbound).to} ·{" "}
          {flight.outbound.carrier}
          {flight.inbound ? " · ida y vuelta" : ""} · {stopsLabel(flight.outbound.stops)}
        </span>
        <span className="price">{flightUsd !== null ? usd(flightUsd) : "—"}</span>
      </div>

      <div className="summary-line">
        <span>
          Hotel {hotel.hotelName}
          {hotel.roomName ? ` · ${hotel.roomName}` : ""}
          {pkg.nights > 0 ? ` · ${pkg.nights} noche${pkg.nights === 1 ? "" : "s"}` : ""}
        </span>
        <span className="price">{hotelUsd !== null ? usd(hotelUsd) : "—"}</span>
      </div>

      {pkg.currencyNote && (
        <p className="muted" style={{ marginTop: 8 }}>
          {pkg.currencyNote}
        </p>
      )}

      <div className="summary-total">
        <div>
          <div className="cap">Total al cliente (USD)</div>
          {profit > 0 && <div className="sub">Ganancia agencia: {usd(profit)}</div>}
        </div>
        <div className="amount">{usd(pkg.totalUsd)}</div>
      </div>
    </>
  );
}

/** Vista de un solo componente (solo vuelo / solo hotel / vuelo de referencia). */
function SingleView({
  flight,
  hotel,
  referenceFlight,
  sellableFlight,
}: {
  flight?: FlightResult | null;
  hotel?: HotelRate | null;
  referenceFlight: boolean;
  sellableFlight: FlightResult | null;
}) {
  const flightCurrency = sellableFlight?.currency ?? "USD";
  const hotelCurrency = hotel?.price.currency ?? "USD";
  const flightPrice = sellableFlight?.price ?? 0;
  const hotelPrice = hotel?.price.gross ?? 0;
  const profit = (hotel?.price.markup ?? 0) + (sellableFlight?.priceBreakdown?.markup ?? 0);

  // En esta vista hay a lo sumo UN componente vendible (el paquete cubre vuelo+hotel),
  // así que el total es directo, sin el problema de sumar monedas distintas.
  const showFlight = Boolean(sellableFlight);
  const showHotel = Boolean(hotel);
  const total = flightPrice + hotelPrice;
  const totalCurrency = sellableFlight ? flightCurrency : hotelCurrency;

  return (
    <>
      {showFlight && sellableFlight && (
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

      {showHotel && hotel && (
        <div className="summary-line">
          <span>
            Hotel {hotel.hotelName}
            {hotel.roomName ? ` · ${hotel.roomName}` : ""}
          </span>
          <span className="price">{money(hotelPrice, hotelCurrency)}</span>
        </div>
      )}

      {(showFlight || showHotel) && (
        <div className="summary-total">
          <div>
            <div className="cap">Total al cliente</div>
            {profit > 0 && (
              <div className="sub">Ganancia agencia: {money(profit, totalCurrency)}</div>
            )}
          </div>
          <div className="amount">{money(total, totalCurrency)}</div>
        </div>
      )}
    </>
  );
}
