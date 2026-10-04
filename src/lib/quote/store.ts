/**
 * QuoteStore — persistencia de COTIZACIONES guardadas (Fase 0, single-user local).
 *
 * Una cotización es el objeto de negocio: la `QuoteSessionV2` (intención + opciones
 * con ítems) más metadatos (id, nombre, timestamps). Se guarda
 * como archivo JSON server-side, un archivo por cotización, en `.quotes/`
 * (gitignoreado) — mismo patrón fs que `settings.ts`. Cero dependencias nuevas.
 *
 * SOLO server (usa fs). El cliente habla por las rutas `/api/quote/*` e importa de
 * acá únicamente TIPOS (`import type`), que se borran en el bundle.
 *
 * Camino de upgrade (documentado, NO ahora): si pasa a equipo (varios vendedores),
 * reimplementar `QuoteStore` sobre SQLite. Nada por encima cambia si se respeta la
 * interfaz.
 */

import fs from "node:fs";
import path from "node:path";
import { migrateSession } from "./v2/migrate";
import { shortDay } from "./v2/items";
import { activeOption, optionTotals } from "./v2/selectors";
import type { QuoteSessionV2 } from "./v2/types";
import { todayInAgencyTz } from "@/lib/dates";
import { writeFileAtomic } from "@/lib/fsAtomic";

import { dataPath } from "@/lib/dataDir";
/** Una cotización guardada: la sesión + metadatos de negocio. */
export interface SavedQuote {
  id: string;
  /** Nombre legible que puso el vendedor (o uno derivado por defecto). */
  label: string;
  /** ISO de creación. */
  createdAt: string;
  /** ISO de última modificación. */
  updatedAt: string;
  session: QuoteSessionV2;
}

/** Fila liviana para listar sin traer la sesión entera. */
export interface SavedQuoteSummary {
  id: string;
  label: string;
  createdAt: string;
  updatedAt: string;
  /** Resumen derivado para la lista (destino + total del paquete/vuelo en USD). */
  destination: string | null;
  totalUsd: number | null;
}

/** Entrada para guardar: sesión + nombre opcional; `id` presente = actualizar. */
export interface SaveQuoteInput {
  id?: string;
  label?: string;
  /** Cualquier forma persistida (v1 o v2): se normaliza a v2 al guardar. */
  session: QuoteSessionV2 | unknown;
}

/** Contrato de persistencia. Un backend (fs hoy; SQLite mañana) lo implementa. */
export interface QuoteStore {
  save(input: SaveQuoteInput): Promise<SavedQuote>;
  get(id: string): Promise<SavedQuote | null>;
  list(): Promise<SavedQuoteSummary[]>;
  delete(id: string): Promise<boolean>;
}

const DEFAULT_DIR = dataPath(".quotes");

/** Slug corto y seguro para el filename (letras/números/guiones). */
function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // saca acentos combinados
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
}

/** id = timestamp compacto + slug. Estable, ordenable por creación, único-ish. */
function newId(label: string): string {
  const ts = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14); // yyyymmddhhmmss
  const slug = slugify(label) || "cotizacion";
  return `${ts}-${slug}`;
}

/** Solo ids seguros (evita path traversal desde la API). */
function isSafeId(id: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,80}$/.test(id);
}

function fileFor(dir: string, id: string): string {
  return path.join(dir, `${id}.json`);
}

function ensureDir(dir: string): void {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    /* si ya existe o no se puede, save/list lo reportan */
  }
}

/** Vuelo de la opción activa (snapshot), si hay. */
function activeFlight(session: QuoteSessionV2) {
  return activeOption(session).items.find((i) => i.kind === "flight")?.ref?.flight ?? null;
}

/** Etiqueta por defecto derivada de la intención/selección si el vendedor no puso una. */
function defaultLabel(session: QuoteSessionV2): string {
  const flight = activeFlight(session);
  const dest =
    flight?.inbound?.segments?.[0]?.from ??
    flight?.outbound?.segments?.slice(-1)[0]?.to ??
    session.intent.route?.destinations?.[0] ??
    "Cotización";
  const date =
    activeOption(session).items.find((i) => i.startDate)?.startDate ??
    session.hotelSearch?.checkIn ??
    session.intent.dateWindow?.start ??
    todayInAgencyTz();
  return `${session.clientName?.trim() ? `${session.clientName.trim()} · ` : ""}${dest} · ${shortDay(date)}`;
}

/** Destino + total de la opción activa para el resumen de la lista. */
function summarize(q: SavedQuote): SavedQuoteSummary {
  const s = migrateSession(q.session);
  const option = activeOption(s);
  const destination =
    activeFlight(s)?.outbound?.segments?.slice(-1)[0]?.to ??
    s.intent.route?.destinations?.[0] ??
    null;
  return {
    id: q.id,
    label: q.label,
    createdAt: q.createdAt,
    updatedAt: q.updatedAt,
    destination,
    totalUsd: option.items.length > 0 ? optionTotals(option).totalUsd : null,
  };
}

/**
 * Fábrica del store fs sobre un `dir` (default `.quotes`). Es fábrica para poder
 * instanciarlo en un directorio temporal desde los tests sin tocar el repo.
 */
export function createFsQuoteStore(dir: string = DEFAULT_DIR): QuoteStore {
  const store: QuoteStore = {
    async save(input) {
      ensureDir(dir);
      const now = new Date().toISOString();
      const session = migrateSession(input.session);
      const label = (input.label ?? "").trim() || defaultLabel(session);

      let id = input.id;
      let createdAt = now;
      if (id) {
        if (!isSafeId(id)) throw new Error("id inválido");
        const existing = await store.get(id);
        if (existing) createdAt = existing.createdAt;
      } else {
        id = newId(label);
      }

      const saved: SavedQuote = { id, label, createdAt, updatedAt: now, session };
      writeFileAtomic(fileFor(dir, id), JSON.stringify(saved, null, 2));
      return saved;
    },

    async get(id) {
      if (!isSafeId(id)) return null;
      try {
        const raw = JSON.parse(fs.readFileSync(fileFor(dir, id), "utf8")) as SavedQuote;
        // Las cotizaciones guardadas antes del modelo v2 se migran al leerlas.
        return { ...raw, session: migrateSession(raw.session) };
      } catch {
        return null;
      }
    },

    async list() {
      let files: string[];
      try {
        files = fs.readdirSync(dir).filter((f) => f.endsWith(".json"));
      } catch {
        return []; // dir no existe todavía = sin cotizaciones
      }
      const out: SavedQuoteSummary[] = [];
      for (const f of files) {
        try {
          const q = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) as SavedQuote;
          out.push(summarize(q));
        } catch {
          /* archivo roto → se ignora, no rompe la lista */
        }
      }
      // Más recientes primero.
      out.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1));
      return out;
    },

    async delete(id) {
      if (!isSafeId(id)) return false;
      try {
        fs.unlinkSync(fileFor(dir, id));
        return true;
      } catch {
        return false;
      }
    },
  };
  return store;
}

/** Instancia por defecto del store fs (dir `.quotes/`). La usan las rutas HTTP. */
export const fsQuoteStore: QuoteStore = createFsQuoteStore();
