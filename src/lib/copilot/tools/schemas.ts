/** Piezas de schema compartidas por las tools (zod estricto). */

import { z } from "zod";
import { GROUP_KEYS, SORT_FIELDS, SORT_PROFILES } from "../query";

export const iata = z
  .string()
  .regex(/^[A-Za-z]{3}$/, "Código IATA de 3 letras")
  .transform((s) => s.toUpperCase());
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha YYYY-MM-DD");
export const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora HH:mm");
export const market = z
  .string()
  .regex(/^[A-Za-z]{2}$/, "País ISO-2")
  .transform((s) => s.toUpperCase());
export const cabinClass = z.enum(["economy", "premium_economy", "business", "first"]);
export const weekday = z.number().int().min(0).max(6);

export const paxFields = {
  adults: z.number().int().min(1).max(9).optional(),
  children: z.number().int().min(0).max(8).optional(),
  infantsInSeat: z.number().int().min(0).max(8).optional(),
  infantsOnLap: z.number().int().min(0).max(8).optional(),
};

const timeRange = z.object({ from: hhmm, to: hhmm }).strict();

export const flightFilter = z
  .object({
    minPriceUsd: z.number().min(0).optional(),
    maxPriceUsd: z.number().min(0).optional(),
    pricePer: z.enum(["person", "total"]).optional(),
    minStops: z.number().int().min(0).max(4).optional(),
    maxStops: z.number().int().min(0).max(4).optional(),
    maxLayoverMinutes: z.number().int().min(0).optional(),
    minLayoverMinutes: z.number().int().min(0).optional(),
    maxDurationMinutes: z.number().int().min(0).optional(),
    departureTime: timeRange.optional(),
    arrivalTime: timeRange.optional(),
    weekdays: z.array(weekday).max(7).optional(),
    dateFrom: isoDate.optional(),
    dateTo: isoDate.optional(),
    airlines: z.array(z.string().min(2).max(3)).max(20).optional(),
    excludeAirlines: z.array(z.string().min(2).max(3)).max(20).optional(),
    origins: z.array(iata).max(10).optional(),
    destinations: z.array(iata).max(10).optional(),
    via: z.array(iata).max(10).optional(),
    excludeVia: z.array(iata).max(10).optional(),
    source: z.enum(["reference", "bookable"]).optional(),
    providers: z.array(z.string().min(1)).max(10).optional(),
    checkedBag: z.boolean().optional(),
    excludeSelfTransfer: z.boolean().optional(),
  })
  .strict();

export const sortSpec = z
  .object({
    by: z.enum([...SORT_FIELDS, ...SORT_PROFILES]),
    dir: z.enum(["asc", "desc"]).optional(),
    weights: z
      .object({
        price: z.number().min(0).max(100).optional(),
        duration: z.number().min(0).max(100).optional(),
        stops: z.number().min(0).max(100).optional(),
        schedule: z.number().min(0).max(100).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const groupBy = z.enum(GROUP_KEYS);

export const requirementCriterion = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("maxPriceUsd"), value: z.number().min(0), per: z.enum(["person", "total"]) }).strict(),
  z.object({ kind: z.literal("maxStops"), value: z.number().int().min(0).max(4) }).strict(),
  z.object({ kind: z.literal("maxLayoverMinutes"), value: z.number().int().min(0) }).strict(),
  z.object({ kind: z.literal("departureTime"), from: hhmm, to: hhmm }).strict(),
  z.object({ kind: z.literal("departureWeekdays"), days: z.array(weekday).min(1).max(7) }).strict(),
  z
    .object({
      kind: z.literal("airlines"),
      include: z.array(z.string().min(2).max(3)).optional(),
      exclude: z.array(z.string().min(2).max(3)).optional(),
    })
    .strict(),
  z.object({ kind: z.literal("checkedBag") }).strict(),
]);
