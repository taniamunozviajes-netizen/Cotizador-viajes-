/**
 * Manejo y mapeo de errores de las APIs externas a mensajes claros en español
 * para el vendedor. Nunca mostramos el error crudo de la API en la UI.
 */

export interface FriendlyError {
  code: string;
  message: string;
}

/** Error tipado que arrojan los clients cuando una API responde con fallo. */
export class ApiError extends Error {
  code: string;
  /** Código HTTP original, si aplica. */
  status?: number;

  constructor(code: string, message: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
  }
}

/**
 * Traduce un código de error conocido de Ignav a un mensaje entendible.
 * Si el código no está mapeado, devuelve un mensaje genérico.
 */
export function mapIgnavError(code: string, status?: number): FriendlyError {
  switch (code) {
    case "email_not_verified":
      return {
        code,
        message:
          "La cuenta de Ignav todavía no tiene el email verificado. Verificá el " +
          "correo en ignav.com antes de buscar vuelos.",
      };
    case "rate_limit":
    case "too_many_requests":
      return {
        code,
        message:
          "Ignav está recibiendo demasiadas búsquedas en este momento. Esperá unos " +
          "segundos y volvé a intentar.",
      };
    case "unauthorized":
    case "invalid_api_key":
      return {
        code,
        message:
          "La API key de Ignav es inválida o expiró. Revisá la configuración " +
          "(IGNAV_API_KEY) con el administrador.",
      };
    case "no_results":
      return {
        code,
        message: "No se encontraron vuelos para esa ruta y fecha. Probá otras fechas.",
      };
    default:
      return {
        code: code || "unknown",
        message:
          status && status >= 500
            ? "Ignav tuvo un problema temporal. Intentá de nuevo en unos minutos."
            : "Hubo un problema al buscar vuelos. Intentá de nuevo.",
      };
  }
}

/** Traduce un error de itamx (ITA Matrix, precio de referencia) a un mensaje. */
export function mapItamxError(code: string, status?: number): FriendlyError {
  switch (code) {
    case "sidecar_unreachable":
      return {
        code,
        message:
          "No se pudo conectar con el servicio de ITA Matrix (itamx). Verificá que el " +
          "sidecar esté corriendo (ITAMX_BASE_URL).",
      };
    default:
      return {
        code: code || "unknown",
        message:
          status && status >= 500
            ? "ITA Matrix tuvo un problema temporal. Intentá de nuevo en unos minutos."
            : "Hubo un problema al obtener precios de referencia de ITA Matrix.",
      };
  }
}

/** Traduce un error de Apify (Google Flights, precio de referencia) a un mensaje. */
export function mapApifyError(code: string, status?: number): FriendlyError {
  switch (code) {
    case "insufficient_credit":
      return {
        code,
        message:
          "La cuenta de Apify no tiene crédito disponible para el scraper de Google " +
          "Flights. Revisá el saldo o el plan (APIFY_TOKEN).",
      };
    case "invalid_api_key":
      return {
        code,
        message: "Falta o es inválido el APIFY_TOKEN. Revisá la configuración con el administrador.",
      };
    default:
      return {
        code: code || "unknown",
        message:
          status && status >= 500
            ? "Apify tuvo un problema temporal. Intentá de nuevo en unos minutos."
            : "Hubo un problema al obtener precios de referencia de Google Flights (Apify).",
      };
  }
}

/** Traduce un error de gflights (Google Flights API interna, sidecar `fli`). */
export function mapGflightsError(code: string, status?: number): FriendlyError {
  switch (code) {
    case "sidecar_unreachable":
      return {
        code,
        message:
          "No se pudo conectar con el servicio de Google Flights. Verificá que el sidecar " +
          "esté corriendo (GFLIGHTS_BASE_URL) — probá con `npm run dev:all`.",
      };
    case "rate_limit":
      return {
        code,
        message:
          "Google Flights limitó las consultas por ahora. Esperá unos minutos y reintentá.",
      };
    case "bad_request":
      return { code, message: "La matriz ida×vuelta necesita fecha de ida y de vuelta." };
    default:
      return {
        code: code || "unknown",
        message:
          status && status >= 500
            ? "Google Flights tuvo un problema temporal. Intentá de nuevo en unos minutos."
            : "Hubo un problema al obtener precios de referencia de Google Flights.",
      };
  }
}

/** Traduce un error de LiteAPI (hoteles) a un mensaje entendible. */
export function mapLiteApiError(code: string, status?: number): FriendlyError {
  switch (code) {
    case "unauthorized":
    case "invalid_api_key":
      return {
        code,
        message:
          "La API key de LiteAPI es inválida. Revisá la configuración " +
          "(LITEAPI_PRIVATE_KEY) con el administrador.",
      };
    case "no_availability":
    case "no_results":
      return {
        code,
        message:
          "No hay hoteles disponibles para ese destino y esas fechas. Probá otras fechas.",
      };
    default:
      return {
        code: code || "unknown",
        message:
          status && status >= 500
            ? "El proveedor de hoteles tuvo un problema temporal. Intentá de nuevo."
            : "Hubo un problema al buscar hoteles. Intentá de nuevo.",
      };
  }
}

/**
 * Convierte cualquier error capturado en un FriendlyError, usando el mapper
 * provisto según la integración. Pensado para usar en los Route Handlers.
 */
export function toFriendlyError(
  err: unknown,
  mapper: (code: string, status?: number) => FriendlyError,
): FriendlyError {
  if (err instanceof ApiError) {
    return mapper(err.code, err.status);
  }
  return mapper("unknown");
}
