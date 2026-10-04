import { defineConfig } from "vitest/config";
import os from "node:os";
import path from "node:path";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // Los tests nunca escriben en los datos reales (.cache, .metrics, .quotes).
    env: { DATA_DIR: path.join(os.tmpdir(), "cotizador-test-data") },
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
});
