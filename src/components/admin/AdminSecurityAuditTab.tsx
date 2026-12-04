import React, { useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  Search,
  LogOut,
  Download,
  Fingerprint,
  Lock,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Users
} from 'lucide-react';
import {
  AdminUser,
  Examination,
  SchoolClass,
  SchoolSettings,
  SecurityAuditLog,
  StaffMember,
  Student,
  Subject,
  Submission
} from '../../types/cbt';
import {
  subscribeSecurityAuditLogs,
  revokeUserSessions,
  recordSecurityAuditLog,
  fetchAssessmentRecords
} from '../../services/firebase';
import {
  isHashedSecret,
  isPasskeySupported,
  getStoredDevicePasskey,
  registerDevicePasskey,
  clearStoredDevicePasskey,
  StoredDevicePasskey
} from '../../utils/security';

interface AdminSecurityAuditTabProps {
  currentAdminEmail: string;
  admins: AdminUser[];
  staffList: StaffMember[];
  students: Student[];
  classes: SchoolClass[];
  subjects: Subject[];
  exams: Examination[];
  submissions: Submission[];
  settings: SchoolSettings;
  showNotification: (msg: string, type?: 'success' | 'error') => void;
}

export const AdminSecurityAuditTab: React.FC<AdminSecurityAuditTabProps> = ({
  currentAdminEmail,
  admins,
  staffList,
  students,
  classes,
  subjects,
  exams,
  submissions,
  settings,
  showNotification
}) => {
  const [logs, setLogs] = useState<SecurityAuditLog[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<'all' | 'auth' | 'exam_security' | 'admin_policy'>('all');
  const [severityFilter, setSeverityFilter] = useState<'all' | 'info' | 'warning' | 'critical'>('all');
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [revokeQuery, setRevokeQuery] = useState('');
  const [exportingBackup, setExportingBackup] = useState(false);

  const currentAdminObj = useMemo(
    () => admins.find(a => a.email.toLowerCase() === currentAdminEmail.toLowerCase()),
    [admins, currentAdminEmail]
  );

  const [devicePasskey, setDevicePasskey] = useState<StoredDevicePasskey | null>(() =>
    getStoredDevicePasskey('admin')
  );
  const [passkeyBusy, setPasskeyBusy] = useState(false);

  useEffect(() => {
    const unsub = subscribeSecurityAuditLogs(setLogs);
    return () => unsub();
  }, []);

  const stats = useMemo(() => {
    const proctoringAlerts = logs.filter(l => l.category === 'exam_security').length;
    const criticalOrWarn = logs.filter(l => l.severity === 'critical' || l.severity === 'warning').length;
    const encryptedAdmins = admins.filter(a => !a.passcode || isHashedSecret(a.passcode)).length;
    const encryptedStaff = staffList.filter(s => !s.password || isHashedSecret(s.password)).length;
    const encryptedStudents = students.filter(s => !s.password || isHashedSecret(s.password)).length;
    const totalAccounts = admins.length + staffList.length + students.length;
    const encryptedCount = encryptedAdmins + encryptedStaff + encryptedStudents;
    return {
      totalEvents: logs.length,
      proctoringAlerts,
      criticalOrWarn,
      encryptedPct: totalAccounts > 0 ? Math.round((encryptedCount / totalAccounts) * 100) : 100
    };
  }, [logs, admins, staffList, students]);

  const filteredLogs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return logs.filter(log => {
      if (categoryFilter !== 'all' && log.category !== categoryFilter) return false;
      if (severityFilter !== 'all' && log.severity !== severityFilter) return false;
      if (!q) return true;
      return (
        log.actorName.toLowerCase().includes(q) ||
        log.actorId.toLowerCase().includes(q) ||
        log.action.toLowerCase().includes(q) ||
        log.details.toLowerCase().includes(q) ||
        (log.targetLabel || '').toLowerCase().includes(q)
      );
    });
  }, [logs, searchQuery, categoryFilter, severityFilter]);

  const revokableUsers = useMemo(() => {
    const q = revokeQuery.trim().toLowerCase();
    const items: Array<{
      kind: 'admin' | 'teacher' | 'student';
      id: string;
      label: string;
      sub: string;
      revokedAt?: string;
    }> = [];

    admins.forEach(a => {
      if (a.email.toLowerCase() === 'fathertemitope@gmail.com') return;
      items.push({
        kind: 'admin',
        id: a.id,
        label: a.fullName,
        sub: `Admin · ${a.email}`,
        revokedAt: a.sessionRevokedBefore
      });
    });
    staffList.forEach(s => {
      items.push({
        kind: 'teacher',
        id: s.id,
        label: s.fullName,
        sub: `Teacher · ${s.uniqueId}`,
        revokedAt: s.sessionRevokedBefore
      });
    });
    students.forEach(stu => {
      items.push({
        kind: 'student',
        id: stu.id,
        label: stu.fullName,
        sub: `Student · ${stu.admissionNumber} (${stu.classGrade})`,
        revokedAt: stu.sessionRevokedBefore
      });
    });

    if (!q) return items.slice(0, 12);
    return items
      .filter(i => i.label.toLowerCase().includes(q) || i.sub.toLowerCase().includes(q))
      .slice(0, 15);
  }, [admins, staffList, students, revokeQuery]);

  const handleForceSignOut = async (
    kind: 'admin' | 'teacher' | 'student',
    id: string,
    label: string
  ) => {
    setRevokingId(`${kind}:${id}`);
    try {
      await revokeUserSessions(kind, id, currentAdminEmail, label);
      showNotification(`All active sessions for "${label}" have been revoked across devices.`);
    } catch {
      showNotification('Failed to revoke user sessions.', 'error');
    } finally {
      setRevokingId(null);
    }
  };

  const handleExportSchoolBackup = async () => {
    setExportingBackup(true);
    try {
      const caRecords = await fetchAssessmentRecords().catch(() => []);
      const backupPayload = {
        exportedAt: new Date().toISOString(),
        exportedBy: currentAdminEmail,
        institution: settings.schoolName,
        academicSession: settings.academicSession,
        currentTerm: settings.currentTerm,
        settings,
        classes,
        subjects,
        administrators: admins.map(({ passcode: _p, ...rest }) => rest),
        staff: staffList.map(({ password: _p, ...rest }) => rest),
        students: students.map(({ password: _p, ...rest }) => rest),
        examinations: exams,
        submissions,
        assessmentRecords: caRecords,
        securityAuditLogs: logs
      };

      const blob = new Blob([JSON.stringify(backupPayload, null, 2)], {
        type: 'application/json;charset=utf-8'
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `hwhs_institutional_backup_${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      void recordSecurityAuditLog({
        actorId: currentAdminEmail,
        actorName: currentAdminObj?.fullName || currentAdminEmail,
        actorRole: currentAdminEmail.toLowerCase() === 'fathertemitope@gmail.com' ? 'super_admin' : 'admin',
        action: 'Full Institutional Backup Exported',
        category: 'admin_policy',
        severity: 'info',
        targetLabel: settings.academicSession,
        details: `Downloaded sanitized JSON backup (${students.length} students, ${staffList.length} staff, ${submissions.length} submissions).`
      });
      showNotification('Full sanitized school backup exported successfully!');
    } catch {
      showNotification('Failed to assemble full backup file.', 'error');
    } finally {
      setExportingBackup(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Security Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <div className="text-[11px] font-bold uppercase text-slate-500 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span>Credential Encryption</span>
          </div>
          <div className="text-2xl font-black text-emerald-700 mt-1">{stats.encryptedPct}%</div>
          <div className="text-[11px] text-slate-500 mt-0.5">Salted SHA-256 protected accounts</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <div className="text-[11px] font-bold uppercase text-slate-500 flex items-center gap-1.5">
            <Lock className="w-4 h-4 text-blue-900" />
            <span>Audit Trail Events</span>
          </div>
          <div className="text-2xl font-black text-slate-900 mt-1">{stats.totalEvents}</div>
          <div className="text-[11px] text-slate-500 mt-0.5">Immutable login & policy log</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <div className="text-[11px] font-bold uppercase text-slate-500 flex items-center gap-1.5">
            <ShieldAlert className="w-4 h-4 text-rose-600" />
            <span>CBT Proctoring Alerts</span>
          </div>
          <div className="text-2xl font-black text-rose-700 mt-1">{stats.proctoringAlerts}</div>
          <div className="text-[11px] text-slate-500 mt-0.5">Tab, clipboard, & shortcut triggers</div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <div className="text-[11px] font-bold uppercase text-slate-500 flex items-center gap-1.5">
            <AlertTriangle className="w-4 h-4 text-amber-600" />
            <span>Warnings & Lockouts</span>
          </div>
          <div className="text-2xl font-black text-amber-700 mt-1">{stats.criticalOrWarn}</div>
          <div className="text-[11px] text-slate-500 mt-0.5">Flagged authentication & exam events</div>
        </div>
      </div>

      {/* Device Passkey Enrollment + Institutional JSON Backup */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
                <Fingerprint className="w-5 h-5 text-emerald-700" />
                <span>Admin Biometric Device Passkey</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Enroll Touch ID, Face ID, or Windows Hello on this browser for fast Admin Console unlock.
              </p>
            </div>
            {devicePasskey && (
              <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200">
                Enrolled
              </span>
            )}
          </div>

          {!isPasskeySupported() ? (
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
              Device biometric passkeys require a secure HTTPS origin and WebAuthn-capable browser.
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={passkeyBusy}
                onClick={async () => {
                  setPasskeyBusy(true);
                  const res = await registerDevicePasskey({
                    portal: 'admin',
                    userId: currentAdminObj?.id || currentAdminEmail,
                    identifier: currentAdminEmail,
                    displayName: currentAdminObj?.fullName || 'School Administrator'
                  });
                  setPasskeyBusy(false);
                  if (res.success) {
                    setDevicePasskey(getStoredDevicePasskey('admin'));
                    showNotification('Admin biometric passkey saved to this device!');
                  } else {
                    showNotification(res.error || 'Could not register passkey.', 'error');
                  }
                }}
                className="px-4 py-2.5 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold rounded-xl cursor-pointer disabled:opacity-50"
              >
                {devicePasskey ? 'Re-register Biometric Passkey' : 'Enable Biometric Passkey on This Device'}
              </button>
              {devicePasskey && (
                <button
                  type="button"
                  onClick={() => {
                    clearStoredDevicePasskey('admin');
                    setDevicePasskey(null);
                    showNotification('Biometric passkey cleared from this browser.');
                  }}
                  className="px-3 py-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-xs font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove</span>
                </button>
              )}
            </div>
          )}
        </div>

        <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
          <div>
            <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
              <Download className="w-5 h-5 text-blue-900" />
              <span>Disaster Recovery Backup Export</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Download an offline snapshot of all classes, subjects, staff, students, exams, submissions, CA records, and audit logs (with credentials redacted).
            </p>
          </div>
          <button
            type="button"
            disabled={exportingBackup}
            onClick={handleExportSchoolBackup}
            className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <Download className="w-4 h-4 text-amber-400" />
            <span>{exportingBackup ? 'Assembling Institutional Backup...' : 'Download Full School JSON Backup'}</span>
          </button>
        </div>
      </div>

      {/* Remote Session Revocation Panel */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
              <Users className="w-5 h-5 text-rose-600" />
              <span>Remote Active Session Revocation</span>
            </h3>
            <p className="text-xs text-slate-500">
              Force immediate sign-out across every phone or computer for any administrator, teacher, or student account.
            </p>
          </div>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={revokeQuery}
              onChange={(e) => setRevokeQuery(e.target.value)}
              placeholder="Search user name, ID, email..."
              className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-xl"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          {revokableUsers.map(item => {
            const busy = revokingId === `${item.kind}:${item.id}`;
            return (
              <div
                key={`${item.kind}-${item.id}`}
                className="flex items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 bg-slate-50/60"
              >
                <div className="min-w-0">
                  <div className="text-xs font-bold text-slate-900 truncate">{item.label}</div>
                  <div className="text-[11px] font-mono text-slate-500 truncate">{item.sub}</div>
                  {item.revokedAt && (
                    <div className="text-[10px] text-amber-700 font-semibold">
                      Revoked {new Date(item.revokedAt).toLocaleTimeString()}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleForceSignOut(item.kind, item.id, item.label)}
                  className="px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-[11px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <LogOut className="w-3 h-3" />
                  <span>{busy ? 'Revoking...' : 'Force Out'}</span>
                </button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Live Immutable Security Audit Stream */}
      <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div>
            <h3 className="text-base font-black text-slate-900 flex items-center gap-2">
              <KeyRound className="w-5 h-5 text-blue-900" />
              <span>Live Immutable Security & Proctoring Audit Log</span>
            </h3>
            <p className="text-xs text-slate-500">
              Append-only ledger recording sign-ins, rate-limit lockouts, CBT proctoring violations, and admin actions.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter audit log..."
                className="pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value as any)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl font-semibold"
            >
              <option value="all">All Categories</option>
              <option value="auth">Authentication</option>
              <option value="exam_security">CBT Proctoring</option>
              <option value="admin_policy">Admin Policy</option>
            </select>

            <select
              value={severityFilter}
              onChange={(e) => setSeverityFilter(e.target.value as any)}
              className="px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-xl font-semibold"
            >
              <option value="all">All Severities</option>
              <option value="info">Info</option>
              <option value="warning">Warning</option>
              <option value="critical">Critical</option>
            </select>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500 bg-slate-50">
                <th className="py-2.5 px-3">Time</th>
                <th className="py-2.5 px-3">Severity</th>
                <th className="py-2.5 px-3">Actor</th>
                <th className="py-2.5 px-3">Event</th>
                <th className="py-2.5 px-3">Details & Device</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-slate-400">
                    No matching security events recorded yet.
                  </td>
                </tr>
              ) : (
                filteredLogs.map(log => (
                  <tr key={log.id} className="hover:bg-slate-50/70">
                    <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 whitespace-nowrap">
                      {new Date(log.timestamp).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold uppercase border ${
                          log.severity === 'critical'
                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                            : log.severity === 'warning'
                            ? 'bg-amber-50 text-amber-800 border-amber-200'
                            : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        }`}
                      >
                        {log.severity === 'info' ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : (
                          <AlertTriangle className="w-3 h-3" />
                        )}
                        {log.severity}
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-bold text-slate-900">{log.actorName}</div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {log.actorRole} · {log.actorId}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 font-bold text-slate-800">{log.action}</td>
                    <td className="py-2.5 px-3 text-slate-600">
                      <div>{log.details}</div>
                      <div className="text-[10px] font-mono text-slate-400 mt-0.5">{log.deviceSummary}</div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
