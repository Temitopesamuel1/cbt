import React, { useEffect, useMemo, useState } from 'react';
import {
  Users,
  BarChart3,
  CalendarDays,
  Wallet,
  ClipboardCheck,
  Printer,
  Lock,
  CheckCircle2,
  AlertTriangle,
  Receipt,
  Download,
  Coffee,
  Megaphone,
  Award,
  KeyRound,
  Fingerprint,
  Trash2,
  X,
  Save,
  ShieldCheck,
  LogOut,
  TrendingUp
} from 'lucide-react';
import {
  AttendanceRecord,
  CaWeightsConfig,
  ClassTimetable,
  FeePaymentEntry,
  FeeRecord,
  SchoolSettings,
  Student,
  StudentAssessmentRecord,
  Submission,
  TimetableDay,
  calculateGradePoint,
  getAcademicStanding,
  hasTeacherEnteredSubjectScores,
  resolveCaWeights
} from '../../types/cbt';
import {
  subscribeAttendanceRecords,
  subscribeClassTimetables,
  subscribeFeeRecords,
  subscribeStudentAssessmentRecords,
  subscribeStudentSubmissions,
  updateStudentProfile
} from '../../services/firebase';
import { isClassMatch } from '../student/StudentDashboardView';
import { StudentCumulativeTranscript } from '../student/StudentCumulativeTranscript';
import { HwsOfficialResultSlip } from '../common/HwsOfficialResultSlip';
import {
  StoredDevicePasskey,
  clearStoredDevicePasskey,
  getStoredDevicePasskey,
  isPasskeySupported,
  registerDevicePasskey
} from '../../utils/security';

interface ParentPortalProps {
  wards: Student[];
  activeWard: Student;
  onSelectWard: (studentId: string) => void;
  onWardUpdated: (updated: Student) => void;
  settings: SchoolSettings;
  onLogout: () => void;
}

type ParentTab = 'overview' | 'results' | 'attendance' | 'bursary';

export const ParentPortal: React.FC<ParentPortalProps> = ({
  wards,
  activeWard,
  onSelectWard,
  onWardUpdated,
  settings,
  onLogout
}) => {
  const [activeTab, setActiveTab] = useState<ParentTab>('overview');
  const [caRecords, setCaRecords] = useState<StudentAssessmentRecord[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [attendanceRecords, setAttendanceRecords] = useState<AttendanceRecord[]>([]);
  const [classTimetables, setClassTimetables] = useState<ClassTimetable[]>([]);
  const [feeRecords, setFeeRecords] = useState<FeeRecord[]>([]);

  const [selectedSession, setSelectedSession] = useState<string>(
    settings.academicSession || activeWard.academicSession || '2025/2026'
  );
  const [selectedTerm, setSelectedTerm] = useState<string>(settings.currentTerm || '1st Term');
  const [showOfficialSlip, setShowOfficialSlip] = useState<boolean>(false);
  const [showTranscript, setShowTranscript] = useState<boolean>(false);
  const [viewingReceipt, setViewingReceipt] = useState<{ record: FeeRecord; entry: FeePaymentEntry } | null>(null);

  // Guardian contact & PIN settings form
  const [parentNameInput, setParentNameInput] = useState(activeWard.parentName || '');
  const [parentPhoneInput, setParentPhoneInput] = useState(activeWard.parentPhone || activeWard.phoneNumber || '');
  const [parentEmailInput, setParentEmailInput] = useState(activeWard.parentEmail || '');
  const [newParentPin, setNewParentPin] = useState('');
  const [confirmParentPin, setConfirmParentPin] = useState('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [devicePasskey, setDevicePasskey] = useState<StoredDevicePasskey | null>(() =>
    getStoredDevicePasskey('parent')
  );
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyNote, setPasskeyNote] = useState<string | null>(null);

  const caMeta: Required<CaWeightsConfig> = useMemo(
    () => resolveCaWeights(settings.caWeights),
    [settings.caWeights]
  );

  useEffect(() => {
    setParentNameInput(activeWard.parentName || '');
    setParentPhoneInput(activeWard.parentPhone || activeWard.phoneNumber || '');
    setParentEmailInput(activeWard.parentEmail || '');
    setNewParentPin('');
    setConfirmParentPin('');
    setSettingsMsg(null);
    setShowOfficialSlip(false);
  }, [activeWard.id, activeWard.updatedAt]);

  useEffect(() => {
    const unsubCa = subscribeStudentAssessmentRecords(
      activeWard.id,
      activeWard.admissionNumber,
      list => {
        setCaRecords((list || []).filter(hasTeacherEnteredSubjectScores));
      }
    );
    const unsubSubs = subscribeStudentSubmissions(activeWard.id, list => {
      setSubmissions(list || []);
    });
    const unsubAtt = subscribeAttendanceRecords(list => {
      const relevant = (list || []).filter(
        r => isClassMatch(activeWard.classGrade, r.classGrade) && Boolean(r.entries?.[activeWard.id])
      );
      setAttendanceRecords(relevant);
    });
    const unsubTt = subscribeClassTimetables(list => {
      setClassTimetables((list || []).filter(t => isClassMatch(activeWard.classGrade, t.classGrade)));
    });
    const unsubFees = subscribeFeeRecords(list => {
      setFeeRecords((list || []).filter(r => r.studentId === activeWard.id));
    });

    return () => {
      unsubCa();
      unsubSubs();
      unsubAtt();
      unsubTt();
      unsubFees();
    };
  }, [activeWard.id, activeWard.admissionNumber, activeWard.classGrade]);

  const availableSessions = useMemo(() => {
    const set = new Set<string>([
      settings.academicSession || '2025/2026',
      activeWard.academicSession || '2025/2026'
    ]);
    caRecords.forEach(r => {
      if (r.academicSession) set.add(r.academicSession);
    });
    return Array.from(set);
  }, [caRecords, settings.academicSession, activeWard.academicSession]);

  const termCaRecords = useMemo(() => {
    return caRecords.filter(r => {
      if (selectedSession && r.academicSession !== selectedSession) return false;
      if (selectedTerm !== 'All Terms' && r.term !== selectedTerm) return false;
      return true;
    });
  }, [caRecords, selectedSession, selectedTerm]);

  const academicStats = useMemo(() => {
    const unwithheld = activeWard.resultWithheld
      ? []
      : termCaRecords.filter(
          r =>
            !activeWard.withheldSubjectIds?.some(
              w => w.trim().toLowerCase() === r.subjectName.trim().toLowerCase()
            )
        );
    const total = unwithheld.reduce((s, r) => s + (r.totalScore || 0), 0);
    const avg = unwithheld.length > 0 ? Math.round((total / unwithheld.length) * 10) / 10 : 0;
    const gpa =
      unwithheld.length > 0
        ? Math.round(
            (unwithheld.reduce((s, r) => s + calculateGradePoint(r.totalScore || 0), 0) / unwithheld.length) *
              100
          ) / 100
        : 0;
    const standing = getAcademicStanding(gpa);
    return { count: unwithheld.length, avg, gpa, standing };
  }, [termCaRecords, activeWard.resultWithheld, activeWard.withheldSubjectIds]);

  const attendanceSummary = useMemo(() => {
    let present = 0;
    let late = 0;
    let absent = 0;
    let excused = 0;
    const logs = attendanceRecords
      .map(r => {
        const entry = r.entries?.[activeWard.id];
        if (!entry) return null;
        if (entry.status === 'present') present++;
        else if (entry.status === 'late') late++;
        else if (entry.status === 'absent') absent++;
        else if (entry.status === 'excused') excused++;
        return {
          id: r.id,
          date: r.date,
          term: r.term,
          status: entry.status,
          remark: entry.remark || ''
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x))
      .sort((a, b) => b.date.localeCompare(a.date));

    const total = logs.length;
    const rate = total > 0 ? Math.round(((present + late) / total) * 100) : 0;
    return { present, late, absent, excused, total, rate, logs };
  }, [attendanceRecords, activeWard.id]);

  const activeTimetable = useMemo(() => {
    if (classTimetables.length === 0) return null;
    return (
      classTimetables.find(
        t => t.academicSession === settings.academicSession && t.term === settings.currentTerm
      ) || classTimetables[0]
    );
  }, [classTimetables, settings.academicSession, settings.currentTerm]);

  const feeSummary = useMemo(() => {
    const totalBilled = feeRecords.reduce((s, r) => s + (r.totalBilled || 0), 0);
    const totalPaid = feeRecords.reduce((s, r) => s + (r.amountPaid || 0), 0);
    const totalBalance = feeRecords.reduce((s, r) => s + (r.balance || 0), 0);
    const currentFee =
      feeRecords.find(
        r => r.academicSession === settings.academicSession && r.term === settings.currentTerm
      ) || feeRecords[0];
    return { totalBilled, totalPaid, totalBalance, currentFee };
  }, [feeRecords, settings.academicSession, settings.currentTerm]);

  const handleSaveGuardianPreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setSettingsMsg(null);
    if (newParentPin.trim() && newParentPin.trim().length < 4) {
      setSettingsMsg({ type: 'error', text: 'Guardian PIN must be at least 4 characters.' });
      return;
    }
    if (newParentPin.trim() && newParentPin.trim() !== confirmParentPin.trim()) {
      setSettingsMsg({ type: 'error', text: 'Guardian PIN entries do not match.' });
      return;
    }

    setSavingSettings(true);
    try {
      const updates: Partial<Student> = {
        parentName: parentNameInput.trim(),
        parentPhone: parentPhoneInput.trim(),
        parentEmail: parentEmailInput.trim().toLowerCase()
      };
      if (newParentPin.trim()) {
        updates.parentPin = newParentPin.trim();
      }
      const updated = await updateStudentProfile(activeWard.id, updates);
      onWardUpdated({ ...activeWard, ...updated });
      setNewParentPin('');
      setConfirmParentPin('');
      setSettingsMsg({
        type: 'success',
        text: updates.parentPin
          ? 'Guardian details and encrypted PIN updated successfully.'
          : 'Guardian contact preferences saved.'
      });
    } catch {
      setSettingsMsg({ type: 'error', text: 'Could not save guardian preferences right now.' });
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="min-h-[calc(100vh-4rem)] bg-slate-50 py-6 sm:py-8 px-4 sm:px-6 lg:px-8">
      <div className="max-w-7xl mx-auto space-y-6">
        {/* School Announcement Notice */}
        {settings.announcementBanner && (
          <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-950 text-xs flex items-center gap-3 shadow-2xs">
            <Megaphone className="w-4 h-4 text-amber-700 shrink-0" />
            <div className="flex-1 font-medium">
              <strong className="mr-1.5">School Notice ·</strong>
              {settings.announcementBanner}
            </div>
          </div>
        )}

        {/* Sibling Switcher Bar if Guardian has multiple wards linked */}
        {wards.length > 1 && (
          <div className="bg-white rounded-2xl border border-slate-200 p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
            <div className="flex items-center gap-2 text-xs font-bold text-slate-700">
              <Users className="w-4 h-4 text-blue-900" />
              <span>Linked Children ({wards.length}):</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {wards.map(w => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => onSelectWard(w.id)}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors cursor-pointer ${
                    w.id === activeWard.id
                      ? 'bg-slate-900 text-amber-300 shadow-xs'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  {w.fullName} ({w.classGrade})
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Ward Institutional Hero Card */}
        <div className="bg-slate-900 text-white rounded-2xl border border-slate-800 shadow-lg overflow-hidden">
          <div className="p-6 sm:p-8 flex flex-col md:flex-row md:items-center justify-between gap-6">
            <div className="flex items-center gap-4 sm:gap-5">
              {activeWard.passportUrl ? (
                <img
                  src={activeWard.passportUrl}
                  alt={activeWard.fullName}
                  className="w-18 h-18 sm:w-20 sm:h-20 rounded-2xl object-cover border-2 border-amber-400 shadow-md shrink-0"
                />
              ) : (
                <div className="w-18 h-18 sm:w-20 sm:h-20 rounded-2xl bg-blue-900 border-2 border-amber-400 flex items-center justify-center font-black text-2xl text-amber-300 shrink-0">
                  {activeWard.firstName.charAt(0)}
                  {activeWard.surname.charAt(0)}
                </div>
              )}

              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="px-2 py-0.5 rounded bg-amber-400/20 text-amber-300 border border-amber-400/30 text-[10px] font-black uppercase tracking-wider">
                    Parent / Guardian Monitor
                  </span>
                  <span className="text-[11px] font-mono text-slate-300">
                    {activeWard.admissionNumber}
                  </span>
                </div>
                <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
                  {activeWard.fullName}
                </h1>
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-300">
                  <span className="font-bold text-amber-300">{activeWard.classGrade}</span>
                  <span>·</span>
                  <span>{settings.academicSession} ({settings.currentTerm})</span>
                  {activeWard.department && (
                    <>
                      <span>·</span>
                      <span>{activeWard.department}</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="px-4 py-2.5 rounded-xl bg-slate-800 border border-slate-700 text-xs">
                <span className="text-[10px] uppercase font-bold text-slate-400 block">
                  Term Average / GPA
                </span>
                <span className="text-base font-black text-amber-300 font-mono">
                  {activeWard.resultWithheld
                    ? 'Withheld'
                    : academicStats.count > 0
                    ? `${academicStats.avg}% (${academicStats.gpa.toFixed(2)})`
                    : 'Pending'}
                </span>
              </div>
              <button
                type="button"
                onClick={onLogout}
                className="px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-rose-900/60 text-slate-200 hover:text-white border border-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>

          {/* Sub-Tab Bar */}
          <div className="bg-slate-950/60 border-t border-slate-800 px-4 sm:px-8 flex items-center gap-2 overflow-x-auto">
            {[
              { id: 'overview' as const, label: 'Ward Overview', icon: Users },
              { id: 'results' as const, label: 'Results & Report Slip', icon: BarChart3 },
              { id: 'attendance' as const, label: 'Attendance & Timetable', icon: CalendarDays },
              { id: 'bursary' as const, label: 'Bursary & Receipts', icon: Wallet }
            ].map(tab => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`py-3.5 px-3 sm:px-4 text-xs font-bold inline-flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap cursor-pointer ${
                    active
                      ? 'border-amber-400 text-amber-300'
                      : 'border-transparent text-slate-400 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* TAB 1: WARD OVERVIEW */}
        {activeTab === 'overview' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-1.5">
                <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                  <span>Attendance Rate</span>
                  <ClipboardCheck className="w-4 h-4 text-emerald-700" />
                </div>
                <div className="text-2xl font-black font-mono text-slate-900">
                  {attendanceSummary.total > 0 ? `${attendanceSummary.rate}%` : 'No Roll Yet'}
                </div>
                <p className="text-[11px] text-slate-500">
                  {attendanceSummary.present} present · {attendanceSummary.late} late · {attendanceSummary.absent} absent
                </p>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-1.5">
                <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                  <span>Term Academic Avg</span>
                  <TrendingUp className="w-4 h-4 text-blue-800" />
                </div>
                <div className="text-2xl font-black font-mono text-slate-900">
                  {activeWard.resultWithheld
                    ? 'Withheld'
                    : academicStats.count > 0
                    ? `${academicStats.avg}%`
                    : '—'}
                </div>
                <p className="text-[11px] text-slate-500">
                  {academicStats.count} subject(s) graded · {academicStats.standing.badge}
                </p>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-1.5">
                <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                  <span>Bursary Fee Balance</span>
                  <Wallet className="w-4 h-4 text-amber-700" />
                </div>
                <div
                  className={`text-2xl font-black font-mono ${
                    feeSummary.totalBalance > 0 ? 'text-rose-700' : 'text-emerald-700'
                  }`}
                >
                  {feeRecords.length > 0 ? `₦${feeSummary.totalBalance.toLocaleString()}` : 'No Bill'}
                </div>
                <p className="text-[11px] text-slate-500">
                  {feeRecords.length > 0
                    ? `Paid ₦${feeSummary.totalPaid.toLocaleString()} of ₦${feeSummary.totalBilled.toLocaleString()}`
                    : 'Bursary ledger awaiting invoice'}
                </p>
              </div>

              <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-2xs space-y-1.5">
                <div className="flex items-center justify-between text-xs font-bold text-slate-500">
                  <span>Next Term Info</span>
                  <Award className="w-4 h-4 text-blue-900" />
                </div>
                <div className="text-sm font-black text-slate-900 truncate">
                  {settings.nextTermBegins || 'To Be Announced'}
                </div>
                <p className="text-[11px] text-slate-500">
                  {settings.nextTermFees ? `Next Term Fee: ₦${settings.nextTermFees}` : 'Session calendar synced'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Guardian Profile & Security PIN Card */}
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
                <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
                  <KeyRound className="w-4 h-4 text-blue-900" />
                  <div>
                    <h2 className="text-sm font-black text-slate-900 uppercase tracking-wide">
                      Guardian Contact & Portal PIN
                    </h2>
                    <p className="text-[11px] text-slate-500">
                      Set a personal Guardian PIN and link your Google email for instant future access.
                    </p>
                  </div>
                </div>

                {settingsMsg && (
                  <div
                    className={`p-3 rounded-xl text-xs font-bold border flex items-center gap-2 ${
                      settingsMsg.type === 'success'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-rose-50 border-rose-200 text-rose-800'
                    }`}
                  >
                    {settingsMsg.type === 'success' ? (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                    )}
                    <span>{settingsMsg.text}</span>
                  </div>
                )}

                <form onSubmit={handleSaveGuardianPreferences} className="space-y-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Parent / Guardian Name</label>
                      <input
                        type="text"
                        value={parentNameInput}
                        onChange={e => setParentNameInput(e.target.value)}
                        placeholder="e.g. Mr. / Mrs. Adebayo"
                        className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-900"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Guardian Phone</label>
                      <input
                        type="tel"
                        value={parentPhoneInput}
                        onChange={e => setParentPhoneInput(e.target.value)}
                        placeholder="+234 800 000 0000"
                        className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-900"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Linked Guardian Email (for Google Sign-In)</label>
                    <input
                      type="email"
                      value={parentEmailInput}
                      onChange={e => setParentEmailInput(e.target.value)}
                      placeholder="parent@gmail.com"
                      className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-900"
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">
                        {activeWard.parentPin ? 'Change Guardian PIN' : 'Set Guardian PIN (Min 4 chars)'}
                      </label>
                      <input
                        type="password"
                        value={newParentPin}
                        onChange={e => setNewParentPin(e.target.value)}
                        placeholder={activeWard.parentPin ? 'Leave blank to keep' : 'Create PIN'}
                        className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-900"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Confirm PIN</label>
                      <input
                        type="password"
                        value={confirmParentPin}
                        onChange={e => setConfirmParentPin(e.target.value)}
                        placeholder="Repeat PIN"
                        className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-slate-50 focus:outline-none focus:ring-2 focus:ring-blue-900"
                      />
                    </div>
                  </div>

                  <div className="pt-1 flex justify-end">
                    <button
                      type="submit"
                      disabled={savingSettings}
                      className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5 text-amber-300" />
                      <span>{savingSettings ? 'Saving...' : 'Save Guardian Preferences'}</span>
                    </button>
                  </div>
                </form>

                {isPasskeySupported() && (
                  <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold text-emerald-950 inline-flex items-center gap-1.5">
                        <Fingerprint className="w-4 h-4 text-emerald-700" />
                        <span>Biometric Guardian Unlock</span>
                      </span>
                      {devicePasskey?.userId === activeWard.id && (
                        <span className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded bg-emerald-700 text-white">
                          Active
                        </span>
                      )}
                    </div>
                    {passkeyNote && <p className="text-[11px] font-bold text-blue-900">{passkeyNote}</p>}
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={passkeyBusy}
                        onClick={async () => {
                          setPasskeyBusy(true);
                          setPasskeyNote(null);
                          const res = await registerDevicePasskey({
                            portal: 'parent',
                            userId: activeWard.id,
                            identifier: activeWard.admissionNumber,
                            displayName: `${activeWard.fullName} (Guardian)`
                          });
                          setPasskeyBusy(false);
                          if (res.success) {
                            setDevicePasskey(getStoredDevicePasskey('parent'));
                            setPasskeyNote('Biometric passkey saved on this phone/browser.');
                          } else {
                            setPasskeyNote(res.error || 'Passkey registration cancelled.');
                          }
                        }}
                        className="flex-1 py-1.5 px-3 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-[11px] rounded-lg cursor-pointer"
                      >
                        {devicePasskey?.userId === activeWard.id
                          ? 'Re-register Face ID / Fingerprint'
                          : 'Enable Fingerprint / Face ID Unlock'}
                      </button>
                      {devicePasskey?.userId === activeWard.id && (
                        <button
                          type="button"
                          onClick={() => {
                            clearStoredDevicePasskey('parent');
                            setDevicePasskey(null);
                            setPasskeyNote('Passkey cleared from this device.');
                          }}
                          className="p-1.5 bg-white border border-rose-200 text-rose-600 rounded-lg hover:bg-rose-50 cursor-pointer"
                          title="Remove Passkey"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Recent Roll Call & Recent CBT Performance Snapshot */}
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-5">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <div>
                    <h2 className="text-sm font-black text-slate-900 uppercase tracking-wide">
                      Recent Attendance & CBT Activity
                    </h2>
                    <p className="text-[11px] text-slate-500">
                      Latest classroom roll calls and completed computer-based assessments.
                    </p>
                  </div>
                  <ShieldCheck className="w-5 h-5 text-emerald-700" />
                </div>

                <div className="space-y-3 text-xs">
                  <div className="font-bold text-slate-700 text-[11px] uppercase">Latest Roll-Call Entries</div>
                  {attendanceSummary.logs.length === 0 ? (
                    <p className="text-slate-400 italic">No attendance records marked yet.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {attendanceSummary.logs.slice(0, 4).map(log => (
                        <div
                          key={log.id}
                          className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 border border-slate-200"
                        >
                          <span className="font-mono font-bold text-slate-800">{log.date}</span>
                          <span className="text-slate-500">{log.term}</span>
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-black uppercase border ${
                              log.status === 'present'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                : log.status === 'late'
                                ? 'bg-amber-50 text-amber-900 border-amber-300'
                                : log.status === 'excused'
                                ? 'bg-blue-50 text-blue-800 border-blue-200'
                                : 'bg-rose-50 text-rose-800 border-rose-200'
                            }`}
                          >
                            {log.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-3 text-xs pt-2 border-t border-slate-100">
                  <div className="font-bold text-slate-700 text-[11px] uppercase">Recent CBT Assessments</div>
                  {submissions.length === 0 ? (
                    <p className="text-slate-400 italic">No CBT exam sittings recorded yet.</p>
                  ) : (
                    <div className="space-y-1.5">
                      {submissions.slice(0, 4).map(sub => {
                        const withheld =
                          activeWard.resultWithheld ||
                          activeWard.withheldSubjectIds?.some(
                            w => w.trim().toLowerCase() === (sub.subject || '').trim().toLowerCase()
                          );
                        return (
                          <div
                            key={sub.id}
                            className="flex items-center justify-between px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 gap-2"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate">{sub.subject}</div>
                              <div className="text-[10px] text-slate-500 truncate">{sub.examTitle}</div>
                            </div>
                            <span className="font-mono font-black text-blue-900 shrink-0">
                              {withheld ? 'Withheld' : `${sub.percentage}%`}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: RESULTS & OFFICIAL REPORT CARD */}
        {activeTab === 'results' && (
          <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
              <div>
                <h2 className="text-xl font-black text-slate-900">Academic Broadsheet & Report Slip</h2>
                <p className="text-xs text-slate-500">
                  Inspect continuous assessment marks or print the verified 2-page terminal report sheet.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedSession}
                  onChange={e => setSelectedSession(e.target.value)}
                  className="text-xs font-bold text-slate-800 bg-slate-100 px-3 py-2 rounded-xl border border-slate-200"
                >
                  {availableSessions.map(s => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
                <select
                  value={selectedTerm}
                  onChange={e => setSelectedTerm(e.target.value)}
                  className="text-xs font-bold text-slate-800 bg-slate-100 px-3 py-2 rounded-xl border border-slate-200"
                >
                  <option value="1st Term">1st Term</option>
                  <option value="2nd Term">2nd Term</option>
                  <option value="3rd Term">3rd Term</option>
                  <option value="All Terms">All Terms</option>
                </select>
                {!activeWard.resultWithheld && (
                  <button
                    type="button"
                    onClick={() => setShowOfficialSlip(prev => !prev)}
                    className="px-4 py-2 bg-blue-900 hover:bg-blue-950 text-white font-bold text-xs rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Printer className="w-4 h-4 text-amber-300" />
                    <span>{showOfficialSlip ? 'Show Score Table' : 'Print 2-Page Report Sheet'}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowTranscript(prev => !prev)}
                  className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs rounded-xl cursor-pointer"
                >
                  {showTranscript ? 'Hide Transcript' : 'Cumulative Transcript'}
                </button>
              </div>
            </div>

            {activeWard.resultWithheld ? (
              <div className="text-center py-12 border-2 border-rose-200 bg-rose-50/40 rounded-2xl space-y-3 p-6">
                <Lock className="w-10 h-10 mx-auto text-rose-500" />
                <h3 className="text-base font-black text-slate-900 uppercase">Terminal Result Withheld</h3>
                <p className="text-xs text-slate-600 max-w-md mx-auto">
                  {activeWard.fullName}&apos;s terminal results are currently withheld by School Administration.
                  {activeWard.withheldReason ? ` Reason: ${activeWard.withheldReason}` : ''}
                </p>
              </div>
            ) : showOfficialSlip ? (
              <HwsOfficialResultSlip
                student={activeWard}
                settings={settings}
                academicSession={selectedSession}
                term={(selectedTerm !== 'All Terms' ? selectedTerm : settings.currentTerm || '1st Term') as any}
                isEditable={false}
                usePrintPortal={true}
                onClose={() => setShowOfficialSlip(false)}
              />
            ) : (
              <div className="space-y-6">
                {termCaRecords.length === 0 ? (
                  <div className="p-8 text-center rounded-xl border border-dashed border-slate-200 text-xs text-slate-400">
                    No continuous assessment scores recorded yet for {selectedSession} ({selectedTerm}).
                  </div>
                ) : (
                  <div className="overflow-x-auto border border-slate-200 rounded-xl">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-100 text-slate-700 font-bold uppercase text-[10px]">
                        <tr>
                          <th className="py-3 px-4">Subject</th>
                          <th className="py-3 px-3 text-center">{caMeta.assignmentLabel} ({caMeta.assignmentMax})</th>
                          <th className="py-3 px-3 text-center">{caMeta.firstCaLabel} ({caMeta.firstCaMax})</th>
                          <th className="py-3 px-3 text-center">{caMeta.secondCaLabel} ({caMeta.secondCaMax})</th>
                          <th className="py-3 px-3 text-center">{caMeta.examLabel} ({caMeta.examMax})</th>
                          <th className="py-3 px-3 text-center">Total (100)</th>
                          <th className="py-3 px-3 text-center">Grade</th>
                          <th className="py-3 px-4">Remark</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {termCaRecords.map(r => {
                          const subjWithheld = activeWard.withheldSubjectIds?.some(
                            w => w.trim().toLowerCase() === r.subjectName.trim().toLowerCase()
                          );
                          const firstCa =
                            typeof r.firstCaScore === 'number' && r.firstCaScore > 0
                              ? r.firstCaScore
                              : r.testScore ?? r.firstCaScore ?? 0;
                          const secondCa =
                            typeof r.secondCaScore === 'number' && r.secondCaScore > 0
                              ? r.secondCaScore
                              : r.projectScore ?? r.secondCaScore ?? 0;
                          return (
                            <tr key={r.id} className="hover:bg-slate-50">
                              <td className="py-3 px-4 font-bold text-slate-900">
                                {r.subjectName}
                                <span className="block text-[10px] text-slate-400 font-normal">{r.term}</span>
                              </td>
                              {subjWithheld ? (
                                <td colSpan={7} className="py-3 px-4 text-center text-rose-700 font-bold bg-rose-50/50">
                                  Subject Result Temporarily Withheld
                                </td>
                              ) : (
                                <>
                                  <td className="py-3 px-3 text-center font-mono">{r.assignmentScore ?? '-'}</td>
                                  <td className="py-3 px-3 text-center font-mono">{firstCa ?? '-'}</td>
                                  <td className="py-3 px-3 text-center font-mono">{secondCa ?? '-'}</td>
                                  <td className="py-3 px-3 text-center font-mono">{r.examScore ?? '-'}</td>
                                  <td className="py-3 px-3 text-center font-mono font-black text-blue-900">
                                    {r.totalScore ?? 0}
                                  </td>
                                  <td className="py-3 px-3 text-center font-bold">{r.grade || '—'}</td>
                                  <td className="py-3 px-4 text-slate-600">{r.remark || r.teacherComment || '—'}</td>
                                </>
                              )}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {showTranscript && (
                  <div className="pt-4 border-t border-slate-200">
                    <StudentCumulativeTranscript student={activeWard} records={caRecords} settings={settings} />
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 3: ATTENDANCE & TIMETABLE */}
        {activeTab === 'attendance' && (
          <div className="space-y-6">
            <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
                <div>
                  <h2 className="text-xl font-black text-slate-900">
                    Daily Attendance Register · {activeWard.classGrade}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Live morning roll-call status recorded by faculty for {activeWard.fullName}.
                  </p>
                </div>
                <div className="px-4 py-2 rounded-xl bg-slate-900 text-white text-center">
                  <span className="text-[10px] uppercase font-bold text-slate-300 block">Attendance Rate</span>
                  <span className="text-xl font-black font-mono text-amber-300">
                    {attendanceSummary.total > 0 ? `${attendanceSummary.rate}%` : '—'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200">
                  <span className="text-[10px] font-bold uppercase text-emerald-700 block">Present</span>
                  <span className="text-xl font-black font-mono text-emerald-900">{attendanceSummary.present}</span>
                </div>
                <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200">
                  <span className="text-[10px] font-bold uppercase text-amber-700 block">Late</span>
                  <span className="text-xl font-black font-mono text-amber-900">{attendanceSummary.late}</span>
                </div>
                <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200">
                  <span className="text-[10px] font-bold uppercase text-rose-700 block">Absent</span>
                  <span className="text-xl font-black font-mono text-rose-900">{attendanceSummary.absent}</span>
                </div>
                <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200">
                  <span className="text-[10px] font-bold uppercase text-blue-700 block">Excused</span>
                  <span className="text-xl font-black font-mono text-blue-900">{attendanceSummary.excused}</span>
                </div>
              </div>

              {attendanceSummary.logs.length === 0 ? (
                <div className="p-6 text-center rounded-xl border border-dashed border-slate-200 text-xs text-slate-400">
                  No roll-call entries recorded yet for {activeWard.classGrade}.
                </div>
              ) : (
                <div className="overflow-x-auto border border-slate-200 rounded-xl">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase font-bold text-slate-500">
                      <tr>
                        <th className="py-2.5 px-4">Date</th>
                        <th className="py-2.5 px-4">Term</th>
                        <th className="py-2.5 px-4">Status</th>
                        <th className="py-2.5 px-4">Teacher Remark</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {attendanceSummary.logs.slice(0, 25).map(log => (
                        <tr key={log.id}>
                          <td className="py-2.5 px-4 font-mono font-bold text-slate-900">{log.date}</td>
                          <td className="py-2.5 px-4 text-slate-600">{log.term}</td>
                          <td className="py-2.5 px-4">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-black uppercase border ${
                                log.status === 'present'
                                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                                  : log.status === 'late'
                                  ? 'bg-amber-50 text-amber-900 border-amber-300'
                                  : log.status === 'excused'
                                  ? 'bg-blue-50 text-blue-800 border-blue-200'
                                  : 'bg-rose-50 text-rose-800 border-rose-200'
                              }`}
                            >
                              {log.status}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 text-slate-500">{log.remark || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
                <div>
                  <h2 className="text-xl font-black text-slate-900">
                    Weekly Monday–Friday Timetable · {activeWard.classGrade}
                  </h2>
                  <p className="text-xs text-slate-500">Published classroom period schedule for your ward&apos;s cohort.</p>
                </div>
                {activeTimetable && (
                  <span className="text-xs font-mono font-bold text-slate-600 bg-slate-100 px-3 py-1 rounded-lg">
                    {activeTimetable.academicSession} · {activeTimetable.term}
                  </span>
                )}
              </div>

              {!activeTimetable || activeTimetable.slots.length === 0 ? (
                <div className="p-8 text-center rounded-xl border border-dashed border-slate-200 text-xs text-slate-400">
                  Timetable has not been published for {activeWard.classGrade} yet.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
                  {(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'] as TimetableDay[]).map(day => {
                    const daySlots = activeTimetable.slots
                      .filter(s => s.day === day)
                      .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''));
                    return (
                      <div key={day} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                        <div className="font-black text-xs text-slate-900 border-b border-slate-200 pb-1.5">
                          {day}
                        </div>
                        {daySlots.length === 0 ? (
                          <p className="text-[11px] text-slate-400 italic">No periods</p>
                        ) : (
                          <div className="space-y-2">
                            {daySlots.map(slot => (
                              <div
                                key={slot.id}
                                className={`p-2.5 rounded-lg border text-xs ${
                                  slot.isBreak
                                    ? 'bg-amber-50 border-amber-200 text-amber-950'
                                    : 'bg-white border-slate-200 text-slate-900'
                                }`}
                              >
                                <div className="font-bold flex items-center gap-1">
                                  {slot.isBreak && <Coffee className="w-3 h-3 text-amber-700 shrink-0" />}
                                  <span className="truncate">{slot.subjectName}</span>
                                </div>
                                <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                                  {slot.startTime} – {slot.endTime}
                                </div>
                                {(slot.teacherName || slot.room) && (
                                  <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                                    {[slot.teacherName, slot.room].filter(Boolean).join(' · ')}
                                  </div>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 4: BURSARY & RECEIPTS */}
        {activeTab === 'bursary' && (
          <div className="bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
            <div className="pb-4 border-b border-slate-100">
              <h2 className="text-xl font-black text-slate-900">Bursary Fee Ledger & Official Receipts</h2>
              <p className="text-xs text-slate-500">
                Inspect billed term fees, confirmed payments, outstanding balances, and download printable receipts for {activeWard.fullName}.
              </p>
            </div>

            {feeRecords.length === 0 ? (
              <div className="p-10 text-center rounded-xl border border-dashed border-slate-200 text-xs text-slate-400 space-y-2">
                <Receipt className="w-8 h-8 mx-auto text-slate-300" />
                <div className="font-bold text-slate-700">No Fee Invoices Issued Yet</div>
                <p>When the School Bursar generates invoices for {activeWard.classGrade}, they will appear here automatically.</p>
              </div>
            ) : (
              <div className="space-y-4">
                {feeRecords.map(rec => (
                  <div key={rec.id} className="rounded-2xl border border-slate-200 p-5 space-y-4 bg-slate-50/40">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="font-black text-slate-900 text-sm">
                          {rec.academicSession} · {rec.term} ({rec.classGrade})
                        </div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          Tuition: ₦{rec.tuitionAmount.toLocaleString()} · Other Fees: ₦{rec.otherFeesAmount.toLocaleString()}
                          {rec.discountAmount ? ` · Waiver: -₦${rec.discountAmount.toLocaleString()}` : ''}
                        </div>
                      </div>
                      <span
                        className={`px-3 py-1 rounded-lg text-xs font-black uppercase border ${
                          rec.status === 'paid'
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : rec.status === 'waived'
                            ? 'bg-blue-50 text-blue-800 border-blue-200'
                            : rec.status === 'partial'
                            ? 'bg-amber-50 text-amber-900 border-amber-300'
                            : 'bg-rose-50 text-rose-800 border-rose-200'
                        }`}
                      >
                        {rec.status === 'paid' ? 'Cleared in Full' : rec.status}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-3 text-xs">
                      <div className="p-3 rounded-xl bg-white border border-slate-200">
                        <span className="text-[10px] uppercase font-bold text-slate-400 block">Total Billed</span>
                        <span className="font-mono font-black text-slate-900 text-sm">₦{rec.totalBilled.toLocaleString()}</span>
                      </div>
                      <div className="p-3 rounded-xl bg-white border border-emerald-200">
                        <span className="text-[10px] uppercase font-bold text-emerald-700 block">Paid to Date</span>
                        <span className="font-mono font-black text-emerald-800 text-sm">₦{rec.amountPaid.toLocaleString()}</span>
                      </div>
                      <div className="p-3 rounded-xl bg-white border border-rose-200">
                        <span className="text-[10px] uppercase font-bold text-rose-700 block">Balance Due</span>
                        <span className="font-mono font-black text-rose-800 text-sm">₦{rec.balance.toLocaleString()}</span>
                      </div>
                    </div>

                    {rec.paymentHistory && rec.paymentHistory.length > 0 && (
                      <div className="space-y-2">
                        <div className="text-[11px] font-bold uppercase text-slate-500">Confirmed Payment Receipts</div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                          {rec.paymentHistory.map(entry => (
                            <div key={entry.id} className="p-3 rounded-xl bg-white border border-slate-200 flex items-center justify-between gap-2 text-xs">
                              <div>
                                <div className="font-mono font-black text-blue-900">{entry.receiptNumber}</div>
                                <div className="text-[11px] text-slate-600">
                                  ₦{entry.amount.toLocaleString()} · {entry.method} · {new Date(entry.paidAt).toLocaleDateString()}
                                </div>
                              </div>
                              <button
                                type="button"
                                onClick={() => setViewingReceipt({ record: rec, entry })}
                                className="px-2.5 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-900 border border-blue-200 rounded-lg font-bold text-[11px] inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Printer className="w-3 h-3" />
                                <span>Receipt</span>
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Printable Official Bursary Receipt Modal */}
      {viewingReceipt && (
        <div className="fixed inset-0 z-70 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden my-6">
            <div className="bg-slate-900 text-white px-5 py-4 flex items-center justify-between border-b-2 border-amber-400 no-print">
              <div className="flex items-center gap-2">
                <Receipt className="w-4 h-4 text-amber-300" />
                <h3 className="font-bold text-sm">Official Bursary School Fees Receipt</h3>
              </div>
              <button
                type="button"
                onClick={() => setViewingReceipt(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <div className="flex items-center justify-between border-b border-slate-200 pb-3">
                <div>
                  <div className="font-black text-sm text-slate-900 uppercase">
                    {settings.schoolName || "Honey's World High School"}
                  </div>
                  <div className="text-[11px] text-slate-500">{settings.address || 'Gaa Ajanaku, Ilorin'}</div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] uppercase font-bold text-slate-400">Receipt No</div>
                  <div className="font-mono font-black text-blue-900">{viewingReceipt.entry.receiptNumber}</div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 p-3 rounded-xl bg-slate-50 border border-slate-200">
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-bold block">Student</span>
                  <strong>{viewingReceipt.record.studentName}</strong>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-bold block">Admission No</span>
                  <strong className="font-mono">{viewingReceipt.record.admissionNumber}</strong>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-bold block">Class & Term</span>
                  <strong>{viewingReceipt.record.classGrade} · {viewingReceipt.record.term}</strong>
                </div>
                <div>
                  <span className="text-[10px] uppercase text-slate-400 font-bold block">Date Paid</span>
                  <strong className="font-mono">{new Date(viewingReceipt.entry.paidAt).toLocaleString()}</strong>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl divide-y divide-slate-100">
                <div className="px-3.5 py-2 flex justify-between">
                  <span className="text-slate-600">Total Term Bill</span>
                  <span className="font-mono font-bold">₦{viewingReceipt.record.totalBilled.toLocaleString()}</span>
                </div>
                <div className="px-3.5 py-2 flex justify-between bg-emerald-50">
                  <span className="font-bold text-emerald-900">Amount Paid ({viewingReceipt.entry.method})</span>
                  <span className="font-mono font-black text-emerald-900">₦{viewingReceipt.entry.amount.toLocaleString()}</span>
                </div>
                <div className="px-3.5 py-2 flex justify-between">
                  <span className="text-slate-600">Outstanding Balance</span>
                  <span className={`font-mono font-black ${viewingReceipt.record.balance > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>
                    ₦{viewingReceipt.record.balance.toLocaleString()}
                  </span>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 no-print">
                <button
                  type="button"
                  onClick={() => {
                    const { record, entry } = viewingReceipt;
                    const txt = [
                      (settings.schoolName || "HONEY'S WORLD HIGH SCHOOL").toUpperCase(),
                      'OFFICIAL SCHOOL FEES RECEIPT',
                      `Receipt: ${entry.receiptNumber}`,
                      `Student: ${record.studentName} (${record.admissionNumber})`,
                      `Class: ${record.classGrade} | ${record.academicSession} (${record.term})`,
                      `Paid: NGN ${entry.amount.toLocaleString()} (${entry.method})`,
                      `Balance: NGN ${record.balance.toLocaleString()}`,
                      `Issued By: ${entry.recordedBy}`
                    ].join('\n');
                    const blob = new Blob([txt], { type: 'text/plain;charset=utf-8;' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = `${entry.receiptNumber}.txt`;
                    document.body.appendChild(a);
                    a.click();
                    document.body.removeChild(a);
                    URL.revokeObjectURL(url);
                  }}
                  className="px-3.5 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download</span>
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Receipt</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
