import React, { useState, useEffect, useMemo } from 'react';
import {
  ClipboardCheck,
  Calendar,
  Users,
  CheckCircle2,
  Clock,
  XCircle,
  AlertCircle,
  Save,
  Download,
  Search
} from 'lucide-react';
import {
  AttendanceRecord,
  AttendanceStatus,
  SchoolClass,
  Student,
  StudentAttendanceEntry
} from '../../types/cbt';
import {
  buildAttendanceRecordId,
  saveAttendanceRecord,
  subscribeAttendanceRecords
} from '../../services/firebase';

interface AttendanceRegisterManagerProps {
  classes: SchoolClass[];
  students: Student[];
  currentUserName: string;
  academicSession: string;
  currentTerm: '1st Term' | '2nd Term' | '3rd Term';
  showNotification: (text: string, type?: 'success' | 'error') => void;
}

const getTodayIsoDate = (): string => {
  const now = new Date();
  const yr = now.getFullYear();
  const mo = String(now.getMonth() + 1).padStart(2, '0');
  const da = String(now.getDate()).padStart(2, '0');
  return `${yr}-${mo}-${da}`;
};

const normalizeClassKey = (v?: string) => (v || '').trim().toUpperCase().replace(/\s+/g, ' ');

export const AttendanceRegisterManager: React.FC<AttendanceRegisterManagerProps> = ({
  classes,
  students,
  currentUserName,
  academicSession,
  currentTerm,
  showNotification
}) => {
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayIsoDate());
  const [selectedClass, setSelectedClass] = useState<string>(() => classes[0]?.code || 'SS 1');
  const [selectedSession, setSelectedSession] = useState<string>(academicSession || '2025/2026');
  const [selectedTerm, setSelectedTerm] = useState<'1st Term' | '2nd Term' | '3rd Term'>(
    currentTerm || '1st Term'
  );
  const [searchQuery, setSearchQuery] = useState('');
  const [allRecords, setAllRecords] = useState<AttendanceRecord[]>([]);
  const [draftEntries, setDraftEntries] = useState<Record<string, StudentAttendanceEntry>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (classes.length > 0 && !classes.some(c => normalizeClassKey(c.code) === normalizeClassKey(selectedClass))) {
      setSelectedClass(classes[0].code);
    }
  }, [classes, selectedClass]);

  useEffect(() => {
    const unsub = subscribeAttendanceRecords(records => {
      setAllRecords(records || []);
    });
    return () => unsub();
  }, []);

  const classStudents = useMemo(() => {
    const target = normalizeClassKey(selectedClass);
    return students
      .filter(s => s.status !== 'graduated' && normalizeClassKey(s.classGrade) === target)
      .sort((a, b) => (a.fullName || '').localeCompare(b.fullName || ''));
  }, [students, selectedClass]);

  const activeRecordId = useMemo(
    () => buildAttendanceRecordId(selectedDate, selectedClass, selectedSession, selectedTerm),
    [selectedDate, selectedClass, selectedSession, selectedTerm]
  );

  const existingSavedRecord = useMemo(
    () => allRecords.find(r => r.id === activeRecordId) || null,
    [allRecords, activeRecordId]
  );

  // Sync draft entries whenever date/class/session/term or saved record changes
  useEffect(() => {
    const next: Record<string, StudentAttendanceEntry> = {};
    const savedEntries = existingSavedRecord?.entries || {};
    classStudents.forEach(stu => {
      const saved = savedEntries[stu.id];
      next[stu.id] = saved
        ? { ...saved }
        : {
            studentId: stu.id,
            studentName: stu.fullName,
            admissionNumber: stu.admissionNumber,
            status: 'present',
            remark: ''
          };
    });
    setDraftEntries(next);
  }, [activeRecordId, existingSavedRecord, classStudents]);

  const displayedStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return classStudents;
    return classStudents.filter(
      s =>
        s.fullName.toLowerCase().includes(q) ||
        s.admissionNumber.toLowerCase().includes(q)
    );
  }, [classStudents, searchQuery]);

  const stats = useMemo(() => {
    const values = Object.values(draftEntries);
    const present = values.filter(e => e.status === 'present').length;
    const late = values.filter(e => e.status === 'late').length;
    const absent = values.filter(e => e.status === 'absent').length;
    const excused = values.filter(e => e.status === 'excused').length;
    const total = classStudents.length;
    const attendedRate = total > 0 ? Math.round(((present + late) / total) * 100) : 0;
    return { total, present, late, absent, excused, attendedRate };
  }, [draftEntries, classStudents.length]);

  const handleSetStatus = (stu: Student, status: AttendanceStatus) => {
    setDraftEntries(prev => ({
      ...prev,
      [stu.id]: {
        studentId: stu.id,
        studentName: stu.fullName,
        admissionNumber: stu.admissionNumber,
        status,
        remark: prev[stu.id]?.remark || ''
      }
    }));
  };

  const handleSetRemark = (stu: Student, remark: string) => {
    setDraftEntries(prev => ({
      ...prev,
      [stu.id]: {
        studentId: stu.id,
        studentName: stu.fullName,
        admissionNumber: stu.admissionNumber,
        status: prev[stu.id]?.status || 'present',
        remark
      }
    }));
  };

  const handleMarkAll = (status: AttendanceStatus) => {
    const next: Record<string, StudentAttendanceEntry> = {};
    classStudents.forEach(stu => {
      next[stu.id] = {
        studentId: stu.id,
        studentName: stu.fullName,
        admissionNumber: stu.admissionNumber,
        status,
        remark: draftEntries[stu.id]?.remark || ''
      };
    });
    setDraftEntries(next);
  };

  const handleSaveRollCall = async () => {
    if (!selectedDate || !selectedClass) {
      showNotification('Please select a date and class cohort first.', 'error');
      return;
    }
    if (classStudents.length === 0) {
      showNotification(`No active students enrolled in ${selectedClass} to mark.`, 'error');
      return;
    }

    setSaving(true);
    try {
      const record: AttendanceRecord = {
        id: activeRecordId,
        date: selectedDate,
        classGrade: selectedClass,
        academicSession: selectedSession,
        term: selectedTerm,
        markedBy: currentUserName,
        entries: draftEntries,
        updatedAt: new Date().toISOString()
      };
      await saveAttendanceRecord(record);
      showNotification(
        `Roll call saved for ${selectedClass} (${selectedDate}) — ${stats.present} Present, ${stats.late} Late, ${stats.absent} Absent.`
      );
    } catch (err: any) {
      showNotification(err?.message || 'Could not save attendance record.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleExportCsv = () => {
    if (classStudents.length === 0) return;
    const headers = ['Date', 'Class', 'Session', 'Term', 'Admission Number', 'Student Name', 'Status', 'Remark'];
    const rows = classStudents.map(stu => {
      const entry = draftEntries[stu.id];
      return [
        `"${selectedDate}"`,
        `"${selectedClass}"`,
        `"${selectedSession}"`,
        `"${selectedTerm}"`,
        `"${stu.admissionNumber}"`,
        `"${stu.fullName}"`,
        `"${entry?.status || 'present'}"`,
        `"${(entry?.remark || '').replace(/"/g, '""')}"`
      ].join(',');
    });
    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `attendance_${selectedClass.replace(/\s+/g, '_')}_${selectedDate}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const classHistory = useMemo(() => {
    return allRecords
      .filter(r => normalizeClassKey(r.classGrade) === normalizeClassKey(selectedClass))
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      .slice(0, 12);
  }, [allRecords, selectedClass]);

  return (
    <div className="space-y-6">
      <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 border-b border-slate-100">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-900 text-[11px] font-bold border border-emerald-200 uppercase tracking-wide mb-1">
              <ClipboardCheck className="w-3.5 h-3.5 text-emerald-700" />
              <span>Digital Attendance Register</span>
            </div>
            <h2 className="text-xl font-black text-slate-900">Daily Class Roll-Call & Punctuality Log</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Mark daily class attendance and sync live punctuality summaries directly to each student&apos;s portal.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleMarkAll('present')}
              disabled={classStudents.length === 0}
              className="px-3 py-2 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 text-xs font-bold rounded-xl cursor-pointer disabled:opacity-40"
            >
              Mark All Present
            </button>
            <button
              type="button"
              onClick={handleExportCsv}
              disabled={classStudents.length === 0}
              className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-xl inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>
            <button
              type="button"
              onClick={handleSaveRollCall}
              disabled={saving || classStudents.length === 0}
              className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white text-xs font-bold rounded-xl inline-flex items-center gap-1.5 shadow-sm cursor-pointer disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{saving ? 'Saving Roll Call...' : existingSavedRecord ? 'Update Roll Call' : 'Save Roll Call'}</span>
            </button>
          </div>
        </div>

        {/* Selectors */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Roll-Call Date</label>
            <div className="relative">
              <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="w-full pl-9 pr-3 py-2 text-xs font-mono font-bold bg-slate-50 border border-slate-300 rounded-xl"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Class Cohort</label>
            <select
              value={selectedClass}
              onChange={(e) => setSelectedClass(e.target.value)}
              className="w-full px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-300 rounded-xl cursor-pointer"
            >
              {classes.map(c => (
                <option key={c.id} value={c.code}>
                  {c.name} ({c.code})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Academic Session</label>
            <select
              value={selectedSession}
              onChange={(e) => setSelectedSession(e.target.value)}
              className="w-full px-3 py-2 text-xs font-mono font-bold bg-slate-50 border border-slate-300 rounded-xl cursor-pointer"
            >
              {['2024/2025', '2025/2026', '2026/2027', '2027/2028'].map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Term</label>
            <select
              value={selectedTerm}
              onChange={(e) => setSelectedTerm(e.target.value as '1st Term' | '2nd Term' | '3rd Term')}
              className="w-full px-3 py-2 text-xs font-bold bg-slate-50 border border-slate-300 rounded-xl cursor-pointer"
            >
              <option value="1st Term">1st Term</option>
              <option value="2nd Term">2nd Term</option>
              <option value="3rd Term">3rd Term</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-600 mb-1">Filter Student</label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Name or admission no..."
                className="w-full pl-9 pr-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl"
              />
            </div>
          </div>
        </div>

        {/* Metrics Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 text-xs">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
            <span className="text-[10px] uppercase font-bold text-slate-500 block">Enrolled</span>
            <span className="text-lg font-black text-slate-900 font-mono">{stats.total}</span>
          </div>
          <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
            <span className="text-[10px] uppercase font-bold text-emerald-700 block">Present</span>
            <span className="text-lg font-black text-emerald-900 font-mono">{stats.present}</span>
          </div>
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
            <span className="text-[10px] uppercase font-bold text-amber-700 block">Late</span>
            <span className="text-lg font-black text-amber-900 font-mono">{stats.late}</span>
          </div>
          <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
            <span className="text-[10px] uppercase font-bold text-rose-700 block">Absent</span>
            <span className="text-lg font-black text-rose-900 font-mono">{stats.absent}</span>
          </div>
          <div className="p-3 rounded-xl bg-blue-50 border border-blue-200">
            <span className="text-[10px] uppercase font-bold text-blue-700 block">Excused</span>
            <span className="text-lg font-black text-blue-900 font-mono">{stats.excused}</span>
          </div>
          <div className="p-3 rounded-xl bg-slate-900 text-white">
            <span className="text-[10px] uppercase font-bold text-slate-300 block">Daily Rate</span>
            <span className="text-lg font-black text-amber-300 font-mono">{stats.attendedRate}%</span>
          </div>
        </div>

        {existingSavedRecord && (
          <div className="px-3.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 flex items-center justify-between gap-2">
            <span className="font-semibold">
              Saved register loaded for <strong>{selectedClass}</strong> on <strong>{selectedDate}</strong> (marked by {existingSavedRecord.markedBy}).
            </span>
            <span className="text-[10px] font-mono text-emerald-700">
              Updated {new Date(existingSavedRecord.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </span>
          </div>
        )}

        {/* Roll-Call Table */}
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-[10px] uppercase font-bold text-slate-500">
              <tr>
                <th className="py-3 px-4">#</th>
                <th className="py-3 px-4">Candidate & Admission No</th>
                <th className="py-3 px-4">Attendance Status</th>
                <th className="py-3 px-4">Teacher Remark (Optional)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {displayedStudents.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-10 text-center text-slate-400">
                    <Users className="w-8 h-8 mx-auto text-slate-300 mb-2" />
                    No active students found in {selectedClass}.
                  </td>
                </tr>
              ) : (
                displayedStudents.map((stu, idx) => {
                  const entry = draftEntries[stu.id];
                  const status: AttendanceStatus = entry?.status || 'present';
                  return (
                    <tr key={stu.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-mono text-slate-400 font-bold">{idx + 1}</td>
                      <td className="py-2.5 px-4">
                        <div className="font-bold text-slate-900">{stu.fullName}</div>
                        <div className="text-[10px] font-mono text-slate-500">{stu.admissionNumber}</div>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(
                            [
                              { id: 'present', label: 'Present', icon: CheckCircle2, activeCls: 'bg-emerald-600 text-white border-emerald-600' },
                              { id: 'late', label: 'Late', icon: Clock, activeCls: 'bg-amber-500 text-slate-950 border-amber-500' },
                              { id: 'absent', label: 'Absent', icon: XCircle, activeCls: 'bg-rose-600 text-white border-rose-600' },
                              { id: 'excused', label: 'Excused', icon: AlertCircle, activeCls: 'bg-blue-700 text-white border-blue-700' }
                            ] as const
                          ).map(opt => {
                            const Icon = opt.icon;
                            const isSelected = status === opt.id;
                            return (
                              <button
                                key={opt.id}
                                type="button"
                                onClick={() => handleSetStatus(stu, opt.id)}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border inline-flex items-center gap-1 cursor-pointer transition-colors ${
                                  isSelected
                                    ? opt.activeCls
                                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-100'
                                }`}
                              >
                                <Icon className="w-3 h-3" />
                                <span>{opt.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        <input
                          type="text"
                          placeholder="e.g. Medical note, morning assembly..."
                          value={entry?.remark || ''}
                          onChange={(e) => handleSetRemark(stu, e.target.value)}
                          className="w-full min-w-[180px] px-2.5 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg"
                        />
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recent Roll-Call History */}
      {classHistory.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-3">
          <h3 className="text-sm font-black text-slate-900">
            Recent Roll-Call Logs for {selectedClass}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            {classHistory.map(rec => {
              const vals = Object.values(rec.entries || {});
              const p = vals.filter(e => e.status === 'present').length;
              const l = vals.filter(e => e.status === 'late').length;
              const a = vals.filter(e => e.status === 'absent').length;
              const isCurrent = rec.id === activeRecordId;
              return (
                <button
                  key={rec.id}
                  type="button"
                  onClick={() => {
                    setSelectedDate(rec.date);
                    setSelectedSession(rec.academicSession);
                    setSelectedTerm(rec.term);
                  }}
                  className={`p-3 rounded-xl border text-left transition-all cursor-pointer ${
                    isCurrent
                      ? 'bg-blue-50 border-blue-900 ring-1 ring-blue-900'
                      : 'bg-slate-50 hover:bg-slate-100 border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between font-bold text-slate-900">
                    <span className="font-mono">{rec.date}</span>
                    <span className="text-[10px] text-slate-500">{rec.term}</span>
                  </div>
                  <div className="text-[11px] text-slate-600 mt-1 flex items-center gap-2 font-mono">
                    <span className="text-emerald-700 font-bold">{p}P</span>
                    <span className="text-amber-700 font-bold">{l}L</span>
                    <span className="text-rose-700 font-bold">{a}A</span>
                    <span className="text-slate-400">· {rec.markedBy}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
