import { useState, useRef, useEffect, createContext, useContext } from "react";
import { LiveView, type LiveRole } from "./components/LiveView";
import { CreateEscrow } from "./components/CreateEscrow";
import { Dashboard } from "./components/Dashboard";
import { WalletConnect } from "./components/WalletConnect";
import { EscrowActions } from "./components/EscrowActions";

// Wallet context type
type WalletContextType = {
  connected: boolean;
  address: string | null;
  networkId: number | null; // 0 = testnet/preprod, 1 = mainnet
  connect: (walletId: string) => Promise<void>;
  disconnect: () => void;
  signTx: (tx: string, partialSign?: boolean) => Promise<string>;
  submitTx: (tx: string) => Promise<string>;
  getUtxos: () => Promise<string[]>;
  getChangeAddress: () => Promise<string>;
  live: LiveRole | null;
  connectLive: (role: LiveRole) => void;
};

export const WalletContext = createContext<WalletContextType>({
  connected: false,
  address: null,
  networkId: null,
  connect: async () => {},
  disconnect: () => {},
  signTx: async () => "",
  submitTx: async () => "",
  getUtxos: async () => [],
  getChangeAddress: async () => "",
  live: null,
  connectLive: () => {},
});

type View = "home" | "create" | "dashboard";

function AppContent() {
  const { connected, address, signTx, submitTx, getUtxos, getChangeAddress, live, disconnect } =
    useContext(WalletContext);
  // Same shape the forms expect; backed by the real CIP-30 api.
  const wallet = {
    getUsedAddresses: async () => [address!],
    signTx,
    submitTx,
    getUtxos,
    getChangeAddress,
  };
  const [view, setView] = useState<View>("home");
  const [selectedEscrow, setSelectedEscrow] = useState<{
    txHash: string;
    index: number;
  } | null>(null);

  return (
    <div className="min-h-screen">
      {/* Header */}
      <header className="border-b border-[var(--border)] bg-[var(--card)]/80 backdrop-blur-sm sticky top-0 z-50">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <button
            onClick={() => {
              setView("home");
              setSelectedEscrow(null);
            }}
            className="flex items-center gap-2 text-lg font-semibold"
          >
            <span className="text-2xl">📋</span>
            Journal Escrows
          </button>

          <nav className="flex items-center gap-4">
            {connected && !live && (
              <>
                <button
                  onClick={() => setView("dashboard")}
                  className={`text-sm font-medium transition-colors ${
                    view === "dashboard"
                      ? "text-[var(--primary)]"
                      : "text-[var(--secondary-foreground)] hover:text-[var(--foreground)]"
                  }`}
                >
                  Dashboard
                </button>
                <button
                  onClick={() => setView("create")}
                  className={`text-sm font-medium transition-colors ${
                    view === "create"
                      ? "text-[var(--primary)]"
                      : "text-[var(--secondary-foreground)] hover:text-[var(--foreground)]"
                  }`}
                >
                  Create Escrow
                </button>
              </>
            )}
            <WalletConnect />
          </nav>
        </div>
      </header>

      {/* Main */}
      <main className="max-w-6xl mx-auto px-4 py-8">
        {live ? (
          <LiveView role={live} onExit={disconnect} />
        ) : !connected ? (
          <HeroSection />
        ) : view === "home" ? (
          <HomeView
            onCreate={() => setView("create")}
            onDashboard={() => setView("dashboard")}
          />
        ) : view === "create" ? (
          <CreateEscrow
            onSuccess={() => setView("dashboard")}
            wallet={wallet}
          />
        ) : selectedEscrow ? (
          <EscrowActions
            escrow={selectedEscrow}
            onBack={() => setSelectedEscrow(null)}
            wallet={wallet}
          />
        ) : (
          <Dashboard
            onSelectEscrow={(txHash, index) =>
              setSelectedEscrow({ txHash, index })
            }
          />
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-[var(--border)] mt-16">
        <div className="max-w-6xl mx-auto px-4 py-6 text-center text-sm text-[var(--muted-foreground)]">
          Journal Escrows — Zovicode · Cardano DevX Hackathon 2026
        </div>
      </footer>
    </div>
  );
}

function HeroSection() {
  return (
    <div className="text-center py-20">
      <div className="text-6xl mb-6">📋</div>
      <h1 className="text-4xl font-bold mb-4">
        Non-Custodial Conditional Escrows
      </h1>
      <p className="text-xl text-[var(--secondary-foreground)] max-w-2xl mx-auto mb-8">
        Lock value on Cardano with three exit branches: Release to
        beneficiary, Refund after time-lock, or Cancel by mutual consent.
      </p>
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6 max-w-4xl mx-auto">
        <FeatureCard
          icon="🚀"
          title="Release"
          desc="Initiator authorizes payment to beneficiary with protocol fee"
        />
        <FeatureCard
          icon="⏰"
          title="Refund"
          desc="Time-lock expires and full value returns to initiator"
        />
        <FeatureCard
          icon="🤝"
          title="Cancel"
          desc="Both parties co-sign to unwind the escrow safely"
        />
      </div>
    </div>
  );
}

function FeatureCard({
  icon,
  title,
  desc,
}: {
  icon: string;
  title: string;
  desc: string;
}) {
  return (
    <div className="card text-left">
      <div className="text-3xl mb-3">{icon}</div>
      <h3 className="font-semibold mb-2">{title}</h3>
      <p className="text-sm text-[var(--muted-foreground)]">{desc}</p>
    </div>
  );
}

function HomeView({
  onCreate,
  onDashboard,
}: {
  onCreate: () => void;
  onDashboard: () => void;
}) {
  return (
    <div className="text-center py-16">
      <h2 className="text-3xl font-bold mb-4">Welcome back</h2>
      <p className="text-[var(--secondary-foreground)] mb-8">
        Manage your escrows or create a new one.
      </p>
      <div className="flex gap-4 justify-center">
        <button onClick={onCreate} className="btn btn-primary">
          + Create Escrow
        </button>
        <button onClick={onDashboard} className="btn btn-secondary">
          View Dashboard
        </button>
      </div>
    </div>
  );
}

function WalletProvider({ children }: { children: React.ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [address, setAddress] = useState<string | null>(null);
  const [networkId, setNetworkId] = useState<number | null>(null);
  const apiRef = useRef<any>(null); // CIP-30 api returned by wallet.enable()
  // Live sessions are per browser tab (sessionStorage), so two tabs = two actors.
  const [live, setLive] = useState<LiveRole | null>(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("live");
    const stored = sessionStorage.getItem("journalescrow-live-role");
    const r = fromUrl ?? stored;
    return r === "initiator" || r === "beneficiary" ? r : null;
  });

  const connectLive = (role: LiveRole) => {
    apiRef.current = null;
    sessionStorage.setItem("journalescrow-live-role", role);
    setLive(role);
    setAddress(`live:${role}`);
    setNetworkId(0);
    setConnected(true);
  };

  // Auto-connect when the tab already has a live session (reload or ?live=role).
  useEffect(() => {
    if (live) connectLive(live);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const connect = async (walletId: string) => {
    try {
      const cardano = (window as any).cardano;
      if (!cardano) {
        throw new Error(
          "No Cardano wallet detected. Please install a wallet extension first.",
        );
      }

      const wallet = cardano[walletId];
      if (!wallet) {
        throw new Error(
          `Wallet "${walletId}" not found. Please make sure it's installed and enabled.`,
        );
      }

      // Check if wallet is ready (some wallets have isReady)
      if (typeof wallet.isReady === "function" && !wallet.isReady()) {
        throw new Error(
          `${walletId} is not ready. Please unlock the wallet extension first.`,
        );
      }

      // Enable the wallet (CIP-30) - this prompts user to allow connection
      const api = await wallet.enable();

      // Get used addresses
      const addresses = await api.getUsedAddresses();
      if (!addresses || addresses.length === 0) {
        // Wallet is connected but empty - user needs to create/restore account
        throw new WalletEmptyError(walletId);
      }

      // Get network id (CIP-30)
      let netId: number | null = null;
      try {
        netId = await api.getNetworkId();
      } catch (e) {
        console.warn("Could not detect network id:", e);
      }

      apiRef.current = api;
      setAddress(addresses[0]);
      setNetworkId(netId);
      setConnected(true);
    } catch (err) {
      console.error("Failed to connect:", err);
      throw err;
    }
  };

  const disconnect = () => {
    apiRef.current = null;
    sessionStorage.removeItem("journalescrow-live-role");
    setLive(null);
    setConnected(false);
    setAddress(null);
    setNetworkId(null);
  };

  // CIP-30 signTx returns only the witness set, so the BFF merges it into the
  // unsigned tx and we hand back a complete, submittable transaction.
  const signTx = async (tx: string, partialSign = true) => {
    if (!apiRef.current) throw new Error("Wallet not connected");
    const witnessSet = await apiRef.current.signTx(tx, partialSign);
    const res = await fetch("/api/tx/assemble", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tx, witnessSet }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || "Failed to assemble signed transaction");
    return data.tx as string;
  };

  // The wallet's own UTxOs (CBOR hex) and change address: what pays for the tx.
  const getUtxos = async (): Promise<string[]> => {
    if (!apiRef.current) throw new Error("Wallet not connected");
    return (await apiRef.current.getUtxos()) ?? [];
  };

  const getChangeAddress = async (): Promise<string> => {
    if (!apiRef.current) throw new Error("Wallet not connected");
    return apiRef.current.getChangeAddress();
  };

  const submitTx = async (tx: string) => {
    if (!apiRef.current) throw new Error("Wallet not connected");
    return apiRef.current.submitTx(tx);
  };

  return (
    <WalletContext.Provider
      value={{ connected, address, networkId, connect, disconnect, signTx, submitTx, getUtxos, getChangeAddress, live, connectLive }}
    >
      {children}
    </WalletContext.Provider>
  );
}

// Custom error for empty wallet - can be caught and handled specially
export class WalletEmptyError extends Error {
  walletId: string;
  constructor(walletId: string) {
    super(`No accounts found in ${walletId}. Please create or restore a wallet first.`);
    this.name = "WalletEmptyError";
    this.walletId = walletId;
  }
}

export default function App() {
  return (
    <WalletProvider>
      <AppContent />
    </WalletProvider>
  );
}