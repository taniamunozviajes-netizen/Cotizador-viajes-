import { describe, it, expect } from "vitest";
import { airportGeo } from "./airportGeo";

describe("airportGeo", () => {
  it("resuelve IATAs conocidos a ciudad + país", () => {
    expect(airportGeo("MAD")).toEqual({ city: "Madrid", countryCode: "ES" });
    expect(airportGeo("fco")).toEqual({ city: "Rome", countryCode: "IT" });
    expect(airportGeo(" JFK ")).toEqual({ city: "New York", countryCode: "US" });
  });

  it("devuelve null para desconocidos o vacíos", () => {
    expect(airportGeo("ZZZ")).toBeNull();
    expect(airportGeo("")).toBeNull();
    expect(airportGeo(null)).toBeNull();
    expect(airportGeo(undefined)).toBeNull();
  });
});
