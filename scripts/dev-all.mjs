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
const olaDir = join(root, "services", "ola-sidecar");
const isWin = process.platform === "win32";

const ITAMX_PORT = process.env.ITAMX_SIDECAR_PORT || "8790";
const GFLIGHTS_PORT = process.env.GFLIGHTS_SIDECAR_PORT || "8791";
const OLA_PORT = process.env.OLA_SIDECAR_PORT || "8792";
const NEXT_PORT = process.env.PORT || "3000";

const COLORS = {
  itamx: "\x1b[36m",
  gflights: "\x1b[32m",
  ola: "\x1b[34m",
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
  const useShell = opts.shell !== undefined ? opts.shell : command === "uv" && isWin;
  const child = spawn(command, args, {
    cwd: opts.cwd || root,
    env: { ...process.env, ...opts.env },
    shell: useShell,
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
    if (!opts.optional && !shuttingDown) shutdown(code ?? 0);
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
  const itamxVenvPy = join(itamxDir, ".venv", isWin ? "Scripts" : "bin", isWin ? "python.exe" : "python");
  if (existsSync(itamxVenvPy)) {
    log("sys", `Iniciando sidecar de itamx en :${ITAMX_PORT} (.venv local)…`);
    run("itamx", itamxVenvPy, ["main.py"], { cwd: itamxDir, env: { ITAMX_SIDECAR_PORT: ITAMX_PORT }, optional: true });
  } else {
    log("sys", `Iniciando sidecar de itamx en :${ITAMX_PORT} (uv run; opcional)…`);
    run("itamx", "uv", ["run", "python", "main.py"], {
      cwd: itamxDir,
      env: { ITAMX_SIDECAR_PORT: ITAMX_PORT },
      optional: true,
    });
  }
} else {
  log("sys", "No se encontró services/itamx-sidecar/main.py; se omite el sidecar de itamx.");
}

// Sidecar de gflights (Google Flights vía fli). Opcional: solo si existe.
if (existsSync(join(gflightsDir, "main.py"))) {
  const gfVenvPy = join(gflightsDir, ".venv", isWin ? "Scripts" : "bin", isWin ? "python.exe" : "python");
  if (existsSync(gfVenvPy)) {
    log("sys", `Iniciando sidecar de gflights en :${GFLIGHTS_PORT} (.venv local)…`);
    run("gflights", gfVenvPy, ["main.py"], { cwd: gflightsDir, env: { GFLIGHTS_SIDECAR_PORT: GFLIGHTS_PORT }, optional: true });
  } else {
    log("sys", `Iniciando sidecar de gflights en :${GFLIGHTS_PORT} (uv run; opcional)…`);
    run("gflights", "uv", ["run", "python", "main.py"], {
      cwd: gflightsDir,
      env: { GFLIGHTS_SIDECAR_PORT: GFLIGHTS_PORT },
      optional: true,
    });
  }
} else {
  log("sys", "No se encontró services/gflights-sidecar/main.py; se omite el sidecar de gflights.");
}

// Sidecar de OLA Mayorista (solo lectura). Usa .venv local si existe o uv run.
if (existsSync(join(olaDir, "main.py"))) {
  const olaVenvPy = join(olaDir, ".venv", isWin ? "Scripts" : "bin", isWin ? "python.exe" : "python");
  if (existsSync(olaVenvPy)) {
    log("sys", `Iniciando sidecar de ola en :${OLA_PORT} (.venv local)…`);
    run("ola", olaVenvPy, ["main.py"], {
      cwd: olaDir,
      env: { OLA_SIDECAR_PORT: OLA_PORT },
      optional: true,
    });
  } else {
    log("sys", `Iniciando sidecar de ola en :${OLA_PORT} (uv run; opcional)…`);
    run("ola", "uv", ["run", "python", "main.py"], {
      cwd: olaDir,
      env: { OLA_SIDECAR_PORT: OLA_PORT },
      optional: true,
    });
  }
}

// Next dev, cableado a los sidecars reales por defecto (respeta lo que ya tengas
// seteado). FLIGHTS_PROVIDERS incluye las fuentes; el orden importa (Ignav
// primero = reservable). No se pisa si ya venía del entorno.
const hasItamxVenv = existsSync(join(itamxDir, ".venv"));
const hasGfVenv = existsSync(join(gflightsDir, ".venv"));
const hasOlaVenv = existsSync(join(olaDir, ".venv"));

log("sys", `Iniciando Next dev en :${NEXT_PORT}…`);
const nextBin = join(root, "node_modules", "next", "dist", "bin", "next");
run("next", process.execPath, [nextBin, "dev", "-p", NEXT_PORT], {
  shell: false,
  env: {
    ITAMX_BASE_URL: process.env.ITAMX_BASE_URL || `http://127.0.0.1:${ITAMX_PORT}`,
    ...(hasItamxVenv ? { ITAMX_USE_MOCK: process.env.ITAMX_USE_MOCK || "false" } : {}),
    GFLIGHTS_BASE_URL: process.env.GFLIGHTS_BASE_URL || `http://127.0.0.1:${GFLIGHTS_PORT}`,
    ...(hasGfVenv ? { GFLIGHTS_USE_MOCK: process.env.GFLIGHTS_USE_MOCK || "false" } : {}),
    OLA_SIDECAR_URL: process.env.OLA_SIDECAR_URL || `http://127.0.0.1:${OLA_PORT}`,
    ...(hasOlaVenv ? { OLA_USE_MOCK: process.env.OLA_USE_MOCK || "false" } : {}),
  },
});
