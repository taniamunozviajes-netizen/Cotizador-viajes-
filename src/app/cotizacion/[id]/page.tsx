"use client";

import { useParams } from "next/navigation";
import Cotizador from "@/components/shell/Cotizador";
import { DEFAULT_MARKUP } from "@/app/useSearchController";
import { QuoteProvider } from "@/lib/quote/context";

/** Abre una cotización guardada en el mismo workspace de 3 zonas. */
export default function CotizacionPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <QuoteProvider defaultMarkupPercent={DEFAULT_MARKUP}>
      <Cotizador quoteId={id} />
    </QuoteProvider>
  );
}
