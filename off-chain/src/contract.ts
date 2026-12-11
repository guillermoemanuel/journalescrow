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
  stringToHex,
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
    // addressToData returns Mesh Data (mConStr0 objects), so the params type
    // must be "Mesh" — passing "JSON" makes the parser reject it.
    return applyParamsToScript(this.escrowCompiledCode, [addressToData(this.feeSinkAddress)], "Mesh");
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
          data: mConStr0([
            credentialToData(params.initiator),
            credentialToData(params.beneficiary),
            params.deadlineMs,
            params.feeBps,
            stringToHex(params.journalRef),
          ]),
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
    // inline is Constr 0 [Terms] → fields[0] is the Terms record (Constr 0 [5 fields])
    const termsConstr = inline[0] as { constructor: 0; fields: unknown[] };
    const termsList = termsConstr.fields as unknown[];
    const parseCred = (c: unknown): Credential => {
      const m = c as { constructor: number; fields: unknown[] };
      return { kind: m.constructor === 1 ? "script" : "key", hash: (m.fields[0] as { bytes: string }).bytes };
    };
    return {
      initiator: parseCred(termsList[0]), beneficiary: parseCred(termsList[1]),
      deadlineMs: BigInt((termsList[2] as Integer).int), feeBps: BigInt((termsList[3] as Integer).int),
      journalRef: (termsList[4] as { bytes: string }).bytes,
    };
  }

  // T2 - RELEASE
  releaseEscrow = async (escrowUtxo: { output: { plutusData: string; amount: { unit: string; quantity: string }[] } }): Promise<BuiltTx> => {
    const terms = this.readTerms(escrowUtxo);
    const escrowScript = this.escrowCbor();
    
    // Compute fee per-asset against escrow value only (matching on-chain scale_by)
    const escrowAmount = escrowUtxo.output.amount;
    const fee = this.scaleByPerAsset(escrowAmount, terms.feeBps);
    const net = this.subtractAssets(escrowAmount, fee);
    
    return this.builder.build([
      spend.plutus({ utxo: escrowUtxo as any, script: { code: escrowScript, version: LANGUAGE_VERSION }, redeemer: { data: mConStr0([]) }, label: "escrow" }),
      output({ address: this.payoutAddress(terms.beneficiary), value: net, label: "beneficiary" }),
      output({ address: this.feeSinkAddress, value: fee, label: "feeSink" }),
    ], { payer: this.wallet });
  }

  private scaleByPerAsset(amount: { unit: string; quantity: string }[], bps: bigint): { unit: string; quantity: string }[] {
    return amount.map(a => ({
      unit: a.unit,
      quantity: String((BigInt(a.quantity) * bps) / 10000n)
    })).filter(a => a.quantity !== "0");
  }

  private subtractAssets(a: { unit: string; quantity: string }[], b: { unit: string; quantity: string }[]): { unit: string; quantity: string }[] {
    const mapB = new Map(b.map(x => [x.unit, BigInt(x.quantity)]));
    return a.map(x => {
      const sub = BigInt(x.quantity) - (mapB.get(x.unit) ?? 0n);
      return { unit: x.unit, quantity: String(sub) };
    }).filter(x => x.quantity !== "0" && x.quantity !== "");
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