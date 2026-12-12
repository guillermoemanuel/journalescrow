import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, MeshWallet, YaciProvider } from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import {
  type Credential,
  EscrowContract,
  hasBundledBlueprint,
} from "./contract.js";
import { resolveNetwork } from "./node.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}

const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Journal Escrow round-trip on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error(
        "Devnet is live but no bundled blueprint — build the on-chain component first.",
      );
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function poll<T>(
  fn: () => Promise<T>,
  ok: (v: T) => boolean,
  tries = 60,
  ms = 1000,
): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(ms);
  }
  throw new Error("timed out waiting for the devnet to reach the expected state");
}

async function confirmed(
  provider: YaciProvider,
  txHash: string,
  tries = 60,
  ms = 1000,
): Promise<void> {
  for (let i = 0; i < tries; i++) {
    try {
      const utxos = await provider.fetchUTxOs(txHash);
      if (utxos.length > 0) return;
    } catch {
      // not indexed yet — keep waiting
    }
    await wait(ms);
  }
  throw new Error(`tx ${txHash} was not confirmed on the devnet in time`);
}

function brewWallet(provider: YaciProvider): MeshWallet {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  return new MeshWallet({
    networkId: 0,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words },
  });
}

(canRun ? describe : describe.skip)(
  "Journal Escrow round-trip on a Yaci devnet",
  () => {
    it("creates an escrow and releases funds to beneficiary + feeSink", async () => {
      const provider = new YaciProvider(indexerUrl, adminUrl);

      const initiatorWallet = brewWallet(provider);
      const beneficiaryWallet = brewWallet(provider);
      const feeSinkWallet = brewWallet(provider);
      await Promise.all([
        initiatorWallet.init(),
        beneficiaryWallet.init(),
        feeSinkWallet.init(),
      ]);

      const initAddr = await initiatorWallet.getChangeAddress();
      const benAddr = await beneficiaryWallet.getChangeAddress();
      const feeSinkAddress = await feeSinkWallet.getChangeAddress();

      await provider.addressTopup(initAddr, "10");
      await provider.addressTopup(initAddr, "10000");
      await poll(
        () => provider.fetchAddressUTxOs(initAddr),
        (utxos) => utxos.length >= 2,
      );

      const network = await resolveNetwork(
        {
          network: "preview",
          networkId: 0,
          provider: { kind: "yaci", url: indexerUrl, adminUrl },
          mnemonic: [],
          feeSinkAddress,
        },
        provider,
      );

      const contract = new EscrowContract({
        provider,
        network,
        wallet: initiatorWallet,
        feeSinkAddress,
      });

      const initiator: Credential = {
        kind: "key",
        hash: deserializeAddress(initAddr).pubKeyHash,
      };
      const beneficiary: Credential = {
        kind: "key",
        hash: deserializeAddress(benAddr).pubKeyHash,
      };

      const create = await contract.createEscrow({
        initiator,
        beneficiary,
        initiatorPayout: initAddr,
        beneficiaryPayout: benAddr,
        deadlineMs: BigInt(Date.now() + 3_600_000),
        feeBps: 25n,
        journalRef: "devnet-release-1",
        value: { lovelace: 10_000_000n },
      });
      await create.sign({ partial: false });
      await create.submit();
      await confirmed(provider, create.txHash);

      const escrowUtxo = await contract.getEscrowUtxo(create.txHash);
      expect(escrowUtxo).toBeDefined();

      const release = await contract.releaseEscrow(escrowUtxo!);
      await release.sign({ partial: false });
      await release.submit();
      await confirmed(provider, release.txHash);
      expect(release.txHash).toMatch(/^[0-9a-f]{64}$/);
    }, 180_000);
  },
);
