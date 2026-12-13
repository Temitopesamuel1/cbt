import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { InstitutionalHeader } from './components/common/InstitutionalHeader';
import { LandingGateway } from './components/common/LandingGateway';
import { TeacherLogin } from './components/teacher/TeacherLogin';
import { TeacherPortal } from './components/teacher/TeacherPortal';
import { StudentLogin } from './components/student/StudentLogin';
import { StudentDashboardView } from './components/student/StudentDashboardView';
import { StudentExamScreen } from './components/student/StudentExamScreen';
import { StudentResultView } from './components/student/StudentResultView';
import { StudentHistoryView } from './components/student/StudentHistoryView';
import { StudentProfileView } from './components/student/StudentProfileView';
import { AdminLogin } from './components/admin/AdminLogin';
import { AdminPortal } from './components/admin/AdminPortal';
import { ParentLogin } from './components/parent/ParentLogin';
import { ParentPortal } from './components/parent/ParentPortal';
import { CampusChatModal } from './components/common/CampusChatModal';
import {
  ChatNotificationOverlay,
  IncomingChatToast,
  isChannelRelevantForUser,
  formatChatNotificationPreview,
  playWhatsAppNotificationSound
} from './components/common/ChatNotificationOverlay';
import { ErrorBoundary } from './components/common/ErrorBoundary';
import { ResultVerificationPage } from './components/common/ResultVerificationPage';
import { Lock, AlertTriangle, X, MessageSquare, Bell, ShieldCheck, Fingerprint, LogOut, KeyRound } from 'lucide-react';
import { soundscape, triggerCelebrationConfetti, triggerClickCelebration } from './services/soundscape';
import {
  showDeviceNotification,
  requestDeviceNotificationPermission,
  getNotificationPermissionState,
  DeviceNotificationPermission
} from './utils/notifications';
import {
  getStoredDevicePasskey,
  verifyDevicePasskey
} from './utils/security';
import { getExamDeviceSessionId } from './utils/examDeviceLock';
import { captureSeaCampaignAttribution, syncRouteSeoMetadata } from './utils/seo';
import { Examination, Question, Student, Submission, SchoolSettings, StaffMember, ChatMessage, checkExamTimeWindow } from './types/cbt';
import { DEFAULT_SCHOOL_SETTINGS } from './data/initialSchoolData';
import {
  testConnection,
  fetchQuestions,
  fetchSchoolSettings,
  subscribeSchoolSettings,
  ensureInitialSchoolData,
  subscribeAdmins,
  subscribeSingleStaffMember,
  subscribeSingleStudent,
  subscribeAllChatMessages,
  verifyAdminLogin,
  authenticateStaffWithCredentials,
  signInAdminWithGoogle,
  signInTeacherWithGoogle,
  authenticateByVerifiedPasskey,
  getExamAttempt,
  FIRESTORE_UPGRADE_URL,
  isFirestoreQuotaExhausted,
  clearCloudSqlPortalSession,
  logoutPortalAuth,
  syncDeviceSnapshotToCloudSql,
  flushDirtyPortalEntitiesToFirestore,
  hasPendingDualSyncOutbox
} from './services/firebase';

const SESSION_ISSUED_KEY = 'hwhs_session_issued_at';
const IDLE_LOCK_TIMEOUT_MS = 15 * 60 * 1000; // 15 minutes inactivity auto-lock for Admin & Faculty
const SHOW_PARENT_PORTAL = false;

const QuotaWarningBanner: React.FC = () => {
  const [upgradeUrl, setUpgradeUrl] = useState<string | null>(() =>
    isFirestoreQuotaExhausted() ? FIRESTORE_UPGRADE_URL : null
  );
  const [permissionError, setPermissionError] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    if (isFirestoreQuotaExhausted()) {
      setUpgradeUrl(FIRESTORE_UPGRADE_URL);
    }
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ upgradeUrl?: string }>).detail;
      setUpgradeUrl(detail?.upgradeUrl || FIRESTORE_UPGRADE_URL);
      setDismissed(false);
    };
    const permHandler = (ev: Event) => {
      const detail = (ev as CustomEvent<{ message?: string }>).detail;
      setPermissionError(
        detail?.message ||
          'Firestore rejected a write with PERMISSION_DENIED. Publish the updated firestore.rules in Firebase Console under the project owner account.'
      );
      setDismissed(false);
    };
    window.addEventListener('firestoreQuotaExceeded', handler);
    window.addEventListener('firestorePermissionDenied', permHandler);
    return () => {
      window.removeEventListener('firestoreQuotaExceeded', handler);
      window.removeEventListener('firestorePermissionDenied', permHandler);
    };
  }, []);

  if ((!upgradeUrl && !permissionError) || dismissed) return null;

  return (
    <div className="max-w-5xl mx-auto px-4 pt-3 no-print space-y-2">
      {permissionError && (
        <div className="bg-rose-50 border border-rose-300 text-rose-950 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-xs">
          <div className="flex items-start sm:items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5 sm:mt-0" />
            <span>
              <strong>Cloud Database Write Blocked:</strong> {permissionError}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setPermissionError(null)}
            className="p-1 text-rose-700 hover:text-rose-950 rounded cursor-pointer self-end sm:self-center"
            aria-label="Dismiss permission notice"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {upgradeUrl && (
        <div className="bg-amber-50 border border-amber-300 text-amber-950 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-xs">
          <div className="flex items-start sm:items-center gap-2.5">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5 sm:mt-0" />
            <span>
              <strong>Firestore daily free quota reached.</strong> Your school's free Cloud SQL PostgreSQL database and unlimited device storage remain active—teachers can keep saving scores, broadsheets, and result slips seamlessly.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
            <a
              href={upgradeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-bold transition-colors"
            >
              Upgrade Database
            </a>
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className="p-1 text-amber-700 hover:text-amber-950 rounded cursor-pointer"
              aria-label="Dismiss database notice"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default function App() {
  // Current route state
  const [currentRoute, setCurrentRoute] = useState<string>(() => {
    const path = window.location.pathname;
    return path && path.length > 1 ? path : '/';
  });

  // Authentication states
  const [teacherStaff, setTeacherStaff] = useState<StaffMember | null>(() => {
    try {
      const stored = sessionStorage.getItem('prime_edutech_active_teacher');
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  });

  const [adminEmail, setAdminEmail] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem('prime_edutech_active_admin') || null;
    } catch {
      return null;
    }
  });

  const [studentSession, setStudentSession] = useState<Student | null>(() => {
    try {
      const stored = sessionStorage.getItem('prime_edutech_active_student');
      return stored ? JSON.parse(stored) : null;
    } catch {
      return null;
    }
  });

  const [parentSession, setParentSession] = useState<{ wards: Student[]; activeWardId: string } | null>(() => {
    try {
      const stored = sessionStorage.getItem('hwhs_active_parent');
      if (!stored) return null;
      const parsed = JSON.parse(stored) as { wards: Student[]; activeWardId: string };
      return parsed && Array.isArray(parsed.wards) && parsed.wards.length > 0 ? parsed : null;
    } catch {
      return null;
    }
  });

  // Active examination state
  const [activeExam, setActiveExam] = useState<Examination | null>(null);
  const [activeQuestions, setActiveQuestions] = useState<Question[]>([]);
  const [activeSubmission, setActiveSubmission] = useState<Submission | null>(null);
  const [studentDashboardTab, setStudentDashboardTab] = useState<'examinations' | 'broadsheet' | 'transcript' | 'schedule' | 'fees' | 'practice' | 'ai-advisor' | 'profile'>('examinations');

  // School settings
  const [schoolSettings, setSchoolSettings] = useState<SchoolSettings>(DEFAULT_SCHOOL_SETTINGS);
  const [examEntryNotice, setExamEntryNotice] = useState<string | null>(null);
  const [sessionIssuedAt, setSessionIssuedAt] = useState<string>(() => {
    try {
      const existing = sessionStorage.getItem(SESSION_ISSUED_KEY);
      if (existing) return existing;
      const now = new Date().toISOString();
      sessionStorage.setItem(SESSION_ISSUED_KEY, now);
      return now;
    } catch {
      return new Date().toISOString();
    }
  });
  const [isSessionLocked, setIsSessionLocked] = useState<boolean>(false);
  const [lockUnlockPassword, setLockUnlockPassword] = useState<string>('');
  const [lockUnlockError, setLockUnlockError] = useState<string | null>(null);
  const [lockUnlockBusy, setLockUnlockBusy] = useState<boolean>(false);
  const [pendingHallPinExam, setPendingHallPinExam] = useState<Examination | null>(null);
  const [hallPinInput, setHallPinInput] = useState<string>('');
  const [hallPinError, setHallPinError] = useState<string | null>(null);

  // Global Campus Chat Hub & WhatsApp Notification state
  const [isChatModalOpen, setIsChatModalOpen] = useState(false);
  const [chatTargetChannelId, setChatTargetChannelId] = useState<string | null>(null);
  const [activeOpenChannelId, setActiveOpenChannelId] = useState<string | null>(null);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [chatToasts, setChatToasts] = useState<IncomingChatToast[]>([]);
  const [mutedChannels, setMutedChannels] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem('prime_cbt_muted_chat_channels');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  });
  const [chatSoundEnabled, setChatSoundEnabled] = useState<boolean>(() => {
    try {
      return localStorage.getItem('prime_cbt_chat_sound') !== 'false';
    } catch {
      return true;
    }
  });

  const seenChatMsgIdsRef = React.useRef<Set<string>>(new Set());
  const chatInitializedRef = React.useRef<boolean>(false);
  const lastAnnouncementRef = React.useRef<string | null>(null);
  const [notifPermission, setNotifPermission] = useState<DeviceNotificationPermission>(() =>
    getNotificationPermissionState()
  );
  const [notifBannerDismissed, setNotifBannerDismissed] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem('hwhs_notif_banner_dismissed') === '1';
    } catch {
      return false;
    }
  });

  const chatCurrentUser = React.useMemo(() => {
    if (adminEmail) {
      return {
        id: adminEmail,
        name: adminEmail.toLowerCase() === 'fathertemitope@gmail.com' ? 'Chief Super Admin' : 'Administrator',
        role: (adminEmail.toLowerCase() === 'fathertemitope@gmail.com' ? 'super_admin' : 'admin') as 'super_admin' | 'admin',
      };
    }
    if (teacherStaff) {
      return {
        id: teacherStaff.uniqueId || teacherStaff.id,
        name: teacherStaff.fullName,
        role: 'teacher' as const,
      };
    }
    if (studentSession) {
      return {
        id: studentSession.id,
        name: studentSession.fullName,
        role: 'student' as const,
        classGrade: studentSession.classGrade,
      };
    }
    return null;
  }, [adminEmail, teacherStaff?.id, teacherStaff?.uniqueId, teacherStaff?.fullName, studentSession?.id, studentSession?.fullName, studentSession?.classGrade]);

  const openChatToChannel = React.useCallback((channelId?: string | null) => {
    if (channelId) {
      setChatTargetChannelId(channelId);
      setChatToasts(prev => prev.filter(t => t.message.channelId !== channelId));
    }
    setIsChatModalOpen(true);
  }, []);

  const handleToggleMuteChannel = React.useCallback((channelId: string) => {
    setMutedChannels(prev => {
      const next = prev.includes(channelId)
        ? prev.filter(c => c !== channelId)
        : [...prev, channelId];
      try {
        localStorage.setItem('prime_cbt_muted_chat_channels', JSON.stringify(next));
      } catch {}
      return next;
    });
  }, []);

  const handleToggleChatSound = React.useCallback(() => {
    setChatSoundEnabled(prev => {
      const next = !prev;
      try {
        localStorage.setItem('prime_cbt_chat_sound', String(next));
      } catch {}
      return next;
    });
  }, []);

  // Sync route with browser history, start automatic campus soundtrack, SEO/SEA attribution, & keep school settings live
  useEffect(() => {
    soundscape.initAutoMusic();
    captureSeaCampaignAttribution();
    void testConnection().finally(() => {
      void ensureInitialSchoolData();
    });
    const unsubSettings = subscribeSchoolSettings((liveSettings) => {
      const nextBanner = (liveSettings.announcementBanner || '').trim();
      if (
        lastAnnouncementRef.current !== null &&
        nextBanner &&
        nextBanner !== lastAnnouncementRef.current
      ) {
        showDeviceNotification({
          title: `${liveSettings.schoolName || "Honey's World High School"} · Notice`,
          body: nextBanner,
          tag: 'hwhs-announcement'
        });
      }
      lastAnnouncementRef.current = nextBanner;
      setSchoolSettings(liveSettings);
      soundscape.applySchoolMusicConfig(liveSettings);
    });

    // Deep-link from phone notification tap (?openChat=<channelId>) or ServiceWorker postMessage
    try {
      const params = new URLSearchParams(window.location.search);
      const openChatParam = params.get('openChat');
      if (openChatParam) {
        setChatTargetChannelId(openChatParam);
        setIsChatModalOpen(true);
      }
    } catch {}

    const handleSwMessage = (event: MessageEvent) => {
      if (event.data?.type === 'OPEN_CHAT_CHANNEL' && event.data.channelId) {
        openChatToChannel(event.data.channelId);
      }
    };
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', handleSwMessage);
    }

    const handlePopState = () => {
      const path = window.location.pathname;
      setCurrentRoute(path && path.length > 1 ? path : '/');
    };

    const handleGlobalClick = (e: MouseEvent) => {
      triggerClickCelebration(e.clientX, e.clientY);
    };

    window.addEventListener('click', handleGlobalClick, { capture: true, passive: true });
    window.addEventListener('popstate', handlePopState);
    return () => {
      unsubSettings();
      window.removeEventListener('click', handleGlobalClick, { capture: true });
      window.removeEventListener('popstate', handlePopState);
      if ('serviceWorker' in navigator) {
        navigator.serviceWorker.removeEventListener('message', handleSwMessage);
      }
    };
  }, [openChatToChannel]);

  // Dynamically sync browser tab favicon, route SEO/OG metadata, and title
  useEffect(() => {
    const logoHref = (schoolSettings.schoolLogo || '').trim() || '/school-logo.png';
    try {
      const favIcons = document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]');
      favIcons.forEach(link => {
        if (link.href !== logoHref) {
          link.href = logoHref;
        }
      });
      if (logoHref.startsWith('data:image/png')) {
        const touchIcons = document.querySelectorAll<HTMLLinkElement>('link[rel="apple-touch-icon"]');
        touchIcons.forEach(link => {
          link.href = logoHref;
        });
      }
    } catch {}
    syncRouteSeoMetadata(currentRoute, schoolSettings.schoolName);
  }, [schoolSettings.schoolLogo, schoolSettings.schoolName, currentRoute]);

  // Global WhatsApp-style background message listener, delivery receipt, unread badge & popup banners
  useEffect(() => {
    if (!chatCurrentUser) {
      setUnreadChatCount(0);
      setChatToasts([]);
      chatInitializedRef.current = false;
      seenChatMsgIdsRef.current.clear();
      return;
    }

    chatInitializedRef.current = false;
    seenChatMsgIdsRef.current.clear();

    const computeUnreadAndNotify = (msgs: ChatMessage[]) => {
      let lastReadMap: Record<string, number> = {};
      try {
        const raw = localStorage.getItem(`prime_cbt_chat_lastread_${chatCurrentUser.id}`);
        if (raw) lastReadMap = JSON.parse(raw);
      } catch {}

      let unreadTotal = 0;
      const newPopups: ChatMessage[] = [];
      const nowMs = Date.now();

      msgs.forEach(msg => {
        if (!isChannelRelevantForUser(msg, chatCurrentUser)) return;

        const msgTs = new Date(msg.timestamp).getTime() || 0;
        const lastRead = lastReadMap[msg.channelId] || 0;
        const isCurrentViewing = isChatModalOpen && activeOpenChannelId === msg.channelId;
        const alreadyRead = (msg.readBy || []).includes(chatCurrentUser.id);

        if (!isCurrentViewing && !alreadyRead && msgTs > lastRead) {
          unreadTotal += 1;
        }

        if (!seenChatMsgIdsRef.current.has(msg.id)) {
          seenChatMsgIdsRef.current.add(msg.id);
          const isRecent = nowMs - msgTs < 60_000;
          if (chatInitializedRef.current && isRecent && !isCurrentViewing) {
            newPopups.push(msg);
          }
        }
      });

      chatInitializedRef.current = true;
      setUnreadChatCount(unreadTotal);

      if (newPopups.length > 0) {
        const unmutedPopups = newPopups.filter(m => !mutedChannels.includes(m.channelId));
        if (unmutedPopups.length > 0) {
          if (chatSoundEnabled) {
            playWhatsAppNotificationSound();
          }

          setChatToasts(prev => {
            const incomingToasts: IncomingChatToast[] = unmutedPopups.map(m => ({
              id: `toast-${m.id}`,
              message: m,
              channelTitle: m.channelName || m.channelId.replace(/^class-/, '').toUpperCase(),
              preview: formatChatNotificationPreview(m),
              receivedAt: Date.now()
            }));
            const merged = [...incomingToasts, ...prev];
            return merged.slice(0, 4);
          });

          unmutedPopups.forEach(m => {
            const toastId = `toast-${m.id}`;
            window.setTimeout(() => {
              setChatToasts(prev => prev.filter(t => t.id !== toastId));
            }, 6500);

            if (getNotificationPermissionState() === 'granted') {
              showDeviceNotification({
                title: `${m.senderName}${m.channelName ? ` · ${m.channelName}` : ''}`,
                body: formatChatNotificationPreview(m),
                tag: m.channelId,
                channelId: m.channelId,
                onClick: () => openChatToChannel(m.channelId)
              });
            }
          });
        }
      }
    };

    const unsub = subscribeAllChatMessages(computeUnreadAndNotify);
    return () => unsub();
  }, [chatCurrentUser, isChatModalOpen, activeOpenChannelId, mutedChannels, chatSoundEnabled, openChatToChannel]);

  // Keep active administrator session synchronized & enforce remote revocation or suspension
  useEffect(() => {
    if (!adminEmail) return;
    void syncDeviceSnapshotToCloudSql('admin');
    if (hasPendingDualSyncOutbox()) {
      void flushDirtyPortalEntitiesToFirestore().catch(() => {});
    }
    const issuedMs = new Date(sessionIssuedAt).getTime() || 0;
    const unsub = subscribeAdmins((liveAdmins) => {
      const matched = liveAdmins.find(a => a.email.toLowerCase() === adminEmail.toLowerCase());
      if (!matched) return;
      const revokedMs = matched.sessionRevokedBefore
        ? new Date(matched.sessionRevokedBefore).getTime() || 0
        : 0;
      if (matched.status === 'suspended' || (revokedMs > 0 && revokedMs > issuedMs)) {
        if (matched.status !== 'suspended' && Date.now() - issuedMs < 5000) {
          const bumped = new Date(revokedMs + 1000).toISOString();
          setSessionIssuedAt(bumped);
          try { sessionStorage.setItem(SESSION_ISSUED_KEY, bumped); } catch {}
          return;
        }
        void logoutPortalAuth();
        setAdminEmail(null);
        setIsSessionLocked(false);
        try {
          sessionStorage.removeItem('prime_edutech_active_admin');
        } catch {}
        setExamEntryNotice(
          matched.status === 'suspended'
            ? 'Your administrator account was suspended. Contact the Chief Super Admin.'
            : 'Your administrator session was signed out remotely for security. Please log in again.'
        );
      }
    });
    return () => unsub();
  }, [adminEmail, sessionIssuedAt]);

  // Keep active teacher session synchronized in real time via single-document listener (+ remote revocation check)
  useEffect(() => {
    if (!teacherStaff?.id) return;
    void syncDeviceSnapshotToCloudSql('teacher');
    if (hasPendingDualSyncOutbox()) {
      void flushDirtyPortalEntitiesToFirestore().catch(() => {});
    }
    const issuedMs = new Date(sessionIssuedAt).getTime() || 0;
    const unsub = subscribeSingleStaffMember(teacherStaff.id, (matched) => {
      if (matched) {
        const revokedMs = matched.sessionRevokedBefore
          ? new Date(matched.sessionRevokedBefore).getTime() || 0
          : 0;
        if (matched.status !== 'active' || (revokedMs > 0 && revokedMs > issuedMs)) {
          if (matched.status === 'active' && Date.now() - issuedMs < 5000) {
            const bumped = new Date(revokedMs + 1000).toISOString();
            setSessionIssuedAt(bumped);
            try { sessionStorage.setItem(SESSION_ISSUED_KEY, bumped); } catch {}
            return;
          }
          void logoutPortalAuth();
          setTeacherStaff(null);
          setIsSessionLocked(false);
          try {
            sessionStorage.removeItem('prime_edutech_active_teacher');
          } catch {}
          setExamEntryNotice(
            matched.status !== 'active'
              ? 'Your faculty access was suspended by Administration.'
              : 'Your faculty session was revoked remotely. Please sign in again.'
          );
          return;
        }
        setTeacherStaff(prev => {
          if (!prev) return matched;
          if (
            prev.updatedAt === matched.updatedAt &&
            prev.fullName === matched.fullName &&
            prev.email === matched.email &&
            JSON.stringify(prev.assignedSubjectIds) === JSON.stringify(matched.assignedSubjectIds) &&
            JSON.stringify(prev.assignedSubjectNames) === JSON.stringify(matched.assignedSubjectNames) &&
            JSON.stringify(prev.assignedClasses) === JSON.stringify(matched.assignedClasses)
          ) {
            return prev;
          }
          try {
            sessionStorage.setItem('prime_edutech_active_teacher', JSON.stringify(matched));
          } catch {}
          return matched;
        });
      }
    });
    return () => unsub();
  }, [teacherStaff?.id, sessionIssuedAt]);

  // Keep active student session synchronized in real time via single-document listener (+ remote revocation check)
  useEffect(() => {
    if (!studentSession?.id) return;
    void syncDeviceSnapshotToCloudSql('student');
    const issuedMs = new Date(sessionIssuedAt).getTime() || 0;
    const unsub = subscribeSingleStudent(studentSession.id, (matched) => {
      if (matched) {
        const revokedMs = matched.sessionRevokedBefore
          ? new Date(matched.sessionRevokedBefore).getTime() || 0
          : 0;
        if (matched.status === 'suspended' || (revokedMs > 0 && revokedMs > issuedMs)) {
          if (matched.status !== 'suspended' && Date.now() - issuedMs < 5000) {
            const bumped = new Date(revokedMs + 1000).toISOString();
            setSessionIssuedAt(bumped);
            try { sessionStorage.setItem(SESSION_ISSUED_KEY, bumped); } catch {}
            return;
          }
          void logoutPortalAuth();
          setStudentSession(null);
          setActiveExam(null);
          setActiveSubmission(null);
          try {
            sessionStorage.removeItem('prime_edutech_active_student');
          } catch {}
          setExamEntryNotice(
            matched.status === 'suspended'
              ? 'Your student portal account has been suspended by Administration.'
              : 'Your student session was signed out remotely. Please log in again.'
          );
          return;
        }
        setStudentSession(prev => {
          if (!prev) return matched;
          if (
            prev.updatedAt === matched.updatedAt &&
            prev.fullName === matched.fullName &&
            prev.classGrade === matched.classGrade &&
            prev.status === matched.status &&
            prev.resultWithheld === matched.resultWithheld &&
            prev.withheldReason === matched.withheldReason &&
            prev.passportUrl === matched.passportUrl &&
            prev.email === matched.email &&
            JSON.stringify(prev.withheldSubjectIds) === JSON.stringify(matched.withheldSubjectIds)
          ) {
            return prev;
          }
          try {
            sessionStorage.setItem('prime_edutech_active_student', JSON.stringify(matched));
          } catch {}
          return matched;
        });
      }
    });
    return () => unsub();
  }, [studentSession?.id, sessionIssuedAt]);

  // Keep active parent session synchronized in real time via single-document listeners (+ remote revocation & suspension guard)
  useEffect(() => {
    if (!SHOW_PARENT_PORTAL || !parentSession?.activeWardId || parentSession.wards.length === 0) return;
    const issuedMs = new Date(sessionIssuedAt).getTime() || 0;
    const wardUnsubs = parentSession.wards.map(ward =>
      subscribeSingleStudent(ward.id, (liveWard) => {
        if (!liveWard) return;
        if (liveWard.id === parentSession.activeWardId) {
          const revokedMs = liveWard.sessionRevokedBefore
            ? new Date(liveWard.sessionRevokedBefore).getTime() || 0
            : 0;
          if (liveWard.status === 'suspended' || (revokedMs > 0 && revokedMs > issuedMs)) {
            setParentSession(null);
            try {
              sessionStorage.removeItem('hwhs_active_parent');
            } catch {}
            setExamEntryNotice(
              liveWard.status === 'suspended'
                ? 'Parent Portal access is unavailable because the student profile was suspended.'
                : 'Your Parent Portal session was signed out remotely. Please sign in again.'
            );
            return;
          }
        }

        setParentSession(prev => {
          if (!prev) return null;
          let changed = false;
          const nextWards = prev.wards
            .map(w => {
              if (w.id !== liveWard.id) return w;
              if (liveWard.updatedAt !== w.updatedAt || liveWard.resultWithheld !== w.resultWithheld || liveWard.status !== w.status) {
                changed = true;
                return liveWard;
              }
              return w;
            })
            .filter(w => w.status !== 'suspended');

          if (!changed && nextWards.length === prev.wards.length) return prev;
          if (nextWards.length === 0) {
            try {
              sessionStorage.removeItem('hwhs_active_parent');
            } catch {}
            return null;
          }
          const nextState = {
            wards: nextWards,
            activeWardId: nextWards.some(w => w.id === prev.activeWardId) ? prev.activeWardId : nextWards[0].id
          };
          try {
            sessionStorage.setItem('hwhs_active_parent', JSON.stringify(nextState));
          } catch {}
          return nextState;
        });
      })
    );
    return () => {
      wardUnsubs.forEach(u => u());
    };
  }, [parentSession?.activeWardId, sessionIssuedAt]);

  // Idle auto-lock timer for Admin & Teacher consoles (disabled during student CBT exams)
  useEffect(() => {
    const isAdminOrTeacherRoute =
      ((currentRoute.startsWith('/admin') && Boolean(adminEmail)) ||
        (currentRoute.startsWith('/teacher') && Boolean(teacherStaff))) &&
      !isSessionLocked;
    if (!isAdminOrTeacherRoute) return;

    let idleTimer: number | null = null;
    const resetTimer = () => {
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      idleTimer = window.setTimeout(() => {
        setLockUnlockPassword('');
        setLockUnlockError(null);
        setIsSessionLocked(true);
      }, IDLE_LOCK_TIMEOUT_MS);
    };

    resetTimer();
    const events: Array<keyof WindowEventMap> = ['mousemove', 'keydown', 'touchstart', 'scroll'];
    events.forEach(ev => window.addEventListener(ev, resetTimer, { passive: true }));
    return () => {
      if (idleTimer !== null) window.clearTimeout(idleTimer);
      events.forEach(ev => window.removeEventListener(ev, resetTimer));
    };
  }, [currentRoute, adminEmail, teacherStaff, isSessionLocked]);

  const navigate = (route: string) => {
    soundscape.playSfx('click');
    setCurrentRoute(route);
    window.history.pushState({}, '', route);
  };

  // Determine portal context from route
  const isAdminRoute = currentRoute.startsWith('/admin') || currentRoute.startsWith('/admin.honeysworld');
  const isTeacherRoute = currentRoute.startsWith('/teacher');
  const isStudentRoute = currentRoute.startsWith('/student');
  const isParentRoute = SHOW_PARENT_PORTAL && currentRoute.startsWith('/parent');
  const isExamActive = currentRoute.startsWith('/student/examination') && activeExam !== null;

  const currentPortal: 'landing' | 'teacher' | 'student' | 'parent' | 'admin' = isAdminRoute
    ? 'admin'
    : isTeacherRoute
    ? 'teacher'
    : isStudentRoute
    ? 'student'
    : isParentRoute
    ? 'parent'
    : 'landing';

  const stampSessionIssued = () => {
    const now = new Date().toISOString();
    setSessionIssuedAt(now);
    setIsSessionLocked(false);
    try {
      sessionStorage.setItem(SESSION_ISSUED_KEY, now);
    } catch {}
  };

  // Admin Handlers
  const handleAdminLoginSuccess = (email: string) => {
    stampSessionIssued();
    setExamEntryNotice(null);
    setAdminEmail(email);
    try {
      sessionStorage.setItem('prime_edutech_active_admin', email);
    } catch {}
    soundscape.playSfx('portal');
    navigate('/admin.honeysworld');
  };

  const handleAdminLogout = () => {
    void logoutPortalAuth();
    setAdminEmail(null);
    setIsSessionLocked(false);
    try {
      sessionStorage.removeItem('prime_edutech_active_admin');
    } catch {}
    navigate('/');
  };

  // Teacher Handlers
  const handleTeacherLoginSuccess = (staff: StaffMember) => {
    stampSessionIssued();
    setExamEntryNotice(null);
    setTeacherStaff(staff);
    try {
      sessionStorage.setItem('prime_edutech_active_teacher', JSON.stringify(staff));
    } catch {}
    triggerCelebrationConfetti();
    navigate('/teacher/dashboard');
  };

  const handleTeacherLogout = () => {
    void logoutPortalAuth();
    setTeacherStaff(null);
    setIsSessionLocked(false);
    try {
      sessionStorage.removeItem('prime_edutech_active_teacher');
    } catch {}
    navigate('/');
  };

  // Student Handlers
  const handleStudentLoginSuccess = (student: Student) => {
    stampSessionIssued();
    setExamEntryNotice(null);
    setActiveExam(null);
    setActiveQuestions([]);
    setActiveSubmission(null);
    setStudentDashboardTab('examinations');
    setStudentSession(student);
    try {
      sessionStorage.setItem('prime_edutech_active_student', JSON.stringify(student));
    } catch {}
    triggerCelebrationConfetti();
    navigate('/student/dashboard');
  };

  const handleStudentLogout = () => {
    void logoutPortalAuth();
    setStudentSession(null);
    setActiveExam(null);
    setActiveSubmission(null);
    try {
      sessionStorage.removeItem('prime_edutech_active_student');
    } catch {}
    navigate('/');
  };

  // Parent / Guardian Handlers
  const activeParentWard = React.useMemo(() => {
    if (!parentSession || parentSession.wards.length === 0) return null;
    return parentSession.wards.find(w => w.id === parentSession.activeWardId) || parentSession.wards[0];
  }, [parentSession]);

  const handleParentLoginSuccess = (ward: Student, wards: Student[]) => {
    stampSessionIssued();
    setExamEntryNotice(null);
    const nextState = {
      wards: wards.length > 0 ? wards : [ward],
      activeWardId: ward.id
    };
    setParentSession(nextState);
    try {
      sessionStorage.setItem('hwhs_active_parent', JSON.stringify(nextState));
    } catch {}
    soundscape.playSfx('portal');
    navigate('/parent/dashboard');
  };

  const handleParentLogout = () => {
    clearCloudSqlPortalSession();
    setParentSession(null);
    try {
      sessionStorage.removeItem('hwhs_active_parent');
    } catch {}
    navigate('/');
  };

  const launchVerifiedExam = async (exam: Examination) => {
    if (exam.enforceSingleDevice && studentSession) {
      try {
        const attempt = await getExamAttempt(`attempt_${studentSession.id}_${exam.id}`);
        const myDeviceId = getExamDeviceSessionId();
        if (
          attempt &&
          attempt.status === 'in_progress' &&
          attempt.activeDeviceSessionId &&
          attempt.activeDeviceSessionId !== myDeviceId
        ) {
          setExamEntryNotice(
            `Single-Device Lock active for "${exam.title}": This sitting is currently locked to ${attempt.deviceLockLabel || 'another device'}. Return to your original device or ask your Invigilator to click "Unlock Device" in the Live Exam Monitor.`
          );
          return;
        }
      } catch {}
    }

    setExamEntryNotice(null);
    setActiveExam(exam);
    try {
      const qs = await fetchQuestions(exam.id);
      if (qs && qs.length > 0) {
        // Enforce strict question-to-subject and examId matching:
        // Only deliver questions that were uploaded for this examination and subject
        const cleanExamSubj = exam.subjectName.trim().toLowerCase();
        const subjectQuestions = qs.filter(q => {
          if (q.examId && q.examId !== exam.id) return false;
          if (q.subject && q.subject !== 'General' && q.subject.trim().toLowerCase() !== cleanExamSubj) {
            return false;
          }
          return true;
        });

        const verifiedQuestions = subjectQuestions.length > 0 ? subjectQuestions : qs;
        let finalQuestions = verifiedQuestions;
        if (exam.shuffleQuestions) {
          finalQuestions = [...verifiedQuestions].sort(() => Math.random() - 0.5);
        }
        setActiveQuestions(finalQuestions);
      } else {
        setActiveQuestions([]);
      }
    } catch (err) {
      console.warn('Questions fetch:', err);
      setActiveQuestions([]);
    }

    navigate(`/student/examination/${exam.id}`);
  };

  const handleStartExam = async (exam: Examination) => {
    const timeCheck = checkExamTimeWindow(exam);
    if (!timeCheck.isOpen) {
      setExamEntryNotice(`Cannot enter "${exam.title}": ${timeCheck.message}`);
      return;
    }

    if (exam.requireHallPin && exam.hallAccessPin && exam.hallAccessPin.trim() !== '') {
      setHallPinInput('');
      setHallPinError(null);
      setPendingHallPinExam(exam);
      return;
    }

    await launchVerifiedExam(exam);
  };

  const handleCompleteExam = (submission: Submission) => {
    setActiveSubmission(submission);
    if ((submission.percentage || 0) >= (schoolSettings.passMarkPercentage || 50)) {
      triggerCelebrationConfetti();
    } else {
      soundscape.playSfx('portal');
    }
    navigate('/student/results');
  };

  const handleViewResultSlip = (submission: Submission) => {
    setActiveSubmission(submission);
    navigate('/student/results');
  };

  return (
    <ErrorBoundary>
      <div className="min-h-screen w-full max-w-full overflow-x-clip bg-slate-50 flex flex-col font-sans antialiased text-slate-900">
      {/* Top Institutional Header */}
      {!isExamActive && (
        <InstitutionalHeader
          currentPortal={currentPortal}
          currentRoute={currentRoute}
          onNavigate={navigate}
          userDisplayName={
            isAdminRoute
              ? adminEmail ? `${adminEmail}` : null
              : isTeacherRoute && teacherStaff
              ? `${teacherStaff.fullName} (${teacherStaff.uniqueId})`
              : isStudentRoute && studentSession
              ? studentSession.fullName
              : isParentRoute && activeParentWard
              ? activeParentWard.parentName || `Guardian · ${activeParentWard.firstName}`
              : null
          }
          onLogout={
            isAdminRoute
              ? handleAdminLogout
              : isTeacherRoute && teacherStaff
              ? handleTeacherLogout
              : isStudentRoute && studentSession
              ? handleStudentLogout
              : isParentRoute && activeParentWard
              ? handleParentLogout
              : undefined
          }
          settings={schoolSettings}
          examInProgress={false}
          onOpenChat={() => openChatToChannel(null)}
          unreadChatCount={unreadChatCount}
        />
      )}

      {/* Main View Router with Animated Portal Transitions */}
      <div className="flex-1 w-full max-w-full min-w-0">
        <AnimatePresence mode="wait">
          <motion.div
            key={`${currentPortal}-${isExamActive ? 'exam' : 'view'}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.2 }}
          >
        {examEntryNotice && (
          <div className="max-w-4xl mx-auto px-4 pt-4">
            <div className="bg-amber-50 border border-amber-300 text-amber-950 rounded-xl px-4 py-3 flex items-center justify-between gap-3 text-xs font-semibold shadow-xs">
              <div className="flex items-center gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>{examEntryNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setExamEntryNotice(null)}
                className="p-1 text-amber-700 hover:text-amber-950 rounded cursor-pointer"
                aria-label="Dismiss notice"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
        <QuotaWarningBanner />
        {/* LANDING GATEWAY (also serves hidden Parent Portal paths for now) */}
        {(currentRoute === '/' || (!SHOW_PARENT_PORTAL && currentRoute.startsWith('/parent'))) && (
          <LandingGateway onNavigate={navigate} settings={schoolSettings} />
        )}

        {/* PUBLIC QR RESULT VERIFICATION PORTAL */}
        {currentRoute.startsWith('/verify') && (
          <ResultVerificationPage
            settings={schoolSettings}
            onNavigateHome={() => navigate('/')}
          />
        )}

        {/* ADMIN PORTAL ROUTES */}
        {isAdminRoute && (
          adminEmail ? (
            <AdminPortal
              adminEmail={adminEmail}
              onLogout={handleAdminLogout}
              onGoToHome={() => navigate('/')}
            />
          ) : (
            <AdminLogin
              onLoginSuccess={handleAdminLoginSuccess}
              onNavigateHome={() => navigate('/')}
              settings={schoolSettings}
            />
          )
        )}

        {/* TEACHER PORTAL ROUTES */}
        {currentRoute === '/teacher/login' && (
          <TeacherLogin
            onLoginSuccess={handleTeacherLoginSuccess}
            onNavigateToStudent={() => navigate('/student/login')}
            settings={schoolSettings}
          />
        )}

        {isTeacherRoute && currentRoute !== '/teacher/login' && (
          teacherStaff ? (
            <TeacherPortal
              teacherEmail={teacherStaff.email}
              teacherStaff={teacherStaff}
              currentSubroute={currentRoute}
              onNavigateSubroute={navigate}
              onProfileUpdated={(updated) => {
                setTeacherStaff(updated);
                try {
                  sessionStorage.setItem('prime_edutech_active_teacher', JSON.stringify(updated));
                } catch {}
              }}
              onLogout={handleTeacherLogout}
              onGoToStudentPortal={() => navigate('/student/login')}
            />
          ) : (
            <TeacherLogin
              onLoginSuccess={handleTeacherLoginSuccess}
              onNavigateToStudent={() => navigate('/student/login')}
              settings={schoolSettings}
            />
          )
        )}

        {/* STUDENT PORTAL ROUTES */}
        {currentRoute === '/student/login' && (
          <StudentLogin
            onLoginSuccess={handleStudentLoginSuccess}
            onNavigateToTeacher={() => navigate('/teacher/login')}
            settings={schoolSettings}
          />
        )}

        {/* Protected Student Routes */}
        {isStudentRoute && currentRoute !== '/student/login' && (
          !studentSession ? (
            <StudentLogin
              onLoginSuccess={handleStudentLoginSuccess}
              onNavigateToTeacher={() => navigate('/teacher/login')}
              settings={schoolSettings}
            />
          ) : (
            <>
              {/* Student Dashboard */}
              {(currentRoute === '/student/dashboard' || currentRoute === '/student/examinations') && (
                <StudentDashboardView
                  student={studentSession}
                  initialTab={studentDashboardTab}
                  onStartExam={handleStartExam}
                  onViewResult={handleViewResultSlip}
                  onNavigateToHistory={() => navigate('/student/history')}
                  onUpdateStudent={(updated) => setStudentSession(updated)}
                />
              )}

              {/* Live Examination Screen */}
              {currentRoute.startsWith('/student/examination/') && activeExam && (
                <StudentExamScreen
                  student={studentSession}
                  exam={activeExam}
                  questions={activeQuestions}
                  onCompleteExam={handleCompleteExam}
                />
              )}

              {/* Student Result Slip */}
              {currentRoute === '/student/results' && activeSubmission && (
                <StudentResultView
                  submission={activeSubmission}
                  exam={activeExam?.id === activeSubmission.examId ? activeExam : undefined}
                  allowReview={activeExam?.resultVisibility !== 'teacher_publish'}
                  onReturnToDashboard={() => {
                    setStudentDashboardTab('examinations');
                    navigate('/student/dashboard');
                  }}
                  onOpenReportSheet={() => {
                    setStudentDashboardTab('broadsheet');
                    navigate('/student/dashboard');
                  }}
                  settings={schoolSettings}
                  student={studentSession}
                />
              )}

              {/* Student Past History */}
              {currentRoute === '/student/history' && (
                <StudentHistoryView
                  student={studentSession}
                  onViewResult={handleViewResultSlip}
                  onBackToDashboard={() => navigate('/student/dashboard')}
                />
              )}

              {/* Student Profile View */}
              {currentRoute === '/student/profile' && (
                <StudentProfileView
                  student={studentSession}
                  onBackToDashboard={() => navigate('/student/dashboard')}
                  onProfileUpdated={(updated) => setStudentSession(updated)}
                />
              )}
            </>
          )
        )}

        {/* PARENT / GUARDIAN PORTAL ROUTES (hidden while SHOW_PARENT_PORTAL is false) */}
        {SHOW_PARENT_PORTAL && currentRoute === '/parent/login' && (
          <ParentLogin
            onLoginSuccess={handleParentLoginSuccess}
            onNavigateToStudent={() => navigate('/student/login')}
            onNavigateToTeacher={() => navigate('/teacher/login')}
            settings={schoolSettings}
          />
        )}

        {SHOW_PARENT_PORTAL && isParentRoute && currentRoute !== '/parent/login' && (
          activeParentWard && parentSession ? (
            <ParentPortal
              wards={parentSession.wards}
              activeWard={activeParentWard}
              onSelectWard={(studentId) => {
                setParentSession(prev => {
                  if (!prev) return prev;
                  const next = { ...prev, activeWardId: studentId };
                  try {
                    sessionStorage.setItem('hwhs_active_parent', JSON.stringify(next));
                  } catch {}
                  return next;
                });
              }}
              onWardUpdated={(updated) => {
                setParentSession(prev => {
                  if (!prev) return prev;
                  const next = {
                    ...prev,
                    wards: prev.wards.map(w => (w.id === updated.id ? updated : w))
                  };
                  try {
                    sessionStorage.setItem('hwhs_active_parent', JSON.stringify(next));
                  } catch {}
                  return next;
                });
              }}
              settings={schoolSettings}
              onLogout={handleParentLogout}
            />
          ) : (
            <ParentLogin
              onLoginSuccess={handleParentLoginSuccess}
              onNavigateToStudent={() => navigate('/student/login')}
              onNavigateToTeacher={() => navigate('/teacher/login')}
              settings={schoolSettings}
            />
          )
        )}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Institutional School Footer */}
      {!isExamActive && (
        <footer className="bg-white border-t border-slate-200 py-6 text-xs text-slate-500 no-print">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="font-semibold text-slate-800 flex items-center gap-2">
              <span className="font-bold text-blue-950">{schoolSettings.schoolName || "HONEY'S WORLD HIGH SCHOOL"}</span>
              <span className="text-slate-400">·</span>
              <span className="text-slate-600 font-normal">{schoolSettings.address || 'Gaa Ajanaku, Ilorin, Kwara State'}</span>
            </div>
            <div className="flex items-center gap-3 text-slate-400 text-[11px] font-mono">
              <span>Session: {schoolSettings.academicSession}</span>
              <span>·</span>
              <span>{schoolSettings.currentTerm}</span>
              <span>·</span>
              <span className="flex items-center gap-1.5">
                <span>Role-Protected Evaluation</span>
                <button
                  onClick={() => navigate('/admin.honeysworld')}
                  className="text-slate-400 hover:text-amber-500 transition-colors p-1 rounded hover:bg-slate-100 cursor-pointer"
                  title="Institutional Administration Authority Gate"
                  aria-label="Institutional Admin Gate"
                >
                  <Lock className="w-3 h-3" />
                </button>
              </span>
            </div>
          </div>
        </footer>
      )}

      {/* WhatsApp-Style Floating Screen Notifications */}
      {!isExamActive && chatCurrentUser && (
        <ChatNotificationOverlay
          toasts={chatToasts}
          onOpenChannel={(cid) => openChatToChannel(cid)}
          onDismiss={(tid) => setChatToasts(prev => prev.filter(t => t.id !== tid))}
          onMuteChannel={handleToggleMuteChannel}
        />
      )}

      {/* Floating Phone Notification Permission & WhatsApp Quick-Chat Controls when Logged In */}
      {!isExamActive && chatCurrentUser && notifPermission === 'default' && !notifBannerDismissed && (
        <div className="fixed bottom-22 right-5 z-40 max-w-xs bg-slate-900 text-white border border-amber-400/50 rounded-2xl shadow-2xl p-3 flex items-center gap-2.5 text-xs no-print">
          <Bell className="w-4 h-4 text-amber-400 shrink-0" />
          <div className="flex-1 min-w-0 leading-snug">
            <span className="font-bold block">Show Alerts on Phone Screen</span>
            <span className="text-[11px] text-slate-300">Get new messages in your notification panel.</span>
          </div>
          <button
            type="button"
            onClick={async () => {
              const res = await requestDeviceNotificationPermission();
              setNotifPermission(res);
              if (res === 'granted') {
                showDeviceNotification({
                  title: "Honey's World CBT Notifications Enabled",
                  body: 'New Campus Chat messages and school notices will now appear on your screen.',
                  tag: 'hwhs-notif-ready'
                });
              }
            }}
            className="px-2.5 py-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-[11px] shrink-0 cursor-pointer"
          >
            Allow
          </button>
          <button
            type="button"
            onClick={() => {
              setNotifBannerDismissed(true);
              try {
                sessionStorage.setItem('hwhs_notif_banner_dismissed', '1');
              } catch {}
            }}
            className="p-1 text-slate-400 hover:text-white cursor-pointer"
            aria-label="Dismiss notification prompt"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {!isExamActive && !isChatModalOpen && chatCurrentUser && (
        <button
          type="button"
          onClick={() => openChatToChannel(null)}
          className="fixed bottom-5 right-5 z-40 w-14 h-14 rounded-full bg-[#25D366] hover:bg-[#1ebe5d] text-white shadow-xl border-2 border-white flex items-center justify-center transition-transform active:scale-95 cursor-pointer no-print"
          title="Open WhatsApp Campus Chat"
          aria-label="Open Campus Chat"
        >
          <MessageSquare className="w-6 h-6 text-white" />
          {unreadChatCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-[22px] h-[22px] px-1.5 rounded-full bg-rose-600 text-white text-[11px] font-black flex items-center justify-center border-2 border-white shadow-sm">
              {unreadChatCount > 99 ? '99+' : unreadChatCount}
            </span>
          )}
        </button>
      )}

      {/* Global Campus Chat Hub Modal */}
      {isChatModalOpen && chatCurrentUser && (
        <CampusChatModal
          isOpen={isChatModalOpen}
          onClose={() => {
            setIsChatModalOpen(false);
            setChatTargetChannelId(null);
          }}
          currentUser={chatCurrentUser}
          initialChannelId={chatTargetChannelId}
          onActiveChannelChange={setActiveOpenChannelId}
          mutedChannels={mutedChannels}
          onToggleMuteChannel={handleToggleMuteChannel}
          soundEnabled={chatSoundEnabled}
          onToggleSound={handleToggleChatSound}
        />
      )}

      {/* Idle Inactivity Security Lock Modal for Admin & Faculty Consoles */}
      {isSessionLocked && ((isAdminRoute && adminEmail) || (isTeacherRoute && teacherStaff)) && (
        <div className="fixed inset-0 z-70 bg-slate-950/90 backdrop-blur-md flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-900 text-white px-6 py-5 flex items-center gap-3 border-b-2 border-amber-400">
              <div className="w-10 h-10 rounded-xl bg-amber-400/20 border border-amber-400/40 flex items-center justify-center">
                <ShieldCheck className="w-5 h-5 text-amber-300" />
              </div>
              <div>
                <h3 className="font-black text-sm uppercase tracking-wide">Session Locked for Security</h3>
                <p className="text-[11px] text-slate-300">
                  {isAdminRoute ? adminEmail : teacherStaff?.fullName} · 15 min inactivity guard
                </p>
              </div>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setLockUnlockError(null);
                setLockUnlockBusy(true);
                try {
                  if (isAdminRoute && adminEmail) {
                    const res = await verifyAdminLogin(adminEmail, lockUnlockPassword);
                    if (res.success) {
                      setIsSessionLocked(false);
                      setLockUnlockPassword('');
                    } else {
                      setLockUnlockError(res.error || 'Incorrect administrator security key.');
                    }
                  } else if (isTeacherRoute && teacherStaff) {
                    const res = await authenticateStaffWithCredentials(
                      teacherStaff.uniqueId || teacherStaff.email,
                      lockUnlockPassword
                    );
                    if (res.success) {
                      setIsSessionLocked(false);
                      setLockUnlockPassword('');
                    } else {
                      setLockUnlockError(res.error || 'Incorrect faculty password.');
                    }
                  }
                } finally {
                  setLockUnlockBusy(false);
                }
              }}
              className="p-6 space-y-4"
            >
              {lockUnlockError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800">
                  {lockUnlockError}
                </div>
              )}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  Enter {isAdminRoute ? 'Admin Security Key' : 'Faculty Password'} to Unlock
                </label>
                <input
                  type="password"
                  required
                  autoFocus
                  value={lockUnlockPassword}
                  onChange={(e) => setLockUnlockPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900"
                />
              </div>

              <button
                type="submit"
                disabled={lockUnlockBusy}
                className="w-full py-2.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold rounded-xl cursor-pointer disabled:opacity-50"
              >
                {lockUnlockBusy ? 'Verifying...' : 'Unlock Console'}
              </button>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  disabled={lockUnlockBusy}
                  onClick={async () => {
                    setLockUnlockError(null);
                    setLockUnlockBusy(true);
                    try {
                      if (isAdminRoute) {
                        const res = await signInAdminWithGoogle();
                        if (res.success && res.admin?.email.toLowerCase() === adminEmail?.toLowerCase()) {
                          setIsSessionLocked(false);
                          setLockUnlockPassword('');
                        } else {
                          setLockUnlockError(res.error || 'Google account does not match active admin session.');
                        }
                      } else if (isTeacherRoute && teacherStaff) {
                        const res = await signInTeacherWithGoogle();
                        if (res.success && res.staff?.id === teacherStaff.id) {
                          setIsSessionLocked(false);
                          setLockUnlockPassword('');
                        } else {
                          setLockUnlockError(res.error || 'Google account does not match active faculty session.');
                        }
                      }
                    } finally {
                      setLockUnlockBusy(false);
                    }
                  }}
                  className="py-2 px-3 bg-white border border-slate-300 hover:bg-slate-50 text-slate-800 text-[11px] font-bold rounded-xl cursor-pointer"
                >
                  Google Verify
                </button>
                {getStoredDevicePasskey(isAdminRoute ? 'admin' : 'teacher') ? (
                  <button
                    type="button"
                    disabled={lockUnlockBusy}
                    onClick={async () => {
                      setLockUnlockError(null);
                      setLockUnlockBusy(true);
                      try {
                        const portal = isAdminRoute ? 'admin' : 'teacher';
                        const res = await verifyDevicePasskey(portal);
                        if (res.success && res.passkey) {
                          const authRes = await authenticateByVerifiedPasskey(portal, res.passkey.userId);
                          if (authRes.success) {
                            setIsSessionLocked(false);
                            setLockUnlockPassword('');
                            return;
                          }
                        }
                        setLockUnlockError(res.error || 'Biometric unlock failed.');
                      } finally {
                        setLockUnlockBusy(false);
                      }
                    }}
                    className="py-2 px-3 bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold rounded-xl inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Fingerprint className="w-3.5 h-3.5" />
                    <span>Passkey</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={isAdminRoute ? handleAdminLogout : handleTeacherLogout}
                    className="py-2 px-3 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 text-[11px] font-bold rounded-xl inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Sign Out</span>
                  </button>
                )}
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Exam Hall Invigilator PIN Verification Modal */}
      {pendingHallPinExam && (
        <div className="fixed inset-0 z-70 bg-slate-950/80 backdrop-blur-sm flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-3xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="bg-slate-900 text-white px-6 py-4 flex items-center justify-between border-b-2 border-amber-400">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-amber-400/20 border border-amber-400/40 flex items-center justify-center">
                  <KeyRound className="w-4 h-4 text-amber-300" />
                </div>
                <div>
                  <h3 className="font-black text-sm">Exam Hall PIN Required</h3>
                  <p className="text-[11px] text-slate-300 truncate max-w-[240px]">
                    {pendingHallPinExam.title}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setPendingHallPinExam(null)}
                className="text-slate-400 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const expected = (pendingHallPinExam.hallAccessPin || '').trim().toUpperCase();
                if (hallPinInput.trim().toUpperCase() !== expected) {
                  setHallPinError('Incorrect Exam Hall PIN. Please verify with your seated Hall Invigilator.');
                  return;
                }
                const targetExam = pendingHallPinExam;
                setPendingHallPinExam(null);
                setHallPinInput('');
                setHallPinError(null);
                await launchVerifiedExam(targetExam);
              }}
              className="p-6 space-y-4"
            >
              <p className="text-xs text-slate-600 leading-relaxed">
                Enter the <strong>Invigilator Hall Access PIN</strong> announced inside your examination hall to unlock this paper.
              </p>
              {hallPinError && (
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold">
                  {hallPinError}
                </div>
              )}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">Hall Access PIN</label>
                <input
                  type="text"
                  required
                  autoFocus
                  maxLength={12}
                  value={hallPinInput}
                  onChange={(e) => setHallPinInput(e.target.value.toUpperCase())}
                  placeholder="Enter Hall PIN..."
                  className="w-full px-4 py-3 text-center text-lg font-mono font-black tracking-[0.35em] bg-slate-50 border border-slate-300 rounded-xl uppercase focus:outline-none focus:ring-2 focus:ring-blue-900"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setPendingHallPinExam(null)}
                  className="px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2.5 text-xs font-bold bg-blue-900 hover:bg-blue-800 text-white rounded-xl cursor-pointer shadow-sm"
                >
                  Verify & Enter Hall
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      </div>
    </ErrorBoundary>
  );
}
