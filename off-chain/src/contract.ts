import {
  applyParamsToScript,
  type Asset,
  BuiltTx,
  deserializeAddress,
  deserializeDatum,
  type IFetcher,
  type ISubmitter,
  mConStr0,
  mConStr1,
  mConStr2,
  type NetworkInput,
  output,
  type PartEntry,
  pubKeyAddress,
  scriptAddress,
  serializeAddressObj,
  spend,
  stringToHex,
  TxBuilder,
  type TxWallet,
  type UTxO,
  validity,
} from "@meshsdk/core";
import {
  addressToData,
  authorizationParts,
  type Credential,
  credentialToData,
  type ScriptAuthorizer,
} from "@contracts-library/meshjs";

import { bundledBlueprint } from "./blueprint.generated.js";

export const LANGUAGE_VERSION = "V3" as const;

// Min-ADA floor for the feeSink output when the computed fee is below the
// ledger's coins-per-utxo-byte minimum.
const MIN_FEE_SINK_LOVELACE = 1_200_000n;
const MIN_FEE_SINK_NATIVE_LOVELACE = 2_000_000n;
const MAX_JOURNAL_REF_BYTES = 32;
const MAX_FEE_BPS = 10_000n;

export type Blueprint = {
  validators: { title: string; compiledCode: string; [key: string]: unknown }[];
  [key: string]: unknown;
};

export type EscrowValidators = { escrow: string };
export type { Credential, ScriptAuthorizer };
export type EscrowTerms = {
  initiator: Credential;
  beneficiary: Credential;
  /** Full base address (stake included) where Refund/Cancel pays the initiator. */
  initiatorPayout: string;
  /** Full base address (stake included) where Release pays the beneficiary. */
  beneficiaryPayout: string;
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

export interface CreateEscrowParams {
  initiator: Credential;
  beneficiary: Credential;
  initiatorPayout: string;
  beneficiaryPayout: string;
  deadlineMs: bigint;
  feeBps: bigint;
  journalRef: string;
  value: EscrowValue;
}

export interface ReleaseEscrowOptions {
  authorizer?: ScriptAuthorizer;
}

export interface CancelEscrowOptions {
  initiatorAuthorizer?: ScriptAuthorizer;
  beneficiaryAuthorizer?: ScriptAuthorizer;
}

function findValidator(blueprint: Blueprint, suffix: string): string {
  const v = blueprint.validators.find(
    (x) => x.title === suffix || x.title.endsWith(`.${suffix}`),
  );
  if (!v) throw new Error(`Validator "${suffix}" not found in blueprint`);
  return v.compiledCode;
}

export function getEscrowValidators(blueprint: Blueprint): EscrowValidators {
  return { escrow: findValidator(blueprint, "escrow.spend") };
}

export { bundledBlueprint };
export function hasBundledBlueprint(): boolean {
  return bundledBlueprint !== null;
}
export function getBundledValidators(): EscrowValidators {
  if (bundledBlueprint === null) {
    throw new Error(
      "No blueprint bundled. Build on-chain first, then off-chain just build.",
    );
  }
  return getEscrowValidators(bundledBlueprint);
}

/** Build the Plutus Data representation of on-chain `Terms`. */
export function termsDatum(terms: EscrowTerms) {
  return mConStr0([
    credentialToData(terms.initiator),
    credentialToData(terms.beneficiary),
    addressToData(terms.initiatorPayout),
    addressToData(terms.beneficiaryPayout),
    terms.deadlineMs,
    terms.feeBps,
    stringToHex(terms.journalRef),
  ]);
}

function hexToUtf8(hex: string): string {
  if (hex.length === 0) return "";
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw new Error(`Invalid hex string in journalRef: "${hex}"`);
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return new TextDecoder().decode(bytes);
}

type PlutusDataNode = {
  constructor?: number | bigint;
  fields?: unknown[];
  bytes?: string;
  int?: number | bigint | string;
};

function parseCredential(node: unknown, fieldName: string): Credential {
  if (node === null || node === undefined || typeof node !== "object") {
    throw new Error(`${fieldName} is missing or invalid`);
  }
  const obj = node as PlutusDataNode;
  if (!Array.isArray(obj.fields) || obj.fields.length < 1) {
    throw new Error(`Cannot parse ${fieldName}: ${JSON.stringify(obj)}`);
  }
  const inner = obj.fields[0] as PlutusDataNode | undefined;
  if (!inner || typeof inner.bytes !== "string") {
    throw new Error(`Cannot parse ${fieldName} hash: ${JSON.stringify(obj)}`);
  }
  const constr = Number(obj.constructor);
  if (constr === 0) return { kind: "key", hash: inner.bytes };
  if (constr === 1) return { kind: "script", hash: inner.bytes };
  throw new Error(`Unknown ${fieldName} credential constructor: ${constr}`);
}

function parseIntField(node: unknown, fieldName: string): bigint {
  if (node === null || node === undefined || typeof node !== "object") {
    throw new Error(`${fieldName} is missing or invalid`);
  }
  const raw = (node as PlutusDataNode).int;
  if (raw === undefined) {
    throw new Error(`${fieldName} is not a Plutus integer`);
  }
  return BigInt(raw);
}

/** Reconstruct a bech32 address from its Aiken `Address` Plutus Data.
 *
 * Shape (mirrors `addressToData`): `Constr 0 [payment, stake]` where
 * `payment` is a `Credential` (`Constr 0 [hash]` key / `Constr 1 [hash]` script)
 * and `stake` is `Option<Referenced<Credential>>` — `Constr 1 []` for None, or
 * `Constr 0 [ Inline(cred) ]` where `Inline(cred)` is `Constr 0 [ cred ]`.
 * The network id is not part of the Plutus data, so it must be supplied.
 */
function dataToAddress(node: unknown, networkId: number): string {
  if (!node || typeof node !== "object") {
    throw new Error("Address datum is missing or invalid");
  }
  const obj = node as PlutusDataNode;
  if (
    Number(obj.constructor) !== 0 ||
    !Array.isArray(obj.fields) ||
    obj.fields.length !== 2
  ) {
    throw new Error(`Malformed address datum: ${JSON.stringify(obj)}`);
  }
  const [payNode, stakeNode] = obj.fields as [PlutusDataNode, PlutusDataNode];

  const payConstr = Number(payNode.constructor);
  const payHash = (payNode.fields?.[0] as PlutusDataNode | undefined)?.bytes;
  if (typeof payHash !== "string" || (payConstr !== 0 && payConstr !== 1)) {
    throw new Error(`Malformed payment credential: ${JSON.stringify(payNode)}`);
  }
  const payIsScript = payConstr === 1;

  let stakeHash: string | undefined;
  let stakeIsScript = false;
  if (Number(stakeNode.constructor) !== 1) {
    const inline = stakeNode.fields?.[0] as PlutusDataNode | undefined;
    const cred = inline?.fields?.[0] as PlutusDataNode | undefined;
    const credConstr = Number(cred?.constructor);
    const hash = (cred?.fields?.[0] as PlutusDataNode | undefined)?.bytes;
    if (typeof hash !== "string" || (credConstr !== 0 && credConstr !== 1)) {
      throw new Error(`Malformed stake credential: ${JSON.stringify(stakeNode)}`);
    }
    stakeHash = hash;
    stakeIsScript = credConstr === 1;
  }

  const addrObj = payIsScript
    ? scriptAddress(payHash, stakeHash, stakeIsScript)
    : pubKeyAddress(payHash, stakeHash, stakeIsScript);
  return serializeAddressObj(addrObj, networkId);
}

/** Decode an inline `Terms` datum CBOR hex string into typed `EscrowTerms`. */
export function parseEscrowTerms(plutusData: string, networkId = 0): EscrowTerms {
  const root = deserializeDatum(plutusData) as PlutusDataNode | null;
  if (
    !root ||
    Number(root.constructor) !== 0 ||
    !Array.isArray(root.fields) ||
    root.fields.length !== 7
  ) {
    const count = Array.isArray(root?.fields) ? root.fields.length : 0;
    throw new Error(
      `Malformed terms datum: expected Constr 0 with 7 fields, got Constr ${String(root?.constructor)} with ${count} fields`,
    );
  }

  const [initRaw, benRaw, initPayoutRaw, benPayoutRaw, deadlineRaw, feeRaw, refRaw] =
    root.fields;
  const refBytes = (refRaw as PlutusDataNode | undefined)?.bytes;
  if (typeof refBytes !== "string") {
    throw new Error("Malformed terms datum: journalRef is not a byte string");
  }

  return {
    initiator: parseCredential(initRaw, "initiator"),
    beneficiary: parseCredential(benRaw, "beneficiary"),
    initiatorPayout: dataToAddress(initPayoutRaw, networkId),
    beneficiaryPayout: dataToAddress(benPayoutRaw, networkId),
    deadlineMs: parseIntField(deadlineRaw, "deadlineMs"),
    feeBps: parseIntField(feeRaw, "feeBps"),
    journalRef: hexToUtf8(refBytes),
  };
}

/** The payout address must be valid and its payment credential must equal the
 * authorization credential, so Release/Refund/Cancel pay the party that signs
 * (not some unrelated address). */
function assertPayoutMatches(cred: Credential, payout: string, label: string): void {
  let parsed;
  try {
    parsed = deserializeAddress(payout);
  } catch {
    throw new Error(`${label} payout address is not a valid Cardano address: ${payout}`);
  }
  const payHash = parsed.scriptHash || parsed.pubKeyHash;
  if (!payHash) {
    throw new Error(`${label} payout address has no payment credential: ${payout}`);
  }
  if (payHash.toLowerCase() !== cred.hash.toLowerCase()) {
    throw new Error(
      `${label} payout address (${payout}) does not match its credential (${cred.hash})`,
    );
  }
}

function validateCreateParams(params: CreateEscrowParams): void {
  if (params.feeBps < 0n || params.feeBps > MAX_FEE_BPS) {
    throw new Error(`feeBps must be between 0 and ${MAX_FEE_BPS} (got ${params.feeBps})`);
  }
  if (params.deadlineMs < 0n) {
    throw new Error(`deadlineMs must be >= 0 (got ${params.deadlineMs})`);
  }
  const refByteLen = new TextEncoder().encode(params.journalRef).length;
  if (refByteLen > MAX_JOURNAL_REF_BYTES) {
    throw new Error(
      `journalRef exceeds ${MAX_JOURNAL_REF_BYTES} UTF-8 bytes (got ${refByteLen})`,
    );
  }
  if (
    params.initiator.kind === params.beneficiary.kind &&
    params.initiator.hash === params.beneficiary.hash
  ) {
    throw new Error("initiator and beneficiary credentials must be distinct");
  }
  assertPayoutMatches(params.initiator, params.initiatorPayout, "initiator");
  assertPayoutMatches(params.beneficiary, params.beneficiaryPayout, "beneficiary");
  if (params.value.lovelace === undefined || params.value.lovelace <= 0n) {
    throw new Error("Escrow value must include positive lovelace");
  }
}

export class EscrowContract {
  private readonly provider: IFetcher & ISubmitter;
  private readonly wallet: TxWallet;
  private readonly builder: TxBuilder;
  private readonly escrowCompiledCode: string;
  private readonly feeSinkAddress: string;
  private readonly networkId: number;

  constructor(input: EscrowContractInput) {
    if (!input.feeSinkAddress || !input.feeSinkAddress.trim()) {
      throw new Error("feeSinkAddress is required");
    }
    this.provider = input.provider;
    this.wallet = input.wallet;
    this.builder = new TxBuilder({
      network: input.network,
      provider: input.provider,
    });
    this.escrowCompiledCode = getBundledValidators().escrow;
    this.feeSinkAddress = input.feeSinkAddress.trim();
    // Validate address format eagerly so misconfiguration surfaces immediately.
    addressToData(this.feeSinkAddress);
    this.networkId = input.network === "mainnet" ? 1 : 0;
  }

  private escrowCbor(): string {
    // addressToData returns Mesh Data (mConStr0 objects), so the params type
    // must be "Mesh" — passing "JSON" makes the parser reject it.
    return applyParamsToScript(
      this.escrowCompiledCode,
      [addressToData(this.feeSinkAddress)],
      "Mesh",
    );
  }

  getScripts(): EscrowScripts {
    const escrowScript = this.escrowCbor();
    return {
      escrowScript,
      escrowAddress: this.builder.scriptAddress({
        code: escrowScript,
        version: LANGUAGE_VERSION,
      }),
    };
  }

  // T1 - CREATE
  createEscrow = async (params: CreateEscrowParams): Promise<BuiltTx> => {
    validateCreateParams(params);

    return this.builder.build(
      [
        output({
          address: this.getScripts().escrowAddress,
          value: params.value,
          datum: {
            type: "inline",
            data: termsDatum({
              initiator: params.initiator,
              beneficiary: params.beneficiary,
              initiatorPayout: params.initiatorPayout,
              beneficiaryPayout: params.beneficiaryPayout,
              deadlineMs: params.deadlineMs,
              feeBps: params.feeBps,
              journalRef: params.journalRef,
            }),
          },
          label: "escrow",
        }),
      ],
      { payer: this.wallet },
    );
  };

  getEscrowUtxo = async (txHash: string): Promise<UTxO | undefined> => {
    const utxos = await this.provider.fetchUTxOs(txHash);
    const { escrowAddress } = this.getScripts();
    return utxos.find(
      (u) =>
        u.output.address === escrowAddress && u.output.plutusData !== undefined,
    );
  };

  readTerms(escrowUtxo: UTxO): EscrowTerms {
    if (!escrowUtxo.output.plutusData) {
      throw new Error("Escrow UTxO does not contain an inline datum");
    }
    return parseEscrowTerms(escrowUtxo.output.plutusData, this.networkId);
  }

  // T2 - RELEASE
  releaseEscrow = async (
    escrowUtxo: UTxO,
    options?: ReleaseEscrowOptions,
  ): Promise<BuiltTx> => {
    const terms = this.readTerms(escrowUtxo);
    const escrowScript = this.escrowCbor();

    // Compute fee per-asset against escrow value only (matching on-chain scale_by).
    const escrowAmount = escrowUtxo.output.amount;
    const fee = this.scaleByPerAsset(escrowAmount, terms.feeBps);
    const net = this.subtractAssets(escrowAmount, fee);

    const parts: PartEntry[] = [
      spend.plutus({
        utxo: escrowUtxo,
        script: { code: escrowScript, version: LANGUAGE_VERSION },
        redeemer: { data: mConStr0([]) },
        label: "escrow",
      }),
      output({
        address: terms.beneficiaryPayout,
        value: toValue(net),
        label: "beneficiary",
      }),
      ...authorizationParts(terms.initiator, options?.authorizer),
    ];

    if (fee.length > 0) {
      const feeValue = toValue(fee);
      const hasNativeAssets = fee.some((a) => a.unit !== "lovelace");
      const minAda = hasNativeAssets
        ? MIN_FEE_SINK_NATIVE_LOVELACE
        : MIN_FEE_SINK_LOVELACE;
      if (feeValue.lovelace < minAda) feeValue.lovelace = minAda;
      parts.push(
        output({
          address: this.feeSinkAddress,
          value: feeValue,
          label: "feeSink",
        }),
      );
    }

    return this.builder.build(parts, { payer: this.wallet });
  };

  private scaleByPerAsset(amount: Asset[], bps: bigint): Asset[] {
    return amount
      .map((a) => ({
        unit: a.unit,
        quantity: String((BigInt(a.quantity) * bps) / MAX_FEE_BPS),
      }))
      .filter((a) => a.quantity !== "0");
  }

  private subtractAssets(a: Asset[], b: Asset[]): Asset[] {
    const mapB = new Map(b.map((x) => [x.unit, BigInt(x.quantity)]));
    return a
      .map((x) => {
        const sub = BigInt(x.quantity) - (mapB.get(x.unit) ?? 0n);
        return { unit: x.unit, quantity: String(sub) };
      })
      .filter((x) => x.quantity !== "0" && x.quantity !== "");
  }

  // T3 - REFUND
  refundEscrow = async (escrowUtxo: UTxO): Promise<BuiltTx> => {
    const terms = this.readTerms(escrowUtxo);
    if (terms.deadlineMs <= 0n) {
      throw new Error("Refund is disabled for this escrow (deadlineMs = 0)");
    }

    // Round up to the next slot start so the ledger's lower_bound is >= deadlineMs.
    const validFromMs = this.builder.timeAt(
      this.builder.slotAt(terms.deadlineMs, "up"),
    );

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: { code: this.escrowCbor(), version: LANGUAGE_VERSION },
          redeemer: { data: mConStr1([]) },
          label: "escrow",
        }),
        output({
          address: terms.initiatorPayout,
          value: toValue(escrowUtxo.output.amount),
          label: "initiator",
        }),
        validity({ from: validFromMs }),
      ],
      { payer: this.wallet },
    );
  };

  // T4 - CANCEL
  cancelEscrow = async (
    escrowUtxo: UTxO,
    options?: CancelEscrowOptions,
  ): Promise<BuiltTx> => {
    const terms = this.readTerms(escrowUtxo);

    return this.builder.build(
      [
        spend.plutus({
          utxo: escrowUtxo,
          script: { code: this.escrowCbor(), version: LANGUAGE_VERSION },
          redeemer: { data: mConStr2([]) },
          label: "escrow",
        }),
        output({
          address: terms.initiatorPayout,
          value: toValue(escrowUtxo.output.amount),
          label: "initiator",
        }),
        ...authorizationParts(terms.initiator, options?.initiatorAuthorizer),
        ...authorizationParts(terms.beneficiary, options?.beneficiaryAuthorizer),
      ],
      { payer: this.wallet },
    );
  };
}

// Convert a Blockfrost-style asset list into a Mesh `Value` object.
function toValue(amount: Asset[]): { lovelace: bigint } & Record<string, bigint> {
  const value: { lovelace: bigint } & Record<string, bigint> = { lovelace: 0n };
  for (const a of amount) {
    const qty = BigInt(a.quantity);
    if (a.unit === "lovelace") value.lovelace += qty;
    else value[a.unit] = (value[a.unit] ?? 0n) + qty;
  }
  return value;
}

import { ADA } from "@contracts-library/meshjs";
