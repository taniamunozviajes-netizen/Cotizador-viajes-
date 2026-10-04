"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";

/** Catálogo de proveedores conocidos (para poder prender/apagar aunque estén off). */
const CATALOG: { id: string; label: string; note: string; alwaysOn?: boolean }[] = [
  { id: "ignav", label: "Ignav", note: "Reservable · emite boletos · con markup", alwaysOn: true },
  { id: "liteapi", label: "LiteAPI", note: "Reservable · precio con impuestos · con markup (prebook/book futuro)" },
  { id: "gflights", label: "Google Flights", note: "Referencia · gratis, rápido · links de reserva (round-trip)" },
  { id: "itamx", label: "ITA Matrix", note: "Referencia · profundo (POS) pero lento" },
  { id: "apify-gflights", label: "Google Flights (Apify)", note: "Referencia · scraper pago · fallback" },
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
  estimatedSpendUsd: number | null;
}
interface Effective {
  flightsProviders: string[];
  markupDefaultPercent: number;
  flightMarkupPercent: number;
  defaultMarket: string;
  defaultCurrency: string;
  cacheTtlMinutes: number;
  itamxSalesCity: string;
}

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
