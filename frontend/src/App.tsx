import { useState, createContext, useContext } from "react";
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
  signTx: (tx: string) => Promise<string>;
  submitTx: (tx: string) => Promise<string>;
};

export const WalletContext = createContext<WalletContextType>({
  connected: false,
  address: null,
  networkId: null,
  connect: async () => {},
  disconnect: () => {},
  signTx: async () => "",
  submitTx: async () => "",
});

type View = "home" | "create" | "dashboard";

function AppContent() {
  const { connected, address } = useContext(WalletContext);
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
            {connected && (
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
        {!connected ? (
          <HeroSection />
        ) : view === "home" ? (
          <HomeView
            onCreate={() => setView("create")}
            onDashboard={() => setView("dashboard")}
          />
        ) : view === "create" ? (
          <CreateEscrow
            onSuccess={() => setView("dashboard")}
            wallet={{ getUsedAddresses: async () => [address!] }}
          />
        ) : selectedEscrow ? (
          <EscrowActions
            escrow={selectedEscrow}
            onBack={() => setSelectedEscrow(null)}
            wallet={{}}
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

      // Enable the wallet (CIP-30)
      const api = await wallet.enable();

      // Get used addresses
      const addresses = await api.getUsedAddresses();
      if (!addresses || addresses.length === 0) {
        throw new Error(
          "No addresses found in wallet. Please create or restore a wallet first.",
        );
      }

      // Get network id (CIP-30)
      let netId: number | null = null;
      try {
        netId = await api.getNetworkId();
      } catch (e) {
        console.warn("Could not detect network id:", e);
      }

      setAddress(addresses[0]);
      setNetworkId(netId);
      setConnected(true);
    } catch (err) {
      console.error("Failed to connect:", err);
      throw err;
    }
  };

  const disconnect = () => {
    setConnected(false);
    setAddress(null);
    setNetworkId(null);
  };

  const signTx = async (_tx: string) => {
    // This would use the wallet API to sign
    return _tx;
  };

  const submitTx = async (_tx: string) => {
    // This would submit to the chain
    return "tx-hash";
  };

  return (
    <WalletContext.Provider
      value={{ connected, address, networkId, connect, disconnect, signTx, submitTx }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export default function App() {
  return (
    <WalletProvider>
      <AppContent />
    </WalletProvider>
  );
}