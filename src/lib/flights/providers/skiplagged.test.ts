import { describe, expect, it } from "vitest";
import {
  buildSkiplaggedUrl,
  centsToUnits,
  endsAtDestination,
  mapSkiplaggedItems,
  secondsToMinutes,
  skiplaggedErrorCode,
} from "./skiplagged";
import type { FlightLeg, FlightSearchParams } from "../types";
import searchFixture from "./__fixtures__/skiplagged-search.json";

const defaultParams: FlightSearchParams = {
  origin: "EZE",
  destination: "MAD",
  departureDate: "2026-11-10",
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "AR",
  currency: "USD",
};

describe("centsToUnits", () => {
  it("convierte centavos a unidades", () => {
    expect(centsToUnits(45900)).toBe(459);
  });

  it("devuelve 0 para 0, valores no numéricos y NaN", () => {
    expect(centsToUnits(0)).toBe(0);
    expect(centsToUnits("invalido")).toBe(0);
    expect(centsToUnits(undefined)).toBe(0);
    expect(centsToUnits(null)).toBe(0);
    expect(centsToUnits(NaN)).toBe(0);
  });

  it("redondea centavos con decimales raros al valor entero más cercano", () => {
    expect(centsToUnits(45900.6)).toBe(459.01);
    expect(centsToUnits(45900.4)).toBe(459);
  });

  it("ningún resultado del fixture real tiene precio absurdo (red de seguridad centavos)", () => {
    const results = mapSkiplaggedItems(searchFixture, defaultParams);
    expect(results.length).toBeGreaterThan(0);
    for (const r of results) {
      expect(r.price).toBeGreaterThan(0);
      expect(r.price).toBeLessThan(100000);
    }
  });
});

describe("secondsToMinutes", () => {
  it("convierte segundos a minutos", () => {
    expect(secondsToMinutes(7200)).toBe(120);
  });

  it("devuelve undefined para valores indefinidos o no numéricos (no 0)", () => {
    expect(secondsToMinutes(undefined)).toBeUndefined();
    expect(secondsToMinutes("invalido")).toBeUndefined();
    expect(secondsToMinutes(NaN)).toBeUndefined();
  });

  it("redondea los segundos al minuto entero más cercano", () => {
    expect(secondsToMinutes(7230)).toBe(121);
    expect(secondsToMinutes(7190)).toBe(120);
  });
});

describe("mapSkiplaggedItems con fixture real", () => {
  it("devuelve lista no vacía con metadatos correctos y orden ascendente de precio", () => {
    const results = mapSkiplaggedItems(searchFixture, defaultParams);
    expect(results.length).toBeGreaterThan(0);

    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      expect(r.provider).toBe("skiplagged");
      expect(r.bookable).toBe(false);
      expect(r.currency).toBe("USD");
      expect(r.outbound.segments.length).toBeGreaterThan(0);

      if (i > 0) {
        expect(r.price).toBeGreaterThanOrEqual(results[i - 1].price);
      }
    }
  });

  it("genera segmentos bien formados en el primer resultado", () => {
    const results = mapSkiplaggedItems(searchFixture, defaultParams);
    const firstSegment = results[0].outbound.segments[0];

    expect(firstSegment.from).toMatch(/^[A-Z]{3}$/);
    expect(firstSegment.to).toMatch(/^[A-Z]{3}$/);
    expect(firstSegment.departsAt.length).toBeGreaterThan(0);
    expect(firstSegment.arrivesAt.length).toBeGreaterThan(0);
    expect(firstSegment.carrier).toMatch(/^[A-Z0-9]{2,3}$/);
  });

  it("descarta el vuelo hidden-city del fixture (237 resultados finales) y todos terminan en MAD", () => {
    // El fixture original trae 238 itinerarios, pero 1 es EZE->GRU->MAD->ORY (hidden-city).
    const results = mapSkiplaggedItems(searchFixture, defaultParams);
    expect(results).toHaveLength(237);

    for (const r of results) {
      const segs = r.outbound.segments;
      const lastSegment = segs[segs.length - 1];
      expect(lastSegment.to).toBe("MAD");
    }
  });
});

describe("endsAtDestination", () => {
  it("devuelve true si el último segmento termina en el destino", () => {
    const leg: FlightLeg = {
      carrier: "AR",
      durationMinutes: 720,
      stops: 1,
      segments: [
        {
          from: "EZE",
          to: "BCN",
          departsAt: "2026-11-10T10:00:00",
          arrivesAt: "2026-11-10T18:00:00",
          carrier: "AR",
        },
        {
          from: "BCN",
          to: "MAD",
          departsAt: "2026-11-10T20:00:00",
          arrivesAt: "2026-11-10T21:30:00",
          carrier: "IB",
        },
      ],
    };

    expect(endsAtDestination(leg, "MAD")).toBe(true);
  });

  it("devuelve false si el destino pedido es una escala intermedia y el vuelo sigue a otro lado (hidden-city)", () => {
    const leg: FlightLeg = {
      carrier: "AR",
      durationMinutes: 900,
      stops: 2,
      segments: [
        {
          from: "EZE",
          to: "MAD",
          departsAt: "2026-11-10T10:00:00",
          arrivesAt: "2026-11-10T22:00:00",
          carrier: "AR",
        },
        {
          from: "MAD",
          to: "ORY",
          departsAt: "2026-11-11T06:00:00",
          arrivesAt: "2026-11-11T08:00:00",
          carrier: "IB",
        },
      ],
    };

    expect(endsAtDestination(leg, "MAD")).toBe(false);
  });

  it("es insensible a mayúsculas/minúsculas y tolera espacios en el destino", () => {
    const leg: FlightLeg = {
      carrier: "AR",
      durationMinutes: 720,
      stops: 0,
      segments: [
        {
          from: "EZE",
          to: "MAD",
          departsAt: "2026-11-10T10:00:00",
          arrivesAt: "2026-11-10T22:00:00",
          carrier: "AR",
        },
      ],
    };

    expect(endsAtDestination(leg, "mad")).toBe(true);
    expect(endsAtDestination(leg, "  MAD  ")).toBe(true);
  });
});

describe("resolución de aerolíneas y nombres", () => {
  it("resuelve nombre largo para leg.carrier y código corto para segment.carrier desde airlines", () => {
    const mock = {
      airlines: {
        AR: { name: "Aerolíneas Argentinas" },
      },
      flights: {
        fl_eze_mad: {
          count: 1,
          duration: 43200,
          segments: [
            {
              airline: "AR",
              flight_number: 1132,
              departure: { airport: "EZE", time: "2026-11-10T23:55:00-03:00" },
              arrival: { airport: "MAD", time: "2026-11-11T16:10:00+01:00" },
              duration: 43200,
            },
          ],
        },
      },
      itineraries: {
        outbound: [
          {
            flight: "fl_eze_mad",
            one_way_price: 85000,
          },
        ],
      },
    };

    const results = mapSkiplaggedItems(mock, defaultParams);
    expect(results).toHaveLength(1);

    const r = results[0];
    expect(r.outbound.carrier).toBe("Aerolíneas Argentinas");
    expect(r.outbound.segments[0].carrier).toBe("AR");
    expect(r.outbound.segments[0].operatingCarrier).toBe("Aerolíneas Argentinas");
  });
});

describe("robustez y filtrado", () => {
  it("descarta itinerarios cuyo flight no existe en flights", () => {
    const mock = {
      flights: {},
      itineraries: {
        outbound: [
          { flight: "clave_inexistente", one_way_price: 45000 },
        ],
      },
    };

    expect(mapSkiplaggedItems(mock, defaultParams)).toEqual([]);
  });

  it("descarta itinerarios con one_way_price igual a 0 o negativo", () => {
    const mock = {
      flights: {
        fl_free: {
          count: 1,
          segments: [
            {
              airline: "AR",
              departure: { airport: "EZE", time: "2026-11-10T10:00:00" },
              arrival: { airport: "MAD", time: "2026-11-10T22:00:00" },
            },
          ],
        },
      },
      itineraries: {
        outbound: [
          { flight: "fl_free", one_way_price: 0 },
          { flight: "fl_free", one_way_price: -100 },
        ],
      },
    };

    expect(mapSkiplaggedItems(mock, defaultParams)).toEqual([]);
  });

  it("devuelve array vacío ante respuestas vacías o sin itineraries.outbound", () => {
    expect(mapSkiplaggedItems(null, defaultParams)).toEqual([]);
    expect(mapSkiplaggedItems(undefined, defaultParams)).toEqual([]);
    expect(mapSkiplaggedItems({}, defaultParams)).toEqual([]);
    expect(mapSkiplaggedItems({ itineraries: {} }, defaultParams)).toEqual([]);
    expect(mapSkiplaggedItems({ itineraries: { outbound: null } }, defaultParams)).toEqual([]);
  });

  it("filtra hidden-city end-to-end en un mock: conserva solo el que termina en destino", () => {
    const mock = {
      flights: {
        fl_normal: {
          count: 1,
          segments: [
            {
              airline: "IB",
              departure: { airport: "EZE", time: "2026-11-10T12:00:00" },
              arrival: { airport: "MAD", time: "2026-11-11T06:00:00" },
            },
          ],
        },
        fl_hidden_city: {
          count: 2,
          segments: [
            {
              airline: "IB",
              departure: { airport: "EZE", time: "2026-11-10T12:00:00" },
              arrival: { airport: "MAD", time: "2026-11-11T06:00:00" },
            },
            {
              airline: "AF",
              departure: { airport: "MAD", time: "2026-11-11T10:00:00" },
              arrival: { airport: "ORY", time: "2026-11-11T12:00:00" },
            },
          ],
        },
      },
      itineraries: {
        outbound: [
          { flight: "fl_normal", one_way_price: 60000 },
          { flight: "fl_hidden_city", one_way_price: 35000 },
        ],
      },
    };

    const results = mapSkiplaggedItems(mock, defaultParams);
    expect(results).toHaveLength(1);
    expect(results[0].price).toBe(600);
    expect(results[0].outbound.segments[0].to).toBe("MAD");
  });
});

describe("buildSkiplaggedUrl", () => {
  it("incluye from, to, depart, format=v3 y codifica counts[adults]", () => {
    const url = buildSkiplaggedUrl(defaultParams, "https://skiplagged.com/api");

    expect(url).toContain("https://skiplagged.com/api/search.php?");
    expect(url).toContain("from=EZE");
    expect(url).toContain("to=MAD");
    expect(url).toContain("depart=2026-11-10");
    expect(url).toContain("format=v3");
    // Los corchetes deben quedar codificados por URLSearchParams
    expect(url).toContain("counts%5Badults%5D=1");
    expect(url).not.toContain("return=");
    expect(url).not.toContain("counts%5Bchildren%5D");
  });

  it("agrega returnDate y counts[children] codificados cuando están presentes", () => {
    const paramsWithExtras: FlightSearchParams = {
      ...defaultParams,
      returnDate: "2026-11-25",
      children: 2,
    };

    const url = buildSkiplaggedUrl(paramsWithExtras, "https://skiplagged.com/api");

    expect(url).toContain("return=2026-11-25");
    expect(url).toContain("counts%5Bchildren%5D=2");
  });
});

describe("cálculo de escalas (stops)", () => {
  it("deriva stops como count - 1 (ej. count: 3 da stops: 2)", () => {
    const mock = {
      flights: {
        fl_multi: {
          count: 3,
          duration: 80000,
          segments: [
            {
              airline: "AR",
              departure: { airport: "EZE", time: "2026-11-10T10:00:00" },
              arrival: { airport: "GRU", time: "2026-11-10T13:00:00" },
            },
            {
              airline: "LA",
              departure: { airport: "GRU", time: "2026-11-10T15:00:00" },
              arrival: { airport: "LIS", time: "2026-11-11T05:00:00" },
            },
            {
              airline: "TP",
              departure: { airport: "LIS", time: "2026-11-11T08:00:00" },
              arrival: { airport: "MAD", time: "2026-11-11T10:00:00" },
            },
          ],
        },
      },
      itineraries: {
        outbound: [{ flight: "fl_multi", one_way_price: 50000 }],
      },
    };

    const results = mapSkiplaggedItems(mock, defaultParams);
    expect(results).toHaveLength(1);
    expect(results[0].outbound.stops).toBe(2);
  });
});

describe("skiplaggedErrorCode — desafío de Cloudflare", () => {
  const challenge = '<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title>';

  it("un 403/503 con la página de desafío es 'blocked', no un problema de credenciales", () => {
    expect(skiplaggedErrorCode(403, challenge)).toBe("blocked");
    expect(skiplaggedErrorCode(503, challenge)).toBe("blocked");
  });

  it("un 403 con JSON u otro status cae al código genérico", () => {
    expect(skiplaggedErrorCode(403, '{"error":"forbidden"}')).toBeUndefined();
    expect(skiplaggedErrorCode(500, challenge)).toBeUndefined();
  });
});
