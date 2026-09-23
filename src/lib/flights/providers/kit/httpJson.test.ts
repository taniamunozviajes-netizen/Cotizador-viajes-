import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { httpJson } from "./httpJson";
import { ApiError } from "@/lib/errors";

describe("httpJson provider kit client", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("parsea respuesta exitosa JSON", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ flights: [1, 2, 3] }),
    });

    const res = await httpJson<{ flights: number[] }>("https://api.example.com/flights");
    expect(res.flights).toEqual([1, 2, 3]);
  });

  it("lanza ApiError con rate_limit en status 429 cuando agota reintentos", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 429,
      headers: new Headers({ "retry-after": "1" }),
      text: async () => "Rate limit exceeded",
    });

    const sleepFn = vi.fn().mockResolvedValue(undefined);

    await expect(
      httpJson("https://api.example.com/flights", { maxRetries: 1, sleepFn })
    ).rejects.toThrowError(ApiError);

    expect(sleepFn).toHaveBeenCalledWith(1000);
  });

  it("cancela con timeout si la respuesta tarda más de timeoutMs", async () => {
    globalThis.fetch = vi.fn().mockImplementation((_url, init) => {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    });

    await expect(
      httpJson("https://api.example.com/flights", { timeoutMs: 50 })
    ).rejects.toThrowError(/timeout/i);
  });

  it("respeta AbortSignal del llamador externo", async () => {
    const controller = new AbortController();
    globalThis.fetch = vi.fn().mockImplementation((_url, init) => {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener("abort", () => {
          const err = new Error("aborted");
          err.name = "AbortError";
          reject(err);
        });
      });
    });

    const promise = httpJson("https://api.example.com/flights", {
      signal: controller.signal,
      timeoutMs: 5000,
    });

    controller.abort();
    await expect(promise).rejects.toThrowError(/cancelado/i);
  });
});
