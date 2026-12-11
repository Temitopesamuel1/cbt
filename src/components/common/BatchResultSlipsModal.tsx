import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import {
  Printer,
  X,
  CheckSquare,
  Square,
  Users,
  Download,
  Eye,
  Loader2,
  FileSpreadsheet
} from 'lucide-react';
import {
  Student,
  Submission,
  SchoolSettings,
  Examination,
  SchoolClass,
  StudentAssessmentRecord,
  StudentTermReportData,
  Subject,
  hasTeacherEnteredSubjectScores,
  resolveCaWeights
} from '../../types/cbt';
import {
  HwsOfficialResultSlip,
  ResultPrintOrientation
} from './HwsOfficialResultSlip';
import { DEFAULT_SCHOOL_SETTINGS } from '../../data/initialSchoolData';
import {
  fetchAssessmentRecords,
  fetchClassAllAssessmentRecords,
  fetchClassTermReports,
  fetchSubjects,
  doesCaRecordBelongToStudent
} from '../../services/firebase';
import { exportBatchResultSlipsToExcel } from '../../utils/excelExport';

const ORIENTATION_STORAGE_KEY = 'hws_result_print_orientation';

const readStoredOrientation = (): ResultPrintOrientation => {
  try {
    const val = localStorage.getItem(ORIENTATION_STORAGE_KEY);
    return val === 'landscape' ? 'landscape' : 'portrait';
  } catch {
    return 'portrait';
  }
};

interface BatchResultSlipsModalProps {
  isOpen: boolean;
  onClose: () => void;
  students: Student[];
  submissions?: Submission[];
  classes?: SchoolClass[];
  settings?: SchoolSettings;
  exams?: Examination[];
  initialClassFilter?: string;
  academicSession?: string;
  term?: '1st Term' | '2nd Term' | '3rd Term';
}

export const BatchResultSlipsModal: React.FC<BatchResultSlipsModalProps> = ({
  isOpen,
  onClose,
  students,
  classes = [],
  settings,
  initialClassFilter = 'All',
  academicSession,
  term
}) => {
  const [selectedClass, setSelectedClass] = useState<string>(initialClassFilter);
  const [selectedStudentIds, setSelectedStudentIds] = useState<Set<string>>(new Set());
  const [previewStudent, setPreviewStudent] = useState<Student | null>(null);
  const [printHost, setPrintHost] = useState<HTMLElement | null>(null);
  const batchPrintRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isOpen) {
      setSelectedClass(initialClassFilter || 'All');
      setSelectedStudentIds(new Set());
      setPreviewStudent(null);
    }
  }, [isOpen, initialClassFilter]);

  const [printOrientation, setPrintOrientation] = useState<ResultPrintOrientation>(readStoredOrientation);
  const [batchLoading, setBatchLoading] = useState(false);
  const [batchLoaded, setBatchLoaded] = useState(false);
  const [batchSubjects, setBatchSubjects] = useState<Subject[]>([]);
  const [batchRecords, setBatchRecords] = useState<StudentAssessmentRecord[]>([]);
  const [batchReports, setBatchReports] = useState<StudentTermReportData[]>([]);

  const handleOrientationChange = (next: ResultPrintOrientation) => {
    setPrintOrientation(next);
    try {
      localStorage.setItem(ORIENTATION_STORAGE_KEY, next);
    } catch {}
  };

  const activeSettings = settings || DEFAULT_SCHOOL_SETTINGS;
  const resolvedAcademicSession = academicSession || activeSettings.academicSession || '2025/2026';
  const resolvedTerm = (term || activeSettings.currentTerm || '1st Term') as '1st Term' | '2nd Term' | '3rd Term';
  const isLandscape = printOrientation === 'landscape';

  // Filter students by selected class
  const classStudents = useMemo(() => {
    if (selectedClass === 'All') return students;
    const cleanClass = selectedClass.trim().toLowerCase().replace(/[\s.\-_]/g, '');
    return students.filter(s => {
      const stuClass = (s.classGrade || '').trim().toLowerCase().replace(/[\s.\-_]/g, '');
      return stuClass === cleanClass || s.classGrade === selectedClass;
    });
  }, [students, selectedClass]);

  const classStudentsRef = useRef(classStudents);
  classStudentsRef.current = classStudents;

  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadBatchData = useCallback(async (showSpinner = true) => {
    if (showSpinner) setBatchLoading(true);
    try {
      const distinctClasses = Array.from(
        new Set(
          (selectedClass === 'All' ? classStudentsRef.current.map(s => s.classGrade) : [selectedClass])
            .map(c => (c || '').trim())
            .filter(Boolean)
        )
      );

      const [subs, records, reportsLists] = await Promise.all([
        fetchSubjects().catch(() => [] as Subject[]),
        selectedClass === 'All'
          ? fetchAssessmentRecords(undefined, undefined, resolvedAcademicSession, resolvedTerm, undefined, undefined, false).catch(
              () => [] as StudentAssessmentRecord[]
            )
          : fetchClassAllAssessmentRecords(selectedClass, resolvedAcademicSession, resolvedTerm, false).catch(
              () => [] as StudentAssessmentRecord[]
            ),
        Promise.all(
          distinctClasses.map(cls =>
            fetchClassTermReports(cls, resolvedAcademicSession, resolvedTerm).catch(
              () => [] as StudentTermReportData[]
            )
          )
        )
      ]);

      if (!isMountedRef.current) return;
      setBatchSubjects(subs || []);
      setBatchRecords((records || []).filter(r => hasTeacherEnteredSubjectScores(r) || Boolean(r.manualGradeEdit)));
      setBatchReports(reportsLists.flat());
      setBatchLoaded(true);
    } finally {
      if (isMountedRef.current && showSpinner) setBatchLoading(false);
    }
  }, [selectedClass, resolvedAcademicSession, resolvedTerm]);

  // Pre-fetch subjects, CA records, and term reports for the whole class batch and refresh live on any score/report updates
  useEffect(() => {
    if (!isOpen) return;
    void loadBatchData(true);

    let refreshTimer: ReturnType<typeof setTimeout> | null = null;
    const handleLiveRefresh = () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => {
        void loadBatchData(false);
      }, 400);
    };
    window.addEventListener('caRecordsUpdated', handleLiveRefresh);
    window.addEventListener('termReportsUpdated', handleLiveRefresh);
    return () => {
      if (refreshTimer) clearTimeout(refreshTimer);
      window.removeEventListener('caRecordsUpdated', handleLiveRefresh);
      window.removeEventListener('termReportsUpdated', handleLiveRefresh);
    };
  }, [isOpen, loadBatchData]);

  // Pre-index records and reports by student.id, falling back to verified admissionNumber when a record's studentId isn't owned by another enrolled student
  const { recordsByStudentId, reportsByStudentId, classAverageByClass } = useMemo(() => {
    const recMap = new Map<string, StudentAssessmentRecord[]>();
    const repMap = new Map<string, StudentTermReportData>();

    const allRosterStudentIds = new Set(students.map(s => (s.id || '').trim()).filter(Boolean));
    const classStudentIds = new Set(classStudents.map(s => (s.id || '').trim()).filter(Boolean));
    const idByNormAdm = new Map<string, string>();
    const ambiguousAdms = new Set<string>();
    classStudents.forEach(s => {
      const adm = (s.admissionNumber || '').replace(/\s+/g, '').toUpperCase();
      if (!adm) return;
      if (idByNormAdm.has(adm)) {
        ambiguousAdms.add(adm);
      } else {
        idByNormAdm.set(adm, s.id);
      }
    });

    batchRecords.forEach(r => {
      if (!hasTeacherEnteredSubjectScores(r) && !r.manualGradeEdit) return;
      const rawId = (r.studentId || '').trim();
      let targetStudentId = rawId && classStudentIds.has(rawId) ? rawId : '';
      if (!targetStudentId) {
        const adm = (r.admissionNumber || '').replace(/\s+/g, '').toUpperCase();
        const candidateId = adm && !ambiguousAdms.has(adm) ? idByNormAdm.get(adm) || '' : '';
        if (candidateId && doesCaRecordBelongToStudent(r, candidateId, adm, allRosterStudentIds)) {
          targetStudentId = candidateId;
        }
      }
      if (!targetStudentId) return;
      const existing = recMap.get(targetStudentId);
      if (existing) {
        existing.push(r);
      } else {
        recMap.set(targetStudentId, [r]);
      }
    });

    batchReports.forEach(rep => {
      const rawId = (rep.studentId || '').trim();
      let targetStudentId = rawId && classStudentIds.has(rawId) ? rawId : '';
      if (!targetStudentId) {
        const adm = (rep.admissionNumber || '').replace(/\s+/g, '').toUpperCase();
        const candidateId = adm && !ambiguousAdms.has(adm) ? idByNormAdm.get(adm) || '' : '';
        if (
          candidateId &&
          (!rawId || !allRosterStudentIds.has(rawId) || rawId === candidateId)
        ) {
          targetStudentId = candidateId;
        }
      }
      if (!targetStudentId) return;
      const existing = repMap.get(targetStudentId);
      if (!existing || new Date(rep.updatedAt || 0).getTime() >= new Date(existing.updatedAt || 0).getTime()) {
        repMap.set(targetStudentId, rep);
      }
    });

    const classAverageByClass = new Map<string, string>();
    const classBuckets = new Map<string, number[]>();
    classStudents.forEach(stu => {
      const clsKey = (stu.classGrade || '').trim().toLowerCase().replace(/[\s.\-_]/g, '');
      const stuRecs = (recMap.get(stu.id) || []).filter(r => Number(r.totalScore || 0) > 0 || Boolean(r.manualScoreEdit));
      if (!clsKey || stuRecs.length === 0) return;
      const stuAvg = stuRecs.reduce((acc, r) => acc + (Number(r.totalScore) || 0), 0) / stuRecs.length;
      const arr = classBuckets.get(clsKey) || [];
      arr.push(stuAvg);
      classBuckets.set(clsKey, arr);
    });
    classBuckets.forEach((avgs, clsKey) => {
      if (avgs.length > 0) {
        const mean = avgs.reduce((a, b) => a + b, 0) / avgs.length;
        classAverageByClass.set(clsKey, `${mean.toFixed(1)}%`);
      }
    });

    return { recordsByStudentId: recMap, reportsByStudentId: repMap, classAverageByClass };
  }, [batchRecords, batchReports, classStudents, students]);

  // Manage isolated print root for batch printing when not previewing an individual student
  useEffect(() => {
    if (!isOpen || previewStudent || typeof document === 'undefined') return;
    let host = document.getElementById('hws-print-root');
    if (!host) {
      host = document.createElement('div');
      host.id = 'hws-print-root';
      document.body.appendChild(host);
    }
    document.body.classList.add('hws-isolated-print');
    setPrintHost(host);
    return () => {
      document.body.classList.remove('hws-isolated-print');
    };
  }, [isOpen, previewStudent]);

  // Handle select all / deselect all
  const handleToggleSelectAll = () => {
    if (selectedStudentIds.size === classStudents.length) {
      setSelectedStudentIds(new Set());
    } else {
      setSelectedStudentIds(new Set(classStudents.map(s => s.id)));
    }
  };

  const handleToggleStudent = (studentId: string) => {
    const next = new Set(selectedStudentIds);
    if (next.has(studentId)) {
      next.delete(studentId);
    } else {
      next.add(studentId);
    }
    setSelectedStudentIds(next);
  };

  // Selected students to print
  const printStudents = useMemo(() => {
    if (selectedStudentIds.size === 0) return classStudents;
    return classStudents.filter(s => selectedStudentIds.has(s.id));
  }, [classStudents, selectedStudentIds]);

  const handleBatchPrint = () => {
    window.print();
  };

  const handleBatchDownloadHtml = () => {
    if (!batchPrintRef.current) return;
    const pageMargin = isLandscape ? '5mm 7mm' : '6mm 8mm';
    const htmlContent = `<!doctype html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Batch Report Sheets - ${selectedClass} - ${resolvedAcademicSession} ${resolvedTerm}</title>
<script src="https://cdn.tailwindcss.com"></script>
<style>
  @page { size: A4 ${printOrientation}; margin: ${pageMargin}; }
  body { background: #ffffff; color: #000000; font-family: Arial, Helvetica, sans-serif; margin: 0; padding: 12px; }
  .hws-page-1 { page-break-after: always; break-after: page; margin-bottom: 24px; }
  .hws-page-2 { page-break-before: always; break-before: page; page-break-after: avoid; break-after: avoid; }
  .batch-report-student-block { page-break-after: always; break-after: page; margin-bottom: 40px; }
  .batch-report-student-block:last-child { page-break-after: avoid; break-after: avoid; }
  .no-print { display: none !important; }
  @media print {
    body { padding: 0; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    .no-print-btn { display: none !important; }
    .hws-sheet-container { max-width: 100% !important; width: 100% !important; border: none !important; box-shadow: none !important; padding: 0 !important; }
    .hws-page-1 { margin-bottom: 0 !important; }
    .hws-page-2 { padding-top: 2px !important; }
    .batch-report-student-block { margin-bottom: 0 !important; }
    .hws-chart-svg { max-height: ${isLandscape ? '92px' : '145px'} !important; width: auto !important; margin: 0 auto !important; }
    .hws-orientation-landscape .hws-school-logo { width: 46px !important; height: 46px !important; }
    .hws-orientation-landscape .hws-school-name { font-size: 16px !important; line-height: 1.15 !important; }
    .hws-orientation-landscape .hws-bio-grid { font-size: 9.5px !important; margin-bottom: 5px !important; }
    .hws-orientation-landscape .hws-perf-table { font-size: 9px !important; }
    .hws-orientation-landscape .hws-perf-table th,
    .hws-orientation-landscape .hws-perf-table td { padding: 2px 3px !important; line-height: 1.15 !important; }
    .hws-compact-rows .hws-perf-table th,
    .hws-compact-rows .hws-perf-table td { padding: 2px 3px !important; font-size: 9px !important; line-height: 1.15 !important; }
    .hws-orientation-landscape.hws-compact-rows .hws-perf-table th,
    .hws-orientation-landscape.hws-compact-rows .hws-perf-table td { padding: 1.5px 3px !important; font-size: 8.5px !important; }
    .hws-orientation-landscape .hws-page2-grid { margin-bottom: 6px !important; gap: 6px !important; }
    .hws-orientation-landscape .hws-comments-box { margin-bottom: 6px !important; font-size: 9px !important; }
    .hws-orientation-landscape .hws-comment-row { padding: 3px 6px !important; }
    .hws-orientation-landscape .hws-sig-row { min-height: 28px !important; padding: 3px 6px !important; }
  }
</style>
</head>
<body>
  <div class="no-print-btn" style="text-align:right;margin-bottom:12px;">
    <button onclick="window.print()" style="background:#1e3a8a;color:#fff;padding:10px 18px;border:none;border-radius:6px;font-weight:bold;cursor:pointer;">Print / Save All as PDF (${printStudents.length} Students · ${isLandscape ? 'Landscape' : 'Portrait'})</button>
  </div>
  ${batchPrintRef.current.innerHTML}
</body>
</html>`;
    const blob = new Blob([htmlContent], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `Batch_Report_Sheets_${selectedClass.replace(/\s+/g, '_')}_${resolvedTerm.replace(/\s+/g, '_')}_${printOrientation}.html`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const [exportingBatchExcel, setExportingBatchExcel] = useState(false);

  const handleBatchDownloadExcel = async () => {
    if (printStudents.length === 0 || exportingBatchExcel) return;
    setExportingBatchExcel(true);
    try {
      const caMeta = resolveCaWeights(activeSettings.caWeights);
      await exportBatchResultSlipsToExcel({
        schoolName: activeSettings.schoolName,
        schoolLogo: activeSettings.schoolLogo,
        address: activeSettings.address,
        phone: activeSettings.phone,
        email: activeSettings.email,
        motto: activeSettings.motto,
        resultTitle: activeSettings.resultTitle,
        selectedClassLabel: selectedClass === 'All' ? 'All_Classes' : selectedClass,
        academicSession: resolvedAcademicSession,
        term: resolvedTerm,
        orientation: printOrientation,
        caMeta,
        entries: printStudents.map((stu) => {
          const clsKey = (stu.classGrade || '').trim().toLowerCase().replace(/[\s.\-_]/g, '');
          return {
            student: stu,
            report: reportsByStudentId.get(stu.id),
            subjects: recordsByStudentId.get(stu.id) || [],
            classAverageLabel: classAverageByClass.get(clsKey)
          };
        })
      });
    } finally {
      setExportingBatchExcel(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/80 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      {/* Screen Interactive Control Modal */}
      <div className="bg-white rounded-2xl max-w-4xl w-full shadow-2xl border border-slate-300 overflow-hidden my-4 no-print flex flex-col max-h-[92vh]">
        {/* Header */}
        <div className="bg-slate-900 text-white p-4 sm:p-5 flex items-center justify-between border-b-2 border-amber-500 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-700 flex items-center justify-center text-white shadow-xs">
              <Printer className="w-5 h-5 text-amber-300" />
            </div>
            <div>
              <h2 className="text-base sm:text-lg font-black uppercase tracking-wider text-white">
                Batch Official End of Term Report Sheets
              </h2>
              <p className="text-xs text-amber-300">
                2-Page Max Terminal Report Sheets · Entered Subjects Only ({isLandscape ? 'Landscape' : 'Portrait'})
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-white rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Filter Toolbar */}
        <div className="p-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs shrink-0">
          <div className="flex items-center gap-3 flex-wrap flex-1 min-w-[240px]">
            <div>
              <label className="block font-bold text-slate-700 mb-1">Target Class Cohort:</label>
              <select
                value={selectedClass}
                onChange={(e) => setSelectedClass(e.target.value)}
                className="px-3 py-2 bg-white border border-slate-300 rounded-lg font-bold text-xs"
              >
                <option value="All">All Classes ({classes.length > 0 ? classes.length : 'All'})</option>
                {classes.map(c => (
                  <option key={c.id} value={c.code}>{c.name} ({c.code})</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Term & Session:</label>
              <div className="px-3 py-2 bg-slate-100 border border-slate-200 rounded-lg font-mono font-bold text-slate-800 text-xs flex items-center gap-2">
                <span>{resolvedAcademicSession} · {resolvedTerm}</span>
                {batchLoading && <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-700" />}
              </div>
            </div>

            <div>
              <label className="block font-bold text-slate-700 mb-1">Page Orientation:</label>
              <div className="inline-flex items-center rounded-lg border border-slate-300 bg-white p-0.5">
                <button
                  type="button"
                  onClick={() => handleOrientationChange('portrait')}
                  className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                    printOrientation === 'portrait'
                      ? 'bg-blue-900 text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Portrait
                </button>
                <button
                  type="button"
                  onClick={() => handleOrientationChange('landscape')}
                  className={`px-3 py-1.5 text-xs font-bold rounded-md transition-colors cursor-pointer ${
                    printOrientation === 'landscape'
                      ? 'bg-blue-900 text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Landscape
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={handleToggleSelectAll}
              className="px-3 py-2 bg-white border border-slate-300 hover:bg-slate-100 rounded-lg font-bold text-slate-700 flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {selectedStudentIds.size === classStudents.length && classStudents.length > 0 ? (
                <>
                  <CheckSquare className="w-4 h-4 text-blue-900" />
                  <span>Deselect All</span>
                </>
              ) : (
                <>
                  <Square className="w-4 h-4 text-slate-400" />
                  <span>Select All ({classStudents.length})</span>
                </>
              )}
            </button>

            <button
              onClick={handleBatchDownloadHtml}
              disabled={classStudents.length === 0 || batchLoading}
              className="px-3 py-2 bg-slate-700 hover:bg-slate-600 text-white font-bold rounded-lg shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-all"
              title="Download combined HTML file for all selected students"
            >
              <Download className="w-4 h-4" />
              <span>Batch HTML ({selectedStudentIds.size > 0 ? selectedStudentIds.size : classStudents.length})</span>
            </button>

            <button
              onClick={() => void handleBatchDownloadExcel()}
              disabled={classStudents.length === 0 || batchLoading || exportingBatchExcel}
              className="px-3.5 py-2 bg-emerald-700 hover:bg-emerald-600 text-white font-bold rounded-lg shadow-sm flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-all"
              title="Download multi-sheet Excel (.xlsx) workbook with Class Summary and styled individual student result sheets"
            >
              <FileSpreadsheet className="w-4 h-4 text-emerald-200" />
              <span>
                {exportingBatchExcel
                  ? 'Building Excel...'
                  : `Batch Excel (${selectedStudentIds.size > 0 ? selectedStudentIds.size : classStudents.length})`}
              </span>
            </button>

            <button
              onClick={handleBatchPrint}
              disabled={classStudents.length === 0 || batchLoading}
              className="px-4 py-2 bg-blue-900 hover:bg-blue-950 text-white font-bold rounded-lg shadow-sm flex items-center gap-2 cursor-pointer disabled:opacity-50 transition-all active:scale-98"
            >
              <Printer className="w-4 h-4 text-amber-300" />
              <span>
                Print / Save PDF ({selectedStudentIds.size > 0 ? selectedStudentIds.size : classStudents.length})
              </span>
            </button>
          </div>
        </div>

        {/* Candidate Selection List */}
        <div className="p-4 overflow-y-auto flex-1 space-y-2">
          {classStudents.length === 0 ? (
            <div className="text-center py-12 text-slate-400 space-y-2">
              <Users className="w-10 h-10 mx-auto text-slate-300" />
              <div className="font-bold text-sm text-slate-700">No Students Found for {selectedClass}</div>
              <p className="text-xs text-slate-500">
                Ensure students are enrolled in this class cohort in the student roster.
              </p>
            </div>
          ) : (
            classStudents.map((stu) => {
              const isChecked = selectedStudentIds.has(stu.id) || selectedStudentIds.size === 0;
              const enteredSubjectCount = (recordsByStudentId.get(stu.id) || []).length;
              return (
                <div
                  key={stu.id}
                  onClick={() => handleToggleStudent(stu.id)}
                  className={`p-3 rounded-xl border-2 transition-all flex items-center justify-between cursor-pointer ${
                    isChecked
                      ? 'bg-blue-50/50 border-blue-300 hover:border-blue-500'
                      : 'bg-white border-slate-200 opacity-60 hover:opacity-100'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      className="text-blue-900 shrink-0"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleToggleStudent(stu.id);
                      }}
                    >
                      {isChecked ? (
                        <CheckSquare className="w-5 h-5 text-blue-900" />
                      ) : (
                        <Square className="w-5 h-5 text-slate-300" />
                      )}
                    </button>

                    <div>
                      <div className="font-bold text-slate-900 text-xs sm:text-sm flex items-center gap-2">
                        <span>{stu.fullName}</span>
                        {batchLoaded && (
                          <span className="text-[10px] font-bold bg-emerald-100 text-emerald-800 px-1.5 py-0.5 rounded">
                            {enteredSubjectCount} subject{enteredSubjectCount === 1 ? '' : 's'}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500 font-mono flex items-center gap-2">
                        <span>Adm: {stu.admissionNumber}</span>
                        <span>•</span>
                        <span>Class: {stu.classGrade}</span>
                        {stu.accessCode && (
                          <>
                            <span>•</span>
                            <span>Code: {stu.accessCode}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setPreviewStudent(stu);
                      }}
                      className="px-3 py-1 bg-white hover:bg-slate-100 text-slate-800 border border-slate-300 rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                    >
                      <Eye className="w-3.5 h-3.5 text-blue-700" />
                      <span>Preview / Edit Slip</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Modal Footer */}
        <div className="p-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-xs text-slate-500 shrink-0">
          <span>
            {classStudents.length} candidate(s) in {selectedClass} · {selectedStudentIds.size > 0 ? selectedStudentIds.size : classStudents.length} selected ({isLandscape ? 'Landscape' : 'Portrait'}, max 2 pages/student).
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-4 py-1.5 bg-slate-200 hover:bg-slate-300 font-bold rounded-lg text-slate-800 transition-colors cursor-pointer"
            >
              Close
            </button>
            <button
              onClick={handleBatchPrint}
              disabled={classStudents.length === 0 || batchLoading}
              className="px-5 py-1.5 bg-blue-900 hover:bg-blue-950 text-white font-bold rounded-lg shadow-xs flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5 text-amber-300" />
              <span>Print Batch Now</span>
            </button>
          </div>
        </div>
      </div>

      {/* Single Candidate Preview & Inline Editor Modal */}
      {previewStudent && (
        <div className="fixed inset-0 z-60 bg-slate-900/85 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
          <div className="relative w-full max-w-5xl max-h-[95vh] overflow-y-auto bg-white rounded-2xl shadow-2xl border border-slate-300 p-2 sm:p-4">
            <HwsOfficialResultSlip
              student={previewStudent}
              reportData={batchLoaded ? (reportsByStudentId.get(previewStudent.id) ?? null) : undefined}
              subjectRecords={batchLoaded ? (recordsByStudentId.get(previewStudent.id) ?? []) : undefined}
              subjectsList={batchSubjects.length > 0 ? batchSubjects : undefined}
              computedClassAverage={
                batchLoaded
                  ? classAverageByClass.get((previewStudent.classGrade || '').trim().toLowerCase().replace(/[\s.\-_]/g, ''))
                  : undefined
              }
              settings={activeSettings}
              academicSession={resolvedAcademicSession}
              term={resolvedTerm}
              isEditable={true}
              usePrintPortal={true}
              orientation={printOrientation}
              onOrientationChange={handleOrientationChange}
              onSaved={() => {
                void loadBatchData(false);
              }}
              onClose={() => setPreviewStudent(null)}
            />
          </div>
        </div>
      )}

      {/* Offscreen/Print Portal Container for Multi-Student Batch Print & Batch Download */}
      {!previewStudent && printHost && createPortal(
        <div ref={batchPrintRef} className="batch-print-container w-full">
          <style>{`
            @media print {
              @page {
                size: A4 ${printOrientation};
                margin: ${isLandscape ? '5mm 7mm' : '6mm 8mm'};
              }
              .batch-report-student-block {
                page-break-after: always !important;
                break-after: page !important;
                margin: 0 auto !important;
                padding: 0 !important;
                width: 100% !important;
              }
              .batch-report-student-block:last-child {
                page-break-after: avoid !important;
                break-after: avoid !important;
              }
              .hws-chart-svg {
                max-height: ${isLandscape ? '92px' : '145px'} !important;
                width: auto !important;
                margin: 0 auto !important;
              }
              .hws-orientation-landscape .hws-school-logo { width: 46px !important; height: 46px !important; }
              .hws-orientation-landscape .hws-school-name { font-size: 16px !important; line-height: 1.15 !important; }
              .hws-orientation-landscape .hws-bio-grid { font-size: 9.5px !important; margin-bottom: 5px !important; }
              .hws-orientation-landscape .hws-perf-table { font-size: 9px !important; }
              .hws-orientation-landscape .hws-perf-table th,
              .hws-orientation-landscape .hws-perf-table td { padding: 2px 3px !important; line-height: 1.15 !important; }
              .hws-compact-rows .hws-perf-table th,
              .hws-compact-rows .hws-perf-table td { padding: 2px 3px !important; font-size: 9px !important; line-height: 1.15 !important; }
              .hws-orientation-landscape.hws-compact-rows .hws-perf-table th,
              .hws-orientation-landscape.hws-compact-rows .hws-perf-table td { padding: 1.5px 3px !important; font-size: 8.5px !important; }
              .hws-orientation-landscape .hws-page2-grid { margin-bottom: 6px !important; gap: 6px !important; }
              .hws-orientation-landscape .hws-comments-box { margin-bottom: 6px !important; font-size: 9px !important; }
              .hws-orientation-landscape .hws-comment-row { padding: 3px 6px !important; }
              .hws-orientation-landscape .hws-sig-row { min-height: 28px !important; padding: 3px 6px !important; }
            }
          `}</style>
          {printStudents.map((stu, idx) => (
            <div key={stu.id || idx} className="batch-report-student-block mb-8 print:mb-0">
              <HwsOfficialResultSlip
                student={stu}
                reportData={batchLoaded ? (reportsByStudentId.get(stu.id) ?? null) : undefined}
                subjectRecords={batchLoaded ? (recordsByStudentId.get(stu.id) ?? []) : undefined}
                subjectsList={batchSubjects.length > 0 ? batchSubjects : undefined}
                computedClassAverage={
                  batchLoaded
                    ? classAverageByClass.get((stu.classGrade || '').trim().toLowerCase().replace(/[\s.\-_]/g, ''))
                    : undefined
                }
                settings={activeSettings}
                academicSession={resolvedAcademicSession}
                term={resolvedTerm}
                isEditable={false}
                usePrintPortal={false}
                orientation={printOrientation}
                disableLiveSettingsSync={true}
              />
            </div>
          ))}
        </div>,
        printHost
      )}
    </div>
  );
};

