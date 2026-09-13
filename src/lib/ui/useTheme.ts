"use client";

import { useCallback, useEffect, useState } from "react";

export type Theme = "light" | "dark";

/**
 * Tema claro/oscuro persistido en `localStorage['to-theme']`. El script anti-flash
 * de `layout.tsx` ya aplica `data-theme` antes del primer paint; este hook solo
 * sincroniza el estado de React y lo cambia.
 */
export function useTheme(): { theme: Theme; toggleTheme: () => void } {
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    try {
      setTheme(localStorage.getItem("to-theme") === "dark" ? "dark" : "light");
    } catch {
      /* storage bloqueado: queda claro */
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setTheme((t) => {
      const next: Theme = t === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try {
        localStorage.setItem("to-theme", next);
      } catch {
        /* sin persistencia */
      }
      return next;
    });
  }, []);

  return { theme, toggleTheme };
}
