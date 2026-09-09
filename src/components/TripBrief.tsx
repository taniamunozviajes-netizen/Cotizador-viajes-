"use client";

/**
 * "Contame el viaje" (F3 ampliado, Etapa C) — el FRONT DOOR de la cotización.
 *
 * El vendedor escribe el pedido en lenguaje natural; la IA lo INTERPRETA
 * (`/api/ai/parse-intent`) y el sistema muestra "Qué entendí" en chips EDITABLES.
 * El humano confirma o corrige (sobre todo los IATA propuestos) y recién ahí dispara
 * la búsqueda masiva (`planSearch` → mismo flujo que el formulario manual). Nada se
 * busca sin confirmar, y antes de gastar se muestra el costo estimado (Ignav es pago).
 *
 * La IA propone; el humano confirma; el motor busca/precia/rankea. La IA nunca reserva.
 */

import { useState } from "react";
import type { FlightFormValues } from "@/components/SearchForm";
import { useQuote } from "@/lib/quote/context";
import type { QuoteIntent } from "@/lib/quote/session";
import { planSearch, type SearchPlan } from "@/lib/quote/planSearch";
import { planToFormValues } from "@/lib/quote/planToForm";
import { DEFAULT_WEIGHTS } from "@/lib/scoring/weights";
import { nextClarification, type Clarification } from "@/lib/ai/clarify";

interface Props {
  loading: boolean;
  /** Dispara la búsqueda con el mismo flujo que el formulario manual (page.tsx). */
  onSearch: (values: FlightFormValues) => void;
  /** Prefila el formulario avanzado con lo interpretado (para afinar a mano). */
  onPrefill?: (values: FlightFormValues) => void;
  /** Dispara el research a lo ancho (comparar destinos, modo mes). `hybrid` = IA dirige el ladder. */
  onResearch?: (intent: QuoteIntent, hybrid: boolean) => void;
  /** true mientras corre el research. */
  researchLoading?: boolean;
  /** Market por defecto de la agencia (punto de venta). */
  defaultMarket?: string;
}

/** Chip editable con etiqueta. Marca en rojo lo que la IA no pudo resolver. */
function ChipInput({
  label,
  value,
  onChange,
  placeholder,
  missing,
  width = 90,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  missing?: boolean;
  width?: number;
  type?: string;
}) {
  return (
    <label
      className="checkbox-row"
      style={{ display: "inline-flex", alignItems: "center", gap: 6 }}
    >
      <span className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>
        {label}
      </span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        style={{
          width,
          borderColor: missing ? "var(--danger, #d33)" : undefined,
        }}
        aria-label={label}
      />
    </label>
  );
}

export default function TripBrief({
  loading,
  onSearch,
  onPrefill,
  onResearch,
  researchLoading = false,
  defaultMarket = "US",
}: Props) {
  const { session, dispatch } = useQuote();
  const intent = session.intent;

  const [brief, setBrief] = useState("");
  const [interpreting, setInterpreting] = useState(false);
  const [source, setSource] = useState<"ai" | "heuristic" | null>(null);
  const [aiConfigured, setAiConfigured] = useState(true);
  const [pendingPlan, setPendingPlan] = useState<SearchPlan | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // Fase 2: se retiró del hot path el "cerebro híbrido" (rankLadder). El research
  // corre siempre la escalera determinista; se reintroducirá una orquestación IA
  // MEDIDA en Fase 3. El código de rankLadder queda parkeado (no borrado).
  const hybrid = false;
  // Fase 2: sugerencia de destinos (IA) para pedidos abiertos.
  const [suggesting, setSuggesting] = useState(false);
  const [suggestNote, setSuggestNote] = useState<string | null>(null);
  // Fase 2: repregunta de clarificación (una) antes de gastar en la búsqueda.
  const [clarify, setClarify] = useState<Clarification | null>(null);
  const [clarifyDismissed, setClarifyDismissed] = useState(false);

  // Fecha de salida en el PASADO: el motor descarta las fechas anteriores a hoy
  // (buildDepartureRange), así que una salida ya pasada devuelve una grilla VACÍA
  // ("0×N") sin explicación. La detectamos acá y avisamos antes de buscar.
  const todayIso = new Date().toISOString().slice(0, 10);
  const startPast = !!intent.dateWindow?.start && intent.dateWindow.start < todayIso;
  const prettyToday = (() => {
    const [y, m, d] = todayIso.split("-");
    return `${d}/${m}/${y}`;
  })();

  const hasIntent =
    !!intent.route ||
    !!intent.dateWindow ||
    !!intent.nightsRange ||
    !!intent.passengers ||
    !!intent.preferences;

  /** Merge parcial en el intent del session (fuente única de verdad). */
  function patchIntent(patch: Partial<QuoteIntent>) {
    dispatch({ type: "SET_INTENT", intent: patch });
    setPendingPlan(null); // cualquier edición invalida el confirm de costo
    setClarify(null); // editar los chips "responde" la repregunta; se recalcula al buscar
  }

  /**
   * Pide a la IA destinos candidatos para un pedido abierto. Devuelve los IATAs (o
   * null si falló) y deja una nota honesta de la fuente. No muta el intent (lo hace
   * el llamador), para poder combinarlo con la interpretación en una sola pasada.
   */
  async function fetchSuggestions(): Promise<string[] | null> {
    try {
      const res = await fetch("/api/ai/suggest-destinations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brief }),
      });
      const data = await res.json();
      if (res.ok && Array.isArray(data.iatas) && data.iatas.length) {
        setSuggestNote(
          data.source === "ai"
            ? "Destinos propuestos por la IA — revisá y ajustá antes de comparar."
            : (data.note ?? "Sugerencia básica — revisá los destinos."),
        );
        return data.iatas as string[];
      }
    } catch {
      /* best-effort: si falla, seguimos con lo interpretado */
    }
    return null;
  }

  /**
   * Interpreta el brief → intención + pesos/restricciones. Botón ÚNICO (Fase 3): si
   * el pedido es ABIERTO (no resolvió destinos), en la misma pasada le pide a la IA
   * que PROPONGA destinos candidatos y los rellena. Un solo click cubre el pedido
   * concreto ("Córdoba a Madrid") y el abierto ("Europa, playa").
   */
  async function interpret() {
    if (!brief.trim()) return;
    setInterpreting(true);
    setSuggesting(true);
    setMsg(null);
    setSuggestNote(null);
    setPendingPlan(null);
    try {
      const res = await fetch("/api/ai/parse-intent", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ brief }),
      });
      const data = await res.json();
      if (res.ok && data.intent) {
        // El intent ya trae `preferences` (pesos + restricciones) desde el backend.
        // REEMPLAZO explícito de todas las claves (incluí las ausentes como
        // undefined): SET_INTENT mergea superficial, así que sin esto una
        // reinterpretación dejaría pegado el `route`/fecha de la anterior.
        const i = data.intent as QuoteIntent;
        // Pedido ABIERTO: no se resolvió ningún destino → pedí sugerencias a la IA
        // y rellenalas (conservando el origen que sí se haya interpretado).
        let route = i.route;
        if (!route?.destinations?.length) {
          const iatas = await fetchSuggestions();
          if (iatas) route = { origins: i.route?.origins ?? [], destinations: iatas };
        }
        dispatch({
          type: "SET_INTENT",
          intent: {
            route,
            dateWindow: i.dateWindow,
            nightsRange: i.nightsRange,
            passengers: i.passengers,
            preferences: i.preferences,
          },
        });
        setSource(data.source ?? "heuristic");
        setAiConfigured(data.aiConfigured !== false);
      } else {
        setMsg(data?.error?.message ?? "No pude interpretar el pedido.");
      }
    } catch {
      setMsg("No pude interpretar el pedido. Probá de nuevo.");
    } finally {
      setInterpreting(false);
      setSuggesting(false);
    }
  }

  // --- Editores de los chips "Qué entendí" (fuente: session.intent) ---
  const origins = intent.route?.origins ?? [];
  const destinations = intent.route?.destinations ?? [];

  function setRoute(kind: "origins" | "destinations", raw: string) {
    const list = raw
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    patchIntent({
      route: {
        origins: kind === "origins" ? list : origins,
        destinations: kind === "destinations" ? list : destinations,
      },
    });
  }

  function setBudget(raw: string) {
    const n = Number(raw);
    const prefs = intent.preferences ?? { weights: { ...DEFAULT_WEIGHTS }, constraints: {} };
    patchIntent({
      preferences: {
        weights: prefs.weights,
        constraints: {
          ...prefs.constraints,
          budgetUsdMax: raw.trim() === "" || !Number.isFinite(n) || n <= 0 ? null : n,
        },
      },
    });
  }

  // --- Buscar: planifica, confirma costo, dispara ---
  function requestSearch() {
    const plan = planSearch(intent, { market: defaultMarket });
    if (!plan.executable) {
      setMsg(`Falta completar: ${plan.missing.join(" y ")}. Corregí los chips en rojo.`);
      setPendingPlan(null);
      return;
    }
    setMsg(null);
    setPendingPlan(plan); // muestra el confirm de costo
    onPrefill?.(planToFormValues(plan)); // prefila el form avanzado en paralelo
  }

  function confirmSearch() {
    if (!pendingPlan) return;
    const values = planToFormValues(pendingPlan);
    setPendingPlan(null);
    onSearch(values);
  }

  // Acción principal INTELIGENTE (rutea por cantidad de destinos):
  //   - 2+ destinos → research/bot (compara destinos, explora fechas/aeropuertos, IA).
  //   - 1 destino  → grilla determinista mes×noches (más barata; confirm de costo).
  // Antes eran dos botones y el primario colapsaba silenciosamente a UN destino.
  const willResearch = !!onResearch && destinations.length >= 2;
  function runPrimary() {
    // Guarda de fecha pasada (vale para grilla y research): salir "ayer" no existe.
    if (startPast) {
      setMsg(`La fecha de salida ("Desde") ya pasó — hoy es ${prettyToday}. Corregí la fecha antes de buscar.`);
      setPendingPlan(null);
      return;
    }
    // Repregunta de clarificación (UNA) antes de gastar: si falta algo importante y
    // el vendedor no la ignoró todavía, la mostramos y NO disparamos aún.
    const clar = nextClarification(intent);
    if (clar && !clarifyDismissed) {
      setClarify(clar);
      setPendingPlan(null);
      return;
    }
    proceed();
  }

  /** Dispara efectivamente (research o grilla), ya pasadas las guardas y la repregunta. */
  function proceed() {
    setClarify(null);
    if (willResearch) {
      if (!intent.dateWindow?.start) {
        setMsg("Para comparar destinos, cargá la fecha de salida (chip 'Desde').");
        return;
      }
      setMsg(null);
      setPendingPlan(null);
      onResearch!(intent, hybrid);
      return;
    }
    requestSearch(); // 1 destino (o ninguno) → grilla + confirm de costo
  }

  const budget = intent.preferences?.constraints?.budgetUsdMax ?? null;

  return (
    <div className="card pad" style={{ marginBottom: 16 }}>
      <div style={{ display: "flex", flexDirection: "column", gap: 4, marginBottom: 10 }}>
        <h2 style={{ margin: 0, fontSize: 18 }}>Contame el viaje</h2>
        <p className="muted" style={{ margin: 0 }}>
          Escribí el pedido del cliente en tus palabras. La IA lo interpreta y vos
          confirmás antes de buscar las mejores combinaciones.
        </p>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        <input
          type="text"
          value={brief}
          onChange={(e) => setBrief(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && interpret()}
          placeholder="Ej.: Córdoba a Madrid, 2 adultos, entre el 10 y 15 de octubre, 7 a 10 noches, barato sin escalas largas, ~USD 5000"
          style={{ flex: 1, minWidth: 260 }}
          aria-label="Pedido del cliente"
        />
        <button
          type="button"
          onClick={interpret}
          disabled={interpreting || !brief.trim()}
          title="Interpreta el pedido. Si es abierto (ej. 'Europa, playa'), la IA también propone destinos candidatos que vos confirmás."
        >
          {interpreting ? (suggesting ? "Interpretando y sugiriendo…" : "Interpretando…") : "Interpretar"}
        </button>
      </div>

      {suggestNote && (
        <p className="muted" style={{ marginTop: 8, fontSize: 12 }}>
          {suggestNote}
        </p>
      )}

      {msg && (
        <p className="muted" style={{ marginTop: 8, color: "var(--warn)" }}>
          {msg}
        </p>
      )}

      {/* "Qué entendí": chips editables */}
      {hasIntent && (
        <div
          style={{
            marginTop: 14,
            paddingTop: 12,
            borderTop: "1px solid var(--border)",
            display: "flex",
            flexDirection: "column",
            gap: 10,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: "var(--text-2)" }}>
              Qué entendí
            </span>
            {source && (
              <span className="badge" title="De dónde salió la interpretación">
                {source === "ai" ? "IA" : "heurística"}
              </span>
            )}
            <span className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>
              revisá y corregí los IATA propuestos antes de buscar
            </span>
          </div>

          {/* No degradar en silencio: si cayó a heurística, decí por qué. */}
          {source === "heuristic" && (
            <div
              style={{
                border: "1px solid var(--warn-soft, var(--border))",
                borderRadius: 10,
                padding: "8px 10px",
                background: "var(--warn-soft, var(--surface-2))",
                fontSize: 12,
                color: "var(--warn, var(--text-2))",
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              <span>
                {aiConfigured
                  ? "⚠ La IA no respondió esta vez — interpretación básica (no mapea nombres de ciudad a IATA). Completá los chips en rojo o reintentá."
                  : "⚠ Falta configurar la IA (OPENROUTER_API_KEY en .env.local y reiniciar el server). Mientras tanto, interpretación básica."}
              </span>
              <button type="button" className="link" onClick={interpret} disabled={interpreting}>
                Reintentar
              </button>
            </div>
          )}

          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center" }}>
            <ChipInput
              label="Origen (IATA)"
              value={origins.join(", ")}
              onChange={(v) => setRoute("origins", v)}
              placeholder="COR"
              missing={origins.length === 0}
              width={100}
            />
            <ChipInput
              label="Destino (IATA)"
              value={destinations.join(", ")}
              onChange={(v) => setRoute("destinations", v)}
              placeholder="MAD"
              missing={destinations.length === 0}
              width={100}
            />
            <ChipInput
              label="Desde"
              type="date"
              value={intent.dateWindow?.start ?? ""}
              onChange={(v) =>
                patchIntent({
                  dateWindow: { start: v, windowDays: intent.dateWindow?.windowDays ?? 30 },
                })
              }
              missing={!intent.dateWindow?.start || startPast}
              width={140}
            />
            <ChipInput
              label="Ventana (días)"
              type="number"
              value={String(intent.dateWindow?.windowDays ?? "")}
              onChange={(v) =>
                patchIntent({
                  dateWindow: {
                    start: intent.dateWindow?.start ?? "",
                    windowDays: Math.max(1, Math.min(60, Number(v) || 30)),
                  },
                })
              }
              width={70}
            />
            <ChipInput
              label="Noches mín"
              type="number"
              value={String(intent.nightsRange?.min ?? "")}
              onChange={(v) =>
                patchIntent({
                  nightsRange: {
                    min: Math.max(1, Number(v) || 1),
                    max: intent.nightsRange?.max ?? Math.max(1, Number(v) || 1),
                  },
                })
              }
              width={64}
            />
            <ChipInput
              label="máx"
              type="number"
              value={String(intent.nightsRange?.max ?? "")}
              onChange={(v) =>
                patchIntent({
                  nightsRange: {
                    min: intent.nightsRange?.min ?? Math.max(1, Number(v) || 1),
                    max: Math.max(1, Number(v) || 1),
                  },
                })
              }
              width={64}
            />
            <ChipInput
              label="Adultos"
              type="number"
              value={String(intent.passengers?.adults ?? 1)}
              onChange={(v) =>
                patchIntent({
                  passengers: {
                    adults: Math.max(1, Number(v) || 1),
                    children: intent.passengers?.children ?? 0,
                    infantsInSeat: intent.passengers?.infantsInSeat ?? 0,
                    infantsOnLap: intent.passengers?.infantsOnLap ?? 0,
                  },
                })
              }
              width={56}
            />
            <ChipInput
              label="Niños"
              type="number"
              value={String(intent.passengers?.children ?? 0)}
              onChange={(v) =>
                patchIntent({
                  passengers: {
                    adults: intent.passengers?.adults ?? 1,
                    children: Math.max(0, Number(v) || 0),
                    infantsInSeat: intent.passengers?.infantsInSeat ?? 0,
                    infantsOnLap: intent.passengers?.infantsOnLap ?? 0,
                  },
                })
              }
              width={56}
            />
            <ChipInput
              label="Presupuesto USD"
              type="number"
              value={budget != null ? String(budget) : ""}
              onChange={setBudget}
              placeholder="—"
              width={90}
            />
          </div>

          {startPast && (
            <p className="muted" style={{ margin: 0, color: "var(--warn)", fontSize: 12 }}>
              ⚠ La fecha de salida (&quot;Desde&quot;) ya pasó (hoy es {prettyToday}). Corregí el chip en rojo:
              una salida en el pasado devuelve una grilla vacía.
            </p>
          )}

          <div style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
            <button type="button" onClick={runPrimary} disabled={loading || researchLoading || startPast}>
              {loading ? "Buscando…" : researchLoading ? "Comparando destinos…" : "Buscar las mejores combinaciones"}
            </button>
            <span className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>
              {willResearch
                ? "modo: comparar destinos (bot + IA) — explora fechas y aeropuertos"
                : `modo: ${planSearch(intent, { market: defaultMarket }).shape === "month" ? "mes × noches (un destino)" : "búsqueda puntual"}`}
            </span>
          </div>

          {/* Repregunta de clarificación (una) antes de gastar. Editá los chips para
              responderla, o "Buscar igual" para ignorarla y disparar. */}
          {clarify && (
            <div
              style={{
                border: "1px solid var(--accent-border)",
                borderRadius: 12,
                padding: "10px 12px",
                background: "var(--surface-2)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <p style={{ margin: 0, fontSize: 13, color: "var(--text)" }}>
                <strong>Antes de buscar:</strong> {clarify.question}
              </p>
              <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
                <button
                  type="button"
                  className="secondary"
                  onClick={() => {
                    setClarifyDismissed(true);
                    proceed();
                  }}
                  disabled={loading || researchLoading}
                >
                  Buscar igual
                </button>
                <span className="hint" style={{ fontSize: 11, color: "var(--text-3)" }}>
                  o corregí los chips de arriba para responder
                </span>
              </div>
            </div>
          )}

          {/* Confirm de costo antes de gastar en Ignav */}
          {pendingPlan && (
            <div
              style={{
                border: "1px solid var(--accent-border)",
                borderRadius: 12,
                padding: "10px 12px",
                background: "var(--surface-2)",
                display: "flex",
                flexDirection: "column",
                gap: 8,
              }}
            >
              <p style={{ margin: 0, fontSize: 13, color: "var(--text)" }}>
                {pendingPlan.estimatedCost.note}
              </p>
              <div style={{ display: "flex", gap: 10 }}>
                <button type="button" onClick={confirmSearch} disabled={loading}>
                  Confirmar y buscar
                </button>
                <button type="button" className="secondary" onClick={() => setPendingPlan(null)}>
                  Cancelar
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
