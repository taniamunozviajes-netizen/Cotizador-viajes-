import { describe, expect, it } from "vitest";
import { ApiError, mapIgnavError, mapLiteApiError, toFriendlyError } from "./errors";

describe("mapIgnavError", () => {
  it("mapea email_not_verified a un mensaje claro", () => {
    const e = mapIgnavError("email_not_verified");
    expect(e.code).toBe("email_not_verified");
    expect(e.message).toMatch(/verific/i);
  });

  it("mapea rate limit", () => {
    expect(mapIgnavError("rate_limit").message).toMatch(/demasiadas/i);
    expect(mapIgnavError("too_many_requests").message).toMatch(/demasiadas/i);
  });

  it("da un mensaje 5xx específico para errores de servidor", () => {
    const e = mapIgnavError("unknown", 503);
    expect(e.message).toMatch(/temporal/i);
  });

  it("da un mensaje genérico para códigos desconocidos", () => {
    const e = mapIgnavError("weird_code");
    expect(e.code).toBe("weird_code");
    expect(e.message).toMatch(/problema/i);
  });
});

describe("mapLiteApiError", () => {
  it("mapea unauthorized", () => {
    expect(mapLiteApiError("unauthorized").message).toMatch(/API key/i);
  });

  it("mapea sin disponibilidad", () => {
    expect(mapLiteApiError("no_availability").message).toMatch(/disponibles/i);
  });
});

describe("toFriendlyError", () => {
  it("usa el código del ApiError", () => {
    const err = new ApiError("email_not_verified", "raw", 403);
    const friendly = toFriendlyError(err, mapIgnavError);
    expect(friendly.code).toBe("email_not_verified");
  });

  it("cae a unknown con errores no-ApiError", () => {
    const friendly = toFriendlyError(new Error("boom"), mapIgnavError);
    expect(friendly.code).toBe("unknown");
  });
});
