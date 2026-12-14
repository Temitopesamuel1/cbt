import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  FileSpreadsheet,
  Save,
  Download,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  HelpCircle,
  RefreshCw,
  Search,
  Filter,
  Check,
  Trash2,
  Plus,
  UserPlus,
  Edit3,
  BarChart2,
  X,
  Printer,
  Eye,
  SlidersHorizontal,
  Trophy
} from 'lucide-react';
import {
  Student,
  Subject,
  SchoolClass,
  Examination,
  StudentAssessmentRecord,
  SchoolSettings,
  calculateGrade,
  calculateGradePoint,
  getGradeColorClass,
  normalizeDisplayGrade,
  DEFAULT_CA_WEIGHTS,
  CaWeightsConfig,
  CbtExamEntry,
  CbtTargetComponent,
  resolveCaWeights,
  resolveExamTargetComponent,
  getTargetComponentMax,
  formatTargetComponentLabel,
  generateStudentAccessCode,
  enrichSubmissionsWithOrdinals,
  formatOrdinalExamLabel,
  buildCanonicalCaRecordId,
  hasTeacherEnteredSubjectScores
} from '../../types/cbt';
import {
  fetchAssessmentRecords,
  subscribeClassSubjectAssessmentRecords,
  saveAssessmentRecord,
  saveAssessmentBatch,
  deleteAssessmentRecord,
  fetchSubmissions,
  fetchExaminations,
  saveStudent,
  saveSchoolSettings,
  stageCaRecordsLocalDraft,
  flushDirtyCaRecords,
  getDirtyCaRecordsCount,
  getLastFirestoreWriteFailure
} from '../../services/firebase';
import { HwsOfficialResultSlip } from '../common/HwsOfficialResultSlip';
import { StudentEvaluationEditorModal } from '../common/StudentEvaluationEditorModal';
import { BatchResultSlipsModal } from '../common/BatchResultSlipsModal';
import { MasterClassBroadsheetModal } from '../common/MasterClassBroadsheetModal';
import { exportSubjectBroadsheetToExcel } from '../../utils/excelExport';

interface AdminBroadsheetTabProps {
  students: Student[];
  subjects: Subject[];
  classes: SchoolClass[];
  exams?: Examination[];
  settings: SchoolSettings;
  showNotification: (text: string, type?: 'success' | 'error') => void;
  onRefreshData?: () => void;
  onSettingsUpdated?: (updated: SchoolSettings) => void;
}

export const AdminBroadsheetTab: React.FC<AdminBroadsheetTabProps> = ({
  students,
  subjects,
  classes,
  exams = [],
  settings,
  showNotification,
  onRefreshData,
  onSettingsUpdated
}) => {
  const [selectedClass, setSelectedClass] = useState<string>(classes[0]?.code || 'SS 1');
  const [selectedSubjectId, setSelectedSubjectId] = useState<string>(subjects[0]?.id || '');
  const [academicSession, setAcademicSession] = useState<string>(settings.academicSession || '2025/2026');
  const [term, setTerm] = useState<'1st Term' | '2nd Term' | '3rd Term'>(
    (settings.currentTerm as any) || '1st Term'
  );

  const [records, setRecords] = useState<Record<string, StudentAssessmentRecord>>({});
  const recordsRef = useRef<Record<string, StudentAssessmentRecord>>({});
  useEffect(() => {
    recordsRef.current = records;
  }, [records]);

  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [savedSuccessId, setSavedSuccessId] = useState<string | null>(null);
  const [savingAll, setSavingAll] = useState(false);
  const [searchFilter, setSearchFilter] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [showAllRows, setShowAllRows] = useState(false);
  const PAGE_SIZE = 50;
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const hasUnsavedChangesRef = useRef(false);
  useEffect(() => {
    hasUnsavedChangesRef.current = hasUnsavedChanges;
  }, [hasUnsavedChanges]);

  const [syncState, setSyncState] = useState<'idle' | 'saving' | 'synced' | 'offline_queued'>('idle');
  const dirtyStudentIdsRef = useRef<Set<string>>(new Set());
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isInternalSaveRef = useRef(false);

  // Official Slip Preview & Batch Printing Modals
  const [viewingOfficialSlipStudent, setViewingOfficialSlipStudent] = useState<Student | null>(null);
  const [editingEvaluationStudent, setEditingEvaluationStudent] = useState<Student | null>(null);
  const [showBatchModal, setShowBatchModal] = useState(false);
  const [showMasterMatrixModal, setShowMasterMatrixModal] = useState(false);
  const [pendingDeleteTarget, setPendingDeleteTarget] = useState<{ studentId: string; studentName: string } | null>(null);
  const [deletingRowBusy, setDeletingRowBusy] = useState(false);

  // Add New Student Entry Modal
  const [showAddEntryModal, setShowAddEntryModal] = useState(false);
  const [entryMode, setEntryMode] = useState<'existing' | 'new'>('existing');
  const [newEntryForm, setNewEntryForm] = useState({
    studentId: '',
    fullName: '',
    admissionNumber: '',
    assignmentScore: 0,
    projectScore: 0,
    testScore: 0,
    examScore: 0,
    teacherComment: 'Good academic performance',
    registerInRoster: true
  });

  const [caWeights, setCaWeights] = useState<Required<CaWeightsConfig>>(() => resolveCaWeights(settings.caWeights));
  const [showCustomizeColumns, setShowCustomizeColumns] = useState(false);
  const [savingWeights, setSavingWeights] = useState(false);

  useEffect(() => {
    setCaWeights(resolveCaWeights(settings.caWeights));
  }, [settings.caWeights]);

  const totalCaMax = caWeights.assignmentMax + caWeights.firstCaMax + caWeights.secondCaMax;
  const totalOverallMax = totalCaMax + caWeights.examMax;

  const handleSaveCaWeights = async () => {
    setSavingWeights(true);
    try {
      const updatedSettings: SchoolSettings = {
        ...settings,
        caWeights: {
          ...caWeights,
          version: 2,
          testMax: caWeights.firstCaMax,
          projectMax: caWeights.secondCaMax
        }
      };
      await saveSchoolSettings(updatedSettings);
      if (onSettingsUpdated) onSettingsUpdated(updatedSettings);
      setShowCustomizeColumns(false);
      showNotification('Broadsheet column headings and mark distributions saved!');
    } catch {
      showNotification('Failed to update broadsheet settings.', 'error');
    } finally {
      setSavingWeights(false);
    }
  };

  const currentSubject = subjects.find(s => s.id === selectedSubjectId);
  const currentSubjectName = currentSubject ? currentSubject.name : 'Subject';

  // Flush dirty rows immediately to Firestore
  const flushAutoSave = useCallback(async () => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    const dirtyIds = Array.from(dirtyStudentIdsRef.current);
    if (dirtyIds.length === 0) return;

    const currentMap = recordsRef.current;
    const toCommit = dirtyIds
      .map(id => currentMap[id])
      .filter((r): r is StudentAssessmentRecord => Boolean(r));

    if (toCommit.length === 0) {
      dirtyStudentIdsRef.current.clear();
      setHasUnsavedChanges(false);
      return;
    }

    setSyncState('saving');
    isInternalSaveRef.current = true;
    try {
      const res = await saveAssessmentBatch(toCommit);
      toCommit.forEach(r => {
        const latest = recordsRef.current[r.studentId];
        if (!latest || latest.updatedAt === r.updatedAt) {
          dirtyStudentIdsRef.current.delete(r.studentId);
        }
      });
      const stillDirty = dirtyStudentIdsRef.current.size > 0;
      setHasUnsavedChanges(stillDirty);
      const synced = res.syncedToCloud && getDirtyCaRecordsCount() === 0;
      setSyncState(synced ? 'synced' : 'offline_queued');
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (!res.syncedToCloud && isOnline) {
        const writeFailure = getLastFirestoreWriteFailure();
        showNotification(
          writeFailure?.message ||
            'Scores saved locally, but cloud database write failed. Check database permissions/quota and click Save All.',
          'error'
        );
      }
    } catch (err) {
      setSyncState('offline_queued');
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (isOnline) {
        const writeFailure = getLastFirestoreWriteFailure();
        showNotification(
          writeFailure?.message ||
            (err instanceof Error ? err.message : 'Cloud database write failed; scores retained locally.'),
          'error'
        );
      }
    } finally {
      setTimeout(() => {
        isInternalSaveRef.current = false;
      }, 250);
    }
  }, [showNotification]);

  const scheduleAutoSave = useCallback(() => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
    }
    autoSaveTimerRef.current = setTimeout(() => {
      autoSaveTimerRef.current = null;
      flushAutoSave().catch(() => {});
    }, 650);
  }, [flushAutoSave]);

  useEffect(() => {
    const handlePageHide = () => {
      if (dirtyStudentIdsRef.current.size > 0) {
        const currentMap = recordsRef.current;
        const recs = Array.from(dirtyStudentIdsRef.current)
          .map(id => currentMap[id])
          .filter((r): r is StudentAssessmentRecord => Boolean(r));
        if (recs.length > 0) {
          stageCaRecordsLocalDraft(recs);
        }
        flushAutoSave().catch(() => {});
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') handlePageHide();
    };
    window.addEventListener('pagehide', handlePageHide);
    window.addEventListener('beforeunload', handlePageHide);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', handlePageHide);
      window.removeEventListener('beforeunload', handlePageHide);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      handlePageHide();
    };
  }, [flushAutoSave]);

  // Memoized enrolled class students (prevents re-render churn & spurious re-fetches)
  const classStudents = useMemo(() => {
    const cleanClass = selectedClass.trim().toLowerCase().replace(/[\s\-_]/g, '');
    return students.filter(s => {
      const stuClass = (s.classGrade || '').trim().toLowerCase().replace(/[\s\-_]/g, '');
      return stuClass === cleanClass || s.classGrade === selectedClass;
    });
  }, [students, selectedClass]);

  const classStudentsRef = useRef<Student[]>(classStudents);
  useEffect(() => {
    classStudentsRef.current = classStudents;
  }, [classStudents]);

  const studentByIdMap = useMemo(() => {
    const map = new Map<string, Student>();
    students.forEach(s => map.set(s.id, s));
    return map;
  }, [students]);

  const applyIncomingRecords = useCallback((fetched: StudentAssessmentRecord[]) => {
    const currentClassStudents = classStudentsRef.current;
    const studentIdSet = new Set<string>();
    const admToStudentId = new Map<string, string>();
    currentClassStudents.forEach(s => {
      studentIdSet.add(s.id);
      if (s.admissionNumber) {
        admToStudentId.set(s.admissionNumber.trim().toUpperCase(), s.id);
      }
    });

    const incomingMap: Record<string, StudentAssessmentRecord> = {};
    fetched.forEach(r => {
      const mappedId = studentIdSet.has(r.studentId)
        ? r.studentId
        : admToStudentId.get((r.admissionNumber || '').trim().toUpperCase()) || r.studentId;
      incomingMap[mappedId] = {
        ...r,
        studentId: mappedId
      };
    });

    setRecords(prev => {
      const next: Record<string, StudentAssessmentRecord> = {};
      Object.entries(incomingMap).forEach(([stuId, rec]) => {
        if (!dirtyStudentIdsRef.current.has(stuId)) {
          next[stuId] = rec;
        } else if (prev[stuId]) {
          next[stuId] = prev[stuId];
        }
      });
      dirtyStudentIdsRef.current.forEach(dirtyId => {
        if (prev[dirtyId]) {
          next[dirtyId] = prev[dirtyId];
        }
      });
      recordsRef.current = next;
      return next;
    });

    const stillDirty = dirtyStudentIdsRef.current.size > 0;
    setHasUnsavedChanges(stillDirty);
    if (!stillDirty) {
      if (getDirtyCaRecordsCount() > 0) {
        setSyncState('offline_queued');
      } else if (fetched.length > 0) {
        setSyncState('synced');
      } else {
        setSyncState('idle');
      }
    }
  }, []);

  // Re-map stored record keys onto enrolled student.id if classStudents roster resolves later
  useEffect(() => {
    if (classStudents.length === 0) return;
    const studentIdSet = new Set(classStudents.map(s => s.id));
    const admToStudentId = new Map<string, string>();
    classStudents.forEach(s => {
      if (s.admissionNumber) {
        admToStudentId.set(s.admissionNumber.trim().toUpperCase(), s.id);
      }
    });

    setRecords(prev => {
      let changed = false;
      const next: Record<string, StudentAssessmentRecord> = {};
      Object.entries(prev).forEach(([key, rec]) => {
        const mappedId = studentIdSet.has(rec.studentId)
          ? rec.studentId
          : admToStudentId.get((rec.admissionNumber || '').trim().toUpperCase()) || key;
        if (mappedId !== key || mappedId !== rec.studentId) {
          changed = true;
        }
        next[mappedId] = { ...rec, studentId: mappedId };
      });
      if (!changed) return prev;
      recordsRef.current = next;
      return next;
    });
  }, [classStudents]);

  // Manual refresh fetch trigger
  const loadRecords = useCallback(async () => {
    if (!selectedSubjectId || !selectedClass) return;
    setLoading(true);
    try {
      const fetched = await fetchAssessmentRecords(
        selectedSubjectId,
        selectedClass,
        academicSession,
        term,
        currentSubject?.name
      );
      applyIncomingRecords(fetched);
    } catch (err) {
      console.warn('Broadsheet load error:', err);
    } finally {
      setLoading(false);
    }
  }, [selectedSubjectId, selectedClass, academicSession, term, currentSubject?.name, applyIncomingRecords]);

  // Live subscription to Firestore + immediate localStorage hydration across devices
  useEffect(() => {
    if (!selectedSubjectId || !selectedClass) {
      setRecords({});
      recordsRef.current = {};
      return;
    }

    dirtyStudentIdsRef.current.clear();
    setHasUnsavedChanges(false);

    const unsub = subscribeClassSubjectAssessmentRecords(
      selectedSubjectId,
      selectedClass,
      academicSession,
      term,
      currentSubject?.name,
      (fetched) => {
        applyIncomingRecords(fetched);
      }
    );

    return () => {
      unsub();
      if (dirtyStudentIdsRef.current.size > 0) {
        const currentMap = recordsRef.current;
        const recs = Array.from(dirtyStudentIdsRef.current)
          .map(id => currentMap[id])
          .filter((r): r is StudentAssessmentRecord => Boolean(r));
        if (recs.length > 0) {
          stageCaRecordsLocalDraft(recs);
        }
        flushAutoSave().catch(() => {});
      }
    };
  }, [selectedSubjectId, selectedClass, academicSession, term, currentSubject?.name, applyIncomingRecords, flushAutoSave]);

  useEffect(() => {
    const handleOnline = () => {
      flushDirtyCaRecords()
        .then(res => {
          if (res.syncedToCloud && res.remaining === 0) setSyncState('synced');
          if (!isInternalSaveRef.current && dirtyStudentIdsRef.current.size === 0) loadRecords();
        })
        .catch(() => {});
    };
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('online', handleOnline);
    };
  }, [loadRecords]);

  // Compute all row entries: all class students PLUS any records for this class/subject that might not be in classStudents
  const combinedEntries = React.useMemo(() => {
    const list: Array<{
      id: string;
      studentId: string;
      fullName: string;
      admissionNumber: string;
      isEnrolled: boolean;
    }> = [];

    const seenIds = new Set<string>();

    // Add all students in current class
    for (const stu of classStudents) {
      seenIds.add(stu.id);
      list.push({
        id: stu.id,
        studentId: stu.id,
        fullName: stu.fullName,
        admissionNumber: stu.admissionNumber,
        isEnrolled: true
      });
    }

    // Add any records that exist for this subject and class
    for (const [recStudentId, rec] of Object.entries(records)) {
      if (!seenIds.has(recStudentId)) {
        seenIds.add(recStudentId);
        list.push({
          id: recStudentId,
          studentId: recStudentId,
          fullName: rec.studentName || 'Student',
          admissionNumber: rec.admissionNumber || 'ADM/000',
          isEnrolled: false
        });
      }
    }

    return list;
  }, [classStudents, records]);

  const entryByStudentIdMap = useMemo(() => {
    const map = new Map<string, (typeof combinedEntries)[number]>();
    combinedEntries.forEach(e => map.set(e.studentId, e));
    return map;
  }, [combinedEntries]);

  // Filter students by search term
  const filteredEntries = useMemo(() => {
    const q = searchFilter.trim().toLowerCase();
    if (!q) return combinedEntries;
    return combinedEntries.filter(entry => {
      const rec = records[entry.studentId];
      const shownGrade = rec ? normalizeDisplayGrade(rec.grade, rec.totalScore, rec.manualGradeEdit) : '';
      return (
        entry.fullName.toLowerCase().includes(q) ||
        entry.admissionNumber.toLowerCase().includes(q) ||
        (shownGrade && shownGrade.toLowerCase().includes(q)) ||
        (rec?.grade && rec.grade.toLowerCase().includes(q))
      );
    });
  }, [combinedEntries, records, searchFilter]);

  useEffect(() => {
    setCurrentPage(1);
  }, [selectedSubjectId, selectedClass, academicSession, term, searchFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const paginatedEntries = useMemo(() => {
    if (showAllRows || filteredEntries.length <= PAGE_SIZE) {
      return filteredEntries;
    }
    const start = (safePage - 1) * PAGE_SIZE;
    return filteredEntries.slice(start, start + PAGE_SIZE);
  }, [filteredEntries, showAllRows, safePage]);

  // Handle score, grade, remark, or text field change + immediate local stage + debounced auto-save
  const handleScoreChange = (
    studentId: string,
    field:
      | 'assignmentScore'
      | 'projectScore'
      | 'testScore'
      | 'examScore'
      | 'grade'
      | 'remark'
      | 'teacherComment'
      | 'studentName'
      | 'admissionNumber',
    value: string
  ) => {
    setHasUnsavedChanges(true);
    setSyncState('saving');
    dirtyStudentIdsRef.current.add(studentId);
    const entry = entryByStudentIdMap.get(studentId);
    const existingName = entry ? entry.fullName : 'Student';
    const existingAdm = entry ? entry.admissionNumber : '';

    const prev = recordsRef.current;
    const existing = prev[studentId] || {
      id: buildCanonicalCaRecordId(
        studentId,
        selectedSubjectId || currentSubjectName || 'sub',
        academicSession,
        term
      ),
      studentId,
      studentName: existingName,
      admissionNumber: existingAdm,
      classGrade: selectedClass,
      subjectId: selectedSubjectId,
      subjectName: currentSubjectName,
      academicSession,
      term,
      assignmentScore: 0,
      firstCaScore: 0,
      secondCaScore: 0,
      projectScore: 0,
      testScore: 0,
      examScore: 0,
      totalScore: 0,
      grade: 'F',
      remark: 'Fail',
      teacherComment: '',
      updatedAt: new Date().toISOString()
    };

    const updated: StudentAssessmentRecord = { ...existing };

    if (field === 'teacherComment') {
      updated.teacherComment = value;
    } else if (field === 'studentName') {
      updated.studentName = value;
    } else if (field === 'admissionNumber') {
      updated.admissionNumber = value.toUpperCase();
    } else if (field === 'grade') {
      updated.grade = value.toUpperCase().slice(0, 4);
      updated.manualGradeEdit = true;
    } else if (field === 'remark') {
      updated.remark = value.toUpperCase();
      updated.manualGradeEdit = true;
    } else {
      const num = Math.max(0, Number(value) || 0);
      const firstMax = caWeights.firstCaMax;
      const secondMax = caWeights.secondCaMax;
      if (field === 'assignmentScore') updated.assignmentScore = Math.min(caWeights.assignmentMax, num);
      if (field === 'projectScore') {
        const v = Math.min(secondMax, num);
        updated.projectScore = v;
        updated.secondCaScore = v;
      }
      if (field === 'testScore') {
        const v = Math.min(firstMax, num);
        updated.testScore = v;
        updated.firstCaScore = v;
      }
      if (field === 'examScore') updated.examScore = Math.min(caWeights.examMax, num);

      const firstCa = updated.firstCaScore ?? updated.testScore ?? 0;
      const secondCa = updated.secondCaScore ?? updated.projectScore ?? 0;
      updated.firstCaScore = firstCa;
      updated.secondCaScore = secondCa;
      updated.testScore = firstCa;
      updated.projectScore = secondCa;
      const total = (updated.assignmentScore || 0) + firstCa + secondCa + (updated.examScore || 0);
      updated.totalScore = Math.min(totalOverallMax || 100, total);
      const pct = totalOverallMax > 0 ? Math.round((updated.totalScore / totalOverallMax) * 100) : updated.totalScore;
      const gradeInfo = calculateGrade(pct, settings.gradingScale);
      updated.grade = gradeInfo.grade;
      updated.remark = gradeInfo.remark;
      updated.manualScoreEdit = true;
      updated.manualGradeEdit = false;
      const cleared = new Set<'assignment' | 'first_ca' | 'second_ca' | 'exam'>(updated.clearedComponents || []);
      const comp: 'assignment' | 'first_ca' | 'second_ca' | 'exam' =
        field === 'assignmentScore'
          ? 'assignment'
          : field === 'testScore'
          ? 'first_ca'
          : field === 'projectScore'
          ? 'second_ca'
          : 'exam';
      if (num === 0) cleared.add(comp);
      else cleared.delete(comp);
      updated.clearedComponents = Array.from(cleared);
    }

    updated.explicitlySaved = hasTeacherEnteredSubjectScores(updated) || Boolean(updated.manualGradeEdit);
    updated.updatedAt = new Date().toISOString();

    const nextMap = { ...prev, [studentId]: updated };
    recordsRef.current = nextMap;
    setRecords(nextMap);

    isInternalSaveRef.current = true;
    stageCaRecordsLocalDraft([updated]);
    setTimeout(() => {
      isInternalSaveRef.current = false;
    }, 150);
    scheduleAutoSave();
  };

  // Save single student score row
  const handleSaveSingleRow = async (entry: { studentId: string; fullName: string; admissionNumber: string }) => {
    setSavingId(entry.studentId);
    setSyncState('saving');
    isInternalSaveRef.current = true;
    const rec = recordsRef.current[entry.studentId];
    if (!rec) {
      setSavingId(null);
      isInternalSaveRef.current = false;
      return;
    }

    const sanitizedId = rec.id
      ? rec.id.replace(/[^a-zA-Z0-9_-]/g, '_')
      : buildCanonicalCaRecordId(
          entry.studentId,
          selectedSubjectId || currentSubjectName || 'sub',
          academicSession,
          term
        );

    const toSave: StudentAssessmentRecord = {
      ...rec,
      id: sanitizedId,
      studentId: entry.studentId,
      studentName: rec.studentName || entry.fullName,
      admissionNumber: rec.admissionNumber || entry.admissionNumber,
      classGrade: selectedClass,
      subjectId: selectedSubjectId,
      subjectName: currentSubjectName,
      academicSession,
      term,
      explicitlySaved: hasTeacherEnteredSubjectScores(rec) || Boolean(rec.manualGradeEdit),
      updatedAt: new Date().toISOString()
    };

    try {
      recordsRef.current = { ...recordsRef.current, [entry.studentId]: toSave };
      setRecords(recordsRef.current);
      const res = await saveAssessmentRecord(toSave);

      // If student was already enrolled, update student full name or admission number if changed
      const enrolledStudent = students.find(s => s.id === entry.studentId);
      if (enrolledStudent && (rec.studentName !== enrolledStudent.fullName || rec.admissionNumber !== enrolledStudent.admissionNumber)) {
        const updatedStudent: Student = {
          ...enrolledStudent,
          fullName: rec.studentName || enrolledStudent.fullName,
          admissionNumber: rec.admissionNumber || enrolledStudent.admissionNumber
        };
        await saveStudent(updatedStudent);
        if (onRefreshData) onRefreshData();
      }

      dirtyStudentIdsRef.current.delete(entry.studentId);
      const stillDirty = dirtyStudentIdsRef.current.size > 0;
      setSavedSuccessId(entry.studentId);
      setHasUnsavedChanges(stillDirty);
      setSyncState(res.syncedToCloud ? 'synced' : 'offline_queued');
      setTimeout(() => setSavedSuccessId(null), 2500);
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      const writeFailure = !res.syncedToCloud && isOnline ? getLastFirestoreWriteFailure() : null;
      showNotification(
        res.syncedToCloud
          ? `Saved marks for ${toSave.studentName} (${toSave.totalScore}/${totalOverallMax} - ${toSave.grade}) to cloud!`
          : isOnline
          ? writeFailure?.message ||
            `Saved marks for ${toSave.studentName} locally, but cloud database sync failed. Please retry.`
          : `Saved marks for ${toSave.studentName} offline (queued for cloud sync).`,
        res.syncedToCloud ? 'success' : 'error'
      );
    } catch (err: any) {
      setSyncState('offline_queued');
      const writeFailure = getLastFirestoreWriteFailure();
      showNotification(
        writeFailure?.message || err?.message || 'Failed to save assessment score to database.',
        'error'
      );
    } finally {
      setSavingId(null);
      setTimeout(() => {
        isInternalSaveRef.current = false;
      }, 250);
    }
  };

  // Delete broadsheet record entry via in-app modal
  const handleDeleteRow = (studentId: string, studentName: string) => {
    setPendingDeleteTarget({ studentId, studentName });
  };

  const confirmDeleteRow = async () => {
    if (!pendingDeleteTarget) return;
    const { studentId, studentName } = pendingDeleteTarget;
    const rec = recordsRef.current[studentId];
    setDeletingRowBusy(true);
    try {
      if (rec && rec.id) {
        await deleteAssessmentRecord(rec.id);
      }
      dirtyStudentIdsRef.current.delete(studentId);
      setRecords(prev => {
        const copy = { ...prev };
        delete copy[studentId];
        recordsRef.current = copy;
        return copy;
      });
      showNotification(`Assessment marks for ${studentName} removed.`);
      setPendingDeleteTarget(null);
    } catch {
      showNotification('Failed to remove record.', 'error');
    } finally {
      setDeletingRowBusy(false);
    }
  };

  // Save all rows in batch
  const handleSaveAllRows = async () => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    setSavingAll(true);
    setSyncState('saving');
    isInternalSaveRef.current = true;
    const toSaveList: StudentAssessmentRecord[] = [];
    const nowIso = new Date().toISOString();

    for (const entry of combinedEntries) {
      const rec = recordsRef.current[entry.studentId];
      if (rec && (hasTeacherEnteredSubjectScores(rec) || Boolean(rec.manualGradeEdit) || dirtyStudentIdsRef.current.has(entry.studentId))) {
        const sanitizedId = rec.id
          ? rec.id.replace(/[^a-zA-Z0-9_-]/g, '_')
          : buildCanonicalCaRecordId(
              entry.studentId,
              selectedSubjectId || currentSubjectName || 'sub',
              academicSession,
              term
            );
        toSaveList.push({
          ...rec,
          id: sanitizedId,
          studentId: entry.studentId,
          studentName: rec.studentName || entry.fullName,
          admissionNumber: rec.admissionNumber || entry.admissionNumber,
          classGrade: selectedClass,
          subjectId: selectedSubjectId,
          subjectName: currentSubjectName,
          academicSession,
          term,
          explicitlySaved: hasTeacherEnteredSubjectScores(rec) || Boolean(rec.manualGradeEdit),
          updatedAt: nowIso
        });
      }
    }

    if (toSaveList.length === 0) {
      setSavingAll(false);
      setSyncState('idle');
      isInternalSaveRef.current = false;
      showNotification('No entered or modified student scores to save yet.', 'error');
      return;
    }

    try {
      const res = await saveAssessmentBatch(toSaveList);
      dirtyStudentIdsRef.current.clear();
      setHasUnsavedChanges(false);
      setSyncState(res.syncedToCloud ? 'synced' : 'offline_queued');
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      const writeFailure = !res.syncedToCloud && isOnline ? getLastFirestoreWriteFailure() : null;
      showNotification(
        res.syncedToCloud
          ? `Entire broadsheet (${toSaveList.length} student records) committed to cloud database!`
          : isOnline
          ? writeFailure?.message ||
            `Saved ${toSaveList.length} records locally, but cloud database sync did not confirm. Please retry.`
          : `Saved ${toSaveList.length} records offline. Cloud sync will complete automatically when online.`,
        res.syncedToCloud ? 'success' : 'error'
      );
    } catch (err: any) {
      setSyncState('offline_queued');
      const writeFailure = getLastFirestoreWriteFailure();
      showNotification(
        writeFailure?.message || err?.message || 'Could not save all records to database.',
        'error'
      );
    } finally {
      setSavingAll(false);
      setTimeout(() => {
        isInternalSaveRef.current = false;
      }, 250);
    }
  };

  // Add new student score entry
  const handleOpenAddEntry = () => {
    const defaultStudent = classStudents[0];
    setEntryMode(classStudents.length > 0 ? 'existing' : 'new');
    setNewEntryForm({
      studentId: defaultStudent?.id || '',
      fullName: defaultStudent?.fullName || '',
      admissionNumber: defaultStudent?.admissionNumber || `HWHS/${new Date().getFullYear()}/${String(combinedEntries.length + 1).padStart(3, '0')}`,
      assignmentScore: 8,
      projectScore: 8,
      testScore: 16,
      examScore: 48,
      teacherComment: 'Impressive academic performance',
      registerInRoster: true
    });
    setShowAddEntryModal(true);
  };

  const handleSaveNewEntry = async (e: React.FormEvent) => {
    e.preventDefault();

    let studentId = newEntryForm.studentId;
    let studentName = newEntryForm.fullName.trim();
    let admissionNumber = newEntryForm.admissionNumber.trim().toUpperCase();

    if (entryMode === 'existing') {
      const existing = students.find(s => s.id === studentId);
      if (existing) {
        studentName = existing.fullName;
        admissionNumber = existing.admissionNumber;
      }
    } else {
      if (!studentName || !admissionNumber) {
        showNotification('Please enter student name and admission number', 'error');
        return;
      }
      studentId = `stu_broad_${Date.now()}`;

      // Optionally register new student in school database
      if (newEntryForm.registerInRoster) {
        const parts = studentName.split(' ');
        const first = parts[0] || studentName;
        const sur = parts.slice(1).join(' ') || 'Student';
        const newStu: Student = {
          id: studentId,
          admissionNumber,
          firstName: first,
          surname: sur,
          fullName: studentName,
          classGrade: selectedClass,
          academicSession,
          status: 'active',
          registeredAt: new Date().toISOString(),
          accessCode: generateStudentAccessCode(students.map(s => s.accessCode || ''))
        };
        try {
          await saveStudent(newStu);
          if (onRefreshData) onRefreshData();
        } catch (err) {
          console.warn('Could not register student in roster:', err);
        }
      }
    }

    const asg = Math.min(caWeights.assignmentMax, Math.max(0, Number(newEntryForm.assignmentScore) || 0));
    const proj = Math.min(caWeights.secondCaMax, Math.max(0, Number(newEntryForm.projectScore) || 0));
    const tst = Math.min(caWeights.firstCaMax, Math.max(0, Number(newEntryForm.testScore) || 0));
    const ex = Math.min(caWeights.examMax, Math.max(0, Number(newEntryForm.examScore) || 0));
    const total = Math.min(100, asg + proj + tst + ex);
    const gradeInfo = calculateGrade(total, settings.gradingScale);

    const sanitizedId = buildCanonicalCaRecordId(
      studentId,
      selectedSubjectId || currentSubjectName || 'sub',
      academicSession,
      term
    );
    const newRecord: StudentAssessmentRecord = {
      id: sanitizedId,
      studentId,
      studentName,
      admissionNumber,
      classGrade: selectedClass,
      subjectId: selectedSubjectId,
      subjectName: currentSubjectName,
      academicSession,
      term,
      assignmentScore: asg,
      firstCaScore: tst,
      secondCaScore: proj,
      projectScore: proj,
      testScore: tst,
      examScore: ex,
      totalScore: total,
      grade: gradeInfo.grade,
      remark: gradeInfo.remark,
      explicitlySaved: true,
      teacherComment: newEntryForm.teacherComment.trim(),
      updatedAt: new Date().toISOString()
    };

    try {
      isInternalSaveRef.current = true;
      const res = await saveAssessmentRecord(newRecord);
      setRecords(prev => {
        const next = { ...prev, [studentId]: newRecord };
        recordsRef.current = next;
        return next;
      });
      setShowAddEntryModal(false);
      setSyncState(res.syncedToCloud ? 'synced' : 'offline_queued');
      if (res.syncedToCloud) {
        showNotification(`Added and saved score for ${studentName} (${total}/${totalOverallMax})!`);
      } else {
        const writeFailure = getLastFirestoreWriteFailure();
        showNotification(
          writeFailure?.message ||
            `Saved ${studentName} locally, but cloud database sync failed. Check database permissions/quota.`,
          'error'
        );
      }
    } catch (err: any) {
      const writeFailure = getLastFirestoreWriteFailure();
      showNotification(
        writeFailure?.message || err?.message || 'Failed to add entry to database.',
        'error'
      );
    } finally {
      setTimeout(() => {
        isInternalSaveRef.current = false;
      }, 250);
    }
  };

  // Auto-fill 1st CA, 2nd CA, or Term's Exam column from verified CBT submissions for each student+subject
  const handleAutoFillFromCbt = async () => {
    setLoading(true);
    try {
      const [rawSubmissions, fetchedExams] = await Promise.all([
        fetchSubmissions(),
        exams.length > 0 ? Promise.resolve(exams) : fetchExaminations(false).catch(() => [])
      ]);
      const submissions = enrichSubmissionsWithOrdinals(rawSubmissions || []);
      const examById = new Map<string, Examination>();
      fetchedExams.forEach(ex => { if (ex?.id) examById.set(ex.id, ex); });

      let filledCount = 0;
      const syncedColumns = new Set<string>();
      const copy = { ...recordsRef.current };
      const changedRecords: StudentAssessmentRecord[] = [];
      const cleanSubj = currentSubjectName.trim().toLowerCase();
      const normClass = (v?: string) => (v || '').trim().toLowerCase().replace(/[\s\-_]/g, '');
      const normSess = (v?: string) => (v || '').trim().replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
      const normTerm = (v?: string) => {
        const clean = (v || '').trim().toLowerCase().replace(/[\s\-_]/g, '');
        if (clean.startsWith('first') || clean === '1st') return '1stterm';
        if (clean.startsWith('second') || clean === '2nd') return '2ndterm';
        if (clean.startsWith('third') || clean === '3rd') return '3rdterm';
        return clean;
      };
      const targetClassKey = normClass(selectedClass);
      const targetSessKey = normSess(academicSession);
      const targetTermKey = normTerm(term);

      // Index matching subject + class + session + term submissions in O(submissions)
      const subsByStudentId = new Map<string, typeof submissions>();
      const subsByAdm = new Map<string, typeof submissions>();
      for (const s of submissions) {
        const ex = examById.get(s.examId);
        const matchesSubj =
          (ex?.subjectId && selectedSubjectId && ex.subjectId === selectedSubjectId) ||
          (!!s.subject && s.subject.trim().toLowerCase() === cleanSubj);
        if (!matchesSubj) continue;

        const subClass = normClass(s.classGrade || ex?.classGrade);
        if (targetClassKey && subClass && subClass !== targetClassKey) continue;

        const subSess = normSess(s.academicSession || ex?.academicSession);
        if (targetSessKey && subSess && subSess !== targetSessKey) continue;

        const subTerm = normTerm(s.term || ex?.term);
        if (targetTermKey && subTerm && subTerm !== targetTermKey) continue;

        if (s.studentId) {
          const arr = subsByStudentId.get(s.studentId) || [];
          arr.push(s);
          subsByStudentId.set(s.studentId, arr);
        }
        if (s.admissionNumber) {
          const adm = s.admissionNumber.trim().toUpperCase();
          const arr = subsByAdm.get(adm) || [];
          arr.push(s);
          subsByAdm.set(adm, arr);
        }
      }

      for (const entry of combinedEntries) {
        const mergedSubMap = new Map<string, (typeof submissions)[number]>();
        (subsByStudentId.get(entry.studentId) || []).forEach(s => {
          mergedSubMap.set(s.id || `${s.examId}_${s.submittedAt}`, s);
        });
        if (entry.admissionNumber) {
          (subsByAdm.get(entry.admissionNumber.trim().toUpperCase()) || []).forEach(s => {
            mergedSubMap.set(s.id || `${s.examId}_${s.submittedAt}`, s);
          });
        }
        const studentMatches = Array.from(mergedSubMap.values()).sort(
          (a, b) => new Date(a.submittedAt || 0).getTime() - new Date(b.submittedAt || 0).getTime()
        );

        if (studentMatches.length > 0) {
          filledCount++;
          const existing = copy[entry.studentId] || {
            id: buildCanonicalCaRecordId(
              entry.studentId,
              selectedSubjectId || currentSubjectName || 'sub',
              academicSession,
              term
            ),
            studentId: entry.studentId,
            studentName: entry.fullName,
            admissionNumber: entry.admissionNumber,
            classGrade: selectedClass,
            subjectId: selectedSubjectId,
            subjectName: currentSubjectName,
            academicSession,
            term,
            assignmentScore: 0,
            firstCaScore: 0,
            secondCaScore: 0,
            projectScore: 0,
            testScore: 0,
            examScore: 0,
            totalScore: 0,
            grade: 'F',
            remark: 'Fail',
            updatedAt: new Date().toISOString()
          };

          const prevCbtComponents = new Set<CbtTargetComponent>();
          (existing.examEntries || []).forEach(e => {
            prevCbtComponents.add(e.targetCaComponent || 'exam');
          });

          const examEntries: CbtExamEntry[] = studentMatches.map((sub, i) => {
            const targetComp: CbtTargetComponent = resolveExamTargetComponent(examById.get(sub.examId), sub);
            const compMax = getTargetComponentMax(targetComp, caWeights);
            const scaled = Math.min(compMax, Math.max(0, Math.round(((sub.percentage || 0) / 100) * compMax)));
            syncedColumns.add(formatTargetComponentLabel(targetComp, caWeights));
            return {
              submissionId: sub.id || `sub_${sub.examId}_${i}`,
              examId: sub.examId,
              examTitle: sub.examTitle,
              sittingNumber: i + 1,
              sittingLabel: formatOrdinalExamLabel(i + 1),
              targetCaComponent: targetComp,
              rawScore: sub.score,
              totalQuestions: sub.totalQuestions,
              percentage: sub.percentage,
              scaledScore: scaled,
              examMax: compMax,
              submittedAt: sub.submittedAt
            };
          });

          let firstCa = existing.firstCaScore ?? existing.testScore ?? 0;
          let secondCa = existing.secondCaScore ?? existing.projectScore ?? 0;
          let examVal = existing.examScore ?? 0;

          const firstCaEntries = examEntries.filter(e => e.targetCaComponent === 'first_ca');
          if (firstCaEntries.length > 0) {
            firstCa = Math.min(
              caWeights.firstCaMax,
              Math.round(firstCaEntries.reduce((sum, item) => sum + item.scaledScore, 0) / firstCaEntries.length)
            );
          } else if (prevCbtComponents.has('first_ca') && !existing.manualScoreEdit) {
            firstCa = 0;
          }

          const secondCaEntries = examEntries.filter(e => e.targetCaComponent === 'second_ca');
          if (secondCaEntries.length > 0) {
            secondCa = Math.min(
              caWeights.secondCaMax,
              Math.round(secondCaEntries.reduce((sum, item) => sum + item.scaledScore, 0) / secondCaEntries.length)
            );
          } else if (prevCbtComponents.has('second_ca') && !existing.manualScoreEdit) {
            secondCa = 0;
          }

          const termExamEntries = examEntries.filter(e => (e.targetCaComponent || 'exam') === 'exam');
          if (termExamEntries.length > 0) {
            examVal = Math.min(
              caWeights.examMax,
              Math.round(termExamEntries.reduce((sum, item) => sum + item.scaledScore, 0) / termExamEntries.length)
            );
          } else if (prevCbtComponents.has('exam') && !existing.manualScoreEdit) {
            examVal = 0;
          }

          const total = Math.min(totalOverallMax, (existing.assignmentScore || 0) + firstCa + secondCa + examVal);
          const pct = totalOverallMax > 0 ? Math.round((total / totalOverallMax) * 100) : total;
          const gradeInfo = calculateGrade(pct, settings.gradingScale);

          const updatedRec: StudentAssessmentRecord = {
            ...existing,
            firstCaScore: firstCa,
            secondCaScore: secondCa,
            testScore: firstCa,
            projectScore: secondCa,
            examScore: examVal,
            totalScore: total,
            grade: existing.manualGradeEdit && existing.grade ? existing.grade : gradeInfo.grade,
            remark: existing.manualGradeEdit && existing.remark ? existing.remark : gradeInfo.remark,
            cbtSubmissionId: studentMatches[studentMatches.length - 1].id,
            examEntries,
            isAutoSynced: true,
            explicitlySaved: true,
            updatedAt: new Date().toISOString()
          };
          copy[entry.studentId] = updatedRec;
          dirtyStudentIdsRef.current.add(entry.studentId);
          changedRecords.push(updatedRec);
        }
      }

      recordsRef.current = copy;
      setRecords(copy);

      if (changedRecords.length > 0) {
        setHasUnsavedChanges(true);
        setSyncState('saving');
        isInternalSaveRef.current = true;
        stageCaRecordsLocalDraft(changedRecords);
        setTimeout(() => {
          isInternalSaveRef.current = false;
        }, 150);
        await flushAutoSave();
      }

      const colSummary = Array.from(syncedColumns).join(', ') || caWeights.examLabel;
      showNotification(`Auto-filled ${filledCount} student record(s) into ${colSummary} and synced to database!`);
    } catch {
      showNotification('Failed to auto-fill CBT scores.', 'error');
    } finally {
      setLoading(false);
    }
  };

  // Export full CSV
  const handleExportCsv = () => {
    const headers = [
      'Admission Number',
      'Student Name',
      'Class',
      'Subject',
      'Session',
      'Term',
      `${caWeights.assignmentLabel} (${caWeights.assignmentMax})`,
      `${caWeights.firstCaLabel} (${caWeights.firstCaMax})`,
      `${caWeights.secondCaLabel} (${caWeights.secondCaMax})`,
      `Total CA (${totalCaMax})`,
      `${caWeights.examLabel} (${caWeights.examMax})`,
      `Total Score (${totalOverallMax})`,
      'Grade',
      'Remark',
      'Teacher / Admin Comment'
    ];

    const rows = combinedEntries.map(entry => {
      const rec = records[entry.studentId];
      const asg = rec?.assignmentScore || 0;
      const tst = rec?.firstCaScore ?? rec?.testScore ?? 0;
      const proj = rec?.secondCaScore ?? rec?.projectScore ?? 0;
      const caTot = asg + proj + tst;
      const ex = rec?.examScore || 0;
      const tot = rec?.totalScore || (caTot + ex);
      const gr = normalizeDisplayGrade(rec?.grade, tot, rec?.manualGradeEdit) || 'F';
      const rem = rec?.remark || calculateGrade(tot, settings.gradingScale).remark;
      const cmt = rec?.teacherComment || '';

      return [
        `"${rec?.admissionNumber || entry.admissionNumber}"`,
        `"${rec?.studentName || entry.fullName}"`,
        `"${selectedClass}"`,
        `"${currentSubjectName}"`,
        `"${academicSession}"`,
        `"${term}"`,
        asg,
        tst,
        proj,
        caTot,
        ex,
        tot,
        `"${gr}"`,
        `"${rem}"`,
        `"${cmt}"`
      ].join(',');
    });

    const csv = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `ca_broadsheet_${selectedClass}_${currentSubjectName.replace(/\s+/g, '_')}_${term}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Export structured Excel (.xlsx) broadsheet
  const handleExportExcel = () => {
    exportSubjectBroadsheetToExcel({
      schoolName: settings.schoolName,
      classGrade: selectedClass,
      subjectName: currentSubjectName,
      academicSession,
      term,
      caMeta: caWeights,
      rows: combinedEntries.map(entry => {
        const rec = records[entry.studentId];
        const asg = rec?.assignmentScore || 0;
        const tst = rec?.firstCaScore ?? rec?.testScore ?? 0;
        const proj = rec?.secondCaScore ?? rec?.projectScore ?? 0;
        const ex = rec?.examScore || 0;
        const tot = rec?.totalScore || (asg + tst + proj + ex);
        const gr = normalizeDisplayGrade(rec?.grade, tot, rec?.manualGradeEdit) || (tot > 0 ? 'F' : '-');
        const rem = rec?.remark || (tot > 0 ? calculateGrade(tot, settings.gradingScale).remark : '-');
        return {
          admissionNumber: rec?.admissionNumber || entry.admissionNumber,
          studentName: rec?.studentName || entry.fullName,
          assignmentScore: asg,
          firstCaScore: tst,
          secondCaScore: proj,
          examScore: ex,
          totalScore: tot,
          grade: gr,
          remark: rem,
          teacherComment: rec?.teacherComment || ''
        };
      }),
      classAverage: classAvg,
      highestScore,
      passRate
    });
  };

  // Memoized quick statistics across scored cohort rows (excludes blank/unentered rows)
  const { classAvg, highestScore, passRate } = useMemo(() => {
    let count = 0;
    let sum = 0;
    let highest = 0;
    let passes = 0;
    const passMark = settings.passMarkPercentage || 50;
    for (let i = 0; i < combinedEntries.length; i++) {
      const rec = records[combinedEntries[i].studentId];
      if (!rec || (!hasTeacherEnteredSubjectScores(rec) && !(rec.totalScore > 0))) continue;
      const score = Number(rec.totalScore || 0);
      count++;
      sum += score;
      if (score > highest) highest = score;
      if (score >= passMark) passes++;
    }
    return {
      classAvg: count > 0 ? (sum / count).toFixed(1) : '0',
      highestScore: highest,
      passRate: count > 0 ? Math.round((passes / count) * 100) : 0
    };
  }, [combinedEntries, records, settings.passMarkPercentage]);

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-6">
      {/* Header */}
      <div className="pb-6 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-amber-50 text-amber-900 text-[11px] font-bold border border-amber-200 uppercase tracking-wide mb-1">
            <FileSpreadsheet className="w-3.5 h-3.5 text-amber-700" />
            <span>Master CA Broadsheet Authority</span>
          </div>
          <h2 className="text-xl font-black text-slate-900">Continuous Assessment & Terminal Broadsheet</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Full admin power to edit every mark, customize student details, add new entries, auto-sync CBT papers, and save directly to the database.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {syncState === 'saving' && (
            <span className="px-2.5 py-1 bg-amber-100 border border-amber-300 text-amber-900 text-xs font-bold rounded-lg animate-pulse">
              Auto-saving...
            </span>
          )}
          {syncState === 'synced' && !hasUnsavedChanges && (
            <span className="px-2.5 py-1 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold rounded-lg flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>Saved to Cloud</span>
            </span>
          )}
          {syncState === 'offline_queued' && (
            <button
              type="button"
              onClick={() =>
                flushDirtyCaRecords().then(r => {
                  if (r.syncedToCloud && r.remaining === 0) {
                    setSyncState('synced');
                    showNotification('Pending broadsheet scores synchronized to cloud database!');
                  } else {
                    const writeFailure = getLastFirestoreWriteFailure();
                    showNotification(
                      writeFailure?.message ||
                        'Cloud sync could not complete yet. Verify network, quota, or Firestore rules.',
                      'error'
                    );
                  }
                })
              }
              className="px-2.5 py-1 bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold rounded-lg flex items-center gap-1 cursor-pointer hover:bg-amber-100"
            >
              <RefreshCw className="w-3 h-3 text-amber-700" />
              <span>Saved Locally · Sync Pending</span>
            </button>
          )}

          <button
            onClick={handleOpenAddEntry}
            className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer shadow-sm transition-all"
          >
            <Plus className="w-4 h-4 text-amber-400" />
            <span>Add Student Entry</span>
          </button>

          <button
            onClick={handleAutoFillFromCbt}
            disabled={loading}
            className="px-3 py-2 bg-blue-50 hover:bg-blue-100 text-blue-900 border border-blue-200 font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer shadow-xs"
            title="Auto-fill Exam column from candidate CBT submissions"
          >
            <Sparkles className="w-3.5 h-3.5 text-blue-700" />
            <span>Auto-Fill from CBT</span>
          </button>

          <button
            onClick={handleExportCsv}
            className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </button>

          <button
            onClick={handleExportExcel}
            className="px-3 py-2 bg-emerald-700 hover:bg-emerald-600 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer shadow-xs"
            title="Download subject broadsheet as Excel (.xlsx)"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-200" />
            <span>Export Excel</span>
          </button>

          <button
            onClick={() => setShowMasterMatrixModal(true)}
            className="px-3.5 py-2 bg-amber-100 hover:bg-amber-200 text-amber-950 border border-amber-300 font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer shadow-xs transition-all"
            title="View all subjects together, compute class positions (1st, 2nd, 3rd...) and sync class averages to reports"
          >
            <Trophy className="w-3.5 h-3.5 text-amber-700" />
            <span>Master Class Matrix & Ranks</span>
          </button>

          <button
            onClick={() => setShowBatchModal(true)}
            className="px-3.5 py-2 bg-blue-900 hover:bg-blue-800 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer shadow-sm transition-all"
            title="Batch print official 2-page report sheets for entire class or selected students"
          >
            <Printer className="w-3.5 h-3.5 text-amber-300" />
            <span>Batch Print Slips</span>
          </button>

          <button
            type="button"
            onClick={() => setShowCustomizeColumns(prev => !prev)}
            className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-300 font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-slate-600" />
            <span>Edit Headings & Marks</span>
          </button>

          <button
            onClick={handleSaveAllRows}
            disabled={savingAll || combinedEntries.length === 0}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-xl shadow-md flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>{savingAll ? 'Saving Broadsheet...' : 'Save All Scores'}</span>
          </button>
        </div>
      </div>

      {/* Inline Editable Column Headings & Weights Customizer */}
      {showCustomizeColumns && (
        <div className="p-4 rounded-xl bg-blue-50/70 border border-blue-200 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-black text-blue-950 uppercase">
                Customize Assessment Column Headings & Max Marks
              </h4>
              <p className="text-[11px] text-blue-800">
                Applies across Admin Broadsheet, Teacher Broadsheet, and Student Report Slip (Default: 10 / 20 / 20 / 50).
              </p>
            </div>
            <span className={`text-xs font-mono font-bold px-2.5 py-1 rounded-lg ${totalOverallMax === 100 ? 'bg-emerald-100 text-emerald-900' : 'bg-amber-100 text-amber-900'}`}>
              Total CA: {totalCaMax} · Grand Total: {totalOverallMax}/100
            </span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="bg-white p-2.5 rounded-lg border border-blue-200 space-y-1.5">
              <input
                type="text"
                value={caWeights.assignmentLabel}
                onChange={(e) => setCaWeights({ ...caWeights, assignmentLabel: e.target.value })}
                className="w-full px-2 py-1 text-xs font-bold border border-slate-300 rounded"
              />
              <input
                type="number"
                min="0"
                max="50"
                value={caWeights.assignmentMax}
                onChange={(e) => setCaWeights({ ...caWeights, assignmentMax: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full px-2 py-1 text-sm font-black border border-slate-300 rounded text-center"
              />
            </div>
            <div className="bg-white p-2.5 rounded-lg border border-blue-200 space-y-1.5">
              <input
                type="text"
                value={caWeights.firstCaLabel}
                onChange={(e) => setCaWeights({ ...caWeights, firstCaLabel: e.target.value })}
                className="w-full px-2 py-1 text-xs font-bold border border-slate-300 rounded"
              />
              <input
                type="number"
                min="0"
                max="50"
                value={caWeights.firstCaMax}
                onChange={(e) => {
                  const v = Math.max(0, Number(e.target.value) || 0);
                  setCaWeights({ ...caWeights, firstCaMax: v, testMax: v });
                }}
                className="w-full px-2 py-1 text-sm font-black border border-slate-300 rounded text-center"
              />
            </div>
            <div className="bg-white p-2.5 rounded-lg border border-blue-200 space-y-1.5">
              <input
                type="text"
                value={caWeights.secondCaLabel}
                onChange={(e) => setCaWeights({ ...caWeights, secondCaLabel: e.target.value })}
                className="w-full px-2 py-1 text-xs font-bold border border-slate-300 rounded"
              />
              <input
                type="number"
                min="0"
                max="50"
                value={caWeights.secondCaMax}
                onChange={(e) => {
                  const v = Math.max(0, Number(e.target.value) || 0);
                  setCaWeights({ ...caWeights, secondCaMax: v, projectMax: v });
                }}
                className="w-full px-2 py-1 text-sm font-black border border-slate-300 rounded text-center"
              />
            </div>
            <div className="bg-white p-2.5 rounded-lg border border-amber-300 space-y-1.5">
              <input
                type="text"
                value={caWeights.examLabel}
                onChange={(e) => setCaWeights({ ...caWeights, examLabel: e.target.value })}
                className="w-full px-2 py-1 text-xs font-bold border border-slate-300 rounded"
              />
              <input
                type="number"
                min="0"
                max="100"
                value={caWeights.examMax}
                onChange={(e) => setCaWeights({ ...caWeights, examMax: Math.max(0, Number(e.target.value) || 0) })}
                className="w-full px-2 py-1 text-sm font-black border border-slate-300 rounded text-center"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowCustomizeColumns(false)}
              className="px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-white rounded-lg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSaveCaWeights}
              disabled={savingWeights}
              className="px-4 py-1.5 bg-blue-900 hover:bg-blue-950 text-white text-xs font-bold rounded-lg cursor-pointer"
            >
              {savingWeights ? 'Saving...' : 'Save Headings & Weights'}
            </button>
          </div>
        </div>
      )}

      {/* Cohort Selectors & Filters */}
      <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div>
          <label className="block text-[11px] font-bold uppercase text-slate-600 mb-1">Target Class</label>
          <select
            value={selectedClass}
            onChange={(e) => setSelectedClass(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl font-bold text-slate-900 cursor-pointer"
          >
            {classes.map(c => (
              <option key={c.id} value={c.code}>{c.code} - {c.name}</option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-bold uppercase text-slate-600 mb-1">Subject</label>
          <select
            value={selectedSubjectId}
            onChange={(e) => setSelectedSubjectId(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl font-bold text-slate-900 cursor-pointer"
          >
            {subjects.map(s => (
              <option key={s.id} value={s.id}>{s.name} ({s.code})</option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-bold uppercase text-slate-600 mb-1">Academic Session</label>
          <input
            type="text"
            value={academicSession}
            onChange={(e) => setAcademicSession(e.target.value)}
            className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl font-mono text-slate-900"
          />
        </div>

        <div>
          <label className="block text-[11px] font-bold uppercase text-slate-600 mb-1">Term</label>
          <select
            value={term}
            onChange={(e) => setTerm(e.target.value as any)}
            className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl font-bold text-slate-900 cursor-pointer"
          >
            <option value="1st Term">1st Term</option>
            <option value="2nd Term">2nd Term</option>
            <option value="3rd Term">3rd Term</option>
          </select>
        </div>
      </div>

      {/* Analytics KPI Ribbon */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-3 bg-blue-50/60 border border-blue-200 rounded-xl">
          <div className="text-[10px] font-bold text-blue-900 uppercase">Enrolled Candidates</div>
          <div className="text-xl font-black text-blue-950 mt-0.5">{combinedEntries.length}</div>
        </div>
        <div className="p-3 bg-amber-50/60 border border-amber-200 rounded-xl">
          <div className="text-[10px] font-bold text-amber-900 uppercase">Class Average</div>
          <div className="text-xl font-black text-amber-950 mt-0.5">{classAvg} / 100</div>
        </div>
        <div className="p-3 bg-emerald-50/60 border border-emerald-200 rounded-xl">
          <div className="text-[10px] font-bold text-emerald-900 uppercase">Highest Score</div>
          <div className="text-xl font-black text-emerald-950 mt-0.5">{highestScore} / 100</div>
        </div>
        <div className="p-3 bg-purple-50/60 border border-purple-200 rounded-xl">
          <div className="text-[10px] font-bold text-purple-900 uppercase">Pass Rate (≥{settings.passMarkPercentage || 50}%)</div>
          <div className="text-xl font-black text-purple-950 mt-0.5">{passRate}%</div>
        </div>
      </div>

      {/* Search within class */}
      <div className="relative">
        <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
        <input
          type="text"
          placeholder="Filter broadsheet by student name, admission number, or grade (A, B, C...)"
          value={searchFilter}
          onChange={(e) => setSearchFilter(e.target.value)}
          className="w-full pl-10 pr-4 py-2.5 text-xs bg-slate-50 border border-slate-200 rounded-xl"
        />
      </div>

      {/* Broadsheet Table with Editable Fields */}
      <div className="overflow-x-auto border border-slate-200 rounded-xl shadow-xs">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-900 text-white text-[11px] font-bold uppercase tracking-wider">
              <th className="py-3 px-3">Student Name</th>
              <th className="py-3 px-2 w-28">Admission No</th>
              <th className="py-3 px-1 text-center w-16">{caWeights.assignmentLabel} ({caWeights.assignmentMax})</th>
              <th className="py-3 px-1 text-center w-16">{caWeights.firstCaLabel} ({caWeights.firstCaMax})</th>
              <th className="py-3 px-1 text-center w-16">{caWeights.secondCaLabel} ({caWeights.secondCaMax})</th>
              <th className="py-3 px-1 text-center w-14 bg-slate-800 text-amber-300">Total C.A ({totalCaMax})</th>
              <th className="py-3 px-1 text-center w-16 bg-blue-950 text-blue-300">{caWeights.examLabel} ({caWeights.examMax})</th>
              <th className="py-3 px-1 text-center w-14 bg-emerald-950 text-emerald-300">Total ({totalOverallMax})</th>
              <th className="py-3 px-1 text-center w-12">Grade</th>
              <th className="py-3 px-2 w-20">Remark</th>
              <th className="py-3 px-2">Teacher / Admin Comment</th>
              <th className="py-3 px-2 text-right min-w-[210px]">Action & Official Slip</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-slate-700">
            {filteredEntries.length === 0 ? (
              <tr>
                <td colSpan={12} className="py-10 text-center text-slate-400">
                  <div className="max-w-xs mx-auto space-y-2">
                    <p>No student scores recorded for {selectedClass}.</p>
                    <button
                      onClick={handleOpenAddEntry}
                      className="px-3 py-1.5 bg-blue-900 text-white rounded-lg text-xs font-bold"
                    >
                      + Add First Student Score
                    </button>
                  </div>
                </td>
              </tr>
            ) : (
              paginatedEntries.map(entry => {
                const rec = records[entry.studentId];
                const displayName = rec?.studentName !== undefined ? rec.studentName : entry.fullName;
                const displayAdm = rec?.admissionNumber !== undefined ? rec.admissionNumber : entry.admissionNumber;
                const asg = rec?.assignmentScore ?? 0;
                const tst = rec?.firstCaScore ?? rec?.testScore ?? 0;
                const proj = rec?.secondCaScore ?? rec?.projectScore ?? 0;
                const caTotal = asg + proj + tst;
                const exam = rec?.examScore ?? 0;
                const total = asg + proj + tst + exam;
                const pct = totalOverallMax > 0 ? Math.round((total / totalOverallMax) * 100) : total;
                const gradeInfo = calculateGrade(pct, settings.gradingScale);
                const displayGrade = rec
                  ? normalizeDisplayGrade(rec.grade, pct, rec.manualGradeEdit)
                  : gradeInfo.grade;
                const displayRemark = rec?.remark || gradeInfo.remark;
                const comment = rec?.teacherComment ?? '';

                const isSavedSuccess = savedSuccessId === entry.studentId;
                const isCurrentlySaving = savingId === entry.studentId;

                return (
                  <tr key={entry.studentId} className="hover:bg-amber-50/30 transition-colors">
                    {/* Editable Student Name */}
                    <td className="py-2 px-2">
                      <input
                        type="text"
                        value={displayName}
                        onChange={(e) => handleScoreChange(entry.studentId, 'studentName', e.target.value)}
                        className="w-full min-w-[130px] font-bold text-slate-900 bg-transparent hover:bg-white focus:bg-white border border-transparent hover:border-slate-300 focus:border-slate-900 rounded px-1.5 py-1 text-xs"
                        title="Click to edit student name"
                      />
                    </td>

                    {/* Editable Admission Number */}
                    <td className="py-2 px-1">
                      <input
                        type="text"
                        value={displayAdm}
                        onChange={(e) => handleScoreChange(entry.studentId, 'admissionNumber', e.target.value)}
                        className="w-full font-mono font-semibold text-slate-600 bg-transparent hover:bg-white focus:bg-white border border-transparent hover:border-slate-300 focus:border-slate-900 rounded px-1.5 py-1 text-[11px]"
                        title="Click to edit admission number"
                      />
                    </td>

                    {/* Assignment */}
                    <td className="py-2 px-1 text-center">
                      <input
                        type="number"
                        min="0"
                        max={caWeights.assignmentMax}
                        value={asg}
                        onChange={(e) => handleScoreChange(entry.studentId, 'assignmentScore', e.target.value)}
                        className="w-12 text-center py-1 bg-white border border-slate-300 rounded-lg font-bold text-slate-900 text-xs"
                      />
                    </td>

                    {/* 1st CA (testScore) */}
                    <td className="py-2 px-1 text-center">
                      <input
                        type="number"
                        min="0"
                        max={caWeights.firstCaMax}
                        value={tst}
                        onChange={(e) => handleScoreChange(entry.studentId, 'testScore', e.target.value)}
                        className="w-12 text-center py-1 bg-white border border-slate-300 rounded-lg font-bold text-slate-900 text-xs"
                      />
                      {rec?.examEntries && rec.examEntries.some(e => e.targetCaComponent === 'first_ca') && (
                        <div className="mt-1 flex flex-wrap justify-center gap-0.5 max-w-[90px] mx-auto">
                          {rec.examEntries
                            .filter(e => e.targetCaComponent === 'first_ca')
                            .map((ent, eIdx) => (
                              <span
                                key={ent.submissionId || eIdx}
                                className="text-[9px] font-mono font-bold px-1 py-0.5 rounded bg-blue-100 text-blue-950 border border-blue-300"
                                title={`${ent.sittingLabel} (${ent.examTitle}): ${ent.rawScore}/${ent.totalQuestions} (${ent.percentage}%)`}
                              >
                                CBT: {ent.scaledScore}
                              </span>
                            ))}
                        </div>
                      )}
                    </td>

                    {/* 2nd CA (projectScore) */}
                    <td className="py-2 px-1 text-center">
                      <input
                        type="number"
                        min="0"
                        max={caWeights.secondCaMax}
                        value={proj}
                        onChange={(e) => handleScoreChange(entry.studentId, 'projectScore', e.target.value)}
                        className="w-12 text-center py-1 bg-white border border-slate-300 rounded-lg font-bold text-slate-900 text-xs"
                      />
                      {rec?.examEntries && rec.examEntries.some(e => e.targetCaComponent === 'second_ca') && (
                        <div className="mt-1 flex flex-wrap justify-center gap-0.5 max-w-[90px] mx-auto">
                          {rec.examEntries
                            .filter(e => e.targetCaComponent === 'second_ca')
                            .map((ent, eIdx) => (
                              <span
                                key={ent.submissionId || eIdx}
                                className="text-[9px] font-mono font-bold px-1 py-0.5 rounded bg-indigo-100 text-indigo-950 border border-indigo-300"
                                title={`${ent.sittingLabel} (${ent.examTitle}): ${ent.rawScore}/${ent.totalQuestions} (${ent.percentage}%)`}
                              >
                                CBT: {ent.scaledScore}
                              </span>
                            ))}
                        </div>
                      )}
                    </td>

                    {/* CA Total (40) */}
                    <td className="py-2 px-1 text-center font-black font-mono bg-slate-50 text-slate-900 text-xs">
                      {caTotal}
                    </td>

                    {/* Exam */}
                    <td className="py-2 px-1 text-center">
                      <input
                        type="number"
                        min="0"
                        max={caWeights.examMax}
                        value={exam}
                        onChange={(e) => handleScoreChange(entry.studentId, 'examScore', e.target.value)}
                        className="w-12 text-center py-1 bg-blue-50/60 border border-blue-300 rounded-lg font-bold text-blue-950 text-xs"
                      />
                      {rec?.examEntries && rec.examEntries.some(e => (e.targetCaComponent || 'exam') === 'exam') && (
                        <div className="mt-1 flex flex-wrap justify-center gap-0.5 max-w-[110px] mx-auto">
                          {rec.examEntries
                            .filter(e => (e.targetCaComponent || 'exam') === 'exam')
                            .map((ent, eIdx) => (
                              <span
                                key={ent.submissionId || eIdx}
                                className="text-[9px] font-mono font-bold px-1 py-0.5 rounded bg-amber-100 text-amber-950 border border-amber-300"
                                title={`${ent.sittingLabel} (${ent.examTitle}): ${ent.rawScore}/${ent.totalQuestions} (${ent.percentage}%)`}
                              >
                                {ent.sittingLabel.replace(' Exam', '')}: {ent.scaledScore}
                              </span>
                            ))}
                        </div>
                      )}
                    </td>

                    {/* Total (100) */}
                    <td className="py-2 px-1 text-center font-black font-mono bg-emerald-50 text-emerald-950 text-xs">
                      {total}
                    </td>

                    {/* Editable Grade (A - F) */}
                    <td className="py-2 px-1 text-center">
                      <input
                        type="text"
                        maxLength={4}
                        value={displayGrade}
                        onChange={(e) => handleScoreChange(entry.studentId, 'grade', e.target.value)}
                        title="Auto-computed from score — click to edit grade manually"
                        className={`w-11 text-center px-1 py-0.5 rounded text-[11px] font-black font-mono uppercase border border-slate-300 focus:outline-none focus:ring-2 focus:ring-slate-900 ${getGradeColorClass(displayGrade)}`}
                      />
                    </td>

                    {/* Editable Remark */}
                    <td className="py-2 px-1">
                      <input
                        type="text"
                        value={displayRemark}
                        onChange={(e) => handleScoreChange(entry.studentId, 'remark', e.target.value)}
                        placeholder="Remark"
                        title="Click to edit remark"
                        className="w-20 text-[10px] font-semibold text-slate-700 uppercase bg-transparent hover:bg-white focus:bg-white border border-transparent hover:border-slate-300 focus:border-slate-900 rounded px-1 py-0.5 focus:outline-none"
                      />
                    </td>

                    {/* Editable Teacher / Admin Comment */}
                    <td className="py-2 px-2">
                      <input
                        type="text"
                        placeholder="Remarks / comments..."
                        value={comment}
                        onChange={(e) => handleScoreChange(entry.studentId, 'teacherComment', e.target.value)}
                        className="w-full min-w-[140px] px-2 py-1 text-xs border border-slate-200 rounded-lg bg-slate-50/60 focus:bg-white focus:border-slate-900 text-slate-900 placeholder:text-slate-400"
                      />
                    </td>

                    {/* Actions & Official Slip */}
                    <td className="py-2 px-2 text-right">
                      <div className="flex items-center justify-end gap-1.5 flex-wrap">
                        {/* Official 2-Page Report Slip Preview/Print */}
                        <button
                          type="button"
                          onClick={() => {
                            const enrolled = studentByIdMap.get(entry.studentId);
                            const stuObj: Student = enrolled || {
                              id: entry.studentId,
                              admissionNumber: displayAdm,
                              firstName: displayName.split(' ')[0] || 'Student',
                              surname: displayName.split(' ').slice(1).join(' ') || '',
                              fullName: displayName,
                              classGrade: selectedClass,
                              academicSession,
                              status: 'active',
                              registeredAt: new Date().toISOString()
                            };
                            setViewingOfficialSlipStudent(stuObj);
                          }}
                          className="px-2 py-1 bg-blue-50 hover:bg-blue-100 text-blue-900 border border-blue-200 text-[10px] font-bold rounded-lg flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                          title="View & print candidate's official 2-page Honey's World report sheet"
                        >
                          <Eye className="w-3 h-3 text-blue-700" />
                          <span>Official Slip</span>
                        </button>

                        {/* Evaluation Modal (Psychomotor, Skills, Comments, Next Term Fees) */}
                        <button
                          type="button"
                          onClick={() => {
                            const enrolled = studentByIdMap.get(entry.studentId);
                            const stuObj: Student = enrolled || {
                              id: entry.studentId,
                              admissionNumber: displayAdm,
                              firstName: displayName.split(' ')[0] || 'Student',
                              surname: displayName.split(' ').slice(1).join(' ') || '',
                              fullName: displayName,
                              classGrade: selectedClass,
                              academicSession,
                              status: 'active',
                              registeredAt: new Date().toISOString()
                            };
                            setEditingEvaluationStudent(stuObj);
                          }}
                          className="px-2 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 text-[10px] font-bold rounded-lg flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                          title="Edit psychomotor traits, skills ratings, remarks & fees"
                        >
                          <SlidersHorizontal className="w-3 h-3 text-amber-700" />
                          <span>Evaluation</span>
                        </button>

                        {/* Save Row Changes */}
                        <button
                          onClick={() => handleSaveSingleRow(entry)}
                          disabled={isCurrentlySaving}
                          className={`px-2.5 py-1 text-xs font-bold rounded-lg flex items-center gap-1 cursor-pointer transition-all disabled:opacity-50 ${
                            isSavedSuccess
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-900 hover:bg-slate-800 text-white'
                          }`}
                          title="Save changes for this student"
                        >
                          {isSavedSuccess ? (
                            <Check className="w-3 h-3 text-white" />
                          ) : (
                            <Save className="w-3 h-3 text-amber-400" />
                          )}
                          <span>{isCurrentlySaving ? '...' : isSavedSuccess ? 'Saved' : 'Save'}</span>
                        </button>

                        {rec && (
                          <button
                            onClick={() => handleDeleteRow(entry.studentId, displayName)}
                            className="p-1 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                            title="Delete this score entry"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Controls for Large Score Sheets */}
      {filteredEntries.length > PAGE_SIZE && (
        <div className="px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl flex flex-wrap items-center justify-between gap-3 text-xs">
          <span className="text-slate-600 font-medium">
            {showAllRows
              ? `Showing all ${filteredEntries.length} candidates`
              : `Showing ${(safePage - 1) * PAGE_SIZE + 1}–${Math.min(safePage * PAGE_SIZE, filteredEntries.length)} of ${filteredEntries.length} candidates`}
          </span>
          <div className="flex items-center gap-2">
            {!showAllRows && (
              <>
                <button
                  type="button"
                  disabled={safePage <= 1}
                  onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
                  className="px-3 py-1 bg-white border border-slate-300 rounded-lg font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                >
                  Previous
                </button>
                <span className="font-mono font-bold text-slate-700 px-1">
                  Page {safePage} / {totalPages}
                </span>
                <button
                  type="button"
                  disabled={safePage >= totalPages}
                  onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
                  className="px-3 py-1 bg-white border border-slate-300 rounded-lg font-bold text-slate-700 hover:bg-slate-100 disabled:opacity-40 cursor-pointer"
                >
                  Next
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setShowAllRows(prev => !prev)}
              className="px-3 py-1 bg-blue-50 border border-blue-200 text-blue-900 rounded-lg font-bold hover:bg-blue-100 cursor-pointer"
            >
              {showAllRows ? `Paginate (${PAGE_SIZE}/page)` : `Show All (${filteredEntries.length})`}
            </button>
          </div>
        </div>
      )}

      {/* Floating Bottom Quick-Save Ribbon */}
      <div className="p-4 bg-slate-900 rounded-xl text-white flex flex-col sm:flex-row items-center justify-between gap-3 shadow-lg">
        <div className="flex items-center gap-3">
          <FileSpreadsheet className="w-5 h-5 text-amber-400 shrink-0" />
          <div className="text-xs">
            <span className="font-bold">{currentSubjectName}</span> · Cohort: <strong>{selectedClass}</strong> ({combinedEntries.length} Recorded Candidates) · {term}
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={handleOpenAddEntry}
            className="px-3.5 py-2 bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs rounded-xl flex items-center gap-1.5 cursor-pointer border border-slate-700"
          >
            <Plus className="w-3.5 h-3.5 text-amber-400" />
            <span>Add Student</span>
          </button>

          <button
            onClick={handleSaveAllRows}
            disabled={savingAll || combinedEntries.length === 0}
            className="px-5 py-2 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs uppercase tracking-wider rounded-xl shadow-md transition-all flex items-center gap-2 cursor-pointer disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            <span>{savingAll ? 'Committing Broadsheet...' : 'Save Entire Broadsheet'}</span>
          </button>
        </div>
      </div>

      {/* Add New Student Score Entry Modal */}
      {showAddEntryModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden my-6 animate-fadeIn">
            <div className="bg-slate-900 text-white p-5 flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <Plus className="w-5 h-5 text-amber-400" />
                <h3 className="font-bold text-sm">Add New Student Score to Broadsheet</h3>
              </div>
              <button
                onClick={() => setShowAddEntryModal(false)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveNewEntry} className="p-6 space-y-4 max-h-[80vh] overflow-y-auto">
              {/* Entry Mode Switcher */}
              <div className="grid grid-cols-2 p-1 bg-slate-100 rounded-xl">
                <button
                  type="button"
                  onClick={() => setEntryMode('existing')}
                  className={`py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    entryMode === 'existing'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Select Enrolled Student
                </button>
                <button
                  type="button"
                  onClick={() => setEntryMode('new')}
                  className={`py-1.5 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                    entryMode === 'new'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Enter New Student
                </button>
              </div>

              {entryMode === 'existing' ? (
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">Select Enrolled Student</label>
                  <select
                    value={newEntryForm.studentId}
                    onChange={(e) => {
                      const selected = students.find(s => s.id === e.target.value);
                      if (selected) {
                        setNewEntryForm({
                          ...newEntryForm,
                          studentId: selected.id,
                          fullName: selected.fullName,
                          admissionNumber: selected.admissionNumber
                        });
                      }
                    }}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 cursor-pointer"
                  >
                    {classStudents.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.fullName} ({s.admissionNumber})
                      </option>
                    ))}
                  </select>
                </div>
              ) : (
                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Student Full Name</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. Samuel Olalekan"
                      value={newEntryForm.fullName}
                      onChange={(e) => setNewEntryForm({ ...newEntryForm, fullName: e.target.value })}
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900"
                    />
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-700 mb-1">Admission Number</label>
                    <input
                      type="text"
                      required
                      placeholder="e.g. HWHS/2025/099"
                      value={newEntryForm.admissionNumber}
                      onChange={(e) => setNewEntryForm({ ...newEntryForm, admissionNumber: e.target.value.toUpperCase() })}
                      className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl font-mono text-slate-900 font-bold"
                    />
                  </div>

                  <label className="flex items-center gap-2 text-xs text-slate-700 font-medium cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={newEntryForm.registerInRoster}
                      onChange={(e) => setNewEntryForm({ ...newEntryForm, registerInRoster: e.target.checked })}
                      className="rounded text-blue-900"
                    />
                    <span>Also register in school student database (issues instant CBT login passcode)</span>
                  </label>
                </div>
              )}

              {/* Score Inputs Grid */}
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-3">
                <div className="text-xs font-bold text-slate-700 uppercase">Input Assessment Marks:</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">
                      {caWeights.assignmentLabel} ({caWeights.assignmentMax})
                    </label>
                    <input
                      type="number"
                      min="0"
                      max={caWeights.assignmentMax}
                      value={newEntryForm.assignmentScore}
                      onChange={(e) => setNewEntryForm({ ...newEntryForm, assignmentScore: Number(e.target.value) || 0 })}
                      className="w-full text-center py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">
                      {caWeights.firstCaLabel} ({caWeights.firstCaMax})
                    </label>
                    <input
                      type="number"
                      min="0"
                      max={caWeights.firstCaMax}
                      value={newEntryForm.testScore}
                      onChange={(e) => setNewEntryForm({ ...newEntryForm, testScore: Number(e.target.value) || 0 })}
                      className="w-full text-center py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">
                      {caWeights.secondCaLabel} ({caWeights.secondCaMax})
                    </label>
                    <input
                      type="number"
                      min="0"
                      max={caWeights.secondCaMax}
                      value={newEntryForm.projectScore}
                      onChange={(e) => setNewEntryForm({ ...newEntryForm, projectScore: Number(e.target.value) || 0 })}
                      className="w-full text-center py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-bold"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-600 mb-1">
                      {caWeights.examLabel} ({caWeights.examMax})
                    </label>
                    <input
                      type="number"
                      min="0"
                      max={caWeights.examMax}
                      value={newEntryForm.examScore}
                      onChange={(e) => setNewEntryForm({ ...newEntryForm, examScore: Number(e.target.value) || 0 })}
                      className="w-full text-center py-1.5 text-xs bg-blue-50 border border-blue-300 rounded-lg font-bold text-blue-950"
                    />
                  </div>
                </div>

                {/* Live Calculated Total */}
                <div className="flex items-center justify-between text-xs pt-2 border-t border-slate-200">
                  <span className="font-bold text-slate-600">Calculated Terminal Total:</span>
                  <span className="font-black font-mono text-base text-emerald-950">
                    {(Number(newEntryForm.assignmentScore) || 0) +
                      (Number(newEntryForm.projectScore) || 0) +
                      (Number(newEntryForm.testScore) || 0) +
                      (Number(newEntryForm.examScore) || 0)}{' '}
                    / 100
                  </span>
                </div>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Teacher / Examiner Comment
                </label>
                <input
                  type="text"
                  placeholder="e.g. Excellent grasp of curriculum objectives"
                  value={newEntryForm.teacherComment}
                  onChange={(e) => setNewEntryForm({ ...newEntryForm, teacherComment: e.target.value })}
                  className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl"
                />
              </div>

              <div className="pt-3 border-t border-slate-100 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddEntryModal(false)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2.5 text-xs font-bold bg-slate-900 text-white rounded-xl shadow-md hover:bg-slate-800 cursor-pointer flex items-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5 text-amber-400" />
                  <span>Save Entry to Broadsheet</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Official 2-Page Honey's World Report Slip Preview Modal */}
      {viewingOfficialSlipStudent && (
        <div className="fixed inset-0 z-50 bg-slate-900/80 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl w-full max-w-5xl shadow-2xl overflow-hidden my-4 max-h-[96vh] flex flex-col">
            <div className="p-3 bg-slate-900 text-white flex items-center justify-between border-b border-slate-800 shrink-0 no-print">
              <div className="flex items-center gap-2">
                <Printer className="w-4 h-4 text-amber-400" />
                <span className="font-bold text-xs uppercase tracking-wider">
                  Official Report Slip Preview · {viewingOfficialSlipStudent.fullName} ({viewingOfficialSlipStudent.admissionNumber})
                </span>
              </div>
              <button
                onClick={() => setViewingOfficialSlipStudent(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-3 sm:p-5 flex-1 bg-slate-100/60">
              <HwsOfficialResultSlip
                student={viewingOfficialSlipStudent}
                draftRecords={Object.values(records)}
                academicSession={academicSession}
                term={term}
                settings={settings}
                isEditable={true}
                usePrintPortal={true}
                onSaved={() => {
                  showNotification(`Report card details for ${viewingOfficialSlipStudent.fullName} saved!`);
                }}
                onClose={() => setViewingOfficialSlipStudent(null)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Student Evaluation & Psychomotor / Skills Editor Modal */}
      {editingEvaluationStudent && (
        <StudentEvaluationEditorModal
          isOpen={Boolean(editingEvaluationStudent)}
          onClose={() => setEditingEvaluationStudent(null)}
          student={editingEvaluationStudent}
          academicSession={academicSession}
          term={term}
          onSaved={() => {
            showNotification(`Evaluation data saved for ${editingEvaluationStudent.fullName}!`);
            setEditingEvaluationStudent(null);
          }}
        />
      )}

      {/* Class / Batch Result Slips Printing Modal */}
      {showBatchModal && (
        <BatchResultSlipsModal
          isOpen={showBatchModal}
          onClose={() => setShowBatchModal(false)}
          students={students}
          classes={classes}
          settings={settings}
          initialClassFilter={selectedClass}
          academicSession={academicSession}
          term={term}
        />
      )}

      {/* Class-Wide All-Subjects Master Broadsheet & Ranking Matrix */}
      {showMasterMatrixModal && (
        <MasterClassBroadsheetModal
          isOpen={showMasterMatrixModal}
          onClose={() => setShowMasterMatrixModal(false)}
          classGrade={selectedClass}
          academicSession={academicSession}
          term={term}
          students={students}
          subjects={subjects}
          settings={settings}
          onSyncedNotice={(text, type) => showNotification(text, type)}
        />
      )}

      {/* In-app Delete Row Confirmation Modal */}
      {pendingDeleteTarget && (
        <div className="fixed inset-0 z-70 bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-rose-950 text-white px-5 py-4 flex items-center gap-2.5">
              <AlertCircle className="w-5 h-5 text-rose-300 shrink-0" />
              <h3 className="font-bold text-sm">Delete Broadsheet Assessment Entry</h3>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-700 leading-relaxed">
                Delete broadsheet assessment marks for <strong>"{pendingDeleteTarget.studentName}"</strong> in {currentSubjectName}?
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={deletingRowBusy}
                  onClick={() => setPendingDeleteTarget(null)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={deletingRowBusy}
                  onClick={confirmDeleteRow}
                  className="px-4 py-2 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {deletingRowBusy ? 'Deleting...' : 'Delete Entry'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
