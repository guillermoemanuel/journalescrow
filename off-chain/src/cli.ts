import {
  deserializeAddress,
  MeshWallet,
  pubKeyAddress,
  serializeAddressObj,
} from "@meshsdk/core";
import {
  type Credential,
  getBundledValidators,
  hasBundledBlueprint,
} from "./contract.js";
import { createEscrowContractFromEnv, loadEnv } from "./node.js";

function printStatus(): void {
  if (!hasBundledBlueprint()) {
    console.log("No blueprint bundled.");
    console.log(
      "Build the on-chain component first:  just -f ../on-chain/Justfile build",
    );
    return;
  }

  const { escrow } = getBundledValidators();
  console.log("Bundled on-chain blueprint:");
  console.log(`  escrow (spend): ${escrow.length} hex chars`);
  console.log("");

  const env = loadEnv();
  if (env.ok) {
    console.log("Environment ready.");
    console.log("Run a transaction:");
    console.log(
      "  npx tsx src/cli.ts create <journalRef> <lovelace> <beneficiary> <deadline>",
    );
    console.log("  npx tsx src/cli.ts release <createTxHash>");
    console.log("  npx tsx src/cli.ts refund <createTxHash>");
    console.log("  npx tsx src/cli.ts cancel <createTxHash>");
  } else {
    console.log("To submit transactions, set the following (see .env.example):");
    for (const key of env.missing) console.log(`  - ${key}`);
  }
}

function requireEnv() {
  if (!hasBundledBlueprint()) {
    throw new Error(
      "No blueprint bundled. Build on-chain first: " +
        "just -f ../on-chain/Justfile build",
    );
  }
  const env = loadEnv();
  if (!env.ok) {
    throw new Error(
      `Missing required configuration: ${env.missing.join(", ")}. ` +
        "See .env.example.",
    );
  }
  return env.env;
}

async function create(
  journalRef: string,
  lovelace: string,
  beneficiary: string,
  deadline: string,
): Promise<void> {
  const env = requireEnv();
  const { contract, wallet } = await createEscrowContractFromEnv({ env });

  // Derive initiator from wallet's payment key hash
  const changeAddr = await wallet.getChangeAddress();
  const { pubKeyHash } = deserializeAddress(changeAddr);
  const initiator: Credential = { kind: "key", hash: pubKeyHash };
  // Full payout address for the initiator (the wallet's own base address).
  const initiatorPayout = changeAddr;

  // Parse beneficiary (bech32 address or 56-char hex key hash)
  let benCredential: Credential;
  let beneficiaryPayout: string;
  if (beneficiary.startsWith("addr_test1") || beneficiary.startsWith("addr1")) {
    const { pubKeyHash: benHash, scriptHash } = deserializeAddress(beneficiary);
    benCredential = scriptHash
      ? { kind: "script", hash: scriptHash }
      : { kind: "key", hash: benHash };
    // Use the full address as given (stake included).
    beneficiaryPayout = beneficiary;
  } else if (/^[0-9a-f]{56}$/i.test(beneficiary)) {
    benCredential = { kind: "key", hash: beneficiary };
    // Only a key hash was provided: fall back to the payment-only form.
    beneficiaryPayout = serializeAddressObj(pubKeyAddress(beneficiary), 0);
  } else {
    throw new Error(
      "Invalid beneficiary: must be bech32 address or 56-char hex key hash",
    );
  }

  // Parse deadline: absolute ms timestamp or relative "+<seconds>"
  let deadlineMs: bigint;
  if (deadline.startsWith("+")) {
    const seconds = Number(deadline.slice(1));
    if (!Number.isFinite(seconds) || seconds < 0) {
      throw new Error(`Invalid relative deadline: ${deadline}`);
    }
    deadlineMs = BigInt(Date.now() + Math.round(seconds * 1000));
  } else {
    deadlineMs = BigInt(deadline);
  }

  const built = await contract.createEscrow({
    initiator,
    beneficiary: benCredential,
    initiatorPayout,
    beneficiaryPayout,
    deadlineMs,
    feeBps: 25n,
    journalRef,
    value: { lovelace: BigInt(lovelace) },
  });
  await built.sign({ partial: false });
  await built.submit();
  console.log(`Escrow created. tx: ${built.txHash}`);
}

async function release(createTxHash: string): Promise<void> {
  const env = requireEnv();
  const { contract } = await createEscrowContractFromEnv({ env });
  const escrowUtxo = await contract.getEscrowUtxo(createTxHash);
  if (!escrowUtxo) throw new Error(`No escrow UTxO found in tx ${createTxHash}`);
  const built = await contract.releaseEscrow(escrowUtxo);
  await built.sign({ partial: false });
  await built.submit();
  console.log(`Escrow released. tx: ${built.txHash}`);
}

async function refund(createTxHash: string): Promise<void> {
  const env = requireEnv();
  const { contract } = await createEscrowContractFromEnv({ env });
  const escrowUtxo = await contract.getEscrowUtxo(createTxHash);
  if (!escrowUtxo) throw new Error(`No escrow UTxO found in tx ${createTxHash}`);
  const built = await contract.refundEscrow(escrowUtxo);
  await built.sign({ partial: false });
  await built.submit();
  console.log(`Escrow refunded. tx: ${built.txHash}`);
}

async function cancel(createTxHash: string): Promise<void> {
  const env = requireEnv();
  const { contract, wallet, provider } = await createEscrowContractFromEnv({
    env,
  });
  const escrowUtxo = await contract.getEscrowUtxo(createTxHash);
  if (!escrowUtxo) throw new Error(`No escrow UTxO found in tx ${createTxHash}`);
  const built = await contract.cancelEscrow(escrowUtxo);

  const benMnemonicRaw = (process.env.BENEFICIARY_MNEMONIC ?? "").trim();
  if (!benMnemonicRaw) {
    throw new Error(
      "Cancel requires both initiator and beneficiary signatures. " +
        "Set BENEFICIARY_MNEMONIC in .env.local to co-sign via CLI.",
    );
  }
  const benWallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: benMnemonicRaw.split(/\s+/) },
  });
  await benWallet.init();

  await built.sign({ signers: [wallet, benWallet], partial: false });
  await built.submit();
  console.log(`Escrow cancelled. tx: ${built.txHash}`);
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);

  switch (command) {
    case undefined:
    case "status":
      printStatus();
      break;
    case "create":
      if (args.length < 4) {
        throw new Error(
          "usage: create <journalRef> <lovelace> <beneficiary> <deadline>",
        );
      }
      await create(args[0]!, args[1]!, args[2]!, args[3]!);
      break;
    case "release":
      if (args.length < 1) throw new Error("usage: release <createTxHash>");
      await release(args[0]!);
      break;
    case "refund":
      if (args.length < 1) throw new Error("usage: refund <createTxHash>");
      await refund(args[0]!);
      break;
    case "cancel":
      if (args.length < 1) throw new Error("usage: cancel <createTxHash>");
      await cancel(args[0]!);
      break;
    default:
      throw new Error(
        `Unknown command "${command}". Use: status | create | release | refund | cancel`,
      );
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
