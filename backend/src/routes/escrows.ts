import type { FastifyInstance } from "fastify";

const SCRIPT_ADDRESS =
  "addr_test1wzg7xdxuplvvtu68kcd5guyuxjswxt4s7xc059y8055w5kg9evxkd";
const API_BASE = "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0";

export async function escrowRoutes(app: FastifyInstance) {
  const getProjectId = () =>
    process.env.BLOCKFROST_API_KEY || "blockfrost1jpafye57utwfwytdsed";

  // GET /api/escrows - List all active escrows
  app.get("/escrows", async (request, reply) => {
    try {
      const response = await fetch(
        `${API_BASE}/addresses/${SCRIPT_ADDRESS}/utxos`,
        {
          headers: { project_id: getProjectId() },
        },
      );

      if (!response.ok) {
        reply.code(response.status);
        return { error: "Failed to fetch escrows" };
      }

      const utxos = (await response.json()) as any[];

      const escrows = utxos.map((utxo: any) => ({
        txHash: utxo.tx_hash,
        outputIndex: utxo.output_index,
        lovelace: utxo.amount.find((a: any) => a.unit === "lovelace")?.quantity || "0",
        datum: utxo.inline_datum || null,
        blockHeight: utxo.block_height,
        blockTime: utxo.block_time,
      }));

      return { escrows, count: escrows.length };
    } catch (err) {
      app.log.error(err);
      reply.code(500);
      return { error: "Internal server error" };
    }
  });

  // GET /api/escrows/:txHash - Get specific escrow
  app.get<{ Params: { txHash: string } }>("/escrows/:txHash", async (request, reply) => {
    const { txHash } = request.params;

    try {
      const response = await fetch(`${API_BASE}/txs/${txHash}/utxos`, {
        headers: { project_id: getProjectId() },
      });

      if (!response.ok) {
        reply.code(response.status);
        return { error: "Transaction not found" };
      }

      const data = (await response.json()) as any;

      // Find the output at the script address
      const escrowOutput = data.outputs.find(
        (o: any) => o.address === SCRIPT_ADDRESS,
      );

      if (!escrowOutput) {
        reply.code(404);
        return { error: "No escrow output found in this transaction" };
      }

      return {
        txHash,
        outputIndex: escrowOutput.output_index,
        lovelace:
          escrowOutput.amount.find((a: any) => a.unit === "lovelace")?.quantity ||
          "0",
        datum: escrowOutput.inline_datum || null,
      };
    } catch (err) {
      app.log.error(err);
      reply.code(500);
      return { error: "Internal server error" };
    }
  });

  // GET /api/journal - Get journal entries (simplified)
  app.get("/journal", async (request, reply) => {
    try {
      const response = await fetch(
        `${API_BASE}/addresses/${SCRIPT_ADDRESS}/transactions?order=desc&count=50`,
        {
          headers: { project_id: getProjectId() },
        },
      );

      if (!response.ok) {
        reply.code(response.status);
        return { error: "Failed to fetch journal" };
      }

      const transactions = (await response.json()) as any[];

      const journal = await Promise.all(
        transactions.map(async (tx: any) => {
          try {
            const txDetail = await fetch(`${API_BASE}/txs/${tx.tx_hash}`, {
              headers: { project_id: getProjectId() },
            });
            const detail = (await txDetail.json()) as any;

            return {
              txHash: tx.tx_hash,
              blockHeight: tx.block_height,
              blockTime: tx.block_time,
              fee: detail.fee,
              inputs: detail.inputs.length,
              outputs: detail.outputs.length,
            };
          } catch {
            return {
              txHash: tx.tx_hash,
              blockHeight: tx.block_height,
              blockTime: tx.block_time,
            };
          }
        }),
      );

      return { journal, count: journal.length };
    } catch (err) {
      app.log.error(err);
      reply.code(500);
      return { error: "Internal server error" };
    }
  });

  // POST /api/escrows/create - Build create escrow transaction
  app.post("/escrows/create", async (request, reply) => {
    const { initiator, beneficiary, amountAda, deadlineHours, feeBps, journalRef } = request.body as any;

    try {
      // Import off-chain contract dynamically
      const { EscrowContract } = await import("@off-chain/contract.js");
      const { BlockfrostProvider } = await import("@meshsdk/core");

      const provider = new BlockfrostProvider(getProjectId());
      const contract = new EscrowContract({
        provider,
        network: "preprod",
        wallet: { signTx: async (tx: string) => tx } as any, // Dummy wallet for building
        feeSinkAddress: "addr_test1qzttdu6d96klw8xvme7ctwuv0jg7xns0vm35ksv4l722aupyayzk39uascqj78hynwh3ax5w8ch5n9062k0vpnj3dlpsjt6afz",
      });

      // Convert addresses to credentials
      const { deserializeAddress } = await import("@meshsdk/core");
      const initiatorAddr = deserializeAddress(initiator);
      const beneficiaryAddr = deserializeAddress(beneficiary);

      const deadlineMs = BigInt(Date.now() + deadlineHours * 60 * 60 * 1000);

      const built = await contract.createEscrow({
        initiator: { kind: "key", hash: initiatorAddr.pubKeyHash },
        beneficiary: { kind: "key", hash: beneficiaryAddr.pubKeyHash },
        deadlineMs,
        feeBps: BigInt(feeBps),
        journalRef: journalRef || "journal-escrow",
        value: { lovelace: BigInt(amountAda) * 1_000_000n },
      });

      // Return the unsigned transaction hex
      return { tx: built };
    } catch (err: any) {
      app.log.error(err);
      reply.code(500);
      return { error: err.message || "Failed to build transaction" };
    }
  });

  // POST /api/escrows/release - Build release transaction
  app.post("/escrows/release", async (request, reply) => {
    const { txHash, outputIndex } = request.body as any;

    try {
      const { EscrowContract } = await import("@off-chain/contract.js");
      const { BlockfrostProvider } = await import("@meshsdk/core");

      const provider = new BlockfrostProvider(getProjectId());
      const contract = new EscrowContract({
        provider,
        network: "preprod",
        wallet: { signTx: async (tx: string) => tx } as any,
        feeSinkAddress: "addr_test1qzttdu6d96klw8xvme7ctwuv0jg7xns0vm35ksv4l722aupyayzk39uascqj78hynwh3ax5w8ch5n9062k0vpnj3dlpsjt6afz",
      });

      const escrowUtxo = await contract.getEscrowUtxo(txHash);
      if (!escrowUtxo) {
        reply.code(404);
        return { error: "Escrow not found" };
      }

      const built = await contract.releaseEscrow(escrowUtxo);
      return { tx: built };
    } catch (err: any) {
      app.log.error(err);
      reply.code(500);
      return { error: err.message || "Failed to build release transaction" };
    }
  });

  // POST /api/escrows/refund - Build refund transaction
  app.post("/escrows/refund", async (request, reply) => {
    const { txHash, outputIndex } = request.body as any;

    try {
      const { EscrowContract } = await import("@off-chain/contract.js");
      const { BlockfrostProvider } = await import("@meshsdk/core");

      const provider = new BlockfrostProvider(getProjectId());
      const contract = new EscrowContract({
        provider,
        network: "preprod",
        wallet: { signTx: async (tx: string) => tx } as any,
        feeSinkAddress: "addr_test1qzttdu6d96klw8xvme7ctwuv0jg7xns0vm35ksv4l722aupyayzk39uascqj78hynwh3ax5w8ch5n9062k0vpnj3dlpsjt6afz",
      });

      const escrowUtxo = await contract.getEscrowUtxo(txHash);
      if (!escrowUtxo) {
        reply.code(404);
        return { error: "Escrow not found" };
      }

      const built = await contract.refundEscrow(escrowUtxo);
      return { tx: built };
    } catch (err: any) {
      app.log.error(err);
      reply.code(500);
      return { error: err.message || "Failed to build refund transaction" };
    }
  });

  // POST /api/escrows/cancel - Build cancel transaction
  app.post("/escrows/cancel", async (request, reply) => {
    const { txHash, outputIndex } = request.body as any;

    try {
      const { EscrowContract } = await import("@off-chain/contract.js");
      const { BlockfrostProvider } = await import("@meshsdk/core");

      const provider = new BlockfrostProvider(getProjectId());
      const contract = new EscrowContract({
        provider,
        network: "preprod",
        wallet: { signTx: async (tx: string) => tx } as any,
        feeSinkAddress: "addr_test1qzttdu6d96klw8xvme7ctwuv0jg7xns0vm35ksv4l722aupyayzk39uascqj78hynwh3ax5w8ch5n9062k0vpnj3dlpsjt6afz",
      });

      const escrowUtxo = await contract.getEscrowUtxo(txHash);
      if (!escrowUtxo) {
        reply.code(404);
        return { error: "Escrow not found" };
      }

      const built = await contract.cancelEscrow(escrowUtxo);
      return { tx: built };
    } catch (err: any) {
      app.log.error(err);
      reply.code(500);
      return { error: err.message || "Failed to build cancel transaction" };
    }
  });

  // GET /api/stats - Protocol statistics
  app.get("/stats", async (request, reply) => {
    try {
      const response = await fetch(
        `${API_BASE}/addresses/${SCRIPT_ADDRESS}/transactions`,
        {
          headers: { project_id: getProjectId() },
        },
      );

      const transactions = (await response.json()) as any[];

      return {
        totalTransactions: transactions.length,
        scriptAddress: SCRIPT_ADDRESS,
        network: "preprod",
      };
    } catch (err) {
      app.log.error(err);
      reply.code(500);
      return { error: "Internal server error" };
    }
  });
}