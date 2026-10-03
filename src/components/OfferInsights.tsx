"use client";

/**
 * Las respuestas a las cuatro preguntas que un vendedor le puede hacer a UNA oferta (F7-UI):
 * ¿es buen precio?, ¿sigue este precio?, ¿sale menos desde otro lado?,
 * ¿conviene por separado?
 *
 * "¿Es buen precio?" va primero porque es la única GRATIS: la contesta nuestro
 * histórico, sin pegarle a ningún proveedor.
 *
 * Vive dentro de la fila expandida de FlightResults. Los bloques aparecen SOLO
 * cuando se pidieron: sin resultado no ocupan espacio, así la fila no se infla
 * para quien no pregunta nada.
 *
 * Regla que no se negocia: un precio que no se pudo verificar en su mercado se
 * muestra sin número. Un guion no se puede cotizar por error; un número sí.
 */

import type { TripStructure } from "@/lib/flights/tripStructure";
import { usd, usdSigned } from "@/lib/ui/money";
import {
  bagsLabel,
  marketRows,
  medianLabel,
  priceContextLabel,
  rangeLabel,
  sourceLabel,
  trendLabel,
  marketsSummary,
  needsRiskAck,
  riskTone,
  structuresSummary,
  toneClass,
  verifyLabel,
  type AsyncState,
} from "@/lib/ui/offerInsights";
import type { CompareMarketsResult } from "@/lib/flights/compareMarkets";
import type { PriceContext } from "@/lib/flights/priceIntelligence";
import type { VerifyOutcome } from "@/lib/flights/verifyParams";

export interface OfferInsightsProps {
  verify?: AsyncState<VerifyOutcome>;
  markets?: AsyncState<CompareMarketsResult>;
  structures?: AsyncState<TripStructure[]>;
  priceContext?: AsyncState<PriceContext>;
  /** Abre el copiloto, donde viven las preguntas sobre esta oferta. */
  onAskCopilot?: () => void;
  /** Agregar una estructura a la cotización (abre el acuse si hace falta). */
  onPickStructure: (s: TripStructure, needsAck: boolean) => void;
}

/** Bloque de carga: la forma de lo que va a llegar, no un spinner suelto. */
function Loading({ label }: { label: string }) {
  return (
    <div className="oi-block" role="status" aria-label={label}>
      <div className="sk oi-sk" />
      <div className="sk oi-sk oi-sk-short" />
    </div>
  );
}

function Failed({ message }: { message: string }) {
  return (
    <div className="oi-block">
      <p className="oi-error">{message}</p>
    </div>
  );
}

export default function OfferInsights({
  verify,
  markets,
  structures,
  priceContext,
  onAskCopilot,
  onPickStructure,
}: OfferInsightsProps) {

  return (
    <div className="oi">
      {/* Las cuatro preguntas se hacen desde el copiloto (con esta oferta en foco);
          acá queda el detalle de lo que respondió. */}
      {onAskCopilot && (
        <p className="oi-foot oi-ask">
          Precio, vigencia, otros mercados o tramos por separado:{" "}
          <button type="button" className="ws-link-btn" onClick={onAskCopilot}>
            preguntale al copiloto
          </button>
          .
        </p>
      )}

      {/* ── ¿Es buen precio? (histórico propio) ──────────────────────────── */}
      {priceContext?.state === "loading" && <Loading label="Consultando el histórico" />}
      {priceContext?.state === "error" && <Failed message={priceContext.error} />}
      {priceContext?.state === "done" &&
        (() => {
          const c = priceContext.data;
          const { text, tone } = priceContextLabel(c);
          const rango = rangeLabel(c);
          const tendencia = trendLabel(c);
          const fuente = sourceLabel(c);
          return (
            <div className="oi-block">
              <div className={toneClass(tone)}>{text}</div>
              {c.source !== "none" && (
                <p className="oi-foot">
                  Mediana {medianLabel(c)}
                  {rango ? ` · rango ${rango}` : ""}
                  {tendencia ? ` · ${tendencia}` : ""}
                  {fuente ? ` · ${fuente}` : ""}
                </p>
              )}
            </div>
          );
        })()}

      {/* ── ¿Sigue este precio? ─────────────────────────────────────────── */}
      {verify?.state === "loading" && <Loading label="Verificando el precio" />}
      {verify?.state === "error" && <Failed message={verify.error} />}
      {verify?.state === "done" &&
        (() => {
          const { text, tone } = verifyLabel(verify.data);
          return (
            <div className="oi-block">
              <div className={toneClass(tone)} role={tone === "high" ? "alert" : undefined}>
                {text}
              </div>
              {verify.data.status === "changed" && (
                <p className="oi-foot">
                  El precio de arriba no cambió: decidí vos si tomás el nuevo.
                </p>
              )}
            </div>
          );
        })()}

      {/* ── Otros mercados ──────────────────────────────────────────────── */}
      {markets?.state === "loading" && <Loading label="Comparando mercados" />}
      {markets?.state === "error" && <Failed message={markets.error} />}
      {markets?.state === "done" && (
        <div className="oi-block">
          <p className="oi-summary">{marketsSummary(markets.data)}</p>
          <table className="oi-markets">
            <thead>
              <tr>
                <th scope="col">Mercado</th>
                <th scope="col">Precio</th>
                <th scope="col">Dif.</th>
                <th scope="col">Estado</th>
              </tr>
            </thead>
            <tbody>
              {marketRows(markets.data).map((r) => (
                <tr key={r.market} data-best={r.best || undefined}>
                  <td>{r.market}</td>
                  <td className="tnum">{r.priceText}</td>
                  <td className="tnum">{r.deltaText}</td>
                  <td>
                    <span className={r.sellable ? "badge" : "badge is-warn"}>
                      {r.sellable ? "vendible" : "referencia"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {marketRows(markets.data)
            .filter((r) => r.warning)
            .map((r) => (
              <p key={`w-${r.market}`} className="oi-foot">
                {r.warning}
              </p>
            ))}
        </div>
      )}

      {/* ── Formas de armarlo ───────────────────────────────────────────── */}
      {structures?.state === "loading" && <Loading label="Buscando los tramos por separado" />}
      {structures?.state === "error" && <Failed message={structures.error} />}
      {structures?.state === "done" && (
        <div className="oi-block">
          <p className="oi-summary">{structuresSummary(structures.data)}</p>
          <div className="oi-structures">
            {structures.data.map((s) => (
              <article key={s.id} className="oi-structure">
                <header className="oi-structure-head">
                  <span className="oi-structure-kind">
                    {s.kind === "round-trip" ? "Ida y vuelta" : "Por separado"}
                  </span>
                  <span className="oi-structure-price tnum">{usd(s.totalUsd)}</span>
                  {s.savingUsd !== null && s.savingUsd !== 0 && (
                    <span className="oi-structure-delta tnum">{usdSigned(s.savingUsd)}</span>
                  )}
                </header>
                <p className="oi-structure-meta">
                  {s.conditions.tickets === 1 ? "1 ticket" : `${s.conditions.tickets} tickets`}
                  {" · "}
                  {s.conditions.carriers.join(" / ") || "—"}
                  {" · "}
                  {bagsLabel(s)}
                </p>
                {/* Los riesgos NO se colapsan: es la mitad de la información. */}
                {s.risks.map((r) => (
                  <div
                    key={r.code}
                    className={toneClass(riskTone(r.severity))}
                    role={r.severity === "high" ? "alert" : undefined}
                  >
                    {r.message}
                  </div>
                ))}
                <div className="oi-structure-foot">
                  <button
                    type="button"
                    className="ws-btn"
                    onClick={() => onPickStructure(s, needsRiskAck(s))}
                  >
                    Agregar esta forma
                  </button>
                </div>
              </article>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
