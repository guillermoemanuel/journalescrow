import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import { escrowRoutes } from "./routes/escrows.js";

const PORT = parseInt(process.env.PORT || "3001");
const HOST = process.env.HOST || "0.0.0.0";

async function main() {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL || "info",
    },
  });

  await app.register(cors, {
    origin: process.env.CORS_ORIGIN || "http://localhost:5173",
    credentials: true,
  });

  await app.register(websocket);

  // Health check
  app.get("/health", async () => ({
    status: "ok",
    service: "journalescrow-bff",
    timestamp: new Date().toISOString(),
  }));

  // API routes
  await app.register(escrowRoutes, { prefix: "/api" });

  // WebSocket journal endpoint
  app.get("/journal", { websocket: true }, (socket, req) => {
    app.log.info("Journal client connected");

    const interval = setInterval(async () => {
      try {
        const escrows = await fetchEscrowStates();
        socket.send(JSON.stringify({ type: "escrows", data: escrows }));
      } catch (err) {
        app.log.error({ err }, "Failed to fetch escrows for journal");
      }
    }, 10_000);

    socket.on("close", () => {
      app.log.info("Journal client disconnected");
      clearInterval(interval);
    });
  });

  try {
    await app.listen({ port: PORT, host: HOST });
    app.log.info(`BFF running on http://${HOST}:${PORT}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

// Fetch escrow states from Blockfrost
async function fetchEscrowStates() {
  const SCRIPT_ADDRESS =
    "addr_test1wzg7xdxuplvvtu68kcd5guyuxjswxt4s7xc059y8055w5kg9evxkd";
  const API_BASE = "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0";
  const PROJECT_ID = process.env.BLOCKFROST_API_KEY || "blockfrost1jpafye57utwfwytdsed";

  try {
    const response = await fetch(
      `${API_BASE}/addresses/${SCRIPT_ADDRESS}/utxos`,
      {
        headers: { project_id: PROJECT_ID },
      },
    );

    if (!response.ok) {
      throw new Error(`Blockfrost error: ${response.status}`);
    }

    const utxos = (await response.json()) as any[];

    return utxos.map((utxo: any) => ({
      txHash: utxo.tx_hash,
      outputIndex: utxo.output_index,
      amount: utxo.amount,
      datum: utxo.inline_datum,
      blockHeight: utxo.block_height,
      blockTime: utxo.block_time,
    }));
  } catch (err) {
    console.error("Failed to fetch escrows:", err);
    return [];
  }
}

main().catch((err) => {
  console.error("Failed to start BFF:", err);
  process.exit(1);
});