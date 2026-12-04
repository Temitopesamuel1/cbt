import React, { useState, useEffect } from 'react';
import { motion } from 'motion/react';
import {
  KeyRound,
  AlertCircle,
  ArrowRight,
  Mail,
  Lock,
  Fingerprint,
  ShieldCheck
} from 'lucide-react';
import { Student, SavedStudentLogin, SchoolSettings } from '../../types/cbt';
import {
  authenticateStudentWithCredentials,
  authenticateByVerifiedPasskey
} from '../../services/firebase';
import { CampusPhotoBackdrop } from '../common/CampusPhotoBackdrop';
import { soundscape } from '../../services/soundscape';
import {
  getStoredDevicePasskey,
  verifyDevicePasskey,
  StoredDevicePasskey
} from '../../utils/security';

interface StudentLoginProps {
  onLoginSuccess: (student: Student) => void;
  onNavigateToTeacher: () => void;
  settings?: SchoolSettings;
}

export const StudentLogin: React.FC<StudentLoginProps> = ({ onLoginSuccess, onNavigateToTeacher, settings }) => {
  const [loginMode, setLoginMode] = useState<'passcode' | 'email'>('passcode');
  const [studentCodeOrId, setStudentCodeOrId] = useState('');
  const [studentEmail, setStudentEmail] = useState('');
  const [studentPassword, setStudentPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [savedLogins, setSavedLogins] = useState<SavedStudentLogin[]>([]);
  const [savedPasskey] = useState<StoredDevicePasskey | null>(() => getStoredDevicePasskey('student'));

  useEffect(() => {
    try {
      const stored =
        localStorage.getItem('prime_edutech_saved_students') ||
        localStorage.getItem('prime_cbt_saved_student_logins');
      if (stored) {
        const parsed: SavedStudentLogin[] = JSON.parse(stored);
        setSavedLogins(parsed);
        if (parsed.length > 0) {
          setStudentCodeOrId(parsed[0].accessCode || parsed[0].admissionNumber);
        }
      }
    } catch {}
  }, []);

  const saveLoginToDevice = (student: Student) => {
    try {
      const studentCode = (student.accessCode || student.admissionNumber).toUpperCase();
      const currentSaved = savedLogins.filter(
        s => (s.accessCode || s.admissionNumber).toUpperCase() !== studentCode
      );
      const newEntry: SavedStudentLogin = {
        admissionNumber: student.admissionNumber,
        firstName: student.firstName,
        fullName: student.fullName,
        classGrade: student.classGrade,
        accessCode: student.accessCode || student.admissionNumber,
        lastLoginAt: new Date().toISOString()
      };
      const updated = [newEntry, ...currentSaved].slice(0, 5);
      setSavedLogins(updated);
      localStorage.setItem('prime_edutech_saved_students', JSON.stringify(updated));
    } catch {}
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    let identifier = '';
    let password = '';

    if (loginMode === 'passcode') {
      identifier = studentCodeOrId.trim();
      if (!identifier) {
        setError('Please enter your unique Student Passcode or Admission Number.');
        return;
      }
    } else {
      identifier = studentEmail.trim();
      password = studentPassword.trim();
      if (!identifier) {
        setError('Please enter your connected email address.');
        return;
      }
      if (!password) {
        setError('Please enter your personal security password.');
        return;
      }
    }

    setLoading(true);
    try {
      const res = await authenticateStudentWithCredentials(identifier, password || undefined);
      if (!res.success || !res.student) {
        setError(res.error || 'Authentication failed. Please verify your credentials.');
        return;
      }

      if (rememberMe) saveLoginToDevice(res.student);
      onLoginSuccess(res.student);
    } catch {
      setError('Unable to authenticate at this moment. Please check network connection and retry.');
    } finally {
      setLoading(false);
    }
  };

  const handlePasskeyUnlock = async () => {
    if (!savedPasskey) return;
    setError(null);
    setPasskeyBusy(true);
    try {
      const bio = await verifyDevicePasskey('student');
      if (!bio.success) {
        setError(bio.error || 'Biometric verification cancelled.');
        return;
      }
      const res = await authenticateByVerifiedPasskey('student', savedPasskey.userId);
      if (res.success && res.student) {
        onLoginSuccess(res.student);
      } else {
        setError(res.error || 'Student biometric profile unavailable.');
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
        className="relative z-10 max-w-lg w-full space-y-4"
      >
        <div className="bg-white/92 backdrop-blur-md rounded-2xl border border-white/70 shadow-2xl p-6 sm:p-8">
          {/* Header */}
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
            <h1 className="text-2xl font-black text-slate-900 tracking-tight">
              Student Information Portal
            </h1>
            <p className="text-xs text-slate-600 max-w-sm mx-auto">
              Protected portal for CBT examinations, live Continuous Assessment grades, and official transcripts.
            </p>
          </div>

          {savedPasskey && (
            <button
              type="button"
              onClick={handlePasskeyUnlock}
              disabled={passkeyBusy}
              className="w-full mb-4 py-2.5 px-4 bg-blue-50 hover:bg-blue-100 text-blue-950 font-bold text-xs rounded-xl border border-blue-200 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <Fingerprint className="w-4 h-4 text-blue-700" />
              <span>
                {passkeyBusy ? 'Verifying Biometrics...' : `Quick Sign-In as ${savedPasskey.displayName} (Biometrics)`}
              </span>
            </button>
          )}

          {/* Authentication Mode Switcher */}
          <div className="grid grid-cols-2 p-1 bg-slate-100 rounded-xl mb-6">
            <button
              type="button"
              onClick={() => {
                setLoginMode('passcode');
                setError(null);
              }}
              className={`py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                loginMode === 'passcode'
                  ? 'bg-white text-blue-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <KeyRound className="w-3.5 h-3.5 text-blue-800" />
              <span>Passcode / Admission No</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setLoginMode('email');
                setError(null);
              }}
              className={`py-2 text-xs font-bold rounded-lg transition-all flex items-center justify-center gap-1.5 cursor-pointer ${
                loginMode === 'email'
                  ? 'bg-white text-blue-950 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Mail className="w-3.5 h-3.5 text-blue-800" />
              <span>Connected Email</span>
            </button>
          </div>

          {error && (
            <div className="mb-6 p-4 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-start gap-3">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <strong className="block font-bold">Authentication Notice</strong>
                <span>{error}</span>
              </div>
            </div>
          )}

          <form onSubmit={handleLogin} className="space-y-4">
            {loginMode === 'passcode' ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-700 block">
                    Student Passcode or Admission No
                  </label>
                  <span className="inline-flex items-center gap-1 text-[10px] font-bold text-emerald-700">
                    <ShieldCheck className="w-3 h-3" /> Privacy Locked
                  </span>
                </div>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                  <input
                    type="text"
                    required
                    placeholder="e.g. PRM-4821 or STU/2025/001"
                    value={studentCodeOrId}
                    onChange={e => {
                      setStudentCodeOrId(e.target.value);
                      setError(null);
                    }}
                    className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-300 text-sm font-mono font-bold tracking-wider focus:outline-none focus:ring-2 focus:ring-blue-900"
                  />
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="space-y-1">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-700 block">
                    Connected Email Address
                  </label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                    <input
                      type="email"
                      required
                      placeholder="e.g. student@school.edu.ng"
                      value={studentEmail}
                      onChange={e => {
                        setStudentEmail(e.target.value);
                        setError(null);
                      }}
                      className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-900"
                    />
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="text-xs font-bold uppercase tracking-wider text-slate-700 block">
                    Security Password
                  </label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
                    <input
                      type="password"
                      required
                      placeholder="••••••••"
                      value={studentPassword}
                      onChange={e => {
                        setStudentPassword(e.target.value);
                        setError(null);
                      }}
                      className="w-full pl-10 pr-4 py-3 rounded-xl border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-900"
                    />
                  </div>
                </div>
              </div>
            )}

            <div className="flex items-center justify-between text-xs pt-1">
              <label className="flex items-center gap-2 text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={rememberMe}
                  onChange={e => setRememberMe(e.target.checked)}
                  className="rounded text-blue-900 focus:ring-blue-900"
                />
                <span>Remember on this browser</span>
              </label>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 bg-blue-900 hover:bg-blue-950 text-white font-bold text-sm rounded-xl transition-colors shadow-sm flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
            >
              <span>{loading ? 'Authenticating...' : 'Sign Into Student Portal'}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </form>

          <div className="mt-6 pt-6 border-t border-slate-100 text-center">
            <span className="text-xs text-slate-500">Are you a faculty instructor? </span>
            <button
              onClick={onNavigateToTeacher}
              className="text-xs text-blue-900 font-bold hover:underline cursor-pointer"
            >
              Teacher & Staff Portal →
            </button>
          </div>
        </div>
      </motion.div>
    </div>
  );
};
