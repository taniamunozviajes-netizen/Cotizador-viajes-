import { describe, expect, it } from "vitest";
import {
  buildComparableStructures,
  buildOneWayCombo,
  MIN_SAVING_USD,
} from "./oneWayCombo";
import type { FlightLeg, FlightResult, FlightSegment } from "@/lib/flights/types";

// ponytail: mock mínimo de segmento; si agregamos escalas complejas pasar segments explícitos.
function makeSegment(overrides: Partial<FlightSegment> = {}): FlightSegment {
  return {
    from: "EZE",
    to: "MAD",
    carrier: "IB",
    flightNumber: "6844",
    departsAt: "2026-11-10T12:00:00Z",
    arrivesAt: "2026-11-11T05:00:00Z",
    durationMinutes: 720,
    ...overrides,
  };
}

// ponytail: mock de oferta copiando el patrón de tripStructure.test.ts.
function makeOffer(overrides: Partial<FlightResult> = {}): FlightResult {
  const carrier = overrides.outbound?.carrier ?? "IB";
  const segments = overrides.outbound?.segments ?? [makeSegment({ carrier })];

  const outbound: FlightLeg = {
    carrier,
    durationMinutes: 720,
    stops: segments.length - 1,
    ...overrides.outbound,
    segments,
  };

  return {
    id: "offer-test",
    provider: "ignav",
    bookable: true,
    ignavId: "ig-test",
    price: 500,
    priceUsd: 500,
    currency: "USD",
    cabinClass: "economy",
    inbound: null,
    bookingUrl: "",
    bags: { carryOn: 1, checked: 1 },
    ...overrides,
    outbound,
  };
}

describe("buildOneWayCombo — Regla de ahorro contra el round-trip", () => {
  it("devuelve null si el ahorro es menor a MIN_SAVING_USD (10 USD con mínimo 30)", () => {
    // RT sale 1000 USD, ida 500 + vuelta 490 = 990 USD -> ahorro 10 USD < 30 USD
    const rt = makeOffer({ id: "rt-1", price: 1000, priceUsd: 1000 });
    const ida = makeOffer({ id: "ida-1", price: 500, priceUsd: 500 });
    const vuelta = makeOffer({ id: "vuelta-1", price: 490, priceUsd: 490 });

    const combo = buildOneWayCombo({
      roundTrip: rt,
      outbounds: [ida],
      inbounds: [vuelta],
    });

    expect(combo).toBeNull();
  });

  it("devuelve la estructura si el ahorro supera el mínimo (100 USD de ahorro)", () => {
    // RT sale 1000 USD, ida 500 + vuelta 400 = 900 USD -> ahorro 100 USD >= 30 USD
    const rt = makeOffer({ id: "rt-1", price: 1000, priceUsd: 1000 });
    const ida = makeOffer({ id: "ida-1", price: 500, priceUsd: 500 });
    const vuelta = makeOffer({ id: "vuelta-1", price: 400, priceUsd: 400 });

    const combo = buildOneWayCombo({
      roundTrip: rt,
      outbounds: [ida],
      inbounds: [vuelta],
    });

    expect(combo).not.toBeNull();
    expect(combo?.totalUsd).toBe(900);
    expect(combo?.savingUsd).toBe(-100);
  });

  it("sin round-trip de referencia devuelve la combinación igual con savingUsd en null", () => {
    // Al no haber RT para contrastar, no calcula ahorro pero arma la estructura
    const ida = makeOffer({ id: "ida-1", price: 400, priceUsd: 400 });
    const vuelta = makeOffer({ id: "vuelta-1", price: 450, priceUsd: 450 });

    const combo = buildOneWayCombo({
      roundTrip: null,
      outbounds: [ida],
      inbounds: [vuelta],
    });

    expect(combo).not.toBeNull();
    expect(combo?.totalUsd).toBe(850);
    expect(combo?.savingUsd).toBeNull();
  });
});

describe("buildOneWayCombo — Validación de tramos requeridos", () => {
  it("devuelve null si falta la ida", () => {
    const vuelta = makeOffer({ id: "vuelta-1", price: 400, priceUsd: 400 });
    const combo = buildOneWayCombo({
      roundTrip: null,
      outbounds: [],
      inbounds: [vuelta],
    });
    expect(combo).toBeNull();
  });

  it("devuelve null si falta la vuelta", () => {
    const ida = makeOffer({ id: "ida-1", price: 400, priceUsd: 400 });
    const combo = buildOneWayCombo({
      roundTrip: null,
      outbounds: [ida],
      inbounds: [],
    });
    expect(combo).toBeNull();
  });

  it("devuelve null si faltan ambos tramos", () => {
    const combo = buildOneWayCombo({
      roundTrip: null,
      outbounds: [],
      inbounds: [],
    });
    expect(combo).toBeNull();
  });
});

describe("buildOneWayCombo — Selección del candidato más barato", () => {
  it("elige el más barato de cada lista de candidatos y no el primero", () => {
    // Lista de idas desordenada en precio
    const idaCara = makeOffer({ id: "ida-cara", price: 600, priceUsd: 600 });
    const idaBarata = makeOffer({ id: "ida-barata", price: 380, priceUsd: 380 });
    const idaMedia = makeOffer({ id: "ida-media", price: 450, priceUsd: 450 });

    // Lista de vueltas desordenada en precio
    const vueltaMedia = makeOffer({ id: "vuelta-media", price: 480, priceUsd: 480 });
    const vueltaBarata = makeOffer({ id: "vuelta-barata", price: 320, priceUsd: 320 });
    const vueltaCara = makeOffer({ id: "vuelta-cara", price: 700, priceUsd: 700 });

    const combo = buildOneWayCombo({
      roundTrip: null,
      outbounds: [idaCara, idaBarata, idaMedia],
      inbounds: [vueltaMedia, vueltaBarata, vueltaCara],
    });

    expect(combo).not.toBeNull();
    expect(combo?.legs[0].offer.id).toBe("ida-barata");
    expect(combo?.legs[1].offer.id).toBe("vuelta-barata");
    expect(combo?.totalUsd).toBe(700);
  });
});

describe("buildOneWayCombo — Forma de la estructura y riesgos", () => {
  it("devuelve estructura kind one-way-combo con dos tramos y riesgo separate-tickets", () => {
    const ida = makeOffer({ id: "ida-1", price: 400, priceUsd: 400 });
    const vuelta = makeOffer({ id: "vuelta-1", price: 400, priceUsd: 400 });

    const combo = buildOneWayCombo({
      roundTrip: null,
      outbounds: [ida],
      inbounds: [vuelta],
    });

    expect(combo).not.toBeNull();
    expect(combo?.kind).toBe("one-way-combo");
    expect(combo?.legs).toHaveLength(2);
    expect(combo?.legs[0].role).toBe("outbound");
    expect(combo?.legs[1].role).toBe("inbound");

    const sepTickets = combo?.risks.find((r) => r.code === "separate-tickets");
    expect(sepTickets).toBeDefined();
    expect(sepTickets?.severity).toBe("high");
  });
});

describe("buildOneWayCombo — Verificación y vendibilidad (verifiedIds)", () => {
  it("con verifiedIds, si un tramo no está en el set queda verified: false y sellable: false", () => {
    const ida = makeOffer({ id: "ida-verificada", bookable: true, price: 400, priceUsd: 400 });
    const vuelta = makeOffer({ id: "vuelta-sin-verificar", bookable: true, price: 400, priceUsd: 400 });

    const verifiedIds = new Set(["ida-verificada"]);

    const combo = buildOneWayCombo({
      roundTrip: null,
      outbounds: [ida],
      inbounds: [vuelta],
      verifiedIds,
    });

    expect(combo).not.toBeNull();
    expect(combo?.legs[0].verified).toBe(true);
    expect(combo?.legs[1].verified).toBe(false);
    expect(combo?.sellable).toBe(false);

    const unverifiedRisk = combo?.risks.find((r) => r.code === "unverified-leg");
    expect(unverifiedRisk).toBeDefined();
    expect(unverifiedRisk?.severity).toBe("high");
  });

  it("con verifiedIds, si todos están en el set queda sellable: true", () => {
    const ida = makeOffer({ id: "ida-1", price: 400, priceUsd: 400 });
    const vuelta = makeOffer({ id: "vuelta-1", price: 400, priceUsd: 400 });

    const combo = buildOneWayCombo({
      roundTrip: null,
      outbounds: [ida],
      inbounds: [vuelta],
      verifiedIds: new Set(["ida-1", "vuelta-1"]),
    });

    expect(combo?.sellable).toBe(true);
    expect(combo?.legs.every((l) => l.verified)).toBe(true);
  });

  it("sin verifiedIds, usa bookable de cada oferta para determinar verificación y vendibilidad", () => {
    const ida = makeOffer({ id: "ida-1", bookable: true, price: 400, priceUsd: 400 });
    const vuelta = makeOffer({ id: "vuelta-1", bookable: false, price: 400, priceUsd: 400 });

    const combo = buildOneWayCombo({
      roundTrip: null,
      outbounds: [ida],
      inbounds: [vuelta],
    });

    expect(combo?.legs[0].verified).toBe(true);
    expect(combo?.legs[1].verified).toBe(false);
    expect(combo?.sellable).toBe(false);
  });
});

describe("buildComparableStructures — Comparación con round-trip", () => {
  it("devuelve el round-trip primero y la combinación después si ahorra lo suficiente", () => {
    const rt = makeOffer({ id: "rt-1", price: 1000, priceUsd: 1000 });
    const ida = makeOffer({ id: "ida-1", price: 400, priceUsd: 400 });
    const vuelta = makeOffer({ id: "vuelta-1", price: 400, priceUsd: 400 });

    const structures = buildComparableStructures({
      roundTrip: rt,
      outbounds: [ida],
      inbounds: [vuelta],
    });

    expect(structures).toHaveLength(2);
    expect(structures[0].kind).toBe("round-trip");
    expect(structures[0].totalUsd).toBe(1000);
    expect(structures[1].kind).toBe("one-way-combo");
    expect(structures[1].totalUsd).toBe(800);
  });

  it("devuelve solo el round-trip cuando la combinación no ahorra lo suficiente", () => {
    // RT sale 1000 USD, combo sale 980 USD -> ahorro 20 USD < MIN_SAVING_USD (30)
    const rt = makeOffer({ id: "rt-1", price: 1000, priceUsd: 1000 });
    const ida = makeOffer({ id: "ida-1", price: 500, priceUsd: 500 });
    const vuelta = makeOffer({ id: "vuelta-1", price: 480, priceUsd: 480 });

    const structures = buildComparableStructures({
      roundTrip: rt,
      outbounds: [ida],
      inbounds: [vuelta],
    });

    expect(structures).toHaveLength(1);
    expect(structures[0].kind).toBe("round-trip");
    expect(structures[0].totalUsd).toBe(1000);
  });
});
