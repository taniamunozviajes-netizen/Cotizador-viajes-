"use client";

/**
 * Context + hook del QuoteSession (Fase 1). Envuelve el árbol de la página con un
 * `useReducer(quoteReducer, initial)` y expone `{ session, dispatch }` vía `useQuote`.
 * Aditivo: convive con los refs de flujo async que siguen en `page.tsx`.
 */

import { createContext, useContext, useReducer, type Dispatch, type ReactNode } from "react";
import {
  initialQuoteSession,
  quoteReducer,
  type QuoteAction,
  type QuoteSession,
} from "./session";

interface QuoteContextValue {
  session: QuoteSession;
  dispatch: Dispatch<QuoteAction>;
}

const QuoteContext = createContext<QuoteContextValue | null>(null);

/** Provee el estado de cotización al árbol. `defaultMarkupPercent` = default de agencia. */
export function QuoteProvider({
  children,
  defaultMarkupPercent = 25,
}: {
  children: ReactNode;
  defaultMarkupPercent?: number;
}) {
  const [session, dispatch] = useReducer(
    quoteReducer,
    defaultMarkupPercent,
    initialQuoteSession,
  );
  return <QuoteContext.Provider value={{ session, dispatch }}>{children}</QuoteContext.Provider>;
}

/** Lee el estado de cotización. Debe usarse dentro de un `<QuoteProvider>`. */
export function useQuote(): QuoteContextValue {
  const ctx = useContext(QuoteContext);
  if (!ctx) throw new Error("useQuote debe usarse dentro de <QuoteProvider>.");
  return ctx;
}
