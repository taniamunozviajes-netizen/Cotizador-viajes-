"use client";

/**
 * Pedido del cliente: los campos editables de lo que entendió el copiloto, con la
 * acción de buscar (y su confirmación de costo). Desde F10 la conversación vive en el
 * hilo del copiloto; esto es la ficha que se corrige a mano.
 *
 * Historia: "Contame el viaje" (F3 ampliado, Etapa C) — el FRONT DOOR de la cotización.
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
import { todayInAgencyTz } from "@/lib/dates";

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

/** Campo editable de "Qué entendí". Marca lo que la IA no pudo resolver. */
function ChipInput({
  label,
  value,
  onChange,
  placeholder,
  missing,
  wide = false,
  type = "text",
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  missing?: boolean;
  /** Ocupa las dos columnas de la grilla. */
  wide?: boolean;
  type?: string;
}) {
  return (
    <label className="tb-field" data-wide={wide || undefined} data-missing={missing || undefined}>
      <span className="tb-field-label">{label}</span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={label}
        aria-invalid={missing || undefined}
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

  const [pendingPlan, setPendingPlan] = useState<SearchPlan | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  // Fase 2: se retiró del hot path el "cerebro híbrido" (rankLadder). El research
  // corre siempre la escalera determinista; se reintroducirá una orquestación IA
  // MEDIDA en Fase 3. El código de rankLadder queda parkeado (no borrado).
  const hybrid = false;
  // Fase 2: repregunta de clarificación (una) antes de gastar en la búsqueda.
  const [clarify, setClarify] = useState<Clarification | null>(null);
  const [clarifyDismissed, setClarifyDismissed] = useState(false);

  // Fecha de salida en el PASADO: el motor descarta las fechas anteriores a hoy
  // (buildDepartureRange), así que una salida ya pasada devuelve una grilla VACÍA
  // ("0×N") sin explicación. La detectamos acá y avisamos antes de buscar.
  const todayIso = todayInAgencyTz();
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
  const briefPlan = planSearch(intent, { market: defaultMarket });

  return (
    <div className="tb">
      {msg && <p className="tb-note is-warn">{msg}</p>}

      {/* "Qué entendí": campos editables */}
      {hasIntent && (
        <div className="tb-form">
          <div className="tb-fields">
            <ChipInput
              label="Origen"
              value={origins.join(", ")}
              onChange={(v) => setRoute("origins", v)}
              placeholder="COR"
              missing={origins.length === 0}
            />
            <ChipInput
              label="Destino"
              value={destinations.join(", ")}
              onChange={(v) => setRoute("destinations", v)}
              placeholder="MAD"
              missing={destinations.length === 0}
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
            />
            <ChipInput
              label="Presupuesto (US$)"
              type="number"
              value={budget != null ? String(budget) : ""}
              onChange={setBudget}
              placeholder="—"
            />
            <label className="tb-field">
              <span className="tb-field-label">Presupuesto es</span>
              <select
                value={intent.preferences?.constraints?.budgetPer ?? "total"}
                onChange={(e) =>
                  patchIntent({
                    preferences: {
                      weights: intent.preferences?.weights ?? { ...DEFAULT_WEIGHTS },
                      constraints: {
                        ...intent.preferences?.constraints,
                        budgetPer: e.target.value === "person" ? "person" : "total",
                      },
                    },
                  })
                }
              >
                <option value="total">Total del grupo</option>
                <option value="person">Por persona</option>
              </select>
            </label>
          </div>

          {startPast && (
            <p className="tb-note is-warn">
              La fecha de salida ya pasó (hoy es {prettyToday}). Una salida en el pasado devuelve una grilla vacía.
            </p>
          )}

          <div className="tb-actions">
            <button
              type="button"
              className="ws-btn-primary tb-primary"
              onClick={runPrimary}
              disabled={loading || researchLoading || startPast}
            >
              {loading ? "Buscando…" : researchLoading ? "Comparando destinos…" : willResearch ? "Comparar destinos" : "Buscar precios"}
            </button>
            <span className="tb-hint">
              {willResearch
                ? "Compara destinos: explora fechas y aeropuertos"
                : briefPlan.shape === "month"
                  ? "Grilla de salida × noches"
                  : briefPlan.shape === "days"
                    ? `Solo ida · ${briefPlan.flight.departureDates?.length ?? 1} fechas, una búsqueda por día`
                    : "Búsqueda puntual"}
            </span>
          </div>

          {/* Qué se va a recorrer y qué se asumió (ventana de solo ida, aeropuertos de la ciudad). */}
          {!willResearch && briefPlan.notice && <p className="tb-note">{briefPlan.notice}</p>}

          {/* Repregunta de clarificación (una) antes de gastar. Editá los campos para
              responderla, o "Buscar igual" para ignorarla y disparar. */}
          {clarify && (
            <div className="tb-callout">
              <p>
                <strong>Antes de buscar:</strong> {clarify.question}
              </p>
              <div className="tb-callout-actions">
                <button
                  type="button"
                  className="ws-btn"
                  onClick={() => {
                    setClarifyDismissed(true);
                    proceed();
                  }}
                  disabled={loading || researchLoading}
                >
                  Buscar igual
                </button>
                <span className="tb-hint">o corregí los campos para responder</span>
              </div>
            </div>
          )}

          {/* Confirm de costo antes de gastar en Ignav */}
          {pendingPlan && (
            <div className="tb-callout">
              <p>{pendingPlan.estimatedCost.note}</p>
              <div className="tb-callout-actions">
                <button type="button" className="ws-btn-primary" onClick={confirmSearch} disabled={loading}>
                  Confirmar y buscar
                </button>
                <button type="button" className="ws-btn quiet" onClick={() => setPendingPlan(null)}>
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
