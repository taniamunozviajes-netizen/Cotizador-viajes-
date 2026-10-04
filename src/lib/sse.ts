/**
 * Respuesta SSE (text/event-stream) con cancelación.
 *
 * `run` recibe `send(event, data)` y un `signal` que se aborta cuando el cliente
 * cancela el fetch o cierra la pestaña (por el `signal` del request o por el
 * `cancel()` del stream, lo que llegue primero). Pasá ese signal al pipeline
 * para que deje de gastar búsquedas que nadie va a leer.
 *
 * Después de cerrar/cancelar, `send` es un no-op (nunca lanza).
 */

export type SseSend = (event: string, data: unknown) => void;

export const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
} as const;

export function sseResponse(
  requestSignal: AbortSignal | undefined,
  run: (send: SseSend, signal: AbortSignal) => Promise<void>,
): Response {
  const encoder = new TextEncoder();
  const aborter = new AbortController();
  let closed = false;

  const onRequestAbort = () => aborter.abort(requestSignal?.reason);
  if (requestSignal?.aborted) aborter.abort(requestSignal.reason);
  else requestSignal?.addEventListener("abort", onRequestAbort, { once: true });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send: SseSend = (event, data) => {
        if (closed || aborter.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
        } catch {
          // el lector ya se fue
          closed = true;
        }
      };
      try {
        await run(send, aborter.signal);
      } catch {
        // `run` maneja sus errores (los manda como `event: error`); acá solo se
        // evita un unhandled rejection si algo se escapa tras una cancelación.
      } finally {
        requestSignal?.removeEventListener("abort", onRequestAbort);
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // ya cerrado por cancel()
          }
        }
      }
    },
    cancel(reason) {
      closed = true;
      aborter.abort(reason);
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}
