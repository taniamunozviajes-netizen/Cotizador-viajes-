"use client";

import { IconMinus, IconPlus } from "@/components/icons";
import { paxLabel } from "@/lib/quote/v2/builder";
import { optionTotals } from "@/lib/quote/v2/selectors";
import type { Pax, QuoteActionV2, QuoteOption, Rounding } from "@/lib/quote/v2/types";
import { usd } from "@/lib/ui/money";
import PriceDigits from "@/components/motion/PriceDigits";

const ROUNDINGS: Rounding[] = [0, 1, 5, 10];

interface Props {
  option: QuoteOption;
  pax: Pax;
  dispatch: (a: QuoteActionV2) => void;
  /** Densidad compacta: sin control de redondeo (queda la línea si suma). */
  compact?: boolean;
}

/**
 * Neto + margen + redondeo = total. Todo sale de `optionTotals`, así cuadra siempre.
 * Neto, margen y redondeo son del vendedor (`data-seller`): el modo cliente los oculta
 * y queda el total con el por persona.
 */
export default function QuoteTotals({ option, pax, dispatch, compact = false }: Props) {
  const t = optionTotals(option);
  const markup = option.markupPercent;
  const setMarkup = (n: number) =>
    dispatch({ type: "SET_OPTION_MARKUP", percent: Math.max(0, Math.min(100, Math.round(n))), optionId: option.id });
  const overrides = option.items.filter((i) => typeof i.markupPercent === "number").length;

  return (
    <div className="qb-totals">
      <div className="qb-line" data-seller>
        <span>Neto</span>
        <span className="qb-num">{usd(t.netUsd)}</span>
      </div>
      <div className="qb-line" data-seller>
        <span className="qb-markup">
          Margen
          <span className="qb-stepper">
            <button type="button" aria-label="Bajar margen" onClick={() => setMarkup(markup - 1)}>
              <IconMinus size={12} />
            </button>
            <input
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              value={markup}
              aria-label="Margen de la opción (%)"
              onChange={(e) => e.target.value !== "" && setMarkup(Number(e.target.value))}
            />
            <span aria-hidden="true">%</span>
            <button type="button" aria-label="Subir margen" onClick={() => setMarkup(markup + 1)}>
              <IconPlus size={12} />
            </button>
          </span>
          {overrides > 0 && (
            <span className="qb-hint" title="Ítems con margen propio">
              {overrides} con margen propio
            </span>
          )}
        </span>
        <span className="qb-num">{usd(t.marginUsd)}</span>
      </div>
      {!compact ? (
        <div className="qb-line" data-seller>
          <span className="qb-markup">
            Redondeo
            <span className="qb-seg" role="radiogroup" aria-label="Redondear el total">
              {ROUNDINGS.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="radio"
                  aria-checked={option.rounding === r}
                  onClick={() => dispatch({ type: "SET_ROUNDING", rounding: r, optionId: option.id })}
                >
                  {r === 0 ? "No" : r}
                </button>
              ))}
            </span>
          </span>
          <span className="qb-num">{t.roundingUsd > 0 ? `+${usd(t.roundingUsd)}` : "—"}</span>
        </div>
      ) : (
        t.roundingUsd > 0 && (
          <div className="qb-line" data-seller>
            <span>Redondeo</span>
            <span className="qb-num">+{usd(t.roundingUsd)}</span>
          </div>
        )
      )}

      <div className="qb-total">
        <span className="qb-total-label">Total</span>
        <PriceDigits className="qb-total-amount" value={t.totalUsd} format={usd} />
        <span className="qb-total-sub">
          {usd(t.perPaxUsd)} por persona · {paxLabel(pax) || "1 pasajero"}
        </span>
      </div>
    </div>
  );
}
