import React, { useState } from 'react';
import { motion } from 'motion/react';
import {
  KeyRound,
  AlertCircle,
  ArrowRight,
  Lock,
  ShieldCheck,
  Fingerprint
} from 'lucide-react';
import { StaffMember, SchoolSettings } from '../../types/cbt';
import {
  authenticateStaffWithCredentials,
  signInTeacherWithGoogle,
  authenticateByVerifiedPasskey
} from '../../services/firebase';
import { CampusPhotoBackdrop } from '../common/CampusPhotoBackdrop';
import { soundscape } from '../../services/soundscape';
import {
  getStoredDevicePasskey,
  verifyDevicePasskey,
  StoredDevicePasskey
} from '../../utils/security';

interface TeacherLoginProps {
  onLoginSuccess: (staff: StaffMember) => void;
  onNavigateToStudent: () => void;
  settings?: SchoolSettings;
}

export const TeacherLogin: React.FC<TeacherLoginProps> = ({ onLoginSuccess, onNavigateToStudent, settings }) => {
  const [uniqueStaffId, setUniqueStaffId] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [savedPasskey] = useState<StoredDevicePasskey | null>(() => getStoredDevicePasskey('teacher'));

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanInput = uniqueStaffId.trim();
    if (!cleanInput) {
      setError('Please provide your Unique Staff ID or registered Email address.');
      return;
    }

    setLoading(true);
    try {
      const res = await authenticateStaffWithCredentials(cleanInput, password);
      if (!res.success || !res.staff) {
        setError(res.error || 'Authentication denied. Please check your credentials.');
        return;
      }
      onLoginSuccess(res.staff);
    } catch {
      setError('Connection to faculty authentication service failed. Please check your network and retry.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setGoogleBusy(true);
    try {
      const res = await signInTeacherWithGoogle();
      if (res.success && res.staff) {
        onLoginSuccess(res.staff);
      } else {
        setError(res.error || 'Could not match verified Google email to an active Faculty profile.');
      }
    } finally {
      setGoogleBusy(false);
    }
  };

  const handlePasskeySignIn = async () => {
    if (!savedPasskey) return;
    setError(null);
    setPasskeyBusy(true);
    try {
      const bio = await verifyDevicePasskey('teacher');
      if (!bio.success) {
        setError(bio.error || 'Biometric verification cancelled.');
        return;
      }
      const res = await authenticateByVerifiedPasskey('teacher', savedPasskey.userId);
      if (res.success && res.staff) {
        onLoginSuccess(res.staff);
      } else {
        setError(res.error || 'Faculty passkey account unavailable.');
      }
    } finally {
      setPasskeyBusy(false);
    }
  };

  return (
    <div className="relative min-h-[calc(100vh-4rem)] overflow-hidden py-10 px-4 sm:px-6 lg:px-8 flex flex-col items-center justify-center">
      {/* Large Animated Real-Human Photographic Background Underlayer */}
      <CampusPhotoBackdrop variant="light" showSceneSwitcher />

      <motion.div
        initial={{ opacity: 0, y: 18, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 max-w-md w-full space-y-6"
      >
        <div className="bg-white/92 backdrop-blur-md rounded-2xl border border-white/70 shadow-2xl p-6 sm:p-8 space-y-5">
          {/* Header */}
          <div className="flex items-center gap-3 pb-5 border-b border-slate-100">
            <motion.div
              whileHover={{ scale: 1.07, rotate: -3 }}
              whileTap={{ scale: 0.95 }}
              onClick={() => soundscape.playSfx('spark')}
              className="w-12 h-12 rounded-xl bg-white border-2 border-amber-400 p-1 flex items-center justify-center shadow-md overflow-hidden shrink-0 cursor-pointer animate-float-slow"
            >
              <img
                src={(settings?.schoolLogo || '').trim() || '/school-logo.png'}
                alt={settings?.schoolName || 'School Logo'}
                className="w-full h-full object-contain rounded-lg"
                onError={(e) => {
                  const img = e.currentTarget;
                  if (!img.dataset.fallbackApplied) {
                    img.dataset.fallbackApplied = '1';
                    img.src = '/school-logo.png';
                  }
                }}
              />
            </motion.div>
            <div>
              <h1 className="text-xl font-black text-slate-900">Faculty Staff Portal</h1>
              <p className="text-xs text-slate-600">
                Verified teacher examination & curriculum administration
              </p>
            </div>
          </div>

          {error && (
            <div className="p-3.5 bg-rose-50 border border-rose-200 rounded-xl text-rose-800 text-xs flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <strong>Authentication Denied:</strong> {error}
              </div>
            </div>
          )}

          {/* Verified Google & Biometric Passkey Quick Access */}
          <div className="space-y-2">
            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={googleBusy || loading}
              className="w-full py-2.5 px-4 bg-slate-50 hover:bg-slate-100 text-slate-900 font-bold text-xs rounded-xl border border-slate-300 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <ShieldCheck className="w-4 h-4 text-blue-700" />
              <span>{googleBusy ? 'Verifying Google Email...' : 'Sign In with Google (Registered Faculty Email)'}</span>
            </button>

            {savedPasskey && (
              <button
                type="button"
                onClick={handlePasskeySignIn}
                disabled={passkeyBusy}
                className="w-full py-2.5 px-4 bg-amber-50 hover:bg-amber-100 text-amber-950 font-bold text-xs rounded-xl border border-amber-300 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Fingerprint className="w-4 h-4 text-amber-700" />
                <span>
                  {passkeyBusy ? 'Verifying Biometrics...' : `Unlock as ${savedPasskey.displayName} (Biometrics)`}
                </span>
              </button>
            )}
          </div>

          {/* Form */}
          <form onSubmit={handleLogin} className="space-y-4">
            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-slate-400" />
                  <span>Unique Staff ID or Registered Email</span>
                </label>
                <span className="text-[11px] text-slate-500 font-medium">Privacy Protected</span>
              </div>

              <input
                type="text"
                required
                autoFocus
                placeholder="e.g. TCH-1001 or teacher@honeysworld.edu"
                value={uniqueStaffId}
                onChange={(e) => {
                  setUniqueStaffId(e.target.value);
                  setError(null);
                }}
                className="w-full px-3.5 py-3 text-sm sm:text-base font-semibold border-2 border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900 text-slate-900 placeholder:text-xs placeholder:text-slate-400"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="block text-xs font-bold text-slate-700 flex items-center gap-1.5">
                  <Lock className="w-3.5 h-3.5 text-slate-400" />
                  <span>Teacher Password</span>
                </label>
                <span className="text-[10px] text-slate-500">Encrypted Verification</span>
              </div>

              <input
                type="password"
                placeholder="Enter password (leave blank if first time)"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  setError(null);
                }}
                className="w-full px-3.5 py-2.5 text-sm border-2 border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 focus:border-slate-900 text-slate-900 placeholder:text-xs placeholder:text-slate-400"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3.5 px-4 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl shadow-md transition-all flex items-center justify-center gap-2 disabled:opacity-50 active:scale-[0.99] cursor-pointer"
            >
              <span>{loading ? 'Verifying Faculty Credentials...' : 'Authenticate & Enter Staff Portal'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="pt-4 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <span>Student Candidate?</span>
            <button
              onClick={onNavigateToStudent}
              className="font-bold text-blue-900 hover:underline cursor-pointer"
            >
              Student Portal →
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
