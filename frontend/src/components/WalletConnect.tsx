import { useState, useEffect, useRef } from "react";
import { useWallet } from "../context/WalletContext";
import { shortAddress } from "../lib/cardano";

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

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for non-secure contexts / older browsers
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={`Copy ${label}`}
      aria-label={`Copy ${label}`}
      onClick={async (e) => {
        e.stopPropagation();
        if (await copyText(value)) {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }
      }}
      className="shrink-0 text-xs px-2 py-1 rounded border border-[var(--border)] hover:bg-[var(--accent)]"
    >
      {copied ? "Copied ✓" : "Copy"}
    </button>
  );
}

export function WalletConnect() {
  const {
    connected,
    connectedAddress,
    connectedPkh,
    connect,
    disconnect,
    networkId,
    live,
    connectLive,
    walletId,
  } = useWallet();
  const [showDropdown, setShowDropdown] = useState(false);
  const [installedWallets, setInstalledWallets] = useState<typeof KNOWN_WALLETS>([]);
  const [error, setError] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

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

  // Close the dropdown when clicking outside of it
  useEffect(() => {
    if (!showDropdown) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setShowDropdown(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [showDropdown]);

  const handleConnect = async (id: string) => {
    setError(null);
    setConnecting(id);
    try {
      await connect(id);
      setShowDropdown(false);
    } catch (err: any) {
      console.error("Failed to connect:", err);
      setError(err.message || "Failed to connect. Please try again.");
    } finally {
      setConnecting(null);
    }
  };

  // Connected: Bech32 address in the header + details in the dropdown
  if (connected) {
    const isPreprod = networkId === 0;
    const roleLabel =
      live === "initiator" ? "Initiator" : live === "beneficiary" ? "Beneficiary" : null;
    const walletName = KNOWN_WALLETS.find((w) => w.id === walletId)?.name ?? walletId;
    const network =
      networkId === 0 ? "Preprod / testnet" : networkId === 1 ? "Mainnet" : "Unknown network";

    return (
      <div className="relative" ref={rootRef}>
        <button
          onClick={() => setShowDropdown(!showDropdown)}
          className={`btn btn-secondary ${!isPreprod ? "border-warning" : ""}`}
          title={connectedAddress ?? undefined}
        >
          <span className={`w-2 h-2 rounded-full ${isPreprod ? "bg-success" : "bg-warning"}`} />
          {live && <span>🟢 {roleLabel}</span>}
          {connectedAddress ? (
            <span className="font-mono">{shortAddress(connectedAddress, 12, 4)}</span>
          ) : (
            !live && <span>Connected</span>
          )}
        </button>
        {showDropdown && (
          <div className="absolute right-0 top-full mt-2 w-80 card py-2 z-50">
            <div className="px-3 pt-1 pb-2 text-xs text-[var(--muted-foreground)]">
              {live ? `Demo Live · ${roleLabel} session` : `${walletName ?? "Wallet"} · ${network}`}
            </div>

            {connectedAddress ? (
              <div className="px-3 pb-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] mb-1">
                  Address (Bech32)
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-sm" title={connectedAddress}>
                    {shortAddress(connectedAddress, 12, 4)}
                  </span>
                  <CopyButton value={connectedAddress} label="address" />
                </div>
              </div>
            ) : (
              <div className="px-3 pb-2 text-xs text-[var(--muted-foreground)]">
                Resolving session address…
              </div>
            )}

            {connectedPkh && (
              <div className="px-3 pb-2">
                <div className="text-[10px] uppercase tracking-wider text-[var(--muted-foreground)] mb-1">
                  Technical · Payment key hash (hex)
                </div>
                <div className="flex items-center gap-2">
                  <span
                    className="font-mono text-xs text-[var(--secondary-foreground)]"
                    title={connectedPkh}
                  >
                    {connectedPkh.slice(0, 10)}…{connectedPkh.slice(-6)}
                  </span>
                  <CopyButton value={connectedPkh} label="PKH" />
                </div>
              </div>
            )}

            {!isPreprod && !live && (
              <div className="px-3 py-2 mt-1 mx-3 text-xs bg-warning/10 border border-warning/30 text-warning rounded">
                ⚠️ Your wallet is not on Preprod network. Please switch to Preprod in your wallet
                settings.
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
    <div className="relative" ref={rootRef}>
      <button onClick={() => setShowDropdown(!showDropdown)} className="btn btn-primary">
        Connect Wallet
      </button>
      {showDropdown && (
        <div className="absolute right-0 top-full mt-2 w-72 card py-2 z-50">
          {error && (
            <div className="px-3 py-2 mb-2 text-xs bg-destructive/10 border border-destructive/30 text-destructive rounded">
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
              {r === "initiator"
                ? "Demo Live · Initiator (pays)"
                : "Demo Live · Beneficiary (receives)"}
              <span className="ml-auto text-xs text-success">Preprod</span>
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
                    <span className="ml-auto text-xs text-[var(--primary)]">Connecting...</span>
                  )}
                </button>
              ))}
            </>
          ) : (
            <div className="px-3 py-3">
              <div className="text-sm font-medium mb-2">No Cardano wallet detected</div>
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
                    <span className="ml-auto text-xs text-[var(--primary)]">Install ↗</span>
                  </a>
                ))}
              </div>
              <p className="text-xs text-[var(--muted-foreground)] mt-3">
                After installing, reload this page and make sure your wallet is set to{" "}
                <strong>Preprod</strong> network.
              </p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
