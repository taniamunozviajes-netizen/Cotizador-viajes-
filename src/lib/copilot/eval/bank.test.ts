/**
 * Banco del copiloto (§13): corre los casos "router" con la lógica real, sin red.
 *
 * Un caso con `knownFailure` REPRODUCE un hallazgo: se corre como fallo esperado
 * (`it.fails`), así la suite queda verde pero, apenas el arreglo lo hace pasar, el test
 * avisa para sacarle la marca. Los casos "agent" de la Fase 3 corren contra el
 * orquestador real con un modelo GRABADO (`agentScenarios.ts`, sin red); los que todavía
 * no tienen escenario quedan como `todo`. La variante agente de los casos del router (1, 2, 3,
 * 4, 6, 19) también corre, para que el banco del agente sea el mismo que elige modelo.
 */

import { describe, expect, it } from "vitest";
import rawCases from "./cases.json";
import { checkCase, runCase } from "./runner";
import { runScripted } from "./agent";
import { AGENT_SCENARIOS, perPersonMislabels, scenarioFor } from "./agentScenarios";
import type { EvalCase } from "./types";

const cases = rawCases as unknown as EvalCase[];

describe("banco del copiloto", () => {
  it("tiene los 19 casos del §13 (más los extra de hallazgos)", () => {
    const ids = cases.map((c) => c.id);
    for (let n = 1; n <= 19; n++) expect(ids).toContain(String(n));
    expect(new Set(ids).size).toBe(ids.length);
  });

  for (const c of cases) {
    const name = `#${c.id} ${c.title} — detecta: ${c.detects}`;
    if (c.layer === "agent") {
      const sc = scenarioFor(c.id);
      // Fase 4: los casos de la UI y la cotización (10, 12, 13) y el 7 en su versión v1
      // (hoteles todavía no) ya tienen escenario; lo que no, queda como todo.
      if (!sc) {
        it.todo(`${name} (agente, fase ${c.phase})`);
        continue;
      }
      it(`${name} (agente, modelo grabado${c.phase > 4 ? ", v1 parcial" : ""})`, async () => {
        expect(sc.check(await runScripted(sc))).toEqual([]);
      });
      continue;
    }
    const run = async () => {
      const failures = checkCase(c, await runCase(c));
      expect(failures).toEqual([]);
    };
    if (c.knownFailure) it.fails(`${name} [reproduce: ${c.knownFailure}]`, run);
    else it(name, run);
  }
});

describe("banco del copiloto — variante agente de los casos del router", () => {
  const routerIds = new Set(cases.filter((c) => c.layer === "router").map((c) => c.id));
  for (const sc of AGENT_SCENARIOS.filter((x) => routerIds.has(x.id))) {
    it(`#${sc.id} ${sc.title} (modelo grabado)`, async () => {
      expect(sc.check(await runScripted(sc))).toEqual([]);
    });
  }
});

describe("banco del copiloto — escenarios del agente sin caso del router", () => {
  const caseIds = new Set(cases.map((c) => c.id));
  for (const sc of AGENT_SCENARIOS.filter((x) => !caseIds.has(x.id))) {
    it(`#${sc.id} ${sc.title} (modelo grabado)`, async () => {
      expect(sc.check(await runScripted(sc))).toEqual([]);
    });
  }
});

describe("banco del copiloto — total vs por persona (ajuste 2)", () => {
  it("con 2 adultos, llamar 'por persona' al total es una falla; el por persona y el total rotulados no", async () => {
    const sc = scenarioFor("4")!;
    const o = await runScripted(sc);
    expect(perPersonMislabels(o)).toEqual([]);
    const row = o.state.searches[0].rows.find((r) => r.priceUsd !== null)!;
    const total = Math.round(row.priceUsd!).toLocaleString("es-AR");
    const pp = Math.round(row.priceUsd! / 2).toLocaleString("es-AR");
    const withText = (text: string) => ({ ...o, turns: [{ ...o.turns[0], text }] });
    expect(perPersonMislabels(withText(`${row.id}: US$ ${total} por persona.`))).toHaveLength(1);
    expect(perPersonMislabels(withText(`${row.id}: US$ ${total} en total (US$ ${pp} por persona).`))).toEqual([]);
  });
});
