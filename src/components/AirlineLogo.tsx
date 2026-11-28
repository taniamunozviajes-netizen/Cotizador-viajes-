"use client";

import { useState } from "react";
import { airlineIata, airlineLogoUrl, airlineName } from "@/lib/flights/airline";

interface Props {
  /** Código IATA ("AR", "IB") o nombre de la aerolínea ("Aerolineas Argentinas"). */
  carrier: string;
  /** Nombre opcional para alt/title (si no, se infiere con airlineName). */
  name?: string;
  /** Tamaño en píxeles (ancho y alto). Default: 40. */
  size?: number;
  className?: string;
}

/**
 * Muestra el logo oficial de la aerolínea vía CDN de aviación, con
 * fallback elegante al avatar tipográfico si la imagen no carga o no existe.
 */
export default function AirlineLogo({ carrier, name, size = 40, className = "" }: Props) {
  const [failed, setFailed] = useState(false);
  const iata = airlineIata(carrier);
  const displayName = name || airlineName(carrier);
  const logoUrl = airlineLogoUrl(carrier);

  if (failed || !iata || iata === "—") {
    return (
      <div
        className={`airline-avatar ${className}`}
        style={{ width: size, height: size }}
        title={displayName}
        aria-label={displayName}
      >
        <span className="airline-avatar-code">{iata !== "—" ? iata : carrier.slice(0, 2).toUpperCase()}</span>
      </div>
    );
  }

  return (
    <div
      className={`airline-logo-box ${className}`}
      style={{ width: size, height: size }}
      title={displayName}
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={logoUrl}
        alt={displayName}
        width={size}
        height={size}
        loading="lazy"
        className="airline-logo-img"
        onError={() => setFailed(true)}
      />
    </div>
  );
}
