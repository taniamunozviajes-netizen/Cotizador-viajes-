"use client";

import { clientDocument } from "@/lib/quote/v2/document";
import type { QuoteSessionV2 } from "@/lib/quote/v2/types";
import { usd } from "@/lib/ui/money";

interface Props {
  session: QuoteSessionV2;
  onExit: () => void;
}

function longDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return iso;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString("es-AR", { day: "numeric", month: "long", timeZone: "UTC" });
}

/**
 * Vista previa del documento para el cliente (preset "Armar"). Una columna editorial,
 * sin datos del vendedor: se arma desde `clientDocument`, que no los contiene. Se
 * edita en la columna de la derecha y se ve acá al instante. Sin export todavía.
 */
export default function ClientDocument({ session, onExit }: Props) {
  const doc = clientDocument(session);

  return (
    <div className="doc-shell">
      <div className="doc-bar">
        <span className="doc-bar-title">Vista previa para el cliente</span>
        <span className="doc-bar-hint">Así lo ve el cliente: sin neto, margen ni proveedores.</span>
        <span className="ws-grow" />
        <button type="button" className="ws-btn" onClick={onExit}>
          Volver a buscar
        </button>
      </div>

      <div className="doc-scroll">
        {doc.options.length === 0 ? (
          <div className="ws-empty">
            <p className="ws-empty-title">La cotización está vacía</p>
            <p className="ws-empty-text">Agregá un vuelo o un hotel y la propuesta aparece acá.</p>
          </div>
        ) : (
          <article className="doc">
            <header className="doc-head">
              <p className="doc-brand">Travel One</p>
              <h1>{doc.title}</h1>
              <p className="doc-meta">
                {[doc.clientName && `Para ${doc.clientName}`, doc.paxLabel, doc.dates].filter(Boolean).join(" · ")}
              </p>
            </header>

            {doc.options.map((o) => (
              <section key={o.id} className="doc-option">
                {doc.options.length > 1 && <h2>Opción {o.label}</h2>}
                <ol className="doc-lines">
                  {o.lines.map((l, i) => (
                    <li key={i}>
                      <span className="doc-kind">{l.kindLabel}</span>
                      <span className="doc-line-body">
                        <span className="doc-line-title">{l.title}</span>
                        {l.meta && <span className="doc-line-meta">{l.meta}</span>}
                      </span>
                    </li>
                  ))}
                </ol>

                <div className="doc-lists">
                  <div>
                    <h3>Incluye</h3>
                    <ul>
                      {o.includes.map((x, i) => (
                        <li key={i}>{x}</li>
                      ))}
                    </ul>
                  </div>
                  {o.excludes.length > 0 && (
                    <div>
                      <h3>No incluye</h3>
                      <ul>
                        {o.excludes.map((x, i) => (
                          <li key={i}>{x}</li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>

                <div className="doc-price">
                  <span className="doc-price-pp">
                    {usd(o.perPaxUsd)} <small>por persona</small>
                  </span>
                  <span className="doc-price-total">Total {usd(o.totalUsd)}</span>
                </div>
                {o.hasIndicative && (
                  <p className="doc-fine">Hay precios orientativos que se confirman al reservar.</p>
                )}
              </section>
            ))}

            <footer className="doc-foot">
              {doc.validUntil
                ? `Precios válidos hasta el ${longDate(doc.validUntil)}, sujetos a disponibilidad.`
                : "Precios sujetos a disponibilidad al momento de reservar."}{" "}
              Valores en dólares estadounidenses.
            </footer>
          </article>
        )}
      </div>
    </div>
  );
}
