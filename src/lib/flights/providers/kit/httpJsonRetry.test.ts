import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/errors";
import { httpJson } from "./httpJson";

const ok = (data: unknown) => ({ ok: true, status: 200, headers: new Headers(), json: async () => data });
const http = (status: number, body = "") => ({
  ok: false,
  status,
  headers: new Headers(),
  text: async () => body,
});

function stubFetch(...responses: Array<unknown | (() => unknown)>) {
  const fn = vi.fn();
  for (const r of responses) {
    if (typeof r === "function") fn.mockImplementationOnce(r as () => unknown);
    else fn.mockResolvedValueOnce(r);
  }
  vi.stubGlobal("fetch", fn);
  return fn;
}

const sleepFn = () => vi.fn().mockResolvedValue(undefined);

afterEach(() => vi.unstubAllGlobals());

describe("httpJson — reintentos", () => {
  it("reintenta un 5xx con backoff + jitter y devuelve el segundo intento", async () => {
    const fetchFn = stubFetch(http(503), ok({ v: 1 }));
    const sleep = sleepFn();
    const out = await httpJson<{ v: number }>("https://x.io/a", { sleepFn: sleep, random: () => 0.5 });
    expect(out).toEqual({ v: 1 });
    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(300 + 125); // base * 2^0 + jitter(0.5 * 250)
  });

  it("el backoff crece exponencialmente", async () => {
    stubFetch(http(500), http(500), ok({}));
    const sleep = sleepFn();
    await httpJson("https://x.io/a", { sleepFn: sleep, random: () => 0 });
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([300, 600]);
  });

  it("reintenta un error de red", async () => {
    const fetchFn = stubFetch(() => Promise.reject(new TypeError("fetch failed")), ok({ v: 2 }));
    const out = await httpJson<{ v: number }>("https://x.io/a", { sleepFn: sleepFn() });
    expect(out.v).toBe(2);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("no reintenta un 4xx", async () => {
    const fetchFn = stubFetch(http(400, "bad"), ok({}));
    await expect(httpJson("https://x.io/a", { sleepFn: sleepFn() })).rejects.toMatchObject({
      code: "http_error",
      status: 400,
      retryable: false,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("no reintenta un timeout (ya gastó la espera del llamador)", async () => {
    const fetchFn = vi.fn((_url: string, init: RequestInit) =>
      new Promise((_res, rej) =>
        init.signal!.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))),
      ),
    );
    vi.stubGlobal("fetch", fetchFn);
    await expect(httpJson("https://x.io/a", { timeoutMs: 20, sleepFn: sleepFn() })).rejects.toMatchObject({
      code: "timeout",
      retryable: true,
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("retryTransient:false apaga el reintento de 5xx y de red", async () => {
    const fetchFn = stubFetch(http(502), ok({}));
    await expect(
      httpJson("https://x.io/a", { retryTransient: false, sleepFn: sleepFn() }),
    ).rejects.toMatchObject({ code: "server_error" });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("agotados los reintentos, lanza el último error (5xx)", async () => {
    const fetchFn = stubFetch(http(500), http(500));
    await expect(httpJson("https://x.io/a", { maxRetries: 1, sleepFn: sleepFn() })).rejects.toMatchObject({
      code: "server_error",
      retryable: true,
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("si el llamador cancela durante la espera, no hace el reintento", async () => {
    const fetchFn = stubFetch(http(500), ok({}));
    const ac = new AbortController();
    const sleep = vi.fn(async () => ac.abort());
    await expect(httpJson("https://x.io/a", { signal: ac.signal, sleepFn: sleep })).rejects.toMatchObject({
      code: "aborted",
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe("httpJson — errores tipados", () => {
  it("usa el extractor de código del proveedor y marca providerId", async () => {
    stubFetch(http(403, JSON.stringify({ error: { code: "email_not_verified" } })));
    const err = await httpJson("https://x.io/a", {
      provider: "ignav",
      errorCode: (_status, body) => JSON.parse(body)?.error?.code,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: "email_not_verified", providerId: "ignav", status: 403 });
  });

  it("si el extractor no reconoce el cuerpo, cae al código genérico", async () => {
    stubFetch(http(401, "<html>"));
    await expect(
      httpJson("https://x.io/a", { errorCode: () => undefined }),
    ).rejects.toMatchObject({ code: "unauthorized" });
  });

  it("un 200 que no es JSON es bad_response y no se reintenta", async () => {
    const fetchFn = stubFetch({
      ok: true,
      status: 200,
      headers: new Headers(),
      json: async () => {
        throw new SyntaxError("Unexpected token <");
      },
    });
    await expect(httpJson("https://x.io/a", { provider: "skiplagged", sleepFn: sleepFn() })).rejects.toMatchObject({
      code: "bad_response",
      providerId: "skiplagged",
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("los mensajes de error nunca incluyen el query string (ahí viajan keys)", async () => {
    stubFetch(http(400, "nope"));
    const err: Error = await httpJson("https://x.io/search?api_key=SECRETO&q=1").catch((e: Error) => e);
    expect(err.message).not.toContain("SECRETO");
    expect(err.message).toContain("https://x.io/search");
  });

  it("manda cache: no-store y headers propios", async () => {
    const fetchFn = stubFetch(ok({}));
    await httpJson("https://x.io/a", { headers: { "X-API-Key": "k" }, body: { a: 1 } });
    const init = fetchFn.mock.calls[0][1];
    expect(init.cache).toBe("no-store");
    expect(init.method).toBe("POST");
    expect(init.headers["X-API-Key"]).toBe("k");
    expect(init.headers["Content-Type"]).toBe("application/json");
  });
});
