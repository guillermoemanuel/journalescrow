import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { LiveRole } from "../components/LiveView";
import { paymentKeyHashOf, parseAddress, toBech32 } from "../lib/cardano";
import { DEMO_BENEFICIARY_ADDRESS } from "../lib/demo";

export type WalletMode = "cip30" | "live" | null;

export type WalletContextType = {
  connected: boolean;
  /** `cip30` = extensión real (Lace/Eternl/Nami…), `live` = sesión Demo Live. */
  mode: WalletMode;
  /** Dirección Bech32 (`addr_test1…` / `addr1…`) de la sesión. Es la que se muestra y se envía al BFF. */
  connectedAddress: string | null;
  /** Hash de clave de pago (56 hex) de `connectedAddress`. Información técnica secundaria. */
  connectedPkh: string | null;
  /** PKH de todas las direcciones de la wallet (usadas + cambio + sin usar). Base para detectar roles. */
  ownedKeyHashes: string[];
  /** Alias retro-compatible de `connectedAddress`. */
  address: string | null;
  networkId: number | null; // 0 = testnet/preprod, 1 = mainnet
  walletId: string | null;
  connect: (walletId: string) => Promise<void>;
  disconnect: () => void;
  signTx: (tx: string, partialSign?: boolean) => Promise<string>;
  /** Solo el witness set (CBOR hex) de esta wallet: para co-firmas entre dos partes. */
  signTxWitness: (tx: string, partialSign?: boolean) => Promise<string>;
  /** Une un witness set a una tx (vía BFF). Acumula: se puede llamar varias veces. */
  assembleTx: (tx: string, witnessSet: string) => Promise<string>;
  submitTx: (tx: string) => Promise<string>;
  getUtxos: () => Promise<string[]>;
  getChangeAddress: () => Promise<string>;
  live: LiveRole | null;
  connectLive: (role: LiveRole) => void;
};

const WalletContext = createContext<WalletContextType | null>(null);

export function useWallet(): WalletContextType {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet must be used inside <WalletProvider>");
  return ctx;
}

/** Wallet conectada pero sin cuentas: se captura para mostrar un mensaje específico. */
export class WalletEmptyError extends Error {
  walletId: string;
  constructor(walletId: string) {
    super(`No accounts found in ${walletId}. Please create or restore a wallet first.`);
    this.name = "WalletEmptyError";
    this.walletId = walletId;
  }
}

type Identity = {
  /** Dirección principal tal como la devuelve la wallet (hex CIP-30). */
  raw: string;
  bech32: string | null;
  pkh: string | null;
  owned: string[];
  networkId: number | null;
};

const safe = async <T,>(fn: (() => Promise<T>) | undefined, fallback: T): Promise<T> => {
  try {
    return fn ? ((await fn()) ?? fallback) : fallback;
  } catch {
    return fallback;
  }
};

/** Lee todas las direcciones de la wallet CIP-30 y las normaliza a Bech32 + PKH. */
async function readIdentity(api: any): Promise<Identity | null> {
  const [used, change, unused] = await Promise.all([
    safe<string[]>(() => api.getUsedAddresses(), []),
    safe<string | null>(() => api.getChangeAddress(), null),
    safe<string[]>(api.getUnusedAddresses ? () => api.getUnusedAddresses() : undefined, []),
  ]);
  const raw = used[0] ?? change;
  if (!raw) return null;

  const owned = new Set<string>();
  for (const a of [...used, ...(change ? [change] : []), ...unused]) {
    const h = paymentKeyHashOf(a);
    if (h) owned.add(h);
  }
  const parsed = parseAddress(raw);
  return {
    raw,
    bech32: parsed?.bech32 ?? toBech32(raw),
    pkh: parsed?.paymentKeyHash ?? null,
    owned: [...owned],
    networkId: parsed?.networkId ?? null,
  };
}

const LIVE_KEY = "journalescrow-live-role";

export function WalletProvider({ children }: { children: ReactNode }) {
  const apiRef = useRef<any>(null); // CIP-30 api devuelto por wallet.enable()
  const sessionRef = useRef(0); // invalida respuestas async de sesiones anteriores
  const [connected, setConnected] = useState(false);
  const [walletId, setWalletId] = useState<string | null>(null);
  const [connectedAddress, setConnectedAddress] = useState<string | null>(null);
  const [connectedPkh, setConnectedPkh] = useState<string | null>(null);
  const [ownedKeyHashes, setOwnedKeyHashes] = useState<string[]>([]);
  const [networkId, setNetworkId] = useState<number | null>(null);

  // Las sesiones Live son por pestaña (sessionStorage): dos pestañas = dos actores.
  const [live, setLive] = useState<LiveRole | null>(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("live");
    const stored = sessionStorage.getItem(LIVE_KEY);
    const r = fromUrl ?? stored;
    return r === "initiator" || r === "beneficiary" ? r : null;
  });

  const applyIdentity = useCallback((id: Identity) => {
    setConnectedAddress(id.bech32 ?? id.raw);
    setConnectedPkh(id.pkh);
    setOwnedKeyHashes(id.owned);
  }, []);

  // ───────────────────────── Demo Live (2 sesiones) ─────────────────────────
  const connectLive = useCallback((role: LiveRole) => {
    const session = ++sessionRef.current;
    apiRef.current = null;
    sessionStorage.setItem(LIVE_KEY, role);
    setLive(role);
    setWalletId(null);
    setNetworkId(0);
    setConnected(true);

    // Identidad provisoria: el beneficiario usa la dirección de prueba hardcodeada,
    // así nunca queda bloqueado esperando al backend.
    const setFrom = (addr: string | null) => {
      const p = parseAddress(addr);
      setConnectedAddress(p?.bech32 ?? null);
      setConnectedPkh(p?.paymentKeyHash ?? null);
      setOwnedKeyHashes(p?.paymentKeyHash ? [p.paymentKeyHash] : []);
    };
    setFrom(role === "beneficiary" ? DEMO_BENEFICIARY_ADDRESS : null);

    // Identidad real: la billetera de servidor que firma esta sesión (MNEMONIC / BENEFICIARY_MNEMONIC).
    fetch("/api/live/status", { headers: { "x-live-role": role } })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`))))
      .then((s) => {
        if (sessionRef.current !== session) return;
        const actor = s?.actors?.[role];
        // En el beneficiario, la dirección de pago real es la enterprise del contrato.
        setFrom(actor?.address ?? null);
      })
      .catch(() => {
        /* se mantiene la identidad provisoria */
      });
  }, []);

  // Reconecta sola si la pestaña ya tenía una sesión Live (recarga o ?live=role).
  useEffect(() => {
    if (live) connectLive(live);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ─────────────────────────── Wallet real (CIP-30) ──────────────────────────
  const connect = useCallback(
    async (id: string) => {
      const cardano = (window as any).cardano;
      if (!cardano) {
        throw new Error("No Cardano wallet detected. Please install a wallet extension first.");
      }
      const wallet = cardano[id];
      if (!wallet) {
        throw new Error(`Wallet "${id}" not found. Please make sure it's installed and enabled.`);
      }
      if (typeof wallet.isReady === "function" && !wallet.isReady()) {
        throw new Error(`${id} is not ready. Please unlock the wallet extension first.`);
      }

      // CIP-30: esto abre el popup de la extensión para autorizar la conexión.
      const api = await wallet.enable();

      const identity = await readIdentity(api);
      if (!identity) throw new WalletEmptyError(id);

      let netId: number | null = null;
      try {
        netId = await api.getNetworkId();
      } catch (e) {
        console.warn("Could not detect network id:", e);
        netId = identity.networkId; // el header de la dirección también lo indica
      }

      sessionRef.current++;
      apiRef.current = api;
      sessionStorage.removeItem(LIVE_KEY);
      setLive(null);
      setWalletId(id);
      applyIdentity(identity);
      setNetworkId(netId);
      setConnected(true);
    },
    [applyIdentity],
  );

  const disconnect = useCallback(() => {
    sessionRef.current++;
    apiRef.current = null;
    sessionStorage.removeItem(LIVE_KEY);
    setLive(null);
    setConnected(false);
    setWalletId(null);
    setConnectedAddress(null);
    setConnectedPkh(null);
    setOwnedKeyHashes([]);
    setNetworkId(null);
  }, []);

  // Si el usuario cambia de cuenta en la extensión, los roles deben recalcularse:
  // se vuelve a leer la identidad al volver a la pestaña y cada 5 s.
  useEffect(() => {
    if (!connected || live) return;
    let cancelled = false;
    const resync = async () => {
      const api = apiRef.current;
      if (!api) return;
      const id = await readIdentity(api).catch(() => null);
      if (cancelled || !id || apiRef.current !== api) return;
      setConnectedAddress((prev) => (prev === (id.bech32 ?? id.raw) ? prev : (id.bech32 ?? id.raw)));
      setConnectedPkh((prev) => (prev === id.pkh ? prev : id.pkh));
      setOwnedKeyHashes((prev) =>
        prev.length === id.owned.length && prev.every((h, i) => h === id.owned[i]) ? prev : id.owned,
      );
    };
    const onVisible = () => document.visibilityState === "visible" && resync();
    const timer = setInterval(resync, 5000);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", resync);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", resync);
    };
  }, [connected, live]);

  // CIP-30 signTx devuelve solo el witness set: el BFF lo une a la tx sin firmar
  // y devolvemos una transacción completa y enviable.
  const assembleTx = useCallback(async (tx: string, witnessSet: string) => {
    const res = await fetch("/api/tx/assemble", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tx, witnessSet }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed to assemble signed transaction");
    return data.tx as string;
  }, []);

  const signTxWitness = useCallback(async (tx: string, partialSign = true) => {
    if (!apiRef.current) throw new Error("Wallet not connected");
    return (await apiRef.current.signTx(tx, partialSign)) as string;
  }, []);

  const signTx = useCallback(
    async (tx: string, partialSign = true) => assembleTx(tx, await signTxWitness(tx, partialSign)),
    [assembleTx, signTxWitness],
  );

  // UTxOs de la propia wallet (CBOR hex) y dirección de cambio: lo que paga la tx.
  const getUtxos = useCallback(async (): Promise<string[]> => {
    if (!apiRef.current) throw new Error("Wallet not connected");
    return (await apiRef.current.getUtxos()) ?? [];
  }, []);

  const getChangeAddress = useCallback(async (): Promise<string> => {
    if (!apiRef.current) throw new Error("Wallet not connected");
    const raw: string = await apiRef.current.getChangeAddress();
    return toBech32(raw) ?? raw;
  }, []);

  const submitTx = useCallback(async (tx: string) => {
    if (!apiRef.current) throw new Error("Wallet not connected");
    return apiRef.current.submitTx(tx);
  }, []);

  const value = useMemo<WalletContextType>(
    () => ({
      connected,
      mode: !connected ? null : live ? "live" : "cip30",
      connectedAddress,
      connectedPkh,
      ownedKeyHashes,
      address: connectedAddress,
      networkId,
      walletId,
      connect,
      disconnect,
      signTx,
      signTxWitness,
      assembleTx,
      submitTx,
      getUtxos,
      getChangeAddress,
      live,
      connectLive,
    }),
    [
      connected, live, connectedAddress, connectedPkh, ownedKeyHashes, networkId, walletId,
      connect, disconnect, signTx, signTxWitness, assembleTx, submitTx, getUtxos, getChangeAddress, connectLive,
    ],
  );

  return <WalletContext.Provider value={value}>{children}</WalletContext.Provider>;
}
