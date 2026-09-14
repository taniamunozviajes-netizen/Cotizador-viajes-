"use client";

/**
 * Autoguardado de la cotización (reemplaza al botón "Guardar").
 *
 * Cada cambio real de la sesión (no el modo cliente) espera 2 s de calma y se guarda
 * en `/api/quote`. La primera vez crea el archivo; después actualiza el mismo id, que
 * se recuerda en localStorage para que recargar la página siga sobre la misma
 * cotización. "Nueva cotización" suelta el id.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { hasSaveableContent, saveFingerprint } from "./v2/builder";
import type { QuoteSessionV2 } from "./v2/types";

const ID_KEY = "to-quote-id";
const DEBOUNCE_MS = 2000;

export type SaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

export interface Autosave {
  id: string | null;
  label: string | null;
  status: SaveStatus;
  savedAt: string | null;
  /** Adopta una cotización abierta (ruta o recientes) sin volver a guardarla. */
  adopt: (id: string | null, label?: string | null) => void;
}

export function useAutosave(session: QuoteSessionV2, hydrated: boolean): Autosave {
  const [id, setId] = useState<string | null>(null);
  const [label, setLabel] = useState<string | null>(null);
  const [status, setStatus] = useState<SaveStatus>("idle");
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const lastSaved = useRef<string | null>(null);
  const idRef = useRef<string | null>(null);

  useEffect(() => {
    try {
      const stored = localStorage.getItem(ID_KEY);
      if (stored) {
        idRef.current = stored;
        setId(stored);
      }
    } catch {
      /* sin persistencia del id */
    }
  }, []);

  const adopt = useCallback((next: string | null, nextLabel?: string | null) => {
    idRef.current = next;
    setId(next);
    setLabel(nextLabel ?? null);
    // La sesión que llega con la cotización abierta ya está guardada: no se reescribe.
    lastSaved.current = null;
    try {
      if (next) localStorage.setItem(ID_KEY, next);
      else localStorage.removeItem(ID_KEY);
    } catch {
      /* sin persistencia del id */
    }
  }, []);

  const fingerprint = saveFingerprint(session);
  const saveable = hasSaveableContent(session);

  useEffect(() => {
    // La sesión hidratada (localStorage o una cotización abierta) es la base: solo se
    // guardan los cambios posteriores.
    if (!hydrated) return;
    if (lastSaved.current === null) {
      lastSaved.current = fingerprint;
      return;
    }
    if (fingerprint === lastSaved.current) {
      // Un deshacer volvió a lo guardado: no queda nada pendiente.
      setStatus((st) => (st === "pending" ? "saved" : st));
      return;
    }
    if (!saveable) return;
    setStatus("pending");
    const t = window.setTimeout(async () => {
      setStatus("saving");
      try {
        const res = await fetch("/api/quote", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: idRef.current ?? undefined, session }),
        });
        const data = await res.json();
        if (!res.ok || !data.quote) throw new Error("save failed");
        lastSaved.current = fingerprint;
        idRef.current = data.quote.id;
        setId(data.quote.id);
        setLabel(data.quote.label);
        setSavedAt(data.quote.updatedAt);
        setStatus("saved");
        try {
          localStorage.setItem(ID_KEY, data.quote.id);
        } catch {
          /* sin persistencia del id */
        }
      } catch {
        setStatus("error");
      }
    }, DEBOUNCE_MS);
    return () => window.clearTimeout(t);
    // `session` viaja con `fingerprint`: son el mismo dato.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fingerprint, saveable, hydrated]);

  return { id, label, status, savedAt, adopt };
}
