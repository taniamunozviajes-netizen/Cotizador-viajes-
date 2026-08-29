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

const HEALTH_COLOR: Record<string, string> = {
  green: "#16a34a",
  yellow: "#d97706",
  red: "#dc2626",
  unknown: "#9ca3af",
};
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
  calls: number;
  circuitOpen: boolean;
}
interface ProviderInfo {
  id: string;
  label: string;
  bookable: boolean;
  resolvesBookingLinks: boolean;
  metrics: Metrics;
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
        <div className="spacer" style={{ flex: 1 }} />
        <button className="icon-btn" aria-label="Cambiar tema" onClick={toggleTheme}>
          {theme === "dark" ? "☀" : "☾"}
        </button>
      </header>

      <main className="page">
        <div className="page-head" style={{ display: "flex", alignItems: "baseline", gap: 12 }}>
          <h1 style={{ margin: 0 }}>Configuración</h1>
          <Link href="/" className="muted">
            ← volver al cotizador
          </Link>
          {savedAt && <span className="muted" style={{ marginLeft: "auto" }}>Guardado {savedAt}</span>}
        </div>
        <p className="subtitle muted">
          Proveedores, márgenes y punto de venta. Los cambios se aplican al instante (override sobre el
          <code className="mono"> .env</code>).
        </p>

        {/* --- PROVEEDORES --- */}
        <section className="card" style={{ marginTop: 16 }}>
          <div className="card-head">
            <div className="section-label">Proveedores de vuelos</div>
            <button className="icon-btn sm" onClick={refreshHealth}>↻ actualizar</button>
          </div>

          <div className="rows" style={{ display: "grid", gap: 12 }}>
            {CATALOG.map((c) => {
              const p = providers[c.id];
              const isOn = c.alwaysOn || enabled.has(c.id);
              const m = p?.metrics;
              const health = isOn ? m?.health ?? "unknown" : "unknown";
              return (
                <div key={c.id} className="card" style={{ padding: 14 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                    <span
                      title={HEALTH_LABEL[health]}
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: "50%",
                        background: HEALTH_COLOR[health],
                        flex: "0 0 auto",
                      }}
                    />
                    <strong>{c.label}</strong>
                    <span className="badge">{p?.bookable ? "Reservable" : "Referencia"}</span>
                    {p?.resolvesBookingLinks && <span className="badge">Links de reserva</span>}
                    <div style={{ flex: 1 }} />
                    <label
                      className="checkbox-row"
                      htmlFor={`prov-${c.id}`}
                      style={{ opacity: c.alwaysOn ? 0.6 : 1 }}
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

                  <div className="muted" style={{ marginTop: 4, fontSize: 13 }}>{c.note}</div>

                  {isOn && (
                    <div className="metrics" style={{ marginTop: 8, display: "flex", gap: 18, flexWrap: "wrap" }}>
                      <span className="metric">
                        Estado: <strong style={{ color: HEALTH_COLOR[health] }}>{HEALTH_LABEL[health]}</strong>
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
                      {m?.lastError && <span className="metric warn">Últ. error: {m.lastError}</span>}
                    </div>
                  )}

                  {isOn && (
                    <div className="btn-row" style={{ marginTop: 10, gap: 12, alignItems: "center" }}>
                      <button
                        className="icon-btn sm"
                        disabled={testing[c.id]}
                        onClick={() => testProvider(c.id)}
                      >
                        {testing[c.id] ? "probando…" : "▶ probar (EZE→MIA)"}
                      </button>
                      {testResult[c.id] && <span className="muted" style={{ fontSize: 13 }}>{testResult[c.id]}</span>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* --- NEGOCIO / MÁRGENES / POS --- */}
        {form && (
          <section className="card" style={{ marginTop: 16 }}>
            <div className="card-head">
              <div className="section-label">Márgenes y punto de venta</div>
            </div>
            <div className="grid-form" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(180px,1fr))", gap: 14 }}>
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
            <div className="btn-row" style={{ marginTop: 14 }}>
              <button className="icon-btn" disabled={saving} onClick={saveBusiness}>
                {saving ? "guardando…" : "Guardar cambios"}
              </button>
              <span className="muted" style={{ fontSize: 13 }}>
                Sales city cambia la región de tarifas de ITA (ej. NYC = tarifas USA).
              </span>
            </div>
          </section>
        )}
      </main>
    </>
  );
}
