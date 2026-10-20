/**
 * Banco del copiloto (§13): corre los casos "router" con la lógica real, sin red.
 *
 * Un caso con `knownFailure` REPRODUCE un hallazgo: se corre como fallo esperado
 * (`it.fails`), así la suite queda verde pero, apenas el arreglo lo hace pasar, el test
 * avisa para sacarle la marca. Los casos "agent" quedan como `todo` hasta su fase.
 */

import { describe, expect, it } from "vitest";
import rawCases from "./cases.json";
import { checkCase, runCase } from "./runner";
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
      it.todo(`${name} (agente, fase ${c.phase})`);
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
