import { useState } from "react";
import { LiveView } from "./components/LiveView";
import { CreateEscrow } from "./components/CreateEscrow";
import { Dashboard } from "./components/Dashboard";
import { WalletConnect } from "./components/WalletConnect";
import { EscrowActions } from "./components/EscrowActions";
import { WalletProvider, useWallet } from "./context/WalletContext";
import type { EscrowSummary } from "./lib/roles";

type View = "home" | "create" | "dashboard";

function AppContent() {
  const { connected, connectedAddress, signTx, signTxWitness, assembleTx, submitTx, getUtxos, getChangeAddress, live, disconnect } =
    useWallet();
  // Same shape the forms expect; backed by the real CIP-30 api. Addresses are Bech32.
  const wallet = {
    getUsedAddresses: async () => [connectedAddress!],
    signTx,
    signTxWitness,
    assembleTx,
    submitTx,
    getUtxos,
    getChangeAddress,
  };
  const [view, setView] = useState<View>("home");
  const [selectedEscrow, setSelectedEscrow] = useState<EscrowSummary | null>(null);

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
                  onClick={() => {
                    setView("dashboard");
                    setSelectedEscrow(null);
                  }}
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
          <Dashboard onSelectEscrow={setSelectedEscrow} />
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

export default function App() {
  return (
    <WalletProvider>
      <AppContent />
    </WalletProvider>
  );
}

export { WalletEmptyError } from "./context/WalletContext";
