import { afterEach, describe, expect, it, vi } from "vitest";
import flexFixture from "./__fixtures__/skiplagged-flex.json";
import {
  buildFlexUrl,
  daysBetween,
  fetchSkiplaggedCalendar,
  mapSkiplaggedFlex,
} from "./skiplaggedCalendar";
import { BROWSER_UA } from "./skiplagged";
import type { FlightSearchParams } from "../types";

const defaultParams: FlightSearchParams = {
  origin: "EZE",
  destination: "MAD",
  departureDate: "2026-10-11",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "AR",
  currency: "USD",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("mapSkiplaggedFlex con fixture real", () => {
  it("devuelve días con fechas YYYY-MM-DD válidas y precios en unidades (sin centavos)", () => {
    const res = mapSkiplaggedFlex(flexFixture, defaultParams.departureDate);

    expect(res.days.length).toBeGreaterThan(0);
    for (const day of res.days) {
      expect(day.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(day.empty).toBe(false);
      expect(day.price).not.toBeNull();
      // Verificación clave: ningún precio supera 50.000 (red de seguridad contra centavos)
      expect(day.price!).toBeGreaterThan(0);
      expect(day.price!).toBeLessThan(50000);
      expect(day.currency).toBe("USD");
    }
  });

  it("cheapestDate y cheapestPrice corresponden al día más barato real del fixture", () => {
    const res = mapSkiplaggedFlex(flexFixture, defaultParams.departureDate);

    // En el fixture, la tarifa mínima es 47500 centavos = 475 USD el 2026-10-13
    expect(res.cheapestPrice).toBe(475);
    expect(res.cheapestDate).toBe("2026-10-13");
    expect(res.currency).toBe("USD");

    const cheapestCell = res.days.find((d) => d.date === res.cheapestDate);
    expect(cheapestCell).toBeDefined();
    expect(cheapestCell?.price).toBe(475);
    expect(cheapestCell?.empty).toBe(false);
  });

  it("la cantidad de días mapeados coincide con la cantidad de entradas válidas del fixture", () => {
    const res = mapSkiplaggedFlex(flexFixture, defaultParams.departureDate);

    // El fixture tiene 61 entradas en depart: 52 válidas con precio y 9 con [null, null]
    expect(flexFixture.depart).toHaveLength(61);
    expect(res.days).toHaveLength(52);
    // Verificamos que las fechas mapeadas van desde 2026-10-11 hasta 2026-12-01
    expect(res.days[0].date).toBe("2026-10-11");
    expect(res.days[res.days.length - 1].date).toBe("2026-12-01");
  });

  it("construye un FlightResult de referencia con origen y destino de la clave info", () => {
    const res = mapSkiplaggedFlex(flexFixture, defaultParams.departureDate);
    const firstDay = res.days[0];

    expect(firstDay.result).not.toBeNull();
    expect(firstDay.result?.provider).toBe("skiplagged");
    expect(firstDay.result?.bookable).toBe(false);
    expect(firstDay.result?.price).toBe(629);
    expect(firstDay.result?.currency).toBe("USD");
    expect(firstDay.result?.outbound.segments[0].from).toBe("EZE");
    expect(firstDay.result?.outbound.segments[0].to).toBe("MAD");
    expect(firstDay.result?.bookingUrl).toContain("skiplagged.com/flights/EZE/MAD/2026-10-11");
  });
});

describe("mapSkiplaggedFlex con mocks chicos y casos borde", () => {
  it("saltea elementos mal formados sin romper el resto de los días", () => {
    const rawMalformado = {
      depart: [
        null,
        "cadena_suelta",
        [],
        [1],
        [["2026-10-11"]], // falta array de precios
        [["fecha-invalida", null], [50000, 50000]],
        [["2026-02-30", null], [50000, 50000]], // fecha inexistente en calendario
        [["2026-10-12", null], "no-es-array-precios"],
        [["2026-10-13", null], ["abc", "def"]], // precios no numéricos
        [["2026-10-14", null], [null, null]], // sin precio
        [["2026-10-15", null], [0, -100]], // precios no positivos
        [["2026-10-16", null], [49000, 49000]], // ÚNICA ENTRADA VÁLIDA
      ],
      info: { from: ["Buenos Aires", "EZE"], to: ["Madrid", "MAD"] },
    };

    const res = mapSkiplaggedFlex(rawMalformado, "2026-10-11");
    expect(res.days).toHaveLength(1);
    expect(res.days[0].date).toBe("2026-10-16");
    expect(res.days[0].price).toBe(490);
    expect(res.days[0].offset).toBe(5);
    expect(res.cheapestDate).toBe("2026-10-16");
    expect(res.cheapestPrice).toBe(490);
  });

  it("devuelve un resultado vacío pero válido ante respuesta vacía o sin depart", () => {
    const casos = [null, undefined, {}, { depart: null }, { depart: "no-array" }, { depart: [] }];

    for (const caso of casos) {
      const res = mapSkiplaggedFlex(caso, "2026-10-11");
      expect(res).toBeDefined();
      expect(res.days).toEqual([]);
      expect(res.cheapestDate).toBeNull();
      expect(res.cheapestPrice).toBeNull();
      expect(res.currency).toBeNull();
      expect(res.baseDate).toBe("2026-10-11");
      expect(res.source).toBe("skiplagged");
    }
  });

  it("elige el menor precio positivo si el array de precios tiene distintos valores", () => {
    const raw = {
      depart: [[["2026-10-20", null], [65000, 45000]]],
    };

    const res = mapSkiplaggedFlex(raw, "2026-10-20");
    expect(res.days[0].price).toBe(450);
    expect(res.cheapestPrice).toBe(450);
  });
});

describe("buildFlexUrl", () => {
  it("arma bien la query con los corchetes de counts[adults] codificados", () => {
    const url = buildFlexUrl(defaultParams, "https://skiplagged.com/api");

    expect(url).toContain("https://skiplagged.com/api/flex.php?");
    expect(url).toContain("from=EZE");
    expect(url).toContain("to=MAD");
    expect(url).toContain("depart=2026-10-11");
    expect(url).toContain("counts%5Badults%5D=1");
    expect(url).not.toContain("return=");
  });

  it("incluye el parámetro return cuando se especifica fecha de regreso", () => {
    const paramsConVuelta = { ...defaultParams, returnDate: "2026-10-25" };
    const url = buildFlexUrl(paramsConVuelta, "https://skiplagged.com/api/");

    expect(url).toContain("return=2026-10-25");
    // Verifica que no quede doble barra tras baseUrl
    expect(url).toContain("https://skiplagged.com/api/flex.php");
  });
});

describe("daysBetween", () => {
  it("calcula correctamente la distancia en días UTC", () => {
    expect(daysBetween("2026-10-11", "2026-10-11")).toBe(0);
    expect(daysBetween("2026-10-11", "2026-10-13")).toBe(2);
    expect(daysBetween("2026-10-11", "2026-12-01")).toBe(51);
  });

  it("devuelve 0 ante fechas mal formadas", () => {
    expect(daysBetween("invalida", "2026-10-11")).toBe(0);
  });
});

describe("fetchSkiplaggedCalendar (integración red y mock)", () => {
  it("envía BROWSER_UA en el header HTTP y mapea la respuesta", async () => {
    let capturedHeaders: Record<string, string> | undefined;
    let capturedUrl: string | undefined;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        capturedUrl = url;
        capturedHeaders = init?.headers as Record<string, string>;
        return {
          ok: true,
          status: 200,
          json: async () => flexFixture,
        };
      }),
    );

    const res = await fetchSkiplaggedCalendar(defaultParams);
    expect(capturedUrl).toContain("flex.php");
    expect(capturedHeaders?.["User-Agent"]).toBe(BROWSER_UA);
    expect(res.days).toHaveLength(52);
    expect(res.cheapestPrice).toBe(475);
  });

  it("permite acotar la cantidad de días devueltos con el parámetro opcional days", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => flexFixture,
      })),
    );

    const res = await fetchSkiplaggedCalendar(defaultParams, 10);
    expect(res.days).toHaveLength(10);
    expect(res.days.every((d) => d.offset < 10)).toBe(true);
  });

  it("devuelve datos mock si SKIPLAGGED_USE_MOCK es true sin llamar a fetch", async () => {
    vi.stubEnv("SKIPLAGGED_USE_MOCK", "true");
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    const res = await fetchSkiplaggedCalendar(defaultParams, 15);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.days).toHaveLength(15);
    expect(res.cheapestPrice).toBeGreaterThan(0);
    expect(res.currency).toBe("USD");
  });

  it("lanza ApiError ante fallo HTTP del endpoint", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 403,
        text: async () => "Forbidden",
      })),
    );

    await expect(fetchSkiplaggedCalendar(defaultParams)).rejects.toThrow();
  });
});
