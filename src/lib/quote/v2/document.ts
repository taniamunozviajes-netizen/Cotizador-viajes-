/**
 * Modelo del DOCUMENTO para el cliente (vista previa). PURO.
 *
 * Es una proyección de la sesión que no contiene datos del vendedor: ni neto, ni
 * margen, ni proveedor, ni precio por ítem (la suma de ventas por ítem no coincide
 * con el total redondeado y deja ver la estructura de margen). El cliente ve el
 * itinerario, qué incluye y el total por persona.
 */

import { shortDay } from "./items";
import { optionTotals } from "./selectors";
import { paxLabel } from "./builder";
import type { ItemKind, QuoteSessionV2 } from "./types";

export interface DocumentLine {
  kind: ItemKind;
  kindLabel: string;
  title: string;
  meta: string;
  /** Precio orientativo (no reservable): se aclara en el documento. */
  indicative: boolean;
}

export interface DocumentOption {
  id: string;
  label: string;
  lines: DocumentLine[];
  totalUsd: number;
  perPaxUsd: number;
  includes: string[];
  excludes: string[];
  hasIndicative: boolean;
}

export interface ClientDocumentModel {
  title: string;
  clientName?: string;
  paxLabel: string;
  dates?: string;
  validUntil?: string;
  options: DocumentOption[];
}

const KIND_LABEL: Record<ItemKind, string> = {
  flight: "Vuelo",
  hotel: "Alojamiento",
  transfer: "Traslado",
  insurance: "Asistencia",
  extra: "Extra",
};

function lines(text: string | undefined): string[] {
  return (text ?? "")
    .split("\n")
    .map((l) => l.replace(/^[-•·]\s*/, "").trim())
    .filter(Boolean);
}

export function clientDocument(s: QuoteSessionV2): ClientDocumentModel {
  const options = s.options
    .filter((o) => o.items.length > 0)
    .map<DocumentOption>((o) => {
      const t = optionTotals(o);
      const docLines = o.items.map<DocumentLine>((i) => ({
        kind: i.kind,
        kindLabel: KIND_LABEL[i.kind],
        title: i.title,
        meta: i.meta,
        indicative: i.status === "reference" || i.status === "estimated",
      }));
      const includes = lines(o.includes);
      return {
        id: o.id,
        label: o.label,
        lines: docLines,
        totalUsd: t.totalUsd,
        perPaxUsd: t.perPaxUsd,
        // Sin texto cargado, "incluye" es lo que está en la opción.
        includes: includes.length ? includes : docLines.map((l) => `${l.kindLabel}: ${l.title}`),
        excludes: lines(o.excludes),
        hasIndicative: docLines.some((l) => l.indicative),
      };
    });

  const first = s.options.flatMap((o) => o.items).find((i) => i.kind === "flight" && i.startDate);
  const dest = s.intent.route?.destinations?.join(", ");
  return {
    title: dest ? `Propuesta de viaje · ${dest}` : "Propuesta de viaje",
    clientName: s.clientName?.trim() || undefined,
    paxLabel: paxLabel(s.pax),
    dates: first?.startDate
      ? first.endDate
        ? `${shortDay(first.startDate)} al ${shortDay(first.endDate)}`
        : shortDay(first.startDate)
      : undefined,
    validUntil: s.validUntil,
    options,
  };
}
