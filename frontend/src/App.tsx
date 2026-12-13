import { useState } from "react";
import {
  LayoutDashboard,
  BookOpen,
  Plus,
  ChevronRight,
  ShieldCheck,
  Bell,
  Settings2,
  ExternalLink,
  X,
  Wallet,
  Hexagon,
  Menu,
  CircleHelp,
} from "lucide-react";
import { Toaster } from "sonner";
import * as Dialog from "@radix-ui/react-dialog";
import { WalletProvider, useWallet } from "./context/WalletContext";
import { WalletConnect } from "./components/WalletConnect";
import { LiveView } from "./components/LiveView";
import { CreateEscrow } from "./components/CreateEscrow";
import { Dashboard } from "./components/Dashboard";
import { Journal } from "./components/Journal";
import { EscrowActions } from "./components/EscrowActions";
import { Overview } from "./components/Overview";
import type { EscrowSummary } from "./lib/roles";

type Tab = "overview" | "escrows" | "journal" | "create";
type InfoKind = "notifications" | "settings" | "help";

const NAV: { tab: Tab; label: string; icon: typeof LayoutDashboard }[] = [
  { tab: "overview", label: "Overview", icon: LayoutDashboard },
  { tab: "escrows", label: "My escrows", icon: ShieldCheck },
  { tab: "journal", label: "Transaction journal", icon: BookOpen },
];

const TITLES: Record<Tab, string> = {
  overview: "Overview",
  escrows: "My escrows",
  journal: "Transaction journal",
  create: "Create escrow",
};

const HEADINGS: Record<Exclude<Tab, "overview">, { eyebrow: string; title: string; text: string }> = {
  create: {
    eyebrow: "SECURE BY DESIGN",
    title: "Create an escrow",
    text: "A clear agreement. A secure transaction. No middleman.",
  },
  escrows: {
    eyebrow: "YOUR AGREEMENTS",
    title: "Your escrows",
    text: "Your agreements and their progress, all in one place.",
  },
  journal: {
    eyebrow: "ON-CHAIN RECORD",
    title: "Transaction journal",
    text: "Every movement, recorded. Every transaction, traceable.",
  },
};

const INFO: Record<InfoKind, { title: string; text: string }> = {
  notifications: {
    title: "You’re all caught up",
    text: "Wallet and transaction alerts will appear here once they are available.",
  },
  settings: {
    title: "Workspace preferences",
    text: "This workspace uses a dark theme and shows amounts in ADA. The network follows your connected wallet.",
  },
  help: {
    title: "Built for trust",
    text: "Release funds to the beneficiary, refund after the deadline, or cancel with both signatures. Funds stay locked in the contract and never in custody of a third party.",
  },
};

function ConnectPanel({ title, text }: { title: string; text: string }) {
  return (
    <div className="connect-panel">
      <span className="large-wallet">
        <Wallet size={32} />
      </span>
      <h2>{title}</h2>
      <p>{text}</p>
      <WalletConnect />
      <span className="secure-note">
        <ShieldCheck size={14} />
        Your funds always remain under your control
      </span>
    </div>
  );
}

function AppContent() {
  const {
    connected,
    connectedAddress,
    signTx,
    signTxWitness,
    assembleTx,
    submitTx,
    getUtxos,
    getChangeAddress,
    live,
    disconnect,
    networkId,
  } = useWallet();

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

  const [tab, setTab] = useState<Tab>("overview");
  const [selected, setSelected] = useState<EscrowSummary | null>(null);
  const [mobile, setMobile] = useState(false);
  const [info, setInfo] = useState<InfoKind | null>(null);

  const go = (next: Tab) => {
    setSelected(null);
    setMobile(false);
    setTab(next);
  };

  const openEscrow = (escrow: EscrowSummary) => {
    setSelected(escrow);
    setMobile(false);
    setTab("escrows");
  };

  const networkLabel = networkId === 1 ? "Mainnet" : "Preprod";

  const renderMain = () => {
    if (live) return <LiveView role={live} onExit={disconnect} />;
    if (tab === "overview") {
      return <Overview onCreate={() => go("create")} onOpen={openEscrow} />;
    }
    const heading = HEADINGS[tab];
    return (
      <>
        <div className="page-heading">
          <div>
            <div className="eyebrow">{heading.eyebrow}</div>
            <h1>{heading.title}</h1>
            <p>{heading.text}</p>
          </div>
        </div>
        {!connected ? (
          <ConnectPanel
            title="Connect your wallet to get started"
            text="Use a Cardano wallet to create, sign and track your escrows."
          />
        ) : tab === "create" ? (
          <div className="form-panel">
            <CreateEscrow wallet={wallet} onSuccess={() => go("escrows")} />
          </div>
        ) : tab === "journal" ? (
          <Journal />
        ) : selected ? (
          <EscrowActions escrow={selected} onBack={() => setSelected(null)} />
        ) : (
          <Dashboard onSelectEscrow={setSelected} />
        )}
      </>
    );
  };

  return (
    <div className="app-shell">
      <Toaster theme="dark" position="bottom-right" richColors />
      <aside className={`sidebar ${mobile ? "sidebar-open" : ""}`}>
        <button className="brand" onClick={() => go("overview")}>
          <span className="brand-mark">
            <Hexagon size={26} />
            <span />
          </span>
          <span>
            journal<span className="brand-dot">.</span>
            <small>ESCROW WORKSPACE</small>
          </span>
        </button>
        <div className="workspace-label">WORKSPACE</div>
        <nav aria-label="Main navigation">
          {NAV.map(({ tab: t, label, icon: Icon }) => (
            <button
              key={t}
              onClick={() => go(t)}
              className={`nav-item ${tab === t ? "nav-active" : ""}`}
            >
              <Icon size={18} />
              {label}
            </button>
          ))}
        </nav>
        <div className="sidebar-divider" />
        <div className="workspace-label">TOOLS</div>
        <button
          className={`nav-item ${tab === "create" ? "nav-active" : ""}`}
          onClick={() => go("create")}
        >
          <Plus size={18} />
          Create escrow
        </button>
        <button className="nav-item" onClick={() => setInfo("settings")}>
          <Settings2 size={18} />
          Preferences
        </button>
        <div className="sidebar-bottom">
          <div className="security-card">
            <span className="security-icon">
              <ShieldCheck size={22} />
            </span>
            <h3>Your keys. Your control.</h3>
            <p>
              Non-custodial by design.
              <br />
              Secured on Cardano.
            </p>
            <button onClick={() => setInfo("help")}>
              How it works <ExternalLink size={13} />
            </button>
          </div>
          <button className="support-button" onClick={() => setInfo("help")}>
            <CircleHelp size={17} />
            Help & resources
            <ChevronRight size={14} />
          </button>
          <div className="sidebar-version">
            <span className="status-dot" />
            Cardano · {networkLabel}
          </div>
        </div>
      </aside>
      {mobile && (
        <button
          className="mobile-overlay"
          aria-label="Close navigation"
          onClick={() => setMobile(false)}
        />
      )}
      <div className="workspace-main">
        <header className="topbar">
          <div className="breadcrumb">
            <button
              className="icon-button mobile-menu"
              aria-label="Open navigation"
              onClick={() => setMobile(true)}
            >
              <Menu size={20} />
            </button>
            <span>Workspace</span>
            <ChevronRight size={14} />
            <strong>{TITLES[tab]}</strong>
          </div>
          <div className="topbar-actions">
            <span className="network-badge">
              <span className="status-dot" />
              {networkLabel}
            </span>
            <button
              className="icon-button notification-button"
              aria-label="Notifications"
              onClick={() => setInfo("notifications")}
            >
              <Bell size={18} />
            </button>
            <div className="topbar-separator" />
            <WalletConnect />
          </div>
        </header>
        <main className="main-content">{renderMain()}</main>
        <footer className="workspace-footer">
          <span>
            <ShieldCheck size={13} />
            Non-custodial. Transparent. On-chain.
          </span>
          <span>
            Journal Escrows — Zovicode<span className="footer-dot">·</span>Cardano DevX Hackathon 2026
          </span>
        </footer>
      </div>
      <Dialog.Root open={info !== null} onOpenChange={(open) => !open && setInfo(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="dialog-overlay" />
          <Dialog.Content className="info-dialog">
            <Dialog.Close className="icon-button dialog-close" aria-label="Close dialog">
              <X size={19} />
            </Dialog.Close>
            <span className="large-wallet">
              {info === "notifications" ? (
                <Bell />
              ) : info === "settings" ? (
                <Settings2 />
              ) : (
                <ShieldCheck />
              )}
            </span>
            <Dialog.Title>{info ? INFO[info].title : ""}</Dialog.Title>
            <Dialog.Description>{info ? INFO[info].text : ""}</Dialog.Description>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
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
