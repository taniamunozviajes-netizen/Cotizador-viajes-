import { describe, expect, it, vi } from "vitest";
import {
  assembleDiscoveryGrid as assembleForBase,
  mergeReferenceRows,
  rebaseGrid,
  referenceSourcesOf,
  withCellReferences,
  referenceSpread,
  applyVerification,
  assembleDiscoveryGrid,
  baseNightsOf,
  buildDepartureRange,
  buildNightsRange,
  buildNightsRangeExplicit,
  centeredDurationPairs,
  fillDiscoveryGrid,
  fillDiscoveryGridAxes,
  matrixToDurationRows,
  sellableUsdOf,
  topKDepartureNights,
  type DiscoveryPriceRow,
  type VerifiedCell,
} from "./discovery";
import type { FlightMatrixResult } from "./matrix";
import type { FlightSearcher } from "./cheapest";
import type { FlightResult, FlightSearchParams } from "./types";

describe("buildNightsRange", () => {
  it("genera [base-flex .. base+flex] ascendente", () => {
    expect(buildNightsRange(7, 2)).toEqual([5, 6, 7, 8, 9]);
  });
  it("acota a ≥1 noche", () => {
    expect(buildNightsRange(2, 3)).toEqual([1, 2, 3, 4, 5]);
  });
  it("flex 0 devuelve solo la base", () => {
    expect(buildNightsRange(10, 0)).toEqual([10]);
  });
});

describe("buildDepartureRange (forma mes)", () => {
  it("genera una ventana hacia adelante [start .. start+days-1]", () => {
    expect(buildDepartureRange("2027-03-10", 4, "2027-01-01")).toEqual([
      "2027-03-10",
      "2027-03-11",
      "2027-03-12",
      "2027-03-13",
    ]);
  });
  it("descarta fechas anteriores a notBefore (no ofrece pasado)", () => {
    expect(buildDepartureRange("2027-03-01", 5, "2027-03-03")).toEqual([
      "2027-03-03",
      "2027-03-04",
      "2027-03-05",
    ]);
  });
  it("cruza fin de mes correctamente (UTC)", () => {
    expect(buildDepartureRange("2027-03-30", 3, "2027-01-01")).toEqual([
      "2027-03-30",
      "2027-03-31",
      "2027-04-01",
    ]);
  });
  it("days<1 devuelve al menos 1 fecha", () => {
    expect(buildDepartureRange("2027-03-10", 0, "2027-01-01")).toEqual(["2027-03-10"]);
  });
});

describe("buildNightsRangeExplicit (rango 7-10 estilo ITA)", () => {
  it("genera [min .. max] ascendente", () => {
    expect(buildNightsRangeExplicit(7, 10)).toEqual([7, 8, 9, 10]);
  });
  it("acota a ≥1 noche", () => {
    expect(buildNightsRangeExplicit(0, 3)).toEqual([1, 2, 3]);
  });
  it("tolera min>max (los ordena)", () => {
    expect(buildNightsRangeExplicit(10, 7)).toEqual([7, 8, 9, 10]);
  });
  it("min==max devuelve un solo valor", () => {
    expect(buildNightsRangeExplicit(9, 9)).toEqual([9]);
  });
});

describe("assembleDiscoveryGrid", () => {
  const deps = ["2027-03-10", "2027-03-11"];
  const nights = [7, 8];
  const rows: DiscoveryPriceRow[] = [
    { departureDate: "2027-03-10", nights: 7, price: 500, currency: "USD" },
    { departureDate: "2027-03-10", nights: 8, price: 460, currency: "USD" },
    { departureDate: "2027-03-11", nights: 7, price: 520, currency: "USD" },
  ];

  it("crea una celda por combinación y deriva la vuelta (salida+noches)", () => {
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    expect(g.cells).toHaveLength(4);
    const c = g.cells.find((x) => x.departureDate === "2027-03-10" && x.nights === 8);
    expect(c?.returnDate).toBe("2027-03-18");
    expect(c?.price).toBe(460);
  });

  it("marca la combinación más barata", () => {
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    expect(g.cheapest).toMatchObject({
      departureDate: "2027-03-10",
      nights: 8,
      returnDate: "2027-03-18",
      price: 460,
    });
    expect(g.currency).toBe("USD");
  });

  it("deja price=null cuando no hay dato para la combinación", () => {
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    const missing = g.cells.find((x) => x.departureDate === "2027-03-11" && x.nights === 8);
    expect(missing?.price).toBeNull();
  });

  it("sin señal de vuelo, bestValue es null (grilla solo-precio)", () => {
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    expect(g.bestValue).toBeNull();
  });

  it("con señal de vuelo, bestValue puede diferir de cheapest (mejor precio/vuelo)", () => {
    // La más barata (440) tiene 2 escalas + autoconexión; otra (470) es directa.
    const qRows: DiscoveryPriceRow[] = [
      { departureDate: "2027-03-10", nights: 7, price: 440, currency: "USD", stops: 2, selfTransfer: true, durationMinutes: 1200 },
      { departureDate: "2027-03-10", nights: 8, price: 470, currency: "USD", stops: 0, selfTransfer: false, durationMinutes: 700 },
      { departureDate: "2027-03-11", nights: 7, price: 520, currency: "USD", stops: 1, selfTransfer: false, durationMinutes: 800 },
    ];
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, qRows);
    expect(g.cheapest?.price).toBe(440);
    // el mejor score es la directa de 470, no la barata mala de 440
    expect(g.bestValue?.price).toBe(470);
    expect(g.bestValue?.nights).toBe(8);
  });
});

describe("estados de celda (Fase 3)", () => {
  const deps = ["2027-03-10", "2027-03-11"];
  const nights = [7, 8];
  it("celda con precio = 'priced'; sin dato = 'uncomputed'", () => {
    const rows: DiscoveryPriceRow[] = [
      { departureDate: "2027-03-10", nights: 7, price: 500, currency: "USD" },
    ];
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    expect(g.cells.find((c) => c.departureDate === "2027-03-10" && c.nights === 7)?.state).toBe("priced");
    expect(g.cells.find((c) => c.departureDate === "2027-03-11" && c.nights === 8)?.state).toBe("uncomputed");
  });
});

describe("normalización de moneda (Fase 3)", () => {
  const deps = ["2027-03-10", "2027-03-11"];
  const nights = [7];
  it("no compara monedas distintas: la celda en otra moneda se marca y no gana el mínimo", () => {
    const rows: DiscoveryPriceRow[] = [
      { departureDate: "2027-03-10", nights: 7, price: 500, currency: "USD" },
      // 90000 ARS es "más chico" numéricamente sería absurdo; debe quedar fuera.
      { departureDate: "2027-03-11", nights: 7, price: 90000, currency: "ARS" },
    ];
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    expect(g.currency).toBe("USD"); // dominante
    const ars = g.cells.find((c) => c.currency === "ARS");
    expect(ars?.currencyMismatch).toBe(true);
    // el mínimo es la de USD (500), NO la de ARS
    expect(g.cheapest?.price).toBe(500);
    expect(g.cheapest?.departureDate).toBe("2027-03-10");
  });
});

describe("normalización a USD + confidence (Fase F0)", () => {
  const deps = ["2027-03-10", "2027-03-11"];
  const nights = [7];

  it("compara sobre priceUsd: una celda en ARS con priceUsd bajo puede ser la más barata", () => {
    const rows: DiscoveryPriceRow[] = [
      { departureDate: "2027-03-10", nights: 7, price: 500, currency: "USD", priceUsd: 500, confidence: "confirmed" },
      // 1.5M ARS pero priceUsd 420 (convertido arriba) → SÍ comparable y más barata.
      { departureDate: "2027-03-11", nights: 7, price: 1_500_000, currency: "ARS", priceUsd: 420, confidence: "estimated" },
    ];
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    expect(g.currency).toBe("USD");
    const ars = g.cells.find((c) => c.currency === "ARS");
    expect(ars?.currencyMismatch).toBe(false); // tiene priceUsd → comparable
    expect(g.cheapest?.departureDate).toBe("2027-03-11"); // la de ARS gana por USD
  });

  it("moneda extranjera SIN priceUsd queda fuera (currencyMismatch)", () => {
    const rows: DiscoveryPriceRow[] = [
      { departureDate: "2027-03-10", nights: 7, price: 500, currency: "USD" },
      { departureDate: "2027-03-11", nights: 7, price: 90000, currency: "ARS" }, // sin priceUsd
    ];
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    const ars = g.cells.find((c) => c.currency === "ARS");
    expect(ars?.currencyMismatch).toBe(true);
    expect(g.cheapest?.price).toBe(500);
  });

  it("propaga confidence de la fila a la celda", () => {
    const rows: DiscoveryPriceRow[] = [
      { departureDate: "2027-03-10", nights: 7, price: 500, currency: "USD", confidence: "estimated" },
    ];
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    expect(g.cells.find((c) => c.price !== null)?.confidence).toBe("estimated");
  });
});

describe("topKDepartureNights (Fase 3)", () => {
  it("devuelve las K más baratas, determinista", () => {
    const deps = ["2027-03-10", "2027-03-11", "2027-03-12"];
    const nights = [7];
    const rows: DiscoveryPriceRow[] = [
      { departureDate: "2027-03-10", nights: 7, price: 700, currency: "USD" },
      { departureDate: "2027-03-11", nights: 7, price: 500, currency: "USD" },
      { departureDate: "2027-03-12", nights: 7, price: 600, currency: "USD" },
    ];
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    const top2 = topKDepartureNights(g, 2);
    expect(top2).toEqual([
      { departureDate: "2027-03-11", nights: 7 },
      { departureDate: "2027-03-12", nights: 7 },
    ]);
  });
});

describe("applyVerification (Fase 3)", () => {
  const deps = ["2027-03-10", "2027-03-11"];
  const nights = [7];
  const rows: DiscoveryPriceRow[] = [
    { departureDate: "2027-03-10", nights: 7, price: 500, currency: "USD" },
    { departureDate: "2027-03-11", nights: 7, price: 520, currency: "USD" },
  ];

  it("superpone precio vendible + calidad + fuente y conserva la referencia", () => {
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    const verified: VerifiedCell[] = [
      { departureDate: "2027-03-10", nights: 7, priceSellable: 560, priceUsdSellable: 560, currency: "USD", stops: 0, durationMinutes: 700, overnight: false, selfTransfer: false, source: "ignav" },
    ];
    const m = applyVerification(g, verified);
    const cell = m.cells.find((c) => c.departureDate === "2027-03-10" && c.nights === 7);
    expect(cell?.price).toBe(500); // referencia intacta
    expect(cell?.priceSellable).toBe(560); // vendible agregado
    expect(cell?.source).toBe("ignav");
    expect(cell?.state).toBe("priced");
    expect(cell?.confidence).toBe("confirmed"); // verificado → confirmado
    // ahora hay calidad → bestValue deja de ser null
    expect(m.bestValue).not.toBeNull();
  });

  it("marca 'empty' cuando se verificó y no hay vuelos", () => {
    const g = assembleDiscoveryGrid("2027-03-10", 7, deps, nights, rows);
    const verified: VerifiedCell[] = [
      { departureDate: "2027-03-11", nights: 7, priceSellable: null, currency: null, source: "ignav" },
    ];
    const m = applyVerification(g, verified);
    const cell = m.cells.find((c) => c.departureDate === "2027-03-11" && c.nights === 7);
    expect(cell?.state).toBe("empty");
  });
});

describe("centeredDurationPairs", () => {
  const deps = ["2027-03-09", "2027-03-10", "2027-03-11"];
  const nights = [6, 7, 8];

  it("ordena por cercanía a la base (la combinación base primero)", () => {
    const pairs = centeredDurationPairs(deps, nights, "2027-03-10", 7, 99);
    expect(pairs[0]).toEqual({ departureDate: "2027-03-10", nights: 7 });
  });

  it("capea conservando las más cercanas (la base siempre entra)", () => {
    const pairs = centeredDurationPairs(deps, nights, "2027-03-10", 7, 3);
    expect(pairs).toHaveLength(3);
    expect(pairs).toContainEqual({ departureDate: "2027-03-10", nights: 7 });
  });
});

function fakeResult(price: number): FlightResult {
  return {
    id: `r-${price}`,
    provider: "ignav",
    bookable: true,
    ignavId: `ig-${price}`,
    price,
    currency: "USD",
    outbound: { carrier: "AA", durationMinutes: 600, stops: 0, segments: [] },
    inbound: { carrier: "AA", durationMinutes: 600, stops: 0, segments: [] },
    bookingUrl: "",
  };
}

const baseParams: FlightSearchParams = {
  origin: "EZE",
  destination: "MIA",
  departureDate: "2027-03-10",
  returnDate: "2027-03-17", // 7 noches
  adults: 1,
  children: 0,
  infantsInSeat: 0,
  infantsOnLap: 0,
  cabinClass: "economy",
  market: "US",
  currency: "USD",
};

describe("baseNightsOf", () => {
  it("calcula noches de vuelta−ida", () => {
    expect(baseNightsOf(baseParams)).toBe(7);
  });
  it("one-way = 1", () => {
    expect(baseNightsOf({ ...baseParams, returnDate: undefined })).toBe(1);
  });
});

describe("matrixToDurationRows", () => {
  it("reproyecta celdas (ida,vuelta) → (salida, noches=vuelta−ida)", () => {
    const matrix: FlightMatrixResult = {
      outboundDates: ["2027-03-10"],
      returnDates: ["2027-03-17", "2027-03-18"],
      cells: [
        { outboundDate: "2027-03-10", returnDate: "2027-03-17", outboundOffset: 0, returnOffset: 0, price: 500, currency: "USD" },
        { outboundDate: "2027-03-10", returnDate: "2027-03-18", outboundOffset: 0, returnOffset: 1, price: 460, currency: "USD" },
        { outboundDate: "2027-03-10", returnDate: "2027-03-15", outboundOffset: 0, returnOffset: 2, price: null, currency: null },
      ],
      cheapest: null,
      currency: "USD",
      baseOutboundDate: "2027-03-10",
      baseReturnDate: "2027-03-17",
    };
    const rows = matrixToDurationRows(matrix);
    expect(rows).toEqual([
      { departureDate: "2027-03-10", nights: 7, price: 500, currency: "USD" },
      { departureDate: "2027-03-10", nights: 8, price: 460, currency: "USD" },
    ]);
  });
});

describe("fillDiscoveryGrid", () => {
  it("busca cada combinación con vuelta = salida + noches y toma la más barata", async () => {
    const seen: Array<{ dep: string; ret: string }> = [];
    const search = vi.fn(async (p: FlightSearchParams) => {
      seen.push({ dep: p.departureDate, ret: p.returnDate ?? "" });
      const n = Number(p.departureDate.slice(-2));
      return [fakeResult(n * 10), fakeResult(n * 10 + 7)];
    });
    const searcher: FlightSearcher = { search };

    const g = await fillDiscoveryGrid([searcher], baseParams, 1, 1, 99);

    // baseNights = 7; ventana salida ±1 (3 fechas) × noches ±1 [6,7,8] = 9 combos
    expect(g.baseNights).toBe(7);
    expect(g.nightsOptions).toEqual([6, 7, 8]);
    expect(g.cells.filter((c) => c.price !== null).length).toBeGreaterThan(0);
    // toma el más barato (*10, no *10+7)
    expect((g.cheapest?.price ?? 0) % 10).toBe(0);
    // la vuelta se derivó como salida + noches (ej. 2027-03-10 + 8 = 2027-03-18)
    expect(seen).toContainEqual({ dep: "2027-03-10", ret: "2027-03-18" });
  });

  it("MERGE: toma el más barato entre varios searchers por celda", async () => {
    const caro: FlightSearcher = { search: async () => [fakeResult(900)] };
    const barato: FlightSearcher = { search: async () => [fakeResult(300)] };
    const g = await fillDiscoveryGrid([caro, barato], baseParams, 0, 0, 99);
    // 1 sola celda (depFlex 0, nightsFlex 0): gana el barato
    const priced = g.cells.filter((c) => c.price !== null);
    expect(priced).toHaveLength(1);
    expect(priced[0].price).toBe(300);
  });

  it("respeta el tope de combinaciones (jobs = pares × searchers)", async () => {
    const search = vi.fn(async () => [fakeResult(500)]);
    await fillDiscoveryGrid([{ search }], baseParams, 5, 4, 12);
    expect(search).toHaveBeenCalledTimes(12);
  });

  it("tolera combinaciones/searchers que fallan", async () => {
    const search = vi.fn(async (p: FlightSearchParams) => {
      if (p.departureDate === "2027-03-10") throw new Error("boom");
      return [fakeResult(400)];
    });
    const g = await fillDiscoveryGrid([{ search }], baseParams, 1, 1, 99);
    expect(g.cells.some((c) => c.price !== null)).toBe(true);
  });
});

describe("fillDiscoveryGridAxes — deadline", () => {
  it("con deadline se queda con lo que llegó a tiempo; una búsqueda lenta no anula a las demás", async () => {
    const search = vi.fn(async (p: FlightSearchParams) => {
      if (p.departureDate === "2027-03-11") await new Promise((r) => setTimeout(r, 200));
      return [fakeResult(Number(p.departureDate.slice(-2)) * 10)];
    });
    const g = await fillDiscoveryGridAxes(
      [{ search }],
      baseParams,
      ["2027-03-10", "2027-03-11", "2027-03-12"],
      [7],
      "2027-03-10",
      7,
      99,
      50,
    );
    const priced = g.cells.filter((c) => c.price !== null).map((c) => c.departureDate).sort();
    expect(priced).toEqual(["2027-03-10", "2027-03-12"]);
  });
});

describe("grilla con UNA sola base de precios (F3)", () => {
  const deps = ["2030-03-10", "2030-03-11", "2030-03-12"];
  const ref = (d: string, price: number): DiscoveryPriceRow => ({ departureDate: d, nights: 7, price, currency: "USD", priceUsd: price, confidence: "estimated" });
  const refGrid = () => assembleDiscoveryGrid("2030-03-10", 7, deps, [7], [ref(deps[0], 1000), ref(deps[1], 1100), ref(deps[2], 1200)]);
  const verify = (d: string, sellable: number | null): VerifiedCell => ({
    departureDate: d, nights: 7, priceSellable: sellable, priceUsdSellable: sellable, currency: sellable === null ? null : "USD", source: "ignav", verifiedAt: "2026-10-04T12:00:00.000Z",
  });

  it("una grilla de exploración es base 'reference' y sus celdas no tienen vendible", () => {
    const g = refGrid();
    expect(g.priceBasis).toBe("reference");
    expect(g.cells.every((c) => c.priceKind === "reference" && sellableUsdOf(c) === null)).toBe(true);
    expect(g.cheapestSellable).toBeNull();
  });

  it("verificar la más barata NO la vuelve más cara que sus vecinas: la referencia no se pisa", () => {
    // La más barata por referencia (1000) se verifica y su vendible (con margen) es 1150.
    const g = applyVerification(refGrid(), [verify(deps[0], 1150)]);
    const cell = g.cells.find((c) => c.departureDate === deps[0])!;
    expect(cell.price).toBe(1000);
    expect(cell.priceUsd).toBe(1000);
    expect(cell.sellableUsd).toBe(1150);
    expect(cell.priceSellable).toBe(1150);
    expect(cell.verifiedAt).toBe("2026-10-04T12:00:00.000Z");
    expect(cell.confidence).toBe("confirmed");
    // El mínimo sigue siendo esa fecha (antes pasaba a ser la vecina de 1100).
    expect(g.cheapest).toMatchObject({ departureDate: deps[0], price: 1000, priceUsd: 1000, currency: "USD" });
    expect(g.priceBasis).toBe("reference");
  });

  it("'más barato' muestra el mismo número que su celda", () => {
    const g = applyVerification(refGrid(), [verify(deps[0], 1150), verify(deps[1], 1010)]);
    const cell = g.cells.find((c) => c.departureDate === g.cheapest!.departureDate)!;
    expect(g.cheapest!.price).toBe(cell.price);
  });

  it("el mejor vendible es un dato aparte del mínimo de referencia", () => {
    const g = applyVerification(refGrid(), [verify(deps[0], 1150), verify(deps[1], 1010)]);
    expect(g.cheapest!.departureDate).toBe(deps[0]); // referencia 1000
    expect(g.cheapestSellable).toEqual({ departureDate: deps[1], nights: 7, returnDate: "2030-03-18", priceUsd: 1010 });
  });

  it("una verificación sin vuelos deja la referencia y no inventa vendible", () => {
    const g = applyVerification(refGrid(), [verify(deps[0], null)]);
    const cell = g.cells.find((c) => c.departureDate === deps[0])!;
    expect(cell.state).toBe("empty");
    expect(sellableUsdOf(cell)).toBeNull();
  });

  it("una grilla armada con una fuente vendible es base 'sellable' y cada celda es su propio vendible", () => {
    const row = (d: string, price: number): DiscoveryPriceRow => ({ departureDate: d, nights: 7, price, currency: "USD", priceUsd: price, confidence: "confirmed" });
    const g = assembleDiscoveryGrid("2030-03-10", 7, deps, [7], [row(deps[0], 1300), row(deps[1], 1250)]);
    expect(g.priceBasis).toBe("sellable");
    expect(g.cells.filter((c) => c.price !== null).map(sellableUsdOf)).toEqual([1300, 1250]);
    expect(g.cheapestSellable).toMatchObject({ departureDate: deps[1], priceUsd: 1250 });
    expect(g.cheapest).toMatchObject({ departureDate: deps[1], price: 1250 });
  });

  it("una celda sin referencia que se verifica toma el vendible como su único precio", () => {
    const g0 = assembleDiscoveryGrid("2030-03-10", 7, deps, [7], [ref(deps[0], 1000)]);
    const g = applyVerification(g0, [verify(deps[1], 990)]);
    const cell = g.cells.find((c) => c.departureDate === deps[1])!;
    expect(cell).toMatchObject({ price: 990, priceKind: "sellable", sellableUsd: 990 });
    expect(g.priceBasis).toBe("reference"); // mezcla → la base sigue siendo referencia
  });
});

describe("mergeReferenceRows / referenceSpread", () => {
  const row = (departureDate: string, price: number) => ({ departureDate, nights: 7, price, currency: "USD", priceUsd: price });

  it("la primera fuente del orden es la base; la segunda rellena huecos y queda como contraste", () => {
    const { rows, references } = mergeReferenceRows([
      { id: "itamx", rows: [row("2030-03-10", 900)] },
      { id: "gflights", rows: [row("2030-03-10", 960), row("2030-03-11", 800)] },
    ]);
    expect(rows).toMatchObject([
      { departureDate: "2030-03-10", price: 900, source: "itamx" },
      { departureDate: "2030-03-11", price: 800, source: "gflights" },
    ]);
    expect(references.get("2030-03-10|7")).toEqual({ itamx: 900, gflights: 960 });
    expect(references.get("2030-03-11|7")).toEqual({ gflights: 800 });
  });

  it("referenceSpread: diferencia entre fuentes, null con una sola", () => {
    expect(referenceSpread({ references: { itamx: 900, gflights: 990 } })).toBeCloseTo(0.1, 5);
    expect(referenceSpread({ references: { itamx: 900 } })).toBeNull();
    expect(referenceSpread({})).toBeNull();
  });
});

describe("rebaseGrid — base de la grilla con varias referencias", () => {
  const row = (departureDate: string, price: number) => ({ departureDate, nights: 7, price, currency: "USD", priceUsd: price });
  const dates = ["2030-03-10", "2030-03-11", "2030-03-12"];
  const merged = mergeReferenceRows([
    { id: "itamx", rows: [row("2030-03-10", 881), row("2030-03-11", 700)] },
    { id: "gflights", rows: [row("2030-03-10", 700), row("2030-03-11", 760), row("2030-03-12", 752)] },
  ]);
  const raw = withCellReferences(assembleForBase("2030-03-10", 7, dates, [7], merged.rows), merged.references);
  const prices = (g: typeof raw) => g.cells.map((c) => c.price);

  it("'lowest': cada celda muestra la referencia más baja y dice de qué fuente es", () => {
    const g = rebaseGrid(raw, "lowest");
    expect(prices(g)).toEqual([700, 700, 752]);
    expect(g.cells.map((c) => c.referenceSource)).toEqual(["gflights", "itamx", "gflights"]);
    expect(g.cheapest).toMatchObject({ price: 700 });
    expect(referenceSourcesOf(g)).toEqual(["itamx", "gflights"]);
  });

  it("una sola fuente como base: sus precios, y sin rellenar lo que no cotizó", () => {
    const ita = rebaseGrid(raw, "itamx");
    expect(prices(ita)).toEqual([881, 700, null]);
    expect(ita.cheapest).toMatchObject({ price: 700, departureDate: "2030-03-11" });
    expect(prices(rebaseGrid(raw, "gflights"))).toEqual([700, 760, 752]);
  });

  it("no pisa el vendible verificado ni toca grillas sin referencias", () => {
    const withSell = { ...raw, cells: raw.cells.map((c, i) => (i === 0 ? { ...c, priceSellable: 804, sellableUsd: 804 } : c)) };
    expect(rebaseGrid(withSell, "lowest").cells[0]).toMatchObject({ price: 700, priceSellable: 804, sellableUsd: 804 });
    const plain = assembleForBase("2030-03-10", 7, dates, [7], [row("2030-03-10", 500)]);
    expect(rebaseGrid(plain, "lowest")).toBe(plain);
  });
});
