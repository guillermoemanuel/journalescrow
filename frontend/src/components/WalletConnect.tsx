import { useState, useContext, useEffect } from "react";
import { WalletContext } from "../App";

// Known Cardano CIP-30 wallets with their metadata
const KNOWN_WALLETS = [
  { id: "eternl", name: "Eternl", icon: "🏛️", url: "https://eternl.io" },
  { id: "lace", name: "Lace", icon: "🟥", url: "https://lace.io" },
  { id: "nami", name: "Nami", icon: "🦊", url: "https://namiwallet.io" },
  { id: "flint", name: "Flint", icon: "🔥", url: "https://flint-wallet.com" },
  { id: "yoroi", name: "Yoroi", icon: "🔷", url: "https://yoroi-wallet.com" },
  { id: "vespr", name: "Vespr", icon: "🌸", url: "https://vespr.xyz" },
  { id: "nuke", name: "Nuke", icon: "☢️", url: "https://nuke.app" },
];

// Detect which wallets are actually installed in the browser
function detectInstalledWallets(): typeof KNOWN_WALLETS {
  if (typeof window === "undefined") return [];

  const cardano = (window as any).cardano;
  if (!cardano) return [];

  return KNOWN_WALLETS.filter((w) => {
    // Check if the wallet API is injected
    const injected = cardano[w.id];
    if (!injected) return false;

    // Some wallets require isReady check
    if (typeof injected.isReady === "function") {
      return injected.isReady() === true;
    }

    // If enable() exists, it's likely available
    return typeof injected.enable === "function";
  });
}

export function WalletConnect() {
  const { connected, address, connect, disconnect, networkId, live, connectLive } =
    useContext(WalletContext);
  const [showDropdown, setShowDropdown] = useState(false);
  const [installedWallets, setInstalledWallets] = useState<typeof KNOWN_WALLETS>([]);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);

  // Detect installed wallets on mount and periodically
  useEffect(() => {
    const check = () => setInstalledWallets(detectInstalledWallets());
    check();

    // Re-check every 2 seconds (wallet extensions may load late)
    const interval = setInterval(check, 2000);

    // Listen for page visibility (wallets may inject on focus)
    const onVisible = () => setTimeout(check, 300);
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const handleConnect = async (walletId: string) => {
    setError(null);
    setConnecting(walletId);
    try {
      await connect(walletId);
      setShowDropdown(false);
    } catch (err: any) {
      console.error("Failed to connect:", err);
      setError(err.message || "Failed to connect. Please try again.");
    } finally {
      setConnecting(null);
    }
  };

  // If connected, show address + network warning
  if (connected && address) {
    const isPreprod = networkId === 0;

    return (
      <div className="relative">
        <button
          onClick={() => setShowDropdown(!showDropdown)}
          className={`btn btn-secondary ${!isPreprod ? "border-yellow-500" : ""}`}
        >
          <span
            className={`w-2 h-2 rounded-full ${isPreprod ? "bg-green-400" : "bg-yellow-400"}`}
          />
          {live ? `🟢 Live · ${live}` : `${address.slice(0, 8)}...${address.slice(-6)}`}
        </button>
        {showDropdown && (
          <div className="absolute right-0 top-full mt-2 w-72 card py-2 z-50">
            <div className="px-3 py-2 text-xs text-[var(--muted-foreground)] font-mono break-all">
              {address}
            </div>
            {!isPreprod && (
              <div className="px-3 py-2 mt-1 text-xs bg-yellow-500/10 border border-yellow-500/30 text-yellow-400 rounded">
                ⚠️ Your wallet is not on Preprod network. Please switch to
                Preprod in your wallet settings.
              </div>
            )}
            <hr className="border-[var(--border)] my-1" />
            <button
              onClick={() => {
                disconnect();
                setShowDropdown(false);
              }}
              className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--accent)] rounded"
            >
              Disconnect
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative">
      <button
        onClick={() => setShowDropdown(!showDropdown)}
        className="btn btn-primary"
      >
        Connect Wallet
      </button>
      {showDropdown && (
        <div className="absolute right-0 top-full mt-2 w-72 card py-2 z-50">
          {error && (
            <div className="px-3 py-2 mb-2 text-xs bg-red-500/10 border border-red-500/30 text-red-400 rounded">
              {error}
            </div>
          )}

          <div className="px-3 py-1 text-xs text-[var(--muted-foreground)] uppercase tracking-wider">
            Live Demo Mode
          </div>
          {(["initiator", "beneficiary"] as const).map((r) => (
            <button
              key={r}
              onClick={() => {
                connectLive(r);
                setShowDropdown(false);
              }}
              className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--accent)] rounded flex items-center gap-2"
            >
              <span>🟢</span>
              {r === "initiator" ? "Demo Live · Initiator (pays)" : "Demo Live · Beneficiary (receives)"}
              <span className="ml-auto text-xs text-emerald-400">Preprod</span>
            </button>
          ))}
          <hr className="border-[var(--border)] my-2" />

          {installedWallets.length > 0 ? (
            <>
              <div className="px-3 py-1 text-xs text-[var(--muted-foreground)] uppercase tracking-wider">
                Detected Wallets
              </div>
              {installedWallets.map((w) => (
                <button
                  key={w.id}
                  onClick={() => handleConnect(w.id)}
                  disabled={connecting !== null}
                  className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--accent)] rounded flex items-center gap-2 disabled:opacity-50"
                >
                  <span>{w.icon}</span>
                  {w.name}
                  {connecting === w.id && (
                    <span className="ml-auto text-xs text-[var(--primary)]">
                      Connecting...
                    </span>
                  )}
                </button>
              ))}
            </>
          ) : (
            <div className="px-3 py-3">
              <div className="text-sm font-medium mb-2">
                No Cardano wallet detected
              </div>
              <p className="text-xs text-[var(--muted-foreground)] mb-3">
                Install a wallet extension to use this app:
              </p>
              <div className="space-y-1">
                {KNOWN_WALLETS.slice(0, 3).map((w) => (
                  <a
                    key={w.id}
                    href={w.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block px-2 py-1.5 text-sm hover:bg-[var(--accent)] rounded flex items-center gap-2"
                  >
                    <span>{w.icon}</span>
                    {w.name}
                    <span className="ml-auto text-xs text-[var(--primary)]">
                      Install ↗
                    </span>
                  </a>
                ))}
              </div>
              <p className="text-xs text-[var(--muted-foreground)] mt-3">
                After installing, reload this page and make sure your wallet is
                set to <strong>Preprod</strong> network.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}