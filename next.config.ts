import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // Feature flag del copiloto agente (Fase 3): el cliente lo lee al compilar.
  env: { NEXT_PUBLIC_COPILOT_AGENT: process.env.COPILOT_AGENT === "1" ? "1" : "" },
};

export default nextConfig;
