import { describe, expect, it } from "vitest";
import {
  buildTripStructure,
  riskLevelOf,
  risksOf,
  worstBags,
  type StructureLeg,
  type TripStructure,
} from "./tripStructure";
import type { FlightLeg, FlightResult, FlightSegment } from "./types";

function makeSegment(overrides: Partial<FlightSegment> = {}): FlightSegment {
  return {
    from: "EZE",
    to: "MIA",
    carrier: "AA",
    flightNumber: "900",
    departsAt: "2026-11-10T10:00:00Z",
    arrivesAt: "2026-11-10T19:00:00Z",
    durationMinutes: 540,
    ...overrides,
  };
}

function makeOffer(overrides: Partial<FlightResult> = {}): FlightResult {
  const carrier = overrides.outbound?.carrier ?? "AA";
  const segments = overrides.outbound?.segments ?? [makeSegment({ carrier })];

  const outbound: FlightLeg = {
    carrier,
    durationMinutes: 540,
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

function makeLeg(
  role: string,
  offer: FlightResult,
  verified = true,
  priceUsd = 500,
): StructureLeg {
  return {
    role,
    offer,
    verified,
    priceUsd,
  };
}

describe("worstBags — Franquicia de equipaje combinada", () => {
  it("toma el mínimo de valijas despachadas y carry-on, nunca el promedio", () => {
    // Si la ida lleva valija y la vuelta no, la combinación no lleva valija
    const ida = makeOffer({ bags: { carryOn: 1, checked: 1 } });
    const vuelta = makeOffer({ bags: { carryOn: 1, checked: 0 } });

    const result = worstBags([ida, vuelta]);

    expect(result.checked).toBe(0);
    expect(result.carryOn).toBe(1);
  });

  it("un tramo sin bags (undefined) cuenta como 0 y no asume que lleva", () => {
    // No sabemos si lleva valija en la vuelta -> asumimos 0 para no engañar al vendedor
    const ida = makeOffer({ bags: { carryOn: 1, checked: 1 } });
    const vueltaSinBags = makeOffer({ bags: undefined });

    const result = worstBags([ida, vueltaSinBags]);

    expect(result.checked).toBe(0);
    expect(result.carryOn).toBe(0);
  });

  it("con todos los tramos llevando valija, conserva la franquicia común", () => {
    const ida = makeOffer({ bags: { carryOn: 1, checked: 2 } });
    const vuelta = makeOffer({ bags: { carryOn: 1, checked: 1 } });

    const result = worstBags([ida, vuelta]);

    expect(result.checked).toBe(1);
    expect(result.carryOn).toBe(1);
  });
});

describe("buildTripStructure — Vendibilidad y tramos no verificados", () => {
  it("con un tramo no verificado da sellable: false y agrega riesgo unverified-leg de severidad high", () => {
    const leg1 = makeLeg("outbound", makeOffer({ id: "ida" }), true, 400);
    const leg2 = makeLeg("inbound", makeOffer({ id: "vuelta" }), false, 400);

    const structure = buildTripStructure("one-way-combo", [leg1, leg2]);

    expect(structure.sellable).toBe(false);

    const unverifiedRisk = structure.risks.find((r) => r.code === "unverified-leg");
    expect(unverifiedRisk).toBeDefined();
    expect(unverifiedRisk?.severity).toBe("high");
    expect(unverifiedRisk?.message).toContain("Un tramo no se pudo verificar");
  });

  it("con todos los tramos verificados da sellable: true y no incluye riesgo unverified-leg", () => {
    const leg1 = makeLeg("outbound", makeOffer({ id: "ida" }), true, 400);
    const leg2 = makeLeg("inbound", makeOffer({ id: "vuelta" }), true, 400);

    const structure = buildTripStructure("one-way-combo", [leg1, leg2]);

    expect(structure.sellable).toBe(true);
    expect(structure.risks.some((r) => r.code === "unverified-leg")).toBe(false);
  });
});

describe("risksOf — one-way-combo", () => {
  it("siempre incluye separate-tickets y no-protection-on-delay con severidad high", () => {
    const leg1 = makeLeg("outbound", makeOffer({ id: "ida" }), true, 300);
    const leg2 = makeLeg("inbound", makeOffer({ id: "vuelta" }), true, 300);

    const risks = risksOf("one-way-combo", [leg1, leg2]);

    const sepTickets = risks.find((r) => r.code === "separate-tickets");
    expect(sepTickets).toBeDefined();
    expect(sepTickets?.severity).toBe("high");

    const noProtection = risks.find((r) => r.code === "no-protection-on-delay");
    expect(noProtection).toBeDefined();
    expect(noProtection?.severity).toBe("high");
  });

  it("suma mixed-carriers si las aerolíneas difieren entre tramos", () => {
    const offerAA = makeOffer({
      id: "ida-aa",
      outbound: {
        carrier: "AA",
        durationMinutes: 540,
        stops: 0,
        segments: [makeSegment({ carrier: "AA", from: "EZE", to: "MIA" })],
      },
    });
    const offerIB = makeOffer({
      id: "vuelta-ib",
      outbound: {
        carrier: "IB",
        durationMinutes: 600,
        stops: 0,
        segments: [makeSegment({ carrier: "IB", from: "MAD", to: "EZE" })],
      },
    });

    const leg1 = makeLeg("outbound", offerAA, true, 450);
    const leg2 = makeLeg("inbound", offerIB, true, 450);

    const risks = risksOf("one-way-combo", [leg1, leg2]);
    const mixed = risks.find((r) => r.code === "mixed-carriers");

    expect(mixed).toBeDefined();
    expect(mixed?.severity).toBe("warn");
    expect(mixed?.message).toContain("AA, IB");
  });

  it("no suma mixed-carriers si los tramos son de la misma aerolínea", () => {
    const offerAA1 = makeOffer({ id: "ida-aa" });
    const offerAA2 = makeOffer({ id: "vuelta-aa" });

    const leg1 = makeLeg("outbound", offerAA1, true, 450);
    const leg2 = makeLeg("inbound", offerAA2, true, 450);

    const risks = risksOf("one-way-combo", [leg1, leg2]);

    expect(risks.some((r) => r.code === "mixed-carriers")).toBe(false);
  });

  it("suma baggage-recheck si el equipaje combinado no incluye valija despachada", () => {
    // Al no haber valija despachada en la vuelta, hay que despachar de nuevo entre tramos
    const offerConValija = makeOffer({ id: "ida", bags: { carryOn: 1, checked: 1 } });
    const offerSinValija = makeOffer({ id: "vuelta", bags: { carryOn: 1, checked: 0 } });

    const leg1 = makeLeg("outbound", offerConValija, true, 300);
    const leg2 = makeLeg("inbound", offerSinValija, true, 300);

    const risks = risksOf("one-way-combo", [leg1, leg2]);
    const baggageRisk = risks.find((r) => r.code === "baggage-recheck");

    expect(baggageRisk).toBeDefined();
    expect(baggageRisk?.severity).toBe("warn");
  });
});

describe("risksOf y conditions.tickets — round-trip sin cosas raras", () => {
  it("no agrega riesgos de tickets separados al ser un solo ticket", () => {
    const offer = makeOffer({ id: "rt-1", bags: { carryOn: 1, checked: 1 } });
    const leg = makeLeg("round-trip", offer, true, 900);

    const risks = risksOf("round-trip", [leg]);

    expect(risks.some((r) => r.code === "separate-tickets")).toBe(false);
    expect(risks.some((r) => r.code === "no-protection-on-delay")).toBe(false);
    expect(risks.some((r) => r.code === "mixed-carriers")).toBe(false);
    expect(risks.some((r) => r.code === "baggage-recheck")).toBe(false);
  });

  it("conditions.tickets es 1 para round-trip y la cantidad de tramos para one-way-combo", () => {
    const leg1 = makeLeg("outbound", makeOffer({ id: "ida" }), true, 500);
    const leg2 = makeLeg("inbound", makeOffer({ id: "vuelta" }), true, 500);

    const rt = buildTripStructure("round-trip", [leg1, leg2]);
    expect(rt.conditions.tickets).toBe(1);

    const combo = buildTripStructure("one-way-combo", [leg1, leg2]);
    expect(combo.conditions.tickets).toBe(2);
  });
});

describe("savingUsd — Cálculo de ahorro contra referencia", () => {
  it("da negativo cuando la estructura es más barata que la referencia", () => {
    const leg = makeLeg("outbound", makeOffer(), true, 800);
    const structure = buildTripStructure("round-trip", [leg], 1000);

    expect(structure.savingUsd).toBe(-200);
  });

  it("da positivo cuando la estructura es más cara que la referencia", () => {
    const leg = makeLeg("outbound", makeOffer(), true, 1200);
    const structure = buildTripStructure("round-trip", [leg], 1000);

    expect(structure.savingUsd).toBe(200);
  });

  it("retorna null si no se pasó referencia (null o undefined)", () => {
    const leg = makeLeg("outbound", makeOffer(), true, 800);

    const sinRef = buildTripStructure("round-trip", [leg]);
    expect(sinRef.savingUsd).toBeNull();

    const conNull = buildTripStructure("round-trip", [leg], null);
    expect(conNull.savingUsd).toBeNull();

    const conUndefined = buildTripStructure("round-trip", [leg], undefined);
    expect(conUndefined.savingUsd).toBeNull();
  });
});

describe("riskLevelOf — Nivel de riesgo consolidado", () => {
  it("da 0 para una estructura sin riesgos", () => {
    const cleanStructure: TripStructure = {
      id: "test-clean",
      kind: "round-trip",
      legs: [],
      totalUsd: 1000,
      conditions: {
        bags: { carryOn: 1, checked: 1 },
        selfTransfer: false,
        tickets: 1,
        carriers: ["AA"],
      },
      risks: [],
      sellable: true,
      savingUsd: null,
    };

    expect(riskLevelOf(cleanStructure)).toBe(0);
  });

  it("satura en 1 cuando acumula múltiples riesgos high", () => {
    // 3 riesgos high sumarían 0.4 * 3 = 1.2 -> satura en 1
    const highRiskStructure: TripStructure = {
      id: "test-high",
      kind: "one-way-combo",
      legs: [],
      totalUsd: 800,
      conditions: {
        bags: { carryOn: 0, checked: 0 },
        selfTransfer: false,
        tickets: 2,
        carriers: ["AA"],
      },
      risks: [
        { code: "separate-tickets", message: "m1", severity: "high" },
        { code: "no-protection-on-delay", message: "m2", severity: "high" },
        { code: "unverified-leg", message: "m3", severity: "high" },
      ],
      sellable: false,
      savingUsd: null,
    };

    expect(riskLevelOf(highRiskStructure)).toBe(1);
  });

  it("da un valor chico para riesgos de severidad info", () => {
    // Un riesgo info suma 0.05
    const infoStructure: TripStructure = {
      id: "test-info",
      kind: "round-trip",
      legs: [],
      totalUsd: 900,
      conditions: {
        bags: { carryOn: 1, checked: 1 },
        selfTransfer: false,
        tickets: 1,
        carriers: ["AA"],
      },
      risks: [
        {
          code: "alt-market-payment",
          message: "Info menor",
          severity: "info",
        },
      ],
      sellable: true,
      savingUsd: null,
    };

    const level = riskLevelOf(infoStructure);
    expect(level).toBe(0.05);
  });
});

describe("totalUsd — Suma y redondeo a 2 decimales", () => {
  it("suma los tramos y redondea a 2 decimales evitando imprecisiones de punto flotante", () => {
    // 100.1 + 200.2 en JS da 300.30000000000007
    const leg1 = makeLeg("outbound", makeOffer({ id: "l1" }), true, 100.1);
    const leg2 = makeLeg("inbound", makeOffer({ id: "l2" }), true, 200.2);

    const structure = buildTripStructure("one-way-combo", [leg1, leg2]);

    expect(structure.totalUsd).toBe(300.3);
  });

  it("redondea centavos con más de dos decimales", () => {
    // 123.456 + 76.543 = 199.999 -> redondea a 200
    const leg1 = makeLeg("outbound", makeOffer({ id: "l1" }), true, 123.456);
    const leg2 = makeLeg("inbound", makeOffer({ id: "l2" }), true, 76.543);

    const structure = buildTripStructure("one-way-combo", [leg1, leg2]);

    expect(structure.totalUsd).toBe(200);
  });
});
