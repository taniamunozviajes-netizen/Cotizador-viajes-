"use client";

import { useEffect, useRef, useState } from "react";
import CopilotPane from "./CopilotPane";
import QuotePane from "./QuotePane";
import Sheet from "./Sheet";
import Workspace from "./Workspace";
import ClientDocument from "@/components/quote/ClientDocument";
import PriceDigits from "@/components/motion/PriceDigits";
import { IconSearch, IconSpark } from "@/components/icons";
import type { SearchController } from "@/app/useSearchController";
import type { Detent } from "@/lib/ui/sheet";
import { activeOption, optionTotals } from "@/lib/quote/v2/selectors";
import { usd } from "@/lib/ui/money";

interface Props {
  c: SearchController;
  searchRequest: number;
}

type Surface = "copilot" | "workspace";

/**
 * Teléfono (< 768): una superficie a la vez. Copiloto o Workspace desde la barra
 * inferior; la cotización es SIEMPRE visible como mini-barra (opción · ítems · total)
 * que se abre como hoja con detents media / completa.
 */
export default function MobileShell({ c, searchRequest }: Props) {
  const [surface, setSurface] = useState<Surface>("copilot");
  const [sheet, setSheet] = useState<Detent>("closed");
  const [preview, setPreview] = useState(false);
  const option = activeOption(c.session);
  const totals = optionTotals(option);

  // Al lanzar una búsqueda desde el copiloto, mostrar el workspace (ahí llegan los datos).
  const epoch = useRef(c.searchEpoch);
  useEffect(() => {
    if (c.searchEpoch === epoch.current) return;
    epoch.current = c.searchEpoch;
    setSurface("workspace");
  }, [c.searchEpoch]);
  useEffect(() => {
    if (searchRequest > 0) setSurface("workspace");
  }, [searchRequest]);

  return (
    <div className="mb-shell">
      <div className="mb-surface" hidden={surface !== "copilot"}>
        <CopilotPane c={c} pane={{ state: "normal", width: 0 }} onToggle={() => setSurface("workspace")} toggleKeys="" />
      </div>
      <div className="mb-surface" hidden={surface !== "workspace"}>
        <Workspace
          c={c}
          mode={preview ? "preview" : "normal"}
          searchRequest={searchRequest}
          preview={preview ? <ClientDocument session={c.session} onExit={() => setPreview(false)} /> : null}
        />
      </div>

      <div className="mb-bottom">
        {sheet === "closed" && (
          <button type="button" className="mb-quotebar glass-l4" onClick={() => setSheet("half")} aria-label="Abrir cotización">
            <span className="mb-quotebar-label">
              {c.session.options.length > 1 ? `Opción ${option.label}` : "Cotización"}
              <span className="mb-quotebar-count">
                {option.items.length} {option.items.length === 1 ? "ítem" : "ítems"}
              </span>
            </span>
            <span className="mb-quotebar-total">
              {option.items.length ? <PriceDigits value={totals.totalUsd} format={usd} /> : "—"}
            </span>
          </button>
        )}
        <nav className="mb-tabbar glass-l4" aria-label="Superficies">
          <button type="button" aria-pressed={surface === "copilot"} onClick={() => setSurface("copilot")}>
            <IconSpark size={18} />
            <span>Copiloto</span>
          </button>
          <button type="button" aria-pressed={surface === "workspace"} onClick={() => setSurface("workspace")}>
            <IconSearch size={18} />
            <span>Buscar</span>
          </button>
        </nav>
      </div>

      <Sheet label="Cotización" detent={sheet} onDetent={setSheet}>
        <QuotePane
          c={c}
          pane={{ state: sheet === "full" ? "editor" : "compact", width: 0 }}
          onToggle={() => setSheet("closed")}
          onSetState={(st) => setSheet(st === "editor" ? "full" : "half")}
          onPreview={() => {
            setPreview((p) => !p);
            setSurface("workspace");
            setSheet("closed");
          }}
          previewing={preview}
        />
      </Sheet>
    </div>
  );
}
