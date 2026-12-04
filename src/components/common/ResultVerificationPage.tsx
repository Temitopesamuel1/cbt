import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  ArrowLeft,
  Award,
  Search,
  Lock
} from 'lucide-react';
import { ResultVerificationRecord, SchoolSettings } from '../../types/cbt';
import { fetchResultVerificationRecord } from '../../services/firebase';
import { computeResultDigest } from '../../utils/security';

interface ResultVerificationPageProps {
  settings: SchoolSettings;
  onNavigateHome: () => void;
}

export const ResultVerificationPage: React.FC<ResultVerificationPageProps> = ({
  settings,
  onNavigateHome
}) => {
  const [codeInput, setCodeInput] = useState<string>(() => {
    try {
      return new URLSearchParams(window.location.search).get('code') || '';
    } catch {
      return '';
    }
  });
  const [sigInput, setSigInput] = useState<string>(() => {
    try {
      return new URLSearchParams(window.location.search).get('sig') || '';
    } catch {
      return '';
    }
  });
  const [loading, setLoading] = useState<boolean>(false);
  const [record, setRecord] = useState<ResultVerificationRecord | null>(null);
  const [checked, setChecked] = useState<boolean>(false);
  const [statusKind, setStatusKind] = useState<'valid' | 'tampered' | 'withheld' | 'not_found' | 'idle'>('idle');

  const runVerify = async (code: string, sig: string) => {
    const cleanCode = code.trim();
    if (!cleanCode) {
      setStatusKind('idle');
      setChecked(false);
      return;
    }
    setLoading(true);
    setChecked(false);
    try {
      const found = await fetchResultVerificationRecord(cleanCode);
      setRecord(found);
      setChecked(true);
      if (!found) {
        setStatusKind('not_found');
        return;
      }
      if (found.withheld) {
        setStatusKind('withheld');
        return;
      }
      const recomputed = computeResultDigest({
        studentId: found.studentId,
        admissionNumber: found.admissionNumber,
        academicSession: found.academicSession,
        term: found.term,
        subjectCount: found.subjectCount,
        grandTotal: found.grandTotal,
        averagePct: found.averagePct
      });
      const expectedSig = found.digest || recomputed;
      if (sig.trim() && sig.trim().toUpperCase() !== expectedSig.toUpperCase()) {
        setStatusKind('tampered');
      } else {
        setStatusKind('valid');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (codeInput) {
      void runVerify(codeInput, sigInput);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleManualSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void runVerify(codeInput, sigInput);
  };

  return (
    <div className="min-h-[82vh] bg-slate-50 py-10 px-4">
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onNavigateHome}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-white border border-slate-300 rounded-xl text-xs font-bold text-slate-700 hover:bg-slate-100 cursor-pointer shadow-xs"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Back to School Portal</span>
          </button>

          <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-1 rounded-lg">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
            <span>Official Transcript Registry</span>
          </span>
        </div>

        <div className="bg-white rounded-3xl border border-slate-200 shadow-lg overflow-hidden">
          <div className="bg-slate-900 text-white px-6 py-6 flex items-center gap-4 border-b-4 border-amber-400">
            <img
              src={settings.schoolLogo || '/school-logo.png'}
              alt={settings.schoolName}
              className="w-12 h-12 rounded-xl bg-white p-1 object-contain shrink-0"
            />
            <div>
              <h1 className="text-lg font-black uppercase tracking-wide">
                {settings.schoolName || "Honey's World High School"}
              </h1>
              <p className="text-xs text-slate-300">
                Tamper-Proof Academic Result & Certificate Verification Portal
              </p>
            </div>
          </div>

          <div className="p-6 sm:p-8 space-y-6">
            <form onSubmit={handleManualSubmit} className="space-y-3 bg-slate-50 border border-slate-200 rounded-2xl p-4">
              <div className="text-xs font-bold text-slate-800">
                Verify by Result Verification Code & Seal Signature
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                    Verification ID
                  </label>
                  <input
                    type="text"
                    required
                    value={codeInput}
                    onChange={(e) => setCodeInput(e.target.value)}
                    placeholder="hwhs_ver_..."
                    className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                    Digital Seal Signature (Optional)
                  </label>
                  <input
                    type="text"
                    value={sigInput}
                    onChange={(e) => setSigInput(e.target.value)}
                    placeholder="e.g. A1B2C3-X9Y8Z7"
                    className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-xl uppercase"
                  />
                </div>
              </div>
              <button
                type="submit"
                disabled={loading}
                className="w-full sm:w-auto px-5 py-2.5 bg-blue-900 hover:bg-blue-950 text-white text-xs font-bold rounded-xl inline-flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Search className="w-3.5 h-3.5" />
                <span>{loading ? 'Checking Registry...' : 'Verify Official Result'}</span>
              </button>
            </form>

            {loading && (
              <div className="p-6 text-center text-xs text-slate-500">
                Validating digital seal against institutional registry...
              </div>
            )}

            {!loading && checked && statusKind === 'valid' && record && (
              <div className="rounded-2xl border-2 border-emerald-400 bg-emerald-50/70 p-6 space-y-4">
                <div className="flex items-start gap-3">
                  <CheckCircle2 className="w-8 h-8 text-emerald-600 shrink-0" />
                  <div>
                    <span className="text-[11px] font-black uppercase tracking-wider text-emerald-800 block">
                      Authentic Institutional Result Verified
                    </span>
                    <h2 className="text-xl font-black text-slate-900 mt-0.5">{record.studentName}</h2>
                    <p className="text-xs font-mono text-slate-600">
                      Admission No: <strong>{record.admissionNumber}</strong> · Class: <strong>{record.classGrade}</strong>
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2">
                  <div className="bg-white rounded-xl border border-emerald-200 p-3">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">Session</span>
                    <strong className="text-xs font-black text-slate-900">{record.academicSession}</strong>
                  </div>
                  <div className="bg-white rounded-xl border border-emerald-200 p-3">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">Term</span>
                    <strong className="text-xs font-black text-slate-900">{record.term}</strong>
                  </div>
                  <div className="bg-white rounded-xl border border-emerald-200 p-3">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">Subjects</span>
                    <strong className="text-xs font-black text-slate-900">{record.subjectCount} Recorded</strong>
                  </div>
                  <div className="bg-white rounded-xl border border-emerald-200 p-3">
                    <span className="text-[10px] font-bold uppercase text-slate-400 block">Term Average</span>
                    <strong className="text-sm font-black text-emerald-700">{record.averagePct.toFixed(1)}%</strong>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-emerald-200 text-[11px] text-emerald-900 font-mono">
                  <span className="inline-flex items-center gap-1">
                    <Award className="w-3.5 h-3.5 text-emerald-700" />
                    Cumulative Total: <strong>{record.grandTotal}</strong>
                  </span>
                  <span>Seal: {record.digest}</span>
                  <span>Issued: {new Date(record.issuedAt).toLocaleDateString()}</span>
                </div>
              </div>
            )}

            {!loading && checked && statusKind === 'withheld' && record && (
              <div className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-6 flex items-start gap-3">
                <Lock className="w-7 h-7 text-amber-700 shrink-0" />
                <div className="space-y-1 text-xs text-amber-950">
                  <div className="font-black text-sm uppercase">Result Currently Withheld by School Administration</div>
                  <p>
                    The record for <strong>{record.studentName}</strong> ({record.admissionNumber}) is currently placed on administrative hold. Please contact the Principal's Office for clearance.
                  </p>
                </div>
              </div>
            )}

            {!loading && checked && statusKind === 'tampered' && record && (
              <div className="rounded-2xl border-2 border-rose-500 bg-rose-50 p-6 flex items-start gap-3">
                <ShieldAlert className="w-7 h-7 text-rose-600 shrink-0" />
                <div className="space-y-1 text-xs text-rose-950">
                  <div className="font-black text-sm uppercase">Digital Seal Mismatch Warning</div>
                  <p>
                    The seal signature provided does not match the official institutional ledger for{' '}
                    <strong>{record.studentName}</strong> ({record.academicSession} · {record.term}). This slip may be outdated or altered. Request a fresh QR printout directly from the portal.
                  </p>
                </div>
              </div>
            )}

            {!loading && checked && statusKind === 'not_found' && (
              <div className="rounded-2xl border-2 border-slate-300 bg-slate-100 p-6 flex items-start gap-3">
                <AlertTriangle className="w-7 h-7 text-amber-600 shrink-0" />
                <div className="space-y-1 text-xs text-slate-800">
                  <div className="font-black text-sm">Verification Record Not Found</div>
                  <p>
                    No official verified result slip matches ID <code className="font-mono font-bold">{codeInput}</code>. Confirm the QR link or ask the school office to re-publish the report sheet.
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
