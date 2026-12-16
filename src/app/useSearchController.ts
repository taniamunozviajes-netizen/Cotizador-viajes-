"use client";

/**
 * Controlador de búsqueda del cotizador: TODO el estado y los handlers de vuelos,
 * grilla, research y hoteles que antes vivían en `page.tsx`. Se extrajo sin cambiar
 * el comportamiento (F2 del rediseño), con dos agregados:
 *
 *  - Cancelación real: cada tipo de operación (vuelos, research, hoteles) tiene su
 *    AbortController. Lanzar una nueva cancela la anterior del mismo tipo, y
 *    `cancel()` corta todo (botón "Detener"). Antes no había forma de cortar una
 *    operación paga de ~50 s.
 *  - `searchEpoch`: se incrementa al lanzar cualquier búsqueda. El workspace lo usa
 *    para saber si puede cambiar de pestaña solo cuando llegan resultados.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { FlightFormValues } from "@/components/SearchForm";
import type { ResearchResponse } from "@/components/ResearchResults";
import type { OrbPhase } from "@/components/motion/Orb";
import {
  EMPTY_THREAD,
  entryId,
  pendingProposals,
  routeInput,
  type ProposalEntry,
  type ThreadAction,
} from "@/lib/copilot/thread";
import { topGridOptions } from "@/lib/ai/gridOptions";
import { nextClarification } from "@/lib/ai/clarify";
import { intentTokens } from "@/components/shell/TopBar";
import type { HotelFormValues } from "@/components/HotelResults";
import type { ResearchStep, DirectorPlan } from "@/lib/quote/researchDirector";
import { clarifyText, refineTurn, type RefineProposal } from "@/lib/copilot/refineTurn";
import { constraintChips } from "@/lib/quote/constraints";
import {
  AUTONOMY_KEY,
  DEFAULT_AUTONOMY,
  offerQuestions,
  offerTag,
  parseAutonomy,
  policyFor,
  type AutonomyLevel,
  type OfferQuestionKind,
} from "@/lib/copilot/autonomy";
import { marketsAnswer, priceContextAnswer, structuresAnswer, verifyAnswer } from "@/lib/ui/offerInsights";
import { AGENT_ENABLED, streamAgentTurn } from "@/lib/copilot/agent/client";
import type { Initiative, PendingChange, QuoteOptionInput, TripFill } from "@/lib/copilot/agent/orchestrator";
import type { PlanEntry, PlannedCall } from "@/lib/copilot/thread";
import { EMPTY_SEARCH_STATE, findOffer } from "@/lib/copilot/state";
import { briefField } from "@/lib/copilot/assumptions";
import type { ToolDisplay } from "@/lib/copilot/tools/types";
import type { TurnActivity } from "@/lib/copilot/activity";
import { formFromDisplay, recommendedPicks } from "@/lib/copilot/workspaceView";
import { criterionLabel, stepLabel, type OptionRow, type Ranking } from "@/lib/copilot/presentation";
import {
  DEFAULT_PRICE_TTL_HOURS,
  REVERIFY_USD,
  applyDraft,
  draftAlternatives,
  staleDraftOptions,
  type DraftOption,
} from "@/lib/copilot/draft";
import { updateSearch } from "@/lib/copilot/tools/stateTools";
import { useQuote } from "@/lib/quote/context";
import { planSearch } from "@/lib/quote/planSearch";
import { planToFormValues } from "@/lib/quote/planToForm";
import type { QuoteIntent } from "@/lib/quote/session";
import type { ResearchDisplay } from "@/lib/quote/researchPool";
import { marketReferences } from "@/lib/flights/marketReference";
import { itemFromFlight, itemFromHotel, itemManual } from "@/lib/quote/v2/items";
import type { ItemKind, QuoteItem } from "@/lib/quote/v2/types";
import { candidatesFromFlights } from "@/lib/scoring/adapt";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import {
  canReprice,
  hotelRepriceBody,
  matchHotel,
  repriceOutcome,
} from "@/lib/quote/v2/reprice";
import { migrateSession } from "@/lib/quote/v2/migrate";
import {
  activeOption,
  selectedFlight as selectedFlightOf,
  selectedHotel as selectedHotelOf,
} from "@/lib/quote/v2/selectors";
import type { BookingOption, FlightResult } from "@/lib/flights/types";
import type { VerifyOutcome } from "@/lib/flights/verifyParams";
import type { MultiSearchResult } from "@/lib/flights/multiSearch";
import type { FlightCalendarResult } from "@/lib/flights/calendar";
import {
  applyVerification,
  type DiscoveryGrid as DiscoveryGridResult,
  type VerifiedCell,
} from "@/lib/flights/discovery";
import type { FlightMatrixResult } from "@/lib/flights/matrix";
import type { CompareMarketsResult } from "@/lib/flights/compareMarkets";
import type { TripStructure } from "@/lib/flights/tripStructure";
import type { PriceContext } from "@/lib/flights/priceIntelligence";
import { legEndpoints } from "@/lib/flights/format";
import { flightDates } from "@/lib/quote/package";
import type { AsyncState } from "@/lib/ui/offerInsights";
import type { HotelRate } from "@/lib/hotels/types";
import { todayInAgencyTz } from "@/lib/dates";

/** Default de margen de agencia (base del QuoteSession y del panel de hoteles). */
export const DEFAULT_MARKUP = 25;

type OpKind = "flights" | "research" | "hotels" | "insights" | "copilot";

/** Toma el primer código IATA de un campo separado por comas. */
function firstCode(s: string): string {
  return (s.split(",")[0] ?? "").trim().toUpperCase();
}

/** Pestañas del workspace que el copiloto puede pedir mostrar. */
export type AgentTab = "flights" | "dates" | "activity";

/** Lo que el copiloto puso en el workspace en el último pedido. */
export interface AgentView {
  runId: string;
  /** El pedido de la vendedora. */
  request: string;
  /** Búsquedas del dataset que alimentan la pestaña. */
  searchIds: string[];
  at: string;
  /** La respuesta ya salió pero una fuente lenta sigue llenando la pestaña. */
  loading?: boolean;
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

async function postJson<T>(url: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
  const data = await res.json();
  if (!res.ok) {
    const msg = data?.error?.message ?? "Ocurrió un error inesperado.";
    throw new Error(msg);
  }
  return data as T;
}

/** El texto del modelo sin markdown (el hilo es texto plano). */
function plainText(s: string): string {
  return s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/__(.+?)__/g, "$1").replace(/^#{1,6}\s+/gm, "");
}

/** true si el error viene de cancelar la operación (AbortController). */
function isAbort(e: unknown): boolean {
  return (e as { name?: string } | null)?.name === "AbortError";
}

export function useSearchController() {
  const { session, dispatch, ready: hydrated } = useQuote();
  const option = activeOption(session);
  const selectedFlight = selectedFlightOf(session);
  const selectedHotel = selectedHotelOf(session);
  const globalMarkup = option.markupPercent;

  // Un AbortController por tipo de operación (ver cabecera).
  const aborters = useRef<Partial<Record<OpKind, AbortController>>>({});
  const begin = useCallback((kind: OpKind): AbortSignal => {
    aborters.current[kind]?.abort();
    const c = new AbortController();
    aborters.current[kind] = c;
    return c.signal;
  }, []);
  const cancel = useCallback((kind?: OpKind) => {
    const kinds: OpKind[] = kind ? [kind] : ["flights", "research", "hotels", "insights", "copilot"];
    for (const k of kinds) aborters.current[k]?.abort();
  }, []);
  useEffect(() => () => cancel(), [cancel]);
  const [searchEpoch, setSearchEpoch] = useState(0);
  // Época de la última búsqueda que hizo el copiloto (sus hitos no se anuncian en el hilo:
  // el chat queda con el resumen y los resultados están en la pestaña).
  const agentEpochRef = useRef(-1);
  // Pedido de mostrar una pestaña del workspace ("Ver en Vuelos" desde el chat).
  const [viewRequest, setViewRequest] = useState<{ tab: AgentTab; n: number; runId?: string }>({ tab: "flights", n: 0 });
  const showTab = useCallback((tab: AgentTab, runId?: string) => setViewRequest((v) => ({ tab, n: v.n + 1, ...(runId ? { runId } : {}) })), []);
  // Lo que el copiloto puso en el workspace (el aviso arriba de la pestaña).
  const [agentView, setAgentView] = useState<AgentView | null>(null);
  // Tras un ajuste que cambia lo que se busca, lo que está en pantalla es de ANTES:
  // se marca (con qué cambió) hasta la próxima búsqueda. null = al día.
  const [resultsStale, setResultsStale] = useState<string | null>(null);

  // Deshacer: el último cambio de la cotización (agregar, reemplazar o quitar) se puede
  // revertir durante unos segundos. Sin confirmaciones modales.
  const [lastChange, setLastChange] = useState<{
    id: number;
    text: string;
    undo: () => void;
    /** "add" dispara el fantasma hacia la cotización y resalta el ítem. */
    kind?: "add" | "remove";
    itemId?: string;
  } | null>(null);
  useEffect(() => {
    if (!lastChange) return;
    const t = window.setTimeout(() => setLastChange(null), 6000);
    return () => window.clearTimeout(t);
  }, [lastChange]);
  const undoLast = useCallback(() => {
    setLastChange((c) => {
      c?.undo();
      return null;
    });
  }, []);

  /** Agrega un ítem reemplazando al de su tipo y deja el deshacer armado. */
  const addReplacing = useCallback(
    (item: QuoteItem, noun: string) => {
      const optionId = option.id;
      const previous = option.items.find((i) => i.kind === item.kind);
      const index = previous ? option.items.indexOf(previous) : -1;
      if (previous?.id === item.id) return; // ya estaba
      dispatch({ type: "ADD_ITEM", item, mode: "replace-kind", optionId });
      setLastChange({
        id: Date.now(),
        text: previous ? `${noun} reemplazado en la opción ${option.label}` : `${noun} agregado a la opción ${option.label}`,
        kind: "add",
        itemId: item.id,
        undo: () => {
          dispatch({ type: "REMOVE_ITEM", itemId: item.id, optionId });
          if (previous) dispatch({ type: "RESTORE_ITEM", item: previous, optionId, index });
        },
      });
    },
    [dispatch, option],
  );

  /** Quita un ítem de la opción activa, con deshacer. */
  const removeItem = useCallback(
    (itemId: string) => {
      const optionId = option.id;
      const index = option.items.findIndex((i) => i.id === itemId);
      if (index < 0) return;
      const item = option.items[index];
      dispatch({ type: "REMOVE_ITEM", itemId, optionId });
      setLastChange({
        id: Date.now(),
        text: `Quitaste ${item.title}`,
        kind: "remove",
        undo: () => dispatch({ type: "RESTORE_ITEM", item, optionId, index }),
      });
    },
    [dispatch, option],
  );

  // Agregar un vuelo/hotel a la opción activa (modelo v2). El vuelo reemplaza al
  // anterior; el hotel también en este flujo simple (1 hotel por opción).
  // Últimos resultados de vuelos (se declaran más abajo): para cruzar la referencia.
  const flightsRef = useRef<FlightResult[]>([]);
  const selectFlight = useCallback(
    (f: FlightResult | null) => {
      if (!f) return dispatch({ type: "REMOVE_KIND", kind: "flight" });
      const v = lastSearchRef.current;
      const pax = v
        ? { adults: v.adults, children: v.children, infantsInSeat: v.infantsInSeat, infantsOnLap: v.infantsOnLap }
        : session.pax;
      dispatch({ type: "SET_PAX", pax });
      // La referencia de mercado del mismo itinerario viaja con el ítem.
      const ref = marketReferences(flightsRef.current).get(f.id);
      const reference = ref ? { usd: ref.priceUsd, source: ref.provider, at: ref.at } : undefined;
      addReplacing(itemFromFlight(f, { pax, optionMarkup: option.markupPercent, reference }), "Vuelo");
    },
    [dispatch, addReplacing, option.markupPercent, session.pax],
  );
  /**
   * Agrega a la cotización un vuelo con la FORMA con que se armó (F7-UI).
   *
   * `ack` viaja como `ackRisks` al reducer, que RECHAZA en silencio un ítem con
   * estructura riesgosa sin acuse. Quien llama tiene que haber mostrado los
   * riesgos primero — de eso se encarga RisksDialog.
   */
  const addStructure = useCallback(
    (structure: TripStructure, ack: boolean) => {
      const base = structure.legs[0]?.offer;
      if (!base) return;
      const item = itemFromFlight(base, {
        pax: session.pax,
        optionMarkup: option.markupPercent,
        tripStructure: structure,
      });
      const optionId = option.id;
      const previous = option.items.find((i) => i.kind === "flight");
      const index = previous ? option.items.indexOf(previous) : -1;
      dispatch({ type: "ADD_ITEM", item, mode: "replace-kind", optionId, ackRisks: ack });
      setLastChange({
        id: Date.now(),
        text:
          structure.kind === "one-way-combo"
            ? `Vuelo por separado agregado a la opción ${option.label}`
            : `Vuelo agregado a la opción ${option.label}`,
        kind: "add",
        itemId: item.id,
        undo: () => {
          dispatch({ type: "REMOVE_ITEM", itemId: item.id, optionId });
          if (previous) dispatch({ type: "RESTORE_ITEM", item: previous, optionId, index });
        },
      });
    },
    [dispatch, option.id, option.items, option.label, option.markupPercent, session.pax],
  );

  const selectHotel = useCallback(
    (h: HotelRate | null) => {
      if (!h) return dispatch({ type: "REMOVE_KIND", kind: "hotel" });
      addReplacing(itemFromHotel(h, { search: session.hotelSearch, optionMarkup: option.markupPercent }), "Hotel");
    },
    [dispatch, addReplacing, option.markupPercent, session.hotelSearch],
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

  // --- quote builder (F5) -----------------------------------------------------
  /** Elimina una opción; deshacer restaura la sesión anterior entera. */
  const removeOption = useCallback(
    (optionId: string) => {
      const target = session.options.find((o) => o.id === optionId);
      if (!target || session.options.length <= 1) return;
      const before = session;
      dispatch({ type: "REMOVE_OPTION", optionId });
      setLastChange({
        id: Date.now(),
        text: `Eliminaste la opción ${target.label}`,
        undo: () => dispatch({ type: "HYDRATE", session: before }),
      });
    },
    [dispatch, session],
  );

  /** Ítem cargado a mano (traslado, seguro, extra) en la opción activa, con deshacer. */
  const addManual = useCallback(
    (kind: ItemKind, title: string, netUsd: number, meta = "") => {
      const item = itemManual(kind, title.trim() || "Sin nombre", netUsd, { pax: session.pax, meta });
      const optionId = option.id;
      dispatch({ type: "ADD_ITEM", item, mode: "append", optionId });
      setLastChange({
        id: Date.now(),
        text: `${item.title} agregado a la opción ${option.label}`,
        kind: "add",
        itemId: item.id,
        undo: () => dispatch({ type: "REMOVE_ITEM", itemId: item.id, optionId }),
      });
    },
    [dispatch, option.id, option.label, session.pax],
  );

  // Re-cotizar: vuelve a buscar el mismo itinerario / tarifa y actualiza el neto.
  const [repricing, setRepricing] = useState<string[]>([]);
  const [repriceNote, setRepriceNote] = useState<string | null>(null);
  useEffect(() => {
    if (!repriceNote) return;
    const t = window.setTimeout(() => setRepriceNote(null), 8000);
    return () => window.clearTimeout(t);
  }, [repriceNote]);
  const repriceItems = useCallback(
    async (items: QuoteItem[]) => {
      const targets = items.filter(canReprice);
      if (!targets.length) return;
      const optionId = option.id;
      const now = new Date().toISOString();
      setRepricing((r) => [...r, ...targets.map((t) => t.id)]);
      setRepriceNote(null);
      let changed = 0;
      let gone = 0;
      await Promise.all(
        targets.map(async (item) => {
          try {
            let match = null;
            if (item.kind === "flight") {
              const r = await postJson<{ outcome: VerifyOutcome }>("/api/flights/verify", {
                offer: item.ref!.flight!,
                pax: session.pax,
              });
              match = r.outcome?.offer ?? null;
            } else {
              const body = hotelRepriceBody(item);
              if (!body) return;
              const r = await postJson<{ rates: HotelRate[] }>("/api/hotels", body);
              match = matchHotel(item.ref!.hotel!, r.rates);
            }
            const out = repriceOutcome(item, match, {
              pax: session.pax,
              optionId,
              optionMarkup: option.markupPercent,
              now,
            });
            dispatch(out.action);
            if (!out.found) gone++;
            else if (Math.abs(out.deltaUsd) >= 1) changed++;
          } catch {
            /* error de red: el ítem queda como estaba */
          } finally {
            setRepricing((r) => r.filter((id) => id !== item.id));
          }
        }),
      );
      setRepriceNote(
        gone
          ? `${gone} ${gone === 1 ? "ítem ya no está disponible" : "ítems ya no están disponibles"}`
          : changed
            ? `Precios actualizados · ${changed} ${changed === 1 ? "cambió" : "cambiaron"}`
            : "Precios verificados · sin cambios",
      );
    },
    [dispatch, option.id, option.markupPercent, session.pax],
  );

  // ── F7-UI: las tres consultas sobre UNA oferta ────────────────────────────
  // Son CONSULTAS, no mutaciones: ninguna toca la cotización ni cambia el precio
  // que el vendedor está viendo. El resultado se guarda por id de oferta y se
  // muestra al lado; qué hacer con él lo decide la persona.
  /** Resultado de una consulta: el dato, el error legible, o null si se canceló. */
  type OfferAnswer<T> = { data: T } | { error: string } | null;
  const [verifyByOffer, setVerifyByOffer] = useState<Record<string, AsyncState<VerifyOutcome>>>({});
  const [marketsByOffer, setMarketsByOffer] = useState<Record<string, AsyncState<CompareMarketsResult>>>({});
  const [structuresByOffer, setStructuresByOffer] = useState<Record<string, AsyncState<TripStructure[]>>>({});
  const [contextByOffer, setContextByOffer] = useState<Record<string, AsyncState<PriceContext>>>({});

  /** ¿Sigue vendible esta tarifa? No modifica nada: informa. */
  const verifyOffer = useCallback(
    async (f: FlightResult): Promise<OfferAnswer<VerifyOutcome>> => {
      setVerifyByOffer((m) => ({ ...m, [f.id]: { state: "loading" } }));
      try {
        const r = await postJson<{ outcome: VerifyOutcome }>("/api/flights/verify", {
          offer: f,
          pax: session.pax,
        });
        setVerifyByOffer((m) => ({ ...m, [f.id]: { state: "done", data: r.outcome } }));
        return { data: r.outcome };
      } catch (e) {
        if (isAbort(e)) return null;
        const error = e instanceof Error ? e.message : "No se pudo verificar.";
        setVerifyByOffer((m) => ({ ...m, [f.id]: { state: "error", error } }));
        return { error };
      }
    },
    [session.pax],
  );

  /** ¿El mismo vuelo sale menos desde otro punto de venta? */
  const compareOfferMarkets = useCallback(
    async (f: FlightResult): Promise<OfferAnswer<CompareMarketsResult>> => {
      setMarketsByOffer((m) => ({ ...m, [f.id]: { state: "loading" } }));
      try {
        const r = await postJson<{ result: CompareMarketsResult }>("/api/flights/compare-markets", {
          offer: f,
          pax: session.pax,
        });
        setMarketsByOffer((m) => ({ ...m, [f.id]: { state: "done", data: r.result } }));
        return { data: r.result };
      } catch (e) {
        if (isAbort(e)) return null;
        const error = e instanceof Error ? e.message : "No se pudo comparar.";
        setMarketsByOffer((m) => ({ ...m, [f.id]: { state: "error", error } }));
        return { error };
      }
    },
    [session.pax],
  );

  /**
   * ¿Este precio es bueno para esta ruta? Lo contesta NUESTRO histórico (F7), así
   * que es gratis: no pega contra ningún proveedor, solo lee lo ya observado.
   */
  const askPriceContext = useCallback(
    async (f: FlightResult): Promise<OfferAnswer<PriceContext>> => {
      const out = legEndpoints(f.outbound);
      if (!out.from || !out.to) return { error: "No pude ubicar la ruta de esta oferta." };
      setContextByOffer((m) => ({ ...m, [f.id]: { state: "loading" } }));
      try {
        const priceUsd = f.provenance?.usd?.amount ?? f.priceUsd ?? f.price;
        const r = await postJson<{ context: PriceContext }>("/api/flights/price-context", {
          origin: out.from,
          destination: out.to,
          priceUsd,
        });
        setContextByOffer((m) => ({ ...m, [f.id]: { state: "done", data: r.context } }));
        return { data: r.context };
      } catch (e) {
        if (isAbort(e)) return null;
        const error = e instanceof Error ? e.message : "No se pudo consultar el histórico.";
        setContextByOffer((m) => ({ ...m, [f.id]: { state: "error", error } }));
        return { error };
      }
    },
    [],
  );

  /**
   * ¿Conviene comprar los tramos por separado? Cuesta DOS búsquedas extra (una
   * por tramo), por eso corre a pedido y nunca sola al abrir una fila.
   */
  const compareOfferStructures = useCallback(
    async (f: FlightResult): Promise<OfferAnswer<TripStructure[]>> => {
      if (!f.inbound) {
        const error = "Solo aplica a un ida y vuelta.";
        setStructuresByOffer((m) => ({ ...m, [f.id]: { state: "error", error } }));
        return { error };
      }
      setStructuresByOffer((m) => ({ ...m, [f.id]: { state: "loading" } }));
      const signal = begin("insights");
      try {
        const out = legEndpoints(f.outbound);
        const back = legEndpoints(f.inbound);
        const { start, end } = flightDates(f);
        const v = lastSearchRef.current;
        const common = {
          adults: session.pax.adults,
          children: session.pax.children,
          infantsInSeat: session.pax.infantsInSeat,
          infantsOnLap: session.pax.infantsOnLap,
          cabinClass: f.cabinClass ?? v?.cabinClass ?? "economy",
          market: v?.market,
          providers: bookableProvidersRef.current,
        };
        // Los dos tramos sueltos, en paralelo.
        const [outRes, inRes] = await Promise.all([
          postJson<MultiSearchResult>("/api/flights", {
            ...common,
            origins: out.from,
            destinations: out.to,
            departureDate: start,
          }, signal),
          postJson<MultiSearchResult>("/api/flights", {
            ...common,
            origins: back.from,
            destinations: back.to,
            departureDate: end ?? start,
          }, signal),
        ]);
        // Solo lo verificable entra como vendible: lo reservable de esta búsqueda.
        const verifiedIds = [f, ...outRes.results, ...inRes.results]
          .filter((x) => x.bookable)
          .map((x) => x.id);
        const r = await postJson<{ structures: TripStructure[] }>(
          "/api/flights/compare-structures",
          {
            roundTrip: f,
            outbounds: outRes.results.slice(0, 20),
            inbounds: inRes.results.slice(0, 20),
            verifiedIds,
          },
          signal,
        );
        setStructuresByOffer((m) => ({ ...m, [f.id]: { state: "done", data: r.structures } }));
        return { data: r.structures };
      } catch (e) {
        if (isAbort(e)) return null;
        const error = e instanceof Error ? e.message : "No se pudo comparar.";
        setStructuresByOffer((m) => ({ ...m, [f.id]: { state: "error", error } }));
        return { error };
      }
    },
    [begin, session.pax],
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
  // --- hilo del copiloto (F10): una conversación por cotización -----------------
  const thread = session.thread ?? EMPTY_THREAD;
  const threadDo = useCallback((action: ThreadAction) => dispatch({ type: "THREAD", action }), [dispatch]);
  const say = useCallback(
    (role: "user" | "assistant", text: string, source?: "ai" | "rules") => {
      const at = new Date().toISOString();
      threadDo({ type: "ADD", entry: { id: entryId("m", at), at, type: "message", role, text, source } });
    },
    [threadDo],
  );
  const note = useCallback(
    (text: string) => {
      const at = new Date().toISOString();
      threadDo({ type: "ADD", entry: { id: entryId("s", at), at, type: "system", text } });
    },
    [threadDo],
  );
  const propose = useCallback(
    (p: Omit<ProposalEntry, "id" | "at" | "type" | "status">) => {
      const at = new Date().toISOString();
      threadDo({ type: "ADD", entry: { ...p, id: entryId("p", at), at, type: "proposal", status: "pending" } });
    },
    [threadDo],
  );
  // Fase 3: orquestación ADAPTATIVA (la IA elige la próxima palanca). Opt-in, se
  // recuerda para los refinamientos. No es default (se mide antes de promover).
  const [researchDirected, setResearchDirected] = useState(false);
  const [researchPlan, setResearchPlan] = useState<DirectorPlan | null>(null);
  // Chat del research pensando una respuesta de análisis (no re-corre el bot).
  const [researchChatBusy, setResearchChatBusy] = useState(false);
  const researchRunId = useRef<string>("");

  const [flights, setFlights] = useState<FlightResult[]>([]);
  useEffect(() => {
    flightsRef.current = flights;
  }, [flights]);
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
  // Ids habilitados en el server (null = todavía no se sabe: no se filtra).
  const enabledProvidersRef = useRef<Set<string> | null>(null);
  // Fuentes de referencia cuyo sidecar local está apagado (se avisa antes de buscar).
  const [sidecarsDown, setSidecarsDown] = useState<string[]>([]);
  const refreshProviders = useCallback(() => {
    fetch("/api/flights/providers", { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { providers?: Array<{ id: string; label: string; bookable: boolean; sidecar?: "up" | "down" | null }> }) => {
        const allBookable = (d.providers ?? []).filter((p) => p.bookable).map((p) => p.id);
        // OLA es reservable pero lento (~20 s): si hay otro reservable rápido (Ignav/LiteAPI),
        // OLA entra en la segunda tanda progresiva para no bloquear la primera respuesta.
        const fastBookable = allBookable.filter((id) => id !== "ola");
        if (fastBookable.length) bookableProvidersRef.current = fastBookable;
        else if (allBookable.length) bookableProvidersRef.current = allBookable;
        if (d.providers) enabledProvidersRef.current = new Set(d.providers.map((p) => p.id));
        setSidecarsDown((d.providers ?? []).filter((p) => p.sidecar === "down").map((p) => p.label));
      })
      .catch(() => {});
  }, []);
  useEffect(() => {
    refreshProviders();
  }, [refreshProviders]);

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
  async function runDiscoveryStream(body: Record<string, unknown>, signal: AbortSignal) {
    const res = await fetch("/api/flights/discovery?stream=true", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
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

  /**
   * `keepGrid`: al elegir una celda de la grilla/matriz/calendario se busca esa
   * combinación SIN borrar la grilla, para poder volver a Fechas y probar otra.
   */
  async function searchFlights(v: FlightFormValues, opts: { keepGrid?: boolean } = {}) {
    lastSearchRef.current = v; // contexto para resolver links de reserva
    const seq = (searchSeq.current += 1); // invalida referencias pendientes
    const signal = begin("flights");
    setSearchEpoch((n) => n + 1);
    setResultsStale(null);
    setError(null);
    setFlightLoading(true);
    setRefLoading(false);
    setFlights([]);
    setSearchInfo(null);
    if (!opts.keepGrid) {
      setCalendar(null);
      setDiscovery(null);
      setMatrix(null);
    }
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
          }, signal);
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
          }, signal);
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
          }, signal);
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
          }, signal);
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
          // Solo ida con ventana: una búsqueda por día (si la lista sigue siendo la del plan).
          departureDates:
            !v.roundTrip && v.departureDates && v.departureDates.length > 1 && v.departureDates[0] === v.departureDate
              ? v.departureDates
              : undefined,
        };

        // 1) Vuelos RESERVABLES (Ignav + LiteAPI si está activo): se muestran
        //    de inmediato. Gana el más barato en la lista fusionada.
        const result = await postJson<MultiSearchResult>("/api/flights", {
          ...baseBody,
          providers: bookableProvidersRef.current,
        }, signal);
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
          ...(v.useTravelpayouts ? ["travelpayouts"] : []),
          ...(v.useKiwi ? ["kiwi"] : []),
          ...(enabledProvidersRef.current?.has("ola") && !bookableProvidersRef.current.includes("ola")
            ? ["ola"]
            : []),
          // Una fuente tildada en el formulario pero apagada en /configuracion no se pide.
        ].filter((id) => enabledProvidersRef.current?.has(id) ?? true);
        if (refProviders.length) {
          setRefLoading(true);
          postJson<MultiSearchResult>("/api/flights", { ...baseBody, providers: refProviders }, signal)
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
      if (isAbort(e)) setSearchInfo("Búsqueda detenida.");
      else setError(e instanceof Error ? e.message : "Error al buscar vuelos.");
    } finally {
      setFlightLoading(false);
    }
  }

  // Al elegir un día del calendario: corremos una BÚSQUEDA COMPLETA de esa fecha
  // (Ignav reservable + referencia), para ver todas las opciones — no solo el
  // precio de referencia más barato que muestra la celda.
  function pickCalendarDay(date: string, _flight: FlightResult | null) {
    const base = calendarFormRef.current;
    if (!base) {
      // Sin contexto del calendario: mostramos al menos el vuelo de la celda.
      if (!_flight) return;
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
    void searchFlights(v, { keepGrid: true }); // el calendario queda para volver a elegir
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
    void searchFlights(v, { keepGrid: true }); // la grilla queda para volver a elegir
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
    void runResearchStream(intent, researchDirected);
  }

  // Un ajuste escrito en el hilo. La decisión es de `refineTurn` (pura, la misma que
  // usa el banco de evaluación):
  //   - entendido y sin tocar fechas/origen → se aplica ya;
  //   - toca fechas u origen → propuesta con el diff, se aplica con "Aplicar";
  //   - quedó un número/fecha sin interpretar → no se toca nada y se repregunta;
  //   - no es un ajuste (pregunta: "¿qué me conviene?") → la IA analiza el research.
  function handleRefine(phrase: string) {
    const turn = refineTurn(session.intent, phrase);
    if (turn.kind === "clarify") {
      say("assistant", clarifyText(turn), "rules");
      if (turn.partial) proposeIntentChange(turn.partial, "¿Aplico lo que entendí?");
      return;
    }
    if (turn.kind === "confirm") {
      say("assistant", "Ese ajuste cambia fechas u origen: revisá el cambio y aplicalo si está bien.", "rules");
      proposeIntentChange(turn, "Cambiar el pedido");
      return;
    }
    if (turn.kind === "applied") {
      applyRefine(turn.patch, turn.changes, turn.needsSearch);
      return;
    }
    // No es un ajuste → es una pregunta → la IA explica sobre los campeones actuales.
    if (!research || research.champions.length === 0) {
      say(
        "assistant",
        "No lo reconocí como un ajuste. Probá con: “no puede salir un domingo”, “sin escalas”, “hasta USD 4000” o “7 a 10 noches”.",
        "rules",
      );
      return;
    }
    void explainResearchChat(phrase, research);
  }

  /** Propuesta confirmable de un cambio del pedido, con el diff a la vista. */
  function proposeIntentChange(p: RefineProposal, title: string) {
    const lines = p.diff.length ? p.diff : p.changes;
    propose({
      title,
      detail: lines.join(" · "),
      action: { kind: "apply_intent", patch: p.patch, diff: lines, needsSearch: p.needsSearch },
      target: p.patch.dateWindow || p.patch.nightsRange ? "dates" : "flights",
    });
  }

  /**
   * Aplica un ajuste del pedido (directo o confirmado) y se ocupa de lo que queda en
   * pantalla: re-corre el research si lo hay; si hay grilla o vuelos y el cambio
   * altera lo que se busca, los marca desactualizados y propone la búsqueda (H5).
   */
  function applyRefine(patch: Partial<QuoteIntent>, changes: string[], needsSearch: boolean) {
    const intent: QuoteIntent = { ...session.intent, ...patch };
    dispatch({ type: "SET_INTENT", intent: patch }); // refleja el cambio en los chips
    if (patch.passengers) dispatch({ type: "SET_PAX", pax: patch.passengers });
    const text = changes.join(" · ");
    if (research) {
      // Los días de la semana los aplica la UI (grilla rayada, vuelos ocultos): no hace
      // falta re-correr el bot (pago) por eso.
      const onlyDays = changes.every((c) => /^(no sale|no vuelve|puede salir|puede volver)/.test(c));
      say("assistant", `Apliqué: ${text}.${onlyDays ? "" : " Re-buscando…"}`, "rules");
      if (!onlyDays) void runResearchStream(intent, researchDirected); // conserva el modo
      return;
    }
    const onScreen = Boolean(discovery || calendar || matrix || flights.length);
    if (needsSearch && onScreen) {
      setResultsStale(text);
      say("assistant", `Apliqué: ${text}. Lo que está en pantalla es de antes del cambio.`, "rules");
      proposeSearch(intent);
      return;
    }
    say("assistant", `Apliqué: ${text}.`, "rules");
  }

  // Pide a la IA que analice/recomiende sobre los campeones del research (sin re-correr
  // el bot). La guarda anti-alucinación (solo números del FactSheet) vive en el server.
  async function explainResearchChat(question: string, current: ResearchResponse) {
    const signal = begin("copilot");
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
      }, signal);
      say("assistant", text, "ai");
    } catch (e) {
      say("assistant", isAbort(e) ? "Detenido." : "No pude analizarlo ahora. Probá de nuevo.", "rules");
    } finally {
      setResearchChatBusy(false);
    }
  }

  function proposeRetryResearch() {
    propose({
      title: "Volver a comparar",
      detail: "Las búsquedas que ya terminaron quedan en caché: la segunda pasada es más rápida.",
      action: { kind: "search_intent" },
      target: "destinations",
    });
  }

  /** Sin campeones: el copiloto explica por qué y propone el siguiente paso (no se queda mudo). */
  function followUpEmptyResearch(result: ResearchResponse, intent: QuoteIntent) {
    const found = result.byDestination.reduce(
      (n, d) => n + d.ranking.consideredCount + d.ranking.filteredOutCount,
      0,
    );
    const filtered = result.byDestination.reduce((n, d) => n + d.ranking.filteredOutCount, 0);
    const chips = constraintChips(intent).map((c) => `“${c.label}”`);
    if (found > 0 && filtered === found) {
      say(
        "assistant",
        `Encontré ${found} tarifas confirmadas, pero ninguna cumple ${chips.length ? `los filtros ${chips.join(", ")}` : "los filtros del pedido"}. Sacá el más exigente (tocá la ✕ del chip) y la vuelvo a correr.`,
        "rules",
      );
    } else if (found === 0 && chips.length) {
      // Algunos filtros (ej. escalas) se aplican en la búsqueda misma: no llega nada.
      say(
        "assistant",
        `No apareció ninguna tarifa con ${chips.join(", ")}. Puede que no exista esa opción para esta ruta: sacá el filtro más exigente (tocá la ✕ del chip) y la vuelvo a correr.`,
        "rules",
      );
    } else {
      say(
        "assistant",
        "No llegué a confirmar tarifas vendibles a tiempo. Puedo volver a intentarlo, o probá ampliar la ventana o el rango de noches.",
        "rules",
      );
    }
    proposeRetryResearch();
  }

  async function runResearchStream(intent: QuoteIntent, directed: boolean) {
    const signal = begin("research");
    researchRunId.current = entryId("run", new Date().toISOString());
    setSearchEpoch((n) => n + 1);
    setResultsStale(null);
    setError(null);
    setResearch(null);
    setResearchSteps([]);
    setResearchStoppedBy(null);
    setResearchPlan(null);
    setResearchStreaming(true);
    setResearchLoading(true);
    let finalResult: ResearchResponse | null = null;
    try {
      const res = await fetch(`/api/quote/research?stream=true${directed ? "&directed=true" : ""}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent }),
        signal,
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
            finalResult = payload as ResearchResponse;
            setResearch(finalResult);
            setResearchStoppedBy(finalResult.stoppedBy ?? null);
          } else if (event === "error") {
            throw new Error(payload?.error?.message ?? "Error en el research.");
          }
        }
      }
      if (!finalResult) throw new Error("La comparación se cortó antes de terminar.");
      if (finalResult.champions.length === 0) followUpEmptyResearch(finalResult, intent);
      else if (policyFor(autonomyRef.current).autoRecommend) {
        void explainResearchChat("¿Cuál conviene y por qué? Respondé en pocas líneas.", finalResult);
      }
    } catch (e) {
      if (!isAbort(e)) {
        const msg = e instanceof Error ? e.message : "Error al investigar destinos.";
        setError(msg);
        say("assistant", `La comparación se cortó por un error: ${msg}`, "rules");
        proposeRetryResearch();
      }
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
    const signal = begin("hotels");
    setSearchEpoch((n) => n + 1);
    setError(null);
    setHotelLoading(true);
    setHotels([]);
    try {
      const reqBody = {
        destination: v.destination,
        countryCode: v.countryCode,
        checkIn: v.checkIn,
        checkOut: v.checkOut,
        guests: v.guests,
        markupPercent: v.markupPercent === "" ? undefined : Number(v.markupPercent),
      };

      const res = await fetch("/api/hotels?stream=true", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(reqBody),
        signal,
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data?.error?.message ?? "Error al buscar hoteles.");
      }

      const contentType = res.headers?.get("content-type") ?? "";
      if (contentType.includes("text/event-stream") && res.body) {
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
            if (event === "partial" || event === "result") {
              setHotels((payload.rates ?? []) as HotelRate[]);
            } else if (event === "error") {
              throw new Error(payload?.error?.message ?? "Error al buscar hoteles.");
            }
          }
        }
      } else {
        const data = (await res.json()) as { rates?: HotelRate[] };
        setHotels(data.rates ?? []);
      }

      // Guardar las fechas del hotel en el session: el HotelRate no las trae y el
      // paquete las necesita para reconciliar vuelo↔hotel (aviso de dateMismatch).
      dispatch({
        type: "SET_HOTEL_SEARCH",
        search: {
          checkIn: v.checkIn,
          checkOut: v.checkOut,
          guests: v.guests,
          destination: v.destination,
          countryCode: v.countryCode,
        },
      });
    } catch (e) {
      if (!isAbort(e)) setError(e instanceof Error ? e.message : "Error al buscar hoteles.");
    } finally {
      setHotelLoading(false);
    }
  }


  /**
   * Buscar con un pedido editado a mano (barra superior). 2+ destinos = research
   * (el bot, pago); 1 destino = búsqueda planificada (mismo camino que el brief).
   * Devuelve los datos que faltan si el pedido no alcanza para buscar.
   */
  function searchIntent(intent: QuoteIntent): string[] {
    const destinations = intent.route?.destinations?.length ?? 0;
    if (destinations >= 2) {
      void runResearchStream(intent, researchDirected);
      return [];
    }
    const plan = planSearch(intent, { market: lastSearchRef.current?.market ?? "US" });
    if (!plan.executable) return plan.missing;
    void searchFlights(planToFormValues(plan));
    return [];
  }

  // Cambiar el modo del research (IA elige la estrategia) y, si ya hay una
  // comparación, re-correrla con el nuevo modo para comparar.
  function setDirected(next: boolean) {
    setResearchDirected(next);
    if (research && (session.intent.route?.destinations?.length ?? 0) >= 1) {
      void runResearchStream(session.intent, next);
    }
  }

  // --- copiloto: interpretar, analizar la grilla, rutear, aplicar propuestas -----
  const [copilotBusy, setCopilotBusy] = useState(false);
  // Cuánto hace solo el copiloto (lo elige el vendedor; se recuerda en este equipo).
  const [autonomy, setAutonomyState] = useState<AutonomyLevel>(DEFAULT_AUTONOMY);
  const autonomyRef = useRef<AutonomyLevel>(DEFAULT_AUTONOMY);
  useEffect(() => {
    try {
      const level = parseAutonomy(localStorage.getItem(AUTONOMY_KEY));
      autonomyRef.current = level;
      setAutonomyState(level);
    } catch {
      /* sin persistencia: default */
    }
  }, []);
  // Con el agente prendido el selector de autonomía se reemplaza por el tope por pedido:
  // lo automático del router viejo (recomendar, verificar al abrir) queda apagado para
  // que todo el gasto pase por el tope del agente.
  useEffect(() => {
    if (!AGENT_ENABLED) return;
    autonomyRef.current = "manual";
    setAutonomyState("manual");
  }, []);
  function setAutonomy(level: AutonomyLevel) {
    autonomyRef.current = level;
    setAutonomyState(level);
    try {
      localStorage.setItem(AUTONOMY_KEY, level);
    } catch {
      /* sin persistencia */
    }
  }
  // La oferta que el vendedor tiene abierta: el contexto de las preguntas del copiloto.
  const [focusedOfferId, setFocusedOfferId] = useState<string | null>(null);
  const focusedOffer = flights.find((f) => f.id === focusedOfferId) ?? null;
  // En qué anda mientras está ocupado: el orbe del hilo lo muestra en lugar de
  // un "pensando..." genérico. El ruteo ya sabe la respuesta, sólo hay que contarla.
  const [copilotPhase, setCopilotPhase] = useState<OrbPhase>("esperando");

  /** Resumen legible del pedido (los mismos tokens de la barra superior). */
  function intentSummary(intent: QuoteIntent): string {
    return intentTokens({ ...session, intent }).map((t) => t.label).join(" · ");
  }

  /** Propuesta de búsqueda para el pedido actual, con su costo antes de gastar. */
  function proposeSearch(intent: QuoteIntent) {
    const dests = intent.route?.destinations?.length ?? 0;
    const todayIso = todayInAgencyTz();
    if (intent.dateWindow?.start && intent.dateWindow.start < todayIso) {
      say("assistant", "La fecha de salida ya pasó: corregila en el pedido antes de buscar.", "rules");
      return;
    }
    if (dests >= 2) {
      if (!intent.dateWindow?.start) {
        say("assistant", "Para comparar destinos me falta la fecha de salida.", "rules");
        return;
      }
      proposeOrRun(intent, {
        title: `Comparar ${dests} destinos`,
        detail: "El bot explora fechas y aeropuertos de cada destino y trae los mejores confirmados.",
        action: { kind: "search_intent" },
        target: "destinations",
      });
      return;
    }
    const plan = planSearch(intent, { market: lastSearchRef.current?.market ?? "US" });
    if (!plan.executable) {
      say("assistant", `Para buscar me falta: ${plan.missing.join(" y ")}.`, "rules");
      return;
    }
    proposeOrRun(intent, {
      title:
        plan.shape === "month"
          ? "Buscar la grilla de fechas"
          : plan.shape === "days"
            ? `Buscar vuelos de solo ida, ${plan.flight.departureDates?.length ?? 1} fechas`
            : "Buscar vuelos",
      detail: plan.notice ? `${plan.notice} ${plan.estimatedCost.note}` : plan.estimatedCost.note,
      action: { kind: "search_intent" },
      target: plan.shape === "month" ? "dates" : "flights",
    });
  }

  /** En automático la búsqueda corre sin esperar "Aplicar"; si no, queda propuesta. */
  function proposeOrRun(intent: QuoteIntent, p: Omit<ProposalEntry, "id" | "at" | "type" | "status">) {
    if (!policyFor(autonomyRef.current).autoSearch || busy) {
      propose(p);
      return;
    }
    note(`Automático · ${p.title}`);
    const missing = searchIntent(intent);
    if (missing.length) say("assistant", `No puedo buscar todavía: falta ${missing.join(" y ")}.`, "rules");
  }

  /** Lo escrito es un pedido: la IA lo interpreta (y propone destinos si es abierto). */
  async function interpretBrief(brief: string) {
    const signal = begin("copilot");
    setCopilotBusy(true);
    setCopilotPhase("interpretando");
    try {
      const data = await postJson<{ intent?: QuoteIntent; source?: string; aiConfigured?: boolean }>("/api/ai/parse-intent", { brief }, signal);
      if (!data.intent) throw new Error("sin intent");
      const i = data.intent;
      let route = i.route;
      let suggested = false;
      if (!route?.destinations?.length) {
        // Ya no lee el pedido: ahora tiende cables buscando adónde podría ir.
        setCopilotPhase("planeando");
        const sug = await postJson<{ iatas?: string[] }>("/api/ai/suggest-destinations", { brief }, signal).catch((e) => {
          if (isAbort(e)) throw e;
          return null;
        });
        if (sug?.iatas?.length) {
          route = { origins: i.route?.origins ?? [], destinations: sug.iatas };
          suggested = true;
        }
      }
      // Reemplazo explícito de todas las claves: SET_INTENT mergea superficial.
      const next: QuoteIntent = {
        route,
        dateWindow: i.dateWindow,
        nightsRange: i.nightsRange,
        passengers: i.passengers,
        preferences: i.preferences,
      };
      dispatch({ type: "SET_INTENT", intent: next });
      if (next.passengers) dispatch({ type: "SET_PAX", pax: next.passengers });
      const basic = data.source !== "ai";
      say(
        "assistant",
        `${suggested ? "Te propongo estos destinos: " : "Entendí: "}${intentSummary({ ...session.intent, ...next })}.` +
          (basic
            ? data.aiConfigured === false
              ? " (Interpretación básica: falta configurar la IA.)"
              : " (La IA no respondió: interpretación básica, revisá los códigos.)"
            : " Revisá los códigos de aeropuerto."),
        basic ? "rules" : "ai",
      );
      const clar = nextClarification(next);
      if (clar) say("assistant", `Antes de buscar: ${clar.question}`, basic ? "rules" : "ai");
      proposeSearch({ ...session.intent, ...next });
    } catch (e) {
      say(
        "assistant",
        isAbort(e) ? "Detenido: no cambié el pedido." : "No pude interpretar el pedido. Probá de nuevo o completalo a mano en “Pedido del cliente”.",
        "rules",
      );
    } finally {
      setCopilotBusy(false);
    }
  }

  /** Pregunta sobre los vuelos en pantalla: la IA analiza las opciones reales. */
  async function explainFlightsChat(question: string) {
    if (!flights.length) return;
    const signal = begin("copilot");
    setCopilotBusy(true);
    try {
      const candidates = candidatesFromFlights(flights).slice(0, 20);
      const res = await postJson<{ text: string; source: string }>("/api/ai/explain", {
        candidates,
        weights: { ...DEFAULT_WEIGHTS },
        question,
      }, signal);
      say("assistant", res.text, res.source === "ai" ? "ai" : "rules");
    } catch (e) {
      say("assistant", isAbort(e) ? "Detenido." : "No pude analizar las opciones ahora. Probá de nuevo.", "rules");
    } finally {
      setCopilotBusy(false);
    }
  }

  /** Pregunta sobre la grilla: la IA responde con sus datos y, si conviene, propone el bot. */
  async function askGrid(question: string) {
    if (!discovery) return;
    const signal = begin("copilot");
    setCopilotBusy(true);
    setCopilotPhase("componiendo");
    try {
      const destination = firstCode(calendarFormRef.current?.destination ?? session.intent.route?.destinations?.[0] ?? "");
      const d = await postJson<{ text: string; action?: string }>("/api/ai/grid-chat", {
        destination,
        options: topGridOptions(discovery),
        message: question,
      }, signal);
      // La IA suele redactar "Despliego el bot…": acá solo PROPONE, el texto no debe mentir.
      const text = d.action === "deploy_bot" ? d.text.replace(/^(te )?(despliego|desplego|voy a desplegar|lanzo)\s+/i, "Te propongo desplegar ") : d.text;
      say("assistant", text, "ai");
      if (d.action === "deploy_bot") {
        propose({
          title: `Explorar ${destination} con el bot`,
          detail: "Amplía fechas y aeropuertos alternativos sobre esta grilla (usa búsquedas pagas).",
          action: { kind: "deploy_bot" },
          target: "dates",
        });
      }
    } catch (e) {
      say("assistant", isAbort(e) ? "Detenido." : "No pude analizarlo ahora. Probá de nuevo.", "rules");
    } finally {
      setCopilotBusy(false);
    }
  }

  /**
   * Una pregunta sobre UNA oferta, contestada en el hilo. El detalle (tabla de
   * mercados, formas de armarlo) queda además en la fila del vuelo.
   * `auto`: la disparó el copiloto solo (no se escribe la pregunta del vendedor).
   */
  async function askOffer(kind: OfferQuestionKind, f: FlightResult | null = focusedOffer, auto = false) {
    if (!f) return;
    const q = offerQuestions(f).find((x) => x.kind === kind);
    if (!q) return;
    const tag = offerTag(f);
    if (!auto) say("user", `${q.label} · ${tag}`);
    if (q.unavailable) {
      if (!auto) say("assistant", `${q.unavailable}.`, "rules");
      return;
    }
    setCopilotBusy(true);
    setCopilotPhase(kind === "price-context" ? "puntuando" : "buscando");
    try {
      let text: string | null = null;
      if (kind === "price-context") {
        const r = await askPriceContext(f);
        text = r && ("data" in r ? priceContextAnswer(r.data) : r.error);
      } else if (kind === "verify") {
        const r = await verifyOffer(f);
        text = r && ("data" in r ? verifyAnswer(r.data) : r.error);
      } else if (kind === "markets") {
        const r = await compareOfferMarkets(f);
        text = r && ("data" in r ? marketsAnswer(r.data) : r.error);
      } else {
        const r = await compareOfferStructures(f);
        text = r && ("data" in r ? structuresAnswer(r.data) : r.error);
      }
      if (text) say("assistant", `${tag} — ${text}`, "rules");
    } finally {
      setCopilotBusy(false);
    }
  }

  // Autonomía: al abrir una oferta, el copiloto adelanta lo que el nivel permite.
  // Una sola vez por oferta y pregunta (no repite al cerrar y volver a abrir).
  const autoAsked = useRef(new Set<string>());
  useEffect(() => {
    if (!focusedOffer) return;
    const policy = policyFor(autonomy);
    const f = focusedOffer;
    void (async () => {
      const once = (kind: OfferQuestionKind) => {
        const key = `${f.id}|${kind}`;
        if (autoAsked.current.has(key)) return false;
        autoAsked.current.add(key);
        return true;
      };
      if (policy.autoPriceContext && !contextByOffer[f.id] && once("price-context")) {
        await askOffer("price-context", f, true);
      }
      if (policy.autoVerify && f.bookable && !verifyByOffer[f.id] && once("verify")) {
        await askOffer("verify", f, true);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedOffer?.id, autonomy]);

  // --- copiloto agente (Fase 3, COPILOT_AGENT=1) --------------------------------
  // Tope por pedido (US$, IA + proveedores): vive en la configuración del server.
  const [copilotBudget, setCopilotBudgetState] = useState<number>(0.5);
  useEffect(() => {
    if (!AGENT_ENABLED) return;
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        const v = d?.effective?.copilotBudgetUsd;
        if (typeof v === "number") setCopilotBudgetState(v);
      })
      .catch(() => {});
  }, []);
  function setCopilotBudget(usd: number) {
    setCopilotBudgetState(usd);
    void fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ copilotBudgetUsd: usd }),
    }).catch(() => say("assistant", "No pude guardar el tope por pedido.", "rules"));
  }
  // TTL de un precio antes de cerrar la cotización (re-verificar el borrador).
  const [priceTtlHours, setPriceTtlHours] = useState<number>(DEFAULT_PRICE_TTL_HOURS);
  useEffect(() => {
    if (!AGENT_ENABLED) return;
    fetch("/api/settings", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => {
        const v = d?.effective?.copilotPriceTtlHours;
        if (typeof v === "number") setPriceTtlHours(v);
      })
      .catch(() => {});
  }, []);
  // La sesión al momento de leerla (para lo que se aplica después de un await).
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const copilotState = session.copilot ?? EMPTY_SEARCH_STATE;

  const fmtUsd = (n: number) => `US$ ${n.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 3 })}`;

  /** Un cambio pendiente del agente → propuesta del hilo (la vendedora la confirma). */
  function proposeAgentChange(c: PendingChange) {
    const a = c.action;
    propose({
      title: c.title,
      detail: c.detail,
      action: a,
      target:
        a.kind === "apply_intent" && (a.patch.dateWindow || a.patch.nightsRange)
          ? "dates"
          : a.kind === "set_markup" || a.kind === "draft_quote"
            ? undefined
            : "flights",
    });
  }

  /** La ficha vacía se completa con lo que el agente buscó; lo asumido queda marcado. */
  function applyTripFill(fill: TripFill) {
    dispatch({ type: "SET_INTENT", intent: fill.patch });
    if (fill.patch.passengers) dispatch({ type: "SET_PAX", pax: fill.patch.passengers });
    for (const a of fill.assumptions) {
      const field = briefField(a.field) ?? a.field;
      dispatch({ type: "COPILOT", action: { type: "UPSERT_ASSUMPTION", assumption: { id: `assume-${field}`, text: a.text, field, confirmed: false } } });
    }
    note(`Puse la ficha al día con lo que busqué: ${fill.diff.join(" · ")}`);
  }

  /** Opciones de la cotización tal como las lee el agente (sin snapshots crudos). */
  function quoteForAgent(): QuoteOptionInput[] {
    return session.options.map((o) => ({
      id: o.id,
      label: o.label,
      markupPercent: o.markupPercent,
      rounding: o.rounding,
      items: o.items.map((i) => ({
        id: i.id,
        kind: i.kind,
        title: i.title,
        netUsd: i.netUsd,
        markupPercent: i.markupPercent,
        pricedPax: i.pricedPax,
        status: i.status,
        source: i.source,
      })),
    }));
  }

  /**
   * Resultados de una tool del agente → el workspace, con los mismos componentes que una
   * búsqueda manual. El primer resultado de un pedido reemplaza lo que había y cambia
   * la pestaña (salvo que la vendedora la haya cambiado a mano en este pedido).
   */
  function showAgentResults(d: ToolDisplay, run: { runId: string; request: string; first: boolean }) {
    const form = formFromDisplay(d);
    if (run.first) {
      searchSeq.current += 1; // invalida referencias pendientes de una búsqueda manual
      setSearchEpoch((n) => (agentEpochRef.current = n + 1));
      setResultsStale(null);
      setError(null);
      setSearchInfo(null);
      setFlights([]);
      setFlightSearched(false);
      setCalendar(null);
      setDiscovery(null);
      setMatrix(null);
    }
    if (d.kind === "flights") {
      lastSearchRef.current = form; // contexto para los links de reserva
      setFlights((prev) => mergeFlights(prev, d.results));
      setFlightSearched(true);
      if (d.total > d.results.length) setSearchInfo(`Se muestran ${d.results.length} de ${d.total} itinerarios (los más baratos, los de escala más corta y los más rápidos).`);
    } else if (d.kind === "grid") {
      calendarFormRef.current = form; // elegir una celda busca esa combinación, como a mano
      setDiscovery(d.grid as unknown as DiscoveryGridResult);
      agentGridRef.current = d.grid;
    } else {
      calendarFormRef.current = form;
      setCalendar(d.calendar as unknown as FlightCalendarResult);
    }
    setAgentView((v) => ({
      runId: run.runId,
      request: run.request,
      searchIds: [...(v && v.runId === run.runId ? v.searchIds : []), d.searchId],
      at: new Date().toISOString(),
    }));
  }
  const agentGridRef = useRef<unknown>(null);

  /**
   * Un pedido al agente (o la continuación de un plan aprobado). El plan se ve en vivo
   * (cada tool se marca al terminar, con su costo contra el tope); lo demás — respuesta,
   * tarjetas, cambios pendientes, iniciativas — entra al hilo cuando el turno termina,
   * en ese orden. Si se detiene, no queda nada pendiente de un turno a medias.
   */
  async function runAgent(message: string, approvedPlan?: PlannedCall[]) {
    const signal = begin("copilot");
    setCopilotBusy(true);
    setCopilotPhase("planeando");
    const runId = `agent-${Date.now()}`;
    let plan: PlanEntry | null = null;
    const putPlan = (patch: Partial<PlanEntry>) => {
      plan = { ...(plan ?? { id: `plan-${runId}`, at: new Date().toISOString(), type: "plan", runId, steps: [], spentUsd: 0, capUsd: copilotBudget, status: "running" }), ...patch };
      threadDo({ type: "UPSERT", entry: plan });
    };
    const later: { pending: PendingChange[]; rankings: Ranking[]; initiatives: Initiative[] } = { pending: [], rankings: [], initiatives: [] };
    let shownResults = false;
    let lastActivity: TurnActivity | null = null;
    const history = thread.entries.flatMap((e) => (e.type === "message" ? [{ role: e.role, text: e.text }] : [])).slice(-12);
    try {
      const done = await streamAgentTurn(
        // La actividad vive en el cliente: no viaja en cada turno.
        { message, trip: session.intent, state: session.copilot ? { ...session.copilot, activity: undefined } : undefined, history, markupPercent: option.markupPercent, approvedPlan, quote: quoteForAgent() },
        signal,
        {
          onToolStart: (t) => {
            setCopilotPhase(t.estimateUsd > 0 ? "buscando" : "puntuando");
            const steps = plan?.steps ?? [];
            putPlan({ steps: [...steps, { id: t.id, tool: t.tool, label: stepLabel(t.tool, t.args), status: "running", estimateUsd: t.estimateUsd, costUsd: 0 }] });
          },
          onToolEnd: (t) => {
            const p = plan as PlanEntry | null;
            putPlan({
              steps: (p?.steps ?? []).map((s) => (s.id === t.id ? { ...s, status: t.ok ? "done" : "error", costUsd: t.costUsd, ...(t.error ? { error: t.error } : {}) } : s)),
              spentUsd: Math.round(((p?.spentUsd ?? 0) + t.costUsd) * 10000) / 10000,
            });
          },
          onActivity: (a) => {
            lastActivity = a;
            dispatch({ type: "COPILOT", action: { type: "UPSERT_ACTIVITY", activity: a } });
          },
          onResults: (r) => {
            showAgentResults(r.display, { runId, request: message, first: !shownResults });
            shownResults = true;
          },
          onClose: () => setAgentView((v) => (v && v.runId === runId && v.loading ? { ...v, loading: false } : v)),
          onPending: (c) => later.pending.push(c),
          onOptions: (r) => (later.rankings = r),
          onInitiative: (i) => later.initiatives.push(i),
          onText: () => setCopilotPhase("componiendo"),
        },
      );
      dispatch({ type: "COPILOT", action: { type: "REPLACE", state: done.state } });
      if (done.background) setAgentView((v) => (v && v.runId === runId ? { ...v, loading: true } : v));
      if (done.tripFill) applyTripFill(done.tripFill);
      if (plan) putPlan({ status: done.stoppedBy === "budget" ? "blocked" : "done", spentUsd: done.spent.totalUsd, capUsd: done.budgetUsd });
      const at = new Date().toISOString();
      if (done.ask) {
        // La pregunta ES la respuesta del turno: se contesta con un clic.
        threadDo({ type: "ADD", entry: { id: entryId("q", at), at, type: "ask", question: done.ask.question, options: done.ask.options, status: "pending" } });
      } else {
        threadDo({
          type: "ADD",
          entry: {
            id: entryId("m", at),
            at,
            type: "message",
            role: "assistant",
            text: plainText(done.text),
            source: done.source === "ai" ? "ai" : "rules",
            ...(done.why ? { why: done.why } : {}),
            activityId: done.activityId,
          },
        });
      }
      if (later.rankings.length) {
        threadDo({ type: "ADD", entry: { id: `opt-${runId}`, at, type: "options", runId, rankings: later.rankings, discarded: [] } });
        // Las recomendadas siempre están en la pestaña Vuelos (aunque no entraran en lo mostrado).
        const recommended = recommendedPicks(later.rankings)
          .map((p) => findOffer(done.state, p.row.id))
          .filter((f): f is FlightResult => !!f);
        if (shownResults && recommended.length) setFlights((prev) => mergeFlights(prev, recommended));
      }
      for (const c of later.pending) proposeAgentChange(c);
      for (const [i, tip] of later.initiatives.entries()) {
        threadDo({ type: "ADD", entry: { id: `tip-${runId}-${i}`, at, type: "tip", kind: tip.kind, text: tip.text, ...(tip.itineraryId ? { itineraryId: tip.itineraryId } : {}) } });
      }
    } catch (e) {
      const p = plan as PlanEntry | null;
      const la = lastActivity as TurnActivity | null;
      if (la && la.status === "running") {
        dispatch({
          type: "COPILOT",
          action: { type: "UPSERT_ACTIVITY", activity: { ...la, status: isAbort(e) ? "stopped" : "error", steps: la.steps.map((s) => (s.status === "running" ? { ...s, status: "error", error: isAbort(e) ? "detenido" : "sin respuesta" } : s)) } },
        });
      }
      if (isAbort(e)) {
        if (p) putPlan({ status: "stopped", steps: p.steps.map((s) => (s.status === "running" ? { ...s, status: "error", error: "detenido" } : s)) });
        say("assistant", "Detenido: no apliqué nada de este pedido.", "rules");
        return;
      }
      if (p) putPlan({ status: "error" });
      // Sin el agente, el pedido sigue por el router de siempre.
      note("El copiloto agente no respondió: uso el modo básico.");
      routeLegacy(message);
    } finally {
      setCopilotBusy(false);
    }
  }

  function answerAgentQuestion(entryIdValue: string, choice: string) {
    threadDo({ type: "ANSWER_ASK", id: entryIdValue, answer: choice });
    askCopilot(choice);
  }

  // --- Fase 4: acciones de las tarjetas, la ficha y las iniciativas -------------
  /** La oferta cruda de una tarjeta (la guardada en el dataset del copiloto). */
  const offerOfRow = (row: OptionRow) => findOffer(sessionRef.current.copilot ?? EMPTY_SEARCH_STATE, row.id);
  /** La búsqueda que trajo una tarjeta (para "de dónde salió"). */
  const originOfRow = (row: OptionRow) => {
    const s = (sessionRef.current.copilot ?? EMPTY_SEARCH_STATE).searches.find((x) => x.id === row.searchId);
    return s ? { searchId: s.id, tool: s.tool, at: s.at, params: s.params } : null;
  };

  function decide(text: string, itineraryIds?: string[]) {
    const at = new Date().toISOString();
    dispatch({ type: "COPILOT", action: { type: "ADD_DECISION", decision: { id: entryId("d", at), at, by: "user", text, ...(itineraryIds ? { itineraryIds } : {}) } } });
  }

  /** "Agregar a la cotización" desde una tarjeta: es el clic de la vendedora (con deshacer). */
  function addRowToQuote(row: OptionRow) {
    const offer = offerOfRow(row);
    if (row.source !== "bookable" || !offer) {
      say("assistant", row.source !== "bookable" ? `${row.id} es un precio de referencia: no se vende.` : `La oferta de ${row.id} no quedó guardada: volvé a buscarla.`, "rules");
      return;
    }
    selectFlight(offer);
    decide(`Agregué ${row.id} a la opción ${option.label}`, [row.id]);
  }

  function discardRow(entry: string, row: OptionRow) {
    threadDo({ type: "DISCARD_OPTION", id: entry, itineraryId: row.id });
    decide(`Descarté ${row.id}`, [row.id]);
  }

  /** Las 3 alternativas con lo ya cargado (gratis): quedan como borrador pendiente. */
  function proposeAlternatives(tipId?: string) {
    if (tipId) threadDo({ type: "TIP_DONE", id: tipId });
    const pax = session.intent.passengers ?? session.pax;
    const options = draftAlternatives(copilotState, { pax, optionMarkup: option.markupPercent });
    if (!options.length) {
      say("assistant", "No tengo tarifas reservables cargadas para armar el borrador: primero hay que buscar.", "rules");
      return;
    }
    propose({
      title: `Borrador: ${options.length} ${options.length === 1 ? "alternativa" : "alternativas"} para el cliente`,
      detail: options.map((o) => `${o.label}: ${o.itineraryId}`).join(" · "),
      action: { kind: "draft_quote", options },
    });
  }

  /**
   * Confirmar el borrador: antes de dar la cotización por cerrada, los precios más
   * viejos que el TTL se re-verifican (pago, dentro del tope); lo que ya no existe no
   * entra y lo que cambió entra con el precio nuevo. Se aplica con deshacer.
   */
  async function applyDraftProposal(options: DraftOption[]) {
    const now = new Date().toISOString();
    const stale = staleDraftOptions(options, now, priceTtlHours);
    const estimate = Math.round(stale.length * REVERIFY_USD * 10000) / 10000;
    const offers: Record<string, FlightResult> = {};
    const gone = new Set<string>();
    const notes: string[] = [];
    if (stale.length && estimate > copilotBudget + 1e-9) {
      notes.push(`Re-verificar ${stale.length} ${stale.length === 1 ? "precio" : "precios"} costaría ${fmtUsd(estimate)} y supera el tope: los dejé sin re-verificar (revisalos antes de enviar).`);
    } else if (stale.length) {
      setCopilotBusy(true);
      setCopilotPhase("buscando");
      const runId = `verify-${Date.now()}`;
      threadDo({ type: "UPSERT_ACTIVITY", runId, at: now, done: false, summary: `Re-verificando ${stale.length} ${stale.length === 1 ? "precio" : "precios"} (≈ ${fmtUsd(estimate)})…` });
      try {
        for (const o of stale) {
          const offer = findOffer(sessionRef.current.copilot ?? EMPTY_SEARCH_STATE, o.itineraryId);
          if (!offer) continue;
          const r = await verifyOffer(offer);
          const out = r && "data" in r ? r.data : null;
          if (out?.status === "gone") {
            gone.add(o.itineraryId);
            notes.push(`${o.label}: ${o.itineraryId} ya no está disponible, no la agregué.`);
          } else if (out?.offer && (out.status === "confirmed" || out.status === "changed")) {
            offers[o.itineraryId] = out.offer;
            if (out.status === "changed" && out.deltaUsd) notes.push(`${o.label}: el precio cambió ${out.deltaUsd > 0 ? "+" : ""}${Math.round(out.deltaUsd)} USD (entra con el precio nuevo).`);
          } else {
            notes.push(`${o.label}: no pude re-verificar ${o.itineraryId}.`);
          }
        }
        dispatch({ type: "COPILOT", action: { type: "ADD_SPEND", usd: estimate } });
      } finally {
        threadDo({ type: "UPSERT_ACTIVITY", runId, at: new Date().toISOString(), done: true, summary: `Re-verifiqué ${stale.length} ${stale.length === 1 ? "precio" : "precios"} · ${fmtUsd(estimate)}` });
        setCopilotBusy(false);
      }
    }
    const before = sessionRef.current;
    const { actions, applied, skipped } = applyDraft(before, before.copilot ?? EMPTY_SEARCH_STATE, options.filter((o) => !gone.has(o.itineraryId)), offers);
    if (applied.length) {
      // Las mismas acciones del reducer, en orden (ADD_OPTION / RENAME / ADD_ITEM / SET_ITEM_MARKUP).
      for (const a of actions) dispatch(a);
      setLastChange({
        id: Date.now(),
        text: `Borrador aplicado: ${applied.join(", ")}`,
        kind: "add",
        // Deshacer vuelve las opciones a como estaban, sin tocar el hilo ni el dataset.
        undo: () => dispatch({ type: "HYDRATE", session: { ...sessionRef.current, options: before.options, activeOptionId: before.activeOptionId } }),
      });
    }
    if (skipped.length) notes.push(`No pude agregar ${skipped.join(", ")}: la oferta no quedó guardada.`);
    say(
      "assistant",
      [applied.length ? `Armé ${applied.length === 1 ? "la opción" : "las opciones"} ${applied.join(", ")} en la cotización. Revisalas antes de enviar; no se reservó nada.` : "No apliqué el borrador.", ...notes].join(" "),
      "rules",
    );
  }

  /** Editar un chip de la ficha: el cambio pasa por update_search (guardas + diff visible). */
  function editBriefField(patch: Partial<QuoteIntent>, search: boolean): string[] {
    const intent = sessionRef.current.intent;
    const after = { ...intent, ...patch };
    const a: Record<string, unknown> = {};
    if (patch.route) Object.assign(a, { origins: after.route?.origins, destinations: after.route?.destinations });
    if (patch.dateWindow) Object.assign(a, { departureStart: after.dateWindow?.start, windowDays: after.dateWindow?.windowDays });
    if (patch.nightsRange) Object.assign(a, { nightsMin: after.nightsRange?.min, nightsMax: after.nightsRange?.max });
    if (patch.passengers) Object.assign(a, { ...after.passengers });
    const parsed = updateSearch.input.safeParse(a);
    if (!parsed.success) return [parsed.error.issues.map((i) => i.message).join("; ")];
    let result: { diff: string[]; proposal: { patch: Partial<QuoteIntent>; needsSearch: boolean } } | null = null;
    let error: string | null = null;
    // update_search es local y síncrono en la práctica: corre con el estado actual.
    void updateSearch
      .run(parsed.data, {
        state: copilotState,
        trip: intent,
        api: async () => ({}),
        today: todayInAgencyTz(),
        now: new Date().toISOString(),
        newId: (p) => entryId(p, new Date().toISOString()),
      })
      .then((r) => {
        result = r.output as typeof result;
        if (result && result.diff.length) applyRefine(result.proposal.patch, result.diff, result.proposal.needsSearch && !search);
        if (search) {
          const missing = searchIntent({ ...intent, ...(result?.proposal.patch ?? {}) });
          if (missing.length) say("assistant", `No puedo buscar todavía: falta ${missing.join(" y ")}.`, "rules");
        }
      })
      .catch((e: Error) => {
        error = e.message;
        say("assistant", `No apliqué el cambio: ${error}`, "rules");
      });
    return [];
  }

  function confirmAssumption(id: string) {
    const a = copilotState.intent.assumptions.find((x) => x.id === id);
    if (a) dispatch({ type: "COPILOT", action: { type: "UPSERT_ASSUMPTION", assumption: { ...a, confirmed: true } } });
  }
  function removeAssumption(id: string) {
    dispatch({ type: "COPILOT", action: { type: "REMOVE_ASSUMPTION", id } });
  }
  function removeRequirement(id: string) {
    const r = copilotState.intent.requirements.find((x) => x.id === id);
    dispatch({ type: "COPILOT", action: { type: "REMOVE_REQUIREMENT", id } });
    if (r) note(`Se quita: ${r.text?.trim() || criterionLabel(r.criterion)}`);
  }

  /** La única entrada del copiloto. */
  function askCopilot(raw: string) {
    const text = raw.trim();
    if (!text || copilotBusy) return;
    say("user", text);
    if (AGENT_ENABLED) {
      void runAgent(text);
      return;
    }
    routeLegacy(text);
  }

  /** El router viejo: sin el flag, o si el agente no responde. */
  function routeLegacy(text: string) {
    const route = routeInput(text, {
      intent: session.intent,
      hasResearch: Boolean(research?.champions.length),
      hasGrid: Boolean(discovery),
      hasFlights: Boolean(flights.length),
    });
    switch (route) {
      case "interpret":
        void interpretBrief(text);
        return;
      case "refine":
        handleRefine(text);
        return;
      case "explain-research":
        if (research) void explainResearchChat(text, research);
        return;
      case "grid-chat":
        void askGrid(text);
        return;
      case "explain-flights":
        void explainFlightsChat(text);
        return;
      case "hint":
        say(
          "assistant",
          "Puedo ajustar el pedido (“sin escalas”, “no sale domingo”, “hasta USD 4000”) o analizar resultados cuando haya vuelos, una grilla o una comparación.",
          "ai",
        );
    }
  }

  function applyProposal(id: string) {
    const p = pendingProposals(session.thread).find((e) => e.id === id);
    if (!p) return;
    threadDo({ type: "RESOLVE_PROPOSAL", id, status: "applied" });
    const { action } = p;
    if (action.kind === "search_intent") {
      const missing = searchIntent(session.intent);
      if (missing.length) say("assistant", `No puedo buscar todavía: falta ${missing.join(" y ")}.`, "rules");
    } else if (action.kind === "deploy_bot") {
      deepenFromGrid();
    } else if (action.kind === "compare_structures") {
      const f = flights.find((x) => x.id === action.offerId);
      if (f) void compareOfferStructures(f);
    } else if (action.kind === "apply_intent") {
      // Lo que el agente propuso sumar al pedido estructurado (restricciones, supuestos).
      for (const r of action.requirements?.add ?? []) dispatch({ type: "COPILOT", action: { type: "UPSERT_REQUIREMENT", requirement: r } });
      for (const rid of action.requirements?.removeIds ?? []) dispatch({ type: "COPILOT", action: { type: "REMOVE_REQUIREMENT", id: rid } });
      // Uno por chip: un supuesto nuevo sobre el mismo campo reemplaza al anterior.
      for (const [i, a] of (action.assumptions ?? []).entries()) {
        const id = a.field ? `assume-${a.field}` : `${p.id}-a${i}`;
        dispatch({ type: "COPILOT", action: { type: "UPSERT_ASSUMPTION", assumption: { id, text: a.text, ...(a.field ? { field: a.field } : {}), confirmed: false } } });
      }
      if (Object.keys(action.patch).length) applyRefine(action.patch, action.diff, action.needsSearch);
      else say("assistant", `Apliqué: ${action.diff.join(" · ")}.`, "rules");
    } else if (action.kind === "set_markup") {
      setGlobalMarkup(action.percent);
      say("assistant", `Apliqué: ${action.diff.join(" · ")}.`, "rules");
    } else if (action.kind === "draft_quote") {
      void applyDraftProposal(action.options);
    } else if (action.kind === "agent_plan") {
      say("user", `Confirmo el plan (${fmtUsd(action.estimateUsd)}).`);
      void runAgent(action.request, action.calls);
    }
  }
  function dismissProposal(id: string) {
    threadDo({ type: "RESOLVE_PROPOSAL", id, status: "dismissed" });
  }

  // Actividad del agente en el hilo: una línea por corrida del research que se
  // actualiza en el lugar (el detalle sigue en el workspace).
  useEffect(() => {
    const runId = researchRunId.current;
    if (!runId || (!researchStreaming && !research && researchSteps.length === 0)) return;
    const at = new Date().toISOString();
    if (researchStreaming) {
      threadDo({
        type: "UPSERT_ACTIVITY",
        runId,
        at,
        done: false,
        summary: `Comparando destinos · ${researchSteps.length} ${researchSteps.length === 1 ? "paso" : "pasos"}`,
      });
    } else {
      const best = research?.champions
        .slice()
        .sort((a, b) => a.scored.candidate.priceUsd - b.scored.candidate.priceUsd)[0];
      threadDo({
        type: "UPSERT_ACTIVITY",
        runId,
        at,
        done: true,
        summary: best
          ? `Comparé ${research?.champions.length} destinos · mejor ${best.destination} US$ ${Math.round(best.scored.candidate.priceUsd).toLocaleString("es-AR")}`
          : `Comparación terminada · ${researchSteps.length} pasos, sin confirmados`,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [researchStreaming, researchSteps.length, research]);

  // Hitos de búsqueda como eventos del hilo (una línea, sin interrumpir).
  const lastFlightsNote = useRef(0);
  useEffect(() => {
    if (flightLoading || !flightSearched || searchEpoch === lastFlightsNote.current) return;
    lastFlightsNote.current = searchEpoch;
    if (searchEpoch === agentEpochRef.current) return; // lo del copiloto ya está en su respuesta
    note(flights.length ? `${flights.length} ${flights.length === 1 ? "vuelo encontrado" : "vuelos encontrados"}` : "Sin vuelos para esa búsqueda");
    if (flights.length > 1 && policyFor(autonomyRef.current).autoRecommend) {
      void explainFlightsChat("¿Cuál conviene y por qué? Respondé en pocas líneas.");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flightLoading, flightSearched]);
  const lastGridNote = useRef<unknown>(null);
  useEffect(() => {
    if (!discovery || discovery === lastGridNote.current) return;
    lastGridNote.current = discovery;
    if (discovery === agentGridRef.current) return;
    const best = topGridOptions(discovery, 1)[0];
    note(best ? `Grilla lista · desde US$ ${Math.round(best.priceUsd).toLocaleString("es-AR")}` : "Grilla lista, sin precios en esa ventana");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [discovery]);

  const busy = flightLoading || researchLoading || researchStreaming || hotelLoading || refLoading;
  const activity = researchStreaming
    ? `Comparando destinos · ${researchSteps.length} ${researchSteps.length === 1 ? "paso" : "pasos"}`
    : flightLoading
      ? "Buscando vuelos…"
      : hotelLoading
        ? "Buscando hoteles…"
        : refLoading
          ? "Sumando precios de referencia…"
          : null;

  return {
    sidecarsDown,
    refreshProviders,
    session,
    dispatch,
    option,
    selectedFlight,
    selectedHotel,
    globalMarkup,
    selectFlight,
    selectHotel,
    recoverSession,
    setGlobalMarkup,
    flightLoading,
    refLoading,
    hotelLoading,
    error,
    setError,
    prefill,
    setPrefill,
    research,
    researchLoading,
    researchSteps,
    researchStreaming,
    researchStoppedBy,
    thread,
    askCopilot,
    applyProposal,
    dismissProposal,
    copilotBusy,
    copilotPhase,
    resultsStale,
    /** Busca con el pedido actual (lo que pide el aviso de resultados desactualizados). */
    searchCurrentIntent: () => {
      const missing = searchIntent(session.intent);
      if (missing.length) say("assistant", `No puedo buscar todavía: falta ${missing.join(" y ")}.`, "rules");
    },
    researchDirected,
    researchPlan,
    researchChatBusy,
    flights,
    flightSearched,
    searchInfo,
    calendar,
    discovery,
    matrix,
    hotels,
    calendarForm: calendarFormRef.current,
    // F7-UI: consultas sobre una oferta (no mutan nada).
    verifyByOffer,
    marketsByOffer,
    structuresByOffer,
    verifyOffer,
    compareOfferMarkets,
    compareOfferStructures,
    contextByOffer,
    askPriceContext,
    askOffer,
    focusedOffer,
    setFocusedOffer: setFocusedOfferId,
    autonomy,
    setAutonomy,
    agentEnabled: AGENT_ENABLED,
    agentView,
    viewRequest,
    showTab,
    copilotBudget,
    setCopilotBudget,
    answerAgentQuestion,
    // Fase 4: hilo rico del agente.
    copilotState,
    priceTtlHours,
    offerOfRow,
    originOfRow,
    addRowToQuote,
    discardRow,
    proposeAlternatives,
    editBriefField,
    confirmAssumption,
    removeAssumption,
    removeRequirement,
    addStructure,
    searchEpoch,
    busy,
    activity,
    cancel,
    loadBookingOptions,
    searchFlights,
    pickCalendarDay,
    pickDiscoveryCell,
    pickMatrixCell,
    runResearch,
    deepenFromGrid,
    handleRefine,
    pickResearchCell,
    searchHotels,
    setDirected,
    searchIntent,
    hydrated,
    lastChange,
    undoLast,
    removeItem,
    addManual,
    removeOption,
    repriceItems,
    repricing,
    repriceNote,
    toggleClientMode: () => dispatch({ type: "SET_CLIENT_MODE", on: !session.clientMode }),
  };
}

export type SearchController = ReturnType<typeof useSearchController>;
