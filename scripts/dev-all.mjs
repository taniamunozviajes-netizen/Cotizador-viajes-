/**
 * dev:all — levanta los sidecars de vuelos (itamx = ITA Matrix, y gflights =
 * Google Flights vía `fli`) y el dev server de Next juntos, en una sola terminal,
 * y los cierra a todos con Ctrl+C.
 *
 *   npm run dev:all
 *
 * Cablea itamx y gflights REALES (…_USE_MOCK=false + …_BASE_URL) salvo que ya lo
 * tengas seteado en el entorno. Si `uv`/las libs no están instaladas, ese sidecar
 * no arranca pero Next sigue andando (el proveedor tolera el fallo y devuelve 0
 * resultados; Ignav/hoteles funcionan igual).
 *
 * Requisitos para los sidecars reales (ver los README de services/):
 *   itamx:    uv tool install "git+https://github.com/yogevkr/itamx"
 *   gflights: cd services/gflights-sidecar && uv sync   (usa punitarani/fli)
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const itamxDir = join(root, "services", "itamx-sidecar");
const gflightsDir = join(root, "services", "gflights-sidecar");
const isWin = process.platform === "win32";

const ITAMX_PORT = process.env.ITAMX_SIDECAR_PORT || "8790";
const GFLIGHTS_PORT = process.env.GFLIGHTS_SIDECAR_PORT || "8791";
const NEXT_PORT = process.env.PORT || "3000";

const COLORS = {
  itamx: "\x1b[36m",
  gflights: "\x1b[32m",
  next: "\x1b[35m",
  sys: "\x1b[33m",
  reset: "\x1b[0m",
};
const children = [];
let shuttingDown = false;

function log(name, line) {
  const color = COLORS[name] || "";
  process.stdout.write(`${color}[${name}]${COLORS.reset} ${line}\n`);
}

/** Lanza un proceso hijo y prefija cada línea de su salida. */
function run(name, command, args, opts = {}) {
  const child = spawn(command, args, {
    cwd: opts.cwd || root,
    env: { ...process.env, ...opts.env },
    shell: isWin, // en Windows, uv/npm suelen necesitar shell
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);

  const pipe = (stream) => {
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) log(name, line);
    });
    stream.on("end", () => {
      if (buffer) log(name, buffer);
    });
  };
  pipe(child.stdout);
  pipe(child.stderr);

  child.on("exit", (code) => {
    log("sys", `${name} terminó (código ${code ?? 0}).`);
    if (!shuttingDown) shutdown(code ?? 0);
  });
  child.on("error", (err) => {
    log("sys", `No se pudo iniciar ${name}: ${err.message}`);
  });
  return child;
}

/** Mata el árbol de procesos de un hijo (multiplataforma). */
function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (isWin) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    try {
      child.kill("SIGTERM");
    } catch {}
  }
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  log("sys", "Cerrando servicios…");
  for (const child of children) killTree(child);
  setTimeout(() => process.exit(code), 500);
}

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

// --- Arranque ---------------------------------------------------------------

// Sidecar de itamx (opcional: solo si existe la carpeta).
if (existsSync(join(itamxDir, "main.py"))) {
  log("sys", `Iniciando sidecar de itamx en :${ITAMX_PORT} (usa itamx como librería; ITA Matrix es lento)…`);
  // uv resuelve las deps del pyproject (incluye itamx desde git). La 1ª vez tarda.
  run("itamx", "uv", ["run", "python", "main.py"], {
    cwd: itamxDir,
    env: { ITAMX_SIDECAR_PORT: ITAMX_PORT },
  });
} else {
  log("sys", "No se encontró services/itamx-sidecar/main.py; se omite el sidecar de itamx.");
}

// Sidecar de gflights (Google Flights vía fli). Opcional: solo si existe.
if (existsSync(join(gflightsDir, "main.py"))) {
  log("sys", `Iniciando sidecar de gflights en :${GFLIGHTS_PORT} (Google Flights vía fli; rápido)…`);
  run("gflights", "uv", ["run", "python", "main.py"], {
    cwd: gflightsDir,
    env: { GFLIGHTS_SIDECAR_PORT: GFLIGHTS_PORT },
  });
} else {
  log("sys", "No se encontró services/gflights-sidecar/main.py; se omite el sidecar de gflights.");
}

// Next dev, cableado a AMBOS sidecars reales por defecto (respeta lo que ya tengas
// seteado). FLIGHTS_PROVIDERS incluye las 4 fuentes; el orden importa (Ignav
// primero = reservable). No se pisa si ya venía del entorno.
log("sys", `Iniciando Next dev en :${NEXT_PORT}…`);
run("next", "npm", ["run", "dev"], {
  env: {
    ITAMX_BASE_URL: process.env.ITAMX_BASE_URL || `http://127.0.0.1:${ITAMX_PORT}`,
    ITAMX_USE_MOCK: process.env.ITAMX_USE_MOCK || "false",
    GFLIGHTS_BASE_URL: process.env.GFLIGHTS_BASE_URL || `http://127.0.0.1:${GFLIGHTS_PORT}`,
    GFLIGHTS_USE_MOCK: process.env.GFLIGHTS_USE_MOCK || "false",
    FLIGHTS_PROVIDERS: process.env.FLIGHTS_PROVIDERS || "ignav,liteapi,gflights,itamx",
  },
});
