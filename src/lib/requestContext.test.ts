import { describe, expect, it } from "vitest";
import { createLogger } from "./log";
import { REQUEST_ID_HEADER, requestIdFrom, withRequest } from "./requestContext";

function capture() {
  const lines: string[] = [];
  const logger = createLogger({ level: "debug", sink: (l) => lines.push(l) });
  return { logger, parsed: () => lines.map((l) => JSON.parse(l)) };
}

const post = (headers: Record<string, string> = {}) =>
  new Request("http://localhost/api/x", { method: "POST", headers });

describe("requestIdFrom", () => {
  it("genera un id cuando no viene", () => {
    const a = requestIdFrom(post());
    const b = requestIdFrom(post());
    expect(a).toMatch(/^[0-9a-f-]{36}$/);
    expect(a).not.toBe(b);
  });

  it("respeta un id entrante seguro y descarta uno raro", () => {
    expect(requestIdFrom(post({ [REQUEST_ID_HEADER]: "mcp-abc_123" }))).toBe("mcp-abc_123");
    expect(requestIdFrom(post({ [REQUEST_ID_HEADER]: 'x"} {"inyectado":1' }))).toMatch(/^[0-9a-f-]{36}$/);
    expect(requestIdFrom(post({ [REQUEST_ID_HEADER]: "a".repeat(200) }))).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("tolera handlers sin request (GET sin argumentos en tests)", () => {
    expect(requestIdFrom(undefined)).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("withRequest", () => {
  it("pasa el contexto, devuelve x-request-id y loguea la request", async () => {
    const { logger, parsed } = capture();
    let seen = "";
    const handler = withRequest(
      "demo/ruta",
      async (_req, rc) => {
        seen = rc.requestId;
        rc.log.info("adentro", { provider: "ignav" });
        return Response.json({ ok: true }, { status: 201 });
      },
      { logger },
    );
    const res = await handler(post(), undefined);
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe(seen);
    const lines = parsed();
    expect(lines[0]).toMatchObject({ event: "adentro", requestId: seen, route: "demo/ruta", provider: "ignav" });
    expect(lines[1]).toMatchObject({ event: "http.request", requestId: seen, method: "POST", status: 201 });
    expect(typeof lines[1].ms).toBe("number");
  });

  it("expone el signal del request", async () => {
    const ac = new AbortController();
    const req = new Request("http://localhost/api/x", { method: "POST", signal: ac.signal });
    let aborted: boolean | undefined;
    const handler = withRequest("demo", async (_req, rc) => {
      ac.abort();
      aborted = rc.signal.aborted;
      return new Response(null, { status: 204 });
    }, { logger: capture().logger });
    await handler(req, undefined);
    expect(aborted).toBe(true);
  });

  it("marca los streams y registra como error un 5xx", async () => {
    const { logger, parsed } = capture();
    const sse = withRequest(
      "demo/sse",
      () => new Response("", { headers: { "Content-Type": "text/event-stream; charset=utf-8" } }),
      { logger },
    );
    const bad = withRequest("demo/bad", () => Response.json({}, { status: 502 }), { logger });
    await sse(post(), undefined);
    await bad(post(), undefined);
    expect(parsed()[0]).toMatchObject({ level: "info", stream: true });
    expect(parsed()[1]).toMatchObject({ level: "error", status: 502 });
  });

  it("si el handler tira, loguea y propaga", async () => {
    const { logger, parsed } = capture();
    const handler = withRequest("demo/boom", () => {
      throw new Error("boom");
    }, { logger });
    await expect(handler(post(), undefined)).rejects.toThrow("boom");
    expect(parsed()[0]).toMatchObject({ event: "http.request", level: "error", status: 500 });
  });

  it("pasa los argumentos de ruta dinámica", async () => {
    const handler = withRequest<{ params: Promise<{ id: string }> }>(
      "quote/[id]",
      async (_req, _rc, ctx) => Response.json({ id: (await ctx.params).id }),
      { logger: capture().logger },
    );
    const res = await handler(post(), { params: Promise.resolve({ id: "abc" }) });
    expect(await res.json()).toEqual({ id: "abc" });
  });
});
