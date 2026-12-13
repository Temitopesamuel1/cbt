import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Clock,
  ChevronLeft,
  ChevronRight,
  Flag,
  CheckCircle2,
  AlertTriangle,
  ZoomIn,
  Send,
  RotateCcw,
  Wifi,
  WifiOff,
  ShieldAlert,
  Maximize2,
  X,
  FileText
} from 'lucide-react';
import {
  Examination,
  Question,
  Student,
  Submission,
  QuestionResultDetail,
  ExamAttempt,
  generateTopicRevisionInsights,
  resolveExamTargetComponent
} from '../../types/cbt';
import {
  createExamAttempt,
  getExamAttempt,
  updateExamAttemptProgress,
  markExamAttemptSubmitted,
  saveSubmission,
  syncCbtSubmissionToReportSheet,
  recordSecurityAuditLog,
  subscribeSingleExamAttempt
} from '../../services/firebase';
import { getExamDeviceSessionId, getExamDeviceLockLabel } from '../../utils/examDeviceLock';
import { FormattedAcademicText } from '../common/FormattedAcademicText';

interface StudentExamScreenProps {
  student: Student;
  exam: Examination;
  questions: Question[];
  onCompleteExam: (submission: Submission) => void;
}

export const StudentExamScreen: React.FC<StudentExamScreenProps> = ({
  student,
  exam,
  questions,
  onCompleteExam
}) => {
  const [currentIndex, setCurrentIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, 'A' | 'B' | 'C' | 'D'>>({});
  const [theoryAnswers, setTheoryAnswers] = useState<Record<string, string>>({});
  const [flagged, setFlagged] = useState<Record<string, boolean>>({});
  
  // Timer & proctoring state
  const [secondsRemaining, setSecondsRemaining] = useState<number>((exam.durationMinutes || 15) * 60);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [fontSize, setFontSize] = useState<'normal' | 'large'>('normal');
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [tabSwitchCount, setTabSwitchCount] = useState<number>(0);
  const [antiCheatWarning, setAntiCheatWarning] = useState<string | null>(null);
  const [proctorBanner, setProctorBanner] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(Boolean(typeof document !== 'undefined' && document.fullscreenElement));
  const [fullscreenBlockedByHost, setFullscreenBlockedByHost] = useState<boolean>(false);
  const [zoomedImageUrl, setZoomedImageUrl] = useState<string | null>(null);

  const attemptId = `attempt_${student.id}_${exam.id}`;
  const deviceSessionId = useRef<string>(getExamDeviceSessionId()).current;
  const deviceLockLabel = useRef<string>(getExamDeviceLockLabel()).current;
  const timerIntervalRef = useRef<number | null>(null);
  const hasSubmittedRef = useRef<boolean>(false);
  const startTimeRef = useRef<number>(Date.now());
  const deadlineRef = useRef<number>(Date.now() + (exam.durationMinutes || 15) * 60 * 1000);
  const answersRef = useRef(answers);
  const theoryAnswersRef = useRef(theoryAnswers);
  const flaggedRef = useRef(flagged);
  const currentIndexRef = useRef(currentIndex);
  const tabSwitchCountRef = useRef(tabSwitchCount);
  const lastViolationAtRef = useRef<number>(0);
  const lastSyncedDigestRef = useRef<string>('');

  useEffect(() => { answersRef.current = answers; }, [answers]);
  useEffect(() => { theoryAnswersRef.current = theoryAnswers; }, [theoryAnswers]);
  useEffect(() => { flaggedRef.current = flagged; }, [flagged]);
  useEffect(() => { currentIndexRef.current = currentIndex; }, [currentIndex]);
  useEffect(() => { tabSwitchCountRef.current = tabSwitchCount; }, [tabSwitchCount]);

  // Attempt initialization & disconnection recovery
  useEffect(() => {
    const initOrRestoreAttempt = async () => {
      try {
        const existingAttempt = await getExamAttempt(attemptId);
        const now = Date.now();

        if (existingAttempt && existingAttempt.status === 'in_progress') {
          if (existingAttempt.savedAnswers) {
            setAnswers(existingAttempt.savedAnswers);
          }
          if (existingAttempt.savedTheoryAnswers) {
            setTheoryAnswers(existingAttempt.savedTheoryAnswers);
            theoryAnswersRef.current = existingAttempt.savedTheoryAnswers;
          }
          if (existingAttempt.flaggedQuestions) {
            setFlagged(existingAttempt.flaggedQuestions);
          }
          if (typeof existingAttempt.tabSwitchCount === 'number') {
            setTabSwitchCount(existingAttempt.tabSwitchCount);
            tabSwitchCountRef.current = existingAttempt.tabSwitchCount;
          }
          if (
            typeof existingAttempt.currentQuestionIndex === 'number' &&
            existingAttempt.currentQuestionIndex >= 0 &&
            existingAttempt.currentQuestionIndex < questions.length
          ) {
            setCurrentIndex(existingAttempt.currentQuestionIndex);
          }

          const deadline = new Date(existingAttempt.endTime).getTime();
          deadlineRef.current = deadline;
          const remaining = Math.max(0, Math.floor((deadline - now) / 1000));
          setSecondsRemaining(remaining);
          startTimeRef.current = new Date(existingAttempt.startTime).getTime();

          // Claim device lock if released or unassigned
          if (!existingAttempt.activeDeviceSessionId) {
            void updateExamAttemptProgress(
              attemptId,
              existingAttempt.savedAnswers || {},
              existingAttempt.flaggedQuestions || {},
              {
                savedTheoryAnswers: existingAttempt.savedTheoryAnswers || {},
                activeDeviceSessionId: deviceSessionId,
                deviceLockLabel
              }
            );
          }
        } else {
          const durationMs = (exam.durationMinutes || 15) * 60 * 1000;
          const startIso = new Date(now).toISOString();
          const endIso = new Date(now + durationMs).toISOString();
          deadlineRef.current = now + durationMs;

          const newAttempt: ExamAttempt = {
            id: attemptId,
            examId: exam.id,
            examTitle: exam.title,
            subjectName: exam.subjectName,
            classGrade: exam.classGrade,
            studentId: student.id,
            studentAdmissionNumber: student.admissionNumber,
            studentName: student.fullName,
            startTime: startIso,
            endTime: endIso,
            status: 'in_progress',
            savedAnswers: {},
            savedTheoryAnswers: {},
            tabSwitchCount: 0,
            currentQuestionIndex: 0,
            answeredCount: 0,
            totalQuestions: questions.length,
            activeDeviceSessionId: deviceSessionId,
            deviceLockLabel,
            lastHeartbeatAt: startIso
          };

          await createExamAttempt(newAttempt);
          setAnswers({});
          setTheoryAnswers({});
          theoryAnswersRef.current = {};
          setFlagged({});
          setTabSwitchCount(0);
          tabSwitchCountRef.current = 0;
          setSecondsRemaining((exam.durationMinutes || 15) * 60);
          startTimeRef.current = now;
        }
      } catch (err) {
        console.warn('Attempt initialization fallback:', err);
      }
    };

    initOrRestoreAttempt();

    const handleOnlineStatus = () => setIsOnline(navigator.onLine);
    window.addEventListener('online', handleOnlineStatus);
    window.addEventListener('offline', handleOnlineStatus);

    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);

    const handleTimerRestarted = (e: any) => {
      const detail = e?.detail;
      if (!detail || (detail.studentId === student.id && detail.examId === exam.id)) {
        const now = Date.now();
        startTimeRef.current = now;
        deadlineRef.current = now + (exam.durationMinutes || 15) * 60 * 1000;
        setAnswers({});
        setFlagged({});
        setTabSwitchCount(0);
        tabSwitchCountRef.current = 0;
        setSecondsRemaining((exam.durationMinutes || 15) * 60);
        hasSubmittedRef.current = false;
        setIsSubmitting(false);
        setAntiCheatWarning(null);
      }
    };
    window.addEventListener('prime_cbt_timer_restarted', handleTimerRestarted);

    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel('prime_cbt_sync_channel');
      bc.onmessage = (event) => {
        if (event.data?.type === 'TIMER_RESTARTED') {
          if (event.data.studentId === student.id && event.data.examId === exam.id) {
            handleTimerRestarted({ detail: event.data });
          }
        } else if (event.data?.type === 'TIMER_EXTENDED' && event.data.attemptId === attemptId && event.data.endTime) {
          const newDeadline = new Date(event.data.endTime).getTime();
          if (!isNaN(newDeadline) && newDeadline > deadlineRef.current) {
            deadlineRef.current = newDeadline;
            setSecondsRemaining(Math.max(1, Math.floor((newDeadline - Date.now()) / 1000)));
            setProctorBanner(event.data.lastWarning || 'Exam timer extended by invigilator.');
          }
        } else if (event.data?.type === 'FORCE_SUBMIT_ATTEMPT' && event.data.attemptId === attemptId) {
          setProctorBanner(event.data.reason || 'Examination ended by invigilator.');
          handleFinalSubmit(true);
        }
      };
    } catch (e) {}

    return () => {
      window.removeEventListener('online', handleOnlineStatus);
      window.removeEventListener('offline', handleOnlineStatus);
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      window.removeEventListener('prime_cbt_timer_restarted', handleTimerRestarted);
      if (bc) {
        try { bc.close(); } catch (e) {}
      }
    };
  }, [attemptId, exam, student, questions.length]);

  // Final submission handler
  const handleFinalSubmit = useCallback(async (isAutoSubmit = false) => {
    if (hasSubmittedRef.current) return;
    hasSubmittedRef.current = true;
    setIsSubmitting(true);

    const elapsedSeconds = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000));
    const latestAnswers = answersRef.current;
    const latestTheoryAnswers = theoryAnswersRef.current;

    let objectiveScore = 0;
    let objectiveMax = 0;
    let theoryMax = 0;
    let hasTheory = false;

    const detailedResults: QuestionResultDetail[] = questions.map(q => {
      if (q.questionType === 'theory') {
        hasTheory = true;
        const qMax = Math.max(1, Number(q.maxMarks) || 10);
        theoryMax += qMax;
        const typedAns = (latestTheoryAnswers[q.id] || '').trim();
        return {
          questionId: q.id,
          questionNumber: q.questionNumber,
          questionType: 'theory',
          questionText: q.text,
          optionA: '',
          optionB: '',
          optionC: '',
          optionD: '',
          theoryAnswer: typedAns,
          maxMarks: qMax,
          awardedMarks: 0,
          markingScheme: q.markingScheme || '',
          isCorrect: false,
          topic: q.topic || 'General Concepts',
          explanation: q.explanation
        };
      }

      objectiveMax += 1;
      const studentAns = latestAnswers[q.id];
      const isCorrect = studentAns === q.correctOption;
      if (isCorrect) objectiveScore += 1;

      return {
        questionId: q.id,
        questionNumber: q.questionNumber,
        questionType: 'mcq',
        questionText: q.text,
        optionA: q.optionA,
        optionB: q.optionB,
        optionC: q.optionC,
        optionD: q.optionD,
        studentAnswer: studentAns,
        correctAnswer: q.correctOption,
        isCorrect,
        topic: q.topic || 'General Concepts',
        explanation: q.explanation
      };
    });

    const totalMarksDenom = Math.max(1, objectiveMax + theoryMax);
    const currentScore = objectiveScore;
    const percentage = Math.round((currentScore / totalMarksDenom) * 100);

    // Generate topic diagnostics and revision recommendations (focus on MCQ items if auto-graded)
    const { topicAnalysis, recommendations } = generateTopicRevisionInsights(
      detailedResults.filter(d => d.questionType !== 'theory')
    );

    const submissionData: Submission = {
      attemptId,
      examId: exam.id,
      examTitle: exam.title,
      subject: exam.subjectName,
      classGrade: exam.classGrade,
      academicSession: exam.academicSession,
      term: exam.term,
      targetCaComponent: resolveExamTargetComponent(exam),
      studentId: student.id,
      studentName: student.fullName,
      admissionNumber: student.admissionNumber,
      score: currentScore,
      totalQuestions: totalMarksDenom,
      percentage,
      timeSpentSeconds: elapsedSeconds,
      answers: latestAnswers,
      theoryAnswers: latestTheoryAnswers,
      gradingStatus: hasTheory ? 'pending_theory' : 'auto_graded',
      objectiveScore,
      objectiveMax,
      theoryScore: 0,
      theoryMax,
      submittedAt: new Date().toISOString(),
      detailedResults,
      topicAnalysis,
      aiRevisionRecommendations: recommendations
    };

    try {
      let docId: string;
      try {
        docId = await saveSubmission(submissionData);
      } catch (firstErr) {
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          throw firstErr;
        }
        await new Promise(resolve => setTimeout(resolve, 600));
        docId = await saveSubmission(submissionData);
      }
      submissionData.id = docId;
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current);
      }
      await Promise.all([
        markExamAttemptSubmitted(attemptId).catch(() => {}),
        syncCbtSubmissionToReportSheet(submissionData, exam).catch(err => {
          console.warn('Report sheet auto-fill notice:', err);
        })
      ]);
      localStorage.removeItem(`prime_cbt_attempt_${attemptId}`);
    } catch (err: any) {
      console.warn('Submission persistence notice:', err);
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      if (!isAutoSubmit && isOnline) {
        hasSubmittedRef.current = false;
        setIsSubmitting(false);
        setProctorBanner(
          err?.message ||
            'Unable to save exam submission to server database. Please check your connection and click Submit again.'
        );
        return;
      }
      if (timerIntervalRef.current) {
        clearInterval(timerIntervalRef.current);
      }
    }

    onCompleteExam(submissionData);
  }, [questions, exam, student, attemptId, onCompleteExam]);

  // Live Firestore attempt listener (receives invigilator +5m timer extensions or force-submit across devices)
  useEffect(() => {
    return subscribeSingleExamAttempt(attemptId, (data) => {
      if (!data) return;
      if (data.endTime) {
        const remoteDeadline = new Date(data.endTime).getTime();
        if (!isNaN(remoteDeadline) && remoteDeadline > deadlineRef.current + 3000) {
          deadlineRef.current = remoteDeadline;
          setSecondsRemaining(Math.max(1, Math.floor((remoteDeadline - Date.now()) / 1000)));
          setProctorBanner(data.lastWarning || 'Invigilator extended your exam timer.');
        }
      }
      if (data.status === 'submitted' && !hasSubmittedRef.current && !isSubmitting) {
        setProctorBanner(data.lastWarning || 'Examination force-submitted by Invigilator.');
        handleFinalSubmit(true);
      }
    });
  }, [attemptId, handleFinalSubmit, isSubmitting]);

  // Live 60s change-aware heartbeat for Live Exam Hall Monitor (skips write if state unchanged)
  useEffect(() => {
    const hb = window.setInterval(() => {
      if (hasSubmittedRef.current) return;
      const digest = JSON.stringify({
        a: answersRef.current,
        t: theoryAnswersRef.current,
        f: flaggedRef.current,
        i: currentIndexRef.current,
        s: tabSwitchCountRef.current
      });
      if (digest === lastSyncedDigestRef.current) return;
      lastSyncedDigestRef.current = digest;

      const answeredTotal = questions.filter(
        q => Boolean(answersRef.current[q.id]) || Boolean(theoryAnswersRef.current[q.id]?.trim())
      ).length;
      updateExamAttemptProgress(attemptId, answersRef.current, flaggedRef.current, {
        savedTheoryAnswers: theoryAnswersRef.current,
        tabSwitchCount: tabSwitchCountRef.current,
        currentQuestionIndex: currentIndexRef.current,
        answeredCount: answeredTotal,
        totalQuestions: questions.length,
        examTitle: exam.title,
        subjectName: exam.subjectName,
        classGrade: exam.classGrade,
        activeDeviceSessionId: deviceSessionId,
        deviceLockLabel
      });
    }, 60000);
    return () => clearInterval(hb);
  }, [attemptId, deviceLockLabel, deviceSessionId, exam.classGrade, exam.subjectName, exam.title, questions]);

  // Anti-malpractice tab-switch / focus-loss / clipboard / DevTools monitor
  useEffect(() => {
    if (!exam.enableAntiCheat) return;
    const maxSwitches = Math.max(1, exam.maxTabSwitches || 3);

    const recordViolation = (reasonLabel: string) => {
      if (hasSubmittedRef.current || isSubmitting) return;
      const now = Date.now();
      if (now - lastViolationAtRef.current < 1200) return;
      lastViolationAtRef.current = now;

      const nextCount = tabSwitchCountRef.current + 1;
      tabSwitchCountRef.current = nextCount;
      setTabSwitchCount(nextCount);

      const warningMsg = `${reasonLabel} detected (${nextCount}/${maxSwitches} allowed). Leaving the examination window or using restricted actions repeatedly will auto-submit your paper.`;
      updateExamAttemptProgress(attemptId, answersRef.current, flaggedRef.current, {
        tabSwitchCount: nextCount,
        currentQuestionIndex: currentIndexRef.current,
        answeredCount: Object.keys(answersRef.current).length,
        totalQuestions: questions.length,
        lastWarning: `${reasonLabel} (${nextCount}/${maxSwitches})`,
        examTitle: exam.title,
        subjectName: exam.subjectName,
        classGrade: exam.classGrade
      });

      void recordSecurityAuditLog({
        actorId: student.id,
        actorName: student.fullName,
        actorRole: 'student',
        action: nextCount >= maxSwitches ? 'Exam Auto-Submitted (Proctor Limit)' : 'CBT Proctoring Violation',
        category: 'exam_security',
        severity: nextCount >= maxSwitches ? 'critical' : 'warning',
        targetLabel: `${exam.title} (${exam.classGrade})`,
        details: `${reasonLabel} recorded (${nextCount}/${maxSwitches}) for ${student.admissionNumber}.`
      });

      if (nextCount >= maxSwitches) {
        setAntiCheatWarning(`Maximum proctoring violation limit (${maxSwitches}) reached. Your paper is being submitted automatically.`);
        handleFinalSubmit(true);
      } else {
        setAntiCheatWarning(warningMsg);
      }
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        recordViolation('Tab switch / minimized window');
      }
    };
    const handleWindowBlur = () => {
      if (document.activeElement?.tagName !== 'IFRAME') {
        recordViolation('Window focus lost');
      }
    };
    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      recordViolation('Right-click context menu blocked');
    };
    const handleClipboard = (e: ClipboardEvent) => {
      e.preventDefault();
      recordViolation(`Clipboard ${e.type} attempt blocked`);
    };
    const handleRestrictedKeys = (e: KeyboardEvent) => {
      const k = e.key.toUpperCase();
      const ctrlOrMeta = e.ctrlKey || e.metaKey;
      const isDevTools =
        k === 'F12' ||
        (ctrlOrMeta && e.shiftKey && ['I', 'J', 'C'].includes(k)) ||
        (ctrlOrMeta && ['U', 'S', 'P', 'C', 'V', 'X'].includes(k)) ||
        k === 'PRINTSCREEN';
      if (isDevTools) {
        e.preventDefault();
        e.stopPropagation();
        recordViolation(`Restricted shortcut (${k}) blocked`);
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('contextmenu', handleContextMenu);
    document.addEventListener('copy', handleClipboard);
    document.addEventListener('cut', handleClipboard);
    document.addEventListener('paste', handleClipboard);
    window.addEventListener('keydown', handleRestrictedKeys, true);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('contextmenu', handleContextMenu);
      document.removeEventListener('copy', handleClipboard);
      document.removeEventListener('cut', handleClipboard);
      document.removeEventListener('paste', handleClipboard);
      window.removeEventListener('keydown', handleRestrictedKeys, true);
    };
  }, [attemptId, exam.classGrade, exam.enableAntiCheat, exam.maxTabSwitches, exam.subjectName, exam.title, handleFinalSubmit, isSubmitting, questions.length, student.admissionNumber, student.fullName, student.id]);

  // Countdown timer effect
  useEffect(() => {
    timerIntervalRef.current = window.setInterval(() => {
      setSecondsRemaining(prev => {
        if (prev <= 1) {
          if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
          handleFinalSubmit(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => {
      if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    };
  }, [handleFinalSubmit]);

  // Keyboard navigation shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName.toLowerCase();
      if (['input', 'textarea'].includes(tag)) return;

      const key = e.key.toUpperCase();
      const currentQ = questions[currentIndex];

      if (['A', 'B', 'C', 'D'].includes(key) && currentQ && currentQ.questionType !== 'theory') {
        handleSelectOption(currentQ.id, key as 'A' | 'B' | 'C' | 'D');
      } else if ((key === 'P' || key === 'ARROWLEFT') && currentIndex > 0) {
        setCurrentIndex(prev => prev - 1);
      } else if ((key === 'N' || key === 'ARROWRIGHT') && currentIndex < questions.length - 1) {
        setCurrentIndex(prev => prev + 1);
      } else if (key === 'R' && currentQ) {
        toggleFlag(currentQ.id);
      } else if (key === 'S' && !showConfirmModal) {
        setShowConfirmModal(true);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [currentIndex, questions, answers, theoryAnswers, flagged, showConfirmModal]);

  const buildProgressMeta = (nextTheory = theoryAnswersRef.current) => {
    const answeredTotal = questions.filter(
      q => Boolean(answersRef.current[q.id]) || Boolean(nextTheory[q.id]?.trim())
    ).length;
    return {
      savedTheoryAnswers: nextTheory,
      tabSwitchCount: tabSwitchCountRef.current,
      currentQuestionIndex: currentIndexRef.current,
      answeredCount: answeredTotal,
      totalQuestions: questions.length,
      examTitle: exam.title,
      subjectName: exam.subjectName,
      classGrade: exam.classGrade,
      activeDeviceSessionId: deviceSessionId,
      deviceLockLabel
    };
  };

  const handleSelectOption = (qId: string, opt: 'A' | 'B' | 'C' | 'D') => {
    const nextAnswers = { ...answersRef.current, [qId]: opt };
    answersRef.current = nextAnswers;
    setAnswers(nextAnswers);
    updateExamAttemptProgress(attemptId, nextAnswers, flaggedRef.current, buildProgressMeta());
  };

  const handleTheoryAnswerChange = (qId: string, text: string) => {
    const nextTheory = { ...theoryAnswersRef.current, [qId]: text };
    theoryAnswersRef.current = nextTheory;
    setTheoryAnswers(nextTheory);
    updateExamAttemptProgress(attemptId, answersRef.current, flaggedRef.current, buildProgressMeta(nextTheory));
  };

  const handleClearAnswer = (qId: string) => {
    const nextAnswers = { ...answersRef.current };
    delete nextAnswers[qId];
    answersRef.current = nextAnswers;
    setAnswers(nextAnswers);
    const nextTheory = { ...theoryAnswersRef.current };
    delete nextTheory[qId];
    theoryAnswersRef.current = nextTheory;
    setTheoryAnswers(nextTheory);
    updateExamAttemptProgress(attemptId, nextAnswers, flaggedRef.current, buildProgressMeta(nextTheory));
  };

  const toggleFlag = (qId: string) => {
    const nextFlagged = { ...flaggedRef.current, [qId]: !flaggedRef.current[qId] };
    flaggedRef.current = nextFlagged;
    setFlagged(nextFlagged);
    updateExamAttemptProgress(attemptId, answersRef.current, nextFlagged, buildProgressMeta());
  };

  const handleEnterFullscreen = async () => {
    try {
      if (document.fullscreenEnabled === false || !document.documentElement.requestFullscreen) {
        setFullscreenBlockedByHost(true);
        return;
      }
      await document.documentElement.requestFullscreen();
    } catch {
      setFullscreenBlockedByHost(true);
    }
  };

  const currentQ = questions[currentIndex] || questions[0];
  const qId = currentQ?.id || `q-${currentIndex}`;

  // Timer format
  const mins = Math.floor(secondsRemaining / 60);
  const secs = secondsRemaining % 60;
  const timeFormatted = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  const isUrgent = secondsRemaining < 180;
  const isCritical = secondsRemaining < 60;

  const answeredCount = questions.filter(
    q => Boolean(answers[q.id]) || Boolean(theoryAnswers[q.id]?.trim())
  ).length;
  const unansweredCount = questions.length - answeredCount;
  const flaggedCount = Object.values(flagged).filter(Boolean).length;
  const isCurrentTheory = currentQ?.questionType === 'theory';
  const currentTheoryText = theoryAnswers[qId] || '';
  const currentTheoryWords = currentTheoryText.trim() ? currentTheoryText.trim().split(/\s+/).length : 0;

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col font-sans select-none">
      {/* Top Examination Banner */}
      <div className="bg-slate-900 text-white border-b-2 border-slate-800 px-4 sm:px-6 py-3 sticky top-0 z-30 shadow-md">
        <div className="max-w-7xl mx-auto flex flex-col md:flex-row items-center justify-between gap-3">
          {/* Candidate Profile Details */}
          <div className="flex items-center gap-3 w-full md:w-auto">
            <div className="w-10 h-10 rounded-lg bg-blue-700 border border-blue-600 flex items-center justify-center font-bold text-sm text-white shrink-0">
              {student.firstName.charAt(0)}{student.surname.charAt(0)}
            </div>
            <div>
              <div className="text-sm font-bold text-white flex items-center gap-2">
                <span>{student.fullName}</span>
                <span className="text-[11px] font-mono text-slate-400">({student.admissionNumber})</span>
              </div>
              <div className="text-xs text-slate-300 flex items-center gap-2 mt-0.5">
                <span className="font-semibold text-amber-300">{exam.subjectName}</span>
                <span>·</span>
                <span>Class: {exam.classGrade}</span>
                <span>·</span>
                <span>{exam.academicSession}</span>
              </div>
            </div>
          </div>

          {/* Center: Countdown Timer */}
          <div className="flex items-center gap-4">
            <div
              className={`flex items-center gap-2 px-4 py-1.5 rounded-lg border font-mono font-bold text-lg tracking-wider ${
                isCritical
                  ? 'bg-rose-950 text-rose-200 border-rose-500 animate-pulse'
                  : isUrgent
                  ? 'bg-amber-950 text-amber-200 border-amber-500'
                  : 'bg-slate-950 text-white border-slate-700'
              }`}
            >
              <Clock className="w-4 h-4 text-amber-400" />
              <span>{timeFormatted}</span>
            </div>

            {/* Network Indicator */}
            <div className="hidden sm:flex items-center gap-1.5 text-xs text-slate-400" title={isOnline ? 'Connected' : 'Offline - local answers cached'}>
              {isOnline ? (
                <Wifi className="w-4 h-4 text-emerald-400" />
              ) : (
                <WifiOff className="w-4 h-4 text-amber-400" />
              )}
            </div>

            {/* Font Zoom */}
            <div className="hidden sm:flex items-center bg-slate-950 border border-slate-800 rounded-lg p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setFontSize('normal')}
                className={`px-2 py-1 rounded ${fontSize === 'normal' ? 'bg-blue-700 text-white font-bold' : 'text-slate-400'}`}
              >
                A
              </button>
              <button
                type="button"
                onClick={() => setFontSize('large')}
                className={`px-2 py-1 rounded ${fontSize === 'large' ? 'bg-blue-700 text-white font-bold' : 'text-slate-400'}`}
              >
                A+
              </button>
            </div>

            {exam.enableAntiCheat && (
              <div
                className={`hidden md:flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-bold ${
                  tabSwitchCount > 0
                    ? 'bg-rose-950 text-rose-200 border-rose-500'
                    : 'bg-slate-800 text-emerald-300 border-slate-700'
                }`}
                title="Anti-malpractice proctoring active"
              >
                <ShieldAlert className="w-3.5 h-3.5" />
                <span>Proctored ({tabSwitchCount}/{Math.max(1, exam.maxTabSwitches || 3)})</span>
              </div>
            )}

            {exam.requireFullscreen && !isFullscreen && (
              <button
                type="button"
                onClick={handleEnterFullscreen}
                className="hidden sm:flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-bold border border-slate-700 cursor-pointer"
                title="Switch to Fullscreen Exam Mode"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span>Fullscreen</span>
              </button>
            )}

            {/* Submit Button */}
            <button
              type="button"
              onClick={() => setShowConfirmModal(true)}
              className="px-4 py-1.5 text-xs font-bold bg-amber-500 hover:bg-amber-400 text-slate-950 rounded-lg shadow-sm transition-colors flex items-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              <span>Submit (S)</span>
            </button>
          </div>
        </div>
      </div>

      {proctorBanner && (
        <div className="bg-blue-900 text-white px-4 py-2 text-xs font-bold text-center flex items-center justify-center gap-3">
          <span>{proctorBanner}</span>
          <button
            type="button"
            onClick={() => setProctorBanner(null)}
            className="text-blue-200 hover:text-white underline cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Main CBT Question Area */}
      <div className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 lg:p-8 flex flex-col lg:flex-row gap-6">
        {/* Left: Active Question (8 cols) */}
        <div className="flex-1 flex flex-col bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
          {/* Question Subheader */}
          <div className="bg-slate-50 border-b border-slate-200 px-6 py-3.5 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <span className="text-xs font-bold text-blue-900 bg-blue-100/70 border border-blue-200 px-2.5 py-1 rounded">
                QUESTION {currentIndex + 1} OF {questions.length}
              </span>
              {currentQ?.topic && (
                <span className="text-xs text-slate-500 font-medium hidden sm:inline">
                  Topic: <strong>{currentQ.topic}</strong>
                </span>
              )}
              {flagged[qId] && (
                <span className="text-xs font-semibold text-amber-700 bg-amber-100 border border-amber-300 px-2.5 py-1 rounded flex items-center gap-1">
                  <Flag className="w-3 h-3 fill-amber-500 text-amber-600" />
                  <span>Flagged</span>
                </span>
              )}
            </div>

            <div className="text-xs text-slate-500">
              {isCurrentTheory ? (
                currentTheoryText.trim() ? (
                  <span className="font-semibold text-indigo-700 flex items-center gap-1">
                    <FileText className="w-3.5 h-3.5" />
                    Essay Saved ({currentTheoryWords} words)
                  </span>
                ) : (
                  <span className="text-slate-400">Essay Unanswered · {currentQ?.maxMarks || 10} Marks</span>
                )
              ) : answers[qId] ? (
                <span className="font-semibold text-emerald-700 flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  Choice: Option {answers[qId]}
                </span>
              ) : (
                <span className="text-slate-400">Unanswered</span>
              )}
            </div>
          </div>

          {/* Question Body */}
          <div className="p-6 sm:p-8 flex-1">
            {isCurrentTheory && (
              <div className="mb-3 inline-flex items-center gap-2 px-3 py-1 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-900 text-[11px] font-bold">
                <FileText className="w-3.5 h-3.5 text-indigo-700" />
                <span>Theory / Essay Written Question · Max {currentQ?.maxMarks || 10} Marks</span>
              </div>
            )}
            <div className={`text-slate-900 font-medium leading-relaxed mb-6 ${fontSize === 'large' ? 'text-lg' : 'text-base'}`}>
              {currentQ ? <FormattedAcademicText text={currentQ.text} /> : 'Loading question...'}
            </div>

            {currentQ?.imageUrl && (
              <div className="mb-6">
                <div className="inline-block relative group rounded-xl border border-slate-200 bg-slate-50 p-2">
                  <img
                    src={currentQ.imageUrl}
                    alt={`Question ${currentIndex + 1} diagram`}
                    onClick={() => setZoomedImageUrl(currentQ.imageUrl || null)}
                    className="max-h-64 rounded-lg object-contain bg-white cursor-zoom-in"
                  />
                  <button
                    type="button"
                    onClick={() => setZoomedImageUrl(currentQ.imageUrl || null)}
                    className="mt-2 inline-flex items-center gap-1 text-[11px] font-bold text-blue-900 hover:underline cursor-pointer"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                    <span>Click diagram to enlarge</span>
                  </button>
                </div>
              </div>
            )}

            {/* Answer Surface: Essay Textarea OR MCQ Options A - D */}
            {isCurrentTheory ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <label className="font-bold text-slate-700">
                    Type Your Written Answer Below
                  </label>
                  <span className="font-mono text-[11px] text-slate-500">
                    {currentTheoryWords} words · {currentTheoryText.length} chars
                  </span>
                </div>
                <textarea
                  rows={9}
                  value={currentTheoryText}
                  onChange={(e) => handleTheoryAnswerChange(qId, e.target.value)}
                  placeholder="Write a clear, structured essay or calculation steps here..."
                  className={`w-full p-4 rounded-xl border-2 border-slate-300 focus:border-indigo-700 focus:outline-none bg-slate-50/40 text-slate-900 leading-relaxed select-text ${
                    fontSize === 'large' ? 'text-base' : 'text-sm'
                  }`}
                />
                <p className="text-[11px] text-slate-500">
                  Theory answers are marked by your subject teacher after submission and combined automatically with objective questions.
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {(['A', 'B', 'C', 'D'] as const).map((opt) => {
                  const optKey = `option${opt}` as keyof Question;
                  const optImgKey = `option${opt}Image` as keyof Question;
                  const text = currentQ ? (currentQ[optKey] as string) : '';
                  const optImage = currentQ ? (currentQ[optImgKey] as string | undefined) : undefined;
                  const isSelected = answers[qId] === opt;

                  return (
                    <button
                      key={opt}
                      type="button"
                      onClick={() => handleSelectOption(qId, opt)}
                      className={`w-full text-left p-4 rounded-xl border-2 transition-all flex items-start gap-4 group ${
                        isSelected
                          ? 'border-blue-900 bg-blue-50/70 shadow-sm'
                          : 'border-slate-200 bg-white hover:border-blue-400 hover:bg-slate-50/50'
                      }`}
                    >
                      <div
                        className={`w-8 h-8 rounded-full border-2 flex items-center justify-center font-bold text-sm shrink-0 transition-colors ${
                          isSelected
                            ? 'border-blue-900 bg-blue-900 text-white'
                            : 'border-slate-300 bg-slate-50 text-slate-700 group-hover:border-blue-500 group-hover:text-blue-900'
                        }`}
                      >
                        {opt}
                      </div>
                      <div className={`pt-1 text-slate-800 space-y-2 ${fontSize === 'large' ? 'text-base' : 'text-sm'} ${isSelected ? 'font-bold text-blue-950' : ''}`}>
                        <div>
                          <FormattedAcademicText text={text} />
                        </div>
                        {optImage && (
                          <img
                            src={optImage}
                            alt={`Option ${opt} diagram`}
                            className="max-h-28 rounded-lg border border-slate-200 object-contain bg-white"
                          />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Navigation Controls Bar */}
          <div className="bg-slate-50 border-t border-slate-200 px-6 py-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setCurrentIndex(prev => Math.max(0, prev - 1))}
                disabled={currentIndex === 0}
                className="px-4 py-2 text-xs font-semibold bg-white border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed text-slate-700 flex items-center gap-1.5 transition-colors shadow-sm"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Previous (P)</span>
              </button>

              <button
                type="button"
                onClick={() => setCurrentIndex(prev => Math.min(questions.length - 1, prev + 1))}
                disabled={currentIndex === questions.length - 1}
                className="px-4 py-2 text-xs font-semibold bg-white border border-slate-300 rounded-lg hover:bg-slate-100 disabled:opacity-40 disabled:cursor-not-allowed text-slate-700 flex items-center gap-1.5 transition-colors shadow-sm"
              >
                <span>Next (N)</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              {(answers[qId] || theoryAnswers[qId]?.trim()) && (
                <button
                  type="button"
                  onClick={() => handleClearAnswer(qId)}
                  className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-rose-700 hover:bg-rose-50 border border-slate-300 rounded-lg transition-colors flex items-center gap-1.5"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>{isCurrentTheory ? 'Clear Answer' : 'Clear Choice'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => toggleFlag(qId)}
                className={`px-3 py-2 text-xs font-semibold border rounded-lg transition-colors flex items-center gap-1.5 ${
                  flagged[qId]
                    ? 'bg-amber-100 text-amber-900 border-amber-300'
                    : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                }`}
              >
                <Flag className={`w-3.5 h-3.5 ${flagged[qId] ? 'fill-amber-500 text-amber-700' : 'text-slate-500'}`} />
                <span>{flagged[qId] ? 'Unflag (R)' : 'Flag Review (R)'}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Right: Question Navigation Matrix (4 cols) */}
        <div className="lg:w-80 flex flex-col gap-4">
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5">
            <h3 className="text-xs font-bold text-slate-900 uppercase tracking-wider mb-3">
              Question Navigator
            </h3>

            <div className="grid grid-cols-5 gap-2 mb-4">
              {questions.map((q, idx) => {
                const isAnswered = Boolean(answers[q.id]) || Boolean(theoryAnswers[q.id]?.trim());
                const isCurrent = idx === currentIndex;
                const isFlagged = Boolean(flagged[q.id]);

                let style = 'bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200';
                if (isCurrent) {
                  style = 'ring-2 ring-blue-900 ring-offset-2 ' + (isAnswered ? 'bg-blue-900 text-white font-bold' : 'bg-blue-100 text-blue-900 font-bold');
                } else if (isAnswered) {
                  style = 'bg-blue-900 text-white font-semibold';
                }

                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setCurrentIndex(idx)}
                    className={`relative h-10 rounded-lg text-xs font-mono border flex items-center justify-center transition-all ${style}`}
                  >
                    <span>{idx + 1}</span>
                    {isFlagged && (
                      <span className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-amber-400 rounded-full border border-white flex items-center justify-center">
                        <Flag className="w-2 h-2 fill-slate-900 text-slate-900" />
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {/* Legend */}
            <div className="border-t border-slate-100 pt-3 space-y-2 text-xs">
              <div className="flex items-center justify-between text-slate-600">
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded bg-blue-900 border border-blue-950"></div>
                  <span>Answered</span>
                </div>
                <span className="font-mono font-bold text-blue-900">{answeredCount}</span>
              </div>

              <div className="flex items-center justify-between text-slate-600">
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded bg-slate-100 border border-slate-300"></div>
                  <span>Unanswered</span>
                </div>
                <span className="font-mono font-bold text-slate-600">{unansweredCount}</span>
              </div>

              <div className="flex items-center justify-between text-slate-600">
                <div className="flex items-center gap-2">
                  <div className="w-3.5 h-3.5 rounded bg-amber-400 border border-amber-500"></div>
                  <span>Flagged for Review</span>
                </div>
                <span className="font-mono font-bold text-amber-700">{flaggedCount}</span>
              </div>
            </div>
          </div>

          {/* Persistent Save Indicator */}
          <div className="bg-white rounded-2xl shadow-sm border border-slate-200 p-5 text-xs text-slate-600">
            <div className="flex items-center gap-2 font-bold text-slate-900 mb-1">
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
              <span>Continuous Progress Protection</span>
            </div>
            <p className="text-[11px] text-slate-500">
              Every choice is automatically saved. If your device restarts or network flickers, re-opening will restore your paper seamlessly.
            </p>
          </div>

          <button
            type="button"
            onClick={() => setShowConfirmModal(true)}
            className="w-full py-3.5 px-4 bg-emerald-700 hover:bg-emerald-600 text-white font-bold text-xs rounded-xl shadow-sm transition-colors flex items-center justify-center gap-2"
          >
            <Send className="w-4 h-4" />
            <span>Conclude & Submit Paper</span>
          </button>
        </div>
      </div>

      {/* Confirmation Modal */}
      {showConfirmModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-sm">
                <AlertTriangle className="w-4 h-4 text-amber-400" />
                <span>Submit Examination</span>
              </div>
              <button
                type="button"
                onClick={() => setShowConfirmModal(false)}
                className="text-slate-400 hover:text-white"
              >
                ✕
              </button>
            </div>

            <div className="p-6">
              <p className="text-xs text-slate-700 mb-4">
                Are you ready to conclude and submit your <strong>{exam.title}</strong> paper?
              </p>

              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 mb-4 space-y-2 text-xs">
                <div className="flex justify-between py-1 border-b border-slate-200">
                  <span className="text-slate-600">Total Questions:</span>
                  <span className="font-bold text-slate-900">{questions.length}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-200">
                  <span className="text-slate-600">Answered:</span>
                  <span className="font-bold text-emerald-700">{answeredCount}</span>
                </div>
                <div className="flex justify-between py-1 border-b border-slate-200">
                  <span className="text-slate-600">Unanswered:</span>
                  <span className={`font-bold ${unansweredCount > 0 ? 'text-rose-600' : 'text-slate-900'}`}>
                    {unansweredCount}
                  </span>
                </div>
                <div className="flex justify-between py-1">
                  <span className="text-slate-600">Remaining Time:</span>
                  <span className="font-bold text-blue-900 font-mono">{timeFormatted}</span>
                </div>
              </div>

              {unansweredCount > 0 && (
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg text-[11px] text-amber-800 mb-6 flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <span>
                    You have <strong>{unansweredCount}</strong> unanswered questions. Once submitted, answers cannot be edited.
                  </span>
                </div>
              )}

              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowConfirmModal(false)}
                  className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  Return to Questions
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => {
                    setShowConfirmModal(false);
                    handleFinalSubmit(false);
                  }}
                  className="px-5 py-2 text-xs font-bold text-white bg-blue-900 hover:bg-blue-800 rounded-lg shadow-sm transition-colors flex items-center gap-1.5"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  <span>{isSubmitting ? 'Evaluating...' : 'Confirm Submission'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Required Fullscreen Enforcement Gate (falls back cleanly if embedded browser restricts fullscreen) */}
      {exam.requireFullscreen && !isFullscreen && !fullscreenBlockedByHost && !antiCheatWarning && !isSubmitting && (
        <div className="fixed inset-0 z-55 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border-2 border-blue-900 overflow-hidden text-center">
            <div className="bg-slate-900 text-white px-6 py-5 flex flex-col items-center gap-2 border-b-2 border-amber-400">
              <Maximize2 className="w-8 h-8 text-amber-300" />
              <h3 className="font-black text-base uppercase tracking-wide">Secure Fullscreen Required</h3>
            </div>
            <div className="p-6 space-y-4">
              <p className="text-xs text-slate-700 leading-relaxed">
                This examination (<strong>{exam.title}</strong>) requires fullscreen kiosk mode. Click below to lock your screen and continue answering questions.
              </p>
              <button
                type="button"
                onClick={handleEnterFullscreen}
                className="w-full py-3 px-4 bg-blue-900 hover:bg-blue-950 text-white font-bold text-xs rounded-xl shadow-md cursor-pointer"
              >
                Enter Secure Fullscreen Exam Mode
              </button>
              <button
                type="button"
                onClick={() => setFullscreenBlockedByHost(true)}
                className="text-[11px] font-semibold text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                Continue if browser blocks fullscreen
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Anti-Malpractice Tab-Switch Warning Modal */}
      {antiCheatWarning && (
        <div className="fixed inset-0 z-60 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border-2 border-rose-500 overflow-hidden">
            <div className="bg-rose-700 text-white px-5 py-4 flex items-center gap-2.5">
              <ShieldAlert className="w-5 h-5 text-amber-300 shrink-0" />
              <h3 className="font-bold text-sm">Examination Integrity Warning</h3>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-800 font-medium leading-relaxed">{antiCheatWarning}</p>
              <div className="flex justify-end gap-2">
                {exam.requireFullscreen && !isFullscreen && (
                  <button
                    type="button"
                    onClick={() => {
                      handleEnterFullscreen();
                      setAntiCheatWarning(null);
                    }}
                    className="px-4 py-2 text-xs font-bold bg-blue-900 text-white rounded-xl cursor-pointer"
                  >
                    Re-enter Fullscreen & Continue
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAntiCheatWarning(null)}
                  className="px-4 py-2 text-xs font-bold bg-slate-900 hover:bg-slate-800 text-white rounded-xl cursor-pointer"
                >
                  Acknowledge & Return
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Diagram Lightbox Zoom Modal */}
      {zoomedImageUrl && (
        <div
          className="fixed inset-0 z-60 bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setZoomedImageUrl(null)}
        >
          <div
            className="relative bg-white rounded-2xl p-3 max-w-4xl max-h-[90vh] overflow-auto shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setZoomedImageUrl(null)}
              className="absolute top-3 right-3 p-1.5 rounded-full bg-slate-900 text-white hover:bg-slate-700 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
            <img
              src={zoomedImageUrl}
              alt="Enlarged question diagram"
              className="max-w-full max-h-[82vh] object-contain mx-auto rounded-lg"
            />
          </div>
        </div>
      )}
    </div>
  );
};
