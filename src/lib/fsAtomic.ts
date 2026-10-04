/**
 * Escritura atómica de archivos: se escribe a un temporal en el MISMO directorio
 * y se renombra encima del destino. Un corte a mitad de escritura deja el archivo
 * anterior intacto en vez de un JSON truncado.
 *
 * El temporal termina en `.tmp` (no `.json`) para que los listados por extensión
 * no lo levanten. Server-only.
 */

import fs from "node:fs";
import path from "node:path";

/** Códigos transitorios al renombrar en Windows (antivirus / otro lector con el archivo abierto). */
const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);
const RENAME_ATTEMPTS = 5;

/** Espera síncrona corta (las escrituras de este store son síncronas). */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export interface AtomicFsOps {
  writeFileSync: typeof fs.writeFileSync;
  renameSync: typeof fs.renameSync;
  rmSync: typeof fs.rmSync;
}

/**
 * Escribe `data` en `file` de forma atómica. Si algo falla, el archivo original
 * no se toca y el temporal se borra. `ops` es inyectable para tests.
 */
export function writeFileAtomic(file: string, data: string, ops: AtomicFsOps = fs): void {
  const tmp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${Math.random().toString(36).slice(2, 10)}.tmp`,
  );
  try {
    ops.writeFileSync(tmp, data, "utf8");
    for (let attempt = 1; ; attempt++) {
      try {
        ops.renameSync(tmp, file);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code ?? "";
        if (attempt >= RENAME_ATTEMPTS || !RETRYABLE.has(code)) throw err;
        sleepSync(20 * attempt);
      }
    }
  } catch (err) {
    try {
      ops.rmSync(tmp, { force: true });
    } catch {
      // el temporal huérfano no rompe nada: no termina en .json
    }
    throw err;
  }
}
