/**
 * Auditoría de un pedido del copiloto contra el DATASET guardado en la cotización: qué
 * filas tocó cada paso, cuáles recibió la IA una por una, por qué quedó afuera cada una
 * y de qué fila sale cada monto de la respuesta. PURO: el orquestador registra solo ids
 * y parámetros (`StepAudit`), y la vista lee las filas de `QuoteSearchState.searches`.
 */

import type { FlightResult } from "@/lib/flights/types";
import { compileFilter, priceStats, type FlightFilter, type PriceStats } from "./query";
import { findOffer, findRow, rowsOf, type FlightRow, type QuoteSearchState } from "./state";
import { perPerson, rowPax } from "./pricing";
import { sourceLabel, stampLabel, type ActivityStep, type GuardAudit, type PriceMention, type StepAudit, type TurnActivity } from "./activity";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Los ids de una lista de filas del output (`top`, `options`, `matches`). */
function idsOf(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((x) => (isObj(x) ? [x.id, x.bookableId].filter((id): id is string => typeof id === "string") : []));
}

/** Lo que tocó del dataset un paso que terminó bien. `state`: el estado DESPUÉS del paso. */
export function stepAudit(tool: string, args: unknown, output: unknown, state: QuoteSearchState): StepAudit {
  const a = isObj(args) ? args : {};
  const o = isObj(output) ? output : {};
  const seenIds = [...new Set([...idsOf(o.top), ...idsOf(o.options), ...idsOf(o.matches)])].slice(0, 60);
  let searchIds: string[];
  if (typeof o.searchId === "string") searchIds = [o.searchId];
  else if (Array.isArray(a.searchIds) && a.searchIds.length) searchIds = a.searchIds.filter((x): x is string => typeof x === "string");
  else if (tool === "query_flights") searchIds = state.searches.filter((s) => s.rows.length).map((s) => s.id);
  else searchIds = [...new Set(seenIds.map((id) => findRow(state, id)?.searchId).filter((x): x is string => !!x))];
  searchIds = searchIds.filter((id) => state.searches.some((s) => s.id === id));

  const audit: StepAudit = { args: a, searchIds, seenIds };
  const total = num(o.total) ?? num(o.itineraries) ?? (searchIds.length ? rowsOf(state, searchIds).length : undefined);
  if (total !== undefined) audit.total = total;
  if (tool === "query_flights") {
    if (isObj(o.appliedFilter)) audit.filter = o.appliedFilter;
    const sort = isObj(a.sort) && typeof a.sort.by === "string" ? a.sort.by : undefined;
    if (sort) audit.sort = sort;
    const matched = num(o.matched);
    if (matched !== undefined) audit.matched = matched;
  }
  const pax = num(o.pax);
  if (pax !== undefined) audit.payingPax = pax;
  return audit;
}

/**
 * Un paso registrado antes de la auditoría: sin filtro ni lo que recibió la IA, pero sus
 * ids (los que citó el resumen) alcanzan para ubicar el dataset y mostrarlo entero.
 */
export function legacyStepAudit(step: Pick<ActivityStep, "ids">, state: QuoteSearchState): StepAudit | undefined {
  const searchIds = [...new Set((step.ids ?? []).map((id) => findRow(state, id)?.searchId).filter((x): x is string => !!x))];
  return searchIds.length ? { args: {}, searchIds, seenIds: [] } : undefined;
}

// ---------------------------------------------------------------- filtro: por qué quedó afuera

const FILTER_LABEL: Record<string, string> = {
  minPriceUsd: "precio bajo el mínimo",
  maxPriceUsd: "precio sobre el tope",
  minStops: "menos escalas que las pedidas",
  maxStops: "más escalas",
  maxLayoverMinutes: "escala larga",
  minLayoverMinutes: "conexión corta",
  maxDurationMinutes: "viaje largo",
  departureTime: "horario de salida",
  arrivalTime: "horario de llegada",
  weekdays: "día de salida",
  dateFrom: "fecha",
  dateTo: "fecha",
  airlines: "aerolínea",
  excludeAirlines: "aerolínea excluida",
  origins: "origen",
  destinations: "destino",
  via: "conexión",
  excludeVia: "conexión excluida",
  source: "fuente",
  providers: "proveedor",
  checkedBag: "sin valija",
  excludeSelfTransfer: "autoconexión",
};

/** Una función por criterio del filtro: así cada fila dice qué criterio no cumple. */
export function filterChecks(filter: Record<string, unknown> | undefined, payingPax = 1): { label: string; ok: (r: FlightRow) => boolean }[] {
  if (!filter) return [];
  const f = filter as FlightFilter & Record<string, unknown>;
  return Object.keys(f)
    .filter((k) => k !== "pricePer" && f[k] !== undefined && FILTER_LABEL[k])
    .map((k) => ({
      label: FILTER_LABEL[k],
      ok: compileFilter({ [k]: f[k], ...(/Price/.test(k) ? { pricePer: f.pricePer } : {}) } as FlightFilter, payingPax),
    }));
}

// ---------------------------------------------------------------- el dataset de un paso

export interface AuditRow {
  row: FlightRow;
  /** Número de vuelo por tramo ("UX 42 · UX 1023"), si la oferta cruda está guardada. */
  outbound: string | null;
  inbound: string | null;
  perPersonUsd: number | null;
  pax: number;
  seen: boolean;
  /** Criterios del filtro que no cumple (vacío = cumple). */
  fails: string[];
}

export interface AuditDataset {
  /** false: la búsqueda ya no está guardada (se conservan las últimas). */
  available: boolean;
  rows: AuditRow[];
  bySource: { provider: string; source: FlightRow["source"]; count: number }[];
  prices: { bookable: PriceStats | null; reference: PriceStats | null };
}

const legFlights = (leg: FlightResult["outbound"] | null | undefined): string | null => {
  const segs = leg?.segments ?? [];
  const list = segs.map((s) => `${s.carrier} ${s.flightNumber ?? ""}`.trim()).filter(Boolean);
  return list.length ? list.join(" · ") : null;
};

/** Las filas que tocó un paso, con lo que no cumple cada una y si la IA la recibió. */
export function auditDataset(audit: StepAudit, state: QuoteSearchState, fallbackPax = 1): AuditDataset {
  const available = audit.searchIds.length > 0 && audit.searchIds.every((id) => state.searches.some((s) => s.id === id));
  const rows = audit.searchIds.length ? rowsOf(state, audit.searchIds) : audit.seenIds.map((id) => findRow(state, id)).filter((r): r is FlightRow => !!r);
  const checks = filterChecks(audit.filter, audit.payingPax);
  const seen = new Set(audit.seenIds);
  const out: AuditRow[] = rows.map((row) => {
    const offer = findOffer(state, row.id);
    const pax = rowPax(state, row, fallbackPax);
    return {
      row,
      outbound: legFlights(offer?.outbound),
      inbound: legFlights(offer?.inbound),
      perPersonUsd: row.priceUsd === null ? null : perPerson(row.priceUsd, pax),
      pax,
      seen: seen.has(row.id),
      fails: checks.filter((c) => !c.ok(row)).map((c) => c.label),
    };
  });
  // Primero lo que cumple; dentro, del más barato al más caro.
  out.sort((x, y) => Number(x.fails.length > 0) - Number(y.fails.length > 0) || (x.row.priceUsd ?? Infinity) - (y.row.priceUsd ?? Infinity));
  const count = new Map<string, { provider: string; source: FlightRow["source"]; count: number }>();
  for (const r of rows) {
    const k = `${r.provider}|${r.source}`;
    count.set(k, { provider: r.provider, source: r.source, count: (count.get(k)?.count ?? 0) + 1 });
  }
  const pricesOf = (src: FlightRow["source"]) => priceStats(rows.filter((r) => r.source === src && r.priceUsd !== null).map((r) => r.priceUsd as number));
  return {
    available,
    rows: out,
    bySource: [...count.values()].sort((a, b) => b.count - a.count),
    prices: { bookable: pricesOf("bookable"), reference: pricesOf("reference") },
  };
}

// ---------------------------------------------------------------- la guarda, honesta

/** Un monto del texto ("US$ 1.234,50", "USD 1,234.50", "$ 80"). */
const MENTION = /(?:US\$|U\$S|USD|\$)\s?(\d[\d.,]*\d|\d)/gi;

/** "1.234,50" o "1,234.50" → 1234.5; "1.234" → 1234; "12,5" → 12.5. */
export function parseAmount(s: string): number | null {
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let clean: string;
  if (lastDot >= 0 && lastComma >= 0) {
    const dec = lastDot > lastComma ? "." : ",";
    clean = s.replace(dec === "." ? /,/g : /\./g, "").replace(dec, ".");
  } else {
    const sep = lastDot >= 0 ? "." : lastComma >= 0 ? "," : null;
    // Un solo tipo de separador: si separa grupos de 3 dígitos es de miles; si no, decimal.
    clean = sep && /^\d{1,3}([.,]\d{3})+$/.test(s) ? s.replace(/[.,]/g, "") : sep ? s.replace(sep, ".") : s;
  }
  const n = Number(clean);
  return Number.isFinite(n) ? n : null;
}

/** Las filas del dataset cuyo precio (total o por persona) es ese monto, redondeado. */
function rowsWithPrice(state: QuoteSearchState, amount: number, fallbackPax: number, max = 4): string[] {
  const target = Math.round(amount);
  const out: string[] = [];
  for (const s of state.searches)
    for (const r of s.rows) {
      if (r.priceUsd === null || out.includes(r.id)) continue;
      if (Math.round(r.priceUsd) === target || Math.round(perPerson(r.priceUsd, rowPax(state, r, fallbackPax))) === target) out.push(r.id);
      if (out.length >= max) return out;
    }
  return out;
}

export function priceMentions(text: string, state: QuoteSearchState, fallbackPax = 1): PriceMention[] {
  const out: PriceMention[] = [];
  for (const m of text.matchAll(MENTION)) {
    const amountUsd = parseAmount(m[1]);
    if (amountUsd === null || out.some((x) => x.raw === m[0])) continue;
    out.push({ raw: m[0], amountUsd, ids: rowsWithPrice(state, amountUsd, fallbackPax) });
  }
  return out.slice(0, 30);
}

export function guardAudit(text: string, status: GuardAudit["status"], rejected: number[], state: QuoteSearchState, fallbackPax = 1): GuardAudit {
  return { status, rejected: [...new Set(rejected)], mentions: priceMentions(text, state, fallbackPax) };
}

/** La guarda en una oración, sin prometer más de lo que revisó. */
export function guardLine(g: GuardAudit | undefined, legacy?: string): string {
  const status = g?.status ?? legacy;
  const rejected = g?.rejected.length ? ` (${g.rejected.map((n) => `US$ ${n.toLocaleString("es-AR")}`).join(", ")})` : "";
  switch (status) {
    case "ok":
      return "La guarda revisó la respuesta: todos los montos salen de los datos del pedido.";
    case "retry":
      return `El primer borrador citó montos sin respaldo${rejected}: se rehízo y la respuesta final pasó la guarda.`;
    case "fallback":
      return `La IA citó montos sin respaldo${rejected} dos veces: se reemplazó su respuesta por el texto determinista.`;
    default:
      return "No hubo respuesta de la IA que revisar.";
  }
}

// ---------------------------------------------------------------- respaldo para copiar

const usd = (n: number | null | undefined) => (typeof n === "number" ? `US$ ${Math.round(n).toLocaleString("es-AR")}` : "s/precio");

/** El respaldo del pedido en texto plano, para pegar en el legajo de la cotización. */
export function evidenceText(run: TurnActivity, state: QuoteSearchState, fallbackPax = 1): string {
  const L: string[] = [];
  L.push(`Respaldo del pedido · ${stampLabel(run.at)}`);
  L.push(`Pedido: «${run.request}»`);
  if (run.understood.trip.length) L.push(`Ficha: ${run.understood.trip.join(" · ")}`);
  if (run.understood.assumptions.length) L.push(`Supuestos: ${run.understood.assumptions.join(" · ")}`);
  if (run.understood.requirements.length) L.push(`Requisitos: ${run.understood.requirements.join(" · ")}`);

  L.push("", "Pasos:");
  for (const s of run.steps) {
    L.push(`- ${s.label}${s.summary ? `: ${s.summary}` : ""}`);
    const audit = s.audit ?? legacyStepAudit(s, state);
    if (!audit?.searchIds.length) continue;
    const d = auditDataset(audit, state, fallbackPax);
    if (!d.available) {
      L.push("  (el dataset de esta búsqueda ya no está guardado)");
      continue;
    }
    const seen = s.audit ? `; la IA recibió ${audit.seenIds.length} fila por fila` : "";
    L.push(`  Dataset ${audit.searchIds.join(", ")}: ${d.rows.length} itinerarios (${d.bySource.map((b) => `${sourceLabel(b.provider)} ${b.count}`).join(", ")})${seen}.`);
    if (audit.matched !== undefined) L.push(`  Cumplen el filtro: ${audit.matched} de ${audit.total ?? d.rows.length}.`);
  }

  const picks = run.recommendation?.picks ?? [];
  if (picks.length) {
    L.push("", "Recomendadas:");
    for (const p of picks) {
      const offer = findOffer(state, p.id);
      const flights = [legFlights(offer?.outbound), legFlights(offer?.inbound)].filter(Boolean).join(" / ");
      const row = findRow(state, p.id);
      const when = row ? ` · sale ${row.departureDate} ${row.departureTime}${row.returnDate ? `, vuelve ${row.returnDate}` : ""}` : "";
      L.push(`- ${p.label}: ${p.id}${flights ? ` (${flights})` : ""}${when} · ${usd(p.totalUsd)} ${p.source === "bookable" ? "reservable" : "referencia"} (${sourceLabel(p.provider)})`);
    }
  }

  L.push("", `Guarda numérica: ${guardLine(run.guardAudit, run.answer?.guard)}`);
  for (const m of run.guardAudit?.mentions ?? []) L.push(`- ${m.raw} → ${m.ids.length ? m.ids.join(", ") : "sin fila con ese precio exacto (estadística, diferencia o lo mostrado antes)"}`);
  if (run.timing && run.cost) {
    const cost = run.cost.totalUsd.toLocaleString("es-AR", { maximumFractionDigits: 3 });
    L.push("", `Tiempo ${(run.timing.totalMs / 1000).toFixed(1)} s · costo US$ ${cost} (IA + proveedores)`);
  }
  return L.join("\n");
}
