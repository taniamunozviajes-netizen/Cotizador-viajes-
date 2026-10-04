/**
 * Raíz de los datos locales del server (cotizaciones, cache, métricas, settings).
 *
 * Por defecto es la carpeta del proyecto. `DATA_DIR` la mueve: los tests la
 * apuntan a un temporal (para no escribir en los datos reales) y un deploy la
 * apunta a su volumen persistente. Server-only.
 */

import path from "node:path";

export function dataPath(...segments: string[]): string {
  const root = process.env.DATA_DIR?.trim() || process.cwd();
  return path.join(root, ...segments);
}
