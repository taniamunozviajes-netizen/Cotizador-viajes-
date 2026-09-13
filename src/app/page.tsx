"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import SearchForm, { type FlightFormValues } from "@/components/SearchForm";
import TripBrief from "@/components/TripBrief";
import ResearchResults, { type ResearchResponse, type RefineTurn } from "@/components/ResearchResults";
import ResearchRunner from "@/components/ResearchRunner";
import type { ResearchStep, DirectorPlan } from "@/lib/quote/researchDirector";
import { refineIntent } from "@/lib/quote/refineIntent";
import FlightResults from "@/components/FlightResults";
import ScoringPanel from "@/components/ScoringPanel";
import FlightCalendar from "@/components/FlightCalendar";
import DiscoveryGrid from "@/components/DiscoveryGrid";
import FlightMatrix from "@/components/FlightMatrix";
import GridInsight from "@/components/GridInsight";
import HotelResults, { type HotelFormValues } from "@/components/HotelResults";
import QuoteSummary from "@/components/QuoteSummary";
import SavedQuotes from "@/components/SavedQuotes";
import { QuoteProvider, useQuote } from "@/lib/quote/context";
import { planSearch } from "@/lib/quote/planSearch";
import { planToFormValues } from "@/lib/quote/planToForm";
import type { QuoteIntent } from "@/lib/quote/session";
import { itemFromFlight, itemFromHotel } from "@/lib/quote/v2/items";
import { migrateSession } from "@/lib/quote/v2/migrate";
import {
  activeOption,
  selectedFlight as selectedFlightOf,
  selectedHotel as selectedHotelOf,
} from "@/lib/quote/v2/selectors";
import type { ResearchDisplay } from "@/lib/quote/researchPool";
import type { BookingOption, FlightResult } from "@/lib/flights/types";
import type { MultiSearchResult } from "@/lib/flights/multiSearch";
import type { FlightCalendarResult } from "@/lib/flights/calendar";
import {
  applyVerification,
  type DiscoveryGrid as DiscoveryGridResult,
  type VerifiedCell,
} from "@/lib/flights/discovery";
import type { FlightMatrixResult } from "@/lib/flights/matrix";
import type { HotelRate } from "@/lib/hotels/types";

/** Toma el primer código IATA de un campo separado por comas. */
function firstCode(s: string): string {
  return (s.split(",")[0] ?? "").trim().toUpperCase();
}

/** Fusiona listas de vuelos, deduplica por id y ordena por precio ascendente. */
function mergeFlights(a: FlightResult[], b: FlightResult[]): FlightResult[] {
  const map = new Map<string, FlightResult>();
  for (const r of [...a, ...b]) map.set(r.id, r);
  return [...map.values()].sort((x, y) => x.price - y.price);
}

/** Suma días a una fecha YYYY-MM-DD (UTC) y devuelve YYYY-MM-DD. */
function shiftDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + days);
  return dt.toISOString().slice(0, 10);
}

/** Días entre dos fechas YYYY-MM-DD (para conservar el largo del viaje). */
function daysBetween(a: string, b: string): number {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86_400_000);
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.error?.message ?? "Ocurrió un error inesperado.";
    throw new Error(msg);
  }
  return data as T;
}

/** Header sticky: marca, margen global y toggle de tema. */
function Header({
  markup,
  onMarkup,
  theme,
  onToggleTheme,
}: {
  markup: number;
  onMarkup: (n: number) => void;
  theme: "light" | "dark";
  onToggleTheme: () => void;
}) {
  return (
    <header className="app-header">
      <div className="brand">TRAVEL ONE</div>
      <div className="spacer" />

      <div className="markup-control">
        <span className="label">Margen global</span>
        <button
          type="button"
          className="icon-btn sm"
          aria-label="Bajar margen"
          onClick={() => onMarkup(Math.max(0, markup - 1))}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M5 12h14" /></svg>
        </button>
        <div className="value mono">{markup}%</div>
        <button
          type="button"
          className="icon-btn sm"
          aria-label="Subir margen"
          onClick={() => onMarkup(Math.min(100, markup + 1))}
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>
        </button>
      </div>

      <Link href="/configuracion" className="icon-btn" aria-label="Configuración" title="Configuración">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>
      </Link>

      <button
        type="button"
        className="icon-btn"
        aria-label="Cambiar tema"
        onClick={onToggleTheme}
      >
        {theme === "dark" ? "☀" : "☾"}
      </button>
    </header>
  );
}

/** Default de margen de agencia (base del QuoteSession y del panel de hoteles). */
const DEFAULT_MARKUP = 25;

export default function Home() {
  return (
    <QuoteProvider defaultMarkupPercent={DEFAULT_MARKUP}>
      <HomeInner />
    </QuoteProvider>
  );
}

function HomeInner() {
  // Estado de cotización central (vuelo/hotel/paquete + markup). Reemplaza los
  // slots sueltos selectedFlight/selectedHotel/globalMarkup (Fase 1, aditivo).
  const { session, dispatch } = useQuote();
  const option = activeOption(session);
  const selectedFlight = selectedFlightOf(session);
  const selectedHotel = selectedHotelOf(session);
  const globalMarkup = option.markupPercent;
  // Elegir un vuelo/hotel lo agrega a la opción activa como ítem (modelo v2). El
  // vuelo reemplaza al anterior; el hotel también en este flujo simple (1 hotel).
  const selectFlight = useCallback(
    (f: FlightResult | null) => {
      if (!f) return dispatch({ type: "REMOVE_KIND", kind: "flight" });
      const v = lastSearchRef.current;
      const pax = v
        ? { adults: v.adults, children: v.children, infantsInSeat: v.infantsInSeat, infantsOnLap: v.infantsOnLap }
        : session.pax;
      dispatch({ type: "SET_PAX", pax });
      dispatch({ type: "ADD_ITEM", item: itemFromFlight(f, { pax, optionMarkup: option.markupPercent }) });
    },
    [dispatch, option.markupPercent, session.pax],
  );
  const selectHotel = useCallback(
    (h: HotelRate | null) => {
      if (!h) return dispatch({ type: "REMOVE_KIND", kind: "hotel" });
      dispatch({
        type: "ADD_ITEM",
        mode: "replace-kind",
        item: itemFromHotel(h, { search: session.hotelSearch, optionMarkup: option.markupPercent }),
      });
    },
    [dispatch, option.markupPercent, session.hotelSearch],
  );
  // Recuperar una cotización guardada: reemplaza el estado entero (migrado a v2).
  const recoverSession = useCallback(
    (s: unknown) => dispatch({ type: "HYDRATE", session: migrateSession(s, DEFAULT_MARKUP) }),
    [dispatch],
  );
  const setGlobalMarkup = useCallback(
    (n: number) => dispatch({ type: "SET_OPTION_MARKUP", percent: n }),
    [dispatch],
  );

  const [flightLoading, setFlightLoading] = useState(false);
  const [refLoading, setRefLoading] = useState(false);
  const [hotelLoading, setHotelLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Secuencia de búsqueda: invalida resultados de referencia de búsquedas viejas.
  const searchSeq = useRef(0);
  // Form usado en la última búsqueda de calendario (para re-buscar al elegir un día).
  const calendarFormRef = useRef<FlightFormValues | null>(null);
  // Contexto de la última búsqueda (pax, cabina, market) para resolver links de
  // reserva de fuentes que re-ejecutan la búsqueda (gflights).
  const lastSearchRef = useRef<FlightFormValues | null>(null);

  // Prefill del SearchForm desde el brief interpretado por la IA (F3). Cuando el
  // TripBrief planifica una búsqueda, prefila el form avanzado para "afinar a mano".
  const [prefill, setPrefill] = useState<Partial<FlightFormValues> | undefined>(undefined);

  // Research a lo ancho (comparar destinos). Separado del flujo de búsqueda simple.
  const [research, setResearch] = useState<ResearchResponse | null>(null);
  const [researchLoading, setResearchLoading] = useState(false);
  // Fase 2: bot en vivo (pasos por SSE + causa de parada).
  const [researchSteps, setResearchSteps] = useState<ResearchStep[]>([]);
  const [researchStreaming, setResearchStreaming] = useState(false);
  const [researchStoppedBy, setResearchStoppedBy] = useState<ResearchResponse["stoppedBy"] | null>(null);
  // Hilo de refinamiento conversacional (chat) sobre el research.
  const [refineThread, setRefineThread] = useState<RefineTurn[]>([]);
  // Fase 3: orquestación ADAPTATIVA (la IA elige la próxima palanca). Opt-in, se
  // recuerda para los refinamientos. No es default (se mide antes de promover).
  const [researchDirected, setResearchDirected] = useState(false);
  const [researchPlan, setResearchPlan] = useState<DirectorPlan | null>(null);
  // Chat del research pensando una respuesta de análisis (no re-corre el bot).
  const [researchChatBusy, setResearchChatBusy] = useState(false);

  const [flights, setFlights] = useState<FlightResult[]>([]);
  // true una vez que corrió al menos una búsqueda de vuelos (para distinguir
  // "todavía no buscaste" de "buscaste y no hubo resultados").
  const [flightSearched, setFlightSearched] = useState(false);
  const [searchInfo, setSearchInfo] = useState<string | null>(null);
  const [calendar, setCalendar] = useState<FlightCalendarResult | null>(null);
  const [discovery, setDiscovery] = useState<DiscoveryGridResult | null>(null);
  const [matrix, setMatrix] = useState<FlightMatrixResult | null>(null);
  const [hotels, setHotels] = useState<HotelRate[]>([]);

  // Proveedores RESERVABLES habilitados (Ignav + LiteAPI si está activo). Se
  // resuelve del server (respeta el panel de configuración). Default: Ignav.
  const bookableProvidersRef = useRef<string[]>(["ignav"]);
  useEffect(() => {
    fetch("/api/flights/providers", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { providers?: Array<{ id: string; bookable: boolean }> }) => {
        const ids = (d.providers ?? []).filter((p) => p.bookable).map((p) => p.id);
        if (ids.length) bookableProvidersRef.current = ids;
      })
      .catch(() => {});
  }, []);

  // Tema (persistido). El margen global vive ahora en el QuoteSession.
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    const saved = (localStorage.getItem("to-theme") as "light" | "dark") || "light";
    setTheme(saved);
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((t) => {
      const next = t === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try {
        localStorage.setItem("to-theme", next);
      } catch {}
      return next;
    });
  }, []);

  // Carga las opciones de reserva de un itinerario.
  // - Ignav (reservable): solo con la referencia.
  // - gflights (referencia): manda el contexto de búsqueda reconstruido desde el
  //   itinerario (ruta/fechas) + la última búsqueda (pax/cabina/market), para que
  //   el sidecar re-ejecute la búsqueda y resuelva los links reales de OTA.
  async function loadBookingOptions(flight: FlightResult): Promise<BookingOption[]> {
    const last = lastSearchRef.current;
    const outSegs = flight.outbound.segments;
    const search =
      flight.provider === "gflights" && last
        ? {
            origin: outSegs[0]?.from,
            destination: outSegs[outSegs.length - 1]?.to,
            departureDate: (outSegs[0]?.departsAt ?? "").slice(0, 10),
            returnDate: flight.inbound
              ? (flight.inbound.segments[0]?.departsAt ?? "").slice(0, 10) || undefined
              : undefined,
            adults: last.adults,
            children: last.children,
            infantsInSeat: last.infantsInSeat,
            infantsOnLap: last.infantsOnLap,
            cabinClass: last.cabinClass,
            maxStops: last.maxStops,
            market: last.market,
            currency: flight.currency,
          }
        : undefined;

    const { options } = await postJson<{ options: BookingOption[] }>(
      "/api/flights/booking-link",
      { provider: flight.provider, ref: flight.providerRef ?? flight.ignavId, search },
    );
    return options;
  }

  // Grilla "mes × noches" en STREAMING (Fase 0): pinta la grilla de referencia
  // apenas llega y va "encendiendo" las celdas confirmadas a medida que el server
  // las verifica. Nunca un spinner que timeoutea. Lanza si el server manda `error`.
  async function runDiscoveryStream(body: Record<string, unknown>) {
    const res = await fetch("/api/flights/discovery?stream=true", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data?.error?.message ?? "No se pudo armar la grilla.");
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split("\n\n");
      buffer = chunks.pop() ?? "";
      for (const chunk of chunks) {
        const evLine = chunk.split("\n").find((l) => l.startsWith("event:"));
        const dataLine = chunk.split("\n").find((l) => l.startsWith("data:"));
        if (!evLine || !dataLine) continue;
        const event = evLine.slice(6).trim();
        const payload = JSON.parse(dataLine.slice(5).trim());
        if (event === "grid" || event === "result") {
          setDiscovery(payload as DiscoveryGridResult);
        } else if (event === "cell") {
          // Superpone la celda confirmada sobre la grilla actual (recalcula agregados).
          setDiscovery((prev) => (prev ? applyVerification(prev, [payload as VerifiedCell]) : prev));
        } else if (event === "error") {
          throw new Error(payload?.error?.message ?? "Error al armar la grilla.");
        }
      }
    }
  }

  async function searchFlights(v: FlightFormValues) {
    lastSearchRef.current = v; // contexto para resolver links de reserva
    const seq = (searchSeq.current += 1); // invalida referencias pendientes
    setError(null);
    setFlightLoading(true);
    setRefLoading(false);
    setFlights([]);
    setSearchInfo(null);
    setCalendar(null);
    setDiscovery(null);
    setMatrix(null);
    const advanced = {
      adults: v.adults,
      children: v.children,
      infantsInSeat: v.infantsInSeat,
      infantsOnLap: v.infantsOnLap,
      cabinClass: v.cabinClass,
      maxStops: v.maxStops,
      maxPrice: v.maxPrice === "" ? null : Number(v.maxPrice),
      allowSelfTransfer: v.allowSelfTransfer,
      // Punto de venta (Ignav): define región de tarifas y moneda.
      market: v.market,
    };
    try {
      if (v.mode === "calendar") {
        // El calendario es de un solo aeropuerto: tomamos el primero de cada campo.
        calendarFormRef.current = v; // para re-buscar al elegir un día/celda
        if (v.roundTrip && v.calMode === "month") {
          // Ida y vuelta, modo MES (ITA): ventana de salida × rango de noches.
          // STREAMING: la grilla aparece progresivamente (Fase 0).
          await runDiscoveryStream({
            ...advanced,
            origin: firstCode(v.origin),
            destination: firstCode(v.destination),
            departureDate: v.departureDate,
            returnDate: v.returnDate || undefined,
            startDate: v.departureDate,
            windowDays: v.windowDays,
            nightsMin: v.nightsMin,
            nightsMax: v.nightsMax,
          });
        } else if (v.roundTrip && v.calMode === "matrix" && v.returnDate) {
          // Ida y vuelta, modo MATRIZ ida×vuelta clásica (filas ida × columnas vuelta).
          const result = await postJson<FlightMatrixResult>("/api/flights/matrix", {
            ...advanced,
            origin: firstCode(v.origin),
            destination: firstCode(v.destination),
            departureDate: v.departureDate,
            returnDate: v.returnDate,
            outFlex: v.depFlex,
            retFlex: v.depFlex,
          });
          setMatrix(result);
        } else if (v.roundTrip && v.returnDate) {
          // Ida y vuelta, modo AFINAR (±flex): grilla salida × noches de vecindad.
          const result = await postJson<DiscoveryGridResult>("/api/flights/discovery", {
            ...advanced,
            origin: firstCode(v.origin),
            destination: firstCode(v.destination),
            departureDate: v.departureDate,
            returnDate: v.returnDate,
            depFlex: v.depFlex,
            nightsFlex: v.nightsFlex,
          });
          setDiscovery(result);
        } else {
          // Solo ida → calendario 1-D (tira de fechas).
          const result = await postJson<FlightCalendarResult>("/api/flights/calendar", {
            ...advanced,
            origin: firstCode(v.origin),
            destination: firstCode(v.destination),
            departureDate: v.departureDate,
            returnDate: undefined,
            days: v.calendarDays,
          });
          setCalendar(result);
        }
      } else {
        // Cuerpo común de la búsqueda combinada.
        const baseBody = {
          ...advanced,
          origins: v.origin,
          destinations: v.destination,
          departureDate: v.departureDate,
          returnDate: v.roundTrip && v.returnDate ? v.returnDate : undefined,
          flexOutDays: v.flexOutDays,
          flexReturnDays: v.roundTrip ? v.flexReturnDays : 0,
        };

        // 1) Vuelos RESERVABLES (Ignav + LiteAPI si está activo): se muestran
        //    de inmediato. Gana el más barato en la lista fusionada.
        const result = await postJson<MultiSearchResult>("/api/flights", {
          ...baseBody,
          providers: bookableProvidersRef.current,
        });
        setFlights(result.results);
        setFlightSearched(true);
        if (result.combosRun > 1 || result.capped) {
          setSearchInfo(
            `${result.results.length} itinerarios de ${result.combosRun} combinación(es)` +
              (result.combosFailed ? `, ${result.combosFailed} sin resultados` : "") +
              (result.capped ? ` — recortado al tope de combinaciones` : ""),
          );
        }

        // 2) Precios de REFERENCIA (itamx/Apify): lentos, se cargan aparte y se
        //    agregan cuando llegan, SIN bloquear los resultados de Ignav.
        const refProviders = [
          ...(v.useGflights ? ["gflights"] : []),
          ...(v.useItamx ? ["itamx"] : []),
          ...(v.useApify ? ["apify-gflights"] : []),
        ];
        if (refProviders.length) {
          setRefLoading(true);
          postJson<MultiSearchResult>("/api/flights", { ...baseBody, providers: refProviders })
            .then((ref) => {
              if (seq !== searchSeq.current) return; // hubo otra búsqueda después
              setFlights((prev) => mergeFlights(prev, ref.results));
            })
            .catch(() => {
              /* la referencia es best-effort: su fallo no rompe la búsqueda */
            })
            .finally(() => {
              if (seq === searchSeq.current) setRefLoading(false);
            });
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al buscar vuelos.");
    } finally {
      setFlightLoading(false);
    }
  }

  // Al elegir un día del calendario: corremos una BÚSQUEDA COMPLETA de esa fecha
  // (Ignav reservable + referencia), para ver todas las opciones — no solo el
  // precio de referencia más barato que muestra la celda.
  function pickCalendarDay(date: string, _flight: FlightResult) {
    const base = calendarFormRef.current;
    if (!base) {
      // Sin contexto del calendario: mostramos al menos el vuelo de la celda.
      selectFlight(_flight);
      setFlights([_flight]);
      return;
    }
    const stay =
      base.roundTrip && base.returnDate
        ? daysBetween(base.departureDate, base.returnDate)
        : 0;
    const v: FlightFormValues = {
      ...base,
      mode: "search",
      origin: firstCode(base.origin),
      destination: firstCode(base.destination),
      departureDate: date,
      returnDate: stay ? shiftDateStr(date, stay) : "",
      flexOutDays: 0,
      flexReturnDays: 0,
    };
    void searchFlights(v); // limpia el calendario y muestra los resultados del día
  }

  // Al elegir una celda de la grilla salida×duración: búsqueda COMPLETA de esa
  // combinación (salida, vuelta).
  function pickDiscoveryCell(departureDate: string, returnDate: string) {
    const base = calendarFormRef.current;
    if (!base) return;
    const v: FlightFormValues = {
      ...base,
      mode: "search",
      roundTrip: true,
      origin: firstCode(base.origin),
      destination: firstCode(base.destination),
      departureDate,
      returnDate,
      flexOutDays: 0,
      flexReturnDays: 0,
    };
    void searchFlights(v); // limpia la grilla y muestra los resultados de la combinación
  }

  // Elegir una celda de la matriz ida×vuelta = cotizar ese par (misma lógica que discovery).
  function pickMatrixCell(outboundDate: string, returnDate: string) {
    pickDiscoveryCell(outboundDate, returnDate);
  }

  // Research a lo ancho EN VIVO (Fase 2): el bot corre un ladder de estrategias y emite
  // pasos por SSE. Los pasos se pintan en ResearchRunner; el pool final en ResearchResults.
  // No toca el flujo de búsqueda simple; sus resultados viven en su propio panel.
  // Disparo FRESCO desde el front-door (resetea el hilo de refinamiento).
  function runResearch(intent: QuoteIntent, _hybrid: boolean) {
    setRefineThread([]);
    // El disparo desde el front-door usa el modo actual (default: determinista).
    void runResearchStream(intent, researchDirected);
  }

  // "Profundizar con el bot" desde la grilla (un destino): escala al research sobre
  // esa MISMA ruta/fechas, corriendo el bot aunque haya un solo destino (opt-in
  // explícito al costo del bot). Reconstruye el intent desde el form del calendario
  // + las preferencias del brief, limpia la grilla y arranca el bot.
  function deepenFromGrid() {
    const base = calendarFormRef.current;
    if (!base) return;
    const split = (s: string) => s.split(",").map((x) => x.trim().toUpperCase()).filter(Boolean);
    const intent: QuoteIntent = {
      route: { origins: split(base.origin), destinations: split(base.destination) },
      dateWindow: { start: base.departureDate, windowDays: base.windowDays },
      nightsRange: { min: base.nightsMin, max: base.nightsMax },
      passengers: {
        adults: base.adults,
        children: base.children,
        infantsInSeat: base.infantsInSeat,
        infantsOnLap: base.infantsOnLap,
      },
      preferences: session.intent.preferences,
    };
    setDiscovery(null); // el foco pasa al bot (research runner + resultados)
    setRefineThread([]);
    void runResearchStream(intent, researchDirected);
  }

  // Chat del research. Dos caminos, decididos por `refineIntent`:
  //   - AJUSTE reconocido ("sin escalas", "bajá a USD 4000", "sumá FCO") → aplica al
  //     intent y RE-CORRE el bot conservando el modo IA-dirige.
  //   - Cualquier otra cosa (pregunta / pedido de análisis: "¿qué me conviene?") → la
  //     IA ANALIZA los resultados actuales y responde en el hilo (no re-corre).
  function handleRefine(phrase: string) {
    const current = session.intent;
    setRefineThread((prev) => [...prev, { role: "user", text: phrase }]);
    const { intent, changes, understood } = refineIntent(current, phrase);
    if (understood) {
      dispatch({ type: "SET_INTENT", intent }); // refleja el cambio en los chips
      setRefineThread((prev) => [...prev, { role: "bot", text: `Apliqué: ${changes.join(" · ")}. Re-buscando…` }]);
      void runResearchStream(intent, researchDirected); // conserva el modo (adaptativo/determinista)
      return;
    }
    // No es un ajuste → es una pregunta → la IA explica sobre los campeones actuales.
    if (!research || research.champions.length === 0) {
      setRefineThread((prev) => [
        ...prev,
        { role: "bot", text: "Todavía no hay combinaciones para analizar. Corré una comparación de destinos primero." },
      ]);
      return;
    }
    void explainResearchChat(phrase, research);
  }

  // Pide a la IA que analice/recomiende sobre los campeones del research (sin re-correr
  // el bot). La guarda anti-alucinación (solo números del FactSheet) vive en el server.
  async function explainResearchChat(question: string, current: ResearchResponse) {
    setResearchChatBusy(true);
    try {
      const { text } = await postJson<{ text: string; source: string }>("/api/ai/explain-research", {
        question,
        champions: current.champions.map((c) => ({
          destination: c.destination,
          priceUsd: c.scored.candidate.priceUsd,
          stops: c.display?.stops ?? c.scored.candidate.stops,
          durationMinutes: c.display?.durationMinutes ?? c.scored.candidate.durationMinutes,
          confidence: c.scored.candidate.confidence ?? null,
          opportunity: c.opportunity ?? false,
        })),
      });
      setRefineThread((prev) => [...prev, { role: "bot", text }]);
    } catch {
      setRefineThread((prev) => [...prev, { role: "bot", text: "No pude analizarlo ahora. Probá de nuevo." }]);
    } finally {
      setResearchChatBusy(false);
    }
  }

  async function runResearchStream(intent: QuoteIntent, directed: boolean) {
    setError(null);
    setResearch(null);
    setResearchSteps([]);
    setResearchStoppedBy(null);
    setResearchPlan(null);
    setResearchStreaming(true);
    setResearchLoading(true);
    try {
      const res = await fetch(`/api/quote/research?stream=true${directed ? "&directed=true" : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent }),
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error?.message ?? "No se pudo iniciar el research.");
      }
      // Parseo de Server-Sent Events sobre el ReadableStream.
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() ?? ""; // el último puede estar incompleto
        for (const chunk of chunks) {
          const evLine = chunk.split("\n").find((l) => l.startsWith("event:"));
          const dataLine = chunk.split("\n").find((l) => l.startsWith("data:"));
          if (!evLine || !dataLine) continue;
          const event = evLine.slice(6).trim();
          const payload = JSON.parse(dataLine.slice(5).trim());
          if (event === "step") {
            setResearchSteps((prev) => [...prev, payload as ResearchStep]);
          } else if (event === "plan") {
            setResearchPlan(payload as DirectorPlan);
          } else if (event === "result") {
            setResearch(payload as ResearchResponse);
            setResearchStoppedBy((payload as ResearchResponse).stoppedBy ?? null);
          } else if (event === "error") {
            throw new Error(payload?.error?.message ?? "Error en el research.");
          }
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al investigar destinos.");
    } finally {
      setResearchStreaming(false);
      setResearchLoading(false);
    }
  }

  // Clic en una combinación del research → búsqueda REAL de esa ruta/fechas (reusa
  // el mismo flujo que el resto: aparece en la lista de vuelos + panel de scoring).
  function pickResearchCell(d: ResearchDisplay) {
    if (!d.origin || !d.departureDate) return;
    const intent = session.intent;
    const plan = planSearch(
      {
        route: { origins: [d.origin], destinations: [d.destinationAirport ?? ""] },
        dateWindow: { start: d.departureDate, windowDays: 1 },
        passengers: intent.passengers,
        preferences: intent.preferences,
      },
      { market: lastSearchRef.current?.market ?? "US" },
    );
    const v: FlightFormValues = {
      ...planToFormValues(plan),
      mode: "search",
      roundTrip: !!d.returnDate,
      returnDate: d.returnDate ?? "",
    };
    void searchFlights(v);
  }

  async function searchHotels(v: HotelFormValues) {
    setError(null);
    setHotelLoading(true);
    setHotels([]);
    try {
      const { rates } = await postJson<{ rates: HotelRate[] }>("/api/hotels", {
        destination: v.destination,
        countryCode: v.countryCode,
        checkIn: v.checkIn,
        checkOut: v.checkOut,
        guests: v.guests,
        markupPercent: v.markupPercent === "" ? undefined : Number(v.markupPercent),
      });
      setHotels(rates);
      // Guardar las fechas del hotel en el session: el HotelRate no las trae y el
      // paquete las necesita para reconciliar vuelo↔hotel (aviso de dateMismatch).
      dispatch({
        type: "SET_HOTEL_SEARCH",
        search: { checkIn: v.checkIn, checkOut: v.checkOut, guests: v.guests },
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Error al buscar hoteles.");
    } finally {
      setHotelLoading(false);
    }
  }

  return (
    <>
      <Header
        markup={globalMarkup}
        onMarkup={setGlobalMarkup}
        theme={theme}
        onToggleTheme={toggleTheme}
      />

      <main className="page">
        <div className="page-head">
          <div>
            <h1>Nueva cotización</h1>
            <p>
              Vuelo + hotel en una sola búsqueda. Los precios al cliente ya
              incluyen el margen.
            </p>
          </div>
        </div>

        {error && <div className="error">{error}</div>}

        {/* Fase 0: guardar / recuperar cotizaciones (persistencia single-user). */}
        <SavedQuotes session={session} onRecover={recoverSession} />

        {/* Front door F3: "Contame el viaje" → interpretar → confirmar → buscar. */}
        <TripBrief
          loading={flightLoading}
          onSearch={searchFlights}
          onPrefill={setPrefill}
          onResearch={runResearch}
          researchLoading={researchLoading}
          defaultMarket="US"
        />

        {/* Fase 3: opt-in a la orquestación adaptativa (la IA elige la próxima palanca).
            No es default; se muestra la métrica de valor para decidir si conviene. */}
        {(research || researchStreaming || (session.intent.route?.destinations?.length ?? 0) >= 2) && (
          <label
            className="checkbox-row"
            style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 12, color: "var(--text-2)", marginBottom: 10 }}
            title="La IA elige la próxima estrategia mirando qué mejoró (sin ver precios). Se mide contra el orden determinista."
          >
            <input
              type="checkbox"
              checked={researchDirected}
              disabled={researchLoading || researchStreaming}
              onChange={(e) => {
                const next = e.target.checked;
                setResearchDirected(next);
                // Si ya hay una comparación, re-corré con el nuevo modo para comparar.
                if (research && (session.intent.route?.destinations?.length ?? 0) >= 1) {
                  setRefineThread([]);
                  void runResearchStream(session.intent, next);
                }
              }}
            />
            IA elige la estrategia (beta) — se mide vs. el orden determinista
          </label>
        )}

        <ResearchRunner steps={researchSteps} streaming={researchStreaming} stoppedBy={researchStoppedBy} plan={researchPlan} metric={research?.metric ?? null} />

        <ResearchResults
          data={research}
          loading={researchLoading && !researchStreaming}
          onPick={pickResearchCell}
          onRefine={handleRefine}
          refineThread={refineThread}
          refining={researchLoading || researchChatBusy}
        />

        <SearchForm loading={flightLoading} onSearch={searchFlights} prefill={prefill} />

        {calendar && (
          <FlightCalendar
            calendar={calendar}
            selectedDate={selectedFlight?.outbound.segments[0]?.departsAt.slice(0, 10)}
            onPick={pickCalendarDay}
          />
        )}

        {discovery && (
          <DiscoveryGrid
            grid={discovery}
            selected={
              selectedFlight?.inbound
                ? {
                    departureDate: selectedFlight.outbound.segments[0]?.departsAt.slice(0, 10) ?? "",
                    returnDate: selectedFlight.inbound.segments[0]?.departsAt.slice(0, 10) ?? "",
                  }
                : undefined
            }
            onPick={pickDiscoveryCell}
          />
        )}

        {/* IA + escalada sobre la grilla (flujo barato de un destino). "IA en los 2":
            acá recomienda; con "Profundizar con el bot" pasás al research (que conversa). */}
        {discovery && calendarFormRef.current && (
          <GridInsight
            grid={discovery}
            destination={firstCode(calendarFormRef.current.destination)}
            onDeploy={deepenFromGrid}
            deployLoading={researchLoading}
          />
        )}

        {matrix && (
          <FlightMatrix
            matrix={matrix}
            selected={
              selectedFlight?.inbound
                ? {
                    outboundDate: selectedFlight.outbound.segments[0]?.departsAt.slice(0, 10) ?? "",
                    returnDate: selectedFlight.inbound.segments[0]?.departsAt.slice(0, 10) ?? "",
                  }
                : undefined
            }
            onPick={pickMatrixCell}
          />
        )}

        {searchInfo && (
          <p className="muted" style={{ marginBottom: 12 }}>
            {searchInfo}
          </p>
        )}

        {refLoading && (
          <p className="muted" style={{ marginBottom: 12 }}>
            Buscando precios de referencia (Google Flights)… los vuelos reservables ya
            están abajo. (ITA Matrix, si está activo, puede tardar hasta ~1 min.)
          </p>
        )}

        {/* Estado de carga de vuelos (los resultados aparecen apenas responde Ignav). */}
        {flightLoading && flights.length === 0 && !calendar && !discovery && (
          <div className="card pad">
            <p className="muted" style={{ margin: 0 }}>
              Buscando vuelos…
            </p>
          </div>
        )}

        {/* Búsqueda hecha pero sin resultados: feedback explícito (no vacío mudo). */}
        {!flightLoading && flightSearched && flights.length === 0 && !calendar && !discovery && (
          <div className="card pad">
            <p className="muted" style={{ margin: 0 }}>
              No se encontraron vuelos para esta búsqueda. Probá otras fechas,
              otros aeropuertos, o revisá los filtros.
            </p>
          </div>
        )}

        <ScoringPanel
          results={flights}
          hotel={selectedHotel}
          onSelect={selectFlight}
          profile={session.intent.preferences}
        />

        <FlightResults
          results={flights}
          selectedId={selectedFlight?.id}
          onSelect={selectFlight}
          onLoadBookingOptions={loadBookingOptions}
        />

        <HotelResults
          loading={hotelLoading}
          rates={hotels}
          selectedId={selectedHotel?.id}
          defaultMarkup={globalMarkup}
          onSearch={searchHotels}
          onSelect={selectHotel}
        />

        <QuoteSummary session={session} />
      </main>
    </>
  );
}
