import { getBundledValidators, hasBundledBlueprint, EscrowContract } from "./contract.js";
import { createEscrowContractFromEnv, loadEnv, topupOnDevnet } from "./node.js";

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
    console.log("  npx tsx src/cli.ts create <tokenName> <lovelace>");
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

async function create(tokenName: string, lovelace: string): Promise<void> {
  const env = requireEnv();
  const { contract, wallet, provider } = await createEscrowContractFromEnv({ env });

  const address = await wallet.getChangeAddress();
  const topped = await topupOnDevnet(provider, address, "10000");
  if (topped) console.log(`Funded ${address.slice(0, 20)}… from the devnet faucet.`);

  const built = await contract.createEscrow({
    initiator: { kind: "key", hash: (await wallet.getRewardAddresses())[0]?.slice(0, 56) ?? "" }, // placeholder - would need proper key hash extraction
    beneficiary: { kind: "key", hash: "RECIPIENT_KEY_HASH" }, // would be passed as arg
    deadlineMs: 1700000000000n,
    feeBps: 25n,
    journalRef: "demo",
    value: { lovelace: BigInt(lovelace) },
  });
  await built.sign();
  await built.submit();
  console.log(`Escrow created. tx: ${built.txHash}`);
}

async function release(createTxHash: string): Promise<void> {
  const env = requireEnv();
  const { contract } = await createEscrowContractFromEnv({ env });
  const escrowUtxo = await contract.getEscrowUtxo(createTxHash);
  if (!escrowUtxo) throw new Error(`No escrow UTxO found in tx ${createTxHash}`);
  const built = await contract.releaseEscrow(escrowUtxo as any);
  await built.sign();
  await built.submit();
  console.log(`Escrow released. tx: ${built.txHash}`);
}

async function refund(createTxHash: string): Promise<void> {
  const env = requireEnv();
  const { contract } = await createEscrowContractFromEnv({ env });
  const escrowUtxo = await contract.getEscrowUtxo(createTxHash);
  if (!escrowUtxo) throw new Error(`No escrow UTxO found in tx ${createTxHash}`);
  const built = await contract.refundEscrow(escrowUtxo as any);
  await built.sign();
  await built.submit();
  console.log(`Escrow refunded. tx: ${built.txHash}`);
}

async function cancel(createTxHash: string): Promise<void> {
  const env = requireEnv();
  const { contract } = await createEscrowContractFromEnv({ env });
  const escrowUtxo = await contract.getEscrowUtxo(createTxHash);
  if (!escrowUtxo) throw new Error(`No escrow UTxO found in tx ${createTxHash}`);
  const built = await contract.cancelEscrow(escrowUtxo as any);
  await built.sign();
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
      if (args.length < 2) throw new Error("usage: create <tokenName> <lovelace>");
      await create(args[0]!, args[1]!);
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
      throw new Error(`Unknown command "${command}". Use: status | create | release | refund | cancel`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});