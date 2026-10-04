import { afterEach, describe, expect, it } from "vitest";
import { createLogger, redact, redactString } from "./log";

function capture(level: "debug" | "info" | "warn" | "error" | "silent" = "debug") {
  const lines: string[] = [];
  const logger = createLogger({
    level,
    sink: (l) => lines.push(l),
    now: () => new Date("2026-10-04T12:00:00Z"),
  });
  return { logger, lines, parsed: () => lines.map((l) => JSON.parse(l)) };
}

describe("logger", () => {
  it("emite una línea JSON por evento con los campos de un provider", () => {
    const { logger, lines, parsed } = capture();
    logger.info("provider.call", { requestId: "r1", provider: "ignav", op: "search", status: "ok", ms: 812 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).not.toContain("\n");
    expect(parsed()[0]).toEqual({
      ts: "2026-10-04T12:00:00.000Z",
      level: "info",
      event: "provider.call",
      requestId: "r1",
      provider: "ignav",
      op: "search",
      status: "ok",
      ms: 812,
    });
  });

  it("filtra por nivel", () => {
    const { logger, parsed } = capture("warn");
    logger.debug("a");
    logger.info("b");
    logger.warn("c");
    logger.error("d");
    expect(parsed().map((l) => l.event)).toEqual(["c", "d"]);
  });

  it("silent no emite nada", () => {
    const { logger, lines } = capture("silent");
    logger.error("x");
    expect(lines).toEqual([]);
  });

  it("child fija campos y los del evento pisan a los fijos", () => {
    const { logger, parsed } = capture();
    const child = logger.child({ requestId: "r9", provider: "a" });
    child.info("e", { provider: "b" });
    expect(parsed()[0]).toMatchObject({ requestId: "r9", provider: "b" });
  });

  it("nunca escribe secretos", () => {
    const { logger, lines } = capture();
    logger.info("e", {
      authorization: "Bearer abc123",
      apiKey: "sk-123",
      headers: { "x-api-key": "zzz", cookie: "session=1" },
      url: "https://api.example.com/v1/search?key=SECRETO&from=EZE",
      message: "falló GET https://x.io/a?token=SECRETO2 con Bearer qwe.rty",
    });
    const line = lines[0];
    for (const secret of ["abc123", "sk-123", "zzz", "session=1", "SECRETO", "SECRETO2", "qwe.rty", "from=EZE"]) {
      expect(line).not.toContain(secret);
    }
    expect(line).toContain("https://api.example.com/v1/search?[redacted]");
  });

  it("serializa errores sin stack y con su código", () => {
    const { logger, parsed } = capture();
    const err = Object.assign(new Error("HTTP 500 desde https://a.b/c?key=K"), { code: "server_error", status: 500 });
    logger.error("e", { error: err });
    expect(parsed()[0].error).toEqual({
      name: "Error",
      message: "HTTP 500 desde https://a.b/c?[redacted]",
      code: "server_error",
      status: 500,
    });
  });

  it("no rompe con referencias circulares", () => {
    const { logger, lines } = capture();
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(() => logger.info("e", { a })).not.toThrow();
    expect(lines).toHaveLength(1);
  });
});

describe("nivel por env", () => {
  const prev = process.env.LOG_LEVEL;
  afterEach(() => {
    if (prev === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = prev;
  });

  it("LOG_LEVEL manda cuando no se fija nivel; en tests el default es silent", () => {
    const lines: string[] = [];
    const logger = createLogger({ sink: (l) => lines.push(l) });
    delete process.env.LOG_LEVEL;
    logger.error("callado");
    expect(lines).toHaveLength(0);
    process.env.LOG_LEVEL = "error";
    logger.info("no");
    logger.error("si");
    expect(lines).toHaveLength(1);
  });
});

describe("redact", () => {
  it("acota strings largos y profundidad", () => {
    expect(redactString("x".repeat(600)).length).toBeLessThanOrEqual(501);
    expect(redact({ a: { b: { c: { d: { e: 1 } } } } })).toEqual({ a: { b: { c: { d: "[…]" } } } });
  });
});
