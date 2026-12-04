import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import {
  Users,
  KeyRound,
  AlertCircle,
  ArrowRight,
  Lock,
  Fingerprint,
  ShieldCheck,
  Eye,
  EyeOff
} from 'lucide-react';
import { SchoolSettings, Student } from '../../types/cbt';
import {
  authenticateParentWithCredentials,
  authenticateByVerifiedPasskey,
  signInParentWithGoogle
} from '../../services/firebase';
import { CampusPhotoBackdrop } from '../common/CampusPhotoBackdrop';
import { soundscape } from '../../services/soundscape';
import {
  getStoredDevicePasskey,
  verifyDevicePasskey,
  StoredDevicePasskey
} from '../../utils/security';

interface ParentLoginProps {
  onLoginSuccess: (ward: Student, wards: Student[]) => void;
  onNavigateToStudent: () => void;
  onNavigateToTeacher: () => void;
  settings?: SchoolSettings;
}

const SAVED_WARDS_KEY = 'hwhs_saved_parent_wards_v1';

interface SavedParentWardRef {
  admissionNumber: string;
  studentName: string;
  classGrade: string;
  lastLoginAt: string;
}

export const ParentLogin: React.FC<ParentLoginProps> = ({
  onLoginSuccess,
  onNavigateToStudent,
  onNavigateToTeacher,
  settings
}) => {
  const [studentIdentifier, setStudentIdentifier] = useState('');
  const [guardianCredential, setGuardianCredential] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [rememberWard, setRememberWard] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [savedWards, setSavedWards] = useState<SavedParentWardRef[]>([]);
  const [savedPasskey] = useState<StoredDevicePasskey | null>(() => getStoredDevicePasskey('parent'));

  useEffect(() => {
    try {
      const raw = localStorage.getItem(SAVED_WARDS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SavedParentWardRef[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setSavedWards(parsed);
          setStudentIdentifier(parsed[0].admissionNumber);
        }
      }
    } catch {}
  }, []);

  const persistRememberedWard = (ward: Student) => {
    try {
      const adm = (ward.admissionNumber || '').toUpperCase();
      const filtered = savedWards.filter(w => w.admissionNumber.toUpperCase() !== adm);
      const entry: SavedParentWardRef = {
        admissionNumber: adm,
        studentName: ward.fullName,
        classGrade: ward.classGrade,
        lastLoginAt: new Date().toISOString()
      };
      const updated = [entry, ...filtered].slice(0, 4);
      setSavedWards(updated);
      localStorage.setItem(SAVED_WARDS_KEY, JSON.stringify(updated));
    } catch {}
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!studentIdentifier.trim()) {
      setError("Please enter your ward's Admission Number, Student Passcode, or Guardian Email.");
      return;
    }
    if (!guardianCredential.trim()) {
      setError('Please enter your Guardian PIN or Registered Parent Phone Number.');
      return;
    }

    setLoading(true);
    try {
      const res = await authenticateParentWithCredentials(studentIdentifier, guardianCredential);
      if (!res.success || !res.ward) {
        setError(res.error || 'Guardian verification failed. Please check the details entered.');
        return;
      }
      if (rememberWard) {
        persistRememberedWard(res.ward);
      }
      onLoginSuccess(res.ward, res.wards && res.wards.length > 0 ? res.wards : [res.ward]);
    } catch {
      setError('Unable to reach the school directory right now. Check internet connectivity and retry.');
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setError(null);
    setGoogleBusy(true);
    try {
      const res = await signInParentWithGoogle();
      if (!res.success || !res.ward) {
        setError(res.error || 'Google Guardian Sign-In failed.');
        return;
      }
      if (rememberWard) {
        persistRememberedWard(res.ward);
      }
      onLoginSuccess(res.ward, res.wards && res.wards.length > 0 ? res.wards : [res.ward]);
    } finally {
      setGoogleBusy(false);
    }
  };

  const handlePasskeyUnlock = async () => {
    if (!savedPasskey) return;
    setError(null);
    setPasskeyBusy(true);
    try {
      const bio = await verifyDevicePasskey('parent');
      if (!bio.success) {
        setError(bio.error || 'Biometric verification cancelled.');
        return;
      }
      const res = await authenticateByVerifiedPasskey('parent', savedPasskey.userId);
      if (res.success && res.student) {
        onLoginSuccess(res.student, [res.student]);
      } else {
        setError(res.error || 'Linked ward record could not be loaded.');
      }
    } finally {
      setPasskeyBusy(false);
    }
  };

  return (
    <div className="relative min-h-[calc(100vh-4rem)] overflow-hidden py-10 px-4 sm:px-6 lg:px-8 flex flex-col items-center justify-center">
      <CampusPhotoBackdrop variant="light" showSceneSwitcher />

      <motion.div
        initial={{ opacity: 0, y: 18, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
        className="relative z-10 max-w-lg w-full space-y-4"
      >
        <div className="bg-white/92 backdrop-blur-md rounded-2xl border border-white/70 shadow-2xl p-6 sm:p-8">
          <div className="text-center space-y-2 mb-6">
            <motion.div
              whileHover={{ scale: 1.07, rotate: -3 }}
              whileTap={{ scale: 0.95 }}
              onClick={() => soundscape.playSfx('spark')}
              className="w-16 h-16 rounded-2xl bg-white p-1.5 flex items-center justify-center mx-auto shadow-md border-2 border-amber-400 overflow-hidden cursor-pointer animate-float-slow"
            >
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
            </motion.div>

            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-900 border border-emerald-200 text-[10px] font-bold uppercase tracking-wider">
              <Users className="w-3 h-3 text-emerald-700" />
              <span>Guardian Family Access</span>
            </div>

            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Parent & Guardian Portal
            </h1>
            <p className="text-xs text-slate-600 max-w-sm mx-auto leading-relaxed">
              Monitor your child&apos;s daily attendance roll-call, term report slips, weekly lesson timetable, and bursary fee receipts in real time.
            </p>
          </div>

          {error && (
            <div className="mb-4 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-800 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {savedWards.length > 0 && (
            <div className="mb-4 space-y-1.5">
              <span className="text-[10px] uppercase font-bold text-slate-500 block">
                Remembered Ward Profiles
              </span>
              <div className="flex flex-wrap gap-1.5">
                {savedWards.map(item => (
                  <button
                    key={item.admissionNumber}
                    type="button"
                    onClick={() => setStudentIdentifier(item.admissionNumber)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border transition-colors cursor-pointer ${
                      studentIdentifier.toUpperCase() === item.admissionNumber.toUpperCase()
                        ? 'bg-slate-900 text-amber-300 border-slate-900'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {item.studentName} · {item.classGrade}
                  </button>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Ward Admission Number, Student Passcode, or Parent Email
              </label>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                <input
                  type="text"
                  required
                  value={studentIdentifier}
                  onChange={e => setStudentIdentifier(e.target.value)}
                  placeholder="e.g. HWHS/2025/001 or PRM-4821"
                  className="w-full pl-10 pr-4 py-2.5 text-sm bg-slate-50 border border-slate-300 rounded-xl font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-900"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1.5">
                Guardian Portal PIN or Registered Parent Phone
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3" />
                <input
                  type={showPin ? 'text' : 'password'}
                  required
                  value={guardianCredential}
                  onChange={e => setGuardianCredential(e.target.value)}
                  placeholder="Enter Guardian PIN or registered phone"
                  className="w-full pl-10 pr-10 py-2.5 text-sm bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-900"
                />
                <button
                  type="button"
                  onClick={() => setShowPin(prev => !prev)}
                  className="absolute right-3 top-2.5 p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label={showPin ? 'Hide credential' : 'Show credential'}
                >
                  {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="text-[10px] text-slate-500 mt-1">
                If a custom Guardian PIN has not been set yet, use the registered Parent Phone Number or Student Passcode (with Admission Number).
              </p>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-600 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={rememberWard}
                onChange={e => setRememberWard(e.target.checked)}
                className="rounded border-slate-300 text-blue-900 focus:ring-blue-900"
              />
              <span>Remember ward identifier on this device</span>
            </label>

            <button
              type="submit"
              disabled={loading || googleBusy || passkeyBusy}
              className="w-full py-3 px-4 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl shadow-md transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <span>{loading ? 'Verifying Guardian Access...' : 'Open Parent / Guardian Portal'}</span>
              <ArrowRight className="w-4 h-4 text-amber-400" />
            </button>
          </form>

          <div className="relative my-5">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-slate-200" />
            </div>
            <div className="relative flex justify-center text-[10px] uppercase font-bold tracking-wider">
              <span className="px-2.5 bg-white text-slate-400">Or Quick Sign In</span>
            </div>
          </div>

          <div className="space-y-2.5">
            <button
              type="button"
              disabled={loading || googleBusy || passkeyBusy}
              onClick={handleGoogleSignIn}
              className="w-full py-2.5 px-4 bg-white hover:bg-slate-50 text-slate-800 border border-slate-300 font-bold text-xs rounded-xl shadow-2xs transition-colors flex items-center justify-center gap-2.5 cursor-pointer disabled:opacity-50"
            >
              <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                <path fill="#4285F4" d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17z" />
                <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24z" />
                <path fill="#FBBC05" d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14z" />
                <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96z" />
              </svg>
              <span>{googleBusy ? 'Connecting Google Account...' : 'Sign in with Linked Guardian Google'}</span>
            </button>

            {savedPasskey && (
              <button
                type="button"
                disabled={loading || googleBusy || passkeyBusy}
                onClick={handlePasskeyUnlock}
                className="w-full py-2.5 px-4 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Fingerprint className="w-4 h-4" />
                <span>
                  {passkeyBusy ? 'Verifying Biometrics...' : `Biometric Unlock (${savedPasskey.displayName})`}
                </span>
              </button>
            )}
          </div>

          <div className="mt-6 pt-4 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
            <button
              type="button"
              onClick={onNavigateToStudent}
              className="font-semibold text-blue-900 hover:underline cursor-pointer"
            >
              Student Portal &rarr;
            </button>
            <div className="flex items-center gap-1 text-emerald-700 font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>View-Only Safe Parent Access</span>
            </div>
            <button
              type="button"
              onClick={onNavigateToTeacher}
              className="font-semibold text-slate-700 hover:underline cursor-pointer"
            >
              Faculty Portal &rarr;
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
