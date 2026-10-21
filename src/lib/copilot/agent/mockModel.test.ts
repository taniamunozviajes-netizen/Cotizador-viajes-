import { describe, expect, it } from "vitest";
import { runAgentScenario } from "../eval/agent";
import { scenarioFor } from "../eval/agentScenarios";
import { mockChatModel } from "./mockModel";

// El modelo simulado de la UI local tiene que recorrer los mismos casos que el banco
// (si no, la verificación en el navegador no prueba lo que el banco dice).
describe("modelo simulado (COPILOT_AGENT_MODEL=mock)", () => {
  for (const id of ["19", "12", "13"]) {
    it(`pasa el caso ${id} del banco`, async () => {
      const sc = scenarioFor(id)!;
      const o = await runAgentScenario(sc, () => mockChatModel);
      expect(sc.check(o)).toEqual([]);
    });
  }
});
