"use client";

/**
 * Context + hook del QuoteSession (v2 desde 2026-09-13). Envuelve el árbol con un
 * `useReducer(quoteReducerV2)` y expone `{ session, dispatch }` vía `useQuote`.
 *
 * Persistencia: el estado se hidrata desde `localStorage` al montar y se re-persiste
 * en cada cambio. La lectura pasa por `migrateSession`, así una sesión v1 guardada
 * antes del modelo v2 se convierte sola. Tolerante a storage bloqueado (try/catch).
 * SSR-safe: el estado inicial es el default y la hidratación ocurre en un efecto.
 */

import {
  createContext,
  useContext,
  useEffect,
  useReducer,
  useState,
  type Dispatch,
  type ReactNode,
} from "react";
import { migrateSession } from "./v2/migrate";
import { initialQuoteSessionV2, quoteReducerV2 } from "./v2/reducer";
import type { QuoteActionV2, QuoteSessionV2 } from "./v2/types";

interface QuoteContextValue {
  session: QuoteSessionV2;
  dispatch: Dispatch<QuoteActionV2>;
  /** true desde el render posterior a la hidratación (el autoguardado espera esto). */
  ready: boolean;
}

const QuoteContext = createContext<QuoteContextValue | null>(null);

/** Clave de `localStorage` de la sesión de cotización en curso. */
const STORAGE_KEY = "to-quote-session";

/** Lee y migra la sesión persistida (null si no hay / storage inaccesible / JSON roto). */
function readStored(defaultMarkup: number): QuoteSessionV2 | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    return migrateSession(JSON.parse(raw), defaultMarkup);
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
    quoteReducerV2,
    defaultMarkupPercent,
    initialQuoteSessionV2,
  );

  // `ready` pasa a true recién en el render POSTERIOR a la hidratación. Con un ref
  // seteado dentro del mismo efecto, el efecto de persistencia del primer commit
  // escribía la sesión vacía en storage y, en StrictMode (dev monta dos veces), la
  // segunda hidratación leía esa sesión vacía: se perdía lo guardado.
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const stored = readStored(defaultMarkupPercent);
    if (stored) dispatch({ type: "HYDRATE", session: stored });
    setReady(true);
  }, [defaultMarkupPercent]);

  useEffect(() => {
    if (!ready) return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
    } catch {
      /* modo privado / cuota / storage bloqueado: seguimos sin persistir */
    }
  }, [session, ready]);

  return <QuoteContext.Provider value={{ session, dispatch, ready }}>{children}</QuoteContext.Provider>;
}

/** Lee el estado de cotización. Debe usarse dentro de un `<QuoteProvider>`. */
export function useQuote(): QuoteContextValue {
  const ctx = useContext(QuoteContext);
  if (!ctx) throw new Error("useQuote debe usarse dentro de <QuoteProvider>.");
  return ctx;
}
