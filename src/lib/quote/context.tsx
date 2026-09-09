"use client";

/**
 * Context + hook del QuoteSession (Fase 1). Envuelve el árbol de la página con un
 * `useReducer(quoteReducer, initial)` y expone `{ session, dispatch }` vía `useQuote`.
 * Aditivo: convive con los refs de flujo async que siguen en `page.tsx`.
 *
 * Fase 0 — persistencia de sesión: el estado se hidrata desde `localStorage` al
 * montar y se re-persiste en cada cambio, para que la búsqueda en curso (chips,
 * selección, markup) sobreviva refrescos y cierres del navegador. Tolerante a modo
 * privado / storage bloqueado (todo va en try/catch). SSR-safe: el estado inicial
 * es siempre el default y la hidratación ocurre en un efecto de cliente.
 */

import {
  createContext,
  useContext,
  useEffect,
  useReducer,
  useRef,
  type Dispatch,
  type ReactNode,
} from "react";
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

/** Clave de `localStorage` de la sesión de cotización en curso. */
const STORAGE_KEY = "to-quote-session";

/** Lee la sesión persistida (o null si no hay / storage inaccesible / JSON roto). */
function readStored(): QuoteSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as QuoteSession;
    // Chequeo defensivo mínimo de forma antes de confiar en el snapshot.
    if (!parsed || typeof parsed !== "object" || !parsed.commercial || !parsed.selection) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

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

  // `true` una vez que la hidratación desde localStorage terminó. Evita que el
  // primer efecto de persistencia pise el snapshot guardado con el default.
  const hydrated = useRef(false);

  // Hidratación: una sola vez al montar, en el cliente.
  useEffect(() => {
    const stored = readStored();
    if (stored) dispatch({ type: "HYDRATE", session: stored });
    hydrated.current = true;
  }, []);

  // Persistencia: en cada cambio de sesión (equivale a "en cada dispatch"), pero
  // recién después de hidratar, para no sobrescribir lo guardado al arrancar.
  useEffect(() => {
    if (!hydrated.current) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch {
      /* modo privado / cuota / storage bloqueado: seguimos sin persistir */
    }
  }, [session]);

  return <QuoteContext.Provider value={{ session, dispatch }}>{children}</QuoteContext.Provider>;
}

/** Lee el estado de cotización. Debe usarse dentro de un `<QuoteProvider>`. */
export function useQuote(): QuoteContextValue {
  const ctx = useContext(QuoteContext);
  if (!ctx) throw new Error("useQuote debe usarse dentro de <QuoteProvider>.");
  return ctx;
}
