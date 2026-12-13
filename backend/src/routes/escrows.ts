import type { FastifyInstance } from "fastify";
import { Address, addVKeyWitnessSetToTransaction, deserializeTx } from "@meshsdk/core-cst";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_ADDRESS =
  "addr_test1wq6hs5fehvhpdy3xpykc79p427rlhlgw2pc6x70lp5f86rqt7t8qw";
const API_BASE = "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0";

const FEE_SINK_ADDRESS =
  "addr_test1qzttdu6d96klw8xvme7ctwuv0jg7xns0vm35ksv4l722aupyayzk39uascqj78hynwh3ax5w8ch5n9062k0vpnj3dlpsjt6afz";

/**
 * CIP-30 wallets (getUsedAddresses / getChangeAddress) return addresses as raw
 * hex CBOR, while Mesh's `deserializeAddress` only accepts bech32. This accepts
 * either form and always returns bech32 (addr_test1... / addr1...).
 */
function toBech32(address: string): string {
  const addr = (address ?? "").trim();
  if (!addr) throw new Error("address is required");
  if (/^[0-9a-fA-F]+$/.test(addr)) {
    const parsed = Address.fromString(addr);
    if (!parsed) throw new Error("not a valid Cardano address (hex)");
    return parsed.toBech32();
  }
  return addr;
}

/**
 * Run an async mapper over a list with a bounded number of in-flight
 * requests — the journal fans out one Blockfrost call per transaction and
 * hammering the indexer with 50 parallel requests gets rate-limited.
 */
async function mapPool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * The backend never holds keys: it only builds the unsigned tx. The "wallet"
 * is just the payer's address; Mesh reads its UTxOs through the provider and
 * sends the change back to it. The browser wallet signs and submits.
 */
function payerFor(address: string, utxos?: string[]) {
  return {
    getChangeAddress: async () => address,
    getNetworkId: async () => 0, // preprod
    // CBOR hex UTxOs straight from the browser wallet (CIP-30 getUtxos). When
    // present, Mesh uses them instead of asking Blockfrost for the address.
    ...(utxos && utxos.length > 0 ? { getUtxos: async () => utxos } : {}),
  } as any;
}

/**
 * Mesh derives the Blockfrost host from the first 7 chars of the key
 * ("preprod…" → cardano-preprod.blockfrost.io). A Demeter key ("blockfrost1…")
 * doesn't follow that pattern, so for those we point Mesh at the Demeter URL
 * and attach the key as the `project_id` header ourselves.
 */
async function makeProvider() {
  const { BlockfrostProvider } = await import("@meshsdk/core");
  const key = process.env.BLOCKFROST_API_KEY || "blockfrost1jpafye57utwfwytdsed";
  if (/^(preprod|preview|mainnet)/.test(key)) return new BlockfrostProvider(key);
  const provider = new BlockfrostProvider(API_BASE) as any;
  provider._axiosInstance.defaults.headers.common["project_id"] = key;
  provider._network = "preprod";
  return provider as InstanceType<typeof BlockfrostProvider>;
}

async function makeContract(payerAddress: string, utxos?: string[]) {
  const { EscrowContract } = await import("@off-chain/contract.js");
  const provider = await makeProvider();
  return new EscrowContract({
    provider,
    network: "preprod",
    wallet: payerFor(payerAddress, utxos),
    feeSinkAddress: FEE_SINK_ADDRESS,
  });
}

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

      // Decode the inline datum so the UI can match the connected wallet against
      // the initiator / beneficiary key hashes (role detection).
      const { parseEscrowTerms } = await import("@off-chain/contract.js");
      const escrows = utxos.map((utxo: any) => {
        let terms: ReturnType<typeof parseEscrowTerms> | null = null;
        try {
          if (utxo.inline_datum) terms = parseEscrowTerms(utxo.inline_datum);
        } catch {
          /* not an escrow datum we can decode */
        }
        return {
          txHash: utxo.tx_hash,
          outputIndex: utxo.output_index,
          lovelace: utxo.amount.find((a: any) => a.unit === "lovelace")?.quantity || "0",
          datum: utxo.inline_datum || null,
          blockHeight: utxo.block_height,
          blockTime: utxo.block_time,
          initiatorHash: terms?.initiator.hash ?? null,
          beneficiaryHash: terms?.beneficiary.hash ?? null,
          initiatorPayout: terms?.initiatorPayout ?? null,
          beneficiaryPayout: terms?.beneficiaryPayout ?? null,
          deadlineMs: terms ? Number(terms.deadlineMs) : null,
          feeBps: terms ? Number(terms.feeBps) : null,
          journalRef: terms?.journalRef ?? null,
        };
      });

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

  // ── Journal: the full escrow history, decoded ──────────────────────────────
  // Every transaction that touches the script address, classified as a create
  // or as one of the three spends. Spends are identified by the redeemer's
  // Plutus Data hash: the on-chain `Action` enum carries no payload, so each
  // constructor encodes to a constant (Release d87980 / Refund d87a80 /
  // Cancel d87b80) and hashes to a fixed blake2b-256 — verified against known
  // live txs. If that lookup ever fails we fall back to counting vkey
  // witnesses (a cancel always carries both signatures), and finally to a
  // generic "unwound" label rather than guessing.
  type JournalAction = "created" | "released" | "refunded" | "cancelled" | "unwound";

  const REDEEMER_ACTIONS: Record<string, "released" | "refunded" | "cancelled"> = {
    "923918e403bf43c34b4ef6b48eb2ee04babed17320d8d1b9ff9ad086e86f44ec": "released",
    "8392f0c940435c06888f9bdb8c74a95dc69f156367d6a089cf008ae05caae01e": "refunded",
    "ff5f5c41a5884f08c6e2055d2c44d4b2548b5fc30b47efaa7d337219190886c5": "cancelled",
  };
  const SCRIPT_HASH = "35785139bb2e169226092d8f14355787fbfd0e5071a379ff0d127d0c";

  const bfHeaders = () => ({ project_id: getProjectId() });

  async function classifySpend(txHash: string): Promise<JournalAction> {
    try {
      const res = await fetch(`${API_BASE}/txs/${txHash}/redeemers`, { headers: bfHeaders() });
      if (res.ok) {
        const redeemers = (await res.json()) as any[];
        const spend = redeemers.find((r) => r.purpose === "spend" && r.script_hash === SCRIPT_HASH);
        const action = spend && REDEEMER_ACTIONS[spend.redeemer_data_hash];
        if (action) return action;
      }
    } catch {
      /* fall through to the witness-count heuristic */
    }
    try {
      const res = await fetch(`${API_BASE}/txs/${txHash}/cbor`, { headers: bfHeaders() });
      if (res.ok) {
        const { cbor } = (await res.json()) as { cbor?: string };
        if (cbor) {
          const tx: any = deserializeTx(cbor);
          const signatures = tx.witnessSet().toCore().signatures;
          if (signatures && signatures.size >= 2) return "cancelled";
        }
      }
    } catch {
      /* fall through to the generic label */
    }
    return "unwound";
  }

  // GET /api/journal - Full escrow history (create / release / refund / cancel)
  app.get("/journal", async (request, reply) => {
    try {
      const listRes = await fetch(
        `${API_BASE}/addresses/${SCRIPT_ADDRESS}/transactions?order=desc&count=50`,
        { headers: bfHeaders() },
      );
      if (!listRes.ok) {
        reply.code(listRes.status);
        return { error: "Failed to fetch journal" };
      }
      const transactions = (await listRes.json()) as Array<{
        tx_hash: string;
        block_height: number;
        block_time: number;
      }>;

      const { parseEscrowTerms } = await import("@off-chain/contract.js");
      const lovelaceOf = (amount: any[] | undefined) =>
        amount?.find((a: any) => a.unit === "lovelace")?.quantity || "0";

      const events = await mapPool(transactions, 6, async (tx) => {
        try {
          const res = await fetch(`${API_BASE}/txs/${tx.tx_hash}/utxos`, { headers: bfHeaders() });
          if (!res.ok) return null;
          const detail = (await res.json()) as any;

          // The datum rides on both sides: on the script output when the tx
          // creates an escrow, on the consumed script input when it spends one
          // — so no extra per-UTxO fetch is needed.
          const toScript = (detail.outputs ?? []).filter((o: any) => o.address === SCRIPT_ADDRESS);
          const fromScript = (detail.inputs ?? []).filter((i: any) => i.address === SCRIPT_ADDRESS);
          if (toScript.length === 0 && fromScript.length === 0) return null;

          const isCreate = toScript.length > 0;
          const touched = isCreate ? toScript : fromScript;
          const lovelace = touched
            .reduce((acc: bigint, u: any) => acc + BigInt(lovelaceOf(u.amount)), 0n)
            .toString();
          const type: JournalAction = isCreate ? "created" : await classifySpend(tx.tx_hash);

          let terms: ReturnType<typeof parseEscrowTerms> | null = null;
          try {
            const datum = touched.find((u: any) => u.inline_datum)?.inline_datum;
            if (datum) terms = parseEscrowTerms(datum);
          } catch {
            /* datum we can't decode — still show the event */
          }

          return {
            type,
            txHash: tx.tx_hash,
            blockHeight: tx.block_height ?? null,
            blockTime: tx.block_time ?? null,
            lovelace,
            journalRef: terms?.journalRef ?? null,
            initiatorHash: terms?.initiator.hash ?? null,
            beneficiaryHash: terms?.beneficiary.hash ?? null,
            initiatorPayout: terms?.initiatorPayout ?? null,
            beneficiaryPayout: terms?.beneficiaryPayout ?? null,
            deadlineMs: terms ? Number(terms.deadlineMs) : null,
            feeBps: terms ? Number(terms.feeBps) : null,
          };
        } catch {
          return null;
        }
      });

      const journal = events.filter((e) => e !== null);
      return { journal, count: journal.length };
    } catch (err) {
      app.log.error(err);
      reply.code(500);
      return { error: "Internal server error" };
    }
  });

  // POST /api/escrows/create - Build the (unsigned) create-escrow transaction
  app.post("/escrows/create", async (request, reply) => {
    const { initiator, beneficiary, amountAda, deadlineHours, feeBps, journalRef, changeAddress, utxos } =
      (request.body ?? {}) as any;

    // Accept hex (CIP-30) or bech32 and normalise to bech32.
    let initiatorBech32: string;
    let beneficiaryBech32: string;
    try {
      initiatorBech32 = toBech32(initiator);
    } catch (e: any) {
      reply.code(400);
      return { error: `Invalid initiator address: ${e.message}` };
    }
    try {
      beneficiaryBech32 = toBech32(beneficiary);
    } catch (e: any) {
      reply.code(400);
      return { error: `Invalid beneficiary address: ${e.message}` };
    }

    try {
      const { deserializeAddress } = await import("@meshsdk/core");

      let initiatorAddr;
      let beneficiaryAddr;
      try {
        initiatorAddr = deserializeAddress(initiatorBech32);
      } catch (e: any) {
        reply.code(400);
        return { error: `Invalid initiator address: ${e.message}` };
      }
      try {
        beneficiaryAddr = deserializeAddress(beneficiaryBech32);
      } catch (e: any) {
        reply.code(400);
        return { error: `Invalid beneficiary address: ${e.message}` };
      }

      if (!initiatorAddr.pubKeyHash) {
        reply.code(400);
        return { error: "Initiator address must be a payment key address (addr_...), not a script or stake address" };
      }
      if (!beneficiaryAddr.pubKeyHash) {
        reply.code(400);
        return { error: "Beneficiary address must be a payment key address (addr_...), not a script or stake address" };
      }

      const ada = Number(amountAda);
      const hours = Number(deadlineHours);
      if (!Number.isInteger(ada) || ada <= 0) {
        reply.code(400);
        return { error: "amountAda must be a positive integer" };
      }
      if (!Number.isFinite(hours) || hours <= 0) {
        reply.code(400);
        return { error: "deadlineHours must be a positive number" };
      }

      const payer = changeAddress ? toBech32(changeAddress) : initiatorBech32;
      const contract = await makeContract(payer, Array.isArray(utxos) ? utxos : undefined);
      const deadlineMs = BigInt(Math.floor(Date.now() + hours * 60 * 60 * 1000));

      const built = await contract.createEscrow({
        initiator: { kind: "key", hash: initiatorAddr.pubKeyHash },
        beneficiary: { kind: "key", hash: beneficiaryAddr.pubKeyHash },
        // Full (base) addresses: Release/Refund/Cancel pay these, so funds land
        // in the wallet the user actually sees instead of a derived
        // payment-only address.
        initiatorPayout: initiatorBech32,
        beneficiaryPayout: beneficiaryBech32,
        deadlineMs,
        feeBps: BigInt(feeBps ?? 0),
        journalRef: journalRef || "journal-escrow",
        value: { lovelace: BigInt(ada) * 1_000_000n },
      });

      // `built` is a BuiltTx object; the wallet needs the CBOR hex string.
      return { tx: built.tx };
    } catch (err: any) {
      app.log.error(err);
      reply.code(500);
      return { error: err.message || "Failed to build transaction" };
    }
  });

  // Shared handler for release / refund / cancel: all spend the escrow UTxO and
  // are paid for (fees, collateral, change) by the connected wallet.
  const registerSpendRoute = (
    action: "release" | "refund" | "cancel",
    build: (contract: any, utxo: any) => Promise<{ tx: string }>,
  ) => {
    app.post(`/escrows/${action}`, async (request, reply) => {
      const { txHash, address, utxos } = (request.body ?? {}) as any;

      let payer: string;
      try {
        payer = toBech32(address);
      } catch (e: any) {
        reply.code(400);
        return { error: `Invalid wallet address: ${e.message}` };
      }

      try {
        const contract = await makeContract(payer, Array.isArray(utxos) ? utxos : undefined);
        const escrowUtxo = await contract.getEscrowUtxo(txHash);
        if (!escrowUtxo) {
          reply.code(404);
          return { error: "Escrow not found" };
        }
        const built = await build(contract, escrowUtxo);
        return { tx: built.tx };
      } catch (err: any) {
        app.log.error(err);
        reply.code(500);
        return { error: err.message || `Failed to build ${action} transaction` };
      }
    });
  };

  registerSpendRoute("release", (c, u) => c.releaseEscrow(u));
  registerSpendRoute("refund", (c, u) => c.refundEscrow(u));
  registerSpendRoute("cancel", (c, u) => c.cancelEscrow(u));

  // ── Two-party cancel (co-signature hand-off) ────────────────────────────────
  // Party A builds + partially signs the cancel tx and parks it here; party B
  // later fetches it, adds its own signature and submits. Persisted to disk so
  // a backend restart doesn't drop a request the other party hasn't approved
  // yet; entries expire after 24 h (they can be re-requested).
  type PendingCancel = {
    txHash: string;
    tx: string;
    witnessSet: string;
    requestedByHash: string;
    createdAt: number;
  };

  const HERE = dirname(fileURLToPath(import.meta.url));
  const PENDING_CANCEL_FILE = resolve(HERE, "../../data/escrows-pending-cancel.json");
  const PENDING_TTL_MS = 24 * 60 * 60 * 1000; // requests older than 24 h are stale

  function loadPendingCancels(): Map<string, PendingCancel> {
    const map = new Map<string, PendingCancel>();
    try {
      if (existsSync(PENDING_CANCEL_FILE)) {
        const raw: unknown = JSON.parse(readFileSync(PENDING_CANCEL_FILE, "utf8"));
        if (Array.isArray(raw)) {
          const cutoff = Date.now() - PENDING_TTL_MS;
          for (const e of raw as PendingCancel[]) {
            if (
              e &&
              typeof e.txHash === "string" &&
              typeof e.tx === "string" &&
              typeof e.witnessSet === "string" &&
              typeof e.requestedByHash === "string" &&
              typeof e.createdAt === "number" &&
              e.createdAt >= cutoff
            ) {
              map.set(e.txHash, e);
            }
          }
        }
      }
    } catch {
      /* corrupt file: start over */
    }
    return map;
  }
  const pendingCancels = loadPendingCancels();

  function persistPendingCancels() {
    try {
      mkdirSync(dirname(PENDING_CANCEL_FILE), { recursive: true });
      writeFileSync(PENDING_CANCEL_FILE, JSON.stringify([...pendingCancels.values()], null, 2));
    } catch {
      /* pending set stays in memory */
    }
  }

  // Drop entries older than the TTL while running too (avoid zombie requests).
  const prunePendingCancels = () => {
    const cutoff = Date.now() - PENDING_TTL_MS;
    let dropped = false;
    for (const [k, v] of pendingCancels) {
      if (v.createdAt < cutoff) {
        pendingCancels.delete(k);
        dropped = true;
      }
    }
    if (dropped) persistPendingCancels();
  };

  const HEX = /^[0-9a-fA-F]+$/;

  app.get("/escrows/cancel/pending", async (request) => {
    prunePendingCancels();
    const { txHash } = (request.query ?? {}) as any;
    if (txHash) return { pending: pendingCancels.get(String(txHash)) ?? null };
    return { pending: [...pendingCancels.values()] };
  });

  app.post("/escrows/cancel/pending", async (request, reply) => {
    const { txHash, tx, witnessSet, requestedByHash } = (request.body ?? {}) as any;
    if (
      ![txHash, tx, witnessSet, requestedByHash].every((v) => typeof v === "string" && HEX.test(v))
    ) {
      reply.code(400);
      return { error: "txHash, tx, witnessSet and requestedByHash (hex strings) are required" };
    }
    const entry: PendingCancel = { txHash, tx, witnessSet, requestedByHash, createdAt: Date.now() };
    pendingCancels.set(txHash, entry);
    persistPendingCancels();
    return { pending: entry };
  });

  app.delete<{ Params: { txHash: string } }>("/escrows/cancel/pending/:txHash", async (request) => {
    pendingCancels.delete(request.params.txHash);
    persistPendingCancels();
    return { ok: true };
  });

  // POST /api/tx/assemble - CIP-30 signTx returns only the witness set; merge it
  // into the unsigned tx so the wallet can submit a complete transaction.
  app.post("/tx/assemble", async (request, reply) => {
    const { tx, witnessSet } = (request.body ?? {}) as any;
    if (typeof tx !== "string" || typeof witnessSet !== "string") {
      reply.code(400);
      return { error: "tx and witnessSet (CBOR hex strings) are required" };
    }
    try {
      return { tx: addVKeyWitnessSetToTransaction(tx, witnessSet) };
    } catch (err: any) {
      reply.code(400);
      return { error: err.message || "Failed to assemble transaction" };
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