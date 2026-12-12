import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * LIVE mode (two sessions: Initiator and Beneficiary).
 *
 * Real transactions on Preprod, built and signed by the BFF with the test
 * wallets from off-chain/.env.local (MNEMONIC = initiator, BENEFICIARY_MNEMONIC
 * = beneficiary), exactly like `off-chain/src/cli.ts` does. Meant for a local
 * demo only: sessions are NOT authenticated, so never expose this publicly and
 * only use throw-away test wallets. Disabled unless LIVE_MODE=true.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../../..");
const JOURNAL_FILE = resolve(HERE, "../../data/live-journal.json");
const MIN_FEE_SINK_LOVELACE = 1_200_000; // see contract.ts: floor for the feeSink output

type Role = "initiator" | "beneficiary";

type JournalEvent = {
  id: number;
  ts: number;
  type: "created" | "released" | "refunded" | "cancel_requested" | "cancelled";
  actor: Role;
  txHash: string; // the tx that produced this event
  escrowTx: string; // the create tx that identifies the escrow
  lovelace?: number;
  note?: string;
};

type Live = {
  network: string;
  networkId: number;
  provider: any;
  contract: any;
  wallets: Record<Role, any>;
  hashes: Record<Role, string>;
  baseAddr: Record<Role, string>;
  payoutAddr: Record<Role, string>;
  feeSink: string;
  escrowAddress: string;
};

let liveP: Promise<Live> | null = null;

// Pending cancel requests, persisted to disk so a backend restart doesn't lose
// a request that the beneficiary session still has to co-sign.
const PENDING_CANCEL_FILE = resolve(HERE, "../../data/live-pending-cancel.json");

function loadPendingCancel(): Map<string, number> {
  try {
    if (existsSync(PENDING_CANCEL_FILE)) {
      const entries: unknown = JSON.parse(readFileSync(PENDING_CANCEL_FILE, "utf8"));
      if (Array.isArray(entries)) return new Map(entries as [string, number][]);
    }
  } catch {
    /* corrupt file: start over */
  }
  return new Map();
}
const pendingCancel = loadPendingCancel(); // escrowTx -> requestedAt

function persistPendingCancel() {
  try {
    mkdirSync(dirname(PENDING_CANCEL_FILE), { recursive: true });
    writeFileSync(PENDING_CANCEL_FILE, JSON.stringify([...pendingCancel], null, 2));
  } catch {
    /* pending set stays in memory */
  }
}

function loadJournal(): JournalEvent[] {
  try {
    if (existsSync(JOURNAL_FILE)) return JSON.parse(readFileSync(JOURNAL_FILE, "utf8"));
  } catch {
    /* corrupt file: start over */
  }
  return [];
}
let journal: JournalEvent[] = loadJournal();

function record(e: Omit<JournalEvent, "id" | "ts">) {
  journal.push({ ...e, id: (journal.at(-1)?.id ?? 0) + 1, ts: Date.now() });
  try {
    mkdirSync(dirname(JOURNAL_FILE), { recursive: true });
    writeFileSync(JOURNAL_FILE, JSON.stringify(journal, null, 2));
  } catch {
    /* journal stays in memory */
  }
}

// Read LIVE_MODE lazily at request time. index.ts populates process.env via
// loadEnv() before app.listen(), so this is set by the time any request lands.
const liveEnabled = () => process.env.LIVE_MODE === "true";

function friendly(err: any): string {
  const m: string = err?.message ?? String(err);
  // Mesh's Blockfrost client masks network/key errors with this ReferenceError in Node.
  if (m.includes("XMLHttpRequest is not defined")) {
    return "Blockfrost/Demeter request failed (check the API key and the connection).";
  }
  if (/OutsideValidityInterval|validity/i.test(m)) {
    return "The time-lock hasn't expired on-chain yet. Wait for the deadline to pass the latest Preprod block and try again.";
  }
  return m;
}

async function init(): Promise<Live> {
  const { loadEnv, createEscrowContractFromEnv } = await import("@off-chain/node.js");
  const { deserializeAddress, MeshWallet, pubKeyAddress, serializeAddressObj } =
    await import("@meshsdk/core");

  const r = loadEnv([
    resolve(ROOT, ".env"),
    resolve(ROOT, "off-chain/.env.local"),
    resolve(ROOT, "off-chain/.env"),
  ]);
  if (!r.ok) throw new Error(`Missing configuration: ${r.missing.join(", ")}`);
  const env = r.env;
  if (env.network === "mainnet") throw new Error("Live mode refuses to run on mainnet.");

  const benWords = (process.env.BENEFICIARY_MNEMONIC ?? "").trim().split(/\s+/);
  if (benWords.length < 12) throw new Error("Missing configuration: BENEFICIARY_MNEMONIC");

  const { contract, wallet, provider } = await createEscrowContractFromEnv({ env });
  const benWallet = new MeshWallet({
    networkId: env.networkId,
    fetcher: provider,
    submitter: provider,
    key: { type: "mnemonic", words: benWords },
  });
  await benWallet.init();

  const baseAddr = {
    initiator: await wallet.getChangeAddress(),
    beneficiary: await benWallet.getChangeAddress(),
  };
  const hashes = {
    initiator: deserializeAddress(baseAddr.initiator).pubKeyHash,
    beneficiary: deserializeAddress(baseAddr.beneficiary).pubKeyHash,
  };
  // Option B: Release/Refund/Cancel pay the party's FULL base address (stake
  // included) — the same address the wallet displays — not a derived
  // payment-only (enterprise) form.
  const payoutAddr = {
    initiator: baseAddr.initiator,
    beneficiary: baseAddr.beneficiary,
  };

  return {
    network: env.network,
    networkId: env.networkId,
    provider,
    contract,
    wallets: { initiator: wallet, beneficiary: benWallet },
    hashes,
    baseAddr,
    payoutAddr,
    feeSink: env.feeSinkAddress,
    escrowAddress: contract.getScripts().escrowAddress,
  };
}

const getLive = () => (liveP ??= init().catch((e) => ((liveP = null), Promise.reject(e))));

const lovelaceOf = (utxos: any[]) =>
  utxos.reduce(
    (sum, u) =>
      sum + Number(u.output.amount.find((a: any) => a.unit === "lovelace")?.quantity ?? 0),
    0,
  );

async function balanceAt(live: Live, address: string): Promise<number> {
  try {
    return lovelaceOf(await live.provider.fetchAddressUTxOs(address));
  } catch {
    return 0; // an address that never received funds answers 404
  }
}

async function tipTimeMs(live: Live): Promise<number> {
  const b = await live.provider.get("blocks/latest");
  return Number(b.time) * 1000;
}

export async function liveRoutes(app: FastifyInstance) {
  // Every live route: feature flag, then (for actions) the session's role.
  app.addHook("preHandler", async (_req, reply) => {
    if (!liveEnabled()) {
      reply.code(403).send({
        error: "Live mode is disabled. Set LIVE_MODE=true in the root .env and restart the backend.",
        disabled: true,
      });
    }
  });

  const role = (req: FastifyRequest): Role | null => {
    const r = req.headers["x-live-role"];
    return r === "initiator" || r === "beneficiary" ? r : null;
  };
  const need = (req: FastifyRequest, reply: FastifyReply, want: Role): boolean => {
    if (role(req) !== want) {
      reply.code(403).send({ error: `Only the ${want} session can do this.` });
      return false;
    }
    return true;
  };
  const guard = async (reply: FastifyReply, fn: () => Promise<any>) => {
    try {
      return await fn();
    } catch (err: any) {
      app.log.error(err);
      reply.code(500);
      return { error: friendly(err) };
    }
  };

  // Actors, balances and chain clock.
  app.get("/status", async (_req, reply) =>
    guard(reply, async () => {
      const live = await getLive();
      const [iBase, bBase, sink, tip] = await Promise.all([
        balanceAt(live, live.baseAddr.initiator),
        balanceAt(live, live.baseAddr.beneficiary),
        balanceAt(live, live.feeSink),
        tipTimeMs(live),
      ]);
      const ada = (n: number) => n / 1_000_000;
      return {
        enabled: true,
        network: live.network,
        tipTimeMs: tip,
        serverNowMs: Date.now(),
        escrowAddress: live.escrowAddress,
        actors: {
          // Option B: escrows pay to the wallet's own (base) address, so
          // `payoutAddress === address` — the funds land where the wallet looks.
          initiator: { address: live.baseAddr.initiator, payoutAddress: live.payoutAddr.initiator, walletAda: ada(iBase) },
          beneficiary: { address: live.baseAddr.beneficiary, payoutAddress: live.payoutAddr.beneficiary, walletAda: ada(bBase) },
          feeSink: { address: live.feeSink, walletAda: ada(sink) },
        },
      };
    }),
  );

  // Active escrows locked at the script address, with their decoded terms.
  app.get("/escrows", async (_req, reply) =>
    guard(reply, async () => {
      const live = await getLive();
      const utxos: any[] = await live.provider.fetchAddressUTxOs(live.escrowAddress);
      const escrows = utxos.flatMap((u) => {
        try {
          const t = live.contract.readTerms(u);
          return [
            {
              txHash: u.input.txHash,
              index: u.input.outputIndex,
              lovelace: lovelaceOf([u]),
              initiatorHash: t.initiator.hash,
              beneficiaryHash: t.beneficiary.hash,
              deadlineMs: Number(t.deadlineMs),
              feeBps: Number(t.feeBps),
              journalRef: t.journalRef,
              cancelRequested: pendingCancel.has(u.input.txHash),
              mine: {
                initiator: t.initiator.hash === live.hashes.initiator,
                beneficiary: t.beneficiary.hash === live.hashes.beneficiary,
              },
            },
          ];
        } catch {
          return []; // not an escrow we can decode
        }
      });
      return { escrows };
    }),
  );

  app.get("/journal", async () => ({ events: [...journal].reverse().slice(0, 100) }));

  // INITIATOR: create (locks funds, signs with the initiator wallet).
  app.post("/create", async (req, reply) => {
    if (!need(req, reply, "initiator")) return;
    return guard(reply, async () => {
      const live = await getLive();
      const { journalRef, amountAda, deadlineSeconds, feeBps, beneficiary } = (req.body ?? {}) as any;
      const ada = Number(amountAda);
      const secs = Number(deadlineSeconds);
      if (!Number.isFinite(ada) || ada < 2) {
        reply.code(400);
        return { error: "Amount must be at least 2 ADA." };
      }
      if (!Number.isFinite(secs) || secs <= 0) {
        reply.code(400);
        return { error: "Deadline must be a positive number of seconds." };
      }
      // Beneficiary: optional bech32 payment address (or 56-hex key hash) so the
      // initiator can pay out to any key, not just the demo beneficiary session.
      // Defaults to the server-side beneficiary key when omitted.
      let benCredential: { kind: "key" | "script"; hash: string } = {
        kind: "key",
        hash: live.hashes.beneficiary,
      };
      const benRaw = typeof beneficiary === "string" ? beneficiary.trim() : "";
      if (benRaw) {
        try {
          if (/^[0-9a-f]{56}$/i.test(benRaw)) {
            benCredential = { kind: "key", hash: benRaw.toLowerCase() };
          } else {
            const { deserializeAddress } = await import("@meshsdk/core");
            const { pubKeyHash, scriptHash } = deserializeAddress(benRaw);
            benCredential = scriptHash
              ? { kind: "script", hash: scriptHash }
              : { kind: "key", hash: pubKeyHash };
          }
        } catch {
          reply.code(400);
          return { error: "Invalid beneficiary address: expected a bech32 payment address (addr_test1… / addr1…)." };
        }
        if (benCredential.hash === live.hashes.initiator) {
          reply.code(400);
          return { error: "Beneficiary must be a different key than the initiator." };
        }
      }
      // Anchor the deadline to the Preprod tip, not this machine's clock (they drift apart).
      const deadlineMs = BigInt((await tipTimeMs(live)) + Math.round(secs * 1000));
      // Payout addresses (full base addresses, Option B). The beneficiary's
      // payout is the address it was given (or the demo beneficiary wallet).
      let beneficiaryPayout: string;
      if (!benRaw) {
        beneficiaryPayout = live.baseAddr.beneficiary;
      } else if (/^[0-9a-f]{56}$/i.test(benRaw)) {
        const { pubKeyAddress, serializeAddressObj } = await import("@meshsdk/core");
        beneficiaryPayout = serializeAddressObj(
          pubKeyAddress(benRaw.toLowerCase()),
          live.networkId,
        );
      } else {
        beneficiaryPayout = benRaw;
      }
      const built = await live.contract.createEscrow({
        initiator: { kind: "key", hash: live.hashes.initiator },
        beneficiary: benCredential,
        initiatorPayout: live.baseAddr.initiator,
        beneficiaryPayout,
        deadlineMs,
        feeBps: BigInt(feeBps ?? 25),
        journalRef: (journalRef || "journal-escrow").toString(),
        value: { lovelace: BigInt(Math.round(ada * 1_000_000)) },
      });
      await built.sign({ partial: false });
      await built.submit();
      record({ type: "created", actor: "initiator", txHash: built.txHash, escrowTx: built.txHash, lovelace: Math.round(ada * 1e6), note: journalRef });
      return { txHash: built.txHash };
    });
  });

  const spend = (
    action: "release" | "refund",
    type: JournalEvent["type"],
  ) =>
    app.post(`/${action}`, async (req, reply) => {
      if (!need(req, reply, "initiator")) return;
      return guard(reply, async () => {
        const live = await getLive();
        const { txHash } = (req.body ?? {}) as any;
        const utxo = await live.contract.getEscrowUtxo(txHash);
        if (!utxo) {
          reply.code(404);
          return { error: "Escrow not found (not indexed yet, or already closed). Wait ~30 s and retry." };
        }
        // Release/refund are signed by this session's initiator key only.
        const terms = live.contract.readTerms(utxo);
        if (terms.initiator.hash !== live.hashes.initiator) {
          reply.code(400);
          return { error: "This escrow belongs to a different initiator key — this session can't sign it." };
        }
        const lovelace = lovelaceOf([utxo]);
        const built =
          action === "release"
            ? await live.contract.releaseEscrow(utxo)
            : await live.contract.refundEscrow(utxo);
        await built.sign({ partial: false });
        await built.submit();
        pendingCancel.delete(txHash);
        persistPendingCancel();
        record({ type, actor: "initiator", txHash: built.txHash, escrowTx: txHash, lovelace });
        return { txHash: built.txHash };
      });
    });
  spend("release", "released");
  spend("refund", "refunded");

  // INITIATOR asks to cancel; BENEFICIARY must co-sign (dual authorization).
  app.post("/cancel/request", async (req, reply) => {
    if (!need(req, reply, "initiator")) return;
    return guard(reply, async () => {
      const live = await getLive();
      const { txHash } = (req.body ?? {}) as any;
      const utxo = await live.contract.getEscrowUtxo(txHash);
      if (!utxo) {
        reply.code(404);
        return { error: "Escrow not found (not indexed yet, or already closed). Wait ~30 s and retry." };
      }
      // Cancel needs BOTH signatures on-chain. This session only holds the demo
      // keys, so a cancel is only completable when the escrow's beneficiary IS
      // the demo beneficiary key — otherwise nobody here can ever co-sign it.
      const terms = live.contract.readTerms(utxo);
      if (terms.beneficiary.hash !== live.hashes.beneficiary) {
        reply.code(400);
        return { error: "This escrow pays to an external wallet: only that wallet can co-sign a cancel, and this session can't do it for them. Use Release now, or Refund after the deadline." };
      }
      pendingCancel.set(txHash, Date.now());
      persistPendingCancel();
      record({ type: "cancel_requested", actor: "initiator", txHash, escrowTx: txHash });
      return { ok: true };
    });
  });

  app.post("/cancel/approve", async (req, reply) => {
    if (!need(req, reply, "beneficiary")) return;
    return guard(reply, async () => {
      const live = await getLive();
      const { txHash } = (req.body ?? {}) as any;
      if (!pendingCancel.has(txHash)) {
        reply.code(409);
        return { error: "No cancel request pending for this escrow." };
      }
      const utxo = await live.contract.getEscrowUtxo(txHash);
      if (!utxo) {
        reply.code(404);
        return { error: "Escrow not found (already closed?)." };
      }
      // Refuse to build a cancel whose signatures couldn't possibly match the
      // datum (e.g. escrow created by/for keys this session doesn't hold).
      const terms = live.contract.readTerms(utxo);
      if (terms.initiator.hash !== live.hashes.initiator || terms.beneficiary.hash !== live.hashes.beneficiary) {
        reply.code(400);
        return { error: "This escrow wasn't created by both demo sessions — the co-signatures wouldn't match its keys." };
      }
      const lovelace = lovelaceOf([utxo]);
      const built = await live.contract.cancelEscrow(utxo);
      // Both authorizations are required on-chain: initiator + beneficiary.
      await built.sign({ signers: [live.wallets.initiator, live.wallets.beneficiary], partial: false });
      await built.submit();
      pendingCancel.delete(txHash);
      persistPendingCancel();
      record({ type: "cancelled", actor: "beneficiary", txHash: built.txHash, escrowTx: txHash, lovelace });
      return { txHash: built.txHash };
    });
  });

  app.get("/constants", async () => ({ minFeeSinkLovelace: MIN_FEE_SINK_LOVELACE }));
}
