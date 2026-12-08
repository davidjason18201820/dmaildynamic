import React, { useState } from 'react';
import { CheckCircle2, Download, MonitorDown, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC<{ variant?: 'compact' | 'panel' }> = ({
  variant = 'compact',
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    if (variant === 'panel') {
      return (
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#c6f432]">
          <CheckCircle2 className="w-4 h-4" />
          Installed as Standalone App
        </span>
      );
    }
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
    } else {
      setShowGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        className={
          variant === 'panel'
            ? 'inline-flex items-center gap-2 h-8 px-3.5 rounded-md bg-[#17191d] border border-[#2c2f35] hover:border-[#c6f432]/60 text-[#e8e9eb] text-xs font-medium transition-colors whitespace-nowrap shrink-0'
            : 'inline-flex items-center gap-1.5 h-7 px-2.5 rounded-md border border-[#23262b] bg-[#121316] text-[11px] font-medium text-[#8a8f98] hover:text-[#e8e9eb] transition-colors whitespace-nowrap shrink-0'
        }
      >
        {isInstallable ? (
          <Download className="w-3.5 h-3.5 text-[#c6f432]" />
        ) : (
          <MonitorDown className="w-3.5 h-3.5 text-[#8a8f98]" />
        )}
        <span>{isInstallable ? 'Install App' : isIOS ? 'Install on iOS' : 'Get App'}</span>
      </button>

      {showGuide && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-sm rounded-xl bg-[#121316] border border-[#23262b] hl p-6 shadow-2xl space-y-4 text-xs text-[#e8e9eb]">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-base font-semibold">
                  {isIOS ? 'Install Dmail on iPhone / iPad' : 'Install Dmail Desktop App'}
                </h3>
                <p className="text-[#8a8f98] mt-0.5">
                  Run Dmail in its own standalone window with offline cache &amp; app notifications.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="p-1.5 rounded-lg text-[#5b6068] hover:text-[#e8e9eb]"
                aria-label="Close install instructions"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="space-y-2 text-[#8a8f98] leading-relaxed list-decimal pl-4">
                <li>
                  Tap the <strong className="text-[#e8e9eb]">Share</strong> icon in the Safari toolbar.
                </li>
                <li>
                  Scroll down and tap <strong className="text-[#e8e9eb]">Add to Home Screen</strong>.
                </li>
                <li>
                  Tap <strong className="text-[#e8e9eb]">Add</strong> to launch Dmail like a native app.
                </li>
              </ol>
            ) : (
              <ol className="space-y-2 text-[#8a8f98] leading-relaxed list-decimal pl-4">
                <li>
                  Open Dmail directly in a full Chrome, Edge, or Brave tab.
                </li>
                <li>
                  Click the <strong className="text-[#e8e9eb]">Install icon</strong> in the browser address bar or choose{' '}
                  <strong className="text-[#e8e9eb]">Menu -&gt; Save and share -&gt; Install page as app</strong>.
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full h-9 rounded-md bg-[#c6f432] text-[#0b0c0e] font-semibold"
            >
              Done
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-lg bg-[#17191d] border border-[#f2b33d]/50 px-3.5 py-2 text-xs font-medium text-[#f2b33d] shadow-xl">
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — Viewing cached workspace data</span>
    </div>
  );
};
