import React, { useState } from 'react';
import {
  Download,
  Smartphone,
  Monitor,
  X,
  Share,
  PlusSquare,
  Copy,
  Check,
  AlertCircle
} from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

export const PWAInstallButton: React.FC<{ className?: string; label?: string }> = ({
  className = '',
  label = 'Download App'
}) => {
  const { isInstallable, isInstalled, isIOS, isIOSNonSafari, isAndroid, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handlePrimaryClick = async () => {
    if (isInstallable) {
      const ok = await install();
      if (!ok) {
        setShowGuideModal(true);
      }
      return;
    }
    setShowGuideModal(true);
  };

  const appUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyOrShare = async () => {
    try {
      if (navigator.share) {
        await navigator.share({
          title: "Honey's World High School CBT App",
          text: "Install Honey's World High School CBT & Campus Chat App on your phone:",
          url: appUrl
        });
        return;
      }
    } catch {
      // Fallback to copy
    }
    try {
      await navigator.clipboard.writeText(appUrl);
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 2500);
    } catch {}
  };

  return (
    <>
      <button
        type="button"
        onClick={handlePrimaryClick}
        className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-xs font-black shadow-xs transition-all cursor-pointer active:scale-95 ${className}`}
        title="Download and install Honey's World CBT App on iPhone, Android, or PC"
      >
        {isIOS ? (
          <Smartphone className="w-3.5 h-3.5 shrink-0" />
        ) : (
          <Download className="w-3.5 h-3.5 shrink-0" />
        )}
        <span className="hidden sm:inline">{label}</span>
        <span className="sm:hidden">Install</span>
      </button>

      {showGuideModal && (
        <div
          className="fixed inset-0 z-[70] bg-slate-950/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowGuideModal(false)}
        >
          <div
            className="bg-white rounded-2xl max-w-md w-full p-5 shadow-2xl border border-slate-200 text-slate-900 space-y-4 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <img
                  src="/pwa-192x192.png"
                  alt="HWHS CBT"
                  className="w-10 h-10 rounded-xl border border-slate-200 object-contain bg-white p-0.5"
                />
                <div>
                  <h3 className="font-black text-sm text-slate-900">Install App on Your Phone or PC</h3>
                  <p className="text-[11px] text-slate-500">Works on iPhone, iPad, Android & Windows/Mac</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="text-slate-400 hover:text-slate-700 p-1.5 rounded-lg hover:bg-slate-100 cursor-pointer"
                aria-label="Close install instructions"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOSNonSafari && (
              <div className="p-3 bg-amber-50 border border-amber-300 rounded-xl text-xs text-amber-950 flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong className="font-bold block">Opened inside Chrome or WhatsApp on iPhone?</strong>
                  Tap the <strong>Safari icon</strong> or Share button and select <strong>Open in Safari</strong> first so iOS lets you add the app directly to your Home Screen.
                </div>
              </div>
            )}

            {/* iPhone / iPad Section (Always prominent or first on iOS) */}
            <div className={`p-3.5 rounded-xl border space-y-2 text-xs ${isIOS ? 'bg-blue-50 border-blue-300' : 'bg-slate-50 border-slate-200'}`}>
              <div className="flex items-center gap-2 font-black text-slate-900">
                <Smartphone className="w-4 h-4 text-blue-900" />
                <span>iPhone & iPad (Safari)</span>
              </div>
              <div className="space-y-1.5 text-slate-700">
                <div className="flex items-start gap-2">
                  <span className="font-bold text-blue-900">1.</span>
                  <span className="flex items-center gap-1 flex-wrap">
                    Tap the <strong>Share</strong> icon (<Share className="w-3.5 h-3.5 inline text-blue-700" />) at the bottom of Safari.
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="font-bold text-blue-900">2.</span>
                  <span className="flex items-center gap-1 flex-wrap">
                    Scroll down and tap <strong>Add to Home Screen</strong> (<PlusSquare className="w-3.5 h-3.5 inline text-blue-700" />).
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <span className="font-bold text-blue-900">3.</span>
                  <span>Tap <strong>Add</strong> at the top-right corner. The app icon installs immediately!</span>
                </div>
              </div>
            </div>

            {/* Android Section */}
            <div className={`p-3.5 rounded-xl border space-y-1.5 text-xs ${isAndroid ? 'bg-emerald-50 border-emerald-300' : 'bg-slate-50 border-slate-200'}`}>
              <div className="flex items-center gap-2 font-black text-slate-900">
                <Smartphone className="w-4 h-4 text-emerald-700" />
                <span>Android Phones (Chrome, Edge, Samsung)</span>
              </div>
              <p className="text-slate-700 leading-relaxed">
                Tap the browser menu (<strong>⋮</strong>) at the top-right and select <strong>Install app</strong> or <strong>Add to Home screen</strong>.
              </p>
            </div>

            {/* Desktop Section */}
            <div className="p-3.5 rounded-xl border bg-slate-50 border-slate-200 space-y-1.5 text-xs">
              <div className="flex items-center gap-2 font-black text-slate-900">
                <Monitor className="w-4 h-4 text-slate-700" />
                <span>Laptop & Desktop (Chrome / Edge)</span>
              </div>
              <p className="text-slate-700 leading-relaxed">
                Click the <strong>Install App</strong> icon on the right side of the address bar, or open Menu (<strong>⋮</strong>) → <strong>Cast, save, and share</strong> → <strong>Install page as app</strong>.
              </p>
            </div>

            {/* Play Store APK / AAB Ready Section */}
            <div className="p-3.5 rounded-xl border bg-blue-50/70 border-blue-200 space-y-1 text-xs">
              <div className="font-black text-blue-950">Google Play Store Android APK Ready</div>
              <p className="text-slate-700 leading-relaxed">
                Configured with Play Store package <span className="font-mono font-bold">com.honeysworld.cbtportal</span>, Digital Asset Links (<span className="font-mono">/.well-known/assetlinks.json</span>), Bubblewrap <span className="font-mono">twa-manifest.json</span>, and Capacitor Android config for signed <span className="font-mono">.apk</span> / <span className="font-mono">.aab</span> export.
              </p>
            </div>

            {/* Share / Copy App Link to Phone */}
            <div className="pt-1 flex flex-col sm:flex-row gap-2">
              <button
                type="button"
                onClick={handleCopyOrShare}
                className="flex-1 py-2.5 px-3 bg-slate-100 hover:bg-slate-200 text-slate-900 font-bold text-xs rounded-xl flex items-center justify-center gap-1.5 cursor-pointer"
              >
                {copiedUrl ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                <span>{copiedUrl ? 'App Link Copied!' : 'Share / Copy Link to Phone'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="sm:w-28 py-2.5 px-4 bg-blue-900 hover:bg-blue-800 text-white font-bold text-xs rounded-xl cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
