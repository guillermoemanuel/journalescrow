import {
  applyParamsToScript,
  BuiltTx,
  builtinByteString,
  deserializeDatum,
  IFetcher,
  Integer,
  ISubmitter,
  List,
  mConStr0,
  mConStr1,
  mConStr2,
  NetworkInput,
  output,
  resolveScriptHash,
  spend,
  TxBuilder,
  TxWallet,
  UTxO,
  Utxo,
  validity,
  serializeAddressObj,
  pubKeyAddress,
} from "@meshsdk/core";
import {
  addressToData,
  ADA,
  Credential,
  credentialToData,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";

export const LANGUAGE_VERSION = "V3" as const;

export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export type EscrowValidators = { escrow: string };
export type { Credential };
export type EscrowTerms = {
  initiator: Credential;
  beneficiary: Credential;
  deadlineMs: bigint;
  feeBps: bigint;
  journalRef: string;
};
export type EscrowScripts = { escrowScript: string; escrowAddress: string };
export type EscrowProvider = IFetcher & ISubmitter;
export type EscrowValue = { lovelace?: bigint } & Record<string, bigint>;
export type EscrowContractInput = {
  provider: IFetcher & ISubmitter;
  network: NetworkInput;
  wallet: TxWallet;
  feeSinkAddress: string;
};

function findValidator(blueprint: Blueprint, suffix: string): string {
  const v = blueprint.validators.find((x) => x.title === suffix || x.title.endsWith(`.${suffix}`));
  if (!v) throw new Error(`Validator "${suffix}" not found in blueprint`);
  return v.compiledCode;
}

export function getEscrowValidators(blueprint: Blueprint): EscrowValidators {
  return { escrow: findValidator(blueprint, "escrow.spend") };
}
export { bundledBlueprint };
export function hasBundledBlueprint(): boolean { return bundledBlueprint !== null; }
export function getBundledValidators(): EscrowValidators {
  if (bundledBlueprint === null) throw new Error("No blueprint bundled. Build on-chain first, then off-chain just build.");
  return getEscrowValidators(bundledBlueprint);
}

/** The inline datum for the escrow: Terms as a plain array. */
export function termsDatum(terms: { initiator: Credential; beneficiary: Credential; deadlineMs: bigint; feeBps: bigint; journalRef: string; }) {
  // Mesh's output() datum accepts plain JS values; CL's credentialToData encodes to Plutus Data format.
  return [
    credentialToData(terms.initiator),
    credentialToData(terms.beneficiary),
    terms.deadlineMs,
    terms.feeBps,
    terms.journalRef,
  ];
}

export interface CreateEscrowParams {
  initiator: Credential;
  beneficiary: Credential;
  deadlineMs: bigint;
  feeBps: bigint;
  journalRef: string;
  value: { lovelace?: bigint } & Record<string, bigint>;
}

export class EscrowContract {
  private readonly provider: IFetcher & ISubmitter;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly escrowCompiledCode: string;
  private readonly feeSinkAddress: string;
  private readonly networkId: number;

  constructor(input: { provider: IFetcher & ISubmitter; network: NetworkInput; wallet: TxWallet; feeSinkAddress: string; }) {
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.builder = new TxBuilder({ network: input.network, provider: input.provider });
    this.escrowCompiledCode = getBundledValidators().escrow;
    this.feeSinkAddress = input.feeSinkAddress;
    // Derive networkId from network string: 0 for testnet (preview/preprod), 1 for mainnet.
    this.networkId = input.network === "mainnet" ? 1 : 0;
  }

  private escrowCbor(): string {
    return applyParamsToScript(this.escrowCompiledCode, [addressToData(this.feeSinkAddress)], "JSON");
  }

  getScripts(): { escrowScript: string; escrowAddress: string } {
    const escrowScript = this.escrowCbor();
    return { escrowScript, escrowAddress: this.builder.scriptAddress({ code: escrowScript, version: LANGUAGE_VERSION }) };
  }

  // T1 - CREATE
  createEscrow = async (params: { initiator: Credential; beneficiary: Credential; deadlineMs: bigint; feeBps: bigint; journalRef: string; value: { lovelace?: bigint } & Record<string, bigint>; }): Promise<BuiltTx> => {
    const { utxos } = await this.builder.readPayer(this.wallet);
    const seed = utxos[0];
    if (!seed) throw new Error("No UTxOs found in wallet");

    return this.builder.build([
      spend.pubKey({ utxo: seed, label: "seed" }),
      output({
        address: this.getScripts().escrowAddress,
        value: params.value,
        datum: {
          type: "inline",
          data: [
            credentialToData(params.initiator),
            credentialToData(params.beneficiary),
            params.deadlineMs,
            params.feeBps,
            params.journalRef,
          ],
        },
        label: "escrow",
      }),
    ], { payer: this.wallet });
  }

  getEscrowUtxo = async (txHash: string): Promise<UTxO | undefined> => {
    const utxos = await this.provider.fetchUTxOs(txHash);
    return utxos.find((u) => u.output.plutusData !== undefined);
  }

  private readTerms(escrowUtxo: { output: { plutusData: string } }): {
    initiator: Credential; beneficiary: Credential; deadlineMs: bigint; feeBps: bigint; journalRef: string;
  } {
    const inline = deserializeDatum<List>(escrowUtxo.output.plutusData!).list;
    const parseCred = (c: unknown): Credential => {
      const m = c as { constructor: number; fields: unknown[] };
      return { kind: m.constructor === 1 ? "script" : "key", hash: (m.fields[0] as { bytes: string }).bytes };
    };
    return {
      initiator: parseCred(inline[0]), beneficiary: parseCred(inline[1]),
      deadlineMs: BigInt((inline[2] as Integer).int), feeBps: BigInt((inline[3] as Integer).int),
      journalRef: (inline[4] as { bytes: string }).bytes,
    };
  }

  // T2 - RELEASE
  releaseEscrow = async (escrowUtxo: { output: { plutusData: string; amount: { unit: string; quantity: string }[] } }): Promise<BuiltTx> => {
    const terms = this.readTerms(escrowUtxo);
    const escrowScript = this.escrowCbor();
    const totalLovelace = escrowUtxo.output.amount.filter((a) => a.unit === "lovelace").reduce((sum, a) => sum + BigInt(a.quantity), 0n);
    const fee = (totalLovelace * terms.feeBps) / 10000n;
    const net = totalLovelace - fee;

    return this.builder.build([
      spend.plutus({ utxo: escrowUtxo as any, script: { code: escrowScript, version: LANGUAGE_VERSION }, redeemer: { data: mConStr0([]) }, label: "escrow" }),
      output({ address: this.payoutAddress(terms.beneficiary), value: { lovelace: net }, label: "beneficiary" }),
      output({ address: this.feeSinkAddress, value: { lovelace: fee }, label: "feeSink" }),
    ], { payer: this.wallet });
  }

  // T3 - REFUND
  refundEscrow = async (escrowUtxo: { output: { plutusData: string; amount: { unit: string; quantity: string }[] } }): Promise<BuiltTx> => {
    const terms = this.readTerms(escrowUtxo);
    if (terms.deadlineMs <= 0n) throw new Error("Refund is disabled for this escrow (deadlineMs = 0)");

    return this.builder.build([
      spend.plutus({ utxo: escrowUtxo as any, script: { code: this.escrowCbor(), version: LANGUAGE_VERSION }, redeemer: { data: mConStr1([]) }, label: "escrow" }),
      output({ address: this.payoutAddress(terms.initiator), value: escrowUtxo.output.amount.map((a) => ({ unit: a.unit, quantity: a.quantity })), label: "initiator" }),
      validity({ from: Number(terms.deadlineMs) }),
    ], { payer: this.wallet });
  }

  // T4 - CANCEL
  cancelEscrow = async (escrowUtxo: { output: { plutusData: string; amount: { unit: string; quantity: string }[] } }): Promise<BuiltTx> => {
    const terms = this.readTerms(escrowUtxo);
    const escrowScript = this.escrowCbor();

    return this.builder.build([
      spend.plutus({ utxo: escrowUtxo as any, script: { code: this.escrowCbor(), version: LANGUAGE_VERSION }, redeemer: { data: mConStr2([]) }, label: "escrow" }),
      output({ address: this.payoutAddress(terms.initiator), value: escrowUtxo.output.amount.map((a) => ({ unit: a.unit, quantity: a.quantity })), label: "initiator" }),
    ], { payer: this.wallet });
  }

  private payoutAddress(cred: Credential): string {
    if (cred.kind === "key") return serializeAddressObj(pubKeyAddress(cred.hash), this.networkId);
    throw new Error("MVP: only key credentials are direct payout destinations. Script credentials compose as authorizers, not payees.");
  }
}

export { ADA } from "@contracts-library/meshjs";