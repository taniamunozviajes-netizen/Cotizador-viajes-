"use client";

import { useEffect, useState } from "react";
import DateField from "@/components/DateField";
import type { CabinClass } from "@/lib/flights/types";

export type FlightSearchMode = "search" | "calendar";

export interface FlightFormValues {
  /** Uno o varios aeropuertos separados por coma, ej. "EZE, AEP". */
  origin: string;
  destination: string;
  departureDate: string;
  returnDate: string;
  roundTrip: boolean;
  adults: number;
  children: number;
  infantsInSeat: number;
  infantsOnLap: number;
  cabinClass: CabinClass;
  maxStops: number | null;
  maxPrice: string;
  allowSelfTransfer: boolean;
  mode: FlightSearchMode;
  /** ± días de flexibilidad en la ida. */
  flexOutDays: number;
  /** ± días de flexibilidad en la vuelta. */
  flexReturnDays: number;
  /** Días de calendario (modo calendario, solo ida). */
  calendarDays: number;
  /** ± días de ventana de salida (Calendario + ida y vuelta = descubrimiento por duración). */
  depFlex: number;
  /** ± noches alrededor de la duración base (descubrimiento por duración). */
  nightsFlex: number;
  /**
   * Submodo del calendario ida/vuelta:
   *  - "month":  explora el MES (ventana de salida hacia adelante × noches min-max, estilo ITA).
   *  - "flex":   afina alrededor de un par ida/vuelta concreto (± días salida / ± noches).
   *  - "matrix": matriz ida×vuelta clásica (filas = fecha ida, columnas = fecha vuelta, ± días).
   */
  calMode: "month" | "flex" | "matrix";
  /** Modo mes: cantidad de días de la ventana de salida hacia adelante. */
  windowDays: number;
  /** Modo mes: mínimo de noches del rango (estilo ITA "7-10"). */
  nightsMin: number;
  /** Modo mes: máximo de noches del rango. */
  nightsMax: number;
  /** Consultar Google Flights (API interna) como precio de referencia. Rápido y gratis. */
  useGflights: boolean;
  /** Consultar itamx (ITA Matrix) como precio de referencia. Profundo pero lento. */
  useItamx: boolean;
  /** Consultar Apify (Google Flights) como precio de referencia. */
  useApify: boolean;
  /** Punto de venta (market) de Ignav. Define región de tarifas y moneda. */
  market: string;
}

interface Props {
  loading: boolean;
  onSearch: (values: FlightFormValues) => void;
  /**
   * Valores para prefilar el formulario (F3: la IA prefila desde el brief). Cada vez
   * que cambia, se mergean sobre los valores actuales sin pisar lo que el humano ya
   * tocó de más (merge superficial). Aditivo: si no se pasa, el form es 100% manual.
   */
  prefill?: Partial<FlightFormValues>;
}

const initial: FlightFormValues = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "",
  returnDate: "",
  roundTrip: false,
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  maxStops: null,
  maxPrice: "",
  allowSelfTransfer: true,
  mode: "search",
  flexOutDays: 0,
  flexReturnDays: 0,
  calendarDays: 30,
  depFlex: 3,
  nightsFlex: 2,
  calMode: "month",
  windowDays: 30,
  nightsMin: 7,
  nightsMax: 10,
  useGflights: true,
  useItamx: false,
  useApify: false,
  market: "US",
};

const CABINS: Array<{ v: CabinClass; label: string }> = [
  { v: "economy", label: "Económica" },
  { v: "premium_economy", label: "Premium Economy" },
  { v: "business", label: "Business" },
  { v: "first", label: "Primera" },
];

/** Puntos de venta (market) de Ignav; cada uno cotiza en su moneda local. */
const MARKETS: Array<{ v: string; label: string }> = [
  { v: "US", label: "Estados Unidos (USD)" },
  { v: "AR", label: "Argentina (ARS)" },
  { v: "ES", label: "España (EUR)" },
  { v: "GB", label: "Reino Unido (GBP)" },
  { v: "BR", label: "Brasil (BRL)" },
  { v: "CL", label: "Chile (CLP)" },
  { v: "MX", label: "México (MXN)" },
  { v: "CO", label: "Colombia (COP)" },
];

/** Cuenta aeropuertos válidos en un campo separado por comas. */
function countCodes(s: string): number {
  return new Set(
    s.split(",").map((c) => c.trim().toUpperCase()).filter(Boolean),
  ).size;
}

export default function SearchForm({ loading, onSearch, prefill }: Props) {
  const [values, setValues] = useState<FlightFormValues>(initial);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // Prefill de la IA (F3): mergea lo interpretado sobre los valores actuales cuando
  // llega un nuevo objeto `prefill`. No pisa el resto de lo que el humano cargó.
  useEffect(() => {
    if (prefill) setValues((v) => ({ ...v, ...prefill }));
  }, [prefill]);

  function set<K extends keyof FlightFormValues>(key: K, value: FlightFormValues[K]) {
    setValues((v) => ({ ...v, [key]: value }));
  }

  // Modo ITA (mes): las noches salen del rango (7-10), NO de una fecha de vuelta.
  // Ahí la vuelta es opcional; solo se exige en modo búsqueda o en "Afinar".
  const monthMode =
    values.mode === "calendar" && values.roundTrip && values.calMode === "month";
  const missingDates =
    !values.departureDate || (values.roundTrip && !values.returnDate && !monthMode);

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (missingDates) return;
    onSearch(values);
  }

  const totalPax =
    values.adults + values.children + values.infantsInSeat + values.infantsOnLap;

  // Estimación de combinaciones (requests a Ignav) en modo búsqueda.
  const combos =
    countCodes(values.origin) *
    countCodes(values.destination) *
    (2 * values.flexOutDays + 1) *
    (values.roundTrip ? 2 * values.flexReturnDays + 1 : 1);

  return (
    <form className="card pad" onSubmit={submit}>
      {/* Modo de búsqueda + cabina */}
      <div
        className="btn-row"
        style={{
          marginTop: 0,
          paddingBottom: 14,
          borderBottom: "1px solid var(--border)",
          gap: 12,
        }}
      >
        <div className="segmented sm">
          <button
            type="button"
            className={values.mode === "search" ? "on" : ""}
            onClick={() => set("mode", "search")}
          >
            Búsqueda
          </button>
          <button
            type="button"
            className={values.mode === "calendar" ? "on" : ""}
            onClick={() => set("mode", "calendar")}
          >
            Calendario
          </button>
        </div>

        <div className="chips">
          {CABINS.map((c) => (
            <button
              key={c.v}
              type="button"
              className={`chip ${values.cabinClass === c.v ? "on" : ""}`}
              onClick={() => set("cabinClass", c.v)}
            >
              {c.label}
            </button>
          ))}
        </div>

        <div className="spacer" style={{ flex: 1 }} />

        <label className="checkbox-row" htmlFor="roundTrip">
          <input
            id="roundTrip"
            type="checkbox"
            checked={values.roundTrip}
            onChange={(e) => set("roundTrip", e.target.checked)}
          />
          Ida y vuelta
        </label>
      </div>

      <div className="grid grid-form" style={{ paddingTop: 16 }}>
        <div>
          <label htmlFor="origin">Origen (IATA)</label>
          <input
            id="origin"
            value={values.origin}
            onChange={(e) => set("origin", e.target.value.toUpperCase())}
            placeholder="EZE, AEP"
            required
          />
        </div>
        <div>
          <label htmlFor="destination">Destino (IATA)</label>
          <input
            id="destination"
            value={values.destination}
            onChange={(e) => set("destination", e.target.value.toUpperCase())}
            placeholder="MIA, FLL"
            required
          />
        </div>
        <DateField
          id="departureDate"
          label={values.mode === "calendar" ? "Desde (fecha ida)" : "Fecha de ida"}
          value={values.departureDate}
          onChange={(v) => {
            set("departureDate", v);
            // Si la vuelta queda antes de la nueva ida, la limpiamos.
            if (values.returnDate && values.returnDate < v) set("returnDate", "");
          }}
          placeholder="Fecha de ida"
        />
        <DateField
          id="returnDate"
          label={monthMode ? "Fecha de vuelta (no aplica en modo mes)" : "Fecha de vuelta"}
          value={monthMode ? "" : values.returnDate}
          onChange={(v) => set("returnDate", v)}
          min={values.departureDate || undefined}
          disabled={!values.roundTrip || monthMode}
          placeholder={
            monthMode
              ? "La define el rango de noches"
              : values.roundTrip
                ? "Fecha de vuelta"
                : "Solo ida"
          }
        />
      </div>
      <p className="muted" style={{ marginTop: 8 }}>
        Podés poner varios aeropuertos separados por coma (ej. <code>EZE, AEP</code>).
      </p>

      <div className="btn-row" style={{ marginTop: 12 }}>
        {values.mode === "search" && (
          <>
            <label className="checkbox-row" htmlFor="flexOutDays">
              <span>± días ida</span>
              <input
                id="flexOutDays"
                type="number"
                min={0}
                max={3}
                style={{ width: 60 }}
                value={values.flexOutDays}
                onChange={(e) => set("flexOutDays", Number(e.target.value))}
              />
            </label>
            {values.roundTrip && (
              <label className="checkbox-row" htmlFor="flexReturnDays">
                <span>± días vuelta</span>
                <input
                  id="flexReturnDays"
                  type="number"
                  min={0}
                  max={3}
                  style={{ width: 60 }}
                  value={values.flexReturnDays}
                  onChange={(e) => set("flexReturnDays", Number(e.target.value))}
                />
              </label>
            )}
          </>
        )}

        {values.mode === "calendar" && !values.roundTrip && (
          <label className="checkbox-row" htmlFor="calendarDays">
            <span>días de calendario</span>
            <input
              id="calendarDays"
              type="number"
              min={7}
              max={60}
              style={{ width: 72 }}
              value={values.calendarDays}
              onChange={(e) => set("calendarDays", Number(e.target.value))}
            />
          </label>
        )}

        {values.mode === "calendar" && values.roundTrip && (
          <>
            <label className="checkbox-row" htmlFor="calMode">
              <span>Explorar</span>
              <select
                id="calMode"
                style={{ width: 150 }}
                value={values.calMode}
                onChange={(e) => set("calMode", e.target.value as "month" | "flex" | "matrix")}
              >
                <option value="month">El mes (ITA)</option>
                <option value="flex">Afinar fechas</option>
                <option value="matrix">Matriz ida×vuelta</option>
              </select>
            </label>

            {values.calMode === "matrix" ? (
              <label className="checkbox-row" htmlFor="depFlexMatrix">
                <span>± días (grilla)</span>
                <input
                  id="depFlexMatrix"
                  type="number"
                  min={0}
                  max={5}
                  style={{ width: 60 }}
                  value={values.depFlex}
                  onChange={(e) => set("depFlex", Math.max(0, Math.min(5, Number(e.target.value) || 0)))}
                />
              </label>
            ) : values.calMode === "month" ? (
              <>
                <label className="checkbox-row" htmlFor="windowDays">
                  <span>Ventana de salida (días)</span>
                  <input
                    id="windowDays"
                    type="number"
                    min={7}
                    max={60}
                    style={{ width: 64 }}
                    value={values.windowDays}
                    onChange={(e) => set("windowDays", Math.max(7, Math.min(60, Number(e.target.value) || 30)))}
                  />
                </label>
                <div className="checkbox-row" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                  <span>Noches</span>
                  <input
                    id="nightsMin"
                    aria-label="Noches mínimas"
                    type="number"
                    min={1}
                    max={60}
                    style={{ width: 52 }}
                    value={values.nightsMin}
                    onChange={(e) => set("nightsMin", Math.max(1, Math.min(60, Number(e.target.value) || 1)))}
                  />
                  <span>a</span>
                  <input
                    id="nightsMax"
                    aria-label="Noches máximas"
                    type="number"
                    min={1}
                    max={60}
                    style={{ width: 52 }}
                    value={values.nightsMax}
                    onChange={(e) => set("nightsMax", Math.max(1, Math.min(60, Number(e.target.value) || 1)))}
                  />
                </div>
              </>
            ) : (
              <>
                <label className="checkbox-row" htmlFor="depFlex">
                  <span>± días salida</span>
                  <input
                    id="depFlex"
                    type="number"
                    min={0}
                    max={5}
                    style={{ width: 60 }}
                    value={values.depFlex}
                    onChange={(e) => set("depFlex", Math.max(0, Math.min(5, Number(e.target.value) || 0)))}
                  />
                </label>
                <label className="checkbox-row" htmlFor="nightsFlex">
                  <span>± noches</span>
                  <input
                    id="nightsFlex"
                    type="number"
                    min={0}
                    max={4}
                    style={{ width: 60 }}
                    value={values.nightsFlex}
                    onChange={(e) => set("nightsFlex", Math.max(0, Math.min(4, Number(e.target.value) || 0)))}
                  />
                </label>
              </>
            )}
          </>
        )}

        <button type="button" className="link" onClick={() => setShowAdvanced((s) => !s)}>
          {showAdvanced ? "Ocultar opciones avanzadas" : "Opciones avanzadas"}
        </button>
      </div>

      {values.mode === "search" && combos > 1 && (
        <p className="muted" style={{ marginTop: 4 }}>
          Esta búsqueda combinará <strong>{combos}</strong> consulta(s) a Ignav
          {combos > 60 ? " (se recortará a 60; achicá aeropuertos o días)" : ""}.
        </p>
      )}

      {values.mode === "calendar" && (
        <p className="muted" style={{ marginTop: 4 }}>
          {values.roundTrip
            ? values.calMode === "month"
              ? "Modo mes (estilo ITA): explora salida × duración en toda la ventana (desde la fecha de ida, N días) con noches en el rango elegido. La vuelta no hace falta. Muestra el ida×vuelta más barato de cada combinación."
              : values.calMode === "matrix"
                ? "Matriz ida×vuelta: grilla clásica con filas = fechas de ida y columnas = fechas de vuelta (± días alrededor del par elegido). Cada celda es el par más barato. Necesita ida y vuelta."
                : "Modo afinar: alrededor del par ida/vuelta elegido explora ± días de salida y ± noches. Ideal cuando ya tenés fechas casi fijas."
            : "Solo ida: se muestra un calendario de fechas de referencia."}{" "}
          Al elegir se confirma con una búsqueda real.
        </p>
      )}

      {values.mode === "search" && (
        <div className="btn-row" style={{ marginTop: 8, gap: 16, alignItems: "center" }}>
          <span className="muted">Precios de referencia (Google Flights):</span>
          <label className="checkbox-row" htmlFor="useGflights">
            <input
              id="useGflights"
              type="checkbox"
              checked={values.useGflights}
              onChange={(e) => set("useGflights", e.target.checked)}
            />
            Google Flights
          </label>
          <label className="checkbox-row" htmlFor="useItamx">
            <input
              id="useItamx"
              type="checkbox"
              checked={values.useItamx}
              onChange={(e) => set("useItamx", e.target.checked)}
            />
            ITA Matrix
          </label>
          <label className="checkbox-row" htmlFor="useApify">
            <input
              id="useApify"
              type="checkbox"
              checked={values.useApify}
              onChange={(e) => set("useApify", e.target.checked)}
            />
            Apify
          </label>
          {combos > 4 && (values.useGflights || values.useItamx || values.useApify) && (
            <span className="muted">
              (solo se consultan en búsquedas simples; con muchas combinaciones se omiten)
            </span>
          )}
        </div>
      )}

      {/* Controles avanzados */}
      {showAdvanced && (
        <div className="advanced">
          <div className="grid grid-form">
            <div>
              <label htmlFor="adults">Adultos (18+)</label>
              <input id="adults" type="number" min={1} max={9} value={values.adults}
                onChange={(e) => set("adults", Number(e.target.value))} />
            </div>
            <div>
              <label htmlFor="children">Niños (2-11)</label>
              <input id="children" type="number" min={0} max={9} value={values.children}
                onChange={(e) => set("children", Number(e.target.value))} />
            </div>
            <div>
              <label htmlFor="infseat">Bebés en asiento</label>
              <input id="infseat" type="number" min={0} max={9} value={values.infantsInSeat}
                onChange={(e) => set("infantsInSeat", Number(e.target.value))} />
            </div>
            <div>
              <label htmlFor="inflap">Bebés en falda</label>
              <input id="inflap" type="number" min={0} max={9} value={values.infantsOnLap}
                onChange={(e) => set("infantsOnLap", Number(e.target.value))} />
            </div>
          </div>
          <div className="grid grid-form" style={{ marginTop: 12 }}>
            <div>
              <label htmlFor="maxstops">Escalas máximas</label>
              <select
                id="maxstops"
                value={values.maxStops ?? "any"}
                onChange={(e) =>
                  set("maxStops", e.target.value === "any" ? null : Number(e.target.value))
                }
              >
                <option value="any">Sin límite</option>
                <option value="0">Directo</option>
                <option value="1">Hasta 1</option>
                <option value="2">Hasta 2</option>
              </select>
            </div>
            <div>
              <label htmlFor="maxprice">Precio máximo</label>
              <input id="maxprice" type="number" min={0} placeholder="—" value={values.maxPrice}
                onChange={(e) => set("maxPrice", e.target.value)} />
            </div>
            <div style={{ display: "flex", alignItems: "flex-end" }}>
              <label className="checkbox-row" htmlFor="allowSelfTransfer">
                <input
                  id="allowSelfTransfer"
                  type="checkbox"
                  checked={values.allowSelfTransfer}
                  onChange={(e) => set("allowSelfTransfer", e.target.checked)}
                />
                Permitir autoconexión
              </label>
            </div>
          </div>
          <div className="grid grid-form" style={{ marginTop: 12 }}>
            <div>
              <label htmlFor="market">Punto de venta (mercado)</label>
              <select
                id="market"
                value={values.market}
                onChange={(e) => set("market", e.target.value)}
              >
                {MARKETS.map((m) => (
                  <option key={m.v} value={m.v}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="muted" style={{ marginTop: 8 }}>
            El punto de venta cambia la región de tarifas en <strong>todos</strong> los
            proveedores (Ignav, Google Flights e ITA Matrix, que ahora usa la ciudad de venta
            correspondiente). A veces una región distinta tiene tarifas más baratas para la
            misma ruta (ej. EE.UU. suele ser ~US$100 más barato que la local).
          </p>
          <p className="muted" style={{ marginTop: 8 }}>{totalPax} pasajero(s) en total.</p>
        </div>
      )}

      <div className="btn-row" style={{ marginTop: 16, justifyContent: "flex-end", alignItems: "center", gap: 12 }}>
        {missingDates && (
          <span className="muted">
            {!values.departureDate ? "Elegí la fecha de ida" : "Elegí la fecha de vuelta"}
          </span>
        )}
        <button type="submit" disabled={loading || missingDates}>
          {loading ? "Buscando…" : "Buscar vuelos"}
        </button>
      </div>
    </form>
  );
}
