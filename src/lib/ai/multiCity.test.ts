import { describe, expect, it } from "vitest";
import {
  detectRouteShape,
  sequencePhraseOf,
  unsupportedMessage,
} from "./multiCity";

describe("detectRouteShape - distinción central", () => {
  it("3 ciudades con marca de secuencia da itinerario no soportado", () => {
    // Viaje en etapas secuenciales: recorrer Madrid, después Roma, después Barcelona.
    const res = detectRouteShape("Madrid a Roma y después a Barcelona");
    expect(res.shape).toBe("sequence");
    expect(res.unsupported).toBe(true);
    expect(res.matchedPhrase).toBe("y despues a");
    expect(res.stops).toEqual(["MAD", "FCO", "BCN"]);
  });

  it("mismas 3 ciudades sin marca de secuencia es comparación soportada", () => {
    // Mismo grupo de ciudades pero planteadas como opciones alternativas: el research ya lo atiende.
    const res = detectRouteShape("Madrid, Roma o Barcelona");
    expect(res.shape).toBe("compare");
    expect(res.unsupported).toBe(false);
    expect(res.matchedPhrase).toBeNull();
    expect(res.stops).toEqual(["MAD", "FCO", "BCN"]);
  });

  it("contraste directo con las mismas ciudades: 'o' compara, 'y luego a' secuencia", () => {
    const comparar = detectRouteShape("Buenos Aires a Madrid o Roma");
    expect(comparar.shape).toBe("compare");
    expect(comparar.unsupported).toBe(false);

    const recorrer = detectRouteShape("Buenos Aires a Madrid y luego a Roma");
    expect(recorrer.shape).toBe("sequence");
    expect(recorrer.unsupported).toBe(true);
  });
});

describe("detectRouteShape - menos de 3 ciudades nunca es secuencia", () => {
  it("'Buenos Aires a Madrid, y después vuelvo' tiene marca pero son 2 ciudades: simple y soportado", () => {
    // Falso positivo más costoso: un ida y vuelta normal con palabra temporal no debe rechazarse.
    const res = detectRouteShape("Buenos Aires a Madrid, y después vuelvo");
    expect(res.shape).toBe("simple");
    expect(res.unsupported).toBe(false);
    expect(res.matchedPhrase).toBeNull();
    expect(res.stops).toEqual(["EZE", "MAD"]);
  });

  it("dos ciudades con 'y luego' sigue siendo simple", () => {
    const res = detectRouteShape("Madrid a Roma y luego vemos");
    expect(res.shape).toBe("simple");
    expect(res.unsupported).toBe(false);
    expect(res.matchedPhrase).toBeNull();
    expect(res.stops).toEqual(["MAD", "FCO"]);
  });

  it("una sola ciudad con marca temporal no forma itinerario", () => {
    const res = detectRouteShape("Solo Madrid y después decido");
    expect(res.shape).toBe("simple");
    expect(res.unsupported).toBe(false);
    expect(res.matchedPhrase).toBeNull();
    expect(res.stops).toEqual(["MAD"]);
  });

  it("dos ciudades con término explícito 'multidestino' no alcanza para secuencia", () => {
    const res = detectRouteShape("Buenos Aires a Madrid multidestino");
    expect(res.shape).toBe("simple");
    expect(res.unsupported).toBe(false);
    expect(res.matchedPhrase).toBeNull();
    expect(res.stops).toEqual(["EZE", "MAD"]);
  });
});

describe("sequencePhraseOf", () => {
  it("devuelve la frase de secuencia detectada", () => {
    expect(sequencePhraseOf("Madrid y después a Roma")).toBe("y despues a");
    expect(sequencePhraseOf("Madrid y luego a Roma")).toBe("y luego a");
    expect(sequencePhraseOf("Madrid y de ahí a Roma")).toBe("y de ahi a");
  });

  // Las frases sueltas (sin " a " y una ciudad detrás) son muletillas del habla,
  // no etapas de un viaje: "y de ahí elijo", "primero quiero ver precios".
  it("una frase de secuencia SIN ciudad detrás no cuenta", () => {
    expect(sequencePhraseOf("Madrid, Roma o París, y de ahí elijo cuál conviene")).toBeNull();
    expect(sequencePhraseOf("Madrid, Roma o Barcelona, primero quiero ver precios")).toBeNull();
    expect(sequencePhraseOf("Madrid, Roma o Barcelona, sigo a la espera")).toBeNull();
  });

  it("devuelve null cuando no hay ninguna frase de secuencia", () => {
    expect(sequencePhraseOf("Madrid o Roma, lo que salga mejor")).toBeNull();
    expect(sequencePhraseOf("Madrid, Roma o Barcelona")).toBeNull();
    expect(sequencePhraseOf("Buenos Aires a Miami ida y vuelta")).toBeNull();
  });

  it("gana la frase más específica (más larga) presente en el texto", () => {
    // 'y despues a' (11 carac.) debe imponerse sobre 'despues a' (9) e 'y despues' (9)
    expect(sequencePhraseOf("viajo a Madrid y después a Roma")).toBe("y despues a");
    // 'y luego a' (9 carac.) debe imponerse sobre 'luego a' (7) e 'y luego' (7)
    expect(sequencePhraseOf("Madrid y luego a Roma")).toBe("y luego a");
    // 'de ahi a' (8 carac.) se impone cuando no hay 'y'
    expect(sequencePhraseOf("Madrid de ahí a Roma")).toBe("de ahi a");
  });
});

describe("tolerancia a la escritura real", () => {
  it("normaliza tildes y mayúsculas en las frases de secuencia", () => {
    expect(sequencePhraseOf("Madrid DESPUÉS A Roma")).toBe("despues a");
    expect(sequencePhraseOf("Madrid despues a Roma")).toBe("despues a");
    expect(sequencePhraseOf("Madrid Y DE AHÍ A Roma")).toBe("y de ahi a");
    expect(sequencePhraseOf("Madrid y de ahi a Roma")).toBe("y de ahi a");
    expect(sequencePhraseOf("Madrid LUEGO A Roma")).toBe("luego a");
  });

  it("detectRouteShape funciona con texto en mayúsculas y con tildes", () => {
    const res = detectRouteShape("BUENOS AIRES A MADRID Y DESPUÉS A ROMA");
    expect(res.shape).toBe("sequence");
    expect(res.unsupported).toBe(true);
    expect(res.matchedPhrase).toBe("y despues a");
  });

  it("ignora espacios repetidos", () => {
    expect(sequencePhraseOf("Madrid   y   luego   a   Roma")).toBe("y luego a");
  });
});

describe("orden de paradas (stops)", () => {
  it("conserva el orden en que aparecen las ciudades en el texto, no alfabético", () => {
    // En orden alfabético sería BCN, CDG, FCO, MAD. En texto: Roma -> Madrid -> París.
    const res = detectRouteShape("Roma, Madrid o París");
    expect(res.stops).toEqual(["FCO", "MAD", "CDG"]);
  });

  it("conserva el orden en un itinerario secuencial", () => {
    const res = detectRouteShape("Buenos Aires a París y luego a Madrid");
    expect(res.stops).toEqual(["EZE", "CDG", "MAD"]);
  });
});

describe("términos explícitos", () => {
  it("'multidestino' con 3+ ciudades dispara secuencia", () => {
    const res = detectRouteShape("Buenos Aires, Madrid, Roma multidestino");
    expect(res.shape).toBe("sequence");
    expect(res.unsupported).toBe(true);
    expect(res.matchedPhrase).toBe("multidestino");
    expect(res.stops).toEqual(["EZE", "MAD", "FCO"]);
  });

  it("'multi city' con 3+ ciudades dispara secuencia", () => {
    const res = detectRouteShape("Buenos Aires, Madrid, Roma multi city");
    expect(res.shape).toBe("sequence");
    expect(res.unsupported).toBe(true);
    expect(res.matchedPhrase).toBe("multi city");
  });

  it("'multi destino' con 3+ ciudades dispara secuencia", () => {
    const res = detectRouteShape("Buenos Aires, Madrid, Roma multi destino");
    expect(res.shape).toBe("sequence");
    expect(res.unsupported).toBe(true);
    expect(res.matchedPhrase).toBe("multi destino");
  });

  it("'open jaw' con 3+ ciudades dispara secuencia", () => {
    const res = detectRouteShape("Buenos Aires, Madrid, Roma open jaw");
    expect(res.shape).toBe("sequence");
    expect(res.unsupported).toBe(true);
    expect(res.matchedPhrase).toBe("open jaw");
  });
});

describe("unsupportedMessage", () => {
  it("devuelve mensaje con flechas y aviso de tickets separados cuando no está soportado", () => {
    const signal = {
      shape: "sequence" as const,
      stops: ["EZE", "MAD", "FCO"],
      matchedPhrase: "y despues a",
      unsupported: true,
    };
    const msg = unsupportedMessage(signal);
    expect(msg).toBe(
      "Entendí un viaje por etapas (EZE → MAD → FCO). Todavía no puedo cotizarlo como un solo ticket: puedo buscar cada tramo por separado y sumarlos, pero van a ser tickets independientes."
    );
    expect(msg).toContain("EZE → MAD → FCO");
    expect(msg).toContain("tickets independientes");
  });

  it("devuelve string vacío si el pedido sí está soportado", () => {
    expect(
      unsupportedMessage({
        shape: "compare",
        stops: ["MAD", "FCO", "BCN"],
        matchedPhrase: null,
        unsupported: false,
      })
    ).toBe("");

    expect(
      unsupportedMessage({
        shape: "simple",
        stops: ["EZE", "MAD"],
        matchedPhrase: null,
        unsupported: false,
      })
    ).toBe("");
  });
});

describe("robustez", () => {
  it("texto vacío devuelve simple sin romper", () => {
    const res = detectRouteShape("");
    expect(res.shape).toBe("simple");
    expect(res.stops).toEqual([]);
    expect(res.matchedPhrase).toBeNull();
    expect(res.unsupported).toBe(false);
  });

  it("texto solo espacios devuelve simple sin romper", () => {
    const res = detectRouteShape("   ");
    expect(res.shape).toBe("simple");
    expect(res.stops).toEqual([]);
    expect(res.unsupported).toBe(false);
  });

  it("texto sin ninguna ciudad conocida devuelve simple sin romper", () => {
    const res = detectRouteShape("un viaje barato para dos en octubre");
    expect(res.shape).toBe("simple");
    expect(res.stops).toEqual([]);
    expect(res.unsupported).toBe(false);
  });

  it("3 ciudades sin verbos ni conectores da compare y no rompe", () => {
    const res = detectRouteShape("Madrid Roma Barcelona");
    expect(res.shape).toBe("compare");
    expect(res.stops).toEqual(["MAD", "FCO", "BCN"]);
    expect(res.unsupported).toBe(false);
  });

  it("2 ciudades sin verbos ni conectores da simple y no rompe", () => {
    const res = detectRouteShape("Madrid Roma");
    expect(res.shape).toBe("simple");
    expect(res.stops).toEqual(["MAD", "FCO"]);
    expect(res.unsupported).toBe(false);
  });
});
