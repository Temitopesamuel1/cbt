import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion } from 'motion/react';
import { soundscape, triggerCelebrationConfetti } from '../../services/soundscape';
import {
  BarChart3,
  BookOpen,
  FileSpreadsheet,
  Users,
  GraduationCap,
  School,
  Settings,
  Plus,
  Trash2,
  Edit3,
  Download,
  Upload,
  CheckCircle2,
  AlertCircle,
  Search,
  Filter,
  Eye,
  LogOut,
  Sparkles,
  ShieldAlert,
  ArrowRight,
  TrendingDown,
  TrendingUp,
  FileText,
  Calendar,
  Printer,
  Copy,
  Check,
  User,
  Clock,
  Lock,
  ShieldCheck,
  MessageSquare,
  Layers,
  Archive,
  CheckSquare,
  Activity,
  Image as ImageIcon,
  ListOrdered,
  KeyRound,
  RefreshCw,
  Award,
  ClipboardCheck,
  CalendarDays,
  X
} from 'lucide-react';
import { StudentBatchUploadModal } from './StudentBatchUploadModal';
import { StudentSlipsModal } from './StudentSlipsModal';
import { ContinuousAssessmentSheet } from './ContinuousAssessmentSheet';
import { TeacherProfileSection } from './TeacherProfileSection';
import { TeacherLessonNotesTab } from './TeacherLessonNotesTab';
import { BatchResultSlipsModal } from '../common/BatchResultSlipsModal';
import { CampusChatModal } from '../common/CampusChatModal';
import { StudentTimerResetModal } from '../common/StudentTimerResetModal';
import { LiveExamMonitorView } from '../common/LiveExamMonitorView';
import { TheoryMarkingQueueModal } from '../common/TheoryMarkingQueueModal';
import { AttendanceRegisterManager } from '../common/AttendanceRegisterManager';
import { ClassTimetableManager } from '../common/ClassTimetableManager';
import { FormattedAcademicText } from '../common/FormattedAcademicText';
import { compressImageFile } from '../../services/imageUtils';
import {
  Examination,
  Question,
  Student,
  Submission,
  SchoolClass,
  Subject,
  SchoolSettings,
  calculateGrade,
  generateStudentAccessCode,
  generateHallAccessPin,
  StaffMember,
  checkExamTimeWindow,
  enrichSubmissionsWithOrdinals,
  CbtTargetComponent,
  resolveCaWeights,
  resolveExamTargetComponent,
  formatTargetComponentLabel
} from '../../types/cbt';
import {
  fetchExaminations,
  saveExamination,
  deleteExamination,
  deleteExaminationsBatch,
  saveQuestionsBatch,
  fetchQuestions,
  saveQuestion,
  deleteQuestion,
  fetchStudents,
  saveStudent,
  deleteStudent,
  fetchSchoolClasses,
  saveSchoolClass,
  deleteSchoolClass,
  fetchSubjects,
  saveSubject,
  deleteSubject,
  fetchStaffMembers,
  updateTeacherProfile,
  fetchSchoolSettings,
  saveSchoolSettings,
  fetchSubmissions,
  logoutTeacher,
  reconcileExamTargetComponentInBroadsheet,
  renumberExamQuestions,
  hasDuplicateOrGappedQuestionNumbers,
  syncCloudSqlAndFirestore,
  syncDeviceSnapshotToCloudSql,
  hasPendingDualSyncOutbox
} from '../../services/firebase';

interface TeacherPortalProps {
  teacherEmail: string;
  teacherStaff?: StaffMember | null;
  currentSubroute?: string;
  onNavigateSubroute?: (subroute: string) => void;
  onProfileUpdated?: (updated: StaffMember) => void;
  onLogout: () => void;
  onGoToStudentPortal: () => void;
}

export const TeacherPortal: React.FC<TeacherPortalProps> = ({
  teacherEmail,
  teacherStaff,
  currentSubroute = '/teacher/dashboard',
  onNavigateSubroute,
  onProfileUpdated,
  onLogout,
  onGoToStudentPortal
}) => {
  // Active staff state with dynamic profile synchronization
  const [activeStaff, setActiveStaff] = useState<StaffMember | null>(teacherStaff || null);

  useEffect(() => {
    if (teacherStaff) {
      setActiveStaff(teacherStaff);
    }
  }, [teacherStaff]);

  const handleProfileUpdated = (updated: StaffMember) => {
    setActiveStaff(updated);
    try {
      sessionStorage.setItem('prime_edutech_active_teacher', JSON.stringify(updated));
    } catch {}
    if (onProfileUpdated) {
      onProfileUpdated(updated);
    }
  };

  // Determine active tab from subroute
  const getTabFromRoute = (route: string) => {
    if (route.includes('/assessment-sheet') || route.includes('/assessment') || route.includes('/gradebook')) return 'assessment-sheet';
    if (route.includes('/lesson-notes') || route.includes('/notes') || route.includes('/scheme')) return 'lesson-notes';
    if (route.includes('/live-monitor')) return 'live-monitor';
    if (route.includes('/attendance')) return 'attendance';
    if (route.includes('/timetable')) return 'timetable';
    if (route.includes('/profile') || route.includes('/security') || route.includes('/credentials')) return 'profile';
    if (route.includes('/examinations')) return 'examinations';
    if (route.includes('/questions')) return 'questions';
    if (route.includes('/students')) return 'students';
    if (route.includes('/subjects')) return 'subjects';
    if (route.includes('/classes')) return 'classes';
    if (route.includes('/results')) return 'results';
    if (route.includes('/analytics')) return 'analytics';
    if (route.includes('/settings')) return 'settings';
    return 'dashboard';
  };

  const [activeTab, setActiveTab] = useState<string>(getTabFromRoute(currentSubroute));

  // Sync with prop
  useEffect(() => {
    setActiveTab(getTabFromRoute(currentSubroute));
  }, [currentSubroute]);

  const handleTabChange = (tab: string) => {
    soundscape.playSfx('click');
    setActiveTab(tab);
    if (onNavigateSubroute) {
      onNavigateSubroute(`/teacher/${tab}`);
    }
  };

  // State
  const [exams, setExams] = useState<Examination[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string>('');
  const [selectedExamIds, setSelectedExamIds] = useState<Set<string>>(new Set());
  const [isSavingExam, setIsSavingExam] = useState(false);
  const [questions, setQuestions] = useState<Question[]>([]);
  const [replaceQuestionsOnUpload, setReplaceQuestionsOnUpload] = useState(true);
  const [isArrangingQuestions, setIsArrangingQuestions] = useState(false);
  const [students, setStudents] = useState<Student[]>([]);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [submissionsLoaded, setSubmissionsLoaded] = useState(false);
  const submissionsLoadInFlight = useRef<Promise<void> | null>(null);
  const [settings, setSettings] = useState<SchoolSettings>({
    schoolName: 'PRIME EDUTECH',
    academicSession: '2025/2026',
    currentTerm: '1st Term',
    passMarkPercentage: 50,
    allowImmediateResultViewing: true
  });
  const [loading, setLoading] = useState(false);
  const [showBatchResultSlipsModal, setShowBatchResultSlipsModal] = useState(false);
  const [showCampusChat, setShowCampusChat] = useState(false);
  const [toastNotice, setToastNotice] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const [isConfirmBusy, setIsConfirmBusy] = useState(false);

  const showToast = (text: string, type: 'success' | 'error' = 'success') => {
    setToastNotice({ text, type });
    setTimeout(() => {
      setToastNotice(prev => (prev?.text === text ? null : prev));
    }, 4500);
  };

  // Filter and Inspection States
  const [resultClassFilter, setResultClassFilter] = useState<string>('all');
  const [resultSubjectFilter, setResultSubjectFilter] = useState<string>('all');
  const [resultSearchQuery, setResultSearchQuery] = useState<string>('');

  const [studentClassFilter, setStudentClassFilter] = useState<string>('all');
  const [studentSearchQuery, setStudentSearchQuery] = useState<string>('');
  const [inspectingStudent, setInspectingStudent] = useState<Student | null>(null);

  const [editingTimeframeExam, setEditingTimeframeExam] = useState<Examination | null>(null);
  const [timeframeForm, setTimeframeForm] = useState<{ startDate: string; endDate: string }>({
    startDate: '',
    endDate: ''
  });

  // Teacher's authorized subjects (matches both ID and trimmed case-insensitive name)
  const authorizedSubjects = useMemo(() => {
    if (!activeStaff) return subjects;
    const assignedIds = new Set(activeStaff.assignedSubjectIds || []);
    const assignedNames = new Set(
      (activeStaff.assignedSubjectNames || [])
        .map(n => n.trim().toLowerCase())
        .filter(n => n && n !== 'general subject')
    );
    if (assignedIds.size === 0 && assignedNames.size === 0) {
      return subjects;
    }
    return subjects.filter(
      s => assignedIds.has(s.id) || assignedNames.has(s.name.trim().toLowerCase())
    );
  }, [subjects, activeStaff]);

  // Teacher's authorized exams
  const authorizedExams = useMemo(() => {
    if (!activeStaff) return exams;
    const assignedIds = new Set(activeStaff.assignedSubjectIds || []);
    const assignedNames = new Set(
      (activeStaff.assignedSubjectNames || [])
        .map(n => n.trim().toLowerCase())
        .filter(n => n && n !== 'general subject')
    );
    if (assignedIds.size === 0 && assignedNames.size === 0) {
      return exams;
    }
    return exams.filter(
      e => assignedNames.has((e.subjectName || '').trim().toLowerCase()) ||
           assignedIds.has(e.subjectId) ||
           e.teacherId === activeStaff.uniqueId ||
           e.teacherId === activeStaff.email
    );
  }, [exams, activeStaff]);

  // Teacher's authorized classes & students
  const authorizedClasses = useMemo(() => {
    if (!activeStaff || !activeStaff.assignedClasses || activeStaff.assignedClasses.length === 0) {
      return classes;
    }
    const clsSet = new Set(activeStaff.assignedClasses.map(c => c.trim().toUpperCase()));
    return classes.filter(c => clsSet.has(c.code.trim().toUpperCase()));
  }, [classes, activeStaff]);

  const authorizedStudents = useMemo(() => {
    if (!activeStaff || !activeStaff.assignedClasses || activeStaff.assignedClasses.length === 0) {
      return students;
    }
    const clsSet = new Set(activeStaff.assignedClasses.map(c => c.trim().toUpperCase()));
    return students.filter(s => clsSet.has((s.classGrade || '').trim().toUpperCase()));
  }, [students, activeStaff]);

  // Teacher's authorized results/submissions (enriched with chronological 1st Exam, 2nd Exam, ... labels)
  const authorizedSubmissions = useMemo(() => {
    const filtered = !activeStaff
      ? submissions
      : (() => {
          const assignedIds = new Set(activeStaff.assignedSubjectIds || []);
          const lowerSubjs = new Set(
            (activeStaff.assignedSubjectNames || [])
              .map(s => s.trim().toLowerCase())
              .filter(n => n && n !== 'general subject')
          );
          if (assignedIds.size === 0 && lowerSubjs.size === 0) {
            return submissions;
          }
          const authorizedExamIds = new Set(authorizedExams.map(e => e.id));
          return submissions.filter(sub => {
            if (authorizedExamIds.has(sub.examId)) return true;
            if (sub.subject && lowerSubjs.has(sub.subject.trim().toLowerCase())) return true;
            return false;
          });
        })();
    return enrichSubmissionsWithOrdinals(filtered);
  }, [submissions, activeStaff, authorizedExams]);

  // Modals
  const [showCreateExamModal, setShowCreateExamModal] = useState(false);
  const [editingExamId, setEditingExamId] = useState<string | null>(null);
  const [timerResetModalExam, setTimerResetModalExam] = useState<Examination | null>(null);
  const [showAddQuestionModal, setShowAddQuestionModal] = useState(false);
  const [showCsvImportModal, setShowCsvImportModal] = useState(false);
  const [showAddStudentModal, setShowAddStudentModal] = useState(false);
  const [showUploadStudentModal, setShowUploadStudentModal] = useState(false);
  const [showStudentSlipsModal, setShowStudentSlipsModal] = useState(false);
  const [copiedStudentCode, setCopiedStudentCode] = useState<string | null>(null);
  const [showAddClassModal, setShowAddClassModal] = useState(false);
  const [showAddSubjectModal, setShowAddSubjectModal] = useState(false);
  const [viewingSubmission, setViewingSubmission] = useState<Submission | null>(null);
  const [showTheoryMarkingModal, setShowTheoryMarkingModal] = useState(false);
  const [theoryInitialSubmission, setTheoryInitialSubmission] = useState<Submission | null>(null);

  // Forms
  const [examForm, setExamForm] = useState<Partial<Examination>>({
    title: '',
    subjectId: '',
    subjectName: '',
    classGrade: 'SS 2',
    academicSession: '2025/2026',
    term: '1st Term',
    examType: 'Final Examination',
    targetCaComponent: 'exam',
    durationMinutes: 15,
    totalQuestions: 10,
    instructions: 'Select the most accurate option from A to D. Ensure you conclude your paper before the countdown timer reaches zero.',
    status: 'published',
    startDate: '',
    endDate: '',
    shuffleQuestions: true,
    shuffleOptions: false,
    resultVisibility: 'immediate',
    enableAntiCheat: false,
    maxTabSwitches: 3,
    requireFullscreen: false,
    requireHallPin: false,
    hallAccessPin: '',
    enforceSingleDevice: true
  });

  const [questionForm, setQuestionForm] = useState<Partial<Question>>({
    questionNumber: 1,
    questionType: 'mcq',
    text: '',
    imageUrl: '',
    optionA: '',
    optionB: '',
    optionC: '',
    optionD: '',
    correctOption: 'A',
    maxMarks: 10,
    markingScheme: '',
    subject: '',
    topic: 'General Concepts',
    explanation: ''
  });
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);

  const [studentForm, setStudentForm] = useState({
    firstName: '',
    surname: '',
    admissionNumber: '',
    classGrade: 'SS 2'
  });

  const [classForm, setClassForm] = useState({
    name: '',
    code: '',
    arm: 'A'
  });

  const [subjectForm, setSubjectForm] = useState({
    name: '',
    code: '',
    department: 'Science & Tech'
  });

  // CSV
  const [csvText, setCsvText] = useState('');
  const [csvPreview, setCsvPreview] = useState<Partial<Question>[]>([]);
  const [csvError, setCsvError] = useState<string | null>(null);

  // Search query
  const [searchQuery, setSearchQuery] = useState('');

  // Load the large results collection only when a results view is opened.
  const loadTeacherSubmissions = async (forceServer = false, refresh = false) => {
    if (submissionsLoaded && !forceServer && !refresh) return;
    if (submissionsLoadInFlight.current) return submissionsLoadInFlight.current;
    const request = fetchSubmissions(undefined, undefined, forceServer)
      .then(value => {
        if (value) setSubmissions(value);
        setSubmissionsLoaded(true);
      })
      .catch(err => console.warn('Teacher submissions load warning:', err))
      .finally(() => { submissionsLoadInFlight.current = null; });
    submissionsLoadInFlight.current = request;
    return request;
  };

  // Initial / on-demand institutional data load (cached unless forceServer=true)
  const loadAllData = async (forceServer = false, includeSubmissions = true) => {
    setLoading(true);
    try {
      const [
        fetchedStaff,
        fetchedExams,
        fetchedClasses,
        fetchedSubjects,
        fetchedStudents,
        fetchedSettings
      ] = await Promise.all([
        fetchStaffMembers(forceServer),
        fetchExaminations(false, forceServer),
        fetchSchoolClasses(forceServer),
        fetchSubjects(forceServer),
        fetchStudents(undefined, forceServer),
        fetchSchoolSettings(forceServer)
      ]);

      if (fetchedStaff && fetchedStaff.length > 0) {
        const targetId = activeStaff?.id || teacherStaff?.id;
        const targetUnique = (activeStaff?.uniqueId || teacherStaff?.uniqueId || '').toUpperCase();
        const targetEmail = (activeStaff?.email || teacherEmail || '').toLowerCase();
        const matched = fetchedStaff.find(
          s =>
            (targetId && s.id === targetId) ||
            (targetUnique && s.uniqueId?.toUpperCase() === targetUnique) ||
            (targetEmail && s.email?.toLowerCase() === targetEmail)
        );
        if (matched) {
          setActiveStaff(matched);
          try {
            sessionStorage.setItem('prime_edutech_active_teacher', JSON.stringify(matched));
          } catch {}
          if (onProfileUpdated) {
            onProfileUpdated(matched);
          }
        }
      }

      if (fetchedExams) {
        setExams(fetchedExams);
        setSelectedExamId(prev => prev || fetchedExams[0]?.id || '');
      }
      if (fetchedClasses) setClasses(fetchedClasses);
      if (fetchedSubjects) setSubjects(fetchedSubjects);
      if (fetchedStudents) setStudents(fetchedStudents);
      if (fetchedSettings) setSettings(fetchedSettings);
      if (includeSubmissions) await loadTeacherSubmissions(forceServer);

      void syncDeviceSnapshotToCloudSql('teacher', forceServer);
      if (forceServer || hasPendingDualSyncOutbox()) {
        const syncRes = await syncCloudSqlAndFirestore(forceServer);
        if (forceServer) {
          if (syncRes.firestoreQuotaBlocked) {
            showToast(
              `Primary database synced. Secondary copy queued (${syncRes.queuedForFirestore} pending daily quota reset).`,
              'success'
            );
          } else if (syncRes.syncedToSql > 0 || syncRes.syncedToFirestore > 0) {
            showToast(
              `Both databases synced cleanly (${syncRes.syncedToSql} to Cloud SQL, ${syncRes.syncedToFirestore} to Firebase).`,
              'success'
            );
          } else {
            showToast('Both databases refreshed and up to date.', 'success');
          }
        }
      }
    } catch (err) {
      console.warn('Teacher data load warning:', err);
      if (forceServer) {
        showToast('Refresh completed with partial connectivity.', 'error');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'results' || activeTab === 'analytics') {
      void loadTeacherSubmissions();
    }
  }, [activeTab]);

  const refreshTeacherSections = async (sections: Set<string>) => {
    const jobs: Promise<void>[] = [];
    if (sections.has('staff')) jobs.push(fetchStaffMembers(false).then(v => {
      if (!v || !v.length) return;
      const targetId = activeStaff?.id || teacherStaff?.id;
      const targetUnique = (activeStaff?.uniqueId || teacherStaff?.uniqueId || '').toUpperCase();
      const targetEmail = (activeStaff?.email || teacherEmail || '').toLowerCase();
      const matched = v.find(s =>
        (targetId && s.id === targetId) ||
        (targetUnique && s.uniqueId?.toUpperCase() === targetUnique) ||
        (targetEmail && s.email?.toLowerCase() === targetEmail)
      );
      if (matched) {
        setActiveStaff(matched);
        try { sessionStorage.setItem('prime_edutech_active_teacher', JSON.stringify(matched)); } catch {}
        if (onProfileUpdated) onProfileUpdated(matched);
      }
    }));
    if (sections.has('exams')) jobs.push(fetchExaminations(false, false).then(v => {
      if (v) { setExams(v); setSelectedExamId(prev => prev || v[0]?.id || ''); }
    }));
    if (sections.has('classes')) jobs.push(fetchSchoolClasses(false).then(v => { if (v) setClasses(v); }));
    if (sections.has('subjects')) jobs.push(fetchSubjects(false).then(v => { if (v) setSubjects(v); }));
    if (sections.has('students')) jobs.push(fetchStudents(undefined, false).then(v => { if (v) setStudents(v); }));
    if (sections.has('settings')) jobs.push(fetchSchoolSettings(false).then(v => { if (v) setSettings(v); }));
    if (sections.has('submissions') && submissionsLoaded) jobs.push(loadTeacherSubmissions(false, true));
    await Promise.all(jobs);
  };

  useEffect(() => {
    void loadAllData(false, false);

    const eventSections: Record<string, string> = {
      staffUpdated: 'staff', subjectsUpdated: 'subjects', classesUpdated: 'classes',
      prime_cbt_exams_updated: 'exams', studentsUpdated: 'students',
      schoolSettingsUpdated: 'settings', submissionsUpdated: 'submissions'
    };
    const typeSections: Record<string, string> = {
      STAFF_UPDATED: 'staff', STUDENTS_UPDATED: 'students', SUBJECTS_UPDATED: 'subjects',
      CLASSES_UPDATED: 'classes', EXAMS_UPDATED: 'exams', SUBMISSIONS_UPDATED: 'submissions',
      TIMER_RESTARTED: 'exams', TIMER_EXTENDED: 'exams',
      FORCE_SUBMIT_ATTEMPT: 'submissions', SCHOOL_SETTINGS_UPDATED: 'settings'
    };
    const pending = new Set<string>();
    let syncTimer: ReturnType<typeof setTimeout> | null = null;
    const scheduleLocalSync = (section: string) => {
      pending.add(section);
      if (syncTimer) clearTimeout(syncTimer);
      syncTimer = setTimeout(() => {
        const sections = new Set(pending);
        pending.clear();
        void refreshTeacherSections(sections).catch(err => console.warn('Teacher targeted sync warning:', err));
      }, 250);
    };

    const localHandlers = new Map<string, EventListener>();
    Object.entries(eventSections).forEach(([eventName, section]) => {
      const handler: EventListener = () => scheduleLocalSync(section);
      localHandlers.set(eventName, handler);
      window.addEventListener(eventName, handler);
    });

    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel('prime_cbt_sync_channel');
      bc.onmessage = (ev) => {
        const section = typeSections[ev.data?.type];
        if (section) scheduleLocalSync(section);
      };
    } catch {}

    return () => {
      if (syncTimer) clearTimeout(syncTimer);
      localHandlers.forEach((handler, eventName) => window.removeEventListener(eventName, handler));
      if (bc) {
        try { bc.close(); } catch {}
      }
    };
  }, []);

  // When selected exam changes, fetch questions
  useEffect(() => {
    if (selectedExamId) {
      fetchQuestions(selectedExamId).then((qs) => {
        if (qs) setQuestions(qs);
      });
    }
  }, [selectedExamId]);

  // Exam actions
  const handleOpenCreateExamModal = () => {
    setEditingExamId(null);
    const defaultSubject = authorizedSubjects[0] || subjects[0];
    const defaultClass = authorizedClasses[0]?.code || 'SS 2';
    setExamForm({
      title: '',
      subjectId: defaultSubject?.id || '',
      subjectName: defaultSubject?.name || '',
      classGrade: defaultClass,
      academicSession: settings.academicSession || '2025/2026',
      term: (settings.currentTerm as '1st Term' | '2nd Term' | '3rd Term') || '1st Term',
      examType: 'Final Examination',
      targetCaComponent: 'exam',
      durationMinutes: 15,
      totalQuestions: 10,
      instructions: 'Select the most accurate option from A to D. Ensure you conclude your paper before the countdown timer reaches zero.',
      status: 'published',
      startDate: '',
      endDate: '',
      shuffleQuestions: true,
      shuffleOptions: false,
      resultVisibility: 'immediate',
      enableAntiCheat: false,
      maxTabSwitches: 3,
      requireFullscreen: false,
      requireHallPin: false,
      hallAccessPin: generateHallAccessPin(),
      enforceSingleDevice: true
    });
    setShowCreateExamModal(true);
  };

  const handleOpenEditExamModal = (exam: Examination) => {
    setEditingExamId(exam.id);
    const resolvedTarget = resolveExamTargetComponent(exam);
    setExamForm({
      title: exam.title,
      subjectId: exam.subjectId,
      subjectName: exam.subjectName,
      classGrade: exam.classGrade,
      academicSession: exam.academicSession || settings.academicSession,
      term: exam.term,
      examType: exam.examType || (resolvedTarget === 'exam' ? 'Final Examination' : 'Continuous Assessment'),
      targetCaComponent: resolvedTarget,
      durationMinutes: exam.durationMinutes,
      totalQuestions: exam.totalQuestions,
      instructions: exam.instructions,
      status: exam.status,
      startDate: exam.startDate || '',
      endDate: exam.endDate || '',
      shuffleQuestions: exam.shuffleQuestions ?? true,
      shuffleOptions: exam.shuffleOptions ?? false,
      resultVisibility: exam.resultVisibility || 'immediate',
      enableAntiCheat: Boolean(exam.enableAntiCheat),
      maxTabSwitches: exam.maxTabSwitches ?? 3,
      requireFullscreen: Boolean(exam.requireFullscreen),
      requireHallPin: Boolean(exam.requireHallPin),
      hallAccessPin: exam.hallAccessPin || '',
      enforceSingleDevice: exam.enforceSingleDevice !== false
    });
    setShowCreateExamModal(true);
  };

  const handleSaveExam = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSavingExam) return;
    setIsSavingExam(true);

    try {
      const existingExam = editingExamId ? exams.find(ex => ex.id === editingExamId) : null;
      const targetExamId = existingExam ? existingExam.id : `exam-${Date.now()}`;
      const subjectObj =
        authorizedSubjects.find(s => s.id === examForm.subjectId) ||
        subjects.find(s => s.id === examForm.subjectId) ||
        authorizedSubjects[0] ||
        subjects[0];
      const targetClass = examForm.classGrade || authorizedClasses[0]?.code || 'SS 2';
      const targetCaComponent: CbtTargetComponent =
        (examForm.targetCaComponent as CbtTargetComponent) || 'exam';
      const derivedExamType =
        targetCaComponent === 'exam' ? 'Final Examination' : 'Continuous Assessment';

      const examData: Examination = {
        id: targetExamId,
        title: examForm.title?.trim() || `${targetClass} ${subjectObj?.name || 'Examination'}`,
        subjectId: subjectObj?.id || existingExam?.subjectId || 'sub-gen',
        subjectName: subjectObj?.name || existingExam?.subjectName || 'General Subject',
        classGrade: targetClass,
        academicSession: examForm.academicSession || settings.academicSession,
        term: ((examForm.term || settings.currentTerm) as '1st Term' | '2nd Term' | '3rd Term') || '1st Term',
        examType: examForm.examType || derivedExamType,
        targetCaComponent,
        durationMinutes: Number(examForm.durationMinutes) || 15,
        totalQuestions: Number(examForm.totalQuestions) || 10,
        instructions: examForm.instructions || 'Answer all objective questions.',
        teacherId: existingExam?.teacherId || activeStaff?.uniqueId || teacherEmail,
        teacherName: existingExam?.teacherName || activeStaff?.fullName || teacherEmail.split('@')[0],
        status: (examForm.status as 'draft' | 'published' | 'archived') || 'published',
        startDate: (examForm.startDate || '').trim(),
        endDate: (() => {
          const cleanEnd = (examForm.endDate || '').trim();
          if (((examForm.status as string) || 'published') === 'published' && cleanEnd) {
            const endMs = new Date(cleanEnd).getTime();
            if (!isNaN(endMs) && endMs <= Date.now()) return '';
          }
          return cleanEnd;
        })(),
        shuffleQuestions: Boolean(examForm.shuffleQuestions),
        shuffleOptions: Boolean(examForm.shuffleOptions),
        resultVisibility: (examForm.resultVisibility as 'immediate' | 'teacher_publish') || 'immediate',
        enableAntiCheat: Boolean(examForm.enableAntiCheat),
        maxTabSwitches: Math.max(1, Number(examForm.maxTabSwitches) || 3),
        requireFullscreen: Boolean(examForm.requireFullscreen),
        requireHallPin: Boolean(examForm.requireHallPin),
        hallAccessPin: examForm.requireHallPin
          ? (examForm.hallAccessPin || '').trim().toUpperCase() || generateHallAccessPin()
          : (examForm.hallAccessPin || '').trim().toUpperCase(),
        enforceSingleDevice: examForm.enforceSingleDevice !== false,
        createdAt: existingExam?.createdAt || new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };

      await saveExamination(examData);
      let syncNote = '';
      if (
        existingExam &&
        (resolveExamTargetComponent(existingExam) !== resolveExamTargetComponent(examData) ||
          existingExam.subjectId !== examData.subjectId ||
          existingExam.classGrade !== examData.classGrade)
      ) {
        const syncRes = await reconcileExamTargetComponentInBroadsheet(examData, existingExam).catch(() => null);
        if (syncRes && syncRes.updatedRecords > 0) {
          syncNote = ` Re-correlated ${syncRes.updatedRecords} student broadsheet record(s).`;
        }
      }
      if (existingExam) {
        setExams(prev => prev.map(ex => ex.id === examData.id ? examData : ex));
        showToast(`Examination "${examData.title}" updated (${formatTargetComponentLabel(targetCaComponent, settings.caWeights)}).${syncNote}`);
      } else {
        setExams(prev => [examData, ...prev]);
        showToast(`Examination "${examData.title}" created & mapped to ${formatTargetComponentLabel(targetCaComponent, settings.caWeights)}.`);
      }
      setSelectedExamId(examData.id);
      setShowCreateExamModal(false);
      setEditingExamId(null);
      // Reset form
      setExamForm({
        title: '',
        subjectId: authorizedSubjects[0]?.id || '',
        subjectName: authorizedSubjects[0]?.name || '',
        classGrade: authorizedClasses[0]?.code || 'SS 2',
        academicSession: settings.academicSession,
        term: settings.currentTerm as '1st Term' | '2nd Term' | '3rd Term',
        examType: 'Final Examination',
        targetCaComponent: 'exam',
        durationMinutes: 15,
        totalQuestions: 10,
        instructions: 'Select the most accurate option from A to D. Ensure you conclude your paper before the countdown timer reaches zero.',
        status: 'published',
        startDate: '',
        endDate: '',
        shuffleQuestions: true,
        shuffleOptions: false,
        resultVisibility: 'immediate',
        enableAntiCheat: false,
        maxTabSwitches: 3,
        requireFullscreen: false,
        requireHallPin: false,
        hallAccessPin: '',
        enforceSingleDevice: true
      });
    } catch (err) {
      console.error('Failed to save examination:', err);
      showToast('Unable to save examination. Please try again.', 'error');
    } finally {
      setIsSavingExam(false);
    }
  };

  // Mass actions for examinations
  const handleToggleExamSelection = (examId: string) => {
    setSelectedExamIds(prev => {
      const next = new Set(prev);
      if (next.has(examId)) next.delete(examId);
      else next.add(examId);
      return next;
    });
  };

  const handleSelectAllExams = () => {
    if (selectedExamIds.size === authorizedExams.length) {
      setSelectedExamIds(new Set());
    } else {
      setSelectedExamIds(new Set(authorizedExams.map(e => e.id)));
    }
  };

  const handleMassDeleteExams = () => {
    if (selectedExamIds.size === 0) return;
    const ids = Array.from(selectedExamIds);
    setPendingConfirm({
      title: `Delete ${ids.length} Examination(s)`,
      message: `Permanently delete ${ids.length} selected examination(s) and all their questions? Deleted exams will be removed from both Teacher and Student portals immediately.`,
      confirmLabel: `Delete ${ids.length} Exam(s)`,
      onConfirm: async () => {
        try {
          await deleteExaminationsBatch(ids);
          const idSet = new Set(ids);
          setExams(prev => prev.filter(e => !idSet.has(e.id)));
          if (idSet.has(selectedExamId)) {
            const remaining = exams.filter(e => !idSet.has(e.id));
            setSelectedExamId(remaining[0]?.id || '');
          }
          setSelectedExamIds(new Set());
          showToast(`${ids.length} examination(s) permanently deleted and synced.`);
        } catch (err: any) {
          showToast(err?.message || 'Failed to delete selected examinations.', 'error');
        }
      }
    });
  };

  const handleMassPublishExams = async (publish: boolean) => {
    if (selectedExamIds.size === 0) return;
    const targetStatus = publish ? 'published' : 'draft';
    const updatedMap = new Map<string, Examination>();
    for (const id of Array.from(selectedExamIds)) {
      const exam = exams.find(e => e.id === id);
      if (exam) {
        let nextEnd = (exam.endDate || '').trim();
        if (publish && nextEnd) {
          const endMs = new Date(nextEnd).getTime();
          if (!isNaN(endMs) && endMs <= Date.now()) nextEnd = '';
        }
        const updated: Examination = {
          ...exam,
          status: targetStatus,
          startDate: (exam.startDate || '').trim(),
          endDate: nextEnd,
          updatedAt: new Date().toISOString()
        };
        updatedMap.set(id, updated);
        await saveExamination(updated);
      }
    }
    setExams(prev => prev.map(e => updatedMap.get(e.id) || e));
    setSelectedExamIds(new Set());
  };

  const handleOpenTimeframeModal = (exam: Examination) => {
    setEditingTimeframeExam(exam);
    setTimeframeForm({
      startDate: exam.startDate || '',
      endDate: exam.endDate || ''
    });
  };

  const handleSaveTimeframe = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTimeframeExam) return;
    const updated: Examination = {
      ...editingTimeframeExam,
      startDate: (timeframeForm.startDate || '').trim(),
      endDate: (timeframeForm.endDate || '').trim(),
      updatedAt: new Date().toISOString()
    };
    await saveExamination(updated);
    setExams(prev => prev.map(e => e.id === updated.id ? updated : e));
    setEditingTimeframeExam(null);
  };

  const handleTogglePublish = async (exam: Examination) => {
    const nextStatus: 'draft' | 'published' = exam.status === 'published' ? 'draft' : 'published';
    let nextEnd = (exam.endDate || '').trim();
    if (nextStatus === 'published' && nextEnd) {
      const endMs = new Date(nextEnd).getTime();
      if (!isNaN(endMs) && endMs <= Date.now()) {
        nextEnd = '';
      }
    }
    const updated: Examination = {
      ...exam,
      status: nextStatus,
      startDate: (exam.startDate || '').trim(),
      endDate: nextEnd,
      updatedAt: new Date().toISOString()
    };
    await saveExamination(updated);
    setExams(prev => prev.map(e => e.id === exam.id ? updated : e));
  };

  const handleOpenExamWindowNow = async (exam: Examination) => {
    const updated: Examination = {
      ...exam,
      status: 'published',
      startDate: '',
      endDate: '',
      updatedAt: new Date().toISOString()
    };
    await saveExamination(updated);
    setExams(prev => prev.map(e => e.id === exam.id ? updated : e));
  };

  const handleDeleteExam = (examId: string) => {
    const target = exams.find(e => e.id === examId);
    setPendingConfirm({
      title: 'Delete Examination',
      message: `Permanently delete "${target?.title || 'this examination'}" and all its questions? It will immediately disappear from the Student Portal.`,
      confirmLabel: 'Delete Examination',
      onConfirm: async () => {
        try {
          await deleteExamination(examId);
          setExams(prev => prev.filter(e => e.id !== examId));
          if (selectedExamId === examId) {
            setSelectedExamId(exams.find(e => e.id !== examId)?.id || '');
          }
          showToast(`Examination "${target?.title || 'paper'}" deleted and synced.`);
        } catch (err: any) {
          showToast(err?.message || 'Failed to delete examination.', 'error');
        }
      }
    });
  };

  // Question actions
  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedExamId) return;

    const targetExam = exams.find(e => e.id === selectedExamId);
    const qId = editingQuestionId || `q-${Date.now()}`;
    const qNumber = Number(questionForm.questionNumber) || questions.length + 1;
    const qType: 'mcq' | 'theory' = questionForm.questionType === 'theory' ? 'theory' : 'mcq';

    const newQ: Question = {
      id: qId,
      examId: selectedExamId,
      questionNumber: qNumber,
      questionType: qType,
      text: questionForm.text || '',
      imageUrl: questionForm.imageUrl?.trim() || '',
      optionA: qType === 'theory' ? '' : (questionForm.optionA || ''),
      optionB: qType === 'theory' ? '' : (questionForm.optionB || ''),
      optionC: qType === 'theory' ? '' : (questionForm.optionC || ''),
      optionD: qType === 'theory' ? '' : (questionForm.optionD || ''),
      correctOption: qType === 'theory' ? 'A' : ((questionForm.correctOption as 'A' | 'B' | 'C' | 'D') || 'A'),
      maxMarks: qType === 'theory' ? Math.max(1, Number(questionForm.maxMarks) || 10) : 1,
      markingScheme: qType === 'theory' ? (questionForm.markingScheme || '').trim() : '',
      subject: targetExam?.subjectName || 'General',
      topic: questionForm.topic || 'General Concepts',
      explanation: questionForm.explanation || ''
    };

    await saveQuestion(selectedExamId, newQ);

    const updatedQs = await fetchQuestions(selectedExamId);
    setQuestions(updatedQs);
    setExams(prev => prev.map(ex => ex.id === selectedExamId ? { ...ex, totalQuestions: updatedQs.length } : ex));

    setShowAddQuestionModal(false);
    setEditingQuestionId(null);
    setQuestionForm({
      questionNumber: updatedQs.length + 1,
      questionType: 'mcq',
      text: '',
      imageUrl: '',
      optionA: '',
      optionB: '',
      optionC: '',
      optionD: '',
      correctOption: 'A',
      maxMarks: 10,
      markingScheme: '',
      subject: targetExam?.subjectName || '',
      topic: 'General Concepts',
      explanation: ''
    });
    showToast(`Question saved and arranged sequentially (Q1–Q${updatedQs.length}).`);
  };

  const handleArrangeQuestionNumbers = async () => {
    if (!selectedExamId || isArrangingQuestions) return;
    const targetExam = exams.find(e => e.id === selectedExamId);
    setIsArrangingQuestions(true);
    try {
      const arranged = await renumberExamQuestions(selectedExamId, targetExam?.subjectName);
      setQuestions(arranged);
      setExams(prev =>
        prev.map(ex =>
          ex.id === selectedExamId ? { ...ex, totalQuestions: arranged.length } : ex
        )
      );
      showToast(
        arranged.length > 0
          ? `Arranged & synced ${arranged.length} ${targetExam?.subjectName || ''} question(s) sequentially (Q1–Q${arranged.length}).`
          : 'No questions to arrange in this examination.'
      );
    } catch (err: any) {
      showToast(err?.message || 'Could not arrange question numbers.', 'error');
    } finally {
      setIsArrangingQuestions(false);
    }
  };

  const handleDeleteQuestion = (qId: string) => {
    const examIdSnapshot = selectedExamId;
    setPendingConfirm({
      title: 'Delete Question',
      message: 'Are you sure you want to delete this question from the examination bank?',
      confirmLabel: 'Delete Question',
      onConfirm: async () => {
        try {
          await deleteQuestion(examIdSnapshot, qId);
          const remaining = await fetchQuestions(examIdSnapshot);
          setQuestions(remaining);
          setExams(exList => exList.map(ex => ex.id === examIdSnapshot ? { ...ex, totalQuestions: remaining.length } : ex));
          showToast(`Question deleted. Remaining ${remaining.length} question(s) arranged sequentially.`);
        } catch {
          showToast('Failed to delete question.', 'error');
        }
      }
    });
  };

  // CSV Import
  const handleParseCsv = (text: string) => {
    setCsvText(text);
    setCsvError(null);

    try {
      const lines = text.trim().split('\n').filter(l => l.trim().length > 0);
      if (lines.length < 2) {
        setCsvError('CSV must include header row and at least one question row.');
        setCsvPreview([]);
        return;
      }

      const rows: Partial<Question>[] = [];
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i];
        const cols = line.split(/,(?=(?:(?:[^"]*"){2})*[^"]*$)/).map(c => c.replace(/^"|"$/g, '').trim());

        if (cols.length >= 7) {
          const qNum = parseInt(cols[0], 10) || i;
          const text = cols[1];
          const optionA = cols[2];
          const optionB = cols[3];
          const optionC = cols[4];
          const optionD = cols[5];
          const correctOption = cols[6].toUpperCase() as 'A' | 'B' | 'C' | 'D';
          const explanation = cols[7] || '';
          const subject = cols[8] || '';
          const topic = cols[9] || 'General Concepts';

          if (['A', 'B', 'C', 'D'].includes(correctOption)) {
            rows.push({
              questionNumber: qNum,
              text,
              optionA,
              optionB,
              optionC,
              optionD,
              correctOption,
              explanation,
              subject,
              topic
            });
          }
        }
      }

      if (rows.length === 0) {
        setCsvError('No valid questions found. Header must be: questionNumber,text,optionA,optionB,optionC,optionD,correctOption,explanation,subject,topic');
      }
      setCsvPreview(rows);
    } catch (err) {
      setCsvError('Failed to parse CSV format.');
    }
  };

  const handleImportCsvQuestions = async () => {
    if (!selectedExamId || csvPreview.length === 0) return;
    const targetExam = exams.find(e => e.id === selectedExamId);
    const prevCount = replaceQuestionsOnUpload ? 0 : questions.length;
    const batchTs = Date.now();

    const questionsToSave: Question[] = csvPreview.map((item, idx) => ({
      id: `q-csv-${batchTs}-${idx}-${Math.random().toString(36).substr(2, 5)}`,
      examId: selectedExamId,
      questionNumber: replaceQuestionsOnUpload
        ? item.questionNumber || (idx + 1)
        : prevCount + idx + 1,
      text: item.text || '',
      optionA: item.optionA || '',
      optionB: item.optionB || '',
      optionC: item.optionC || '',
      optionD: item.optionD || '',
      correctOption: item.correctOption || 'A',
      explanation: item.explanation || '',
      subject: item.subject || targetExam?.subjectName || 'General',
      topic: item.topic || 'General Concepts'
    }));

    await saveQuestionsBatch(selectedExamId, questionsToSave, replaceQuestionsOnUpload);

    const updated = await fetchQuestions(selectedExamId);
    setQuestions(updated);
    setExams(prev => prev.map(ex => ex.id === selectedExamId ? { ...ex, totalQuestions: updated.length } : ex));
    setShowCsvImportModal(false);
    setCsvText('');
    setCsvPreview([]);
    showToast(
      replaceQuestionsOnUpload
        ? `Imported ${updated.length} questions (Q1–Q${updated.length}) for ${targetExam?.subjectName || 'this exam'}.`
        : `Appended ${csvPreview.length} new questions (auto-numbered Q${prevCount + 1}–Q${updated.length}). Total: ${updated.length}.`
    );
  };

  // CSV Export for Questions (Allows Excel Editing and Re-upload)
  const handleExportQuestionsCsv = () => {
    if (questions.length === 0) {
      showToast('No questions in this examination to export.', 'error');
      return;
    }

    const headers = ['questionNumber', 'text', 'optionA', 'optionB', 'optionC', 'optionD', 'correctOption', 'explanation', 'subject', 'topic'];
    const rows = questions.map(q => [
      q.questionNumber,
      `"${q.text.replace(/"/g, '""')}"`,
      `"${q.optionA.replace(/"/g, '""')}"`,
      `"${q.optionB.replace(/"/g, '""')}"`,
      `"${q.optionC.replace(/"/g, '""')}"`,
      `"${q.optionD.replace(/"/g, '""')}"`,
      `"${q.correctOption}"`,
      `"${(q.explanation || '').replace(/"/g, '""')}"`,
      `"${(q.subject || '').replace(/"/g, '""')}"`,
      `"${(q.topic || 'General Concepts').replace(/"/g, '""')}"`
    ].join(','));

    const csvData = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvData], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `questions_${selectedExam?.title || 'exam'}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const downloadSampleQuestionsCsv = () => {
    const csvContent =
      'questionNumber,text,optionA,optionB,optionC,optionD,correctOption,explanation,subject,topic\n' +
      '1,"What computer component coordinates instruction execution cycles?","ALU","Control Unit","RAM","Hard Disk","B","The Control Unit manages processor instruction execution cycles.","Computer Studies","CPU Architecture"\n' +
      '2,"Which topology has all nodes connected to a continuous central cable?","Star","Bus","Ring","Mesh","B","Bus topology connects all devices to a single central backbone cable.","Computer Studies","Networking"\n';

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'prime_cbt_question_template.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Student actions
  const handleSaveStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    const newStudent: Student = {
      id: `stu-${Date.now()}`,
      admissionNumber: studentForm.admissionNumber.trim().toUpperCase(),
      firstName: studentForm.firstName.trim(),
      surname: studentForm.surname.trim(),
      fullName: `${studentForm.firstName.trim()} ${studentForm.surname.trim()}`,
      classGrade: studentForm.classGrade,
      academicSession: settings.academicSession,
      status: 'active',
      registeredAt: new Date().toISOString(),
      accessCode: generateStudentAccessCode(students.map(s => s.accessCode || ''))
    };

    await saveStudent(newStudent);
    setStudents(prev => [newStudent, ...prev]);
    setShowAddStudentModal(false);
    setStudentForm({ firstName: '', surname: '', admissionNumber: '', classGrade: 'SS 2' });
  };

  const handleDeleteStudent = (stdId: string) => {
    const target = students.find(s => s.id === stdId);
    setPendingConfirm({
      title: 'Delete Student Record',
      message: `Remove ${target?.fullName || 'this student'} from the directory?`,
      confirmLabel: 'Delete Student',
      onConfirm: async () => {
        try {
          await deleteStudent(stdId);
          setStudents(prev => prev.filter(s => s.id !== stdId));
          showToast('Student record removed.');
        } catch {
          showToast('Failed to delete student record.', 'error');
        }
      }
    });
  };

  // Academic Session & Term Handlers (decide or select term/session)
  const handleUpdateSession = async (newSession: string) => {
    const updated = { ...settings, academicSession: newSession };
    setSettings(updated);
    try {
      await saveSchoolSettings(updated);
    } catch (err) {
      console.warn('Error saving academic session:', err);
    }
  };

  const handleUpdateTerm = async (newTerm: '1st Term' | '2nd Term' | '3rd Term') => {
    const updated = { ...settings, currentTerm: newTerm };
    setSettings(updated);
    try {
      await saveSchoolSettings(updated);
    } catch (err) {
      console.warn('Error saving academic term:', err);
    }
  };

  // Batch upload completion
  const handleBatchUploadSuccess = (newStudents: Student[]) => {
    setStudents(prev => [...newStudents, ...prev]);
    setShowStudentSlipsModal(true);
  };

  // Export Student Credentials CSV
  const handleExportStudentCodesCsv = () => {
    if (authorizedStudents.length === 0) {
      showToast('No students found for your assigned classes to export.', 'error');
      return;
    }
    const headers = ['Full Name', 'Class Form', 'Admission Number', 'Unique Login ID / Code', 'Session'];
    const rows = authorizedStudents.map(s => [
      `"${s.fullName}"`,
      `"${s.classGrade}"`,
      `"${s.admissionNumber}"`,
      `"${s.accessCode || s.admissionNumber}"`,
      `"${s.academicSession || settings.academicSession}"`
    ].join(','));
    const csvContent = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `prime_edutech_student_codes_${Date.now()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Copy code helper
  const handleCopyStudentCode = (code: string) => {
    navigator.clipboard.writeText(code);
    setCopiedStudentCode(code);
    setTimeout(() => setCopiedStudentCode(null), 2000);
  };

  // Class actions
  const handleSaveClass = async (e: React.FormEvent) => {
    e.preventDefault();
    const newClass: SchoolClass = {
      id: `class-${Date.now()}`,
      name: classForm.name,
      code: classForm.code || classForm.name,
      arm: classForm.arm,
      academicSession: settings.academicSession
    };
    await saveSchoolClass(newClass);
    setClasses(prev => [...prev, newClass]);
    setShowAddClassModal(false);
    setClassForm({ name: '', code: '', arm: 'A' });
  };

  // Subject actions
  const handleSaveSubject = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = subjectForm.name.trim();
    if (!cleanName) return;

    const existing = subjects.find(s => s.name.trim().toLowerCase() === cleanName.toLowerCase());
    const targetSub: Subject = existing || {
      id: `sub_${Date.now()}`,
      name: cleanName,
      code: (subjectForm.code || cleanName.slice(0, 3)).trim().toUpperCase(),
      department: subjectForm.department
    };

    if (!existing) {
      await saveSubject(targetSub);
      setSubjects(prev => (prev.some(s => s.id === targetSub.id) ? prev : [...prev, targetSub]));
    }

    // Also attach this subject to the logged-in teacher's assigned list & sync to Admin/DB
    if (activeStaff) {
      const nextIds = Array.from(new Set([...(activeStaff.assignedSubjectIds || []), targetSub.id]));
      const nextNames = Array.from(
        new Set([
          ...(activeStaff.assignedSubjectNames || []).filter(n => n !== 'General Subject'),
          targetSub.name
        ])
      );
      const updated = await updateTeacherProfile(activeStaff.id, {
        assignedSubjectIds: nextIds,
        assignedSubjectNames: nextNames
      });
      handleProfileUpdated({ ...activeStaff, ...updated, assignedSubjectIds: nextIds, assignedSubjectNames: nextNames });
    }

    setShowAddSubjectModal(false);
    setSubjectForm({ name: '', code: '', department: 'Science & Tech' });
  };

  // Results Export for Excel
  const handleExportResultsCsv = () => {
    if (authorizedSubmissions.length === 0) {
      showToast('No student submissions to export.', 'error');
      return;
    }

    const headers = [
      'Candidate Name',
      'Admission Number',
      'Class Form',
      'Subject',
      'Sitting',
      'Examination Title',
      'Score',
      'Total Questions',
      'Percentage (%)',
      'Grade',
      'Time Taken (Mins)',
      'Submission Timestamp'
    ];

    const rows = authorizedSubmissions.map(sub => {
      const g = calculateGrade(sub.percentage);
      const mins = (sub.timeSpentSeconds / 60).toFixed(1);
      return [
        `"${sub.studentName}"`,
        `"${sub.admissionNumber}"`,
        `"${sub.classGrade}"`,
        `"${sub.subject}"`,
        `"${sub.sittingLabel || '1st Exam'}"`,
        `"${sub.examTitle}"`,
        sub.score,
        sub.totalQuestions,
        sub.percentage,
        `"${g.grade} (${g.remark})"`,
        mins,
        `"${sub.submittedAt}"`
      ].join(',');
    });

    const csvData = [headers.join(','), ...rows].join('\n');
    const blob = new Blob([csvData], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `prime_cbt_school_results_${Date.now()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  // Analytics Computation (Intelligent Assessment for Teacher Scope)
  const totalSubmissions = authorizedSubmissions.length;
  const avgPercentage = totalSubmissions > 0
    ? Math.round(authorizedSubmissions.reduce((a, b) => a + b.percentage, 0) / totalSubmissions)
    : 0;
  const passRate = totalSubmissions > 0
    ? Math.round((authorizedSubmissions.filter(s => s.percentage >= (settings.passMarkPercentage || 50)).length / totalSubmissions) * 100)
    : 0;

  // Topic Level Aggregate Assessment
  const topicAggregateMap: Record<string, { total: number; correct: number; subject: string }> = {};
  authorizedSubmissions.forEach(sub => {
    if (sub.detailedResults) {
      sub.detailedResults.forEach(item => {
        const t = item.topic || 'General Concepts';
        if (!topicAggregateMap[t]) {
          topicAggregateMap[t] = { total: 0, correct: 0, subject: sub.subject };
        }
        topicAggregateMap[t].total += 1;
        if (item.isCorrect) {
          topicAggregateMap[t].correct += 1;
        }
      });
    }
  });

  const topicAssessments = Object.entries(topicAggregateMap).map(([topic, stat]) => ({
    topic,
    subject: stat.subject,
    total: stat.total,
    correct: stat.correct,
    percentage: Math.round((stat.correct / stat.total) * 100)
  })).sort((a, b) => a.percentage - b.percentage);

  // Difficult questions (failure rate > 60% = accuracy < 40%)
  const difficultQuestionsMap: Record<string, { text: string; total: number; wrong: number; topic: string }> = {};
  authorizedSubmissions.forEach(sub => {
    if (sub.detailedResults) {
      sub.detailedResults.forEach(item => {
        const key = item.questionText;
        if (!difficultQuestionsMap[key]) {
          difficultQuestionsMap[key] = { text: item.questionText, total: 0, wrong: 0, topic: item.topic || 'General' };
        }
        difficultQuestionsMap[key].total += 1;
        if (!item.isCorrect) {
          difficultQuestionsMap[key].wrong += 1;
        }
      });
    }
  });

  const difficultQuestions = Object.values(difficultQuestionsMap)
    .filter(q => q.total >= 1 && (q.wrong / q.total) >= 0.5)
    .sort((a, b) => (b.wrong / b.total) - (a.wrong / a.total));

  // Filtered submissions based on class, subject, and candidate search
  const filteredSubmissions = useMemo(() => {
    return authorizedSubmissions.filter(sub => {
      if (resultClassFilter !== 'all' && sub.classGrade !== resultClassFilter) return false;
      if (resultSubjectFilter !== 'all' && sub.subject?.toLowerCase() !== resultSubjectFilter.toLowerCase()) return false;
      if (resultSearchQuery.trim()) {
        const q = resultSearchQuery.toLowerCase();
        const matchName = sub.studentName?.toLowerCase().includes(q);
        const matchAdm = sub.admissionNumber?.toLowerCase().includes(q);
        if (!matchName && !matchAdm) return false;
      }
      return true;
    });
  }, [authorizedSubmissions, resultClassFilter, resultSubjectFilter, resultSearchQuery]);

  // Filtered students based on class and candidate search
  const filteredStudents = useMemo(() => {
    return authorizedStudents.filter(std => {
      if (studentClassFilter !== 'all' && std.classGrade !== studentClassFilter) return false;
      if (studentSearchQuery.trim()) {
        const q = studentSearchQuery.toLowerCase();
        const matchName = std.fullName?.toLowerCase().includes(q);
        const matchAdm = std.admissionNumber?.toLowerCase().includes(q);
        const matchCode = std.accessCode?.toLowerCase().includes(q);
        if (!matchName && !matchAdm && !matchCode) return false;
      }
      return true;
    });
  }, [authorizedStudents, studentClassFilter, studentSearchQuery]);

  const selectedExam = authorizedExams.find(e => e.id === selectedExamId) || authorizedExams[0];

  return (
    <div className="min-h-screen w-full max-w-full bg-slate-50 flex flex-col">
      {/* Teacher Navigation Bar */}
      <div className="bg-white border-b border-slate-200 sticky top-14 sm:top-16 z-30">
        <div className="max-w-7xl mx-auto px-2.5 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-12 sm:h-14">
            <div className="flex items-center gap-1 sm:gap-2 overflow-x-auto text-xs font-semibold py-1">
              <button
                onClick={() => handleTabChange('dashboard')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                  activeTab === 'dashboard' ? 'bg-slate-900 text-white font-bold' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                Dashboard
              </button>

              {/* Assessment Broad Sheet Tab */}
              <button
                onClick={() => handleTabChange('assessment-sheet')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap flex items-center gap-1.5 font-bold ${
                  activeTab === 'assessment-sheet'
                    ? 'bg-amber-400 text-slate-950 shadow-xs'
                    : 'bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100'
                }`}
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-amber-700" />
                <span>CA Broad Sheet</span>
              </button>

              {/* Lesson Notes Studio Tab */}
              <button
                onClick={() => handleTabChange('lesson-notes')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap flex items-center gap-1.5 font-bold ${
                  activeTab === 'lesson-notes'
                    ? 'bg-purple-900 text-white shadow-xs'
                    : 'bg-purple-50 text-purple-900 border border-purple-200 hover:bg-purple-100'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 text-purple-600" />
                <span>Lesson Notes Studio</span>
              </button>

              <button
                onClick={() => handleTabChange('examinations')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                  activeTab === 'examinations' ? 'bg-slate-900 text-white font-bold' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                Examinations ({authorizedExams.length})
              </button>

              <button
                onClick={() => handleTabChange('live-monitor')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                  activeTab === 'live-monitor' ? 'bg-emerald-700 text-white font-bold' : 'bg-emerald-50 text-emerald-900 border border-emerald-200 hover:bg-emerald-100'
                }`}
              >
                <Activity className="w-3.5 h-3.5" />
                <span>Live Hall Monitor</span>
              </button>

              <button
                onClick={() => handleTabChange('questions')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                  activeTab === 'questions' ? 'bg-slate-900 text-white font-bold' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                Question Bank
              </button>

              <button
                onClick={() => handleTabChange('students')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                  activeTab === 'students' ? 'bg-slate-900 text-white font-bold' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                Students ({authorizedStudents.length})
              </button>

              <button
                onClick={() => handleTabChange('results')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                  activeTab === 'results' ? 'bg-slate-900 text-white font-bold' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                Results ({authorizedSubmissions.length})
              </button>

              <button
                onClick={() => handleTabChange('classes')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                  activeTab === 'classes' ? 'bg-slate-900 text-white font-bold' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                Classes ({authorizedClasses.length})
              </button>

              <button
                onClick={() => handleTabChange('subjects')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                  activeTab === 'subjects' ? 'bg-slate-900 text-white font-bold' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                Subjects ({authorizedSubjects.length})
              </button>

              <button
                onClick={() => handleTabChange('analytics')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                  activeTab === 'analytics' ? 'bg-slate-900 text-white font-bold' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                Topic Analytics
              </button>

              <button
                onClick={() => handleTabChange('attendance')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                  activeTab === 'attendance' ? 'bg-emerald-700 text-white font-bold' : 'text-emerald-900 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200'
                }`}
              >
                <ClipboardCheck className="w-3.5 h-3.5" />
                <span>Attendance</span>
              </button>

              <button
                onClick={() => handleTabChange('timetable')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                  activeTab === 'timetable' ? 'bg-blue-900 text-white font-bold' : 'text-blue-900 bg-blue-50 hover:bg-blue-100 border border-blue-200'
                }`}
              >
                <CalendarDays className="w-3.5 h-3.5" />
                <span>Timetable</span>
              </button>

              {/* Faculty Profile & Security Tab */}
              <button
                onClick={() => handleTabChange('profile')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                  activeTab === 'profile' ? 'bg-blue-900 text-white font-bold' : 'text-blue-900 hover:bg-blue-50'
                }`}
              >
                <User className="w-3.5 h-3.5" />
                <span>My Profile & Password</span>
              </button>

              <button
                onClick={() => handleTabChange('settings')}
                className={`px-3 py-1.5 rounded-lg transition-colors whitespace-nowrap ${
                  activeTab === 'settings' ? 'bg-slate-900 text-white font-bold' : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                }`}
              >
                Settings
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadAllData(true)}
                disabled={loading}
                className="px-2.5 py-1.5 rounded-lg text-xs font-bold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                title="Refresh Exams, Submissions & Class Data"
              >
                <RefreshCw className={`w-3.5 h-3.5 text-slate-600 ${loading ? 'animate-spin' : ''}`} />
                <span className="hidden md:inline">Refresh</span>
              </button>

              <button
                onClick={() => setShowCampusChat(true)}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-blue-50 text-blue-900 hover:bg-blue-100 border border-blue-200 flex items-center gap-1.5 cursor-pointer"
                title="Open Campus Staff & Student Chat Hub"
              >
                <MessageSquare className="w-3.5 h-3.5 text-blue-700" />
                <span className="hidden sm:inline">Campus Chat</span>
              </button>

              <button
                onClick={() => setShowBatchResultSlipsModal(true)}
                className="px-3 py-1.5 rounded-lg text-xs font-bold bg-emerald-50 text-emerald-900 hover:bg-emerald-100 border border-emerald-200 flex items-center gap-1.5 cursor-pointer"
                title="Print batch student result slips with school crest"
              >
                <Printer className="w-3.5 h-3.5 text-emerald-700" />
                <span className="hidden sm:inline">Batch Print Slips</span>
              </button>

              <button
                onClick={onGoToStudentPortal}
                className="text-xs text-blue-900 hover:underline font-semibold hidden xl:block"
              >
                Student Portal →
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Active Academic Session & Term Control Strip (Teacher Decides/Selects) */}
      <div className="bg-slate-900 text-white border-b border-slate-800 py-3 px-4 sm:px-6 lg:px-8">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-3 sm:gap-4">
            <div className="flex items-center gap-1.5 font-bold text-amber-300">
              <Calendar className="w-4 h-4" />
              <span>Active Academic Window:</span>
            </div>

            {/* Session Selector */}
            <div className="flex items-center gap-1.5 bg-slate-800/90 px-2.5 py-1 rounded-lg border border-slate-700">
              <span className="text-slate-400 text-[11px] font-semibold">Session:</span>
              <select
                value={settings.academicSession}
                onChange={(e) => handleUpdateSession(e.target.value)}
                className="bg-transparent text-white font-mono font-bold text-xs focus:outline-none cursor-pointer"
              >
                <option value="2023/2024" className="bg-slate-900 text-white">2023/2024</option>
                <option value="2024/2025" className="bg-slate-900 text-white">2024/2025</option>
                <option value="2025/2026" className="bg-slate-900 text-white">2025/2026</option>
                <option value="2026/2027" className="bg-slate-900 text-white">2026/2027</option>
                <option value="2027/2028" className="bg-slate-900 text-white">2027/2028</option>
              </select>
            </div>

            {/* Term Selector Buttons */}
            <div className="flex items-center gap-1 bg-slate-800/90 p-1 rounded-lg border border-slate-700">
              {(['1st Term', '2nd Term', '3rd Term'] as const).map(t => (
                <button
                  key={t}
                  type="button"
                  onClick={() => handleUpdateTerm(t)}
                  className={`px-3 py-1 rounded-md text-xs font-bold transition-all ${
                    settings.currentTerm === t
                      ? 'bg-amber-400 text-slate-950 shadow-sm'
                      : 'text-slate-300 hover:text-white hover:bg-slate-700'
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
          </div>

          <div className="text-[11px] text-slate-400 hidden sm:flex items-center gap-2">
            <span className="inline-block w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
            <span>Active: <strong>{settings.academicSession} · {settings.currentTerm}</strong> (All papers & enrolments adapt to this term)</span>
          </div>
        </div>
      </div>

      {/* Main Workspace Body */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* SUBROUTE 1: OVERVIEW DASHBOARD */}
        {activeTab === 'dashboard' && (
          <div className="space-y-8">
            {/* Faculty Teacher Identity Card */}
            {activeStaff && (
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-5">
                <div className="flex items-center gap-4">
                  {activeStaff.avatarUrl ? (
                    <img
                      src={activeStaff.avatarUrl}
                      alt={activeStaff.fullName}
                      className="w-16 h-16 rounded-2xl object-cover border-2 border-amber-400 shadow-md ring-2 ring-slate-100 shrink-0"
                    />
                  ) : (
                    <div className="w-16 h-16 rounded-2xl bg-slate-900 text-amber-400 flex items-center justify-center font-black text-2xl shadow-md border border-slate-800 shrink-0">
                      {activeStaff.fullName.charAt(0)}
                    </div>
                  )}

                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-xl font-black text-slate-900">{activeStaff.fullName}</h1>
                      <span className="text-[10px] uppercase font-bold text-blue-900 bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
                        {activeStaff.role.toUpperCase()}
                      </span>
                      {activeStaff.password ? (
                        <span className="text-[10px] font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200 flex items-center gap-1">
                          <ShieldCheck className="w-3 h-3 text-emerald-600" />
                          Password Protected
                        </span>
                      ) : (
                        <span className="text-[10px] font-bold text-amber-800 bg-amber-50 px-2 py-0.5 rounded border border-amber-200 flex items-center gap-1">
                          <Lock className="w-3 h-3 text-amber-600" />
                          Password Unset
                        </span>
                      )}
                    </div>

                    <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-1">
                      {activeStaff.qualification && (
                        <span className="font-semibold text-slate-800 bg-slate-100 px-2 py-0.5 rounded text-[11px]">
                          🎓 {activeStaff.qualification}
                        </span>
                      )}
                      {activeStaff.courseOfStudy && (
                        <span className="text-slate-600 text-[11px]">
                          Discipline: <strong>{activeStaff.courseOfStudy}</strong>
                        </span>
                      )}
                    </div>

                    <div className="text-xs text-slate-500 font-mono flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span>Staff ID: <strong className="text-slate-900">{activeStaff.uniqueId}</strong></span>
                      <span>·</span>
                      <span>Assigned Subject: <strong className="text-blue-900">{(activeStaff.assignedSubjectNames || []).join(', ') || 'General'}</strong></span>
                      <span>·</span>
                      <span>Classes: <strong className="text-slate-700">{(activeStaff.assignedClasses || []).join(', ') || 'Assigned Classes'}</strong></span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => triggerCelebrationConfetti()}
                    className="px-3 py-2 bg-blue-50 hover:bg-blue-100 text-blue-900 border border-blue-200 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 cursor-pointer"
                    title="Celebrate student progress"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-amber-500" />
                    <span>Celebrate</span>
                  </button>

                  <button
                    onClick={() => handleTabChange('profile')}
                    className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <User className="w-3.5 h-3.5 text-amber-400" />
                    <span>Edit Profile & Password</span>
                  </button>

                  <button
                    onClick={() => handleTabChange('assessment-sheet')}
                    className="px-3.5 py-2 bg-amber-400 hover:bg-amber-500 text-slate-950 rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>CA Broad Sheet</span>
                  </button>
                </div>
              </div>
            )}

            {/* Animated KPI Cards Strip */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <motion.div whileHover={{ y: -3 }} className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
                  Enrolled Students
                </span>
                <div className="text-3xl font-black font-mono tabular-nums text-slate-900 mt-1">{authorizedStudents.length}</div>
                <div className="text-xs text-slate-500 mt-1">Across {authorizedClasses.length} assigned class cohorts</div>
              </motion.div>

              <motion.div whileHover={{ y: -3 }} className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
                  Active Examinations
                </span>
                <div className="text-3xl font-black font-mono tabular-nums text-blue-900 mt-1">
                  {authorizedExams.filter(e => e.status === 'published').length}
                </div>
                <div className="text-xs text-slate-500 mt-1">Published for your subjects</div>
              </motion.div>

              <motion.div whileHover={{ y: -3 }} className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
                  Completed Submissions
                </span>
                <div className="text-3xl font-black font-mono tabular-nums text-emerald-700 mt-1">{authorizedSubmissions.length}</div>
                <div className="text-xs text-slate-500 mt-1">For your examination papers</div>
              </motion.div>

              <motion.div whileHover={{ y: -3 }} className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm">
                <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider">
                  Overall Pass Rate
                </span>
                <div className="text-3xl font-black font-mono tabular-nums text-slate-900 mt-1">{passRate}%</div>
                <div className="text-xs text-slate-500 mt-1">Scores ≥ {settings.passMarkPercentage}% benchmark</div>
              </motion.div>
            </div>

            {/* Quick Actions & Recent Examinations */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
              <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                  <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
                    Recent Examinations
                  </h2>
                  <button
                    onClick={() => handleTabChange('examinations')}
                    className="text-xs font-semibold text-blue-900 hover:underline"
                  >
                    View All →
                  </button>
                </div>

                {authorizedExams.length === 0 ? (
                  <div className="py-8 text-center text-xs text-slate-400">
                    No examinations created yet. Click "New Examination" to start.
                  </div>
                ) : (
                  <div className="divide-y divide-slate-100">
                    {authorizedExams.slice(0, 5).map(e => (
                      <div key={e.id} className="py-3 flex items-center justify-between gap-4">
                        <div>
                          <div className="text-xs font-bold text-slate-900">{e.title}</div>
                          <div className="text-[11px] text-slate-500 font-mono">
                            {e.subjectName} · {e.classGrade} · {e.durationMinutes} Mins · {e.totalQuestions} Qs
                          </div>
                        </div>

                        <div className="flex items-center gap-2">
                          <span
                            className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                              e.status === 'published'
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {e.status}
                          </span>
                          <button
                            onClick={() => {
                              setSelectedExamId(e.id);
                              handleTabChange('questions');
                            }}
                            className="text-xs font-semibold text-blue-900 hover:underline"
                          >
                            Questions →
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Quick Actions Panel */}
              <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-3">
                <h2 className="text-sm font-bold text-slate-900 uppercase tracking-wider pb-3 border-b border-slate-100">
                  Quick Administration
                </h2>

                <button
                  onClick={() => handleTabChange('assessment-sheet')}
                  className="w-full py-2.5 px-3 bg-amber-400 hover:bg-amber-500 text-slate-950 rounded-xl text-xs font-bold transition-colors flex items-center justify-between shadow-xs"
                >
                  <div className="flex items-center gap-2">
                    <FileSpreadsheet className="w-4 h-4 text-slate-950" />
                    <span>CA Broad Sheet (Entry & Sync)</span>
                  </div>
                  <ArrowRight className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={handleOpenCreateExamModal}
                  className="w-full min-h-[44px] py-2.5 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold transition-colors flex items-center justify-between cursor-pointer"
                >
                  <span>New Examination</span>
                  <Plus className="w-4 h-4" />
                </button>

                <button
                  onClick={() => setShowAddStudentModal(true)}
                  className="w-full py-2.5 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 rounded-xl text-xs font-bold transition-colors flex items-center justify-between"
                >
                  <span>Register Student</span>
                  <Users className="w-4 h-4 text-slate-500" />
                </button>

                <button
                  onClick={() => {
                    handleTabChange('questions');
                    setShowCsvImportModal(true);
                  }}
                  className="w-full py-2.5 px-3 bg-white hover:bg-slate-50 border border-slate-300 text-slate-800 rounded-xl text-xs font-bold transition-colors flex items-center justify-between"
                >
                  <span>Import Questions from CSV</span>
                  <Upload className="w-4 h-4 text-blue-700" />
                </button>

                <button
                  onClick={handleExportResultsCsv}
                  className="w-full py-2.5 px-3 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-900 rounded-xl text-xs font-bold transition-colors flex items-center justify-between"
                >
                  <span>Export Results to CSV (Excel)</span>
                  <Download className="w-4 h-4 text-emerald-700" />
                </button>

                <button
                  onClick={() => handleTabChange('profile')}
                  className="w-full py-2.5 px-3 bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-900 rounded-xl text-xs font-bold transition-colors flex items-center justify-between"
                >
                  <div className="flex items-center gap-2">
                    <User className="w-4 h-4 text-blue-800" />
                    <span>Profile & Password Reset</span>
                  </div>
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>
        )}

        {/* SUBROUTE 2: EXAMINATIONS */}
        {activeTab === 'examinations' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-black text-slate-900">Curriculum Examinations</h2>
                <p className="text-xs text-slate-500">
                  Configure schedules, time limits, instructions, and publish papers for class cohorts
                </p>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                {authorizedExams.length > 0 && (
                  <button
                    onClick={handleSelectAllExams}
                    className="px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-800 text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5"
                  >
                    <CheckSquare className="w-3.5 h-3.5 text-slate-600" />
                    <span>{selectedExamIds.size === authorizedExams.length ? 'Deselect All' : 'Select All'}</span>
                  </button>
                )}

                {selectedExamIds.size > 0 && (
                  <>
                    <button
                      onClick={() => handleMassPublishExams(true)}
                      className="px-3 py-2 bg-emerald-100 hover:bg-emerald-200 text-emerald-900 text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                      <span>Publish ({selectedExamIds.size})</span>
                    </button>
                    <button
                      onClick={handleMassDeleteExams}
                      className="px-3 py-2 bg-rose-100 hover:bg-rose-200 text-rose-900 text-xs font-bold rounded-xl transition-colors flex items-center gap-1.5"
                    >
                      <Trash2 className="w-3.5 h-3.5 text-rose-700" />
                      <span>Delete ({selectedExamIds.size})</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={handleOpenCreateExamModal}
                  className="px-4 py-2.5 min-h-[44px] bg-blue-900 hover:bg-blue-800 text-white text-xs font-bold rounded-xl shadow-sm transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Create Examination</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
              {authorizedExams.length === 0 ? (
                <div className="col-span-full py-12 text-center bg-white rounded-2xl border border-slate-200 p-8 space-y-2">
                  <BookOpen className="w-8 h-8 text-slate-300 mx-auto" />
                  <div className="text-sm font-bold text-slate-700">No Examinations Found for Your Subjects</div>
                  <p className="text-xs text-slate-500 max-w-md mx-auto">
                    {teacherStaff && teacherStaff.assignedSubjectNames.length > 0
                      ? `You are assigned to: ${teacherStaff.assignedSubjectNames.join(', ')}. Create an examination for your curriculum to get started.`
                      : 'No examinations created yet. Click "Create Examination" above to build your first paper.'}
                  </p>
                </div>
              ) : (
                authorizedExams.map(exam => {
                  const windowStatus = checkExamTimeWindow(exam);
                  const isSelected = selectedExamIds.has(exam.id);
                  return (
                    <div
                      key={exam.id}
                      className={`bg-white rounded-2xl border p-5 shadow-sm transition-all flex flex-col justify-between ${
                        exam.id === selectedExamId ? 'border-blue-900 ring-1 ring-blue-900' : 'border-slate-200'
                      } ${isSelected ? 'bg-blue-50/20 ring-2 ring-blue-500/50' : ''}`}
                    >
                      <div>
                        {/* Status Badges, Selection & Subject/Class Form */}
                        <div className="flex items-start justify-between gap-2 mb-2">
                          <div className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => handleToggleExamSelection(exam.id)}
                              className="w-4 h-4 rounded text-blue-900 cursor-pointer"
                              title="Select examination for mass action"
                            />
                            <span className="text-[11px] font-mono font-bold text-blue-900 bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
                              {exam.subjectName} · {exam.classGrade}
                            </span>
                          </div>
                          <button
                            onClick={() => handleTogglePublish(exam)}
                            className={`text-[10px] font-bold px-2 py-0.5 rounded border transition-colors ${
                              exam.status === 'published'
                                ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                                : 'bg-slate-100 text-slate-600 border-slate-300 hover:bg-slate-200'
                            }`}
                            title="Click to toggle publish status"
                          >
                            {exam.status === 'published' ? '● Published' : '○ Draft (Unpublished)'}
                          </button>
                        </div>

                        {/* Exam Live Schedule Window & Broadsheet Target Badge */}
                        <div className="mb-3 flex flex-wrap items-center gap-1.5">
                          {(() => {
                            const targetComp = resolveExamTargetComponent(exam);
                            const targetLabel = formatTargetComponentLabel(targetComp, settings.caWeights);
                            const badgeStyle =
                              targetComp === 'first_ca'
                                ? 'bg-blue-50 text-blue-900 border-blue-200'
                                : targetComp === 'second_ca'
                                ? 'bg-indigo-50 text-indigo-900 border-indigo-200'
                                : 'bg-amber-50 text-amber-900 border-amber-300';
                            return (
                              <span
                                className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold border ${badgeStyle}`}
                                title={`Completed student CBT scores sync into ${targetLabel} on the result broadsheet`}
                              >
                                Target: {targetLabel}
                              </span>
                            );
                          })()}
                          {windowStatus.code === 'published_open' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 animate-pulse" />
                              Exam Window Open to Students
                            </span>
                          )}
                          {windowStatus.code === 'not_yet_started' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300">
                              <Clock className="w-3 h-3 text-amber-700" />
                              Scheduled · Opens {windowStatus.startDateFormatted}
                            </span>
                          )}
                          {windowStatus.code === 'closed' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300">
                              <AlertCircle className="w-3 h-3 text-rose-600" />
                              Exam Window Closed · Submissions Ended
                            </span>
                          )}
                          {windowStatus.code === 'unpublished' && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200">
                              Draft · Unpublished (Hidden from Candidates)
                            </span>
                          )}
                          {exam.requireHallPin && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-900 border border-amber-300 font-mono">
                              <KeyRound className="w-2.5 h-2.5 text-amber-700" />
                              PIN: {exam.hallAccessPin || 'REQUIRED'}
                            </span>
                          )}
                          {exam.enforceSingleDevice && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                              <Lock className="w-2.5 h-2.5 text-emerald-700" />
                              1-Device Lock
                            </span>
                          )}
                        </div>

                        <h3 className="text-sm font-bold text-slate-900 mb-1">{exam.title}</h3>
                        <p className="text-xs text-slate-500 line-clamp-2 mb-3">{exam.instructions}</p>

                        <div className="grid grid-cols-2 gap-2 text-xs bg-slate-50 p-2.5 rounded-xl mb-3 font-mono">
                          <div>
                            <span className="text-[10px] text-slate-400 block font-sans">DURATION</span>
                            <strong className="text-slate-900">{exam.durationMinutes} Mins</strong>
                          </div>
                          <div>
                            <span className="text-[10px] text-slate-400 block font-sans">TARGET Qs</span>
                            <strong className="text-slate-900">{exam.totalQuestions} Questions</strong>
                          </div>
                        </div>

                        {/* Schedule Time Frame Display */}
                        <div className="bg-slate-50 border border-slate-200/80 rounded-xl p-2.5 mb-3 text-[11px] space-y-1">
                          <div className="flex items-center justify-between text-slate-500 font-semibold text-[10px] uppercase">
                            <span className="flex items-center gap-1">
                              <Clock className="w-3 h-3 text-slate-400" />
                              Examination Time Frame
                            </span>
                            <button
                              type="button"
                              onClick={() => handleOpenTimeframeModal(exam)}
                              className="text-blue-900 hover:underline font-bold"
                            >
                              Edit Schedule
                            </button>
                          </div>
                          <div className="text-slate-700 font-mono text-[11px] space-y-0.5">
                            <div>
                              <span className="text-slate-400">Start: </span>
                              <span className="font-semibold">{exam.startDate ? new Date(exam.startDate).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : 'Immediate (Anytime)'}</span>
                            </div>
                            <div>
                              <span className="text-slate-400">Close: </span>
                              <span className="font-semibold">{exam.endDate ? new Date(exam.endDate).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : 'Open-Ended (No close)'}</span>
                            </div>
                          </div>
                        </div>
                      </div>

                      <div className="pt-3 border-t border-slate-100 space-y-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedExamId(exam.id);
                              handleTabChange('questions');
                            }}
                            className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-bold text-white bg-blue-900 hover:bg-blue-800 rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                            <span>Questions ({questions.filter(q => q.examId === exam.id).length})</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleTogglePublish(exam)}
                            className={`min-h-[38px] px-3 py-1.5 text-xs font-bold rounded-lg border flex items-center justify-center gap-1.5 transition-colors cursor-pointer ${
                              exam.status === 'published'
                                ? 'bg-amber-50 text-amber-900 hover:bg-amber-100 border-amber-300'
                                : 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border-emerald-300'
                            }`}
                            title={exam.status === 'published' ? 'Pause exam to make it unavailable to students' : 'Publish exam to make it live for candidates immediately'}
                          >
                            {exam.status === 'published' ? 'Pause Exam' : 'Publish Exam'}
                          </button>

                          {exam.status === 'published' && !windowStatus.isOpen && (
                            <button
                              type="button"
                              onClick={() => handleOpenExamWindowNow(exam)}
                              className="min-h-[38px] px-3 py-1.5 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
                              title="Clear schedule dates and open immediately for students"
                            >
                              Open Now
                            </button>
                          )}
                        </div>

                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleOpenEditExamModal(exam)}
                            className="min-h-[38px] px-3 py-1.5 text-xs font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                            title="Edit examination title, CA/Exam broadsheet target, duration, or status"
                          >
                            <Edit3 className="w-3.5 h-3.5 text-slate-600" />
                            <span>Edit</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => setTimerResetModalExam(exam)}
                            className="flex-1 min-h-[38px] px-3 py-1.5 text-xs font-bold bg-amber-50 text-amber-900 hover:bg-amber-100 border border-amber-300 rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer shadow-2xs"
                            title="Restart exam countdown timer for student(s)"
                          >
                            <Clock className="w-3.5 h-3.5 text-amber-700" />
                            <span>Restart Timer</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => handleDeleteExam(exam.id)}
                            className="min-h-[38px] px-3 py-1.5 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 border border-rose-200 rounded-lg flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                            title="Permanently delete examination"
                          >
                            <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                            <span>Delete</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* SUBROUTE 3: QUESTION BANK & CSV IMPORT/EXPORT */}
        {activeTab === 'questions' && (
          <div className="space-y-6">
            <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <label className="block text-[10px] uppercase font-bold text-slate-400 tracking-wider mb-1">
                  Active Examination Question Bank
                </label>
                <select
                  value={selectedExamId}
                  onChange={(e) => setSelectedExamId(e.target.value)}
                  className="px-3.5 py-2 text-xs font-bold text-slate-900 bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-slate-900"
                >
                  {authorizedExams.map(ex => (
                    <option key={ex.id} value={ex.id}>
                      {ex.title} ({ex.classGrade} · {ex.subjectName})
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleArrangeQuestionNumbers}
                  disabled={questions.length === 0 || isArrangingQuestions}
                  className="px-3 py-2 text-xs font-bold text-amber-900 bg-amber-50 border border-amber-300 rounded-lg hover:bg-amber-100 transition-colors flex items-center gap-1.5 shadow-sm disabled:opacity-45 cursor-pointer"
                  title="Automatically arrange same-subject questions sequentially (Q1, Q2, ... without duplicates or gaps)"
                >
                  <ListOrdered className="w-3.5 h-3.5 text-amber-700" />
                  <span>{isArrangingQuestions ? 'Arranging...' : 'Arrange & Sync Numbers'}</span>
                </button>

                <button
                  onClick={handleExportQuestionsCsv}
                  className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
                  title="Download all questions as CSV to edit in Microsoft Excel"
                >
                  <Download className="w-3.5 h-3.5 text-slate-600" />
                  <span>Download Questions CSV</span>
                </button>

                <button
                  onClick={() => {
                    setReplaceQuestionsOnUpload(questions.length === 0);
                    setShowCsvImportModal(true);
                  }}
                  className="px-3 py-2 text-xs font-semibold text-blue-900 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
                  title="Upload CSV question bank from Excel"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Import via CSV</span>
                </button>

                <button
                  onClick={() => {
                    setEditingQuestionId(null);
                    setQuestionForm({
                      questionNumber: questions.length + 1,
                      questionType: 'mcq',
                      text: '',
                      imageUrl: '',
                      optionA: '',
                      optionB: '',
                      optionC: '',
                      optionD: '',
                      correctOption: 'A',
                      maxMarks: 10,
                      markingScheme: '',
                      subject: selectedExam?.subjectName || '',
                      topic: 'General Concepts',
                      explanation: ''
                    });
                    setShowAddQuestionModal(true);
                  }}
                  className="px-4 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-lg shadow-sm transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Add Question</span>
                </button>
              </div>
            </div>

            {/* Duplicate / Non-Sequential Warning Banner */}
            {hasDuplicateOrGappedQuestionNumbers(questions) && (
              <div className="bg-amber-50 border border-amber-300 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                <div className="flex items-center gap-2 text-amber-950 font-semibold">
                  <AlertCircle className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>
                    Duplicate or skipped question numbers detected in this {selectedExam?.subjectName || 'subject'} bank. Click to re-arrange sequentially from Q1 to Q{questions.length}.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleArrangeQuestionNumbers}
                  disabled={isArrangingQuestions}
                  className="px-3.5 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg shadow-xs shrink-0 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <ListOrdered className="w-3.5 h-3.5" />
                  <span>{isArrangingQuestions ? 'Syncing...' : `Arrange Q1–Q${questions.length} Now`}</span>
                </button>
              </div>
            )}

            {/* Questions Table */}
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <div className="px-6 py-4 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800 uppercase tracking-wider">
                  Bank Questions ({questions.length} Total)
                </span>
                <span className="text-xs text-slate-500 font-mono">
                  Configured Paper Target: {selectedExam?.totalQuestions} Questions
                </span>
              </div>

              {questions.length === 0 ? (
                <div className="p-12 text-center text-xs text-slate-400 space-y-2">
                  <FileSpreadsheet className="w-8 h-8 mx-auto text-slate-300" />
                  <p>No questions entered for this paper yet.</p>
                  <button
                    onClick={() => setShowAddQuestionModal(true)}
                    className="text-blue-900 font-bold hover:underline"
                  >
                    + Add your first question or import via CSV
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-100">
                  {questions.map(q => (
                    <div key={q.id} className="p-5 hover:bg-slate-50/60 transition-colors">
                      <div className="flex items-start justify-between gap-4 mb-2">
                        <div className="flex items-start gap-2.5 flex-1">
                          <span className="w-6 h-6 rounded bg-slate-900 text-white font-mono text-xs font-bold flex items-center justify-center shrink-0">
                            {q.questionNumber}
                          </span>
                          <div className="space-y-2 flex-1">
                            <div className="text-xs font-bold text-slate-900">
                              <FormattedAcademicText text={q.text} />
                            </div>
                            {q.imageUrl && (
                              <img
                                src={q.imageUrl}
                                alt={`Question ${q.questionNumber} diagram`}
                                className="max-h-44 rounded-lg border border-slate-200 object-contain bg-white"
                              />
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          {q.questionType === 'theory' && (
                            <span className="text-[10px] font-bold text-indigo-900 bg-indigo-50 px-2 py-0.5 rounded border border-indigo-200 mr-1">
                              Theory · {q.maxMarks || 10} Marks
                            </span>
                          )}
                          {q.topic && (
                            <span className="text-[10px] font-semibold text-slate-600 bg-slate-100 px-2 py-0.5 rounded border border-slate-200 mr-2">
                              {q.topic}
                            </span>
                          )}
                          <button
                            onClick={() => {
                              setEditingQuestionId(q.id);
                              setQuestionForm({
                                ...q,
                                questionType: q.questionType || 'mcq',
                                maxMarks: q.maxMarks ?? 10,
                                markingScheme: q.markingScheme || '',
                                imageUrl: q.imageUrl || ''
                              });
                              setShowAddQuestionModal(true);
                            }}
                            className="p-1.5 text-slate-500 hover:text-blue-900 hover:bg-blue-50 rounded"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleDeleteQuestion(q.id)}
                            className="p-1.5 text-slate-500 hover:text-rose-600 hover:bg-rose-50 rounded"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {q.questionType === 'theory' ? (
                        <div className="pl-8 mt-2 p-2.5 rounded-lg bg-indigo-50/70 border border-indigo-200 text-xs text-indigo-950 space-y-1">
                          <div className="font-bold text-[11px] flex items-center gap-1.5">
                            <FileText className="w-3.5 h-3.5 text-indigo-700" />
                            <span>Open Essay / Theory Response ({q.maxMarks || 10} Marks)</span>
                          </div>
                          {q.markingScheme && (
                            <div className="text-[11px] text-indigo-800">
                              <strong>Marking Guide:</strong> {q.markingScheme}
                            </div>
                          )}
                        </div>
                      ) : (
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs pl-8 mt-2">
                          <div className={`p-2 rounded border ${q.correctOption === 'A' ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-bold' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>
                            A. <FormattedAcademicText text={q.optionA} />
                          </div>
                          <div className={`p-2 rounded border ${q.correctOption === 'B' ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-bold' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>
                            B. <FormattedAcademicText text={q.optionB} />
                          </div>
                          <div className={`p-2 rounded border ${q.correctOption === 'C' ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-bold' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>
                            C. <FormattedAcademicText text={q.optionC} />
                          </div>
                          <div className={`p-2 rounded border ${q.correctOption === 'D' ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-bold' : 'bg-slate-50 border-slate-200 text-slate-700'}`}>
                            D. <FormattedAcademicText text={q.optionD} />
                          </div>
                        </div>
                      )}

                      {q.explanation && (
                        <div className="mt-2 pl-8 text-[11px] text-slate-500">
                          <strong className="text-slate-700">Explanation:</strong> {q.explanation}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* SUBROUTE 4: STUDENTS REGISTER */}
        {activeTab === 'students' && (
          <div className="space-y-6">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-black text-slate-900">Student Directory & Class Enrolment</h2>
                <p className="text-xs text-slate-500">
                  Inspect student profiles, filter by class cohort, and manage unique examination login credentials
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleExportStudentCodesCsv}
                  className="px-3 py-2 bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                  title="Export full roster with unique IDs to CSV"
                >
                  <Download className="w-3.5 h-3.5 text-slate-500" />
                  <span>Export IDs CSV</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowStudentSlipsModal(true)}
                  className="px-3 py-2 bg-white hover:bg-blue-50 text-blue-900 border border-blue-300 text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                  title="View and print candidate examination slips / passcards"
                >
                  <Printer className="w-3.5 h-3.5 text-blue-700" />
                  <span>Print Login Slips</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowUploadStudentModal(true)}
                  className="px-3.5 py-2 bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                  title="Upload students from CSV or spreadsheet"
                >
                  <Upload className="w-3.5 h-3.5 text-amber-300" />
                  <span>Upload Students (CSV)</span>
                </button>

                <button
                  type="button"
                  onClick={() => setShowAddStudentModal(true)}
                  className="px-4 py-2 bg-blue-900 hover:bg-blue-800 text-white text-xs font-bold rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                >
                  <Plus className="w-4 h-4" />
                  <span>Enrol Single Student</span>
                </button>
              </div>
            </div>

            {/* Class Filter Bar & Candidate Search */}
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
                  <Filter className="w-4 h-4 text-slate-400" />
                  <span>Filter by Class:</span>
                </div>
                <select
                  value={studentClassFilter}
                  onChange={(e) => setStudentClassFilter(e.target.value)}
                  className="px-3 py-1.5 text-xs font-bold bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-900 cursor-pointer"
                >
                  <option value="all">All Assigned Classes ({authorizedClasses.length})</option>
                  {authorizedClasses.map(c => (
                    <option key={c.id} value={c.code}>{c.name} ({c.code})</option>
                  ))}
                  {/* Also include all school classes for cross-class inspection */}
                  {classes.filter(c => !authorizedClasses.some(ac => ac.code === c.code)).map(c => (
                    <option key={c.id} value={c.code}>{c.name} ({c.code}) - Other Class</option>
                  ))}
                </select>
              </div>

              <div className="flex-1 max-w-md relative">
                <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search by candidate name, admission number, or passcode..."
                  value={studentSearchQuery}
                  onChange={(e) => setStudentSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-900"
                />
              </div>

              <div className="text-xs font-mono text-slate-500 self-center">
                Showing <strong>{filteredStudents.length}</strong> of {authorizedStudents.length} Students
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase font-bold text-[10px] tracking-wider">
                    <th className="py-3 px-4">Student Name</th>
                    <th className="py-3 px-4">Admission Number</th>
                    <th className="py-3 px-4">Class Form</th>
                    <th className="py-3 px-4">Unique Login ID / Passcode</th>
                    <th className="py-3 px-4">Academic Session</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-center">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredStudents.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-12 text-center text-slate-400">
                        No students found matching class filter "{studentClassFilter}" and query "{studentSearchQuery}".
                      </td>
                    </tr>
                  ) : (
                    filteredStudents.map(s => {
                      const code = s.accessCode || s.admissionNumber;
                      return (
                        <tr key={s.id} className="hover:bg-slate-50/60 transition-colors">
                          <td className="py-3 px-4">
                            <div className="font-bold text-slate-900">{s.fullName}</div>
                            {s.gender && <span className="text-[10px] text-slate-400">{s.gender}</span>}
                          </td>
                          <td className="py-3 px-4 font-mono font-semibold text-slate-700">{s.admissionNumber}</td>
                          <td className="py-3 px-4">
                            <span className="font-bold text-blue-900 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 text-[11px]">
                              {s.classGrade}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-black text-xs text-blue-950 bg-blue-50 border border-blue-200 px-2 py-0.5 rounded shadow-2xs tracking-wider">
                                {code}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopyStudentCode(code)}
                                className="p-1 text-slate-400 hover:text-blue-900 rounded transition-colors"
                                title="Copy unique code"
                              >
                                {copiedStudentCode === code ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-500">{s.academicSession || settings.academicSession}</td>
                          <td className="py-3 px-4">
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                              {s.status}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-center">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                onClick={() => setInspectingStudent(s)}
                                className="p-1.5 text-blue-900 hover:bg-blue-50 rounded transition-colors"
                                title="Inspect Student Academic Information"
                              >
                                <Eye className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleDeleteStudent(s.id)}
                                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded transition-colors"
                                title="Delete student record"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* SUBROUTE 5: SUBJECTS */}
        {activeTab === 'subjects' && (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-black text-slate-900">Assigned Curriculum Subjects</h2>
                <p className="text-xs text-slate-500">
                  {activeStaff
                    ? `Curriculum subjects assigned to ${activeStaff.fullName} (${activeStaff.uniqueId}). Updates sync live with Administration.`
                    : 'Curriculum subjects taught within the secondary school'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddSubjectModal(true)}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl shadow-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5 text-amber-400" />
                <span>Add & Assign Subject</span>
              </button>
            </div>

            {authorizedSubjects.length === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center text-xs text-slate-500 space-y-2">
                <BookOpen className="w-8 h-8 text-slate-300 mx-auto" />
                <div className="font-bold text-slate-800">No subjects assigned yet</div>
                <p>Click "Add & Assign Subject" or ask the Administrator to assign your teaching subjects.</p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {authorizedSubjects.map(sub => (
                  <div key={sub.id} className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
                    <div>
                      <span className="text-[10px] uppercase font-bold text-blue-900 bg-blue-50 px-2 py-0.5 rounded border border-blue-200 mb-1 inline-block">
                        Taught Subject
                      </span>
                      <h3 className="text-sm font-bold text-slate-900">{sub.name}</h3>
                      <div className="text-xs text-slate-500 font-mono mt-0.5">{sub.code} · {sub.department}</div>
                    </div>
                    <div className="w-10 h-10 rounded-xl bg-slate-900 text-white flex items-center justify-center font-black text-xs shadow-xs">
                      {sub.code ? sub.code.slice(0, 3) : 'SUB'}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* SUBROUTE 6: CLASSES */}
        {activeTab === 'classes' && (
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-black text-slate-900">Assigned Class Cohorts</h2>
                <p className="text-xs text-slate-500">
                  {teacherStaff
                    ? `Classes offering subjects taught by ${teacherStaff.fullName}.`
                    : 'Secondary school levels from JSS 1 to SS 3'}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {authorizedClasses.map(cls => (
                <div key={cls.id} className="bg-white p-5 rounded-2xl border border-slate-200 shadow-sm flex items-center justify-between">
                  <div>
                    <span className="text-[10px] uppercase font-bold text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200 mb-1 inline-block">
                      Taught Class Cohort
                    </span>
                    <h3 className="text-sm font-bold text-slate-900">{cls.name}</h3>
                    <div className="text-xs text-slate-500 font-mono mt-0.5">Code: {cls.code} · Arm: {cls.arm || 'All'}</div>
                  </div>
                  <div className="text-xs font-mono font-bold text-slate-900 bg-slate-100 px-2.5 py-1 rounded-lg border border-slate-200">
                    {cls.code}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* SUBROUTE 7: RESULTS & EXCEL CSV EXPORT WITH CLASS & SUBJECT FILTERS */}
        {activeTab === 'results' && (
          <div className="space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="text-lg font-black text-slate-900">Examination Results & Class Master Ledger</h2>
                <p className="text-xs text-slate-500">
                  Inspect results for individual class cohorts and curriculum subjects, or export broadsheet to Excel
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {(() => {
                  const pendingTheoryCount = authorizedSubmissions.filter(s => s.gradingStatus === 'pending_theory').length;
                  const totalTheoryCount = authorizedSubmissions.filter(
                    s => s.gradingStatus === 'pending_theory' || (s.theoryMax && s.theoryMax > 0) || (s.detailedResults || []).some(d => d.questionType === 'theory')
                  ).length;
                  return (
                    <button
                      type="button"
                      onClick={() => {
                        setTheoryInitialSubmission(null);
                        setShowTheoryMarkingModal(true);
                      }}
                      className={`px-3.5 py-2 font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center gap-1.5 cursor-pointer ${
                        pendingTheoryCount > 0
                          ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
                          : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border border-indigo-200'
                      }`}
                    >
                      <Award className="w-3.5 h-3.5" />
                      <span>
                        Grade Theory Queue ({pendingTheoryCount} Pending{totalTheoryCount > pendingTheoryCount ? ` · ${totalTheoryCount} Total` : ''})
                      </span>
                    </button>
                  );
                })()}

                <button
                  type="button"
                  onClick={() => handleTabChange('assessment-sheet')}
                  className="px-3.5 py-2 bg-amber-400 hover:bg-amber-500 text-slate-950 font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Open CA Broad Sheet</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportResultsCsv}
                  className="px-4 py-2 bg-emerald-700 hover:bg-emerald-600 text-white font-bold text-xs rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export Results CSV (Excel)</span>
                </button>
              </div>
            </div>

            {/* Individual Class and Subject Filter Bar */}
            <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-sm flex flex-col md:flex-row items-stretch md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                {/* Class Selector Filter */}
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-slate-700 flex items-center gap-1">
                    <Filter className="w-3.5 h-3.5 text-slate-400" />
                    Select Class:
                  </span>
                  <select
                    value={resultClassFilter}
                    onChange={(e) => setResultClassFilter(e.target.value)}
                    className="px-3 py-1.5 text-xs font-bold bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-900 cursor-pointer"
                  >
                    <option value="all">All Classes ({authorizedClasses.length})</option>
                    {authorizedClasses.map(c => (
                      <option key={c.id} value={c.code}>{c.name} ({c.code})</option>
                    ))}
                    {classes.filter(c => !authorizedClasses.some(ac => ac.code === c.code)).map(c => (
                      <option key={c.id} value={c.code}>{c.name} ({c.code}) - Other</option>
                    ))}
                  </select>
                </div>

                {/* Subject Selector Filter */}
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-slate-700">Subject:</span>
                  <select
                    value={resultSubjectFilter}
                    onChange={(e) => setResultSubjectFilter(e.target.value)}
                    className="px-3 py-1.5 text-xs font-bold bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-900 cursor-pointer"
                  >
                    <option value="all">All My Subjects ({authorizedSubjects.length})</option>
                    {authorizedSubjects.map(s => (
                      <option key={s.id} value={s.name}>{s.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Candidate Search */}
              <div className="flex-1 max-w-sm relative">
                <Search className="w-4 h-4 absolute left-3 top-2.5 text-slate-400" />
                <input
                  type="text"
                  placeholder="Search by candidate name or admission number..."
                  value={resultSearchQuery}
                  onChange={(e) => setResultSearchQuery(e.target.value)}
                  className="w-full pl-9 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-900"
                />
              </div>
            </div>

            {/* Filtered Class Cohort Statistics Banner */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="bg-white p-3 rounded-xl border border-slate-200">
                <span className="text-slate-400 text-[10px] uppercase font-bold block">Class Submissions</span>
                <span className="text-lg font-black font-mono text-slate-900">{filteredSubmissions.length}</span>
              </div>
              <div className="bg-white p-3 rounded-xl border border-slate-200">
                <span className="text-slate-400 text-[10px] uppercase font-bold block">Class Average</span>
                <span className="text-lg font-black font-mono text-blue-900">
                  {filteredSubmissions.length > 0
                    ? Math.round(filteredSubmissions.reduce((a, b) => a + b.percentage, 0) / filteredSubmissions.length)
                    : 0}%
                </span>
              </div>
              <div className="bg-white p-3 rounded-xl border border-slate-200">
                <span className="text-slate-400 text-[10px] uppercase font-bold block">Highest Score</span>
                <span className="text-lg font-black font-mono text-emerald-700">
                  {filteredSubmissions.length > 0 ? Math.max(...filteredSubmissions.map(s => s.percentage)) : 0}%
                </span>
              </div>
              <div className="bg-white p-3 rounded-xl border border-slate-200">
                <span className="text-slate-400 text-[10px] uppercase font-bold block">Class Pass Rate</span>
                <span className="text-lg font-black font-mono text-amber-600">
                  {filteredSubmissions.length > 0
                    ? Math.round((filteredSubmissions.filter(s => s.percentage >= (settings.passMarkPercentage || 50)).length / filteredSubmissions.length) * 100)
                    : 0}%
                </span>
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 uppercase font-bold text-[10px] tracking-wider">
                    <th className="py-3 px-4">Candidate</th>
                    <th className="py-3 px-4">Admission No</th>
                    <th className="py-3 px-4">Class</th>
                    <th className="py-3 px-4">Subject</th>
                    <th className="py-3 px-4 text-right">Score</th>
                    <th className="py-3 px-4 text-right">Percentage</th>
                    <th className="py-3 px-4 text-center">Grade & Remark</th>
                    <th className="py-3 px-4 text-right">Time Spent</th>
                    <th className="py-3 px-4 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSubmissions.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-12 text-center text-slate-400">
                        {authorizedSubmissions.length === 0
                          ? 'No examination submissions recorded yet. Once students conclude papers, scores appear here instantly.'
                          : `No submissions found matching class filter "${resultClassFilter}" and subject filter "${resultSubjectFilter}".`}
                      </td>
                    </tr>
                  ) : (
                    filteredSubmissions.map((sub, idx) => {
                      const g = calculateGrade(sub.percentage);
                      const mins = Math.floor(sub.timeSpentSeconds / 60);
                      const secs = sub.timeSpentSeconds % 60;

                      return (
                        <tr key={idx} className="hover:bg-slate-50/60 transition-colors">
                          <td className="py-3 px-4 font-bold text-slate-900">{sub.studentName}</td>
                          <td className="py-3 px-4 font-mono text-slate-600">{sub.admissionNumber}</td>
                          <td className="py-3 px-4">
                            <span className="font-bold text-slate-700 bg-slate-100 px-2 py-0.5 rounded text-[11px]">
                              {sub.classGrade}
                            </span>
                          </td>
                          <td className="py-3 px-4">
                            <div className="font-medium text-blue-900">{sub.subject}</div>
                            <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-black text-[10px]">
                                {sub.sittingLabel || '1st Exam'}
                              </span>
                              {sub.gradingStatus === 'pending_theory' && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-300 font-bold text-[10px]">
                                  Pending Theory
                                </span>
                              )}
                              {sub.gradingStatus === 'fully_graded' && (
                                <span className="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 font-bold text-[10px]">
                                  MCQ + Theory
                                </span>
                              )}
                              <span className="text-[10px] text-slate-500 truncate max-w-[160px]">{sub.examTitle}</span>
                            </div>
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-right text-slate-900">
                            {sub.score} / {sub.totalQuestions}
                          </td>
                          <td className="py-3 px-4 font-mono font-bold text-right text-slate-900">
                            {sub.percentage}%
                          </td>
                          <td className="py-3 px-4 text-center">
                            <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${g.color}`}>
                              {g.grade} ({g.remark})
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono text-slate-600 text-right">
                            {mins}m {secs}s
                          </td>
                          <td className="py-3 px-4 text-center">
                            <div className="flex items-center justify-center gap-1.5">
                              {(sub.gradingStatus === 'pending_theory' ||
                                (sub.theoryMax && sub.theoryMax > 0) ||
                                (sub.detailedResults || []).some(d => d.questionType === 'theory')) && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTheoryInitialSubmission(sub);
                                    setShowTheoryMarkingModal(true);
                                  }}
                                  className={`px-2 py-1 text-[11px] font-bold rounded border transition-colors cursor-pointer ${
                                    sub.gradingStatus === 'pending_theory'
                                      ? 'bg-indigo-600 hover:bg-indigo-700 text-white border-indigo-600'
                                      : 'bg-indigo-50 hover:bg-indigo-100 text-indigo-900 border-indigo-200'
                                  }`}
                                >
                                  {sub.gradingStatus === 'pending_theory' ? 'Mark Theory' : 'Edit Theory'}
                                </button>
                              )}
                              <button
                                onClick={() => setViewingSubmission(sub)}
                                className="px-2.5 py-1 text-[11px] font-semibold text-blue-900 bg-blue-50 hover:bg-blue-100 rounded border border-blue-200 transition-colors cursor-pointer"
                              >
                                Inspect Sheet
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* SUBROUTE 8: INTELLIGENT ASSESSMENT & TOPIC ANALYTICS */}
        {activeTab === 'analytics' && (
          <div className="space-y-8">
            <div>
              <h2 className="text-lg font-black text-slate-900">Intelligent Assessment & Topic Learning Gaps</h2>
              <p className="text-xs text-slate-500">
                Data-driven curriculum diagnosis based on real student responses across all recorded submissions
              </p>
            </div>

            {totalSubmissions === 0 ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-xs text-slate-500 space-y-2">
                <BarChart3 className="w-10 h-10 text-slate-300 mx-auto" />
                <h3 className="text-sm font-bold text-slate-800">Insufficient Examination Data</h3>
                <p className="max-w-md mx-auto">
                  Analytics are computed exclusively from completed student answer sheets. As students complete papers, topic-level learning gaps and difficult questions will populate here.
                </p>
              </div>
            ) : (
              <>
                {/* Topic Performance Grid */}
                <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
                  <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
                    Curriculum Topic Breakdown
                  </h3>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {topicAssessments.map((t, idx) => {
                      const isWeak = t.percentage < 50;
                      const isStrong = t.percentage >= 70;

                      return (
                        <div key={idx} className="p-4 rounded-xl border border-slate-200 bg-slate-50/50 space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div className="font-bold text-slate-900 text-xs truncate">{t.topic}</div>
                            <span className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                              isWeak ? 'bg-rose-100 text-rose-800' : isStrong ? 'bg-emerald-100 text-emerald-800' : 'bg-blue-100 text-blue-800'
                            }`}>
                              {t.percentage}%
                            </span>
                          </div>

                          <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                            <div
                              className={`h-full rounded-full ${
                                isWeak ? 'bg-rose-500' : isStrong ? 'bg-emerald-600' : 'bg-blue-600'
                              }`}
                              style={{ width: `${t.percentage}%` }}
                            />
                          </div>

                          <div className="text-[11px] text-slate-500 flex justify-between font-mono">
                            <span>Evaluated: {t.total} answers</span>
                            <span className={isWeak ? 'text-rose-700 font-bold' : ''}>
                              {isWeak ? 'Remedial Review' : isStrong ? 'Mastered' : 'Moderate'}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Highlight Difficult Questions (Unusually High Failure Rate) */}
                <div className="bg-white rounded-2xl border border-slate-200 p-6 shadow-sm space-y-4">
                  <div className="flex items-center gap-2">
                    <TrendingDown className="w-4 h-4 text-rose-600" />
                    <h3 className="text-sm font-bold text-slate-900 uppercase tracking-wider">
                      Questions with High Failure Rates (Learning Gaps Identified)
                    </h3>
                  </div>

                  {difficultQuestions.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      No questions currently exceed the high-failure rate threshold (≥50% incorrect).
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {difficultQuestions.map((q, idx) => {
                        const failureRate = Math.round((q.wrong / q.total) * 100);

                        return (
                          <div key={idx} className="py-3 flex items-start justify-between gap-4">
                            <div className="space-y-1">
                              <span className="text-[10px] font-mono font-bold text-rose-800 bg-rose-50 px-2 py-0.5 rounded border border-rose-200">
                                {failureRate}% Student Failure Rate ({q.wrong} of {q.total} missed)
                              </span>
                              <p className="text-xs text-slate-900 font-medium">{q.text}</p>
                              <div className="text-[11px] text-slate-500">
                                Topic: <strong>{q.topic}</strong> · Recommended Action: Conduct targeted revision session
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="p-4 bg-slate-100 rounded-xl text-[11px] text-slate-500">
                  <strong>Advisory Disclaimer:</strong> All system-generated analytics and recommendations are advisory tools designed to support faculty pedagogy. Teachers retain ultimate authority over instructional decisions and assessment policies.
                </div>
              </>
            )}
          </div>
        )}

        {/* SUBROUTE 9: INSTITUTIONAL SETTINGS */}
        {activeTab === 'settings' && (
          <div className="max-w-2xl bg-white rounded-2xl border border-slate-200 p-6 sm:p-8 shadow-sm space-y-6">
            <div>
              <h2 className="text-lg font-black text-slate-900">Institutional School Configuration</h2>
              <p className="text-xs text-slate-500">
                Manage school identity, academic session, current term, and assessment benchmarks
              </p>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await saveSchoolSettings(settings);
                  showToast('School settings saved and synchronized.');
                } catch (err: any) {
                  showToast(err?.message || 'Unable to save school settings.', 'error');
                }
              }}
              className="space-y-4 text-xs"
            >
              <div>
                <label className="block font-bold text-slate-700 mb-1">School / College Name</label>
                <input
                  type="text"
                  required
                  value={settings.schoolName}
                  onChange={(e) => setSettings({ ...settings, schoolName: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Active Academic Session</label>
                  <input
                    type="text"
                    required
                    value={settings.academicSession}
                    onChange={(e) => setSettings({ ...settings, academicSession: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Current Academic Term</label>
                  <select
                    value={settings.currentTerm}
                    onChange={(e) => setSettings({ ...settings, currentTerm: e.target.value as any })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  >
                    <option value="1st Term">1st Term</option>
                    <option value="2nd Term">2nd Term</option>
                    <option value="3rd Term">3rd Term</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Official Pass Mark Threshold (%)</label>
                <input
                  type="number"
                  min="30"
                  max="100"
                  value={settings.passMarkPercentage}
                  onChange={(e) => setSettings({ ...settings, passMarkPercentage: Number(e.target.value) || 50 })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                />
              </div>

              <button
                type="submit"
                className="px-5 py-2.5 bg-blue-900 text-white font-bold text-xs rounded-xl hover:bg-blue-800"
              >
                Save Configuration
              </button>
            </form>
          </div>
        )}

        {/* SUBROUTE 10: CONTINUOUS ASSESSMENT BROAD SHEET */}
        {activeTab === 'assessment-sheet' && (
          <ContinuousAssessmentSheet
            classes={authorizedClasses.length > 0 ? authorizedClasses : classes}
            subjects={authorizedSubjects.length > 0 ? authorizedSubjects : subjects}
            students={authorizedStudents.length > 0 ? authorizedStudents : students}
            submissions={submissions}
            exams={exams}
            teacherStaff={activeStaff}
            academicSession={settings.academicSession}
            currentTerm={settings.currentTerm as '1st Term' | '2nd Term' | '3rd Term'}
            schoolName={settings.schoolName}
            settings={settings}
          />
        )}

        {/* SUBROUTE 11: FACULTY PROFILE & CREDENTIALS */}
        {activeTab === 'profile' && (
          <TeacherProfileSection
            teacherStaff={activeStaff}
            onProfileUpdated={handleProfileUpdated}
          />
        )}

        {/* SUBROUTE 12: LESSON NOTES STUDIO */}
        {activeTab === 'lesson-notes' && (
          <TeacherLessonNotesTab
            teacher={activeStaff}
            subjects={authorizedSubjects}
            classes={authorizedClasses}
            schoolLogo={settings.schoolLogo}
            schoolName={settings.schoolName}
            schoolAddress={settings.address}
          />
        )}

        {/* SUBROUTE 13: LIVE EXAM HALL MONITOR */}
        {activeTab === 'live-monitor' && (
          <LiveExamMonitorView
            exams={authorizedExams}
            students={authorizedStudents}
            showNotification={showToast}
          />
        )}

        {/* SUBROUTE 14: DIGITAL ATTENDANCE REGISTER */}
        {activeTab === 'attendance' && (
          <AttendanceRegisterManager
            classes={authorizedClasses.length > 0 ? authorizedClasses : classes}
            students={authorizedStudents.length > 0 ? authorizedStudents : students}
            currentUserName={activeStaff?.fullName || teacherEmail}
            academicSession={settings.academicSession}
            currentTerm={(settings.currentTerm as '1st Term' | '2nd Term' | '3rd Term') || '1st Term'}
            showNotification={showToast}
          />
        )}

        {/* SUBROUTE 15: WEEKLY CLASS TIMETABLE */}
        {activeTab === 'timetable' && (
          <ClassTimetableManager
            classes={authorizedClasses.length > 0 ? authorizedClasses : classes}
            subjects={authorizedSubjects.length > 0 ? authorizedSubjects : subjects}
            currentUserName={activeStaff?.fullName || teacherEmail}
            academicSession={settings.academicSession}
            currentTerm={(settings.currentTerm as '1st Term' | '2nd Term' | '3rd Term') || '1st Term'}
            showNotification={showToast}
          />
        )}
      </main>

      {/* CREATE / EDIT EXAM MODAL */}
      {showCreateExamModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden my-8">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <h3 className="font-bold text-sm">
                {editingExamId ? 'Edit Examination Settings' : 'Create New Examination'}
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowCreateExamModal(false);
                  setEditingExamId(null);
                }}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleSaveExam} className="p-6 space-y-4 text-xs max-h-[82vh] overflow-y-auto">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Examination Title</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. SS 2 1st CA Test or First Term Examination: Computer Studies"
                  value={examForm.title}
                  onChange={(e) => setExamForm({ ...examForm, title: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              {/* Result Broadsheet Target Selector (1st CA / 2nd CA / Exam) */}
              {(() => {
                const weights = resolveCaWeights(settings.caWeights);
                const selectedTarget = (examForm.targetCaComponent as CbtTargetComponent) || 'exam';
                return (
                  <div className="p-3 bg-blue-50/70 border border-blue-200 rounded-xl space-y-2">
                    <div className="flex items-center justify-between">
                      <label className="font-bold text-blue-950 text-xs">
                        Record Score Into Broadsheet Column
                      </label>
                      <span className="text-[10px] font-bold text-blue-700">Auto-scales on submission</span>
                    </div>
                    <div className="grid grid-cols-3 gap-2">
                      {[
                        {
                          value: 'first_ca' as CbtTargetComponent,
                          label: weights.firstCaLabel,
                          max: weights.firstCaMax,
                          examType: 'Continuous Assessment' as const
                        },
                        {
                          value: 'second_ca' as CbtTargetComponent,
                          label: weights.secondCaLabel,
                          max: weights.secondCaMax,
                          examType: 'Continuous Assessment' as const
                        },
                        {
                          value: 'exam' as CbtTargetComponent,
                          label: weights.examLabel,
                          max: weights.examMax,
                          examType: 'Final Examination' as const
                        }
                      ].map(opt => {
                        const active = selectedTarget === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() =>
                              setExamForm({
                                ...examForm,
                                targetCaComponent: opt.value,
                                examType: opt.examType
                              })
                            }
                            className={`px-2.5 py-2 rounded-lg border text-left transition-all cursor-pointer ${
                              active
                                ? 'bg-blue-900 text-white border-blue-900 shadow-xs'
                                : 'bg-white text-slate-700 border-slate-300 hover:border-blue-400'
                            }`}
                          >
                            <div className="font-bold text-[11px] truncate">{opt.label}</div>
                            <div className={`text-[10px] font-mono ${active ? 'text-blue-200' : 'text-slate-500'}`}>
                              Max: {opt.max} marks
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Subject</label>
                  <select
                    value={examForm.subjectId}
                    onChange={(e) => {
                      const sub = subjects.find(s => s.id === e.target.value);
                      setExamForm({ ...examForm, subjectId: e.target.value, subjectName: sub?.name || '' });
                    }}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  >
                    <option value="">Select Subject...</option>
                    {authorizedSubjects.map(s => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                  {activeStaff && activeStaff.assignedSubjectNames.length > 0 && (
                    <span className="text-[10px] text-blue-700 font-semibold mt-0.5 block">
                      Restricted to your assigned subjects: {activeStaff.assignedSubjectNames.join(', ')}
                    </span>
                  )}
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Target Class Cohort</label>
                  <select
                    value={examForm.classGrade}
                    onChange={(e) => setExamForm({ ...examForm, classGrade: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  >
                    {authorizedClasses.map(c => (
                      <option key={c.id} value={c.code}>{c.name} ({c.code})</option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Academic Session</label>
                  <select
                    value={examForm.academicSession || settings.academicSession}
                    onChange={(e) => setExamForm({ ...examForm, academicSession: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  >
                    <option value="2023/2024">2023/2024</option>
                    <option value="2024/2025">2024/2025</option>
                    <option value="2025/2026">2025/2026</option>
                    <option value="2026/2027">2026/2027</option>
                    <option value="2027/2028">2027/2028</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Academic Term</label>
                  <select
                    value={examForm.term || settings.currentTerm}
                    onChange={(e) => setExamForm({ ...examForm, term: e.target.value as any })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  >
                    <option value="1st Term">1st Term</option>
                    <option value="2nd Term">2nd Term</option>
                    <option value="3rd Term">3rd Term</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Duration (Minutes)</label>
                  <input
                    type="number"
                    min="1"
                    max="180"
                    value={examForm.durationMinutes}
                    onChange={(e) => setExamForm({ ...examForm, durationMinutes: Number(e.target.value) || 15 })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Target Question Count</label>
                  <input
                    type="number"
                    min="1"
                    value={examForm.totalQuestions}
                    onChange={(e) => setExamForm({ ...examForm, totalQuestions: Number(e.target.value) || 10 })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>
              </div>

              {/* Exam Access Timeframe Window Setting */}
              <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-xl space-y-2">
                <div className="flex items-center gap-1.5 text-amber-900 font-bold text-xs">
                  <Clock className="w-3.5 h-3.5 text-amber-700" />
                  <span>Exam Time Frame (Access Window)</span>
                </div>
                <p className="text-[11px] text-amber-800">
                  Specify the date and time window when candidates can take this exam. If students attempt before start or after close, the exam is inaccessible.
                </p>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1 text-[11px]">Start Date & Time</label>
                    <input
                      type="datetime-local"
                      value={examForm.startDate || ''}
                      onChange={(e) => setExamForm({ ...examForm, startDate: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono bg-white"
                    />
                    <span className="text-[10px] text-slate-400 mt-0.5 block">Empty = Starts immediately when published</span>
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1 text-[11px]">Close Date & Time</label>
                    <input
                      type="datetime-local"
                      value={examForm.endDate || ''}
                      onChange={(e) => setExamForm({ ...examForm, endDate: e.target.value })}
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs font-mono bg-white"
                    />
                    <span className="text-[10px] text-slate-400 mt-0.5 block">Empty = No expiration deadline</span>
                  </div>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Instructions for Candidates</label>
                <textarea
                  rows={2}
                  value={examForm.instructions}
                  onChange={(e) => setExamForm({ ...examForm, instructions: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Result Release</label>
                  <select
                    value={examForm.resultVisibility}
                    onChange={(e) => setExamForm({ ...examForm, resultVisibility: e.target.value as any })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  >
                    <option value="immediate">Immediate Slip Release</option>
                    <option value="teacher_publish">Withhold Until Release</option>
                  </select>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Publication Status</label>
                  <select
                    value={examForm.status}
                    onChange={(e) => setExamForm({ ...examForm, status: e.target.value as any })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  >
                    <option value="published">Published (Active for students)</option>
                    <option value="draft">Draft (Hidden from students)</option>
                  </select>
                </div>
              </div>

              {/* Anti-Malpractice Proctoring Settings */}
              <div className="p-3 rounded-xl bg-rose-50/60 border border-rose-200 space-y-2.5">
                <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-rose-950">
                  <input
                    type="checkbox"
                    checked={Boolean(examForm.enableAntiCheat)}
                    onChange={(e) => setExamForm({ ...examForm, enableAntiCheat: e.target.checked })}
                    className="rounded text-rose-700"
                  />
                  <ShieldAlert className="w-3.5 h-3.5 text-rose-700" />
                  <span>Enable Anti-Malpractice Tab-Switch Proctoring</span>
                </label>
                {examForm.enableAntiCheat && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-0.5">
                        Auto-Submit After Tab Switches
                      </label>
                      <input
                        type="number"
                        min="1"
                        max="10"
                        value={examForm.maxTabSwitches ?? 3}
                        onChange={(e) =>
                          setExamForm({ ...examForm, maxTabSwitches: Math.max(1, Number(e.target.value) || 3) })
                        }
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-rose-300 rounded-lg font-bold"
                      />
                    </div>
                    <label className="flex items-center gap-2 cursor-pointer text-xs font-semibold text-slate-700 pt-4">
                      <input
                        type="checkbox"
                        checked={Boolean(examForm.requireFullscreen)}
                        onChange={(e) => setExamForm({ ...examForm, requireFullscreen: e.target.checked })}
                        className="rounded text-rose-700"
                      />
                      <span>Prompt Fullscreen Lock</span>
                    </label>
                  </div>
                )}
              </div>

              {/* Hall Invigilator PIN & Single-Device Exam Lock */}
              <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-amber-950">
                    <input
                      type="checkbox"
                      checked={Boolean(examForm.requireHallPin)}
                      onChange={(e) =>
                        setExamForm({
                          ...examForm,
                          requireHallPin: e.target.checked,
                          hallAccessPin:
                            e.target.checked && !examForm.hallAccessPin
                              ? generateHallAccessPin()
                              : examForm.hallAccessPin
                        })
                      }
                      className="rounded text-amber-700"
                    />
                    <KeyRound className="w-3.5 h-3.5 text-amber-700" />
                    <span>Require Hall Invigilator Access PIN</span>
                  </label>

                  <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-emerald-950">
                    <input
                      type="checkbox"
                      checked={examForm.enforceSingleDevice !== false}
                      onChange={(e) => setExamForm({ ...examForm, enforceSingleDevice: e.target.checked })}
                      className="rounded text-emerald-700"
                    />
                    <Lock className="w-3.5 h-3.5 text-emerald-700" />
                    <span>Single-Device Session Lock</span>
                  </label>
                </div>

                {examForm.requireHallPin && (
                  <div className="flex items-center gap-2 pt-1">
                    <input
                      type="text"
                      maxLength={12}
                      value={examForm.hallAccessPin || ''}
                      onChange={(e) => setExamForm({ ...examForm, hallAccessPin: e.target.value.toUpperCase() })}
                      placeholder="e.g. 483920"
                      className="flex-1 px-3 py-1.5 text-xs font-mono font-black tracking-widest bg-white border border-amber-300 rounded-lg uppercase"
                    />
                    <button
                      type="button"
                      onClick={() => setExamForm({ ...examForm, hallAccessPin: generateHallAccessPin() })}
                      className="px-3 py-1.5 text-[11px] font-bold bg-amber-200 hover:bg-amber-300 text-amber-950 rounded-lg inline-flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className="w-3 h-3" />
                      <span>Generate PIN</span>
                    </button>
                  </div>
                )}
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => {
                    setShowCreateExamModal(false);
                    setEditingExamId(null);
                  }}
                  className="px-4 py-2 min-h-[44px] bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-semibold transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingExam}
                  className="px-5 py-2.5 min-h-[44px] bg-blue-900 hover:bg-blue-800 text-white font-bold rounded-lg flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50 transition-colors shadow-sm"
                >
                  {isSavingExam ? (
                    <>
                      <span className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>{editingExamId ? 'Saving Changes...' : 'Creating Exam...'}</span>
                    </>
                  ) : (
                    <span>{editingExamId ? 'Save Changes' : 'Create Examination'}</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADD QUESTION MODAL */}
      {showAddQuestionModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-xl w-full shadow-2xl border border-slate-200 overflow-hidden my-8">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <h3 className="font-bold text-sm">
                {editingQuestionId
                  ? 'Edit Examination Question'
                  : questionForm.questionType === 'theory'
                  ? 'Add Theory / Essay Question'
                  : 'Add Multiple-Choice Question'}
              </h3>
              <button onClick={() => setShowAddQuestionModal(false)} className="text-slate-400 hover:text-white">✕</button>
            </div>
            <form onSubmit={handleSaveQuestion} className="p-6 space-y-3 text-xs max-h-[82vh] overflow-y-auto">
              {/* Question Type Switcher */}
              <div className="p-2.5 rounded-xl bg-indigo-50/70 border border-indigo-200 flex items-center justify-between gap-2">
                <span className="text-[11px] font-bold text-indigo-950">Question Format:</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setQuestionForm({ ...questionForm, questionType: 'mcq' })}
                    className={`px-3 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                      questionForm.questionType !== 'theory'
                        ? 'bg-blue-900 text-white shadow-xs'
                        : 'bg-white text-slate-700 border border-slate-300'
                    }`}
                  >
                    Objective (A–D)
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setQuestionForm({
                        ...questionForm,
                        questionType: 'theory',
                        maxMarks: questionForm.maxMarks || 10
                      })
                    }
                    className={`px-3 py-1 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                      questionForm.questionType === 'theory'
                        ? 'bg-indigo-700 text-white shadow-xs'
                        : 'bg-white text-slate-700 border border-slate-300'
                    }`}
                  >
                    Theory / Essay
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-4 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Question #</label>
                  <input
                    type="number"
                    min="1"
                    value={questionForm.questionNumber}
                    onChange={(e) => setQuestionForm({ ...questionForm, questionNumber: Number(e.target.value) || 1 })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono"
                  />
                </div>
                <div className="col-span-2">
                  <label className="block font-bold text-slate-700 mb-1">Curriculum Topic</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Memory Architecture, Logic Gates"
                    value={questionForm.topic}
                    onChange={(e) => setQuestionForm({ ...questionForm, topic: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
                {questionForm.questionType === 'theory' ? (
                  <div>
                    <label className="block font-bold text-indigo-900 mb-1">Max Marks</label>
                    <input
                      type="number"
                      min="1"
                      max="100"
                      value={questionForm.maxMarks ?? 10}
                      onChange={(e) => setQuestionForm({ ...questionForm, maxMarks: Math.max(1, Number(e.target.value) || 10) })}
                      className="w-full px-3 py-2 border border-indigo-300 rounded-lg text-xs font-mono font-bold text-indigo-900 bg-indigo-50"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Key</label>
                    <select
                      value={questionForm.correctOption}
                      onChange={(e) => setQuestionForm({ ...questionForm, correctOption: e.target.value as any })}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-bold text-emerald-800 bg-emerald-50"
                    >
                      <option value="A">A</option>
                      <option value="B">B</option>
                      <option value="C">C</option>
                      <option value="D">D</option>
                    </select>
                  </div>
                )}
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-1 mb-1">
                  <label className="block font-bold text-slate-700">Question Stem (supports ^2, _2, \sqrt{'{x}'}, \frac{'{a}{b}'})</label>
                  <div className="flex flex-wrap gap-1">
                    {['^2', '_2', '\\sqrt{}', '\\frac{}{}', 'π', 'θ', '°', '±', '×', '÷'].map(sym => (
                      <button
                        key={sym}
                        type="button"
                        onClick={() => setQuestionForm(prev => ({ ...prev, text: `${prev.text || ''}${sym}` }))}
                        className="px-1.5 py-0.5 text-[10px] font-mono bg-slate-100 hover:bg-blue-100 border border-slate-300 rounded cursor-pointer"
                      >
                        {sym}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  rows={3}
                  required
                  placeholder="Enter the examination question text (e.g. Solve x^2 - 4 = 0 or Balance H_2 + O_2 -> H_2O)..."
                  value={questionForm.text}
                  onChange={(e) => setQuestionForm({ ...questionForm, text: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
                {questionForm.text?.trim() && (
                  <div className="mt-1.5 p-2 rounded-lg bg-blue-50/60 border border-blue-200 text-xs text-slate-800">
                    <span className="text-[10px] font-bold text-blue-900 uppercase block mb-0.5">Student View Preview:</span>
                    <FormattedAcademicText text={questionForm.text} />
                  </div>
                )}
              </div>

              {/* Optional Diagram / Figure Image */}
              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] font-bold text-slate-700 flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5 text-blue-700" />
                    <span>Optional Diagram / Chart Image</span>
                  </label>
                  {questionForm.imageUrl && (
                    <button
                      type="button"
                      onClick={() => setQuestionForm({ ...questionForm, imageUrl: '' })}
                      className="text-[10px] text-rose-600 font-bold hover:underline flex items-center gap-0.5 cursor-pointer"
                    >
                      <X className="w-3 h-3" />
                      Remove
                    </button>
                  )}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <label className="px-3 py-1.5 bg-white hover:bg-blue-50 border border-slate-300 rounded-lg text-[11px] font-bold text-slate-700 cursor-pointer shrink-0 text-center">
                    Upload Image
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        try {
                          const dataUrl = await compressImageFile(file, 720, 480, 0.85);
                          setQuestionForm(prev => ({ ...prev, imageUrl: dataUrl }));
                        } catch {
                          showToast('Could not process image file.', 'error');
                        }
                      }}
                    />
                  </label>
                  <input
                    type="text"
                    placeholder="Or paste diagram image URL..."
                    value={questionForm.imageUrl || ''}
                    onChange={(e) => setQuestionForm({ ...questionForm, imageUrl: e.target.value })}
                    className="flex-1 px-2.5 py-1.5 text-[11px] bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                {questionForm.imageUrl && (
                  <img
                    src={questionForm.imageUrl}
                    alt="Diagram preview"
                    className="max-h-32 rounded-lg border border-slate-200 object-contain bg-white"
                  />
                )}
              </div>

              {questionForm.questionType === 'theory' ? (
                <div className="p-3 rounded-xl bg-indigo-50/70 border border-indigo-200 space-y-2">
                  <label className="block font-bold text-indigo-950">
                    Marking Scheme / Expected Key Points (Optional Guide for Graders)
                  </label>
                  <textarea
                    rows={3}
                    placeholder="Outline the expected definitions, formulas, or key points (e.g., 2 marks per stated law, 4 marks for worked example)..."
                    value={questionForm.markingScheme || ''}
                    onChange={(e) => setQuestionForm({ ...questionForm, markingScheme: e.target.value })}
                    className="w-full px-3 py-2 bg-white border border-indigo-200 rounded-lg text-xs"
                  />
                </div>
              ) : (
                <div className="space-y-2">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">Option A</label>
                    <input
                      type="text"
                      required
                      value={questionForm.optionA}
                      onChange={(e) => setQuestionForm({ ...questionForm, optionA: e.target.value })}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">Option B</label>
                    <input
                      type="text"
                      required
                      value={questionForm.optionB}
                      onChange={(e) => setQuestionForm({ ...questionForm, optionB: e.target.value })}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">Option C</label>
                    <input
                      type="text"
                      required
                      value={questionForm.optionC}
                      onChange={(e) => setQuestionForm({ ...questionForm, optionC: e.target.value })}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">Option D</label>
                    <input
                      type="text"
                      required
                      value={questionForm.optionD}
                      onChange={(e) => setQuestionForm({ ...questionForm, optionD: e.target.value })}
                      className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block font-bold text-slate-700 mb-1">Academic Explanation (Optional)</label>
                <input
                  type="text"
                  placeholder="Explanation of the correct choice..."
                  value={questionForm.explanation}
                  onChange={(e) => setQuestionForm({ ...questionForm, explanation: e.target.value })}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAddQuestionModal(false)}
                  className="px-4 py-2 bg-slate-100 rounded-lg font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-blue-900 text-white font-bold rounded-lg"
                >
                  Save Question
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CSV IMPORT MODAL */}
      {showCsvImportModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-2xl w-full shadow-2xl border border-slate-200 overflow-hidden my-8">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <h3 className="font-bold text-sm">Bulk Question Import (Excel CSV)</h3>
              <button onClick={() => setShowCsvImportModal(false)} className="text-slate-400 hover:text-white">✕</button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <div className="flex items-center justify-between bg-blue-50 p-3 rounded-xl border border-blue-200">
                <span className="text-blue-900 font-semibold">
                  Target Exam: {selectedExam?.title}
                </span>
                <button
                  onClick={downloadSampleQuestionsCsv}
                  className="px-3 py-1.5 text-xs font-bold text-blue-900 bg-white border border-blue-300 rounded-lg hover:bg-blue-100 flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Download Sample CSV Template</span>
                </button>
              </div>

              <div className="p-3 bg-amber-50/70 border border-amber-200 rounded-xl space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-bold text-slate-800 text-xs">
                    Upload Numbering & Sync Mode ({questions.length} existing in {selectedExam?.subjectName || 'exam'})
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setReplaceQuestionsOnUpload(false)}
                    className={`p-2.5 rounded-lg border text-left transition-all cursor-pointer ${
                      !replaceQuestionsOnUpload
                        ? 'bg-blue-900 text-white border-blue-900 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-300 hover:border-blue-400'
                    }`}
                  >
                    <div className="font-bold text-[11px]">Append & Auto-Number</div>
                    <div className={`text-[10px] ${!replaceQuestionsOnUpload ? 'text-blue-200' : 'text-slate-500'}`}>
                      Continues from Q{questions.length + 1} (no duplicates)
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setReplaceQuestionsOnUpload(true)}
                    className={`p-2.5 rounded-lg border text-left transition-all cursor-pointer ${
                      replaceQuestionsOnUpload
                        ? 'bg-amber-700 text-white border-amber-700 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-300 hover:border-amber-400'
                    }`}
                  >
                    <div className="font-bold text-[11px]">Replace Existing Bank</div>
                    <div className={`text-[10px] ${replaceQuestionsOnUpload ? 'text-amber-100' : 'text-slate-500'}`}>
                      Replaces existing questions & starts from Q1
                    </div>
                  </button>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Upload CSV File from Excel:
                </label>
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) {
                      const reader = new FileReader();
                      reader.onload = (ev) => {
                        handleParseCsv(ev.target?.result as string);
                      };
                      reader.readAsText(file);
                    }
                  }}
                  className="block w-full text-xs text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-lg file:border-0 file:text-xs file:font-semibold file:bg-slate-100 file:text-slate-800 hover:file:bg-slate-200 mb-3"
                />

                <textarea
                  rows={4}
                  placeholder="Or paste CSV rows here: questionNumber,text,optionA,optionB,optionC,optionD,correctOption,explanation,subject,topic..."
                  value={csvText}
                  onChange={(e) => handleParseCsv(e.target.value)}
                  className="w-full px-3 py-2 font-mono text-[11px] border border-slate-300 rounded-lg"
                />
              </div>

              {csvError && (
                <div className="p-3 bg-rose-50 border border-rose-200 rounded-lg text-rose-800 text-xs">
                  {csvError}
                </div>
              )}

              {csvPreview.length > 0 && (
                <div>
                  <h4 className="font-bold text-slate-900 mb-2">
                    Parsed Questions Preview ({csvPreview.length} Ready · Will save as Q{replaceQuestionsOnUpload ? 1 : questions.length + 1}–Q{(replaceQuestionsOnUpload ? 0 : questions.length) + csvPreview.length}):
                  </h4>
                  <div className="max-h-40 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100 text-[11px]">
                    {csvPreview.map((item, idx) => {
                      const effectiveNum = replaceQuestionsOnUpload ? idx + 1 : questions.length + idx + 1;
                      return (
                        <div key={idx} className="p-2 flex items-center justify-between gap-2">
                          <span className="font-bold font-mono text-blue-900">Q{effectiveNum}:</span>
                          <span className="truncate flex-1">{item.text}</span>
                          <span className="font-mono text-slate-500 font-semibold">{item.topic}</span>
                          <span className="font-bold text-emerald-700 font-mono">Key: {item.correctOption}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowCsvImportModal(false)}
                  className="px-4 py-2 bg-slate-100 rounded-lg font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={csvPreview.length === 0}
                  onClick={handleImportCsvQuestions}
                  className="px-5 py-2 bg-blue-900 text-white font-bold rounded-lg disabled:opacity-40"
                >
                  Import {csvPreview.length} Questions
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* REGISTER STUDENT MODAL */}
      {showAddStudentModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <h3 className="font-bold text-sm">Enrol Student in Directory</h3>
              <button onClick={() => setShowAddStudentModal(false)} className="text-slate-400 hover:text-white">✕</button>
            </div>
            <form onSubmit={handleSaveStudent} className="p-6 space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">First Name</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Emmanuel"
                    value={studentForm.firstName}
                    onChange={(e) => setStudentForm({ ...studentForm, firstName: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Surname (Password)</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Adebayo"
                    value={studentForm.surname}
                    onChange={(e) => setStudentForm({ ...studentForm, surname: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Admission Number</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. STU/2025/014"
                  value={studentForm.admissionNumber}
                  onChange={(e) => setStudentForm({ ...studentForm, admissionNumber: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono uppercase"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Enrolled Class Cohort</label>
                <select
                  value={studentForm.classGrade}
                  onChange={(e) => setStudentForm({ ...studentForm, classGrade: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                >
                  {classes.map(c => (
                    <option key={c.id} value={c.code}>{c.name} ({c.code})</option>
                  ))}
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAddStudentModal(false)}
                  className="px-4 py-2 bg-slate-100 rounded-lg font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-blue-900 text-white font-bold rounded-lg"
                >
                  Enrol Student
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADD SUBJECT MODAL */}
      {showAddSubjectModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <h3 className="font-bold text-sm">Add Curriculum Subject</h3>
              <button onClick={() => setShowAddSubjectModal(false)} className="text-slate-400 hover:text-white">✕</button>
            </div>
            <form onSubmit={handleSaveSubject} className="p-6 space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Subject Name</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Physics"
                  value={subjectForm.name}
                  onChange={(e) => setSubjectForm({ ...subjectForm, name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Subject Code</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. PHY"
                  value={subjectForm.code}
                  onChange={(e) => setSubjectForm({ ...subjectForm, code: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs uppercase font-mono"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Department</label>
                <select
                  value={subjectForm.department}
                  onChange={(e) => setSubjectForm({ ...subjectForm, department: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                >
                  <option value="Pure Sciences">Pure Sciences</option>
                  <option value="Science & Tech">Science & Tech</option>
                  <option value="Languages & Humanities">Languages & Humanities</option>
                  <option value="Commercial Studies">Commercial Studies</option>
                  <option value="General Studies">General Studies</option>
                </select>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddSubjectModal(false)}
                  className="px-4 py-2 bg-slate-100 rounded-lg font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-blue-900 text-white font-bold rounded-lg"
                >
                  Save Subject
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADD CLASS MODAL */}
      {showAddClassModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-sm w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <h3 className="font-bold text-sm">Add Academic Class</h3>
              <button onClick={() => setShowAddClassModal(false)} className="text-slate-400 hover:text-white">✕</button>
            </div>
            <form onSubmit={handleSaveClass} className="p-6 space-y-3 text-xs">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Class Name</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Senior Secondary 1"
                  value={classForm.name}
                  onChange={(e) => setClassForm({ ...classForm, name: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Class Code</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. SS 1"
                  value={classForm.code}
                  onChange={(e) => setClassForm({ ...classForm, code: e.target.value })}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs uppercase"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddClassModal(false)}
                  className="px-4 py-2 bg-slate-100 rounded-lg font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-blue-900 text-white font-bold rounded-lg"
                >
                  Save Class
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* VIEW SUBMISSION SLIP INSPECTOR */}
      {viewingSubmission && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-lg w-full shadow-2xl border border-slate-200 overflow-hidden my-8">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <h3 className="font-bold text-sm">Candidate Submission Inspector</h3>
              <button onClick={() => setViewingSubmission(null)} className="text-slate-400 hover:text-white">✕</button>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                <div>
                  <h4 className="font-bold text-slate-900 text-sm">{viewingSubmission.studentName}</h4>
                  <div className="font-mono text-slate-500">{viewingSubmission.admissionNumber} · {viewingSubmission.classGrade}</div>
                </div>
                <div className="text-right">
                  <div className="text-2xl font-black font-mono text-blue-900">
                    {viewingSubmission.score} / {viewingSubmission.totalQuestions}
                  </div>
                  <div className="font-bold text-emerald-700 font-mono">{viewingSubmission.percentage}%</div>
                </div>
              </div>

              <div className="space-y-1.5 text-slate-600">
                <div>Paper: <strong className="text-slate-900">{viewingSubmission.examTitle}</strong></div>
                <div>Subject: <strong className="text-slate-900">{viewingSubmission.subject}</strong></div>
                <div>Time Taken: <strong className="font-mono text-slate-900">{(viewingSubmission.timeSpentSeconds / 60).toFixed(1)} Minutes</strong></div>
                <div>Submitted At: <strong className="font-mono text-slate-900">{new Date(viewingSubmission.submittedAt).toLocaleString()}</strong></div>
              </div>

              {viewingSubmission.detailedResults && (
                <div>
                  <h5 className="font-bold text-slate-900 uppercase tracking-wider text-[10px] mb-2">
                    Question Answer Audit ({viewingSubmission.detailedResults.length} Items)
                  </h5>
                  <div className="max-h-48 overflow-y-auto space-y-1.5 border border-slate-200 rounded-lg p-2 font-mono text-[11px]">
                    {viewingSubmission.detailedResults.map((r, i) => (
                      <div key={i} className={`p-1.5 rounded flex items-center justify-between ${
                        r.isCorrect ? 'bg-emerald-50 text-emerald-900' : 'bg-rose-50 text-rose-900'
                      }`}>
                        <span>Q{r.questionNumber}: {r.studentAnswer || 'Skipped'} (Key: {r.correctAnswer})</span>
                        <span className="font-bold">{r.isCorrect ? '✓' : '✗'}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex justify-end pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setViewingSubmission(null)}
                  className="px-4 py-2 bg-slate-900 text-white font-bold rounded-lg"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STUDENT BATCH UPLOAD MODAL */}
      <StudentBatchUploadModal
        isOpen={showUploadStudentModal}
        onClose={() => setShowUploadStudentModal(false)}
        classes={classes}
        currentSession={settings.academicSession}
        existingStudents={students}
        onUploadSuccess={handleBatchUploadSuccess}
      />

      {/* STUDENT LOGIN SLIPS / ID CARDS MODAL */}
      <StudentSlipsModal
        isOpen={showStudentSlipsModal}
        onClose={() => setShowStudentSlipsModal(false)}
        students={students}
        schoolName={settings.schoolName}
        schoolLogo={settings.schoolLogo}
        currentSession={settings.academicSession}
        currentTerm={settings.currentTerm}
      />

      {/* TIMEFRAME CONFIGURATION MODAL */}
      {editingTimeframeExam && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden my-8">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4 text-amber-400" />
                <h3 className="font-bold text-sm">Set Examination Time Frame</h3>
              </div>
              <button
                onClick={() => setEditingTimeframeExam(null)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleSaveTimeframe} className="p-6 space-y-4 text-xs">
              <div className="bg-slate-50 p-3 rounded-xl border border-slate-200">
                <div className="font-bold text-slate-900 text-sm">{editingTimeframeExam.title}</div>
                <div className="text-slate-500 font-mono text-[11px] mt-0.5">
                  {editingTimeframeExam.subjectName} · {editingTimeframeExam.classGrade} · {editingTimeframeExam.durationMinutes} Mins
                </div>
              </div>

              <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-amber-900 space-y-1">
                <div className="font-bold text-[11px] flex items-center gap-1">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-600" />
                  <span>Student Access Window Rule</span>
                </div>
                <p className="text-[11px] text-amber-800 leading-relaxed">
                  Students attempting to log in before the start time or after the close time will be blocked with an informative schedule alert.
                </p>
              </div>

              <div className="space-y-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-bold text-slate-700 text-xs">Scheduled Start Date & Time</label>
                    {timeframeForm.startDate && (
                      <button
                        type="button"
                        onClick={() => setTimeframeForm(prev => ({ ...prev, startDate: '' }))}
                        className="text-[10px] text-rose-600 hover:underline"
                      >
                        Clear Start Time
                      </button>
                    )}
                  </div>
                  <input
                    type="datetime-local"
                    value={timeframeForm.startDate}
                    onChange={(e) => setTimeframeForm(prev => ({ ...prev, startDate: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono bg-white focus:outline-none focus:ring-2 focus:ring-blue-900"
                  />
                  <span className="text-[10px] text-slate-500 mt-0.5 block">
                    If empty, exam opens immediately upon publishing.
                  </span>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-bold text-slate-700 text-xs">Scheduled Close Date & Time</label>
                    {timeframeForm.endDate && (
                      <button
                        type="button"
                        onClick={() => setTimeframeForm(prev => ({ ...prev, endDate: '' }))}
                        className="text-[10px] text-rose-600 hover:underline"
                      >
                        Clear Close Time
                      </button>
                    )}
                  </div>
                  <input
                    type="datetime-local"
                    value={timeframeForm.endDate}
                    onChange={(e) => setTimeframeForm(prev => ({ ...prev, endDate: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg text-xs font-mono bg-white focus:outline-none focus:ring-2 focus:ring-blue-900"
                  />
                  <span className="text-[10px] text-slate-500 mt-0.5 block">
                    If empty, exam has no expiry and remains open indefinitely.
                  </span>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditingTimeframeExam(null)}
                  className="px-4 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg font-semibold"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-blue-900 hover:bg-blue-800 text-white font-bold rounded-lg shadow-sm"
                >
                  Save Time Frame
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* STUDENT PROFILE & CANDIDATE DETAILS INSPECTION MODAL */}
      {inspectingStudent && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl max-w-xl w-full shadow-2xl border border-slate-200 overflow-hidden my-8">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <User className="w-4 h-4 text-amber-400" />
                <h3 className="font-bold text-sm">Student Academic & Examination Profile</h3>
              </div>
              <button
                onClick={() => setInspectingStudent(null)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs">
              {/* Header Profile Badge */}
              <div className="flex items-center gap-4 pb-4 border-b border-slate-100">
                <div className="w-14 h-14 rounded-2xl bg-slate-900 text-amber-400 font-black text-xl flex items-center justify-center border border-slate-800 shrink-0 shadow-sm">
                  {inspectingStudent.firstName?.charAt(0) || inspectingStudent.fullName?.charAt(0)}
                </div>
                <div className="space-y-0.5 flex-1">
                  <h4 className="font-black text-slate-900 text-base">{inspectingStudent.fullName}</h4>
                  <div className="text-xs text-slate-500 font-mono flex flex-wrap items-center gap-x-3">
                    <span>Admission No: <strong className="text-slate-800">{inspectingStudent.admissionNumber}</strong></span>
                    <span>·</span>
                    <span>Class Form: <strong className="text-blue-900 font-bold">{inspectingStudent.classGrade}</strong></span>
                  </div>
                </div>
                <span className="px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200 uppercase">
                  {inspectingStudent.status}
                </span>
              </div>

              {/* Credentials & Enrolment Information */}
              <div className="grid grid-cols-2 gap-3 bg-slate-50 p-4 rounded-xl border border-slate-200">
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 block font-sans">Unique Login Passcode</span>
                  <div className="flex items-center gap-2 mt-0.5">
                    <span className="font-mono font-black text-sm text-blue-950 bg-white border border-blue-200 px-2 py-0.5 rounded shadow-2xs">
                      {inspectingStudent.accessCode || inspectingStudent.admissionNumber}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyStudentCode(inspectingStudent.accessCode || inspectingStudent.admissionNumber)}
                      className="p-1 text-slate-400 hover:text-blue-900 rounded"
                      title="Copy passcode"
                    >
                      <Copy className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 block font-sans">Academic Session</span>
                  <span className="font-mono font-bold text-slate-800 text-xs block mt-1">
                    {inspectingStudent.academicSession || settings.academicSession}
                  </span>
                </div>

                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 block font-sans">Enrolment Date</span>
                  <span className="font-mono text-slate-600 text-[11px] block mt-0.5">
                    {inspectingStudent.registeredAt ? new Date(inspectingStudent.registeredAt).toLocaleDateString() : 'Active Term'}
                  </span>
                </div>

                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-400 block font-sans">Gender / Arm</span>
                  <span className="text-slate-700 text-xs block mt-0.5 font-medium">
                    {inspectingStudent.gender || 'Not specified'} · Arm A
                  </span>
                </div>
              </div>

              {/* Student's Completed CBT Submissions History */}
              <div>
                <h5 className="font-bold text-slate-900 uppercase tracking-wider text-[11px] mb-2 flex items-center justify-between">
                  <span>Completed CBT Examinations ({submissions.filter(sub => sub.studentId === inspectingStudent.id || sub.admissionNumber === inspectingStudent.admissionNumber).length})</span>
                  <span className="text-[10px] text-slate-400 font-normal">All Papers Recorded</span>
                </h5>

                {submissions.filter(sub => sub.studentId === inspectingStudent.id || sub.admissionNumber === inspectingStudent.admissionNumber).length === 0 ? (
                  <div className="p-6 text-center text-slate-400 bg-slate-50 rounded-xl border border-dashed border-slate-200 text-xs">
                    No CBT papers completed by this candidate yet. Scores will appear here automatically when submitted.
                  </div>
                ) : (
                  <div className="max-h-48 overflow-y-auto space-y-2">
                    {enrichSubmissionsWithOrdinals(
                      submissions.filter(sub => sub.studentId === inspectingStudent.id || sub.admissionNumber === inspectingStudent.admissionNumber)
                    ).map((sub, idx) => {
                      const g = calculateGrade(sub.percentage);
                      return (
                        <div key={sub.id || idx} className="p-3 bg-white rounded-xl border border-slate-200 flex items-center justify-between gap-3 shadow-2xs">
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 font-black text-[10px]">
                                {sub.sittingLabel || '1st Exam'}
                              </span>
                              <span className="font-bold text-slate-900 text-xs">{sub.subject}</span>
                            </div>
                            <div className="text-[10px] text-slate-500 font-mono mt-0.5">{sub.examTitle} · {new Date(sub.submittedAt).toLocaleDateString()}</div>
                          </div>

                          <div className="flex items-center gap-3">
                            <div className="text-right font-mono">
                              <span className="font-black text-slate-900 text-xs">{sub.score}/{sub.totalQuestions}</span>
                              <span className="text-[10px] text-slate-500 ml-1">({sub.percentage}%)</span>
                            </div>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${g.color}`}>
                              {g.grade}
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="flex justify-end pt-3 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setInspectingStudent(null)}
                  className="px-5 py-2 bg-slate-900 hover:bg-slate-800 text-white font-bold rounded-xl"
                >
                  Close Profile
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* BATCH RESULT SLIPS MODAL */}
      {showBatchResultSlipsModal && (
        <BatchResultSlipsModal
          isOpen={showBatchResultSlipsModal}
          students={authorizedStudents.length > 0 ? authorizedStudents : students}
          classes={authorizedClasses.length > 0 ? authorizedClasses : classes}
          submissions={submissions}
          settings={settings}
          onClose={() => setShowBatchResultSlipsModal(false)}
        />
      )}

      {/* CAMPUS CHAT MODAL */}
      {showCampusChat && (
        <CampusChatModal
          isOpen={showCampusChat}
          currentUser={{
            id: activeStaff?.uniqueId || teacherEmail,
            name: activeStaff?.fullName || teacherEmail.split('@')[0],
            role: 'teacher',
            classGrade: activeStaff?.assignedClasses?.[0] || 'SS 2'
          }}
          availableStudents={students}
          onClose={() => setShowCampusChat(false)}
        />
      )}

      {/* STUDENT TIMER RESET MODAL */}
      {timerResetModalExam && (
        <StudentTimerResetModal
          isOpen={Boolean(timerResetModalExam)}
          onClose={() => setTimerResetModalExam(null)}
          exam={timerResetModalExam}
          students={students}
          onTimerRestarted={() => void loadAllData(true)}
        />
      )}

      {/* THEORY / ESSAY MARKING QUEUE MODAL */}
      {showTheoryMarkingModal && (
        <TheoryMarkingQueueModal
          isOpen={showTheoryMarkingModal}
          onClose={() => {
            setShowTheoryMarkingModal(false);
            setTheoryInitialSubmission(null);
          }}
          submissions={authorizedSubmissions}
          initialSubmission={theoryInitialSubmission}
          graderName={activeStaff?.fullName || teacherEmail}
          onGraded={() => void loadAllData(true)}
          showNotification={showToast}
        />
      )}

      {/* IN-APP TOAST BANNER (replaces native window.alert) */}
      {toastNotice && (
        <div
          className={`fixed bottom-5 right-5 z-70 px-4 py-3 rounded-xl shadow-xl border text-xs font-bold flex items-center gap-2.5 max-w-md ${
            toastNotice.type === 'success'
              ? 'bg-emerald-900 text-white border-emerald-700'
              : 'bg-rose-900 text-white border-rose-700'
          }`}
        >
          {toastNotice.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-300 shrink-0" />
          )}
          <span className="flex-1">{toastNotice.text}</span>
          <button
            type="button"
            onClick={() => setToastNotice(null)}
            className="text-white/70 hover:text-white cursor-pointer"
          >
            ✕
          </button>
        </div>
      )}

      {/* IN-APP CONFIRMATION MODAL (replaces native window.confirm inside iframe) */}
      {pendingConfirm && (
        <div className="fixed inset-0 z-70 bg-slate-900/75 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-rose-950 text-white px-5 py-4 flex items-center gap-2.5">
              <AlertCircle className="w-5 h-5 text-rose-300 shrink-0" />
              <h3 className="font-bold text-sm">{pendingConfirm.title}</h3>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-700 leading-relaxed">{pendingConfirm.message}</p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={isConfirmBusy}
                  onClick={() => setPendingConfirm(null)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isConfirmBusy}
                  onClick={async () => {
                    setIsConfirmBusy(true);
                    try {
                      await pendingConfirm.onConfirm();
                    } finally {
                      setIsConfirmBusy(false);
                      setPendingConfirm(null);
                    }
                  }}
                  className="px-4 py-2 text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white rounded-xl cursor-pointer disabled:opacity-50"
                >
                  {isConfirmBusy ? 'Processing...' : pendingConfirm.confirmLabel}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
