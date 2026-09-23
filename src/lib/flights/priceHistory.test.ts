import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createPriceHistoryStore } from "./priceHistory";
import type { FlightResult } from "./types";

describe("priceHistoryStore", () => {
  let tempDir: string;
  let tempFile: string;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "price-hist-test-"));
    tempFile = path.join(tempDir, "history.jsonl");
  });

  afterEach(() => {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });

  const dummyFlight: FlightResult = {
    id: "f1",
    provider: "ignav",
    bookable: true,
    ignavId: "ig-1",
    price: 1100,
    priceUsd: 1100,
    currency: "USD",
    outbound: {
      durationMinutes: 720,
      stops: 0,
      carrier: "IB",
      segments: [
        {
          from: "EZE",
          to: "MAD",
          carrier: "IB",
          flightNumber: "6844",
          departsAt: "2026-11-10T20:00:00Z",
          arrivesAt: "2026-11-11T12:00:00Z",
          durationMinutes: 720,
        },
      ],
    },
    inbound: null,
    bookingUrl: "",
  };

  it("registra observaciones de vuelos y las recupera por ruta", () => {
    const store = createPriceHistoryStore(tempFile);
    store.recordFlights([dummyFlight], "AR");

    const observations = store.read({ origin: "EZE", destination: "MAD" });
    expect(observations).toHaveLength(1);
    expect(observations[0].priceUsd).toBe(1100);
    expect(observations[0].market).toBe("AR");
    expect(observations[0].provider).toBe("ignav");
    expect(observations[0].departureDate).toBe("2026-11-10");
  });

  it("filtra rutas que no coinciden", () => {
    const store = createPriceHistoryStore(tempFile);
    store.recordFlights([dummyFlight], "AR");

    const observations = store.read({ origin: "EZE", destination: "MIA" });
    expect(observations).toHaveLength(0);
  });
});
