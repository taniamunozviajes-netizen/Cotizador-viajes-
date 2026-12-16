"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

/** Catálogo de proveedores conocidos (para poder prender/apagar aunque estén off). */
const CATALOG: { id: string; label: string; note: string; alwaysOn?: boolean }[] = [
  { id: "ignav", label: "Ignav", note: "Reservable · emite boletos · con markup", alwaysOn: true },
  { id: "liteapi", label: "LiteAPI", note: "Reservable · precio con impuestos · con markup (prebook/book futuro)" },
  { id: "ola", label: "OLA Mayorista", note: "Reservable en portal · FlyOla/Amadeus · markup fijo USD (sidecar :8792)" },
  { id: "gflights", label: "Google Flights", note: "Referencia · gratis, rápido · links de reserva (round-trip)" },
  { id: "itamx", label: "ITA Matrix", note: "Referencia · profundo (POS) pero lento" },
  { id: "apify-gflights", label: "Google Flights (Apify)", note: "Referencia · scraper pago · fallback" },
  { id: "travelpayouts", label: "Travelpayouts", note: "Referencia · calendario Aviasales (gratis, cache 7d)" },
  { id: "kiwi", label: "Kiwi MCP", note: "Referencia · Kiwi.com vía MCP (gratis, sin key · ida/vuelta y links)" },
];

const HOTEL_CATALOG: { id: string; label: string; note: string; alwaysOn?: boolean }[] = [
  { id: "liteapi", label: "LiteAPI", note: "Bedbank global · rápido (~1–2 s) · markup %", alwaysOn: true },
  { id: "ola", label: "OLA Mayorista", note: "Ola Click · neto agencia + markup fijo USD · IVA y RG 5617 discriminados (~30 s, progresivo)" },
];

const HEALTH_LABEL: Record<string, string> = {
  green: "OK",
  yellow: "Con avisos",
  red: "Circuito abierto",
  unknown: "Sin datos",
};

interface Metrics {
  health: "green" | "yellow" | "red" | "unknown";
  avgLatencyMs: number | null;
  lastLatencyMs: number | null;
  successRate: number | null;
  lastStatus: string | null;
  lastError: string | null;
  lastFailure: { status: string; error: string | null; at: number } | null;
  calls: number;
  realCalls: number;
  circuitOpen: boolean;
}
interface ProviderInfo {
  id: string;
  label: string;
  bookable: boolean;
  resolvesBookingLinks: boolean;
  metrics: Metrics;
  /** Estado del sidecar local (solo ITA Matrix / Google Flights). */
  sidecar?: "up" | "down" | null;
  estimatedSpendUsd: number | null;
}
interface Effective {
  flightsProviders: string[];
  hotelsProviders: string[];
  olaMarkupFixedUsd: number;
  markupDefaultPercent: number;
  flightMarkupPercent: number;
  defaultMarket: string;
  defaultCurrency: string;
  cacheTtlMinutes: number;
  itamxSalesCity: string;
  explorationSources: string[];
}

/** Fuentes que pueden armar la grilla de exploración de fechas (mes × noches). */
const EXPLORATION: Array<{ id: string; label: string; note: string; provider: string }> = [
  { id: "gflights", label: "Google Flights", note: "Rápido (un mes en ~20 s), gratis. Se bloquea un par de minutos si se le pega en ráfaga.", provider: "gflights" },
  { id: "itamx", label: "ITA Matrix", note: "Coincide con la web de ITA. Gratis, más lento (~50 s el mes).", provider: "itamx" },
  { id: "travelpayouts", label: "Travelpayouts", note: "Calendario de precios Aviasales (gratis, cache). Rápido para ver la forma del mes.", provider: "travelpayouts" },
  { id: "ignav-net", label: "Ignav neto", note: "Una búsqueda PAGA por celda. Muestra el neto (sin margen) y el vendible de cada fecha.", provider: "ignav" },
];

const FAILURE_LABEL: Record<string, string> = {
  timeout: "tardó demasiado",
  rate_limited: "límite de consultas",
  error: "error",
};

/** "hace 3 min" a partir de un epoch ms. */
function agoLabel(at: number): string {
  const min = Math.max(0, Math.round((Date.now() - at) / 60_000));
  if (min < 1) return "recién";
  if (min < 60) return `hace ${min} min`;
  const h = Math.round(min / 60);
  return h < 24 ? `hace ${h} h` : `hace ${Math.round(h / 24)} d`;
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: "no-store" });
  return (await r.json()) as T;
}
async function putJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await r.json()) as T;
}
async function postJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await r.json()) as T;
}

export default function ConfiguracionPage() {
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [effective, setEffective] = useState<Effective | null>(null);
  const [providers, setProviders] = useState<Record<string, ProviderInfo>>({});
  const [testing, setTesting] = useState<Record<string, boolean>>({});
  const [testResult, setTestResult] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<string | null>(null);

  // form de negocio (editable)
  const [form, setForm] = useState<Effective | null>(null);

  useEffect(() => {
    const t = (localStorage.getItem("to-theme") as "light" | "dark") || "light";
    setTheme(t);
    document.documentElement.setAttribute("data-theme", t);
  }, []);

  const toggleTheme = () => {
    setTheme((t) => {
      const next = t === "dark" ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try {
        localStorage.setItem("to-theme", next);
      } catch {}
      return next;
    });
  };

  const refreshHealth = useCallback(async () => {
    const data = await getJson<{ providers: ProviderInfo[] }>("/api/flights/providers");
    const map: Record<string, ProviderInfo> = {};
    for (const p of data.providers) map[p.id] = p;
    setProviders(map);
  }, []);

  const refreshSettings = useCallback(async () => {
    const data = await getJson<{ effective: Effective }>("/api/settings");
    setEffective(data.effective);
    setForm(data.effective);
  }, []);

  useEffect(() => {
    refreshSettings();
    refreshHealth();
  }, [refreshSettings, refreshHealth]);

  const enabled = new Set(effective?.flightsProviders ?? []);
  const enabledHotels = new Set(effective?.hotelsProviders ?? ["liteapi"]);

  async function toggleHotelProvider(id: string, on: boolean) {
    if (id === "liteapi") return;
    const current = effective?.hotelsProviders ?? ["liteapi"];
    let next = current.slice();
    if (on && !next.includes(id)) next.push(id);
    if (!on) next = next.filter((x) => x !== id);
    if (!next.includes("liteapi")) next.unshift("liteapi");
    setSaving(true);
    const data = await putJson<{ effective: Effective }>("/api/settings", { hotelsProviders: next });
    setEffective(data.effective);
    setSaving(false);
    setSavedAt(new Date().toLocaleTimeString());
  }

  // Fuentes de exploración: orden de preferencia (las destildadas quedan fuera).
  const explorationOrder = effective?.explorationSources ?? [];
  async function saveExploration(next: string[]) {
    if (next.length === 0) return; // al menos una: sin fuente no hay grilla de exploración
    setSaving(true);
    const data = await putJson<{ effective: Effective }>("/api/settings", { explorationSources: next });
    setEffective(data.effective);
    setSaving(false);
    setSavedAt(new Date().toLocaleTimeString());
  }
  function moveExploration(id: string, delta: -1 | 1) {
    const i = explorationOrder.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= explorationOrder.length) return;
    const next = [...explorationOrder];
    [next[i], next[j]] = [next[j], next[i]];
    void saveExploration(next);
  }
  function toggleExploration(id: string, on: boolean) {
    void saveExploration(on ? [...explorationOrder, id] : explorationOrder.filter((x) => x !== id));
  }

  async function saveProviders(nextIds: string[]) {
    setSaving(true);
    const data = await putJson<{ effective: Effective }>("/api/settings", { flightsProviders: nextIds });
    setEffective(data.effective);
    setSaving(false);
    setSavedAt(new Date().toLocaleTimeString());
    refreshHealth();
  }

  function toggleProvider(id: string, on: boolean) {
    if (id === "ignav") return; // siempre activo
    const current = effective?.flightsProviders ?? ["ignav"];
    let next = current.slice();
    if (on && !next.includes(id)) next.push(id);
    if (!on) next = next.filter((x) => x !== id);
    if (!next.includes("ignav")) next.unshift("ignav");
    saveProviders(next);
  }

  async function testProvider(id: string) {
    setTesting((t) => ({ ...t, [id]: true }));
    setTestResult((r) => ({ ...r, [id]: "" }));
    try {
      const res = await postJson<{
        ok: boolean;
        latencyMs: number;
        count?: number;
        sample?: { price: number; currency: string; carrier: string } | null;
        error?: string;
      }>("/api/flights/providers/test", { provider: id });
      setTestResult((r) => ({
        ...r,
        [id]: res.ok
          ? `✓ ${res.count} resultados en ${res.latencyMs}ms` +
            (res.sample ? ` · desde ${res.sample.currency} ${res.sample.price} (${res.sample.carrier})` : "")
          : `✕ ${res.error ?? "falló"} (${res.latencyMs}ms)`,
      }));
    } catch {
      setTestResult((r) => ({ ...r, [id]: "✕ error de red" }));
    } finally {
      setTesting((t) => ({ ...t, [id]: false }));
      refreshHealth();
    }
  }

  async function saveBusiness() {
    if (!form) return;
    setSaving(true);
    const data = await putJson<{ effective: Effective }>("/api/settings", {
      markupDefaultPercent: form.markupDefaultPercent,
      flightMarkupPercent: form.flightMarkupPercent,
      olaMarkupFixedUsd: form.olaMarkupFixedUsd,
      defaultMarket: form.defaultMarket,
      defaultCurrency: form.defaultCurrency,
      cacheTtlMinutes: form.cacheTtlMinutes,
      itamxSalesCity: form.itamxSalesCity,
    });
    setEffective(data.effective);
    setForm(data.effective);
    setSaving(false);
    setSavedAt(new Date().toLocaleTimeString());
  }

  return (
    <>
      <header className="app-header">
        <div className="brand">TRAVEL ONE</div>
        <div className="u-grow spacer" />
        <button className="icon-btn" aria-label="Cambiar tema" onClick={toggleTheme}>
          {theme === "dark" ? "☀" : "☾"}
        </button>
      </header>

      <main className="page">
        <div className="page-head cfg-head">
          <h1 className="u-m0">Configuración</h1>
          <Link href="/" className="muted">
            ← volver al cotizador
          </Link>
          {savedAt && <span className="muted cfg-saved">Guardado {savedAt}</span>}
        </div>
        <p className="subtitle muted">
          Proveedores, márgenes y punto de venta. Los cambios se aplican al instante (override sobre el
          <code className="mono"> .env</code>).
        </p>

        {/* --- EXPLORACIÓN DE FECHAS --- */}
        {effective && (
          <section className="u-mt16 card">
            <div className="card-head">
              <div className="section-label">Fuente de exploración de fechas</div>
            </div>
            <p className="muted cfg-note">
              Quién arma la grilla salida × noches. Las fuentes de referencia (ITA Matrix, Google Flights) se
              consultan juntas: cada fecha muestra la referencia más baja y el precio de cada una en el detalle
              (la base se puede cambiar arriba de la grilla). El orden define cuál se lista primero y cuándo entra
              Ignav neto: solo si las anteriores no trajeron precios. Las mejores fechas se confirman siempre con
              la fuente vendible.
            </p>
            <div className="rows cfg-rows">
              {[
                ...explorationOrder.map((id) => EXPLORATION.find((e) => e.id === id)).filter((e): e is (typeof EXPLORATION)[number] => Boolean(e)),
                ...EXPLORATION.filter((e) => !explorationOrder.includes(e.id)),
              ].map((src) => {
                const pos = explorationOrder.indexOf(src.id);
                const on = pos >= 0;
                const providerOn = src.provider === "ignav" || enabled.has(src.provider);
                return (
                  <div key={src.id} className="card cfg-card">
                    <div className="cfg-card-head">
                      <strong>{on ? `${pos + 1}. ` : ""}{src.label}</strong>
                      {on && !providerOn && <span className="badge">proveedor apagado: se saltea</span>}
                      <div className="u-grow" />
                      {on && (
                        <>
                          <button className="ws-btn" aria-label={`Subir ${src.label}`} disabled={saving || pos === 0} onClick={() => moveExploration(src.id, -1)}>↑</button>
                          <button className="ws-btn" aria-label={`Bajar ${src.label}`} disabled={saving || pos === explorationOrder.length - 1} onClick={() => moveExploration(src.id, 1)}>↓</button>
                        </>
                      )}
                      <label className="checkbox-row" htmlFor={`exp-${src.id}`}>
                        <input
                          id={`exp-${src.id}`}
                          aria-label={`Usar ${src.label} para explorar fechas`}
                          type="checkbox"
                          checked={on}
                          disabled={saving || (on && explorationOrder.length === 1)}
                          onChange={(e) => toggleExploration(src.id, e.target.checked)}
                        />
                        {on ? "en uso" : "sin usar"}
                      </label>
                    </div>
                    <div className="muted cfg-note">{src.note}</div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* --- PROVEEDORES --- */}
        <section className="u-mt16 card">
          <div className="card-head">
            <div className="section-label">Proveedores de vuelos</div>
            <button className="ws-btn" onClick={refreshHealth}>↻ actualizar</button>
          </div>

          <div className="rows cfg-rows">
            {CATALOG.map((c) => {
              const p = providers[c.id];
              const isOn = c.alwaysOn || enabled.has(c.id);
              const m = p?.metrics;
              const health = isOn ? m?.health ?? "unknown" : "unknown";
              return (
                <div key={c.id} className="card cfg-card">
                  <div className="cfg-card-head">
                    <span className="cfg-health" data-health={health} title={HEALTH_LABEL[health]} />
                    <strong>{c.label}</strong>
                    <span className="badge">{p?.bookable ? "Reservable" : "Referencia"}</span>
                    {p?.resolvesBookingLinks && <span className="badge">Links de reserva</span>}
                    <div className="u-grow" />
                    <label
                      className="checkbox-row"
                      htmlFor={`prov-${c.id}`}
                      data-locked={c.alwaysOn || undefined}
                    >
                      <input
                        id={`prov-${c.id}`}
                        aria-label={c.label}
                        type="checkbox"
                        checked={isOn}
                        disabled={c.alwaysOn || saving}
                        onChange={(e) => toggleProvider(c.id, e.target.checked)}
                      />
                      {c.alwaysOn ? "siempre activo" : isOn ? "activo" : "inactivo"}
                    </label>
                  </div>

                  <div className="muted cfg-note">{c.note}</div>

                  {isOn && (
                    <div className="metrics cfg-metrics">
                      <span className="metric">
                        Estado: <strong className="cfg-health-text" data-health={health}>{HEALTH_LABEL[health]}</strong>
                      </span>
                      {p?.sidecar && (
                        <span className={`metric ${p.sidecar === "down" ? "warn" : ""}`}>
                          Servicio local:{" "}
                          <strong className="cfg-health-text" data-health={p.sidecar === "up" ? "green" : "red"}>
                            {p.sidecar === "up" ? "prendido" : "apagado"}
                          </strong>
                          {p.sidecar === "down" && " — doble clic en services/start-sidecars.cmd"}
                        </span>
                      )}
                      <span className="metric">
                        Latencia media: <strong>{m?.avgLatencyMs != null ? `${m.avgLatencyMs}ms` : "—"}</strong>
                      </span>
                      <span className="metric">
                        Éxito: <strong>{m?.successRate != null ? `${Math.round(m.successRate * 100)}%` : "—"}</strong>
                      </span>
                      <span className="metric">
                        Llamadas: <strong>{m?.calls ?? 0}</strong>
                      </span>
                      {p?.estimatedSpendUsd != null && (
                        <span className="metric" title="Llamadas reales × costo estimado por llamada, desde que arrancó el server">
                          Gasto estimado: <strong>US$ {p.estimatedSpendUsd.toFixed(3)}</strong> ({m?.realCalls ?? 0} requests)
                        </span>
                      )}
                      {m?.lastFailure && (
                        <span className="metric warn">
                          Últ. falla ({agoLabel(m.lastFailure.at)}): {FAILURE_LABEL[m.lastFailure.status] ?? m.lastFailure.status}
                          {m.lastFailure.error ? ` — ${m.lastFailure.error}` : ""}
                        </span>
                      )}
                    </div>
                  )}

                  {isOn && (
                    <div className="btn-row cfg-test">
                      <button
                        className="ws-btn"
                        disabled={testing[c.id]}
                        onClick={() => testProvider(c.id)}
                      >
                        {testing[c.id] ? "probando…" : "▶ probar (EZE→MIA)"}
                      </button>
                      {testResult[c.id] && <span className="muted cfg-note">{testResult[c.id]}</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* --- PROVEEDORES DE HOTELES --- */}
        {effective && (
          <section className="u-mt16 card">
            <div className="card-head">
              <div className="section-label">Proveedores de hoteles</div>
            </div>
            <p className="muted cfg-note">
              LiteAPI responde de inmediato y OLA Mayorista se suma en forma progresiva cuando llega (~30 s), unificando hoteles repetidos.
            </p>
            <div className="rows cfg-rows">
              {HOTEL_CATALOG.map((h) => {
                const isOn = h.alwaysOn || enabledHotels.has(h.id);
                return (
                  <div key={h.id} className="card cfg-card">
                    <div className="cfg-card-head">
                      <strong>{h.label}</strong>
                      <div className="u-grow" />
                      <label className="checkbox-row" htmlFor={`hotel-prov-${h.id}`}>
                        <input
                          id={`hotel-prov-${h.id}`}
                          type="checkbox"
                          checked={isOn}
                          disabled={saving || Boolean(h.alwaysOn)}
                          onChange={(e) => void toggleHotelProvider(h.id, e.target.checked)}
                        />
                        {isOn ? "activo" : "apagado"}
                      </label>
                    </div>
                    <div className="muted cfg-note">{h.note}</div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* --- NEGOCIO / MÁRGENES / POS --- */}
        {form && (
          <section className="u-mt16 card">
            <div className="card-head">
              <div className="section-label">Márgenes y punto de venta</div>
            </div>
            <div className="grid-form cfg-grid">
              <div>
                <label htmlFor="cfg-flight-markup">Markup vuelos (%)</label>
                <input
                  id="cfg-flight-markup"
                  type="number"
                  min={0}
                  max={100}
                  value={form.flightMarkupPercent}
                  onChange={(e) => setForm({ ...form, flightMarkupPercent: Number(e.target.value) })}
                />
              </div>
              <div>
                <label htmlFor="cfg-hotel-markup">Markup hoteles (%)</label>
                <input
                  id="cfg-hotel-markup"
                  type="number"
                  min={0}
                  max={100}
                  value={form.markupDefaultPercent}
                  onChange={(e) => setForm({ ...form, markupDefaultPercent: Number(e.target.value) })}
                />
              </div>
              <div>
                <label htmlFor="cfg-ola-markup">Markup fijo OLA (USD)</label>
                <input
                  id="cfg-ola-markup"
                  type="number"
                  min={0}
                  max={5000}
                  value={form.olaMarkupFixedUsd ?? 250}
                  onChange={(e) => setForm({ ...form, olaMarkupFixedUsd: Number(e.target.value) })}
                />
              </div>
              <div>
                <label htmlFor="cfg-market">Mercado / POS (Ignav)</label>
                <input
                  id="cfg-market"
                  type="text"
                  maxLength={4}
                  value={form.defaultMarket}
                  onChange={(e) => setForm({ ...form, defaultMarket: e.target.value.toUpperCase() })}
                />
              </div>
              <div>
                <label htmlFor="cfg-currency">Moneda</label>
                <input
                  id="cfg-currency"
                  type="text"
                  maxLength={4}
                  value={form.defaultCurrency}
                  onChange={(e) => setForm({ ...form, defaultCurrency: e.target.value.toUpperCase() })}
                />
              </div>
              <div>
                <label htmlFor="cfg-itamx-city">Sales city ITA (POS)</label>
                <input
                  id="cfg-itamx-city"
                  type="text"
                  maxLength={4}
                  placeholder="ej. NYC"
                  value={form.itamxSalesCity}
                  onChange={(e) => setForm({ ...form, itamxSalesCity: e.target.value.toUpperCase() })}
                />
              </div>
              <div>
                <label htmlFor="cfg-cache-ttl">Cache TTL (min)</label>
                <input
                  id="cfg-cache-ttl"
                  type="number"
                  min={0}
                  max={240}
                  value={form.cacheTtlMinutes}
                  onChange={(e) => setForm({ ...form, cacheTtlMinutes: Number(e.target.value) })}
                />
              </div>
            </div>
            <div className="u-mt14 btn-row">
              <button className="ws-btn-primary" disabled={saving} onClick={saveBusiness}>
                {saving ? "guardando…" : "Guardar cambios"}
              </button>
              <span className="muted cfg-note">
                Sales city cambia la región de tarifas de ITA (ej. NYC = tarifas USA).
              </span>
            </div>
          </section>
        )}
      </main>
    </>
  );
}
