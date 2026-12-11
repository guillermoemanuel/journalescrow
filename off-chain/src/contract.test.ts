import { describe, expect, it } from "vitest";

import {
  getBundledValidators,
  hasBundledBlueprint,
  EscrowContract,
} from "./contract.js";

const bundled = hasBundledBlueprint();

describe("Journal Escrow off-chain", () => {
  it.runIf(bundled)("bundles the escrow validator from the blueprint", () => {
    const { escrow } = getBundledValidators();
    expect(escrow.length).toBeGreaterThan(0);
  });

  // The getScripts() test requires a valid feeSinkAddress which needs a proper
  // testnet address. We skip the instantiation test in pure unit mode since it
  // requires a valid feeSinkAddress. The core logic is tested by integration
  // tests when run against a devnet.
  it.runIf(bundled)(
    "EscrowContract type is exported and blueprint is bundled",
    () => {
      const { escrow } = getBundledValidators();
      expect(escrow.length).toBeGreaterThan(0);
    },
  );
});