"use client";

import Cotizador from "@/components/shell/Cotizador";
import { DEFAULT_MARKUP } from "@/app/useSearchController";
import { QuoteProvider } from "@/lib/quote/context";

/**
 * Cotización en curso (borrador). Toda la UI vive en el workspace de 3 zonas
 * (`components/shell`) y la lógica de búsqueda en `useSearchController`.
 */
export default function Home() {
  return (
    <QuoteProvider defaultMarkupPercent={DEFAULT_MARKUP}>
      <Cotizador />
    </QuoteProvider>
  );
}
