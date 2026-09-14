/** Formato único de montos de la cotización: US$ sin decimales, separador es-AR. */
export function usd(n: number): string {
  return `US$ ${Math.round(n).toLocaleString("es-AR")}`;
}

/** Monto con signo explícito ("+US$ 48", "−US$ 12"); "US$ 0" sin signo. */
export function usdSigned(n: number): string {
  const r = Math.round(n);
  if (r === 0) return usd(0);
  return `${r > 0 ? "+" : "−"}${usd(Math.abs(r))}`;
}

/** Número sin moneda (para columnas con la moneda en el encabezado). */
export function amount(n: number): string {
  return Math.round(n).toLocaleString("es-AR");
}
