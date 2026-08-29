import { describe, expect, it } from "vitest";
import {
  connectionAirports,
  dayOffset,
  formatDuration,
  layoverMinutes,
  legEndpoints,
  stopsLabel,
  timeHM,
} from "./format";
import type { FlightLeg } from "./types";

describe("formatDuration", () => {
  it("formatea horas y minutos", () => {
    expect(formatDuration(510)).toBe("8h 30m");
    expect(formatDuration(60)).toBe("1h");
    expect(formatDuration(45)).toBe("45m");
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(-5)).toBe("—");
  });
});

describe("timeHM", () => {
  it("extrae HH:MM del ISO local", () => {
    expect(timeHM("2026-09-10T13:10:00")).toBe("13:10");
    expect(timeHM("")).toBe("—");
  });
});

describe("dayOffset", () => {
  it("cuenta días de diferencia (llegada al día siguiente)", () => {
    expect(dayOffset("2026-09-10", "2026-09-11T06:00:00")).toBe(1);
    expect(dayOffset("2026-09-10", "2026-09-10T22:00:00")).toBe(0);
    expect(dayOffset("2026-09-10", "2026-09-12T01:00:00")).toBe(2);
  });
});

const legWithConnection: FlightLeg = {
  carrier: "LATAM",
  durationMinutes: 600,
  stops: 1,
  segments: [
    { from: "EZE", to: "PTY", departsAt: "2026-09-10T09:00:00", arrivesAt: "2026-09-10T13:00:00", carrier: "LA" },
    { from: "PTY", to: "MIA", departsAt: "2026-09-10T15:00:00", arrivesAt: "2026-09-10T18:00:00", carrier: "LA" },
  ],
};

describe("layoverMinutes / connectionAirports / legEndpoints", () => {
  it("calcula la escala entre segmentos", () => {
    expect(layoverMinutes(legWithConnection.segments[0], legWithConnection.segments[1])).toBe(120);
  });
  it("lista los aeropuertos de escala", () => {
    expect(connectionAirports(legWithConnection)).toEqual(["PTY"]);
  });
  it("devuelve origen y destino final del tramo", () => {
    expect(legEndpoints(legWithConnection)).toEqual({ from: "EZE", to: "MIA" });
  });
});

describe("stopsLabel", () => {
  it("pluraliza escalas", () => {
    expect(stopsLabel(0)).toBe("Directo");
    expect(stopsLabel(1)).toBe("1 escala");
    expect(stopsLabel(2)).toBe("2 escalas");
  });
});
