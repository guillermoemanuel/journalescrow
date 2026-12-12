import Fastify from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import { escrowRoutes } from "./routes/escrows.js";
import { liveRoutes } from "./routes/live.js";
import { fileURLToPath } from "node:url";
import { loadEnv } from "@off-chain/node.js";
import { resolve } from "node:path";
import { existsSync } from "node:fs";

// Load the shared root .env (BLOCKFROST_API_KEY, LIVE_MODE, ...) — the BFF doesn't get it otherwise.
// This populates process.env so that liveEnabled() in live.ts works correctly.
const SRC_DIR = fileURLToPath(new URL(".", import.meta.url)); // backend/src
const ROOT = resolve(SRC_DIR, "../.."); // project root (journalescrow/)

const envFiles = [
  resolve(ROOT, ".env"),
  resolve(ROOT, "off-chain/.env.local"),
  resolve(ROOT, "off-chain/.env"),
].filter(existsSync);

console.log("[BFF] Loading env from:", envFiles);

loadEnv(envFiles);

console.log("[BFF] LIVE_MODE =", process.env.LIVE_MODE);
console.log("[BFF] CARDANO_NETWORK =", process.env.CARDANO_NETWORK);
console.log("[BFF] BLOCKFROST_API_KEY present =", !!process.env.BLOCKFROST_API_KEY);
console.log("[BFF] DEMETER_API_KEY present =", !!process.env.DEMETER_API_KEY);
console.log("[BFF] MNEMONIC present =", !!process.env.MNEMONIC);
console.log("[BFF] FEE_SINK_ADDRESS present =", !!process.env.FEE_SINK_ADDRESS);
console.log("[BFF] BENEFICIARY_MNEMONIC words =", (process.env.BENEFICIARY_MNEMONIC ?? "").trim().split(/\s+/).filter(Boolean).length);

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
  // Live (real Preprod txs with server-side test wallets) — off unless LIVE_MODE=true
  await app.register(liveRoutes, { prefix: "/api/live" });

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