/**
 * Tipos del motor de scoring multi-criterio (Fase F1).
 *
 * El motor es DETERMINISTA y reproducible: mismos candidatos + mismo perfil →
 * mismo ranking. La IA solo PROPONE el perfil (pesos + restricciones) y EXPLICA el
 * resultado; nunca calcula el score ni inventa precios. Todo se compara en USD.
 */

/** Criterios ponderables. `hotel` solo aplica a candidatos de paquete (vuelo+hotel); `risk` solo a estructuras de viaje. */
export type Criterion = "price" | "duration" | "stops" | "schedule" | "hotel" | "risk";

/** Pesos por criterio, en PORCENTAJE (se normalizan internamente a 1). */
export type Weights = Record<Criterion, number>;

/**
 * Restricciones DURAS (filtros): eliminan candidatos ANTES de scorear. No se
 * ponderan. `undefined`/`null` = sin límite. Un límite solo se aplica si el
 * candidato trae la señal correspondiente (ej. `maxLayoverHours` requiere que el
 * candidato informe su escala más larga).
 */
export interface Constraints {
  /** Máximo de escalas totales (ida+vuelta). */
  maxStops?: number | null;
  /** Máxima duración de la escala más larga, en horas. */
  maxLayoverHours?: number | null;
  /** Presupuesto máximo en USD. */
  budgetUsdMax?: number | null;
  /**
   * Cómo leer `budgetUsdMax`: "person" = por pasajero que paga, "total" = el grupo.
   * Ausente = "total". El motor compara totales: ver `totalBudgetProfile`.
   */
  budgetPer?: "person" | "total";
  /** Excluir itinerarios con autoconexión (self-transfer). */
  noSelfTransfer?: boolean;
  /** Excluir vuelos nocturnos (red-eye / cruzan medianoche). */
  noOvernight?: boolean;
  /**
   * Días de la semana en que el cliente NO puede salir / volver (0 = domingo). Los
   * aplica la UI (grilla rayada, vuelos ocultos con aviso), no el motor de scoring.
   */
  excludeDepartureWeekdays?: number[];
  excludeReturnWeekdays?: number[];
}

/** Perfil de preferencias del cliente: cómo priorizar + qué descartar. */
export interface PreferenceProfile {
  weights: Weights;
  constraints?: Constraints;
}

/**
 * Señal normalizada que el motor scorea (desacoplada de FlightResult/HotelRate).
 * `priceUsd` es OBLIGATORIO (base de comparación). Los adaptadores la construyen.
 */
export interface ScoreCandidate {
  /** Id estable del candidato (itinerario o paquete). */
  id: string;
  /** Precio total en USD (vuelo, o vuelo+hotel si es paquete). Base de comparación. */
  priceUsd: number;
  /** Duración total puerta a puerta (min), o null si la fuente no la informa. */
  durationMinutes: number | null;
  /** Escalas totales (ida+vuelta). */
  stops: number;
  /** Contiene tramo nocturno (red-eye). */
  overnight: boolean;
  /** Requiere autoconexión. */
  selfTransfer: boolean;
  /** Escala más larga en horas (0 = directo), si se conoce. Filtra `maxLayoverHours` y ordena `shortestLayover`. */
  longestLayoverHours?: number | null;
  /** Estrellas del hotel (paquete), 0..5. */
  hotelStars?: number | null;
  /** Precio del hotel en USD (paquete), para el sub-score de hotel. */
  hotelPriceUsd?: number | null;
  /** Confiabilidad del precio (procedencia): "confirmed" | "estimated". */
  confidence?: "estimated" | "confirmed";
  /**
   * Nivel de riesgo 0..1 (0 = sin riesgo), derivado de `riskLevelOf` de una
   * TripStructure. Opcional / null si el candidato no tiene estructura (vuelos sueltos).
   */
  riskLevel?: number | null;
  /** Incluye equipaje en bodega. */
  hasCheckedBag?: boolean;
}

/** Un candidato ya scoreado bajo el perfil ACTIVO. */
export interface ScoredCandidate {
  candidate: ScoreCandidate;
  /** Sub-score 0..1 por criterio aplicable (1 = mejor). Auditable. */
  subScores: Partial<Record<Criterion, number>>;
  /** Score global 0..1 bajo el perfil activo (Σ pesoᵢ·subScoreᵢ). */
  overall: number;
  /** Diferencia de precio vs la opción más barata (USD). 0 para la más barata. */
  deltaVsCheapestUsd: number;
  /** true si supera el cap de sobreprecio vs la más barata (premium). */
  premium: boolean;
}

/** Resultado del ranking: las vistas nombradas + metadatos. Todo reproducible. */
export interface RankingResult {
  /** Candidatos que pasaron las restricciones, ordenados por `overall` desc. */
  ranked: ScoredCandidate[];
  /** Más barata (menor priceUsd). */
  cheapest: ScoredCandidate | null;
  /** Más barata con equipaje en bodega incluido. */
  cheapestWithBaggage: ScoredCandidate | null;
  /** Mejor relación precio/calidad (perfil "value"). */
  bestValue: ScoredCandidate | null;
  /** Mejores horarios/menos escalas (perfil "schedule"). */
  bestSchedule: ScoredCandidate | null;
  /**
   * Escala más corta: menor "escala más larga" del itinerario (un directo = 0 h),
   * desempate por precio. Solo entre los que informan la duración de sus escalas.
   */
  shortestLayover: ScoredCandidate | null;
  /** Mejor general bajo el perfil ACTIVO (argmax del score). No es opinión: es cálculo. */
  bestOverall: ScoredCandidate | null;
  /** Cuántos candidatos pasaron las restricciones. */
  consideredCount: number;
  /** Cuántos fueron descartados por restricciones. */
  filteredOutCount: number;
  baseCurrency: "USD";
}

/** Opciones del motor. */
export interface ScoreOptions {
  /**
   * Pasajeros que pagan: convierte un presupuesto "por persona" a total antes de
   * filtrar (el precio del candidato es el total del grupo). Default 1.
   */
  payingPax?: number;
  /**
   * Cap de sobreprecio (fracción): una opción cuesta "premium" si su priceUsd supera
   * a la más barata en más de este factor. Default 0.25 (+25%, decisión de la sesión).
   */
  premiumUplift?: number;
}
