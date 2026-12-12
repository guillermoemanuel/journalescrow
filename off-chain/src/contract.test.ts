import {
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
  deserializeAddress,
  type IFetcher,
  type ISubmitter,
  MeshWallet,
  outputOf,
  serializeData,
  toMeshUtxo,
  type UTxO,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  type Credential,
  EscrowContract,
  type EscrowTerms,
  getBundledValidators,
  hasBundledBlueprint,
  parseEscrowTerms,
  termsDatum,
} from "./contract.js";

const bundled = hasBundledBlueprint();

function makeWallet(fetcher: IFetcher, submitter: ISubmitter): MeshWallet {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  return new MeshWallet({
    networkId: 0,
    fetcher,
    submitter,
    key: { type: "mnemonic", words },
  });
}

/** Minimal in-memory Cardano ledger mock sufficient for TxBuilder + Scalus evaluation. */
function createMockChain(): IFetcher & ISubmitter & { utxos: UTxO[] } {
  const utxos: UTxO[] = [];
  const chain: IFetcher & ISubmitter & { utxos: UTxO[] } = {
    utxos,
    async fetchAccountInfo() {
      throw new Error("not implemented");
    },
    async fetchAddressUTxOs(address: string) {
      return utxos.filter((u) => u.output.address === address);
    },
    async fetchAddressTxs() {
      return [];
    },
    async fetchAssetAddresses() {
      return [];
    },
    async fetchAssetMetadata() {
      throw new Error("not implemented");
    },
    async fetchBlockInfo() {
      throw new Error("not implemented");
    },
    async fetchCollectionAssets() {
      throw new Error("not implemented");
    },
    async fetchProtocolParameters() {
      return DEFAULT_PROTOCOL_PARAMETERS;
    },
    async fetchCostModels() {
      return [
        DEFAULT_V1_COST_MODEL_LIST,
        DEFAULT_V2_COST_MODEL_LIST,
        DEFAULT_V3_COST_MODEL_LIST,
      ];
    },
    async fetchTxInfo() {
      throw new Error("not implemented");
    },
    async fetchUTxOs(hash: string, index?: number) {
      return utxos.filter(
        (u) =>
          u.input.txHash === hash &&
          (index === undefined || u.input.outputIndex === index),
      );
    },
    async fetchGovernanceProposal() {
      throw new Error("not implemented");
    },
    async get() {
      throw new Error("not implemented");
    },
    async submitTx(tx: string) {
      return tx.slice(0, 64);
    },
  };
  return chain;
}

describe("Journal Escrow off-chain", () => {
  it.runIf(bundled)("bundles the escrow validator from the blueprint", () => {
    const { escrow } = getBundledValidators();
    expect(escrow.length).toBeGreaterThan(0);
  });

  it.runIf(bundled)("rejects missing or invalid feeSinkAddress", async () => {
    const chain = createMockChain();
    const wallet = makeWallet(chain, chain);
    await wallet.init();

    expect(
      () =>
        new EscrowContract({
          provider: chain,
          network: "preprod",
          wallet,
          feeSinkAddress: "",
        }),
    ).toThrow(/feeSinkAddress is required/i);

    expect(
      () =>
        new EscrowContract({
          provider: chain,
          network: "preprod",
          wallet,
          feeSinkAddress: "not-a-bech32-address",
        }),
    ).toThrow();
  });

  it("round-trips Terms datum without double Some() wrapping", () => {
    const terms: EscrowTerms = {
      initiator: { kind: "key", hash: "aa".repeat(28) },
      beneficiary: { kind: "script", hash: "bb".repeat(28) },
      initiatorPayout: "addr_test1vz42424242424242424242424242424242424242424242s7p3w6y",
      beneficiaryPayout: "addr_test1wzamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwamhwcu07zy4",
      deadlineMs: 1796990580938n,
      feeBps: 25n,
      journalRef: "escrow-utf8-1",
    };
    const cbor = serializeData(termsDatum(terms), "Mesh");
    const parsed = parseEscrowTerms(cbor);
    expect(parsed).toEqual(terms);
  });

  it.runIf(bundled)("validates createEscrow domain constraints off-chain", async () => {
    const chain = createMockChain();
    const initiatorWallet = makeWallet(chain, chain);
    const feeSinkWallet = makeWallet(chain, chain);
    const benWallet = makeWallet(chain, chain);
    await Promise.all([
      initiatorWallet.init(),
      feeSinkWallet.init(),
      benWallet.init(),
    ]);

    const feeSinkAddress = await feeSinkWallet.getChangeAddress();
    const initAddr = await initiatorWallet.getChangeAddress();
    const benAddr = await benWallet.getChangeAddress();
    const initHash = deserializeAddress(initAddr).pubKeyHash;
    const benHash = deserializeAddress(benAddr).pubKeyHash;

    const contract = new EscrowContract({
      provider: chain,
      network: "preprod",
      wallet: initiatorWallet,
      feeSinkAddress,
    });

    const base = {
      initiator: { kind: "key", hash: initHash } as Credential,
      beneficiary: { kind: "key", hash: benHash } as Credential,
      initiatorPayout: initAddr,
      beneficiaryPayout: benAddr,
      deadlineMs: 1796990580938n,
      feeBps: 25n,
      journalRef: "ok",
      value: { lovelace: 10_000_000n },
    };

    await expect(
      contract.createEscrow({ ...base, feeBps: 10_001n }),
    ).rejects.toThrow(/feeBps/);
    await expect(
      contract.createEscrow({ ...base, feeBps: -1n }),
    ).rejects.toThrow(/feeBps/);
    await expect(
      contract.createEscrow({ ...base, deadlineMs: -1n }),
    ).rejects.toThrow(/deadlineMs/);
    await expect(
      contract.createEscrow({ ...base, journalRef: "a".repeat(33) }),
    ).rejects.toThrow(/journalRef/);
    await expect(
      contract.createEscrow({ ...base, beneficiary: base.initiator }),
    ).rejects.toThrow(/distinct/);
    await expect(
      contract.createEscrow({ ...base, value: { lovelace: 0n } }),
    ).rejects.toThrow(/lovelace/);
  });

  it.runIf(bundled)(
    "builds & evaluates Release, Refund (sub-second deadline), and Cancel against Plutus V3",
    async () => {
      const chain = createMockChain();
      const initiatorWallet = makeWallet(chain, chain);
      const beneficiaryWallet = makeWallet(chain, chain);
      const feeSinkWallet = makeWallet(chain, chain);
      await Promise.all([
        initiatorWallet.init(),
        beneficiaryWallet.init(),
        feeSinkWallet.init(),
      ]);

      const initAddr = await initiatorWallet.getChangeAddress();
      const benAddr = await beneficiaryWallet.getChangeAddress();
      const feeSinkAddress = await feeSinkWallet.getChangeAddress();

      const initiator: Credential = {
        kind: "key",
        hash: deserializeAddress(initAddr).pubKeyHash,
      };
      const beneficiary: Credential = {
        kind: "key",
        hash: deserializeAddress(benAddr).pubKeyHash,
      };

      // Seed initiator with funds + collateral UTxO.
      chain.utxos.push(
        {
          input: { txHash: "11".repeat(32), outputIndex: 0 },
          output: {
            address: initAddr,
            amount: [{ unit: "lovelace", quantity: "50000000" }],
          },
        },
        {
          input: { txHash: "22".repeat(32), outputIndex: 0 },
          output: {
            address: initAddr,
            amount: [{ unit: "lovelace", quantity: "5000000" }],
          },
        },
      );

      const contract = new EscrowContract({
        provider: chain,
        network: "preprod",
        wallet: initiatorWallet,
        feeSinkAddress,
      });

      // 1. Create with sub-second deadlineMs
      const deadlineMs = 1700000000938n;
      const createBuilt = await contract.createEscrow({
        initiator,
        beneficiary,
        initiatorPayout: initAddr,
        beneficiaryPayout: benAddr,
        deadlineMs,
        feeBps: 25n,
        journalRef: "unit-eval-1",
        value: { lovelace: 10_000_000n },
      });
      await createBuilt.sign({ partial: false });

      const escrowUtxo = toMeshUtxo(outputOf(createBuilt, "escrow"));
      expect(escrowUtxo.output.address).toBe(contract.getScripts().escrowAddress);
      expect(contract.readTerms(escrowUtxo).journalRef).toBe("unit-eval-1");

      // Put the created escrow UTxO on the mock chain so release/refund/cancel can evaluate against it.
      chain.utxos.push(escrowUtxo);

      // 2. Release (evaluates Plutus V3 validator locally inside TxBuilder.build)
      const releaseBuilt = await contract.releaseEscrow(escrowUtxo);
      await releaseBuilt.sign({ partial: false });
      expect(releaseBuilt.exUnits.steps).toBeGreaterThan(0);
      expect(releaseBuilt.redeemers).toHaveLength(1);

      // 3. Refund (validFrom rounded up to slot >= deadlineMs)
      const refundBuilt = await contract.refundEscrow(escrowUtxo);
      await refundBuilt.sign({ partial: false });
      expect(refundBuilt.exUnits.steps).toBeGreaterThan(0);
      expect(refundBuilt.redeemers).toHaveLength(1);

      // 4. Cancel (dual signatures: initiator + beneficiary)
      const cancelBuilt = await contract.cancelEscrow(escrowUtxo);
      await cancelBuilt.sign({
        signers: [initiatorWallet, beneficiaryWallet],
        partial: false,
      });
      expect(cancelBuilt.exUnits.steps).toBeGreaterThan(0);
      expect(cancelBuilt.redeemers).toHaveLength(1);
    },
  );
});
