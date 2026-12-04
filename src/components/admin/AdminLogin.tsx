import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import {
  Mail,
  AlertCircle,
  ArrowRight,
  Lock,
  Fingerprint,
  ShieldCheck
} from 'lucide-react';
import {
  verifyAdminLogin,
  signInAdminWithGoogle,
  authenticateByVerifiedPasskey
} from '../../services/firebase';
import { SchoolSettings } from '../../types/cbt';
import { CampusPhotoBackdrop } from '../common/CampusPhotoBackdrop';
import {
  getStoredDevicePasskey,
  verifyDevicePasskey,
  StoredDevicePasskey
} from '../../utils/security';

interface AdminLoginProps {
  onLoginSuccess: (adminEmail: string) => void;
  onNavigateHome: () => void;
  settings?: SchoolSettings;
}

export const AdminLogin: React.FC<AdminLoginProps> = ({ onLoginSuccess, onNavigateHome, settings }) => {
  const [email, setEmail] = useState('');
  const [passcode, setPasscode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [savedPasskey] = useState<StoredDevicePasskey | null>(() => getStoredDevicePasskey('admin'));
  const [lockoutSeconds, setLockoutSeconds] = useState(0);

  useEffect(() => {
    if (lockoutSeconds <= 0) return;
    const t = window.setInterval(() => {
      setLockoutSeconds(prev => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [lockoutSeconds]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanEmail = email.trim().toLowerCase();
    const cleanPass = passcode.trim();

    if (!cleanEmail) {
      setError('Please provide your registered Administrator Email address.');
      return;
    }

    if (!cleanPass) {
      setError('Please enter your administrative security key / password.');
      return;
    }

    setLoading(true);
    try {
      const result = await verifyAdminLogin(cleanEmail, cleanPass);
      if (result.success && result.admin) {
        onLoginSuccess(result.admin.email);
      } else {
        if (result.lockedSeconds) setLockoutSeconds(result.lockedSeconds);
        setError(result.error || 'Authentication failed. Please verify your administrator credentials.');
      }
    } catch {
      setError('Unable to reach authentication service. Check network connection and retry.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleLogin = async () => {
    setError(null);
    setGoogleBusy(true);
    try {
      const res = await signInAdminWithGoogle();
      if (res.success && res.admin) {
        onLoginSuccess(res.admin.email);
      } else {
        setError(res.error || 'Google Sign-In could not verify an authorized Administrator account.');
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const handlePasskeyUnlock = async () => {
    if (!savedPasskey) return;
    setError(null);
    setPasskeyBusy(true);
    try {
      const bio = await verifyDevicePasskey('admin');
      if (!bio.success) {
        setError(bio.error || 'Biometric unlock could not verify this device.');
        return;
      }
      const res = await authenticateByVerifiedPasskey('admin', savedPasskey.userId);
      if (res.success && res.admin) {
        onLoginSuccess(res.admin.email);
      } else {
        setError(res.error || 'Administrator passkey account is inactive.');
      }
    } finally {
      setPasskeyBusy(false);
    }
  };

  return (
    <div className="relative min-h-[calc(100vh-4rem)] bg-slate-950 overflow-hidden py-12 px-4 sm:px-6 lg:px-8 flex flex-col items-center justify-center">
      {/* Large Animated Real-Human Photographic Background Underlayer */}
      <CampusPhotoBackdrop variant="dark" showSceneSwitcher />

      <motion.div
        initial={{ opacity: 0, y: 18, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 max-w-md w-full space-y-6"
      >
        {/* Security Crest */}
        <div className="text-center space-y-2">
          <div className="inline-flex items-center justify-center w-16 h-16 rounded-2xl bg-white p-1.5 border-2 border-amber-400 shadow-xl mb-2 overflow-hidden animate-float-slow">
            <img
              src={(settings?.schoolLogo || '').trim() || '/school-logo.png'}
              alt={settings?.schoolName || 'School Logo'}
              className="w-full h-full object-contain rounded-xl"
              onError={(e) => {
                const img = e.currentTarget;
                if (!img.dataset.fallbackApplied) {
                  img.dataset.fallbackApplied = '1';
                  img.src = '/school-logo.png';
                }
              }}
            />
          </div>
          <h1 className="text-2xl font-black text-white tracking-tight">
            {(settings?.schoolName || "HONEY'S WORLD HIGH SCHOOL").toUpperCase()}
          </h1>
          <p className="text-xs uppercase font-bold tracking-widest text-amber-400">
            Institutional Administration Gate
          </p>
          <p className="text-xs text-slate-300 max-w-sm mx-auto">
            Protected console with verified Google OAuth, encrypted credentials, and audit logging.
          </p>
        </div>

        {/* Card */}
        <div className="bg-slate-900/85 border border-slate-700/80 rounded-2xl shadow-2xl p-6 sm:p-8 backdrop-blur-md space-y-5">
          {error && (
            <div className="p-4 bg-rose-950/60 border border-rose-800 rounded-xl text-rose-300 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <div>
                <strong>Security Alert:</strong> {error}
              </div>
            </div>
          )}

          {/* One-Tap Google Workspace Sign-In & Biometric Passkey */}
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={handleGoogleLogin}
              disabled={googleBusy || loading}
              className="w-full py-3 px-4 bg-white hover:bg-slate-100 text-slate-900 font-bold text-xs rounded-xl shadow-md transition-all flex items-center justify-center gap-2.5 disabled:opacity-50 cursor-pointer"
            >
              <ShieldCheck className="w-4 h-4 text-blue-700" />
              <span>{googleBusy ? 'Verifying Google Account...' : 'Sign In with Verified Google Account'}</span>
            </button>

            {savedPasskey && (
              <button
                type="button"
                onClick={handlePasskeyUnlock}
                disabled={passkeyBusy}
                className="w-full py-2.5 px-4 bg-slate-800 hover:bg-slate-700 text-amber-300 font-bold text-xs rounded-xl border border-amber-500/30 transition-all flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
              >
                <Fingerprint className="w-4 h-4" />
                <span>
                  {passkeyBusy
                    ? 'Verifying Biometrics...'
                    : `Unlock as ${savedPasskey.displayName} (Biometric Passkey)`}
                </span>
              </button>
            )}
          </div>

          <div className="relative flex items-center">
            <div className="flex-1 border-t border-slate-700" />
            <span className="px-3 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              Or Security Key Login
            </span>
            <div className="flex-1 border-t border-slate-700" />
          </div>

          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1.5 flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-amber-400" />
                <span>Administrator Email</span>
              </label>
              <input
                type="email"
                required
                placeholder="admin@honeysworldhigh.edu.ng"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  setError(null);
                }}
                className="w-full px-3.5 py-3 text-sm bg-slate-900 border border-slate-700 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-amber-500"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-300 mb-1.5 flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-amber-400" />
                <span>Administrative Security Key / Password</span>
              </label>
              <input
                type="password"
                required
                placeholder="••••••••••••"
                value={passcode}
                onChange={(e) => {
                  setPasscode(e.target.value);
                  setError(null);
                }}
                className="w-full px-3.5 py-3 text-sm bg-slate-900 border border-slate-700 rounded-xl text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-amber-500"
              />
            </div>

            <button
              type="submit"
              disabled={loading || lockoutSeconds > 0}
              className="w-full py-3.5 px-4 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase tracking-wider rounded-xl shadow-lg transition-all flex items-center justify-center gap-2 disabled:opacity-50 mt-2 active:scale-[0.99] cursor-pointer"
            >
              <span>
                {lockoutSeconds > 0
                  ? `Security Lockout (${lockoutSeconds}s)`
                  : loading
                  ? 'Authenticating...'
                  : 'Unlock Administration Console'}
              </span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="pt-4 border-t border-slate-700/60 flex items-center justify-between text-xs text-slate-400">
            <span className="text-[11px] text-slate-500">Rate-limited & Audited</span>
            <button
              type="button"
              onClick={onNavigateHome}
              className="text-[11px] text-slate-300 hover:text-white cursor-pointer"
            >
              ← Return Home
            </button>
          </div>
        </div>

        <div className="text-center text-[11px] text-slate-400 font-mono">
          Honey's World High School · Hardened Multi-Admin Governance
        </div>
      </motion.div>
    </div>
  );
};
