import { describe, expect, it } from "vitest";
import {
  ApiError,
  mapIgnavError,
  mapLiteApiError,
  mapProviderError,
  providerFriendlyError,
  toFriendlyError,
} from "./errors";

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

describe("mapProviderError", () => {
  it("culpa a la fuente que falló, no a Ignav", () => {
    expect(mapProviderError("itamx", "sidecar_unreachable").message).toMatch(/ITA|itamx/i);
    expect(mapProviderError("liteapi", "unauthorized").message).toMatch(/LiteAPI/i);
    expect(mapProviderError("skiplagged", "server_error", 502).message).toContain("Skiplagged");
    expect(mapProviderError("travelpayouts", "rate_limit").message).toContain("Travelpayouts");
  });

  it("los códigos transversales nombran al proveedor aunque tenga mapper propio", () => {
    expect(mapProviderError("ignav", "timeout").message).toContain("Ignav");
    expect(mapProviderError("gflights", "bad_response").message).toContain("Google Flights");
  });

  it("conserva los mensajes propios de Ignav", () => {
    expect(mapProviderError("ignav", "email_not_verified")).toEqual(mapIgnavError("email_not_verified"));
  });

  it("sin proveedor conocido da un mensaje neutro", () => {
    const e = mapProviderError(undefined, "boom");
    expect(e.code).toBe("boom");
    expect(e.message).not.toMatch(/Ignav/);
  });
});

describe("providerFriendlyError", () => {
  it("usa el providerId del ApiError por sobre el fallback de la ruta", () => {
    const err = new ApiError("timeout", "x", 408, { providerId: "itamx", retryable: true });
    expect(providerFriendlyError(err, "ignav").message).toContain("ITA Matrix");
  });

  it("sin providerId usa el fallback; con error no tipado, unknown", () => {
    expect(providerFriendlyError(new ApiError("rate_limit", "x"), "ignav")).toEqual(mapIgnavError("rate_limit"));
    expect(providerFriendlyError(new Error("x"), "ignav")).toEqual(mapIgnavError("unknown"));
  });
});
