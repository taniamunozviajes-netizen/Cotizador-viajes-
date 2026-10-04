/**
 * Fechas "de calendario" en la zona horaria de la agencia.
 *
 * "Hoy" no es lo mismo en UTC que en Buenos Aires: de 21:00 a 24:00 (ART) el
 * server en UTC ya está en "mañana", y la fecha de hoy se descartaba como
 * pasada (la primera fila de la grilla desaparecía). Todo lo que necesite
 * "hoy" pasa por acá. Sin dependencias de Node: lo usan server y cliente.
 *
 * La aritmética de fechas (shiftDate, días de la semana) sigue en UTC sobre
 * strings YYYY-MM-DD: ahí no hay corrimiento.
 */

export const AGENCY_TZ = "America/Argentina/Buenos_Aires";

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    // en-CA formatea como YYYY-MM-DD.
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Fecha de calendario (YYYY-MM-DD) de un instante en una zona horaria. */
export function isoDateInTz(instant: Date, timeZone: string = AGENCY_TZ): string {
  const parts = formatterFor(timeZone).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Hoy (YYYY-MM-DD) en la zona de la agencia. `now` es inyectable para tests. */
export function todayInAgencyTz(now: Date = new Date()): string {
  return isoDateInTz(now, AGENCY_TZ);
}
