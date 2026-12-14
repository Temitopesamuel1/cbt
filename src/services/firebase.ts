import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut as fbSignOut,
  onAuthStateChanged,
  User
} from 'firebase/auth';
import {
  initializeFirestore,
  getFirestore,
  memoryLocalCache,
  writeBatch,
  Firestore,
  collection,
  doc,
  setDoc,
  getDoc,
  getDocFromCache,
  getDocs,
  getDocsFromCache,
  getDocFromServer,
  getDocsFromServer,
  query,
  where,
  limit,
  orderBy,
  startAfter,
  documentId,
  deleteDoc,
  updateDoc,
  onSnapshot,
  arrayUnion,
  arrayRemove,
  DocumentData,
  DocumentReference,
  DocumentSnapshot,
  Query,
  QuerySnapshot,
  QueryDocumentSnapshot
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  Examination,
  Question,
  Student,
  Submission,
  SchoolClass,
  Subject,
  SchoolSettings,
  ExamAttempt,
  generateStudentAccessCode,
  deriveDeterministicStudentAccessCode,
  StaffMember,
  generateStaffUniqueId,
  StudentAssessmentRecord,
  AdminUser,
  ChatMessage,
  ChatPresence,
  LessonNote,
  StudentTermReportData,
  DEFAULT_PSYCHOMOTOR,
  DEFAULT_SKILLS,
  resolveCaWeights,
  CbtExamEntry,
  CbtTargetComponent,
  resolveExamTargetComponent,
  getTargetComponentMax,
  formatOrdinalExamLabel,
  enrichSubmissionsWithOrdinals,
  buildCanonicalCaRecordId,
  hasTeacherEnteredSubjectScores,
  calculateGrade,
  SecurityAuditLog,
  ResultVerificationRecord,
  AttendanceRecord,
  ClassTimetable,
  FeeRecord,
  FeePaymentEntry
} from '../types/cbt';
import {
  hashSecret,
  verifySecret,
  isHashedSecret,
  checkLoginRateLimit,
  recordFailedLoginAttempt,
  clearLoginRateLimit,
  getDeviceSummary
} from '../utils/security';
import {
  DEFAULT_SCHOOL_CLASSES,
  DEFAULT_SUBJECTS,
  DEFAULT_SCHOOL_SETTINGS,
  DEFAULT_STUDENTS,
  DEFAULT_EXAMINATIONS,
  DEFAULT_QUESTIONS_MAP,
  DEFAULT_STAFF,
  DEFAULT_ADMINS
} from '../data/initialSchoolData';
import {
  idbGet,
  idbSet,
  safeLocalStorageSet,
  compactMessagesForLocalStorage
} from './localDb';
import {
  clearCloudSqlPortalSession,
  clearLastCloudSqlError,
  deleteCaRecordInCloudSql,
  deletePortalEntityInCloudSql,
  deleteQuestionInCloudSql,
  fetchAttemptByIdFromCloudSql,
  fetchAttemptsFromCloudSql,
  fetchCaRecordsFromCloudSql,
  fetchClassAverageSummaryFromCloudSql,
  fetchPortalEntitiesFromCloudSql,
  fetchPortalEntityByIdFromCloudSql,
  fetchPublicResultVerificationFromCloudSql,
  fetchPublicSchoolSettingsFromCloudSql,
  fetchQuestionsFromCloudSql,
  fetchTermReportsFromCloudSql,
  getLastCloudSqlError,
  getStoredPortalApiToken,
  hasCloudSqlPortalSession,
  loginPortalToCloudSql,
  saveAttemptToCloudSql,
  saveCaRecordsToCloudSql,
  savePortalEntitiesToCloudSql,
  saveQuestionsToCloudSql,
  saveTermReportsToCloudSql,
  subscribeCloudSqlPortalEvents,
  type ClassAverageSummaryPayload,
  type PortalEntityCollection
} from './cloudSqlClient';
import { computeClassAssessmentStats } from '../utils/resultCalculations';

export { clearCloudSqlPortalSession, getLastCloudSqlError };

const app = initializeApp(firebaseConfig);

const isBrowserEnv = typeof window !== 'undefined' && typeof document !== 'undefined';

let dbInstance: Firestore;
try {
  // memoryLocalCache avoids multi-tab IndexedDB lease locks;
  // experimentalForceLongPolling in browsers avoids WebChannel streaming stalls behind proxies/iframes
  // that trigger the 10-second "Could not reach Cloud Firestore backend" timeout.
  dbInstance = initializeFirestore(
    app,
    {
      ignoreUndefinedProperties: true,
      localCache: memoryLocalCache(),
      ...(isBrowserEnv
        ? {
            experimentalForceLongPolling: true,
            experimentalLongPollingOptions: { timeoutSeconds: 8 }
          }
        : {})
    },
    firebaseConfig.firestoreDatabaseId
  );
} catch {
  dbInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}
export const db = dbInstance;
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

const getFirebaseIdToken = async (): Promise<string | null> => {
  try {
    return auth.currentUser ? await auth.currentUser.getIdToken() : null;
  } catch {
    return null;
  }
};

const noFirebaseToken = async (): Promise<string | null> => null;

let lastCloudSqlSnapshotSyncAt = 0;
let inFlightCloudSqlSnapshotSync: Promise<void> | null = null;

export async function syncDeviceSnapshotToCloudSql(
  roleHint?: 'admin' | 'teacher' | 'student',
  force = false
): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  const hasSession = await hasCloudSqlPortalSession(getFirebaseIdToken).catch(() => false);
  if (!hasSession) return;

  const now = Date.now();
  if (!force && now - lastCloudSqlSnapshotSyncAt < 60_000) return;
  if (inFlightCloudSqlSnapshotSync) return inFlightCloudSqlSnapshotSync;

  inFlightCloudSqlSnapshotSync = (async () => {
    try {
      await ensureDurableCaHydrated().catch(() => {});

      if (roleHint === 'student') {
        const dirtyCa = Array.from(pendingCaRecordSaves.values()).filter(
          r => Boolean(r.isAutoSynced) && !r.manualScoreEdit
        );
        if (dirtyCa.length > 0) {
          const saved = await saveCaRecordsToCloudSql(dirtyCa, getFirebaseIdToken).catch(() => null);
          if (saved && saved.length > 0) {
            clearConfirmedDirtyCaRecords(dirtyCa);
          }
        }
        return;
      }

      // Push admin, staff, and student directories immediately first so cross-device login works within milliseconds
      const pushEntities = async (
        col: PortalEntityCollection,
        items: Array<{ id: string } & Record<string, unknown>>
      ) => {
        if (!items || items.length === 0) return;
        for (let i = 0; i < items.length; i += 200) {
          await savePortalEntitiesToCloudSql(col, items.slice(i, i + 200), getFirebaseIdToken).catch(() => false);
        }
      };

      const settingsRaw = (() => {
        try {
          const s = localStorage.getItem('prime_edutech_school_settings');
          return s ? (JSON.parse(s) as SchoolSettings) : null;
        } catch {
          return null;
        }
      })();

      const lessonNotesRaw = (() => {
        try {
          const raw = localStorage.getItem('prime_cbt_saved_lesson_notes');
          return raw ? (JSON.parse(raw) as LessonNote[]) : [];
        } catch {
          return [];
        }
      })();

      await Promise.all([
        pushEntities('admins', readLocalAdminsList() as unknown as Array<{ id: string } & Record<string, unknown>>),
        pushEntities('staff', readLocalStaffList() as unknown as Array<{ id: string } & Record<string, unknown>>),
        pushEntities('classes', readLocalClassesList() as unknown as Array<{ id: string } & Record<string, unknown>>),
        pushEntities('subjects', readLocalSubjectsList() as unknown as Array<{ id: string } & Record<string, unknown>>),
        pushEntities('students', readLocalStudentsList() as unknown as Array<{ id: string } & Record<string, unknown>>),
        pushEntities('examinations', readLocalExaminations() as unknown as Array<{ id: string } & Record<string, unknown>>),
        pushEntities('submissions', readLocalSubmissionsList().filter(s => Boolean(s.id)) as unknown as Array<{ id: string } & Record<string, unknown>>),
        pushEntities('lesson_notes', (Array.isArray(lessonNotesRaw) ? lessonNotesRaw : []).filter(n => Boolean(n?.id)) as unknown as Array<{ id: string } & Record<string, unknown>>),
        pushEntities('attendance_records', readLocalAttendanceRecords().filter(r => Boolean(r?.id)) as unknown as Array<{ id: string } & Record<string, unknown>>),
        pushEntities('class_timetables', readLocalTimetables().filter(t => Boolean(t?.id)) as unknown as Array<{ id: string } & Record<string, unknown>>),
        pushEntities('fee_records', readLocalFeeRecords().filter(f => Boolean(f?.id)) as unknown as Array<{ id: string } & Record<string, unknown>>),
        settingsRaw
          ? pushEntities('settings', [{ id: 'school', ...(settingsRaw as unknown as Record<string, unknown>) }])
          : Promise.resolve()
      ]);

      // Then push locally cached/dirty CA scores and term reports to Cloud SQL
      await ensureDurableCaHydrated().catch(() => {});

      const localCaMap = new Map<string, StudentAssessmentRecord>();
      readLocalCaRecords().forEach(r => {
        if (r?.id) localCaMap.set(r.id, r);
      });
      pendingCaRecordSaves.forEach((r, id) => {
        if (r && id) localCaMap.set(id, pickNewerRecord(localCaMap.get(id), r));
      });
      const caList = Array.from(localCaMap.values());
      for (let i = 0; i < caList.length; i += 150) {
        const chunk = caList.slice(i, i + 150);
        const saved = await saveCaRecordsToCloudSql(chunk, getFirebaseIdToken).catch(() => null);
        if (saved && saved.length > 0) {
          clearConfirmedDirtyCaRecords(chunk);
        }
      }

      const termReportMap = new Map<string, StudentTermReportData>();
      try {
        const allRaw = localStorage.getItem('prime_term_reports_all');
        const parsed = allRaw
          ? JSON.parse(allRaw)
          : await idbGet<StudentTermReportData[]>('prime_term_reports_all');
        if (Array.isArray(parsed)) {
          parsed.forEach(rep => {
            if (rep?.id) termReportMap.set(rep.id, rep);
          });
        }
      } catch {}
      pendingTermReportSaves.forEach((rep, id) => {
        if (rep && id) termReportMap.set(id, rep);
      });
      const reportList = Array.from(termReportMap.values());
      if (reportList.length > 0) {
        const ok = await saveTermReportsToCloudSql(reportList, getFirebaseIdToken).catch(() => false);
        if (ok) clearConfirmedDirtyTermReports(reportList);
      }

      lastCloudSqlSnapshotSyncAt = Date.now();
    } catch {
      // Best-effort silent background mirror
    } finally {
      inFlightCloudSqlSnapshotSync = null;
    }
  })();

  return inFlightCloudSqlSnapshotSync;
}

// =========================================================================
// Bidirectional Mirroring Helpers (Cloud SQL <-> Firestore)
// =========================================================================
const FIRESTORE_COLLECTION_BY_SQL: Record<PortalEntityCollection, string> = {
  admins: 'admins',
  staff: 'teachers',
  students: 'students',
  subjects: 'subjects',
  classes: 'classes',
  examinations: 'examinations',
  submissions: 'submissions',
  settings: 'settings',
  lesson_notes: 'lesson_notes',
  attendance_records: 'attendance_records',
  class_timetables: 'class_timetables',
  fee_records: 'fee_records',
  result_verifications: 'result_verifications',
  security_audit_logs: 'security_audit_logs',
  chat_messages: 'chat_messages',
  chat_presence: 'chat_presence'
};

const FIRESTORE_ALLOWED_KEYS: Record<string, Set<string>> = {
  admins: new Set([
    'id', 'email', 'fullName', 'role', 'passcode', 'status',
    'isMainSuperAdmin', 'phoneNumber', 'assignedPermissions',
    'sessionRevokedBefore', 'createdAt', 'lastLoginAt', 'updatedAt'
  ]),
  teachers: new Set([
    'id', 'uniqueId', 'fullName', 'email', 'assignedSubjectIds',
    'assignedSubjectNames', 'assignedClasses', 'role', 'status',
    'createdAt', 'password', 'qualification', 'courseOfStudy',
    'phoneNumber', 'avatarUrl', 'bio', 'sessionRevokedBefore', 'updatedAt'
  ]),
  classes: new Set([
    'id', 'name', 'code', 'arm', 'academicSession', 'studentCount', 'updatedAt'
  ]),
  subjects: new Set([
    'id', 'name', 'code', 'department', 'updatedAt'
  ]),
  settings: new Set([
    'schoolName', 'address', 'location', 'motto', 'phone', 'email', 'website',
    'principalName', 'examOfficerName', 'resultTitle', 'resultSubtitle', 'securityNotice',
    'academicSession', 'currentTerm', 'passMarkPercentage', 'allowImmediateResultViewing',
    'studentIdPrefix', 'announcementBanner', 'schoolLogo', 'isStudentPortalActive',
    'isTeacherPortalActive', 'caWeights', 'gradingScale', 'enableAiAdvisor',
    'enablePracticeCenter', 'enableChatHub', 'enableLessonGenerator',
    'nextTermBegins', 'nextTermFees', 'musicEnabled', 'activeMusicTrackId',
    'musicVolume', 'customMusicTracks', 'updatedAt'
  ]),
  students: new Set([
    'id', 'admissionNumber', 'firstName', 'surname', 'fullName',
    'classGrade', 'classId', 'academicSession', 'status', 'registeredAt',
    'accessCode', 'gender', 'passportUrl', 'email', 'password',
    'phoneNumber', 'dateOfBirth', 'stateOfOrigin', 'department', 'bio',
    'cgpa', 'resultWithheld', 'withheldSubjectIds', 'withheldReason',
    'parentName', 'parentPhone', 'parentEmail', 'parentPin',
    'sessionRevokedBefore', 'updatedAt'
  ]),
  examinations: new Set([
    'id', 'title', 'subjectId', 'subjectName', 'classGrade', 'academicSession',
    'term', 'examType', 'targetCaComponent', 'durationMinutes', 'totalQuestions',
    'totalMarks', 'passingScore', 'instructions', 'teacherId', 'teacherName',
    'status', 'shuffleQuestions', 'shuffleOptions', 'resultVisibility',
    'startDate', 'endDate', 'enableAntiCheat', 'maxTabSwitches',
    'requireFullscreen', 'requireHallPin', 'hallAccessPin', 'enforceSingleDevice',
    'createdAt', 'updatedAt'
  ]),
  submissions: new Set([
    'id', 'attemptId', 'examId', 'examTitle', 'subject', 'classGrade',
    'academicSession', 'term', 'studentId', 'studentName', 'admissionNumber',
    'score', 'totalQuestions', 'percentage', 'timeSpentSeconds', 'answers',
    'theoryAnswers', 'gradingStatus', 'objectiveScore', 'objectiveMax',
    'theoryScore', 'theoryMax', 'gradedBy', 'gradedAt',
    'submittedAt', 'detailedResults', 'topicAnalysis', 'aiRevisionRecommendations',
    'attemptNumber', 'sittingLabel', 'targetCaComponent'
  ]),
  lesson_notes: new Set([
    'id', 'teacherId', 'teacherName', 'subjectName', 'classGrade',
    'term', 'weekNumber', 'topic', 'subTopic', 'durationMinutes',
    'behavioralObjectives', 'instructionalMaterials', 'previousKnowledge',
    'content', 'visualsAndCharts', 'teacherActivities', 'studentActivities',
    'evaluationQuestions', 'summary', 'assignment', 'createdAt', 'updatedAt'
  ]),
  attendance_records: new Set([
    'id', 'date', 'classGrade', 'academicSession', 'term', 'markedBy', 'entries', 'updatedAt'
  ]),
  class_timetables: new Set([
    'id', 'classGrade', 'academicSession', 'term', 'slots', 'updatedBy', 'updatedAt'
  ]),
  fee_records: new Set([
    'id', 'studentId', 'studentName', 'admissionNumber', 'classGrade',
    'academicSession', 'term', 'tuitionAmount', 'otherFeesAmount',
    'discountAmount', 'totalBilled', 'amountPaid', 'balance', 'status',
    'autoWithholdIfOwing', 'paymentHistory', 'updatedBy', 'updatedAt'
  ]),
  caRecords: new Set([
    'id', 'studentId', 'studentName', 'admissionNumber', 'classGrade',
    'subjectId', 'subjectName', 'academicSession', 'term',
    'assignmentScore', 'firstCaScore', 'secondCaScore', 'projectScore',
    'testScore', 'examScore', 'totalScore', 'grade', 'remark',
    'classAverage', 'teacherSignature', 'cbtSubmissionId', 'examEntries',
    'isAutoSynced', 'explicitlySaved', 'manualScoreEdit', 'manualGradeEdit',
    'clearedComponents', 'teacherComment', 'updatedAt'
  ]),
  termReports: new Set([
    'id', 'studentId', 'studentName', 'admissionNumber', 'classGrade',
    'academicSession', 'term', 'age', 'house', 'sex', 'noInClass',
    'department', 'category', 'classAverage', 'overallPosition',
    'behaviours', 'skills', 'classTeacherRemarks', 'principalRemarks',
    'nextTermBegins', 'nextTermFees', 'principalSignature',
    'proprietressSignature', 'customLabels', 'updatedAt', 'updatedBy'
  ])
};

function isValidFirestoreDocId(id: string): boolean {
  return typeof id === 'string' && id.length >= 1 && id.length <= 180 && /^[a-zA-Z0-9_.-]+$/.test(id);
}

function getPortalSessionTokenPayload(): { role?: string; actorId?: string } | null {
  try {
    const tok = getStoredPortalApiToken();
    if (!tok) return null;
    const parts = tok.split('.');
    if (parts.length < 2) return null;
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
    const decoded = typeof atob === 'function' ? atob(pad) : '';
    if (!decoded) return null;
    const parsed = JSON.parse(decoded) as { role?: string; actorId?: string };
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function getPortalSessionRoleFromClient(): 'admin' | 'teacher' | 'student' | null {
  const payload = getPortalSessionTokenPayload();
  const r = payload?.role;
  if (r === 'admin' || r === 'teacher' || r === 'student') return r;
  return null;
}

function canCurrentSessionWriteOrgFirestore(): boolean {
  const role = getPortalSessionRoleFromClient();
  if (role === 'admin' || role === 'teacher') return true;
  if (role === 'student') return false;
  return Boolean(auth.currentUser);
}

function canCurrentSessionWriteOrgCloudSql(): boolean {
  const role = getPortalSessionRoleFromClient();
  return role === 'admin' || role === 'teacher';
}

function isClientOnline(): boolean {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

function assertSqlPrimaryWriteSuccess(
  sqlSaved: boolean,
  fsFallbackSaved: boolean,
  context: string
): void {
  if (sqlSaved) {
    clearLastCloudSqlError();
    return;
  }

  // Firestore and browser caches are compatibility/replica layers only.
  // They must never turn a failed PostgreSQL primary write into a success.
  const sqlErr = getLastCloudSqlError();
  const replicaNote = fsFallbackSaved
    ? ' A compatibility copy may exist, but it is not the authoritative school record.'
    : '';
  const networkNote = !isClientOnline()
    ? ' The device is offline; reconnect and retry.'
    : '';
  throw new Error(
    `${context} was NOT saved to the school database${sqlErr?.message ? `: ${sqlErr.message}` : '.'}${replicaNote}${networkNote}`
  );
}

function runFirestoreMirrorBackground(
  writeFn: () => Promise<unknown>,
  operationType: OperationType,
  path: string
): void {
  // Firestore is retained for Firebase Authentication and legacy recovery reads,
  // but it is not an active school-record replica until a server-side durable
  // outbox with retry and reconciliation status is deployed.
  // Do not start client-side mirror writes: they can race with PostgreSQL commits.
  void writeFn;
  void operationType;
  void path;
}

async function fetchPaginatedFirestoreDocs(
  collectionPath: string,
  pageSize = 350
): Promise<Array<Record<string, unknown>>> {
  const results: Array<Record<string, unknown>> = [];
  if (isFirestoreQuotaExhausted()) return results;
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  while (!isFirestoreQuotaExhausted()) {
    const q: Query<DocumentData> = cursor
      ? query(collection(db, collectionPath), orderBy(documentId()), startAfter(cursor), limit(pageSize))
      : query(collection(db, collectionPath), orderBy(documentId()), limit(pageSize));
    const snap = await getDocsServerWithFallback(q, 5000);
    if (snap.empty) break;
    snap.forEach(d => {
      results.push({ id: d.id, ...(d.data() as Record<string, unknown>) });
    });
    if (snap.docs.length < pageSize) break;
    cursor = snap.docs[snap.docs.length - 1];
  }
  return results;
}

if (typeof window !== 'undefined') {
  const SSE_TO_WINDOW_EVENT: Record<string, string> = {
    admins: 'adminsUpdated',
    staff: 'staffUpdated',
    students: 'studentsUpdated',
    classes: 'classesUpdated',
    subjects: 'subjectsUpdated',
    examinations: 'prime_cbt_exams_updated',
    questions: 'prime_cbt_exams_updated',
    submissions: 'submissionsUpdated',
    settings: 'schoolSettingsUpdated',
    lesson_notes: 'lessonNotesUpdated',
    attendance_records: 'attendanceUpdated',
    class_timetables: 'timetablesUpdated',
    fee_records: 'feeRecordsUpdated',
    ca_records: 'caRecordsUpdated',
    term_reports: 'termReportsUpdated',
    security_audit_logs: 'auditLogsUpdated',
    chat_messages: 'campusChatUpdated',
    attempts: 'prime_cbt_attempt_updated'
  };
  subscribeCloudSqlPortalEvents(Object.keys(SSE_TO_WINDOW_EVENT), ev => {
    if (ev.type === 'ca_records') invalidateCaQueryCache();
    if (ev.type === 'submissions') invalidateSubmissionsCache();
    if (ev.type === 'questions') invalidateQuestionsCache(ev.scopeId);
    if (ev.type === 'settings') schoolSettingsFetchedAt = 0;
    const winEv = SSE_TO_WINDOW_EVENT[ev.type];
    if (winEv) {
      window.dispatchEvent(new CustomEvent(winEv, { detail: { fromSse: true, scopeId: ev.scopeId } }));
    }
    if (ev.type === 'submissions') {
      window.dispatchEvent(new CustomEvent('prime_cbt_exams_updated', { detail: { type: 'SUBMISSIONS_UPDATED', fromSse: true } }));
    }
  });
}

function getEntityTimestampMs(item: Record<string, unknown> | null | undefined): number {
  if (!item) return 0;
  const raw =
    item.updatedAt ||
    item.gradedAt ||
    item.submittedAt ||
    item.createdAt ||
    item.registeredAt ||
    item.lastLoginAt ||
    item.issuedAt;
  if (typeof raw !== 'string' || !raw) return 0;
  const ms = new Date(raw).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

function toFirestoreSafeEntityPayload(
  fsCol: string,
  raw: Record<string, unknown>,
  options: { omitEmptySecrets?: boolean } = {}
): Record<string, unknown> {
  const allowed = FIRESTORE_ALLOWED_KEYS[fsCol];
  const filtered: Record<string, unknown> = {};
  if (allowed) {
    Object.keys(raw).forEach(k => {
      if (allowed.has(k) && raw[k] !== undefined) {
        filtered[k] = raw[k];
      }
    });
  } else {
    Object.assign(filtered, raw);
  }
  if (fsCol === 'settings') {
    delete filtered.id;
  }
  if (options.omitEmptySecrets !== false) {
    (['passcode', 'password', 'parentPin'] as const).forEach(secretKey => {
      if (secretKey in filtered) {
        const val = filtered[secretKey];
        if (typeof val !== 'string' || val.trim() === '') {
          delete filtered[secretKey];
        }
      }
    });
  }
  if (fsCol === 'examinations') {
    if (typeof filtered.durationMinutes !== 'number' || filtered.durationMinutes < 1) {
      filtered.durationMinutes = 30;
    }
    if (typeof filtered.totalQuestions !== 'number' || filtered.totalQuestions < 0) {
      filtered.totalQuestions = 0;
    }
  }
  return sanitizeFirestoreData(filtered);
}

const mirrorDiffLastRunAt = new Map<string, number>();
const mirrorDiffInFlight = new Set<string>();

function isValidForFirestoreRules(fsCol: string, payload: Record<string, unknown>): boolean {
  switch (fsCol) {
    case 'admins':
      return Boolean(
        typeof payload.email === 'string' && payload.email.length >= 3 &&
        typeof payload.fullName === 'string' && payload.fullName.length >= 1 &&
        typeof payload.role === 'string' && ['super_admin', 'admin', 'vice_principal', 'examination_officer'].includes(payload.role) &&
        typeof payload.status === 'string' && ['active', 'suspended'].includes(payload.status)
      );
    case 'teachers':
      return Boolean(
        typeof payload.uniqueId === 'string' && payload.uniqueId.length >= 2 &&
        typeof payload.fullName === 'string' && payload.fullName.length >= 1 &&
        typeof payload.email === 'string' &&
        typeof payload.status === 'string' && ['active', 'suspended'].includes(payload.status)
      );
    case 'students':
      return Boolean(
        typeof payload.admissionNumber === 'string' && payload.admissionNumber.length >= 1 &&
        typeof payload.firstName === 'string' && payload.firstName.length >= 1 &&
        typeof payload.surname === 'string' && payload.surname.length >= 1 &&
        typeof payload.classGrade === 'string' && payload.classGrade.length >= 1 &&
        typeof payload.status === 'string' && ['active', 'suspended', 'graduated'].includes(payload.status)
      );
    case 'classes':
      return Boolean(typeof payload.name === 'string' && payload.name.length >= 1 && typeof payload.code === 'string' && payload.code.length >= 1 && typeof payload.academicSession === 'string');
    case 'subjects':
      return Boolean(typeof payload.name === 'string' && payload.name.length >= 1 && typeof payload.code === 'string' && payload.code.length >= 1 && typeof payload.department === 'string');
    case 'settings':
      return Boolean(typeof payload.schoolName === 'string' && payload.schoolName.length >= 1 && typeof payload.academicSession === 'string' && typeof payload.currentTerm === 'string');
    case 'examinations':
      return Boolean(typeof payload.title === 'string' && payload.title.length >= 1 && typeof payload.subjectName === 'string' && typeof payload.classGrade === 'string' && typeof payload.teacherId === 'string' && typeof payload.status === 'string' && ['draft', 'published', 'archived'].includes(payload.status));
    case 'submissions':
      return Boolean(typeof payload.examId === 'string' && typeof payload.studentName === 'string' && typeof payload.admissionNumber === 'string' && typeof payload.score === 'number' && typeof payload.totalQuestions === 'number' && payload.totalQuestions >= 1 && typeof payload.percentage === 'number' && typeof payload.submittedAt === 'string');
    case 'lesson_notes':
      return Boolean(typeof payload.teacherId === 'string' && typeof payload.subjectName === 'string' && typeof payload.classGrade === 'string' && typeof payload.topic === 'string');
    case 'attendance_records':
      return Boolean(typeof payload.date === 'string' && payload.date.length >= 4 && typeof payload.classGrade === 'string' && typeof payload.academicSession === 'string' && typeof payload.term === 'string' && typeof payload.markedBy === 'string' && payload.entries && typeof payload.entries === 'object');
    case 'class_timetables':
      return Boolean(typeof payload.classGrade === 'string' && typeof payload.academicSession === 'string' && typeof payload.term === 'string' && Array.isArray(payload.slots));
    case 'fee_records':
      return Boolean(typeof payload.studentId === 'string' && typeof payload.studentName === 'string' && typeof payload.admissionNumber === 'string' && typeof payload.academicSession === 'string' && typeof payload.term === 'string' && typeof payload.totalBilled === 'number' && typeof payload.amountPaid === 'number' && typeof payload.balance === 'number' && typeof payload.status === 'string' && ['paid', 'partial', 'unpaid', 'waived'].includes(payload.status));
    default:
      return true;
  }
}

async function mirrorCollectionDiffBetweenDatabases(
  col: PortalEntityCollection,
  fsItems: Array<Record<string, unknown>>,
  sqlItems: Array<Record<string, unknown>>,
  options?: {
    force?: boolean;
    localLookup?: Map<string, Record<string, unknown>>;
    deletionField?: DeletionField;
  }
): Promise<{ pushedToSql: number; pushedToFirestore: number }> {
  const result = { pushedToSql: 0, pushedToFirestore: 0 };
  // Disable legacy bidirectional reconciliation. PostgreSQL is authoritative;
  // importing client/Firestore snapshots can overwrite newer committed records.
  return result;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return result;

  const lockKey = `col:${col}`;
  if (mirrorDiffInFlight.has(lockKey)) return result;
  const now = Date.now();
  const lastAt = mirrorDiffLastRunAt.get(lockKey) || 0;
  if (!options?.force && now - lastAt < 15_000) return result;

  mirrorDiffInFlight.add(lockKey);
  mirrorDiffLastRunAt.set(lockKey, now);

  try {
    const fsCol = FIRESTORE_COLLECTION_BY_SQL[col];
    const fsById = new Map<string, Record<string, unknown>>();
    fsItems.forEach(item => {
      const id = col === 'settings' ? 'school' : String(item?.id || '').trim();
      if (id) fsById.set(id, { ...item, id });
    });

    const sqlById = new Map<string, Record<string, unknown>>();
    sqlItems.forEach(item => {
      const id = col === 'settings' ? 'school' : String(item?.id || '').trim();
      if (id) sqlById.set(id, { ...item, id });
    });

    const missingOrNewerInSql: Array<{ id: string } & Record<string, unknown>> = [];
    const missingOrNewerInFs: Array<{ id: string; data: Record<string, unknown> }> = [];

    fsById.forEach((fsItem, id) => {
      const sqlItem = sqlById.get(id);
      if (!sqlItem || getEntityTimestampMs(fsItem) > getEntityTimestampMs(sqlItem) + 500) {
        missingOrNewerInSql.push({ ...fsItem, id } as { id: string } & Record<string, unknown>);
      }
    });

    sqlById.forEach((sqlItem, id) => {
      const fsItem = fsById.get(id);
      if (!fsItem || getEntityTimestampMs(sqlItem) > getEntityTimestampMs(fsItem) + 500) {
        const mergedWithSecrets: Record<string, unknown> = { ...sqlItem };
        if (col === 'admins' || col === 'staff' || col === 'students') {
          const localMatch = options?.localLookup?.get(id);
          const fsMatch = fsItem;
          (['passcode', 'password', 'parentPin'] as const).forEach(secKey => {
            if (typeof mergedWithSecrets[secKey] !== 'string' || !String(mergedWithSecrets[secKey]).trim()) {
              const candidate =
                (typeof localMatch?.[secKey] === 'string' && String(localMatch[secKey]).trim()) ||
                (typeof fsMatch?.[secKey] === 'string' && String(fsMatch[secKey]).trim()) ||
                '';
              if (candidate) {
                mergedWithSecrets[secKey] = candidate;
              }
            }
          });
        }
        const safePayload = toFirestoreSafeEntityPayload(fsCol, mergedWithSecrets, { omitEmptySecrets: true });
        if (isValidFirestoreDocId(id) && isValidForFirestoreRules(fsCol, safePayload)) {
          missingOrNewerInFs.push({ id, data: safePayload });
        }
      }
    });

    // 1. Firestore -> Cloud SQL
    const sessionRole = getPortalSessionRoleFromClient();
    const actorId = getPortalSessionTokenPayload()?.actorId;
    const sqlPushItems =
      sessionRole === 'student'
        ? col === 'submissions' && actorId
          ? missingOrNewerInSql.filter(i => i.studentId === actorId)
          : []
        : canCurrentSessionWriteOrgCloudSql()
        ? missingOrNewerInSql
        : [];

    if (sqlPushItems.length > 0) {
      for (let i = 0; i < sqlPushItems.length; i += 150) {
        const chunk = sqlPushItems.slice(i, i + 150);
        const ok = await savePortalEntitiesToCloudSql(col, chunk, getFirebaseIdToken).catch(() => false);
        if (ok) result.pushedToSql += chunk.length;
      }
    }

    // 2. Cloud SQL -> Firestore
    if (missingOrNewerInFs.length > 0 && canCurrentSessionWriteOrgFirestore() && !isFirestoreQuotaExhausted()) {
      const committedIds: string[] = [];
      for (let i = 0; i < missingOrNewerInFs.length; i += 250) {
        const chunk = missingOrNewerInFs.slice(i, i + 250);
        try {
          const batch = writeBatch(db);
          chunk.forEach(({ id, data }) => {
            batch.set(doc(db, fsCol, id), data, { merge: true });
          });
          await batch.commit();
          committedIds.push(...chunk.map(c => c.id));
        } catch (batchErr) {
          if (reportFirestoreQuotaIfNeeded(batchErr)) break;
          for (const entry of chunk) {
            try {
              await setDoc(doc(db, fsCol, entry.id), entry.data, { merge: true });
              committedIds.push(entry.id);
            } catch (docErr) {
              if (reportFirestoreQuotaIfNeeded(docErr)) break;
            }
          }
        }
      }
      result.pushedToFirestore = committedIds.length;
      if (committedIds.length > 0 && options?.deletionField && !isFirestoreQuotaExhausted()) {
        void clearCloudDeletionsBatch(options.deletionField, committedIds).catch(() => {});
      }
    }
  } finally {
    mirrorDiffInFlight.delete(lockKey);
  }

  return result;
}

async function mirrorCaRecordsDiffBetweenDatabases(
  fsRecords: StudentAssessmentRecord[],
  sqlRecords: StudentAssessmentRecord[],
  force = false
): Promise<{ pushedToSql: number; pushedToFirestore: number }> {
  const result = { pushedToSql: 0, pushedToFirestore: 0 };
  // Disable legacy bidirectional reconciliation. PostgreSQL is authoritative;
  // importing client/Firestore snapshots can overwrite newer committed records.
  return result;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return result;

  const lockKey = 'caRecords';
  if (mirrorDiffInFlight.has(lockKey)) return result;
  const now = Date.now();
  const lastAt = mirrorDiffLastRunAt.get(lockKey) || 0;
  if (!force && now - lastAt < 15_000) return result;

  mirrorDiffInFlight.add(lockKey);
  mirrorDiffLastRunAt.set(lockKey, now);

  try {
    const fsMap = new Map<string, StudentAssessmentRecord>();
    fsRecords.forEach(r => { if (r?.id) fsMap.set(r.id, r); });
    const sqlMap = new Map<string, StudentAssessmentRecord>();
    sqlRecords.forEach(r => { if (r?.id) sqlMap.set(r.id, r); });

    const missingInSql: StudentAssessmentRecord[] = [];
    const missingInFs: StudentAssessmentRecord[] = [];

    fsMap.forEach((fsRec, id) => {
      const sqlRec = sqlMap.get(id);
      if (!sqlRec || getEntityTimestampMs(fsRec as unknown as Record<string, unknown>) > getEntityTimestampMs(sqlRec as unknown as Record<string, unknown>) + 500) {
        missingInSql.push(fsRec);
      }
    });

    sqlMap.forEach((sqlRec, id) => {
      const fsRec = fsMap.get(id);
      if (!fsRec || getEntityTimestampMs(sqlRec as unknown as Record<string, unknown>) > getEntityTimestampMs(fsRec as unknown as Record<string, unknown>) + 500) {
        missingInFs.push(normalizeCleanCaRecord(sqlRec));
      }
    });

    const role = getPortalSessionRoleFromClient();
    const actorId = getPortalSessionTokenPayload()?.actorId;
    const sqlPush =
      role === 'student'
        ? missingInSql.filter(r => r.studentId === actorId && Boolean(r.isAutoSynced) && !r.manualScoreEdit)
        : canCurrentSessionWriteOrgCloudSql()
        ? missingInSql
        : [];

    if (sqlPush.length > 0) {
      for (let i = 0; i < sqlPush.length; i += 150) {
        const chunk = sqlPush.slice(i, i + 150);
        const saved = await saveCaRecordsToCloudSql(chunk, getFirebaseIdToken).catch(() => null);
        if (saved && saved.length > 0) result.pushedToSql += saved.length;
      }
    }

    if (missingInFs.length > 0 && canCurrentSessionWriteOrgFirestore() && !isFirestoreQuotaExhausted()) {
      for (let i = 0; i < missingInFs.length; i += 250) {
        const chunk = missingInFs.slice(i, i + 250);
        try {
          const batch = writeBatch(db);
          chunk.forEach(rec => {
            if (!isValidFirestoreDocId(rec.id)) return;
            batch.set(doc(db, 'caRecords', rec.id), toFirestoreCaRecordPayload(rec, caLegacyRuleSchemaOnly), { merge: true });
          });
          await batch.commit();
          result.pushedToFirestore += chunk.length;
        } catch (err) {
          if (reportFirestoreQuotaIfNeeded(err)) break;
          if (!caLegacyRuleSchemaOnly && isPermissionDeniedError(err) && chunk.some(hasExtendedCaRuleFields)) {
            try {
              const compatBatch = writeBatch(db);
              chunk.forEach(rec => {
                if (!isValidFirestoreDocId(rec.id)) return;
                compatBatch.set(doc(db, 'caRecords', rec.id), toFirestoreCaRecordPayload(rec, true), { merge: true });
              });
              await compatBatch.commit();
              caLegacyRuleSchemaOnly = true;
              result.pushedToFirestore += chunk.length;
              continue;
            } catch (compatErr) {
              if (reportFirestoreQuotaIfNeeded(compatErr)) break;
            }
          }
          for (const rec of chunk) {
            if (!isValidFirestoreDocId(rec.id)) continue;
            try {
              await setDoc(doc(db, 'caRecords', rec.id), toFirestoreCaRecordPayload(rec, caLegacyRuleSchemaOnly), { merge: true });
              result.pushedToFirestore += 1;
            } catch (docErr) {
              if (reportFirestoreQuotaIfNeeded(docErr)) break;
            }
          }
        }
      }
    }
  } finally {
    mirrorDiffInFlight.delete(lockKey);
  }

  return result;
}

async function mirrorTermReportsDiffBetweenDatabases(
  fsReports: StudentTermReportData[],
  sqlReports: StudentTermReportData[],
  force = false
): Promise<{ pushedToSql: number; pushedToFirestore: number }> {
  const result = { pushedToSql: 0, pushedToFirestore: 0 };
  // Disable legacy bidirectional reconciliation. PostgreSQL is authoritative;
  // importing client/Firestore snapshots can overwrite newer committed records.
  return result;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return result;

  const lockKey = 'termReports';
  if (mirrorDiffInFlight.has(lockKey)) return result;
  const now = Date.now();
  const lastAt = mirrorDiffLastRunAt.get(lockKey) || 0;
  if (!force && now - lastAt < 15_000) return result;

  mirrorDiffInFlight.add(lockKey);
  mirrorDiffLastRunAt.set(lockKey, now);

  try {
    const fsMap = new Map<string, StudentTermReportData>();
    fsReports.forEach(r => { if (r?.id) fsMap.set(r.id, r); });
    const sqlMap = new Map<string, StudentTermReportData>();
    sqlReports.forEach(r => { if (r?.id) sqlMap.set(r.id, r); });

    const missingInSql: StudentTermReportData[] = [];
    const missingInFs: StudentTermReportData[] = [];

    fsMap.forEach((fsRep, id) => {
      const sqlRep = sqlMap.get(id);
      if (!sqlRep || getEntityTimestampMs(fsRep as unknown as Record<string, unknown>) > getEntityTimestampMs(sqlRep as unknown as Record<string, unknown>) + 500) {
        missingInSql.push(fsRep);
      }
    });

    sqlMap.forEach((sqlRep, id) => {
      const fsRep = fsMap.get(id);
      if (!fsRep || getEntityTimestampMs(sqlRep as unknown as Record<string, unknown>) > getEntityTimestampMs(fsRep as unknown as Record<string, unknown>) + 500) {
        missingInFs.push(sqlRep);
      }
    });

    if (missingInSql.length > 0 && canCurrentSessionWriteOrgCloudSql()) {
      for (let i = 0; i < missingInSql.length; i += 150) {
        const chunk = missingInSql.slice(i, i + 150);
        const ok = await saveTermReportsToCloudSql(chunk, getFirebaseIdToken).catch(() => false);
        if (ok) result.pushedToSql += chunk.length;
      }
    }

    if (missingInFs.length > 0 && canCurrentSessionWriteOrgFirestore() && !isFirestoreQuotaExhausted()) {
      for (let i = 0; i < missingInFs.length; i += 250) {
        const chunk = missingInFs.slice(i, i + 250);
        try {
          const batch = writeBatch(db);
          chunk.forEach(rep => {
            if (!isValidFirestoreDocId(rep.id)) return;
            const payload = toFirestoreSafeEntityPayload('termReports', rep as unknown as Record<string, unknown>, { omitEmptySecrets: false });
            batch.set(doc(db, 'termReports', rep.id), payload, { merge: true });
          });
          await batch.commit();
          result.pushedToFirestore += chunk.length;
        } catch (err) {
          if (reportFirestoreQuotaIfNeeded(err)) break;
          for (const rep of chunk) {
            if (!isValidFirestoreDocId(rep.id)) continue;
            try {
              const payload = toFirestoreSafeEntityPayload('termReports', rep as unknown as Record<string, unknown>, { omitEmptySecrets: false });
              await setDoc(doc(db, 'termReports', rep.id), payload, { merge: true });
              result.pushedToFirestore += 1;
            } catch (docErr) {
              if (reportFirestoreQuotaIfNeeded(docErr)) break;
            }
          }
        }
      }
    }
  } finally {
    mirrorDiffInFlight.delete(lockKey);
  }

  return result;
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export const FIRESTORE_UPGRADE_URL =
  'https://console.firebase.google.com/project/sacred-handler-38phd/firestore/databases/ai-studio-primecbtpractice-04b8cb97-2db7-4c39-a5cf-d6203d6d046e/data?openUpgradeDialog=true';

const FIRESTORE_QUOTA_BLOCK_KEY = 'prime_cbt_firestore_quota_block_until';
let lastQuotaExhaustedAt = 0;
let lastQuotaBannerDispatchAt = 0;

function getNextPacificMidnight(now = new Date()): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hourCycle: 'h23'
  });
  const parts = Object.fromEntries(formatter.formatToParts(now).map(p => [p.type, p.value]));
  const pacificAsUtc = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second)
  );
  const offset = pacificAsUtc - now.getTime();
  let candidate = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1) - offset;
  // Re-evaluate the Pacific UTC offset at the target date (covers daylight-saving changes).
  const targetParts = Object.fromEntries(formatter.formatToParts(new Date(candidate)).map(p => [p.type, p.value]));
  const targetAsUtc = Date.UTC(
    Number(targetParts.year), Number(targetParts.month) - 1, Number(targetParts.day),
    Number(targetParts.hour), Number(targetParts.minute), Number(targetParts.second)
  );
  const targetOffset = targetAsUtc - candidate;
  candidate = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day) + 1) - targetOffset;
  return candidate;
}

function readFirestoreQuotaBlockUntil(): number {
  if (typeof window === 'undefined') return lastQuotaExhaustedAt ? getNextPacificMidnight(new Date(lastQuotaExhaustedAt)) : 0;
  try {
    const stored = Number(window.localStorage.getItem(FIRESTORE_QUOTA_BLOCK_KEY) || 0);
    return Number.isFinite(stored) ? stored : 0;
  } catch {
    return lastQuotaExhaustedAt ? getNextPacificMidnight(new Date(lastQuotaExhaustedAt)) : 0;
  }
}

export interface FirestoreWriteFailure {
  code: string;
  message: string;
  path: string;
  at: number;
}

let lastFirestoreWriteFailure: FirestoreWriteFailure | null = null;

export function getLastFirestoreWriteFailure(): FirestoreWriteFailure | null {
  if (!lastFirestoreWriteFailure) return null;
  if (Date.now() - lastFirestoreWriteFailure.at > 120_000) return null;
  return lastFirestoreWriteFailure;
}

export function clearLastFirestoreWriteFailure(): void {
  lastFirestoreWriteFailure = null;
}

function classifyFirestoreError(error: unknown): { code: string; userMessage: string } {
  const rawCode = ((error as { code?: string })?.code || '').toLowerCase();
  const rawMsg = error instanceof Error ? error.message : String(error || '');
  const lower = rawMsg.toLowerCase();

  if (
    rawCode === 'resource-exhausted' ||
    lower.includes('resource-exhausted') ||
    lower.includes('quota limit exceeded') ||
    lower.includes('quota exceeded') ||
    lower.includes('free daily read units')
  ) {
    return {
      code: 'resource-exhausted',
      userMessage: 'Daily Firestore Starter Tier quota exceeded. Saved safely to this device outbox until quota resets.'
    };
  }
  if (rawCode === 'permission-denied' || lower.includes('permission-denied') || lower.includes('insufficient permissions')) {
    return {
      code: 'permission-denied',
      userMessage: 'Cloud database rejected the write (PERMISSION_DENIED). Updated firestore.rules must be published on project sacred-handler-38phd.'
    };
  }
  if (
    lower.includes('offline') ||
    lower.includes('unavailable') ||
    lower.includes('network') ||
    lower.includes('failed to fetch') ||
    lower.includes('timed out') ||
    lower.includes('timeout')
  ) {
    return {
      code: 'unavailable',
      userMessage: 'Cloud connection timed out or offline. Saved in device outbox and will sync automatically when reachable.'
    };
  }
  return {
    code: rawCode || 'write-error',
    userMessage: rawMsg || 'Cloud database write failed.'
  };
}

function recordFirestoreWriteFailure(error: unknown, path: string): FirestoreWriteFailure {
  const { code, userMessage } = classifyFirestoreError(error);
  const failure: FirestoreWriteFailure = {
    code,
    message: userMessage,
    path,
    at: Date.now()
  };
  lastFirestoreWriteFailure = failure;
  if (typeof window !== 'undefined' && code === 'permission-denied') {
    window.dispatchEvent(new CustomEvent('firestorePermissionDenied', { detail: failure }));
  }
  return failure;
}

export function isQuotaExceededError(error: unknown): boolean {
  const code = (error as { code?: string })?.code?.toLowerCase() || '';
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    code === 'resource-exhausted' ||
    msg.includes('resource-exhausted') ||
    msg.includes('quota limit exceeded') ||
    msg.includes('quota exceeded') ||
    msg.includes('free daily read units')
  );
}

export function isFirestoreQuotaExhausted(): boolean {
  const now = Date.now();
  const blockedUntil = readFirestoreQuotaBlockUntil();
  if (blockedUntil > now) return true;
  if (blockedUntil > 0 && typeof window !== 'undefined') {
    try { window.localStorage.removeItem(FIRESTORE_QUOTA_BLOCK_KEY); } catch {}
  }
  return false;
}

export function reportFirestoreQuotaIfNeeded(error: unknown): boolean {
  if (!isQuotaExceededError(error)) return false;
  const now = Date.now();
  lastQuotaExhaustedAt = now;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(FIRESTORE_QUOTA_BLOCK_KEY, String(getNextPacificMidnight(new Date(now))));
    } catch {}
  }
  if (typeof window !== 'undefined' && now - lastQuotaBannerDispatchAt > 30_000) {
    lastQuotaBannerDispatchAt = now;
    window.dispatchEvent(
      new CustomEvent('firestoreQuotaExceeded', {
        detail: {
          upgradeUrl: FIRESTORE_UPGRADE_URL,
          resetInfo: 'Daily free-tier quota resets at midnight Pacific Time'
        }
      })
    );
  }
  return true;
}

export function handleFirestoreError(error: unknown, operationType: OperationType, path: string | null): never {
  reportFirestoreQuotaIfNeeded(error);
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData?.map(provider => ({
        providerId: provider.providerId,
        email: provider.email,
      })) || []
    },
    operationType,
    path
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

let inFlightConnectionTest: Promise<boolean> | null = null;
let lastConnectionResult: boolean | null = null;
let lastConnectionCheckedAt = 0;

export async function testConnection(forceFresh = false): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    lastConnectionResult = false;
    lastConnectionCheckedAt = Date.now();
    return false;
  }
  if (isFirestoreQuotaExhausted()) {
    lastConnectionResult = false;
    lastConnectionCheckedAt = Date.now();
    return false;
  }
  const now = Date.now();
  // Avoid burning a server read on initial mount unless an explicit probe was requested
  if (!forceFresh) {
    if (lastConnectionResult !== null && now - lastConnectionCheckedAt < 300_000) {
      return lastConnectionResult;
    }
    lastConnectionResult = true;
    lastConnectionCheckedAt = now;
    return true;
  }
  if (inFlightConnectionTest) {
    return inFlightConnectionTest;
  }

  inFlightConnectionTest = (async () => {
    try {
      await Promise.race([
        getDocFromServer(doc(db, 'test', 'connection')),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('connection timeout')), 4000))
      ]);
      lastConnectionResult = true;
      lastConnectionCheckedAt = Date.now();
      return true;
    } catch (error) {
      if (reportFirestoreQuotaIfNeeded(error)) {
        console.warn('Firestore daily free-tier quota reached; operating safely from cached records.');
        lastConnectionResult = false;
        lastConnectionCheckedAt = Date.now();
        return false;
      }
      const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
      if (msg.includes('client is offline') || msg.includes('unavailable') || msg.includes('respond') || msg.includes('timeout')) {
        console.warn('Firebase client operating with cached persistence while reconnecting.');
        lastConnectionResult = false;
        lastConnectionCheckedAt = Date.now();
        return false;
      }
      lastConnectionResult = true;
      lastConnectionCheckedAt = Date.now();
      return true;
    } finally {
      inFlightConnectionTest = null;
    }
  })();

  return inFlightConnectionTest;
}

// Guards onSnapshot watch streams so Firestore never starts a 10-second stalled Listen channel
// when offline, blocked, or quota-exhausted; automatically attaches once online/healthy.
function attachGuardedSnapshot(startFn: () => () => void): () => void {
  let disposed = false;
  let innerUnsub: (() => void) | null = null;

  const stopInner = () => {
    if (innerUnsub) {
      try {
        innerUnsub();
      } catch {}
      innerUnsub = null;
    }
  };

  const tryStart = async (forceProbe = false) => {
    if (disposed || innerUnsub) return;
    const healthy = await testConnection(forceProbe).catch(() => false);
    if (disposed || innerUnsub || !healthy || isFirestoreQuotaExhausted()) return;
    try {
      innerUnsub = startFn();
    } catch {}
  };

  void tryStart(false);

  const onOnline = () => {
    void tryStart(true);
  };
  const onQuota = () => {
    stopInner();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
    window.addEventListener('firestoreQuotaExceeded', onQuota);
  }

  return () => {
    disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('firestoreQuotaExceeded', onQuota);
    }
    stopInner();
  };
}

// Deeply strip undefined and null properties so Firestore rules optStr/optNum/etc. never fail on null
export function sanitizeFirestoreData<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter(item => item !== undefined && item !== null)
      .map(item => sanitizeFirestoreData(item)) as unknown as T;
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const cleaned: Record<string, any> = {};
    for (const [key, val] of Object.entries(value as Record<string, any>)) {
      if (val !== undefined && val !== null) {
        cleaned[key] = sanitizeFirestoreData(val);
      }
    }
    return cleaned as T;
  }
  return value;
}

// Await Firestore write cleanly when online (fast offline/slow-network return via local persistence)
async function commitFirestoreFast(
  writePromise: Promise<unknown>,
  operationType: OperationType,
  path: string,
  timeoutMs = 3500
): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    recordFirestoreWriteFailure(new Error('Client is offline'), path);
    return false;
  }
  if (isFirestoreQuotaExhausted()) {
    recordFirestoreWriteFailure(new Error('resource-exhausted: Free daily quota reached'), path);
    return false;
  }

  let succeeded = false;
  let fatalError: unknown = null;

  const guarded = writePromise
    .then(() => {
      succeeded = true;
      clearLastFirestoreWriteFailure();
    })
    .catch((error: unknown) => {
      reportFirestoreQuotaIfNeeded(error);
      recordFirestoreWriteFailure(error, path);
      if (isRetryableNetworkError(error)) {
        console.warn(`Firestore ${operationType} queued offline/quota for ${path}:`, error);
        return;
      }
      fatalError = error;
    });

  await Promise.race([
    guarded,
    new Promise<void>(resolve => setTimeout(resolve, timeoutMs))
  ]);

  if (fatalError) {
    handleFirestoreError(fatalError, operationType, path);
  }
  return succeeded;
}

// =========================================================================
// Institutional Administrators Management (Super Admin & Co-Admins)
// =========================================================================
const pickNewerAdmin = (existing: AdminUser | undefined, incoming: AdminUser): AdminUser => {
  if (!existing) return incoming;
  const tExisting = new Date(existing.updatedAt || existing.createdAt || 0).getTime() || 0;
  const tIncoming = new Date(incoming.updatedAt || incoming.createdAt || 0).getTime() || 0;
  if (tIncoming >= tExisting) {
    return {
      ...existing,
      ...incoming,
      passcode: incoming.passcode || existing.passcode
    };
  }
  return {
    ...incoming,
    ...existing,
    passcode: existing.passcode || incoming.passcode
  };
};

function readLocalAdminsList(): AdminUser[] {
  const deleted = getTombstoneSet(DELETED_ADMINS_KEY);
  try {
    const local = localStorage.getItem(SAVED_ADMINS_KEY);
    if (local) {
      const parsed = JSON.parse(local);
      if (Array.isArray(parsed)) {
        return parsed.filter((a: AdminUser) => a && a.id && !deleted.has(a.id) && !pendingAdminDeletes.has(a.id));
      }
    }
  } catch {}
  return DEFAULT_ADMINS.filter(a => !deleted.has(a.id) && !pendingAdminDeletes.has(a.id));
}

function writeLocalAdminsList(list: AdminUser[]) {
  try {
    localStorage.setItem(SAVED_ADMINS_KEY, JSON.stringify(list));
  } catch {}
}

export async function fetchAdmins(forceServer = false): Promise<AdminUser[]> {
  const path = 'admins';
  const mergedMap = new Map<string, AdminUser>();
  const deleted = getTombstoneSet(DELETED_ADMINS_KEY);

  try {
    const sqlAdmins = await fetchPortalEntitiesFromCloudSql<AdminUser>('admins', getFirebaseIdToken).catch(() => null);
    const snapshot =
      !Array.isArray(sqlAdmins) && !isFirestoreQuotaExhausted()
        ? await fetchCollectionAuthoritative(path, forceServer).catch(() => null)
        : null;

    const localRawList = (() => {
      try {
        const raw = localStorage.getItem(SAVED_ADMINS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          return Array.isArray(parsed) ? (parsed as AdminUser[]) : [];
        }
      } catch {}
      return [] as AdminUser[];
    })();
    const localBefore = readLocalAdminsList();
    // Seed from local cache only when neither SQL nor server Firestore returned data, or to preserve hashed passcodes from actual stored admins
    if (!Array.isArray(sqlAdmins) && !(snapshot && !snapshot.metadata.fromCache)) {
      localBefore.forEach(a => {
        if (!deleted.has(a.id) && !pendingAdminDeletes.has(a.id)) {
          mergedMap.set(a.id, a);
        }
      });
    } else {
      localRawList.forEach(a => {
        if (!deleted.has(a.id) && !pendingAdminDeletes.has(a.id) && a.passcode) {
          mergedMap.set(a.id, a);
        }
      });
    }

    const fsRaw: AdminUser[] = [];
    if (Array.isArray(sqlAdmins)) {
      sqlAdmins.forEach(sa => {
        if (!sa?.id || deleted.has(sa.id) || pendingAdminDeletes.has(sa.id)) return;
        mergedMap.set(sa.id, pickNewerAdmin(mergedMap.get(sa.id), sa));
      });
    }

    if (snapshot) {
      snapshot.forEach(docSnap => {
        if (deleted.has(docSnap.id) || pendingAdminDeletes.has(docSnap.id)) return;
        const fAdmin = { id: docSnap.id, ...docSnap.data() } as AdminUser;
        fsRaw.push(fAdmin);
        mergedMap.set(fAdmin.id, pickNewerAdmin(mergedMap.get(fAdmin.id), fAdmin));
      });
    }

    pendingAdminSaves.forEach((pAdmin, id) => {
      if (!deleted.has(id) && !pendingAdminDeletes.has(id)) {
        mergedMap.set(id, pickNewerAdmin(mergedMap.get(id), pAdmin));
      }
    });

    const admins = Array.from(mergedMap.values());
    const hasMain = admins.some(a => a.email.toLowerCase() === 'fathertemitope@gmail.com');
    if (!hasMain) {
      const mainAdmin = DEFAULT_ADMINS[0];
      mergedMap.set(mainAdmin.id, mainAdmin);
      if (snapshot && !snapshot.metadata.fromCache && !isFirestoreQuotaExhausted()) {
        setDoc(doc(db, 'admins', mainAdmin.id), sanitizeFirestoreData(mainAdmin), { merge: true }).catch(() => {});
      }
    }

    if (snapshot && !snapshot.metadata.fromCache && Array.isArray(sqlAdmins)) {
      const localLookup = new Map(localBefore.map(a => [a.id, a as unknown as Record<string, unknown>]));
      void mirrorCollectionDiffBetweenDatabases(
        'admins',
        fsRaw as unknown as Array<Record<string, unknown>>,
        sqlAdmins as unknown as Array<Record<string, unknown>>,
        { force: forceServer, localLookup, deletionField: 'deletedAdminIds' }
      ).catch(() => {});
    }
  } catch (error) {
    console.warn('Firestore fetchAdmins notice (using cache):', error);
    readLocalAdminsList().forEach(a => {
      if (!deleted.has(a.id) && !pendingAdminDeletes.has(a.id)) {
        mergedMap.set(a.id, a);
      }
    });
    pendingAdminSaves.forEach((pAdmin, id) => {
      if (!deleted.has(id) && !pendingAdminDeletes.has(id)) {
        mergedMap.set(id, pickNewerAdmin(mergedMap.get(id), pAdmin));
      }
    });
    const admins = Array.from(mergedMap.values());
    if (!admins.some(a => a.email.toLowerCase() === 'fathertemitope@gmail.com')) {
      mergedMap.set(DEFAULT_ADMINS[0].id, DEFAULT_ADMINS[0]);
    }
  }

  const finalAdmins = Array.from(mergedMap.values());
  writeLocalAdminsList(finalAdmins);
  return finalAdmins;
}

export async function saveAdmin(
  admin: AdminUser,
  options?: { preserveExistingPasscode?: boolean }
): Promise<AdminUser> {
  const cleanEmail = admin.email.trim().toLowerCase();
  const adminId = admin.id || `admin_${cleanEmail.replace(/[^a-zA-Z0-9_-]/g, '_')}`;
  pendingAdminDeletes.delete(adminId);
  removeTombstone(DELETED_ADMINS_KEY, adminId);

  const storedAdminsRaw = (() => {
    try {
      const raw = localStorage.getItem(SAVED_ADMINS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as AdminUser[]) : [];
      }
    } catch {}
    return [] as AdminUser[];
  })();
  const existingLocal = storedAdminsRaw.find(
    a => a.id === adminId || a.email.toLowerCase() === cleanEmail
  );
  const incomingPasscode = !options?.preserveExistingPasscode ? admin.passcode?.trim() || '' : '';
  const shouldBootstrapDefault =
    !options?.preserveExistingPasscode &&
    !existingLocal &&
    !isSchoolBootstrapped() &&
    !getStoredPortalApiToken() &&
    cleanEmail === 'fathertemitope@gmail.com';
  const rawPasscode = (
    incomingPasscode ||
    (!options?.preserveExistingPasscode ? existingLocal?.passcode?.trim() || '' : '') ||
    (shouldBootstrapDefault ? 'admin2025' : '')
  ).trim();
  const hashedPasscode = rawPasscode ? await hashSecret(rawPasscode) : '';

  const baseRecord: AdminUser = {
    ...existingLocal,
    ...admin,
    id: adminId,
    email: cleanEmail,
    phoneNumber: admin.phoneNumber || existingLocal?.phoneNumber || '',
    updatedAt: new Date().toISOString()
  };
  if (hashedPasscode) {
    baseRecord.passcode = hashedPasscode;
  } else {
    delete (baseRecord as Partial<AdminUser>).passcode;
  }
  const dataToSave = sanitizeFirestoreData<AdminUser>(baseRecord);
  const fsPayload = toFirestoreSafeEntityPayload('admins', dataToSave as unknown as Record<string, unknown>, {
    omitEmptySecrets: true
  });

  pendingAdminSaves.set(adminId, dataToSave);
  stageEntityForFirestoreSync('admins', adminId, fsPayload);

  try {
    const list = readLocalAdminsList().filter(
      a => a.id !== adminId && a.email.toLowerCase() !== dataToSave.email.toLowerCase()
    );
    writeLocalAdminsList([dataToSave, ...list]);
  } catch {}

  invalidateCollectionCache('admins');
  broadcastEntitySync('adminsUpdated', 'ADMINS_UPDATED', { admin: dataToSave, adminId });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'admins',
    [dataToSave as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const mirrorToFirestore = () =>
    Promise.all([
      setDoc(doc(db, 'admins', adminId), fsPayload, { merge: true }),
      clearCloudDeletion('deletedAdminIds', adminId)
    ]).then(() => {
      clearEntityFromFirestoreOutbox('admins', adminId, dataToSave.updatedAt);
      const curr = pendingAdminSaves.get(adminId);
      if (curr && curr.updatedAt === dataToSave.updatedAt) {
        pendingAdminSaves.delete(adminId);
      }
    });

  if (sqlSaved) {
    const curr = pendingAdminSaves.get(adminId);
    if (curr && curr.updatedAt === dataToSave.updatedAt) {
      pendingAdminSaves.delete(adminId);
    }
    runFirestoreMirrorBackground(mirrorToFirestore, OperationType.WRITE, `admins/${adminId}`);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorToFirestore(), OperationType.WRITE, `admins/${adminId}`);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving administrator');
  }
  return dataToSave;
}

export async function deleteAdmin(adminId: string): Promise<void> {
  const admins = await fetchAdmins();
  const target = admins.find(a => a.id === adminId);
  if (target?.isMainSuperAdmin || target?.email.toLowerCase() === 'fathertemitope@gmail.com') {
    throw new Error('The Chief Super Administrator (fathertemitope@gmail.com) is permanently protected and cannot be deleted.');
  }

  pendingAdminSaves.delete(adminId);
  pendingAdminDeletes.add(adminId);
  addTombstone(DELETED_ADMINS_KEY, adminId);
  stageEntityDeleteForFirestoreSync('admins', [adminId]);

  try {
    writeLocalAdminsList(readLocalAdminsList().filter(a => a.id !== adminId));
  } catch {}

  invalidateCollectionCache('admins');
  broadcastEntitySync('adminsUpdated', 'ADMINS_UPDATED', { adminId, deleted: true });

  const sqlDeleted = await deletePortalEntityInCloudSql('admins', adminId, getFirebaseIdToken).catch(() => false);

  const mirrorDelete = () =>
    Promise.all([
      deleteDoc(doc(db, 'admins', adminId)),
      recordCloudDeletion('deletedAdminIds', [adminId])
    ])
      .then(() => {
        clearEntityDeleteFromFirestoreOutbox('admins', [adminId]);
      })
      .finally(() => {
        pendingAdminDeletes.delete(adminId);
      });

  if (sqlDeleted) {
    pendingAdminDeletes.delete(adminId);
    runFirestoreMirrorBackground(mirrorDelete, OperationType.DELETE, `admins/${adminId}`);
  } else {
    let fbDeleted = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorDelete(), OperationType.DELETE, `admins/${adminId}`);
        fbDeleted = true;
      } catch {}
    } else {
      pendingAdminDeletes.delete(adminId);
    }
    assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting administrator');
  }
}

export function subscribeAdmins(callback: (admins: AdminUser[]) => void): () => void {
  let firestoreList: AdminUser[] = [];
  let hasServerSnapshot = false;
  let hasAnyRemote = false;

  const emitMerged = () => {
    const deleted = getTombstoneSet(DELETED_ADMINS_KEY);
    const merged = new Map<string, AdminUser>();

    if (!hasServerSnapshot) {
      readLocalAdminsList().forEach(a => {
        if (!deleted.has(a.id) && !pendingAdminDeletes.has(a.id)) merged.set(a.id, a);
      });
    }

    if (hasAnyRemote) {
      firestoreList.forEach(fa => {
        if (!deleted.has(fa.id) && !pendingAdminDeletes.has(fa.id)) {
          merged.set(fa.id, pickNewerAdmin(merged.get(fa.id), fa));
        }
      });
    }

    pendingAdminSaves.forEach((pa, id) => {
      if (!deleted.has(id) && !pendingAdminDeletes.has(id)) {
        merged.set(id, pickNewerAdmin(merged.get(id), pa));
      }
    });

    const list = Array.from(merged.values());
    if (!list.some(a => a.email.toLowerCase() === 'fathertemitope@gmail.com')) {
      merged.set(DEFAULT_ADMINS[0].id, DEFAULT_ADMINS[0]);
    }

    const result = Array.from(merged.values());
    writeLocalAdminsList(result);
    callback(result);
  };

  emitMerged();
  const hasSqlToken = Boolean(getStoredPortalApiToken());

  const refreshFromSql = () => {
    if (!getStoredPortalApiToken()) return;
    void fetchAdmins(false).then(list => callback(list)).catch(() => {});
  };

  let releaseSyncState: () => void = () => {};
  let unsubFirestore: () => void = () => {};

  if (hasSqlToken) {
    refreshFromSql();
  } else {
    releaseSyncState = retainSyncStateListener();
    unsubFirestore = attachGuardedSnapshot(() =>
      onSnapshot(
        query(collection(db, 'admins'), limit(150)),
        { includeMetadataChanges: false },
        snapshot => {
          hasAnyRemote = true;
          if (!snapshot.metadata.fromCache) {
            hasServerSnapshot = true;
          }
          const remote: AdminUser[] = [];
          snapshot.forEach(docSnap => {
            remote.push({ id: docSnap.id, ...docSnap.data() } as AdminUser);
          });
          firestoreList = remote;
          emitMerged();
        },
        err => {
          reportFirestoreQuotaIfNeeded(err);
          console.warn('Admins snapshot listener fallback:', err);
        }
      )
    );
  }

  const onSync = (ev?: Event) => {
    const detail = (ev as CustomEvent<{ fromSse?: boolean }> | undefined)?.detail;
    if (detail?.fromSse && getStoredPortalApiToken()) {
      refreshFromSql();
    } else {
      emitMerged();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('adminsUpdated', onSync);
    window.addEventListener('storage', onSync);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.type === 'ADMINS_UPDATED') emitMerged();
    };
  } catch {}

  return () => {
    releaseSyncState();
    if (unsubFirestore) unsubFirestore();
    if (typeof window !== 'undefined') {
      window.removeEventListener('adminsUpdated', onSync);
      window.removeEventListener('storage', onSync);
    }
    if (bc) {
      try { bc.close(); } catch {}
    }
  };
}

export async function verifyAdminLogin(
  email: string,
  passcode: string
): Promise<{ success: boolean; admin?: AdminUser; error?: string; lockedSeconds?: number }> {
  const cleanEmail = email.trim().toLowerCase();
  const cleanPasscode = passcode.trim();

  if (!cleanEmail) {
    return { success: false, error: 'Please enter your registered Administrator Email.' };
  }
  if (!cleanPasscode) {
    return { success: false, error: 'Please enter your administrative Security Key / Password.' };
  }

  const rateKey = `admin:${cleanEmail}`;
  const limitStatus = checkLoginRateLimit(rateKey);
  if (!limitStatus.allowed) {
    return {
      success: false,
      lockedSeconds: limitStatus.remainingSeconds,
      error: `Too many failed administrator sign-in attempts. Security lockout active for ${limitStatus.remainingSeconds} seconds.`
    };
  }

  const sqlRes = await loginPortalToCloudSql(
    { role: 'admin', identifier: cleanEmail, password: cleanPasscode },
    noFirebaseToken
  );

  if (sqlRes.httpStatus === 403) {
    return {
      success: false,
      error: sqlRes.error || 'Access Suspended: This administrator account has been suspended.'
    };
  }

  if (sqlRes.ok && sqlRes.admin) {
    const serverAdmin = sqlRes.admin;
    if (serverAdmin.status === 'suspended') {
      clearCloudSqlPortalSession();
      return {
        success: false,
        error: `Access Suspended: The administrator account for "${serverAdmin.fullName}" (${cleanEmail}) has been suspended. Please contact the Chief Super Administrator.`
      };
    }

    clearLoginRateLimit(rateKey);
    void syncDeviceSnapshotToCloudSql('admin');
    const updatedAdmin: AdminUser = {
      ...serverAdmin,
      lastLoginAt: new Date().toISOString()
    };
    delete (updatedAdmin as Partial<AdminUser>).passcode;
    saveAdmin(updatedAdmin, { preserveExistingPasscode: true }).catch(() => {});

    void recordSecurityAuditLog({
      actorId: updatedAdmin.id,
      actorName: updatedAdmin.fullName,
      actorRole: updatedAdmin.role === 'super_admin' ? 'super_admin' : 'admin',
      action: 'Admin Signed In',
      category: 'auth',
      severity: 'info',
      targetLabel: updatedAdmin.email,
      details: `${updatedAdmin.fullName} authenticated via Security Key.`
    });

    return { success: true, admin: updatedAdmin };
  }

  if (sqlRes.httpStatus === 401 && /invalid|password|key/i.test(sqlRes.error || '')) {
    const attempt = recordFailedLoginAttempt(rateKey);
    return {
      success: false,
      lockedSeconds: attempt.locked ? attempt.remainingSeconds : undefined,
      error: attempt.locked
        ? `Too many invalid attempts. Account sign-in temporarily locked for ${attempt.remainingSeconds} seconds.`
        : 'Invalid Administrative Security Key / Password. Please check your credentials.'
    };
  }

  // Fallback only if Cloud SQL did not confirm or failed to reach
  const adminsList = await fetchAdmins().catch(() => readLocalAdminsList());
  let admins = Array.isArray(adminsList) ? adminsList : [];
  if (!admins.some(a => a.email.toLowerCase() === 'fathertemitope@gmail.com')) {
    admins = [...DEFAULT_ADMINS, ...admins];
  }

  const matched = admins.find(a => a.email.toLowerCase() === cleanEmail);

  if (!matched) {
    const attempt = recordFailedLoginAttempt(rateKey);
    void recordSecurityAuditLog({
      actorId: cleanEmail,
      actorName: cleanEmail,
      actorRole: 'anonymous',
      action: 'Admin Login Rejected',
      category: 'auth',
      severity: attempt.locked ? 'critical' : 'warning',
      targetLabel: cleanEmail,
      details: `Unrecognized administrator email "${cleanEmail}" attempted console sign-in.`
    });
    return {
      success: false,
      lockedSeconds: attempt.locked ? attempt.remainingSeconds : undefined,
      error: `Access Denied: "${cleanEmail}" is not recognized as an authorized Administrator.`
    };
  }

  if (matched.status === 'suspended') {
    return {
      success: false,
      error: `Access Suspended: The administrator account for "${matched.fullName}" (${cleanEmail}) has been suspended. Please contact the Chief Super Administrator.`
    };
  }

  if (!matched.passcode) {
    const attempt = recordFailedLoginAttempt(rateKey);
    return {
      success: false,
      lockedSeconds: attempt.locked ? attempt.remainingSeconds : undefined,
      error: sqlRes.httpStatus === 401
        ? 'Invalid Administrative Security Key / Password. Please check your credentials.'
        : 'Unable to verify administrator credentials against the server. Please check your connection and retry.'
    };
  }

  const check = await verifySecret(cleanPasscode, matched.passcode);
  if (!check.valid) {
    const attempt = recordFailedLoginAttempt(rateKey);
    return {
      success: false,
      lockedSeconds: attempt.locked ? attempt.remainingSeconds : undefined,
      error: attempt.locked
        ? `Too many invalid attempts. Account sign-in temporarily locked for ${attempt.remainingSeconds} seconds.`
        : 'Invalid Administrative Security Key / Password. Please check your credentials.'
    };
  }

  clearLoginRateLimit(rateKey);
  await loginPortalToCloudSql(
    { role: 'admin', identifier: cleanEmail, password: cleanPasscode },
    noFirebaseToken
  );
  void syncDeviceSnapshotToCloudSql('admin');

  const upgradedPasscode =
    matched.passcode && isHashedSecret(matched.passcode)
      ? matched.passcode
      : await hashSecret(cleanPasscode);

  const updatedAdmin: AdminUser = {
    ...matched,
    passcode: upgradedPasscode,
    lastLoginAt: new Date().toISOString()
  };
  saveAdmin(updatedAdmin).catch(() => {});

  void recordSecurityAuditLog({
    actorId: updatedAdmin.id,
    actorName: updatedAdmin.fullName,
    actorRole: updatedAdmin.role === 'super_admin' ? 'super_admin' : 'admin',
    action: 'Admin Signed In',
    category: 'auth',
    severity: 'info',
    targetLabel: updatedAdmin.email,
    details: `${updatedAdmin.fullName} authenticated via Security Key.`
  });

  return { success: true, admin: updatedAdmin };
}

export async function signInAdminWithGoogle(): Promise<{
  success: boolean;
  admin?: AdminUser;
  error?: string;
}> {
  try {
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    const cred = await signInWithPopup(auth, googleProvider);
    const email = (cred.user.email || '').trim().toLowerCase();
    if (!email || !cred.user.emailVerified) {
      await fbSignOut(auth).catch(() => {});
      return {
        success: false,
        error: 'Google account email must be verified before entering the Administration Console.'
      };
    }

    const sqlRes = await loginPortalToCloudSql({ role: 'admin', identifier: email }, getFirebaseIdToken);
    if (sqlRes.httpStatus === 403) {
      await fbSignOut(auth).catch(() => {});
      clearCloudSqlPortalSession();
      return {
        success: false,
        error: sqlRes.error || 'This administrator account is currently suspended.'
      };
    }

    let matched: AdminUser | undefined;
    if (sqlRes.ok && sqlRes.admin) {
      matched = sqlRes.admin;
    } else {
      let admins: AdminUser[] = [];
      try {
        admins = await fetchAdmins();
      } catch {
        admins = DEFAULT_ADMINS;
      }
      if (!admins.some(a => a.email.toLowerCase() === 'fathertemitope@gmail.com')) {
        admins = [...DEFAULT_ADMINS, ...admins];
      }
      matched = admins.find(a => a.email.toLowerCase() === email);
    }

    if (!matched) {
      await fbSignOut(auth).catch(() => {});
      clearCloudSqlPortalSession();
      void recordSecurityAuditLog({
        actorId: email,
        actorName: cred.user.displayName || email,
        actorRole: 'anonymous',
        action: 'Unauthorized Google Admin Attempt',
        category: 'auth',
        severity: 'warning',
        targetLabel: email,
        details: `Google account "${email}" is not registered on the institutional admin list.`
      });
      return {
        success: false,
        error: `Google account "${email}" is not authorized as an Administrator.`
      };
    }

    if (matched.status === 'suspended') {
      await fbSignOut(auth).catch(() => {});
      clearCloudSqlPortalSession();
      return {
        success: false,
        error: `Administrator account "${matched.fullName}" is currently suspended.`
      };
    }

    clearLoginRateLimit(`admin:${email}`);
    void syncDeviceSnapshotToCloudSql('admin');
    const updatedAdmin: AdminUser = {
      ...matched,
      lastLoginAt: new Date().toISOString()
    };
    delete (updatedAdmin as Partial<AdminUser>).passcode;
    saveAdmin(updatedAdmin, { preserveExistingPasscode: true }).catch(() => {});

    void recordSecurityAuditLog({
      actorId: updatedAdmin.id,
      actorName: updatedAdmin.fullName,
      actorRole: updatedAdmin.role === 'super_admin' ? 'super_admin' : 'admin',
      action: 'Admin Google OAuth Sign-In',
      category: 'auth',
      severity: 'info',
      targetLabel: updatedAdmin.email,
      details: `${updatedAdmin.fullName} signed in using verified Google Workspace authentication.`
    });

    return { success: true, admin: updatedAdmin };
  } catch (err: any) {
    if (err?.code === 'auth/popup-closed-by-user') {
      return { success: false, error: 'Google sign-in popup was closed before completion.' };
    }
    return {
      success: false,
      error: err?.message || 'Google sign-in could not complete. Verify popup permissions and retry.'
    };
  }
}

// =========================================================================
// Cross-System Cloud Sync State, Tombstones & In-Flight Write Guards
// =========================================================================
const SAVED_ADMINS_KEY = 'prime_edutech_saved_admins';
const DELETED_ADMINS_KEY = 'prime_edutech_deleted_admin_ids';
const SAVED_TEACHERS_KEY = 'prime_edutech_saved_teachers';
const DELETED_STAFF_KEY = 'prime_edutech_deleted_staff_ids';
const SAVED_CLASSES_KEY = 'prime_edutech_saved_classes';
const DELETED_CLASSES_KEY = 'prime_edutech_deleted_class_ids';
const SAVED_SUBJECTS_KEY = 'prime_edutech_saved_subjects';
const DELETED_SUBJECTS_KEY = 'prime_edutech_deleted_subject_ids';
const SAVED_STUDENTS_KEY = 'prime_edutech_saved_students_roster';
const DELETED_STUDENTS_KEY = 'prime_edutech_deleted_student_ids';
const DELETED_EXAMS_KEY = 'prime_cbt_deleted_exam_ids';
const DELETED_SUBMISSIONS_KEY = 'prime_cbt_deleted_submission_ids';
const DELETED_CA_RECORDS_KEY = 'prime_edutech_deleted_ca_record_ids';
const SAVED_CA_RECORDS_KEY = 'prime_edutech_ca_records';
const DIRTY_CA_RECORDS_KEY = 'prime_edutech_ca_dirty_records';
const DELETED_LESSON_NOTES_KEY = 'prime_cbt_deleted_lesson_note_ids';
const BOOTSTRAPPED_KEY = 'prime_cbt_has_bootstrapped_v1';

interface CloudSyncState {
  hasBootstrapped?: boolean;
  deletedAdminIds?: string[];
  deletedExamIds?: string[];
  deletedStaffIds?: string[];
  deletedClassIds?: string[];
  deletedSubjectIds?: string[];
  deletedStudentIds?: string[];
  deletedSubmissionIds?: string[];
  deletedCaRecordIds?: string[];
  deletedLessonNoteIds?: string[];
  updatedAt?: string;
}

type DeletionField =
  | 'deletedAdminIds'
  | 'deletedExamIds'
  | 'deletedStaffIds'
  | 'deletedClassIds'
  | 'deletedSubjectIds'
  | 'deletedStudentIds'
  | 'deletedSubmissionIds'
  | 'deletedCaRecordIds'
  | 'deletedLessonNoteIds';

const pendingAdminSaves = new Map<string, AdminUser>();
const pendingAdminDeletes = new Set<string>();
const pendingExamSaves = new Map<string, Examination>();
const pendingExamDeletes = new Set<string>();
const pendingStaffSaves = new Map<string, StaffMember>();
const pendingStaffDeletes = new Set<string>();
const pendingClassSaves = new Map<string, SchoolClass>();
const pendingClassDeletes = new Set<string>();
const pendingSubjectSaves = new Map<string, Subject>();
const pendingSubjectDeletes = new Set<string>();
const pendingStudentSaves = new Map<string, Student>();
const pendingStudentDeletes = new Set<string>();
const pendingSubmissionSaves = new Map<string, Submission>();
const pendingSubmissionDeletes = new Set<string>();
const pendingCaRecordSaves = new Map<string, StudentAssessmentRecord>();
const pendingCaRecordDeletes = new Set<string>();
const pendingLessonNoteSaves = new Map<string, LessonNote>();
const pendingLessonNoteDeletes = new Set<string>();

function readDirtyCaRecordsStorage(): Record<string, StudentAssessmentRecord> {
  try {
    const raw = localStorage.getItem(DIRTY_CA_RECORDS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDirtyCaRecordsStorage(mapObj: Record<string, StudentAssessmentRecord>) {
  try {
    const keys = Object.keys(mapObj);
    if (keys.length === 0) {
      localStorage.removeItem(DIRTY_CA_RECORDS_KEY);
      void idbSet(DIRTY_CA_RECORDS_KEY, {});
    } else {
      safeLocalStorageSet(DIRTY_CA_RECORDS_KEY, JSON.stringify(mapObj), 'critical');
      void idbSet(DIRTY_CA_RECORDS_KEY, mapObj);
    }
  } catch {}
}

// Hydrate any unsynced CA records from localStorage & IndexedDB so page refreshes never lose logged scores
(function hydratePendingCaOutbox() {
  try {
    const storedDirty = readDirtyCaRecordsStorage();
    const deletedRaw = localStorage.getItem(DELETED_CA_RECORDS_KEY);
    const deletedSet = deletedRaw ? new Set<string>(JSON.parse(deletedRaw)) : new Set<string>();
    Object.entries(storedDirty).forEach(([id, rec]) => {
      if (rec && id && !deletedSet.has(id)) {
        pendingCaRecordSaves.set(id, rec);
      }
    });
  } catch {}
})();

// =========================================================================
// Persistent Dual-Database Outbox & Bidirectional Reconciler (Cloud SQL <-> Firestore)
// =========================================================================
const DIRTY_ENTITIES_OUTBOX_KEY = 'hwhs_dual_sync_outbox_v1';

interface PersistentEntityOutbox {
  writes: Record<string, Record<string, Record<string, unknown>>>;
  deletes: Record<string, string[]>;
}

const DELETION_FIELD_BY_COLLECTION: Partial<Record<PortalEntityCollection, DeletionField>> = {
  admins: 'deletedAdminIds',
  staff: 'deletedStaffIds',
  students: 'deletedStudentIds',
  classes: 'deletedClassIds',
  subjects: 'deletedSubjectIds',
  examinations: 'deletedExamIds',
  submissions: 'deletedSubmissionIds',
  lesson_notes: 'deletedLessonNoteIds'
};

function readPersistentEntityOutbox(): PersistentEntityOutbox {
  try {
    const raw = localStorage.getItem(DIRTY_ENTITIES_OUTBOX_KEY);
    if (!raw) return { writes: {}, deletes: {} };
    const parsed = JSON.parse(raw) as Partial<PersistentEntityOutbox>;
    return {
      writes: parsed?.writes && typeof parsed.writes === 'object' ? parsed.writes : {},
      deletes: parsed?.deletes && typeof parsed.deletes === 'object' ? parsed.deletes : {}
    };
  } catch {
    return { writes: {}, deletes: {} };
  }
}

function writePersistentEntityOutbox(outbox: PersistentEntityOutbox): void {
  try {
    const hasWrites = Object.values(outbox.writes).some(bucket => bucket && Object.keys(bucket).length > 0);
    const hasDeletes = Object.values(outbox.deletes).some(arr => Array.isArray(arr) && arr.length > 0);
    if (!hasWrites && !hasDeletes) {
      localStorage.removeItem(DIRTY_ENTITIES_OUTBOX_KEY);
      void idbSet(DIRTY_ENTITIES_OUTBOX_KEY, { writes: {}, deletes: {} });
    } else {
      safeLocalStorageSet(DIRTY_ENTITIES_OUTBOX_KEY, JSON.stringify(outbox), 'critical');
      void idbSet(DIRTY_ENTITIES_OUTBOX_KEY, outbox);
    }
  } catch {}
}

function stageEntityForFirestoreSync(
  col: PortalEntityCollection,
  id: string,
  payload: Record<string, unknown>
): void {
  if (!id) return;
  const outbox = readPersistentEntityOutbox();
  if (!outbox.writes[col]) outbox.writes[col] = {};
  outbox.writes[col][id] = payload;
  if (Array.isArray(outbox.deletes[col])) {
    outbox.deletes[col] = outbox.deletes[col].filter(d => d !== id);
    if (outbox.deletes[col].length === 0) delete outbox.deletes[col];
  }
  writePersistentEntityOutbox(outbox);
}

function clearEntityFromFirestoreOutbox(
  col: PortalEntityCollection,
  id: string,
  expectedUpdatedAt?: string
): void {
  if (!id) return;
  const outbox = readPersistentEntityOutbox();
  const bucket = outbox.writes[col];
  if (!bucket || !bucket[id]) return;
  if (
    expectedUpdatedAt &&
    typeof bucket[id].updatedAt === 'string' &&
    bucket[id].updatedAt !== expectedUpdatedAt
  ) {
    return;
  }
  delete bucket[id];
  if (Object.keys(bucket).length === 0) delete outbox.writes[col];
  writePersistentEntityOutbox(outbox);
}

function stageEntityDeleteForFirestoreSync(col: PortalEntityCollection, ids: string[]): void {
  if (!ids || ids.length === 0) return;
  const outbox = readPersistentEntityOutbox();
  const bucket = outbox.writes[col];
  if (bucket) {
    ids.forEach(id => { delete bucket[id]; });
    if (Object.keys(bucket).length === 0) delete outbox.writes[col];
  }
  const existingDeletes = new Set(Array.isArray(outbox.deletes[col]) ? outbox.deletes[col] : []);
  ids.forEach(id => { if (id) existingDeletes.add(id); });
  outbox.deletes[col] = Array.from(existingDeletes);
  writePersistentEntityOutbox(outbox);
}

function clearEntityDeleteFromFirestoreOutbox(col: PortalEntityCollection, ids: string[]): void {
  if (!ids || ids.length === 0) return;
  const idSet = new Set(ids);
  const outbox = readPersistentEntityOutbox();
  const list = outbox.deletes[col];
  if (!Array.isArray(list)) return;
  const remaining = list.filter(id => !idSet.has(id));
  if (remaining.length === 0) delete outbox.deletes[col];
  else outbox.deletes[col] = remaining;
  writePersistentEntityOutbox(outbox);
}

function applyOutboxWritesIntoPendingMaps(outbox: PersistentEntityOutbox): void {
  const applyBucket = <T extends { id?: string }>(
    col: PortalEntityCollection,
    targetMap: Map<string, T>,
    deletedSet: Set<string>
  ) => {
    const bucket = outbox.writes[col];
    if (!bucket) return;
    Object.entries(bucket).forEach(([id, raw]) => {
      if (raw && id && !deletedSet.has(id)) {
        const existing = targetMap.get(id) as unknown as Record<string, unknown> | undefined;
        if (!existing || getEntityTimestampMs(raw) >= getEntityTimestampMs(existing)) {
          targetMap.set(id, { ...raw, id } as unknown as T);
        }
      }
    });
  };

  applyBucket<AdminUser>('admins', pendingAdminSaves, getTombstoneSet(DELETED_ADMINS_KEY));
  applyBucket<StaffMember>('staff', pendingStaffSaves, getTombstoneSet(DELETED_STAFF_KEY));
  applyBucket<Student>('students', pendingStudentSaves, getTombstoneSet(DELETED_STUDENTS_KEY));
  applyBucket<SchoolClass>('classes', pendingClassSaves, getTombstoneSet(DELETED_CLASSES_KEY));
  applyBucket<Subject>('subjects', pendingSubjectSaves, getTombstoneSet(DELETED_SUBJECTS_KEY));
  applyBucket<Examination>('examinations', pendingExamSaves, getDeletedExamIds());
  applyBucket<Submission>('submissions', pendingSubmissionSaves, getTombstoneSet(DELETED_SUBMISSIONS_KEY));
  applyBucket<LessonNote>('lesson_notes', pendingLessonNoteSaves, getTombstoneSet(DELETED_LESSON_NOTES_KEY));

  const settingsBucket = outbox.writes.settings;
  if (settingsBucket?.school) {
    const rawSettings = settingsBucket.school as unknown as SchoolSettings;
    if (!pendingSchoolSettingsSave || getEntityTimestampMs(rawSettings as unknown as Record<string, unknown>) >= getEntityTimestampMs(pendingSchoolSettingsSave as unknown as Record<string, unknown>)) {
      pendingSchoolSettingsSave = rawSettings;
    }
  }
}

(function hydratePersistentEntityOutbox() {
  try {
    applyOutboxWritesIntoPendingMaps(readPersistentEntityOutbox());
    if (typeof window !== 'undefined') {
      void (async () => {
        try {
          const idbOutbox = await idbGet<PersistentEntityOutbox>(DIRTY_ENTITIES_OUTBOX_KEY);
          if (idbOutbox && typeof idbOutbox === 'object') {
            applyOutboxWritesIntoPendingMaps({
              writes: idbOutbox.writes || {},
              deletes: idbOutbox.deletes || {}
            });
          }
        } catch {}
      })();
    }
  } catch {}
})();

export function hasPendingDualSyncOutbox(): boolean {
  if (pendingCaRecordSaves.size > 0 || pendingTermReportSaves.size > 0) return true;
  const outbox = readPersistentEntityOutbox();
  const hasWrites = Object.values(outbox.writes).some(b => b && Object.keys(b).length > 0);
  const hasDeletes = Object.values(outbox.deletes).some(d => Array.isArray(d) && d.length > 0);
  return hasWrites || hasDeletes;
}

export function getPendingDualSyncCount(): number {
  const outbox = readPersistentEntityOutbox();
  let count = pendingCaRecordSaves.size + pendingTermReportSaves.size;
  Object.values(outbox.writes).forEach(b => { if (b) count += Object.keys(b).length; });
  Object.values(outbox.deletes).forEach(d => { if (Array.isArray(d)) count += d.length; });
  return count;
}

let inFlightEntityOutboxFlush: Promise<{ flushed: number; remaining: number; firestoreQuotaBlocked: boolean }> | null = null;

export async function flushDirtyPortalEntitiesToFirestore(): Promise<{
  flushed: number;
  remaining: number;
  firestoreQuotaBlocked: boolean;
}> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { flushed: 0, remaining: getPendingDualSyncCount(), firestoreQuotaBlocked: isFirestoreQuotaExhausted() };
  }
  if (isFirestoreQuotaExhausted()) {
    return { flushed: 0, remaining: getPendingDualSyncCount(), firestoreQuotaBlocked: true };
  }
  if (!canCurrentSessionWriteOrgFirestore()) {
    return { flushed: 0, remaining: getPendingDualSyncCount(), firestoreQuotaBlocked: false };
  }
  if (inFlightEntityOutboxFlush) return inFlightEntityOutboxFlush;

  inFlightEntityOutboxFlush = (async () => {
    let flushed = 0;
    try {
      const outbox = readPersistentEntityOutbox();
      const orderedCollections: PortalEntityCollection[] = [
        'settings', 'classes', 'subjects', 'admins', 'staff', 'students',
        'examinations', 'lesson_notes', 'submissions',
        'attendance_records', 'class_timetables', 'fee_records'
      ];

      for (const col of orderedCollections) {
        if (isFirestoreQuotaExhausted()) break;
        const fsCol = FIRESTORE_COLLECTION_BY_SQL[col];
        const delField = DELETION_FIELD_BY_COLLECTION[col];

        // Flush pending deletes first
        const delIds = Array.isArray(outbox.deletes[col]) ? [...outbox.deletes[col]] : [];
        if (delIds.length > 0) {
          const clearedIds: string[] = [];
          for (const id of delIds) {
            if (isFirestoreQuotaExhausted()) break;
            if (!isValidFirestoreDocId(id)) {
              clearedIds.push(id);
              continue;
            }
            try {
              await deleteDoc(doc(db, fsCol, id));
              if (col === 'examinations') {
                await deleteExamQuestionsSubcollection(id);
              }
              clearedIds.push(id);
              flushed += 1;
            } catch (err) {
              if (reportFirestoreQuotaIfNeeded(err)) break;
            }
          }
          if (clearedIds.length > 0) {
            if (delField && !isFirestoreQuotaExhausted()) {
              await recordCloudDeletion(delField, clearedIds).catch(() => {});
            }
            clearEntityDeleteFromFirestoreOutbox(col, clearedIds);
          }
        }

        // Flush pending writes
        const bucket = outbox.writes[col];
        if (!bucket || Object.keys(bucket).length === 0) continue;
        const entries = Object.entries(bucket);
        const committedIds: Array<{ id: string; updatedAt?: string }> = [];

        for (const [id, raw] of entries) {
          if (isFirestoreQuotaExhausted()) break;
          if (!isValidFirestoreDocId(id)) {
            clearEntityFromFirestoreOutbox(col, id);
            continue;
          }
          const payload = toFirestoreSafeEntityPayload(fsCol, raw, { omitEmptySecrets: true });
          if (!isValidForFirestoreRules(fsCol, payload)) {
            clearEntityFromFirestoreOutbox(col, id);
            continue;
          }
          try {
            await setDoc(doc(db, fsCol, id), payload, { merge: true });
            committedIds.push({ id, updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : undefined });
            flushed += 1;
          } catch (err) {
            if (reportFirestoreQuotaIfNeeded(err)) break;
          }
        }

        committedIds.forEach(({ id, updatedAt }) => {
          clearEntityFromFirestoreOutbox(col, id, updatedAt);
        });
        if (committedIds.length > 0 && delField && !isFirestoreQuotaExhausted()) {
          await clearCloudDeletionsBatch(delField, committedIds.map(c => c.id)).catch(() => {});
        }
      }

      if (!isFirestoreQuotaExhausted() && pendingCaRecordSaves.size > 0) {
        const caRes = await flushDirtyCaRecords().catch(() => ({ flushed: 0, remaining: pendingCaRecordSaves.size, syncedToCloud: false }));
        flushed += caRes.flushed;
      }
      if (!isFirestoreQuotaExhausted() && pendingTermReportSaves.size > 0) {
        const repRes = await flushDirtyTermReports().catch(() => ({ flushed: 0, remaining: pendingTermReportSaves.size, syncedToCloud: false }));
        flushed += repRes.flushed;
      }

      return {
        flushed,
        remaining: getPendingDualSyncCount(),
        firestoreQuotaBlocked: isFirestoreQuotaExhausted()
      };
    } finally {
      inFlightEntityOutboxFlush = null;
    }
  })();

  return inFlightEntityOutboxFlush;
}

export interface DualDatabaseSyncResult {
  syncedToSql: number;
  syncedToFirestore: number;
  queuedForFirestore: number;
  firestoreQuotaBlocked: boolean;
  sqlAvailable: boolean;
}

let inFlightFullDualSync: Promise<DualDatabaseSyncResult> | null = null;

/**
 * Reconciles every institutional collection bidirectionally between Cloud SQL (PostgreSQL) and Firebase Firestore.
 * Safe under Firestore daily quota limits: never loses writes when Firestore is exhausted, never overwrites
 * stored hashed passwords/passcodes, and always converges both databases when both are reachable.
 */
export async function syncCloudSqlAndFirestore(force = false): Promise<DualDatabaseSyncResult> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      syncedToSql: 0,
      syncedToFirestore: 0,
      queuedForFirestore: getPendingDualSyncCount(),
      firestoreQuotaBlocked: isFirestoreQuotaExhausted(),
      sqlAvailable: false
    };
  }
  if (inFlightFullDualSync && !force) return inFlightFullDualSync;

  inFlightFullDualSync = (async (): Promise<DualDatabaseSyncResult> => {
    let syncedToSql = 0;
    let syncedToFirestore = 0;
    const sqlAvailable = await hasCloudSqlPortalSession(getFirebaseIdToken).catch(() => false);

    // 1. Push any local snapshot diffs into Cloud SQL first (and clear dirty outboxes into SQL)
    if (sqlAvailable && canCurrentSessionWriteOrgCloudSql()) {
      await syncDeviceSnapshotToCloudSql(undefined, force).catch(() => {});
    }

    // 2. If forced and currently blocked locally, test whether Firestore quota has reset (e.g. past midnight PT)
    if (force && isFirestoreQuotaExhausted()) {
      await testConnection(true).catch(() => false);
    }

    // 3. Flush durable entity, CA, and TermReport outboxes to Firestore when writable
    if (!isFirestoreQuotaExhausted() && canCurrentSessionWriteOrgFirestore()) {
      const flushRes = await flushDirtyPortalEntitiesToFirestore().catch(() => ({
        flushed: 0,
        remaining: getPendingDualSyncCount(),
        firestoreQuotaBlocked: isFirestoreQuotaExhausted()
      }));
      syncedToFirestore += flushRes.flushed;
    }

    // 4. Only perform full paginated bidirectional reconciliation when explicitly forced by user/admin.
    // Normal logins/mounts skip scanning all 14 Firestore collections so Spark daily quota is never burned.
    if (force && sqlAvailable && !isFirestoreQuotaExhausted() && canCurrentSessionWriteOrgFirestore()) {
      const reconcileCollection = async (
        col: PortalEntityCollection,
        localLookup?: Map<string, Record<string, unknown>>
      ) => {
        if (isFirestoreQuotaExhausted()) return;
        const fsCol = FIRESTORE_COLLECTION_BY_SQL[col];
        const deletionField = DELETION_FIELD_BY_COLLECTION[col];

        const [sqlItems, fsItems] = await Promise.all([
          fetchPortalEntitiesFromCloudSql<Record<string, unknown>>(col, getFirebaseIdToken).catch(() => null),
          col === 'settings'
            ? getDocServerWithFallback(doc(db, 'settings', 'school'), 3500)
                .then(snap => (snap.exists() ? [{ id: 'school', ...(snap.data() as Record<string, unknown>) }] : []))
                .catch(err => {
                  reportFirestoreQuotaIfNeeded(err);
                  return null;
                })
            : fetchPaginatedFirestoreDocs(fsCol).catch(err => {
                reportFirestoreQuotaIfNeeded(err);
                return null;
              })
        ]);

        if (Array.isArray(sqlItems) && Array.isArray(fsItems)) {
          const diff = await mirrorCollectionDiffBetweenDatabases(col, fsItems, sqlItems, {
            force: true,
            localLookup,
            deletionField
          });
          syncedToSql += diff.pushedToSql;
          syncedToFirestore += diff.pushedToFirestore;
        }
      };

      const adminLookup = new Map(readLocalAdminsList().map(a => [a.id, a as unknown as Record<string, unknown>]));
      const staffLookup = new Map(readLocalStaffList().map(s => [s.id, s as unknown as Record<string, unknown>]));
      const studentLookup = new Map(readLocalStudentsList().map(s => [s.id, s as unknown as Record<string, unknown>]));

      // Sync parent entities strictly before dependent entities
      await Promise.all([
        reconcileCollection('settings'),
        reconcileCollection('classes'),
        reconcileCollection('subjects'),
        reconcileCollection('admins', adminLookup),
        reconcileCollection('staff', staffLookup),
        reconcileCollection('students', studentLookup)
      ]);

      await Promise.all([
        reconcileCollection('examinations'),
        reconcileCollection('lesson_notes'),
        reconcileCollection('attendance_records'),
        reconcileCollection('class_timetables'),
        reconcileCollection('fee_records')
      ]);

      await reconcileCollection('submissions');

      // Reconcile paginated CA records & Term Reports across Cloud SQL and Firestore
      if (!isFirestoreQuotaExhausted()) {
        const [sqlCa, fsCaRaw, sqlReports, fsRepRaw] = await Promise.all([
          fetchCaRecordsFromCloudSql({}, getFirebaseIdToken).catch(() => null),
          fetchPaginatedFirestoreDocs('caRecords').catch(() => null),
          fetchTermReportsFromCloudSql({}, getFirebaseIdToken).catch(() => null),
          fetchPaginatedFirestoreDocs('termReports').catch(() => null)
        ]);

        if (Array.isArray(sqlCa) && Array.isArray(fsCaRaw)) {
          const fsCa = fsCaRaw as unknown as StudentAssessmentRecord[];
          const caDiff = await mirrorCaRecordsDiffBetweenDatabases(fsCa, sqlCa, true);
          syncedToSql += caDiff.pushedToSql;
          syncedToFirestore += caDiff.pushedToFirestore;
        }

        if (Array.isArray(sqlReports) && Array.isArray(fsRepRaw)) {
          const fsReps = fsRepRaw as unknown as StudentTermReportData[];
          const repDiff = await mirrorTermReportsDiffBetweenDatabases(fsReps, sqlReports, true);
          syncedToSql += repDiff.pushedToSql;
          syncedToFirestore += repDiff.pushedToFirestore;
        }
      }
    }

    return {
      syncedToSql,
      syncedToFirestore,
      queuedForFirestore: getPendingDualSyncCount(),
      firestoreQuotaBlocked: isFirestoreQuotaExhausted(),
      sqlAvailable
    };
  })();

  try {
    return await inFlightFullDualSync;
  } finally {
    inFlightFullDualSync = null;
  }
}

if (typeof window !== 'undefined') {
  const tryFlushAllOutboxes = () => {
    if (navigator.onLine === false) return;
    if (hasPendingDualSyncOutbox() && !isFirestoreQuotaExhausted() && canCurrentSessionWriteOrgFirestore()) {
      void flushDirtyPortalEntitiesToFirestore().catch(() => {});
    }
  };
  window.addEventListener('online', tryFlushAllOutboxes);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      tryFlushAllOutboxes();
    }
  });
}

function getTombstoneSet(storageKey: string): Set<string> {
  try {
    const raw = localStorage.getItem(storageKey);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch {
    return new Set();
  }
}

function addTombstone(storageKey: string, id: string) {
  try {
    const set = getTombstoneSet(storageKey);
    set.add(id);
    localStorage.setItem(storageKey, JSON.stringify(Array.from(set)));
  } catch {}
}

function addTombstonesBatch(storageKey: string, ids: string[]) {
  try {
    const set = getTombstoneSet(storageKey);
    ids.forEach(id => set.add(id));
    localStorage.setItem(storageKey, JSON.stringify(Array.from(set)));
  } catch {}
}

function removeTombstone(storageKey: string, id: string) {
  try {
    const set = getTombstoneSet(storageKey);
    if (set.has(id)) {
      set.delete(id);
      localStorage.setItem(storageKey, JSON.stringify(Array.from(set)));
    }
  } catch {}
}

function pruneLocalStorageListByIds(storageKey: string, ids: string[]) {
  if (!ids || ids.length === 0) return;
  try {
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        const delSet = new Set(ids);
        localStorage.setItem(
          storageKey,
          JSON.stringify(list.filter((item: any) => item && !delSet.has(item.id)))
        );
      }
    }
  } catch {}
}

function isSchoolBootstrapped(): boolean {
  try {
    return localStorage.getItem(BOOTSTRAPPED_KEY) === 'true';
  } catch {
    return false;
  }
}

function markSchoolBootstrappedLocal() {
  try {
    localStorage.setItem(BOOTSTRAPPED_KEY, 'true');
  } catch {}
}

function broadcastEntitySync(windowEvent: string, channelType: string, detail: any = {}) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(windowEvent, { detail }));
    try {
      const bc = new BroadcastChannel('prime_cbt_sync_channel');
      bc.postMessage({ type: channelType, ...detail, timestamp: Date.now() });
      bc.close();
    } catch {}
  }
}

function applyCloudSyncState(state?: CloudSyncState | null) {
  if (!state) return;
  if (state.hasBootstrapped) {
    markSchoolBootstrappedLocal();
  }
  if (Array.isArray(state.deletedAdminIds) && state.deletedAdminIds.length > 0) {
    const filtered = state.deletedAdminIds.filter(id => !pendingAdminSaves.has(id));
    if (filtered.length > 0) {
      addTombstonesBatch(DELETED_ADMINS_KEY, filtered);
      pruneLocalStorageListByIds(SAVED_ADMINS_KEY, filtered);
    }
  }
  if (Array.isArray(state.deletedExamIds) && state.deletedExamIds.length > 0) {
    const filtered = state.deletedExamIds.filter(id => !pendingExamSaves.has(id));
    if (filtered.length > 0) {
      addTombstonesBatch(DELETED_EXAMS_KEY, filtered);
      pruneLocalStorageListByIds('prime_cbt_saved_examinations', filtered);
    }
  }
  if (Array.isArray(state.deletedStaffIds) && state.deletedStaffIds.length > 0) {
    const filtered = state.deletedStaffIds.filter(id => !pendingStaffSaves.has(id));
    if (filtered.length > 0) {
      addTombstonesBatch(DELETED_STAFF_KEY, filtered);
      pruneLocalStorageListByIds(SAVED_TEACHERS_KEY, filtered);
    }
  }
  if (Array.isArray(state.deletedClassIds) && state.deletedClassIds.length > 0) {
    const filtered = state.deletedClassIds.filter(id => !pendingClassSaves.has(id));
    if (filtered.length > 0) {
      addTombstonesBatch(DELETED_CLASSES_KEY, filtered);
      pruneLocalStorageListByIds(SAVED_CLASSES_KEY, filtered);
    }
  }
  if (Array.isArray(state.deletedSubjectIds) && state.deletedSubjectIds.length > 0) {
    const filtered = state.deletedSubjectIds.filter(id => !pendingSubjectSaves.has(id));
    if (filtered.length > 0) {
      addTombstonesBatch(DELETED_SUBJECTS_KEY, filtered);
      pruneLocalStorageListByIds(SAVED_SUBJECTS_KEY, filtered);
    }
  }
  if (Array.isArray(state.deletedStudentIds) && state.deletedStudentIds.length > 0) {
    const filtered = state.deletedStudentIds.filter(id => !pendingStudentSaves.has(id));
    if (filtered.length > 0) {
      addTombstonesBatch(DELETED_STUDENTS_KEY, filtered);
      pruneLocalStorageListByIds(SAVED_STUDENTS_KEY, filtered);
    }
  }
  if (Array.isArray(state.deletedSubmissionIds) && state.deletedSubmissionIds.length > 0) {
    const filtered = state.deletedSubmissionIds.filter(id => !pendingSubmissionSaves.has(id));
    if (filtered.length > 0) {
      addTombstonesBatch(DELETED_SUBMISSIONS_KEY, filtered);
      pruneLocalStorageListByIds('prime_cbt_submissions', filtered);
    }
  }
  if (Array.isArray(state.deletedCaRecordIds) && state.deletedCaRecordIds.length > 0) {
    const filtered = state.deletedCaRecordIds.filter(id => !pendingCaRecordSaves.has(id));
    if (filtered.length > 0) {
      addTombstonesBatch(DELETED_CA_RECORDS_KEY, filtered);
      pruneLocalStorageListByIds('prime_edutech_ca_records', filtered);
      pruneLocalCaRecordsMapByIds(filtered);
    }
  }
  if (Array.isArray(state.deletedLessonNoteIds) && state.deletedLessonNoteIds.length > 0) {
    const filtered = state.deletedLessonNoteIds.filter(id => !pendingLessonNoteSaves.has(id));
    if (filtered.length > 0) {
      addTombstonesBatch(DELETED_LESSON_NOTES_KEY, filtered);
      pruneLocalStorageListByIds('prime_cbt_saved_lesson_notes', filtered);
    }
  }
}

let cloudSyncStateCache: CloudSyncState | null = null;
let cloudSyncStateFetchedAt = 0;
let inFlightCloudSyncStatePromise: Promise<CloudSyncState | null> | null = null;
const CLOUD_SYNC_STATE_TTL_MS = 120_000;

function invalidateCloudSyncStateCache() {
  cloudSyncStateFetchedAt = 0;
  inFlightCloudSyncStatePromise = null;
}

const collectionSnapshotCache = new Map<string, { snapshot: QuerySnapshot<DocumentData>; fetchedAt: number }>();
const inFlightCollectionQueries = new Map<string, Promise<QuerySnapshot<DocumentData>>>();
const COLLECTION_CACHE_TTL_MS = 120_000;
const COLLECTION_DOC_LIMITS: Record<string, number> = {
  admins: 150,
  teachers: 500,
  classes: 200,
  subjects: 250,
  students: 2000,
  examinations: 500,
  submissions: 1500,
  caRecords: 1500,
  termReports: 800,
  lesson_notes: 500
};

function invalidateCollectionCache(collectionPath?: string) {
  if (collectionPath) {
    collectionSnapshotCache.delete(collectionPath);
    inFlightCollectionQueries.delete(collectionPath);
  } else {
    collectionSnapshotCache.clear();
    inFlightCollectionQueries.clear();
  }
}

async function getDocServerWithFallback(
  ref: DocumentReference<DocumentData>,
  timeoutMs = 3500
): Promise<DocumentSnapshot<DocumentData>> {
  const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (!isOnline) return getDoc(ref);
  if (isFirestoreQuotaExhausted()) return getDocFromCache(ref);
  try {
    return await Promise.race([
      getDocFromServer(ref),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('getDoc timeout')), timeoutMs))
    ]);
  } catch (err) {
    if (reportFirestoreQuotaIfNeeded(err)) {
      throw err;
    }
    return getDoc(ref);
  }
}

async function getDocsServerWithFallback(
  qRef: Query<DocumentData>,
  timeoutMs = 4500
): Promise<QuerySnapshot<DocumentData>> {
  const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
  if (!isOnline) return getDocs(qRef);
  if (isFirestoreQuotaExhausted()) return getDocsFromCache(qRef);
  try {
    return await Promise.race([
      getDocsFromServer(qRef),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('getDocs timeout')), timeoutMs))
    ]);
  } catch (err) {
    if (reportFirestoreQuotaIfNeeded(err)) {
      throw err;
    }
    return getDocs(qRef);
  }
}

async function fetchCloudSyncState(forceServer = false): Promise<CloudSyncState | null> {
  const now = Date.now();
  if (!forceServer && cloudSyncStateCache && now - cloudSyncStateFetchedAt < CLOUD_SYNC_STATE_TTL_MS) {
    return cloudSyncStateCache;
  }
  if (forceServer && cloudSyncStateCache && now - cloudSyncStateFetchedAt < 2500) {
    return cloudSyncStateCache;
  }
  if (isFirestoreQuotaExhausted()) {
    return cloudSyncStateCache;
  }
  if (inFlightCloudSyncStatePromise) {
    return inFlightCloudSyncStatePromise;
  }

  inFlightCloudSyncStatePromise = (async () => {
    try {
      const ref = doc(db, 'settings', 'syncState');
      const snap = forceServer
        ? await getDocServerWithFallback(ref, 3000)
        : await Promise.race([
            getDoc(ref),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('syncState timeout')), 3000))
          ]);
      if (snap.exists()) {
        const data = snap.data() as CloudSyncState;
        applyCloudSyncState(data);
        cloudSyncStateCache = data;
        cloudSyncStateFetchedAt = Date.now();
        return data;
      }
    } catch (err) {
      reportFirestoreQuotaIfNeeded(err);
      console.warn('Cloud syncState fetch notice:', err);
    } finally {
      inFlightCloudSyncStatePromise = null;
    }
    return cloudSyncStateCache;
  })();

  return inFlightCloudSyncStatePromise;
}

async function fetchCollectionAuthoritative(
  collectionPath: string,
  forceServer = false
): Promise<QuerySnapshot<DocumentData>> {
  const now = Date.now();
  if (!forceServer) {
    const cached = collectionSnapshotCache.get(collectionPath);
    if (cached && now - cached.fetchedAt < COLLECTION_CACHE_TTL_MS) {
      return cached.snapshot;
    }
    const existingFlight = inFlightCollectionQueries.get(collectionPath);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const colRef = collection(db, collectionPath);
  const maxLimit = COLLECTION_DOC_LIMITS[collectionPath] || 1000;
  const boundedQ = query(colRef, limit(maxLimit));

  // Once the daily quota is exhausted, never issue a server-capable collection read.
  // Use only the in-memory Firestore cache; if it is empty, surface an empty cache
  // result rather than repeatedly retrying the exhausted server quota.
  if (isFirestoreQuotaExhausted()) {
    const cached = collectionSnapshotCache.get(collectionPath);
    if (cached) return cached.snapshot;
    const cachedOnly = await getDocsFromCache(boundedQ);
    collectionSnapshotCache.set(collectionPath, { snapshot: cachedOnly, fetchedAt: Date.now() });
    return cachedOnly;
  }

  const loadPromise = (async (): Promise<QuerySnapshot<DocumentData>> => {
    try {
      const snap = forceServer
        ? await getDocsServerWithFallback(boundedQ, 3500)
        : await Promise.race([
            getDocs(boundedQ),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error(`collection ${collectionPath} timeout`)), 3500)
            )
          ]);
      collectionSnapshotCache.set(collectionPath, { snapshot: snap, fetchedAt: Date.now() });
      return snap;
    } catch (err) {
      reportFirestoreQuotaIfNeeded(err);
      throw err;
    } finally {
      inFlightCollectionQueries.delete(collectionPath);
    }
  })();

  if (!forceServer) {
    inFlightCollectionQueries.set(collectionPath, loadPromise);
  }
  return loadPromise;
}

async function recordCloudDeletion(field: DeletionField, ids: string[]): Promise<void> {
  if (!ids || ids.length === 0) return;
  markSchoolBootstrappedLocal();
  invalidateCloudSyncStateCache();
  try {
    await setDoc(
      doc(db, 'settings', 'syncState'),
      {
        hasBootstrapped: true,
        [field]: arrayUnion(...ids),
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    );
  } catch (err) {
    reportFirestoreQuotaIfNeeded(err);
    console.warn(`Cloud tombstone sync warning (${field}):`, err);
  }
}

async function clearCloudDeletion(field: DeletionField, id: string): Promise<void> {
  if (!id) return;
  markSchoolBootstrappedLocal();
  invalidateCloudSyncStateCache();
  try {
    await setDoc(
      doc(db, 'settings', 'syncState'),
      {
        hasBootstrapped: true,
        [field]: arrayRemove(id),
        updatedAt: new Date().toISOString()
      },
      { merge: true }
    );
  } catch (err) {
    reportFirestoreQuotaIfNeeded(err);
    console.warn(`Cloud tombstone clear warning (${field}):`, err);
  }
}

async function clearCloudDeletionsBatch(field: DeletionField, ids: string[]): Promise<void> {
  if (!ids || ids.length === 0) return;
  markSchoolBootstrappedLocal();
  invalidateCloudSyncStateCache();
  try {
    for (let i = 0; i < ids.length; i += 400) {
      const chunk = ids.slice(i, i + 400);
      await setDoc(
        doc(db, 'settings', 'syncState'),
        {
          hasBootstrapped: true,
          [field]: arrayRemove(...chunk),
          updatedAt: new Date().toISOString()
        },
        { merge: true }
      );
    }
  } catch (err) {
    reportFirestoreQuotaIfNeeded(err);
    console.warn(`Cloud batch tombstone clear warning (${field}):`, err);
  }
}

let syncStateUnsub: (() => void) | null = null;
let syncStateSubscribers = 0;
let lastSyncSignatureByField: Record<string, string> = {};

function retainSyncStateListener(): () => void {
  if (getStoredPortalApiToken()) {
    return () => {};
  }
  syncStateSubscribers++;
  if (!syncStateUnsub) {
    syncStateUnsub = attachGuardedSnapshot(() =>
      onSnapshot(
        doc(db, 'settings', 'syncState'),
        { includeMetadataChanges: false },
        snap => {
          if (!snap.exists()) return;
          const syncData = snap.data() as CloudSyncState;
          cloudSyncStateCache = syncData;
          cloudSyncStateFetchedAt = Date.now();
          applyCloudSyncState(syncData);
          if (typeof window !== 'undefined') {
            const pairs: Array<[DeletionField, string]> = [
              ['deletedAdminIds', 'adminsUpdated'],
              ['deletedExamIds', 'prime_cbt_exams_updated'],
              ['deletedStaffIds', 'staffUpdated'],
              ['deletedClassIds', 'classesUpdated'],
              ['deletedSubjectIds', 'subjectsUpdated'],
              ['deletedStudentIds', 'studentsUpdated'],
              ['deletedCaRecordIds', 'caRecordsUpdated'],
              ['deletedLessonNoteIds', 'lessonNotesUpdated']
            ];
            pairs.forEach(([field, eventName]) => {
              const sig = JSON.stringify(syncData[field] || []);
              if (lastSyncSignatureByField[field] !== undefined && lastSyncSignatureByField[field] !== sig) {
                window.dispatchEvent(new CustomEvent(eventName, { detail: { type: 'SYNC_STATE' } }));
              }
              lastSyncSignatureByField[field] = sig;
            });
          }
        },
        err => {
          reportFirestoreQuotaIfNeeded(err);
          console.warn('SyncState listener fallback:', err);
        }
      )
    );
  }

  return () => {
    syncStateSubscribers = Math.max(0, syncStateSubscribers - 1);
    if (syncStateSubscribers === 0 && syncStateUnsub) {
      try {
        syncStateUnsub();
      } catch {}
      syncStateUnsub = null;
    }
  };
}

// =========================================================================
// Faculty & Staff Management (Authoritative Cloud Sync + Offline Cache)
// =========================================================================
const pickNewerStaff = (existing: StaffMember | undefined, incoming: StaffMember): StaffMember => {
  if (!existing) return incoming;
  const tExisting = new Date(existing.updatedAt || existing.createdAt || 0).getTime() || 0;
  const tIncoming = new Date(incoming.updatedAt || incoming.createdAt || 0).getTime() || 0;
  if (tIncoming > tExisting) {
    return {
      ...existing,
      ...incoming,
      password: incoming.password || existing.password
    };
  }
  if (tExisting > tIncoming) {
    return {
      ...incoming,
      ...existing,
      password: existing.password || incoming.password
    };
  }
  return {
    ...existing,
    ...incoming,
    password: incoming.password || existing.password
  };
};

function readLocalStaffList(): StaffMember[] {
  const deleted = getTombstoneSet(DELETED_STAFF_KEY);
  try {
    const local = localStorage.getItem(SAVED_TEACHERS_KEY);
    if (local) {
      const parsed = JSON.parse(local);
      if (Array.isArray(parsed)) {
        return parsed.filter((s: StaffMember) => s && s.id && !deleted.has(s.id) && !pendingStaffDeletes.has(s.id));
      }
    }
  } catch {}
  if (isSchoolBootstrapped()) return [];
  return DEFAULT_STAFF.filter(s => !deleted.has(s.id) && !pendingStaffDeletes.has(s.id));
}

function writeLocalStaffList(list: StaffMember[]) {
  try {
    localStorage.setItem(SAVED_TEACHERS_KEY, JSON.stringify(list));
  } catch {}
}

const normalizeStaffRecord = (staff: StaffMember): StaffMember => ({
  ...staff,
  assignedSubjectIds: Array.isArray(staff.assignedSubjectIds) ? staff.assignedSubjectIds : [],
  assignedSubjectNames: Array.isArray(staff.assignedSubjectNames) ? staff.assignedSubjectNames : [],
  assignedClasses: Array.isArray(staff.assignedClasses) ? staff.assignedClasses : []
});

export async function fetchStaffMembers(forceServer = false): Promise<StaffMember[]> {
  const path = 'teachers';
  const mergedMap = new Map<string, StaffMember>();
  const deleted = getTombstoneSet(DELETED_STAFF_KEY);

  try {
    const sqlStaff = await fetchPortalEntitiesFromCloudSql<StaffMember>('staff', getFirebaseIdToken).catch(() => null);
    const snapshot =
      !Array.isArray(sqlStaff) && !isFirestoreQuotaExhausted()
        ? await fetchCollectionAuthoritative(path, forceServer).catch(() => null)
        : null;

    const localBefore = readLocalStaffList();
    if (!Array.isArray(sqlStaff) && !(snapshot && !snapshot.metadata.fromCache)) {
      localBefore.forEach(s => {
        if (!deleted.has(s.id) && !pendingStaffDeletes.has(s.id)) mergedMap.set(s.id, normalizeStaffRecord(s));
      });
    } else {
      localBefore.forEach(s => {
        if (!deleted.has(s.id) && !pendingStaffDeletes.has(s.id) && s.password) {
          mergedMap.set(s.id, normalizeStaffRecord(s));
        }
      });
    }

    const fsRaw: StaffMember[] = [];
    if (Array.isArray(sqlStaff)) {
      sqlStaff.forEach(ss => {
        if (!ss?.id || deleted.has(ss.id) || pendingStaffDeletes.has(ss.id)) return;
        mergedMap.set(ss.id, normalizeStaffRecord(pickNewerStaff(mergedMap.get(ss.id), ss)));
      });
    }

    if (snapshot) {
      snapshot.forEach(docSnap => {
        if (deleted.has(docSnap.id) || pendingStaffDeletes.has(docSnap.id)) return;
        const fStaff = { id: docSnap.id, ...docSnap.data() } as StaffMember;
        fsRaw.push(fStaff);
        mergedMap.set(fStaff.id, normalizeStaffRecord(pickNewerStaff(mergedMap.get(fStaff.id), fStaff)));
      });
    }

    pendingStaffSaves.forEach((pStaff, id) => {
      if (!deleted.has(id) && !pendingStaffDeletes.has(id)) {
        mergedMap.set(id, normalizeStaffRecord(pickNewerStaff(mergedMap.get(id), pStaff)));
      }
    });

    const hasRemoteSource = Array.isArray(sqlStaff) || Boolean(snapshot && !snapshot.metadata.fromCache);
    if (mergedMap.size === 0 && !hasRemoteSource) {
      DEFAULT_STAFF.filter(s => !deleted.has(s.id)).forEach(s => mergedMap.set(s.id, normalizeStaffRecord(s)));
    }

    if (snapshot && !snapshot.metadata.fromCache && Array.isArray(sqlStaff)) {
      const localLookup = new Map(localBefore.map(s => [s.id, s as unknown as Record<string, unknown>]));
      void mirrorCollectionDiffBetweenDatabases(
        'staff',
        fsRaw as unknown as Array<Record<string, unknown>>,
        sqlStaff as unknown as Array<Record<string, unknown>>,
        { force: forceServer, localLookup, deletionField: 'deletedStaffIds' }
      ).catch(() => {});
    }
  } catch (error) {
    console.warn('Fallback to cached staff roster:', error);
    readLocalStaffList().forEach(s => {
      if (!deleted.has(s.id) && !pendingStaffDeletes.has(s.id)) mergedMap.set(s.id, normalizeStaffRecord(s));
    });
    pendingStaffSaves.forEach((pStaff, id) => {
      if (!deleted.has(id) && !pendingStaffDeletes.has(id)) {
        mergedMap.set(id, normalizeStaffRecord(pickNewerStaff(mergedMap.get(id), pStaff)));
      }
    });
    if (mergedMap.size === 0) {
      DEFAULT_STAFF.filter(s => !deleted.has(s.id)).forEach(s => mergedMap.set(s.id, normalizeStaffRecord(s)));
    }
  }

  const finalStaff = Array.from(mergedMap.values()).map(normalizeStaffRecord);
  writeLocalStaffList(finalStaff);
  return finalStaff;
}

export async function saveStaffMember(staff: StaffMember): Promise<StaffMember> {
  const path = `teachers/${staff.id}`;
  pendingStaffDeletes.delete(staff.id);
  removeTombstone(DELETED_STAFF_KEY, staff.id);

  const existingLocal = readLocalStaffList().find(s => s.id === staff.id);
  const normalizedUniqueId =
    staff.uniqueId && staff.uniqueId.trim() !== ''
      ? staff.uniqueId.trim().toUpperCase()
      : existingLocal?.uniqueId || generateStaffUniqueId();

  const resolvedRawPassword =
    typeof staff.password === 'string' && staff.password.trim() !== ''
      ? staff.password.trim()
      : (existingLocal?.password?.trim() || '');
  const hashedPassword = resolvedRawPassword ? await hashSecret(resolvedRawPassword) : '';

  const staffDraft: StaffMember = {
    ...existingLocal,
    ...staff,
    uniqueId: normalizedUniqueId,
    assignedSubjectIds: Array.isArray(staff.assignedSubjectIds) ? staff.assignedSubjectIds : [],
    assignedSubjectNames: Array.isArray(staff.assignedSubjectNames) ? staff.assignedSubjectNames : [],
    assignedClasses: Array.isArray(staff.assignedClasses) ? staff.assignedClasses : [],
    updatedAt: new Date().toISOString()
  };
  if (hashedPassword) {
    staffDraft.password = hashedPassword;
  } else {
    delete staffDraft.password;
  }
  const cleanStaff = sanitizeFirestoreData<StaffMember>(staffDraft);
  const fsPayload = toFirestoreSafeEntityPayload('teachers', cleanStaff as unknown as Record<string, unknown>, {
    omitEmptySecrets: true
  });

  pendingStaffSaves.set(cleanStaff.id, cleanStaff);
  stageEntityForFirestoreSync('staff', cleanStaff.id, fsPayload);

  // 1. Update local cache immediately
  try {
    const list = readLocalStaffList();
    const idx = list.findIndex(s => s.id === cleanStaff.id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...cleanStaff };
    } else {
      list.unshift(cleanStaff);
    }
    writeLocalStaffList(list);
  } catch {}

  invalidateCollectionCache('teachers');
  // 2. Broadcast real-time update immediately across portals & tabs
  broadcastEntitySync('staffUpdated', 'STAFF_UPDATED', { staff: cleanStaff, staffId: cleanStaff.id });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'staff',
    [cleanStaff as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const mirrorToFirestore = () =>
    Promise.all([
      setDoc(doc(db, 'teachers', cleanStaff.id), fsPayload, { merge: true }),
      clearCloudDeletion('deletedStaffIds', cleanStaff.id)
    ]).then(() => {
      clearEntityFromFirestoreOutbox('staff', cleanStaff.id, cleanStaff.updatedAt);
      const curr = pendingStaffSaves.get(cleanStaff.id);
      if (curr && curr.updatedAt === cleanStaff.updatedAt) {
        pendingStaffSaves.delete(cleanStaff.id);
      }
    });

  if (sqlSaved) {
    const curr = pendingStaffSaves.get(cleanStaff.id);
    if (curr && curr.updatedAt === cleanStaff.updatedAt) {
      pendingStaffSaves.delete(cleanStaff.id);
    }
    runFirestoreMirrorBackground(mirrorToFirestore, OperationType.WRITE, path);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorToFirestore(), OperationType.WRITE, path);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving staff profile');
  }

  return cleanStaff;
}

export async function deleteStaffMember(staffId: string): Promise<void> {
  const path = `teachers/${staffId}`;
  pendingStaffSaves.delete(staffId);
  pendingStaffDeletes.add(staffId);
  addTombstone(DELETED_STAFF_KEY, staffId);
  stageEntityDeleteForFirestoreSync('staff', [staffId]);

  try {
    const list = readLocalStaffList().filter(s => s.id !== staffId);
    writeLocalStaffList(list);
  } catch {}

  invalidateCollectionCache('teachers');
  broadcastEntitySync('staffUpdated', 'STAFF_UPDATED', { staffId, deleted: true });

  const sqlDeleted = await deletePortalEntityInCloudSql('staff', staffId, getFirebaseIdToken).catch(() => false);

  const mirrorDelete = () =>
    Promise.all([
      deleteDoc(doc(db, 'teachers', staffId)),
      recordCloudDeletion('deletedStaffIds', [staffId])
    ])
      .then(() => {
        clearEntityDeleteFromFirestoreOutbox('staff', [staffId]);
      })
      .finally(() => {
        pendingStaffDeletes.delete(staffId);
      });

  if (sqlDeleted) {
    pendingStaffDeletes.delete(staffId);
    runFirestoreMirrorBackground(mirrorDelete, OperationType.DELETE, path);
  } else {
    let fbDeleted = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorDelete(), OperationType.DELETE, path);
        fbDeleted = true;
      } catch {}
    } else {
      pendingStaffDeletes.delete(staffId);
    }
    assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting staff member');
  }
}

export function subscribeStaffMembers(callback: (staff: StaffMember[]) => void): () => void {
  let firestoreList: StaffMember[] = [];
  let hasServerSnapshot = false;
  let hasAnyRemote = false;

  const emitMerged = () => {
    const deleted = getTombstoneSet(DELETED_STAFF_KEY);
    const merged = new Map<string, StaffMember>();

    if (!hasServerSnapshot) {
      readLocalStaffList().forEach(s => {
        if (!deleted.has(s.id) && !pendingStaffDeletes.has(s.id)) merged.set(s.id, normalizeStaffRecord(s));
      });
    }

    if (hasAnyRemote) {
      firestoreList.forEach(fs => {
        if (!deleted.has(fs.id) && !pendingStaffDeletes.has(fs.id)) {
          merged.set(fs.id, normalizeStaffRecord(pickNewerStaff(merged.get(fs.id), fs)));
        }
      });
    }

    pendingStaffSaves.forEach((pStaff, id) => {
      if (!deleted.has(id) && !pendingStaffDeletes.has(id)) {
        merged.set(id, normalizeStaffRecord(pickNewerStaff(merged.get(id), pStaff)));
      }
    });

    const result = Array.from(merged.values());
    writeLocalStaffList(result);
    callback(result);
  };

  // Immediate local emit
  emitMerged();

  const hasSqlToken = Boolean(getStoredPortalApiToken());
  const refreshFromSql = () => {
    if (!getStoredPortalApiToken()) return;
    void fetchStaffMembers(false).then(list => callback(list)).catch(() => {});
  };

  let releaseSyncState: () => void = () => {};
  let unsubFirestore: () => void = () => {};

  if (hasSqlToken) {
    refreshFromSql();
  } else {
    releaseSyncState = retainSyncStateListener();
    unsubFirestore = attachGuardedSnapshot(() =>
      onSnapshot(
        query(collection(db, 'teachers'), limit(500)),
        { includeMetadataChanges: false },
        snapshot => {
          hasAnyRemote = true;
          if (!snapshot.metadata.fromCache) {
            hasServerSnapshot = true;
          }
          const remote: StaffMember[] = [];
          snapshot.forEach(docSnap => {
            remote.push({ id: docSnap.id, ...docSnap.data() } as StaffMember);
          });
          firestoreList = remote;
          emitMerged();
        },
        err => {
          reportFirestoreQuotaIfNeeded(err);
          console.warn('Staff snapshot listener fallback:', err);
        }
      )
    );
  }

  const onSync = (ev?: Event) => {
    const detail = (ev as CustomEvent<{ fromSse?: boolean }> | undefined)?.detail;
    if (detail?.fromSse && getStoredPortalApiToken()) {
      refreshFromSql();
    } else {
      emitMerged();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('staffUpdated', onSync);
    window.addEventListener('storage', onSync);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.type === 'STAFF_UPDATED') emitMerged();
    };
  } catch {}

  return () => {
    releaseSyncState();
    if (unsubFirestore) unsubFirestore();
    if (typeof window !== 'undefined') {
      window.removeEventListener('staffUpdated', onSync);
      window.removeEventListener('storage', onSync);
    }
    if (bc) {
      try { bc.close(); } catch {}
    }
  };
}

export interface StaffAuthResult {
  success: boolean;
  staff?: StaffMember;
  error?: string;
  requiresPassword?: boolean;
  isFirstTime?: boolean;
}

// Teacher Authentication via Unique Staff ID or Registered Email & Optional Password
export async function authenticateStaffWithCredentials(
  rawInput: string,
  providedPassword?: string
): Promise<StaffAuthResult> {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { success: false, error: 'Please enter your unique Staff ID or registered Email address.' };
  }

  const cleanUpper = trimmed.toUpperCase();
  const cleanLower = trimmed.toLowerCase();
  const rateKey = `teacher:${cleanLower}`;
  const rateState = checkLoginRateLimit(rateKey);
  if (!rateState.allowed) {
    return {
      success: false,
      error: `Too many failed faculty login attempts. Please wait ${rateState.remainingSeconds} seconds before retrying.`
    };
  }

  let localOrFbStaff: StaffMember | null = null;
  const path = 'teachers';

  // 1. Check local cache first for passwordless mismatch guard
  try {
    const list = readLocalStaffList();
    localOrFbStaff = list.find(
      s => (s.uniqueId && s.uniqueId.toUpperCase() === cleanUpper) ||
           (s.email && s.email.toLowerCase() === cleanLower)
    ) || null;
  } catch {}

  // 2. Call authoritative Cloud SQL login FIRST (zero Firestore reads on SQL hit)
  const sqlLogin = await loginPortalToCloudSql(
    { role: 'teacher', identifier: trimmed, password: providedPassword },
    noFirebaseToken
  );

  // Only look up Firestore when Cloud SQL could not authenticate or find the profile
  const firestoreLookup = async (): Promise<StaffMember | null> => {
    if (isFirestoreQuotaExhausted()) return null;
    try {
      const qCode = query(collection(db, path), where('uniqueId', '==', cleanUpper));
      const snapCode = await Promise.race([
        getDocs(qCode),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('teacher lookup timeout')), 2500))
      ]);
      if (!snapCode.empty) {
        const docSnap = snapCode.docs[0];
        return { ...(docSnap.data() as StaffMember), id: docSnap.id };
      }
      const qEmail = query(collection(db, path), where('email', '==', cleanLower));
      const snapEmail = await Promise.race([
        getDocs(qEmail),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('teacher email timeout')), 2500))
      ]);
      if (!snapEmail.empty) {
        const docSnap = snapEmail.docs[0];
        return { ...(docSnap.data() as StaffMember), id: docSnap.id };
      }
    } catch (err) {
      reportFirestoreQuotaIfNeeded(err);
      console.warn('Teacher lookup from Firestore failed, using Cloud SQL & local staff:', err);
    }
    return null;
  };

  if (!sqlLogin.ok && !sqlLogin.requiresPassword && sqlLogin.httpStatus !== 403) {
    const remoteFbStaff = await firestoreLookup();
    if (remoteFbStaff) {
      localOrFbStaff = pickNewerStaff(localOrFbStaff || undefined, remoteFbStaff);
    }
  }

  if (sqlLogin.httpStatus === 403) {
    return {
      success: false,
      error: sqlLogin.error || 'Your faculty account is currently suspended. Please contact the institutional administrator.'
    };
  }

  // Case A: Cloud SQL accepted the teacher login
  if (sqlLogin.ok && sqlLogin.staff) {
    const merged = normalizeStaffRecord(
      localOrFbStaff
        ? { ...localOrFbStaff, ...sqlLogin.staff, password: localOrFbStaff.password }
        : sqlLogin.staff
    );

    if (merged.status !== 'active') {
      return {
        success: false,
        error: `Your faculty account is currently marked as ${merged.status}. Please contact the institutional administrator.`
      };
    }

    // Never allow a Cloud SQL passwordless response to bypass a locally/Firestore stored password
    if (sqlLogin.hasPassword === false && merged.password && merged.password.trim().length > 0) {
      if (!providedPassword || !providedPassword.trim()) {
        return {
          success: false,
          requiresPassword: true,
          error: 'Please enter your account password to verify your login.'
        };
      }
      const localCheck = await verifySecret(providedPassword.trim(), merged.password);
      if (!localCheck.valid) {
        const attempt = recordFailedLoginAttempt(rateKey);
        return {
          success: false,
          requiresPassword: true,
          error: attempt.locked
            ? `Too many incorrect attempts. Sign-in temporarily locked for ${attempt.remainingSeconds} seconds.`
            : 'Incorrect security password. Please re-enter your password.'
        };
      }
    }

    const hydratedStaff: StaffMember =
      sqlLogin.hasPassword && providedPassword && providedPassword.trim()
        ? { ...merged, password: merged.password || (await hashSecret(providedPassword.trim())) }
        : merged;

    clearLoginRateLimit(rateKey);
    void syncDeviceSnapshotToCloudSql('teacher');
    const hadAnyPassword = Boolean(sqlLogin.hasPassword || (hydratedStaff.password && hydratedStaff.password.trim()));
    void recordSecurityAuditLog({
      actorId: hydratedStaff.uniqueId || hydratedStaff.id,
      actorName: hydratedStaff.fullName,
      actorRole: 'teacher',
      action: hadAnyPassword ? 'Teacher Signed In' : 'Teacher First-Time Sign-In',
      category: 'auth',
      severity: 'info',
      targetLabel: hydratedStaff.uniqueId,
      details: hadAnyPassword
        ? `${hydratedStaff.fullName} signed in with Staff ID/Email and Password.`
        : `${hydratedStaff.fullName} signed in with Staff ID (${hydratedStaff.uniqueId}); custom password not yet set.`
    });
    return {
      success: true,
      staff: hydratedStaff,
      isFirstTime: !hadAnyPassword
    };
  }

  // Case B: Cloud SQL rejected because password is missing or wrong
  if (sqlLogin.requiresPassword) {
    if (!providedPassword || !providedPassword.trim()) {
      return {
        success: false,
        requiresPassword: true,
        error: 'Please enter your account password to verify your login.'
      };
    }

    // Check if local/Firestore holds a newer password that matches before failing
    if (localOrFbStaff?.password && localOrFbStaff.password.trim()) {
      const localCheck = await verifySecret(providedPassword.trim(), localOrFbStaff.password);
      if (localCheck.valid) {
        clearLoginRateLimit(rateKey);
        const migrated = localCheck.needsMigration
          ? await hashSecret(providedPassword.trim())
          : localOrFbStaff.password;
        const verifiedStaff = normalizeStaffRecord({ ...localOrFbStaff, password: migrated });
        await savePortalEntitiesToCloudSql(
          'staff',
          [verifiedStaff as unknown as { id: string } & Record<string, unknown>],
          noFirebaseToken
        ).catch(() => false);
        await loginPortalToCloudSql(
          { role: 'teacher', identifier: trimmed, password: providedPassword.trim() },
          noFirebaseToken
        );
        void syncDeviceSnapshotToCloudSql('teacher');
        return { success: true, staff: verifiedStaff };
      }
    }

    const attempt = recordFailedLoginAttempt(rateKey);
    return {
      success: false,
      requiresPassword: true,
      error: attempt.locked
        ? `Too many incorrect attempts. Sign-in temporarily locked for ${attempt.remainingSeconds} seconds.`
        : (sqlLogin.error || 'Incorrect security password. Please re-enter your password.')
    };
  }

  // Case C: Fallback when Cloud SQL couldn't verify (offline, transient, or unsynced new local/Firestore teacher).
  // A 401 "Staff profile not found" means the server-side roster has no copy of this
  // teacher; it does NOT prove the supplied credentials are invalid. During Firestore
  // quota exhaustion, allow the already-cached local staff profile to authenticate.
  const serverRosterMissingTeacher =
    sqlLogin.httpStatus === 401 &&
    !sqlLogin.requiresPassword &&
    /staff profile not found/i.test(sqlLogin.error || '');
  let matchedStaff = localOrFbStaff ? normalizeStaffRecord(localOrFbStaff) : null;
  if (!matchedStaff && (!sqlLogin.httpStatus || serverRosterMissingTeacher)) {
    const deleted = getTombstoneSet(DELETED_STAFF_KEY);
    const fallbackDefault = DEFAULT_STAFF.find(
      s => !deleted.has(s.id) &&
           ((s.uniqueId && s.uniqueId.toUpperCase() === cleanUpper) ||
            (s.email && s.email.toLowerCase() === cleanLower))
    );
    if (fallbackDefault) {
      matchedStaff = normalizeStaffRecord({ ...fallbackDefault });
    }
  }

  if (!matchedStaff) {
    const attempt = recordFailedLoginAttempt(rateKey);
    void recordSecurityAuditLog({
      actorId: cleanLower,
      actorName: trimmed,
      actorRole: 'anonymous',
      action: 'Teacher Login Not Found',
      category: 'auth',
      severity: attempt.locked ? 'critical' : 'warning',
      targetLabel: trimmed,
      details: `Unmatched staff login attempt for "${trimmed}".`
    });
    const quotaHint = isFirestoreQuotaExhausted()
      ? ' If an admin added this profile on another device after the daily cloud read limit was reached, ask them to open the Admin Console once to finish syncing.'
      : '';
    return {
      success: false,
      error: `Access Denied: Staff ID or Email "${trimmed}" was not found in the faculty database.${quotaHint}`
    };
  }

  if (matchedStaff.status !== 'active') {
    return {
      success: false,
      error: `Your faculty account is currently marked as ${matchedStaff.status}. Please contact the institutional administrator.`
    };
  }

  if (matchedStaff.password && matchedStaff.password.trim().length > 0) {
    if (!providedPassword || providedPassword.trim().length === 0) {
      return {
        success: false,
        requiresPassword: true,
        error: 'Please enter your account password to verify your login.'
      };
    }
    const check = await verifySecret(providedPassword.trim(), matchedStaff.password);
    if (!check.valid) {
      const attempt = recordFailedLoginAttempt(rateKey);
      void recordSecurityAuditLog({
        actorId: matchedStaff.uniqueId || matchedStaff.id,
        actorName: matchedStaff.fullName,
        actorRole: 'teacher',
        action: 'Teacher Password Mismatch',
        category: 'auth',
        severity: attempt.locked ? 'critical' : 'warning',
        targetLabel: matchedStaff.uniqueId,
        details: `Failed password attempt #${attempt.failures} on faculty account ${matchedStaff.fullName}.`
      });
      return {
        success: false,
        requiresPassword: true,
        error: attempt.locked
          ? `Too many incorrect attempts. Sign-in temporarily locked for ${attempt.remainingSeconds} seconds.`
          : 'Incorrect security password. Please re-enter your password.'
      };
    }
    clearLoginRateLimit(rateKey);
    if (check.needsMigration) {
      const migrated = await hashSecret(providedPassword.trim());
      updateTeacherProfile(matchedStaff.id, { password: migrated }).catch(() => {});
      matchedStaff = { ...matchedStaff, password: migrated };
    }
    await loginPortalToCloudSql(
      { role: 'teacher', identifier: trimmed, password: providedPassword },
      noFirebaseToken
    );
    void syncDeviceSnapshotToCloudSql('teacher');
    void recordSecurityAuditLog({
      actorId: matchedStaff.uniqueId || matchedStaff.id,
      actorName: matchedStaff.fullName,
      actorRole: 'teacher',
      action: 'Teacher Signed In',
      category: 'auth',
      severity: 'info',
      targetLabel: matchedStaff.uniqueId,
      details: `${matchedStaff.fullName} signed in with Staff ID/Email and Password.`
    });
    return { success: true, staff: matchedStaff };
  }

  clearLoginRateLimit(rateKey);
  await loginPortalToCloudSql(
    { role: 'teacher', identifier: trimmed, password: providedPassword },
    noFirebaseToken
  );
  void syncDeviceSnapshotToCloudSql('teacher');
  void recordSecurityAuditLog({
    actorId: matchedStaff.uniqueId || matchedStaff.id,
    actorName: matchedStaff.fullName,
    actorRole: 'teacher',
    action: 'Teacher First-Time Sign-In',
    category: 'auth',
    severity: 'info',
    targetLabel: matchedStaff.uniqueId,
    details: `${matchedStaff.fullName} signed in with Staff ID (${matchedStaff.uniqueId}); custom password not yet set.`
  });

  return {
    success: true,
    staff: matchedStaff,
    isFirstTime: true
  };
}

export async function signInTeacherWithGoogle(): Promise<StaffAuthResult> {
  try {
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    const cred = await signInWithPopup(auth, googleProvider);
    const email = (cred.user.email || '').trim().toLowerCase();
    if (!email || !cred.user.emailVerified) {
      await fbSignOut(auth).catch(() => {});
      return {
        success: false,
        error: 'Verified Google email address is required to access the Faculty Portal.'
      };
    }

    const sqlLogin = await loginPortalToCloudSql({ role: 'teacher', identifier: email }, getFirebaseIdToken);
    if (sqlLogin.httpStatus === 403) {
      await fbSignOut(auth).catch(() => {});
      clearCloudSqlPortalSession();
      return {
        success: false,
        error: sqlLogin.error || 'Your faculty account is currently suspended.'
      };
    }

    let matched: StaffMember | null = sqlLogin.ok && sqlLogin.staff ? normalizeStaffRecord(sqlLogin.staff) : null;
    if (!matched && !isFirestoreQuotaExhausted()) {
      try {
        const qEmail = query(collection(db, 'teachers'), where('email', '==', email));
        const snap = await getDocsServerWithFallback(qEmail, 3000);
        if (snap && !snap.empty) {
          const d = snap.docs[0];
          matched = normalizeStaffRecord({ ...(d.data() as StaffMember), id: d.id });
        }
      } catch (err) {
        reportFirestoreQuotaIfNeeded(err);
      }
    }
    if (!matched) {
      const staff = await fetchStaffMembers();
      const found = staff.find(s => s.email.trim().toLowerCase() === email) || null;
      matched = found ? normalizeStaffRecord(found) : null;
    }

    if (!matched) {
      await fbSignOut(auth).catch(() => {});
      clearCloudSqlPortalSession();
      return {
        success: false,
        error: `Google account "${email}" is not linked to any active Faculty Staff profile.`
      };
    }

    if (matched.status !== 'active') {
      await fbSignOut(auth).catch(() => {});
      clearCloudSqlPortalSession();
      return {
        success: false,
        error: `Faculty account "${matched.fullName}" is currently marked as ${matched.status}.`
      };
    }

    clearLoginRateLimit(`teacher:${email}`);
    void syncDeviceSnapshotToCloudSql('teacher');
    void recordSecurityAuditLog({
      actorId: matched.uniqueId || matched.id,
      actorName: matched.fullName,
      actorRole: 'teacher',
      action: 'Teacher Google OAuth Sign-In',
      category: 'auth',
      severity: 'info',
      targetLabel: matched.uniqueId,
      details: `${matched.fullName} authenticated via Google Sign-In.`
    });

    return { success: true, staff: matched };
  } catch (err: any) {
    if (err?.code === 'auth/popup-closed-by-user') {
      return { success: false, error: 'Google sign-in popup closed.' };
    }
    return {
      success: false,
      error: err?.message || 'Google Faculty Sign-In failed.'
    };
  }
}

// Legacy helper for direct ID lookup
export async function authenticateStaffByUniqueId(rawUniqueId: string): Promise<StaffMember | null> {
  const res = await authenticateStaffWithCredentials(rawUniqueId);
  return res.success && res.staff ? res.staff : null;
}

// Update teacher profile & password with immediate local + cross-tab + Firestore sync
export async function updateTeacherProfile(staffId: string, updates: Partial<StaffMember>): Promise<StaffMember> {
  const path = `teachers/${staffId}`;
  const nextUpdates: Partial<StaffMember> = { ...updates };
  if (typeof nextUpdates.password === 'string' && nextUpdates.password.trim() !== '') {
    nextUpdates.password = await hashSecret(nextUpdates.password.trim());
  } else {
    delete nextUpdates.password;
  }
  const cleanUpdates = sanitizeFirestoreData<Partial<StaffMember>>({
    ...nextUpdates,
    updatedAt: new Date().toISOString()
  });

  // 1. Update local cache immediately and build merged StaffMember
  let mergedStaff: StaffMember = { id: staffId, ...cleanUpdates } as StaffMember;
  try {
    const list = readLocalStaffList();
    const idx = list.findIndex(s => s.id === staffId);
    if (idx >= 0) {
      mergedStaff = { ...list[idx], ...cleanUpdates };
      list[idx] = mergedStaff;
    } else {
      list.unshift(mergedStaff);
    }
    writeLocalStaffList(list);
  } catch {}

  mergedStaff = normalizeStaffRecord(mergedStaff);
  const fsStaffPayload = toFirestoreSafeEntityPayload('teachers', mergedStaff as unknown as Record<string, unknown>, {
    omitEmptySecrets: true
  });
  pendingStaffSaves.set(staffId, mergedStaff);
  stageEntityForFirestoreSync('staff', staffId, fsStaffPayload);

  // Update active session if it belongs to this teacher
  try {
    const activeRaw = sessionStorage.getItem('prime_edutech_active_teacher');
    if (activeRaw) {
      const parsed = JSON.parse(activeRaw) as StaffMember;
      if (parsed.id === staffId) {
        mergedStaff = normalizeStaffRecord({ ...parsed, ...mergedStaff });
        sessionStorage.setItem('prime_edutech_active_teacher', JSON.stringify(mergedStaff));
      }
    }
  } catch {}

  invalidateCollectionCache('teachers');
  // 2. Broadcast immediately across all portals & tabs
  broadcastEntitySync('staffUpdated', 'STAFF_UPDATED', { staff: mergedStaff, staffId });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'staff',
    [mergedStaff as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const mirrorToFirestore = () =>
    setDoc(doc(db, 'teachers', staffId), cleanUpdates, { merge: true }).then(() => {
      clearEntityFromFirestoreOutbox('staff', staffId, mergedStaff.updatedAt);
      const curr = pendingStaffSaves.get(staffId);
      if (curr && curr.updatedAt === mergedStaff.updatedAt) {
        pendingStaffSaves.delete(staffId);
      }
    });

  if (sqlSaved) {
    const curr = pendingStaffSaves.get(staffId);
    if (curr && curr.updatedAt === mergedStaff.updatedAt) {
      pendingStaffSaves.delete(staffId);
    }
    runFirestoreMirrorBackground(mirrorToFirestore, OperationType.WRITE, path);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorToFirestore(), OperationType.WRITE, path);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Updating teacher profile');
  }

  return mergedStaff;
}

export async function logoutTeacher(): Promise<void> {
  clearCloudSqlPortalSession();
  try {
    await fbSignOut(auth);
  } catch {
    // Ignore sign out error
  }
}

export const logoutPortalAuth = logoutTeacher;

// =========================================================================
// Classes & Subjects Management (Authoritative Cloud Sync + Offline Cache)
// =========================================================================
function readLocalClassesList(): SchoolClass[] {
  const deleted = getTombstoneSet(DELETED_CLASSES_KEY);
  try {
    const raw = localStorage.getItem(SAVED_CLASSES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((c: SchoolClass) => c && c.id && !deleted.has(c.id) && !pendingClassDeletes.has(c.id));
      }
    }
  } catch {}
  if (isSchoolBootstrapped()) return [];
  return DEFAULT_SCHOOL_CLASSES.filter(c => !deleted.has(c.id) && !pendingClassDeletes.has(c.id));
}

function writeLocalClassesList(list: SchoolClass[]) {
  try {
    localStorage.setItem(SAVED_CLASSES_KEY, JSON.stringify(list));
  } catch {}
}

export async function fetchSchoolClasses(forceServer = false): Promise<SchoolClass[]> {
  const path = 'classes';
  const mergedMap = new Map<string, SchoolClass>();
  const deleted = getTombstoneSet(DELETED_CLASSES_KEY);

  try {
    const sqlClasses = await fetchPortalEntitiesFromCloudSql<SchoolClass>('classes', getFirebaseIdToken).catch(() => null);
    const snapshot =
      !Array.isArray(sqlClasses) && !isFirestoreQuotaExhausted()
        ? await fetchCollectionAuthoritative(path, forceServer).catch(() => null)
        : null;
    const isAuthoritative = Boolean(snapshot && !snapshot.metadata.fromCache) || Array.isArray(sqlClasses);

    if (!isAuthoritative) {
      readLocalClassesList().forEach(c => {
        if (!deleted.has(c.id) && !pendingClassDeletes.has(c.id)) mergedMap.set(c.id, c);
      });
    }

    const fsRaw: SchoolClass[] = [];
    if (Array.isArray(sqlClasses)) {
      sqlClasses.forEach(sc => {
        if (!sc?.id || deleted.has(sc.id) || pendingClassDeletes.has(sc.id)) return;
        mergedMap.set(sc.id, { ...(mergedMap.get(sc.id) || {}), ...sc });
      });
    }

    if (snapshot) {
      snapshot.forEach(docSnap => {
        if (deleted.has(docSnap.id) || pendingClassDeletes.has(docSnap.id)) return;
        const fc = { id: docSnap.id, ...docSnap.data() } as SchoolClass;
        fsRaw.push(fc);
        mergedMap.set(fc.id, { ...(mergedMap.get(fc.id) || {}), ...fc });
      });
    }

    pendingClassSaves.forEach((pc, id) => {
      if (!deleted.has(id) && !pendingClassDeletes.has(id)) mergedMap.set(id, pc);
    });

    if (mergedMap.size === 0 && !isAuthoritative && !isSchoolBootstrapped()) {
      DEFAULT_SCHOOL_CLASSES.filter(c => !deleted.has(c.id)).forEach(c => mergedMap.set(c.id, c));
    }

    if (snapshot && !snapshot.metadata.fromCache && Array.isArray(sqlClasses)) {
      void mirrorCollectionDiffBetweenDatabases(
        'classes',
        fsRaw as unknown as Array<Record<string, unknown>>,
        sqlClasses as unknown as Array<Record<string, unknown>>,
        { force: forceServer, deletionField: 'deletedClassIds' }
      ).catch(() => {});
    }
  } catch (error) {
    console.warn('Fallback to cached school classes:', error);
    readLocalClassesList().forEach(c => {
      if (!deleted.has(c.id) && !pendingClassDeletes.has(c.id)) mergedMap.set(c.id, c);
    });
    pendingClassSaves.forEach((pc, id) => {
      if (!deleted.has(id) && !pendingClassDeletes.has(id)) mergedMap.set(id, pc);
    });
  }

  const finalClasses = Array.from(mergedMap.values());
  writeLocalClassesList(finalClasses);
  return finalClasses;
}

export async function saveSchoolClass(c: SchoolClass): Promise<void> {
  const path = `classes/${c.id}`;
  pendingClassDeletes.delete(c.id);
  removeTombstone(DELETED_CLASSES_KEY, c.id);
  const cleanClass = sanitizeFirestoreData<SchoolClass>({
    ...c,
    updatedAt: new Date().toISOString()
  });
  const fsPayload = toFirestoreSafeEntityPayload('classes', cleanClass as unknown as Record<string, unknown>);
  pendingClassSaves.set(cleanClass.id, cleanClass);
  stageEntityForFirestoreSync('classes', cleanClass.id, fsPayload);

  try {
    const list = readLocalClassesList();
    const idx = list.findIndex(item => item.id === cleanClass.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...cleanClass };
    else list.push(cleanClass);
    writeLocalClassesList(list);
  } catch {}

  invalidateCollectionCache('classes');
  broadcastEntitySync('classesUpdated', 'CLASSES_UPDATED', { classObj: cleanClass, classId: cleanClass.id });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'classes',
    [cleanClass as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const mirrorToFirestore = () =>
    Promise.all([
      setDoc(doc(db, 'classes', cleanClass.id), fsPayload, { merge: true }),
      clearCloudDeletion('deletedClassIds', cleanClass.id)
    ]).then(() => {
      clearEntityFromFirestoreOutbox('classes', cleanClass.id, cleanClass.updatedAt);
      const curr = pendingClassSaves.get(cleanClass.id);
      if (curr && curr.updatedAt === cleanClass.updatedAt) {
        pendingClassSaves.delete(cleanClass.id);
      }
    });

  if (sqlSaved) {
    const curr = pendingClassSaves.get(cleanClass.id);
    if (curr && curr.updatedAt === cleanClass.updatedAt) {
      pendingClassSaves.delete(cleanClass.id);
    }
    runFirestoreMirrorBackground(mirrorToFirestore, OperationType.WRITE, path);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorToFirestore(), OperationType.WRITE, path);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving class');
  }
}

export async function deleteSchoolClass(classId: string): Promise<void> {
  const path = `classes/${classId}`;
  pendingClassSaves.delete(classId);
  pendingClassDeletes.add(classId);
  addTombstone(DELETED_CLASSES_KEY, classId);
  stageEntityDeleteForFirestoreSync('classes', [classId]);

  try {
    const list = readLocalClassesList().filter(c => c.id !== classId);
    writeLocalClassesList(list);
  } catch {}

  invalidateCollectionCache('classes');
  broadcastEntitySync('classesUpdated', 'CLASSES_UPDATED', { classId, deleted: true });

  const sqlDeleted = await deletePortalEntityInCloudSql('classes', classId, getFirebaseIdToken).catch(() => false);

  const mirrorDelete = () =>
    Promise.all([
      deleteDoc(doc(db, 'classes', classId)),
      recordCloudDeletion('deletedClassIds', [classId])
    ])
      .then(() => {
        clearEntityDeleteFromFirestoreOutbox('classes', [classId]);
      })
      .finally(() => {
        pendingClassDeletes.delete(classId);
      });

  if (sqlDeleted) {
    pendingClassDeletes.delete(classId);
    runFirestoreMirrorBackground(mirrorDelete, OperationType.DELETE, path);
  } else {
    let fbDeleted = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorDelete(), OperationType.DELETE, path);
        fbDeleted = true;
      } catch {}
    } else {
      pendingClassDeletes.delete(classId);
    }
    assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting class');
  }
}

export function subscribeSchoolClasses(callback: (classes: SchoolClass[]) => void): () => void {
  let firestoreList: SchoolClass[] = [];
  let hasServerSnapshot = false;
  let hasAnyRemote = false;

  const emitMerged = () => {
    const deleted = getTombstoneSet(DELETED_CLASSES_KEY);
    const merged = new Map<string, SchoolClass>();
    if (!hasServerSnapshot) {
      readLocalClassesList().forEach(c => {
        if (!deleted.has(c.id) && !pendingClassDeletes.has(c.id)) merged.set(c.id, c);
      });
    }
    if (hasAnyRemote) {
      firestoreList.forEach(fc => {
        if (!deleted.has(fc.id) && !pendingClassDeletes.has(fc.id)) {
          merged.set(fc.id, { ...(merged.get(fc.id) || {}), ...fc });
        }
      });
    }
    pendingClassSaves.forEach((pc, id) => {
      if (!deleted.has(id) && !pendingClassDeletes.has(id)) merged.set(id, pc);
    });
    const result = Array.from(merged.values());
    writeLocalClassesList(result);
    callback(result);
  };

  emitMerged();
  const hasSqlToken = Boolean(getStoredPortalApiToken());
  const refreshFromSql = () => {
    if (!getStoredPortalApiToken()) return;
    void fetchSchoolClasses(false).then(list => callback(list)).catch(() => {});
  };

  let releaseSyncState: () => void = () => {};
  let unsubFirestore: () => void = () => {};

  if (hasSqlToken) {
    refreshFromSql();
  } else {
    releaseSyncState = retainSyncStateListener();
    unsubFirestore = attachGuardedSnapshot(() =>
      onSnapshot(
        query(collection(db, 'classes'), limit(200)),
        { includeMetadataChanges: false },
        snapshot => {
          hasAnyRemote = true;
          if (!snapshot.metadata.fromCache) {
            hasServerSnapshot = true;
          }
          const remote: SchoolClass[] = [];
          snapshot.forEach(docSnap => {
            remote.push({ id: docSnap.id, ...docSnap.data() } as SchoolClass);
          });
          firestoreList = remote;
          emitMerged();
        },
        err => {
          reportFirestoreQuotaIfNeeded(err);
          console.warn('Classes snapshot fallback:', err);
        }
      )
    );
  }

  const onSync = (ev?: Event) => {
    const detail = (ev as CustomEvent<{ fromSse?: boolean }> | undefined)?.detail;
    if (detail?.fromSse && getStoredPortalApiToken()) {
      refreshFromSql();
    } else {
      emitMerged();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('classesUpdated', onSync);
    window.addEventListener('storage', onSync);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.type === 'CLASSES_UPDATED') emitMerged();
    };
  } catch {}

  return () => {
    releaseSyncState();
    if (unsubFirestore) unsubFirestore();
    if (typeof window !== 'undefined') {
      window.removeEventListener('classesUpdated', onSync);
      window.removeEventListener('storage', onSync);
    }
    if (bc) {
      try { bc.close(); } catch {}
    }
  };
}

function readLocalSubjectsList(): Subject[] {
  const deleted = getTombstoneSet(DELETED_SUBJECTS_KEY);
  try {
    const raw = localStorage.getItem(SAVED_SUBJECTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((s: Subject) => s && s.id && !deleted.has(s.id) && !pendingSubjectDeletes.has(s.id));
      }
    }
  } catch {}
  if (isSchoolBootstrapped()) return [];
  return DEFAULT_SUBJECTS.filter(s => !deleted.has(s.id) && !pendingSubjectDeletes.has(s.id));
}

function writeLocalSubjectsList(list: Subject[]) {
  try {
    localStorage.setItem(SAVED_SUBJECTS_KEY, JSON.stringify(list));
  } catch {}
}

export async function fetchSubjects(forceServer = false): Promise<Subject[]> {
  const path = 'subjects';
  const mergedMap = new Map<string, Subject>();
  const deleted = getTombstoneSet(DELETED_SUBJECTS_KEY);

  try {
    const sqlSubjects = await fetchPortalEntitiesFromCloudSql<Subject>('subjects', getFirebaseIdToken).catch(() => null);
    const snapshot =
      !Array.isArray(sqlSubjects) && !isFirestoreQuotaExhausted()
        ? await fetchCollectionAuthoritative(path, forceServer).catch(() => null)
        : null;
    const isAuthoritative = Boolean(snapshot && !snapshot.metadata.fromCache) || Array.isArray(sqlSubjects);

    if (!isAuthoritative) {
      readLocalSubjectsList().forEach(s => {
        if (!deleted.has(s.id) && !pendingSubjectDeletes.has(s.id)) mergedMap.set(s.id, s);
      });
    }

    const fsRaw: Subject[] = [];
    if (Array.isArray(sqlSubjects)) {
      sqlSubjects.forEach(ss => {
        if (!ss?.id || deleted.has(ss.id) || pendingSubjectDeletes.has(ss.id)) return;
        mergedMap.set(ss.id, { ...(mergedMap.get(ss.id) || {}), ...ss });
      });
    }

    if (snapshot) {
      snapshot.forEach(docSnap => {
        if (deleted.has(docSnap.id) || pendingSubjectDeletes.has(docSnap.id)) return;
        const fs = { id: docSnap.id, ...docSnap.data() } as Subject;
        fsRaw.push(fs);
        mergedMap.set(fs.id, { ...(mergedMap.get(fs.id) || {}), ...fs });
      });
    }

    pendingSubjectSaves.forEach((ps, id) => {
      if (!deleted.has(id) && !pendingSubjectDeletes.has(id)) mergedMap.set(id, ps);
    });

    if (mergedMap.size === 0 && !isAuthoritative && !isSchoolBootstrapped()) {
      DEFAULT_SUBJECTS.filter(s => !deleted.has(s.id)).forEach(s => mergedMap.set(s.id, s));
    }

    if (snapshot && !snapshot.metadata.fromCache && Array.isArray(sqlSubjects)) {
      void mirrorCollectionDiffBetweenDatabases(
        'subjects',
        fsRaw as unknown as Array<Record<string, unknown>>,
        sqlSubjects as unknown as Array<Record<string, unknown>>,
        { force: forceServer, deletionField: 'deletedSubjectIds' }
      ).catch(() => {});
    }
  } catch (error) {
    console.warn('Fallback to cached subjects:', error);
    readLocalSubjectsList().forEach(s => {
      if (!deleted.has(s.id) && !pendingSubjectDeletes.has(s.id)) mergedMap.set(s.id, s);
    });
    pendingSubjectSaves.forEach((ps, id) => {
      if (!deleted.has(id) && !pendingSubjectDeletes.has(id)) mergedMap.set(id, ps);
    });
  }

  const finalSubjects = Array.from(mergedMap.values());
  writeLocalSubjectsList(finalSubjects);
  return finalSubjects;
}

export async function saveSubject(sub: Subject): Promise<void> {
  const path = `subjects/${sub.id}`;
  pendingSubjectDeletes.delete(sub.id);
  removeTombstone(DELETED_SUBJECTS_KEY, sub.id);
  const cleanSub = sanitizeFirestoreData<Subject>({
    ...sub,
    updatedAt: new Date().toISOString()
  });
  const fsPayload = toFirestoreSafeEntityPayload('subjects', cleanSub as unknown as Record<string, unknown>);
  pendingSubjectSaves.set(cleanSub.id, cleanSub);
  stageEntityForFirestoreSync('subjects', cleanSub.id, fsPayload);

  try {
    const list = readLocalSubjectsList();
    const idx = list.findIndex(item => item.id === cleanSub.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...cleanSub };
    else list.push(cleanSub);
    writeLocalSubjectsList(list);
  } catch {}

  invalidateCollectionCache('subjects');
  broadcastEntitySync('subjectsUpdated', 'SUBJECTS_UPDATED', { subject: cleanSub, subjectId: cleanSub.id });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'subjects',
    [cleanSub as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const mirrorToFirestore = () =>
    Promise.all([
      setDoc(doc(db, 'subjects', cleanSub.id), fsPayload, { merge: true }),
      clearCloudDeletion('deletedSubjectIds', cleanSub.id)
    ]).then(() => {
      clearEntityFromFirestoreOutbox('subjects', cleanSub.id, cleanSub.updatedAt);
      const curr = pendingSubjectSaves.get(cleanSub.id);
      if (curr && curr.updatedAt === cleanSub.updatedAt) {
        pendingSubjectSaves.delete(cleanSub.id);
      }
    });

  if (sqlSaved) {
    const curr = pendingSubjectSaves.get(cleanSub.id);
    if (curr && curr.updatedAt === cleanSub.updatedAt) {
      pendingSubjectSaves.delete(cleanSub.id);
    }
    runFirestoreMirrorBackground(mirrorToFirestore, OperationType.WRITE, path);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorToFirestore(), OperationType.WRITE, path);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving subject');
  }
}

export async function deleteSubject(subjectId: string): Promise<void> {
  const path = `subjects/${subjectId}`;
  pendingSubjectSaves.delete(subjectId);
  pendingSubjectDeletes.add(subjectId);
  addTombstone(DELETED_SUBJECTS_KEY, subjectId);
  stageEntityDeleteForFirestoreSync('subjects', [subjectId]);

  try {
    const list = readLocalSubjectsList().filter(s => s.id !== subjectId);
    writeLocalSubjectsList(list);
  } catch {}

  invalidateCollectionCache('subjects');
  broadcastEntitySync('subjectsUpdated', 'SUBJECTS_UPDATED', { subjectId, deleted: true });

  const sqlDeleted = await deletePortalEntityInCloudSql('subjects', subjectId, getFirebaseIdToken).catch(() => false);

  const mirrorDelete = () =>
    Promise.all([
      deleteDoc(doc(db, 'subjects', subjectId)),
      recordCloudDeletion('deletedSubjectIds', [subjectId])
    ])
      .then(() => {
        clearEntityDeleteFromFirestoreOutbox('subjects', [subjectId]);
      })
      .finally(() => {
        pendingSubjectDeletes.delete(subjectId);
      });

  if (sqlDeleted) {
    pendingSubjectDeletes.delete(subjectId);
    runFirestoreMirrorBackground(mirrorDelete, OperationType.DELETE, path);
  } else {
    let fbDeleted = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorDelete(), OperationType.DELETE, path);
        fbDeleted = true;
      } catch {}
    } else {
      pendingSubjectDeletes.delete(subjectId);
    }
    assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting subject');
  }
}

export function subscribeSubjects(callback: (subjects: Subject[]) => void): () => void {
  let firestoreList: Subject[] = [];
  let hasServerSnapshot = false;
  let hasAnyRemote = false;

  const emitMerged = () => {
    const deleted = getTombstoneSet(DELETED_SUBJECTS_KEY);
    const merged = new Map<string, Subject>();
    if (!hasServerSnapshot) {
      readLocalSubjectsList().forEach(s => {
        if (!deleted.has(s.id) && !pendingSubjectDeletes.has(s.id)) merged.set(s.id, s);
      });
    }
    if (hasAnyRemote) {
      firestoreList.forEach(fs => {
        if (!deleted.has(fs.id) && !pendingSubjectDeletes.has(fs.id)) {
          merged.set(fs.id, { ...(merged.get(fs.id) || {}), ...fs });
        }
      });
    }
    pendingSubjectSaves.forEach((ps, id) => {
      if (!deleted.has(id) && !pendingSubjectDeletes.has(id)) merged.set(id, ps);
    });
    const result = Array.from(merged.values());
    writeLocalSubjectsList(result);
    callback(result);
  };

  emitMerged();
  const hasSqlToken = Boolean(getStoredPortalApiToken());
  const refreshFromSql = () => {
    if (!getStoredPortalApiToken()) return;
    void fetchSubjects(false).then(list => callback(list)).catch(() => {});
  };

  let releaseSyncState: () => void = () => {};
  let unsubFirestore: () => void = () => {};

  if (hasSqlToken) {
    refreshFromSql();
  } else {
    releaseSyncState = retainSyncStateListener();
    unsubFirestore = attachGuardedSnapshot(() =>
      onSnapshot(
        query(collection(db, 'subjects'), limit(250)),
        { includeMetadataChanges: false },
        snapshot => {
          hasAnyRemote = true;
          if (!snapshot.metadata.fromCache) {
            hasServerSnapshot = true;
          }
          const remote: Subject[] = [];
          snapshot.forEach(docSnap => {
            remote.push({ id: docSnap.id, ...docSnap.data() } as Subject);
          });
          firestoreList = remote;
          emitMerged();
        },
        err => {
          reportFirestoreQuotaIfNeeded(err);
          console.warn('Subjects snapshot fallback:', err);
        }
      )
    );
  }

  const onSync = (ev?: Event) => {
    const detail = (ev as CustomEvent<{ fromSse?: boolean }> | undefined)?.detail;
    if (detail?.fromSse && getStoredPortalApiToken()) {
      refreshFromSql();
    } else {
      emitMerged();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('subjectsUpdated', onSync);
    window.addEventListener('storage', onSync);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.type === 'SUBJECTS_UPDATED') emitMerged();
    };
  } catch {}

  return () => {
    releaseSyncState();
    if (unsubFirestore) unsubFirestore();
    if (typeof window !== 'undefined') {
      window.removeEventListener('subjectsUpdated', onSync);
      window.removeEventListener('storage', onSync);
    }
    if (bc) {
      try { bc.close(); } catch {}
    }
  };
}

// School Settings
let pendingSchoolSettingsSave: SchoolSettings | null = null;
let schoolSettingsCache: SchoolSettings | null = null;
let schoolSettingsFetchedAt = 0;
let inFlightSchoolSettingsPromise: Promise<SchoolSettings> | null = null;
const SCHOOL_SETTINGS_TTL_MS = 300_000;

function normalizeSchoolSettingsData(raw?: Partial<SchoolSettings> | null): SchoolSettings {
  const merged = {
    ...DEFAULT_SCHOOL_SETTINGS,
    ...(raw || {}),
    caWeights: resolveCaWeights(raw?.caWeights)
  };
  return {
    ...merged,
    musicEnabled: merged.musicEnabled ?? true,
    activeMusicTrackId: (merged.activeMusicTrackId || 'royal_anthem').slice(0, 80),
    musicVolume:
      typeof merged.musicVolume === 'number' && !Number.isNaN(merged.musicVolume)
        ? Math.min(1, Math.max(0, merged.musicVolume))
        : 0.85,
    customMusicTracks: Array.isArray(merged.customMusicTracks)
      ? merged.customMusicTracks.slice(0, 15)
      : []
  };
}

export async function fetchSchoolSettings(forceServer = false): Promise<SchoolSettings> {
  const now = Date.now();
  if (!forceServer && schoolSettingsCache && now - schoolSettingsFetchedAt < SCHOOL_SETTINGS_TTL_MS) {
    return schoolSettingsCache;
  }
  if (!forceServer && inFlightSchoolSettingsPromise) {
    return inFlightSchoolSettingsPromise;
  }

  let localCached: SchoolSettings | null = null;
  try {
    const raw = localStorage.getItem('prime_edutech_school_settings');
    if (raw) {
      localCached = normalizeSchoolSettingsData(JSON.parse(raw) as SchoolSettings);
    }
  } catch {}

  const promise = (async () => {
    try {
      // Check public Cloud SQL settings endpoint first (works even before sign-in with zero Firestore reads)
      let sqlRecord: (SchoolSettings & { id?: string }) | null =
        await fetchPublicSchoolSettingsFromCloudSql().catch(() => null);
      if (!sqlRecord && getStoredPortalApiToken()) {
        const sqlSettings = await fetchPortalEntitiesFromCloudSql<SchoolSettings & { id?: string }>(
          'settings',
          getFirebaseIdToken
        ).catch(() => null);
        if (Array.isArray(sqlSettings)) {
          sqlRecord = sqlSettings.find(s => s.id === 'school') || sqlSettings[0] || null;
        }
      }

      const ref = doc(db, 'settings', 'school');
      const snap =
        !sqlRecord && !isFirestoreQuotaExhausted()
          ? await (forceServer ? getDocServerWithFallback(ref, 3500) : getDoc(ref)).catch(() => null)
          : null;

      if (sqlRecord || (snap && snap.exists())) {
        const fbData = snap && snap.exists() ? (snap.data() as SchoolSettings) : undefined;
        const data = (sqlRecord || fbData) as SchoolSettings;

        if (!data.schoolName || data.schoolName === 'PRIME EDUTECH') {
          const merged = normalizeSchoolSettingsData({
            ...data,
            schoolName: "Honey's World High School",
            address: data.address !== undefined ? data.address : DEFAULT_SCHOOL_SETTINGS.address,
            location: data.location !== undefined ? data.location : DEFAULT_SCHOOL_SETTINGS.location
          });
          schoolSettingsCache = merged;
          schoolSettingsFetchedAt = Date.now();
          saveSchoolSettings(merged).catch(() => {});
          return merged;
        }
        const normalized = normalizeSchoolSettingsData(
          pendingSchoolSettingsSave &&
          new Date(pendingSchoolSettingsSave.updatedAt || 0).getTime() > new Date(data.updatedAt || 0).getTime()
            ? pendingSchoolSettingsSave
            : data
        );
        schoolSettingsCache = normalized;
        schoolSettingsFetchedAt = Date.now();
        try {
          localStorage.setItem('prime_edutech_school_settings', JSON.stringify(normalized));
        } catch {}
        return normalized;
      }
      if (localCached) {
        schoolSettingsCache = localCached;
        schoolSettingsFetchedAt = Date.now();
        return localCached;
      }
      const defaultWithWeights = normalizeSchoolSettingsData(DEFAULT_SCHOOL_SETTINGS);
      schoolSettingsCache = defaultWithWeights;
      schoolSettingsFetchedAt = Date.now();
      saveSchoolSettings(defaultWithWeights).catch(() => {});
      return defaultWithWeights;
    } catch {
      return localCached || schoolSettingsCache || normalizeSchoolSettingsData(DEFAULT_SCHOOL_SETTINGS);
    } finally {
      inFlightSchoolSettingsPromise = null;
    }
  })();

  if (!forceServer) {
    inFlightSchoolSettingsPromise = promise;
  }
  return promise;
}

export async function saveSchoolSettings(settings: SchoolSettings): Promise<void> {
  const path = 'settings/school';
  const cleanSettings = sanitizeFirestoreData<SchoolSettings>({
    ...settings,
    address: settings.address ?? '',
    location: settings.location ?? '',
    motto: settings.motto ?? '',
    nextTermBegins: settings.nextTermBegins ?? '',
    nextTermFees: settings.nextTermFees ?? '',
    musicEnabled: settings.musicEnabled ?? true,
    activeMusicTrackId: (settings.activeMusicTrackId || 'royal_anthem').slice(0, 80),
    musicVolume:
      typeof settings.musicVolume === 'number' && !Number.isNaN(settings.musicVolume)
        ? Math.min(1, Math.max(0, Math.round(settings.musicVolume * 100) / 100))
        : 0.85,
    customMusicTracks: Array.isArray(settings.customMusicTracks)
      ? settings.customMusicTracks.slice(0, 15)
      : [],
    caWeights: resolveCaWeights(settings.caWeights),
    updatedAt: new Date().toISOString()
  });
  const fsPayload = toFirestoreSafeEntityPayload('settings', cleanSettings as unknown as Record<string, unknown>);
  pendingSchoolSettingsSave = cleanSettings;
  schoolSettingsCache = cleanSettings;
  schoolSettingsFetchedAt = Date.now();
  stageEntityForFirestoreSync('settings', 'school', fsPayload);

  try {
    localStorage.setItem('prime_edutech_school_settings', JSON.stringify(cleanSettings));
  } catch {}

  broadcastEntitySync('schoolSettingsUpdated', 'SCHOOL_SETTINGS_UPDATED', cleanSettings);

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'settings',
    [{ id: 'school', ...(cleanSettings as unknown as Record<string, unknown>) }],
    getFirebaseIdToken
  ).catch(() => false);

  const mirrorToFirestore = () =>
    setDoc(doc(db, 'settings', 'school'), fsPayload, { merge: true }).then(() => {
      clearEntityFromFirestoreOutbox('settings', 'school', cleanSettings.updatedAt);
      if (pendingSchoolSettingsSave?.updatedAt === cleanSettings.updatedAt) {
        pendingSchoolSettingsSave = null;
      }
    });

  if (sqlSaved) {
    if (pendingSchoolSettingsSave?.updatedAt === cleanSettings.updatedAt) {
      pendingSchoolSettingsSave = null;
    }
    runFirestoreMirrorBackground(mirrorToFirestore, OperationType.WRITE, path);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorToFirestore(), OperationType.WRITE, path);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving school settings');
  }
}

export function subscribeSchoolSettings(callback: (settings: SchoolSettings) => void): () => void {
  let active = true;
  const emitLocal = () => {
    try {
      const raw = localStorage.getItem('prime_edutech_school_settings');
      if (raw) {
        const parsed = normalizeSchoolSettingsData(JSON.parse(raw) as SchoolSettings);
        schoolSettingsCache = parsed;
        callback(parsed);
        return;
      }
    } catch {}
    callback(normalizeSchoolSettingsData(DEFAULT_SCHOOL_SETTINGS));
  };

  emitLocal();

  let unsubFirestore: () => void = () => {};
  const refreshFromSql = (force = false) => {
    void fetchSchoolSettings(force)
      .then(s => {
        if (active) callback(s);
      })
      .catch(() => {});
  };

  void fetchPublicSchoolSettingsFromCloudSql()
    .then(publicSettings => {
      if (!active) return;
      if (publicSettings) {
        const normalized = normalizeSchoolSettingsData(publicSettings);
        schoolSettingsCache = normalized;
        schoolSettingsFetchedAt = Date.now();
        try {
          localStorage.setItem('prime_edutech_school_settings', JSON.stringify(normalized));
        } catch {}
        callback(normalized);
        return;
      }
      if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
        unsubFirestore = attachGuardedSnapshot(() =>
          onSnapshot(
            doc(db, 'settings', 'school'),
            { includeMetadataChanges: false },
            snap => {
              if (!snap.exists()) return;
              const remote = normalizeSchoolSettingsData(snap.data() as SchoolSettings);
              const current =
                pendingSchoolSettingsSave &&
                new Date(pendingSchoolSettingsSave.updatedAt || 0).getTime() > new Date(remote.updatedAt || 0).getTime()
                  ? pendingSchoolSettingsSave
                  : remote;
              schoolSettingsCache = current;
              schoolSettingsFetchedAt = Date.now();
              try {
                localStorage.setItem('prime_edutech_school_settings', JSON.stringify(current));
              } catch {}
              callback(current);
            },
            err => {
              reportFirestoreQuotaIfNeeded(err);
              console.warn('School settings snapshot fallback:', err);
            }
          )
        );
      }
    })
    .catch(() => {});

  const onSync = (ev?: Event) => {
    const detail = (ev as CustomEvent<{ fromSse?: boolean }> | undefined)?.detail;
    if (detail?.fromSse) {
      refreshFromSql(true);
    } else {
      emitLocal();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('schoolSettingsUpdated', onSync);
    window.addEventListener('storage', onSync);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.type === 'SCHOOL_SETTINGS_UPDATED') emitLocal();
    };
  } catch {}

  return () => {
    active = false;
    unsubFirestore();
    if (typeof window !== 'undefined') {
      window.removeEventListener('schoolSettingsUpdated', onSync);
      window.removeEventListener('storage', onSync);
    }
    if (bc) {
      try { bc.close(); } catch {}
    }
  };
}

// Examination Tombstones & Cross-Tab Broadcast Sync
export function getDeletedExamIds(): Set<string> {
  return getTombstoneSet(DELETED_EXAMS_KEY);
}

export function markExamAsDeleted(examId: string) {
  addTombstone(DELETED_EXAMS_KEY, examId);
}

export function markExamsAsDeletedBatch(examIds: string[]) {
  addTombstonesBatch(DELETED_EXAMS_KEY, examIds);
}

export function unmarkExamAsDeleted(examId: string) {
  removeTombstone(DELETED_EXAMS_KEY, examId);
}

export function broadcastExamSync(type = 'EXAMS_UPDATED', payload: any = {}) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('prime_cbt_exams_updated', { detail: { type, ...payload } }));
    window.dispatchEvent(new Event('storage'));
    try {
      const bc = new BroadcastChannel('prime_cbt_sync_channel');
      bc.postMessage({ type, ...payload, timestamp: Date.now() });
      bc.close();
    } catch (e) {}
  }
}

const pickNewerExam = (a: Examination | undefined, b: Examination): Examination => {
  if (!a) return b;
  const tA = new Date(a.updatedAt || a.createdAt || 0).getTime() || 0;
  const tB = new Date(b.updatedAt || b.createdAt || 0).getTime() || 0;
  return tB >= tA ? b : a;
};

const readLocalExaminations = (): Examination[] => {
  try {
    const raw = localStorage.getItem('prime_cbt_saved_examinations');
    if (raw) {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {}
  return [];
};

const writeLocalExaminations = (exams: Examination[]) => {
  try {
    localStorage.setItem('prime_cbt_saved_examinations', JSON.stringify(exams));
  } catch {}
};

// Examination Service methods (Fast Cache + Authoritative Cloud Sync)
export async function fetchExaminations(
  filterPublishedOnly = false,
  forceServer = false
): Promise<Examination[]> {
  const path = 'examinations';
  const latestDeleted = getDeletedExamIds();
  const mergedMap: Record<string, Examination> = {};

  try {
    const sqlExams = await fetchPortalEntitiesFromCloudSql<Examination>('examinations', getFirebaseIdToken).catch(() => null);
    const snapshot =
      !Array.isArray(sqlExams) && !isFirestoreQuotaExhausted()
        ? await fetchCollectionAuthoritative(path, forceServer).catch(() => null)
        : null;
    const isAuthoritative = Boolean(snapshot && !snapshot.metadata.fromCache) || Array.isArray(sqlExams);

    if (!isAuthoritative) {
      readLocalExaminations().forEach(e => {
        if (!latestDeleted.has(e.id) && !pendingExamDeletes.has(e.id)) {
          mergedMap[e.id] = pickNewerExam(mergedMap[e.id], e);
        }
      });
    }

    if (Array.isArray(sqlExams)) {
      sqlExams.forEach(se => {
        if (se?.id && !latestDeleted.has(se.id) && !pendingExamDeletes.has(se.id)) {
          mergedMap[se.id] = pickNewerExam(mergedMap[se.id], se);
        }
      });
    }

    const fsRaw: Examination[] = [];
    if (snapshot) {
      snapshot.forEach(docSnap => {
        if (!latestDeleted.has(docSnap.id) && !pendingExamDeletes.has(docSnap.id)) {
          const remoteExam = { id: docSnap.id, ...docSnap.data() } as Examination;
          fsRaw.push(remoteExam);
          mergedMap[docSnap.id] = pickNewerExam(mergedMap[docSnap.id], remoteExam);
        }
      });
    }

    pendingExamSaves.forEach((pExam, id) => {
      if (!latestDeleted.has(id) && !pendingExamDeletes.has(id)) {
        mergedMap[id] = pickNewerExam(mergedMap[id], pExam);
      }
    });

    if (snapshot && !snapshot.metadata.fromCache && Array.isArray(sqlExams)) {
      void mirrorCollectionDiffBetweenDatabases(
        'examinations',
        fsRaw as unknown as Array<Record<string, unknown>>,
        sqlExams as unknown as Array<Record<string, unknown>>,
        { force: forceServer, deletionField: 'deletedExamIds' }
      ).catch(() => {});
    }

    const finalExams = Object.values(mergedMap)
      .filter(e => !latestDeleted.has(e.id) && !pendingExamDeletes.has(e.id))
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

    writeLocalExaminations(finalExams);
    return filterPublishedOnly
      ? finalExams.filter(e => (e.status || '').trim().toLowerCase() === 'published')
      : finalExams;
  } catch (error) {
    console.warn('Network fallback for examinations:', error);
  }

  const cachedMap: Record<string, Examination> = {};
  const fallbackDeletedIds = getDeletedExamIds();
  readLocalExaminations().forEach(e => {
    if (!fallbackDeletedIds.has(e.id) && !pendingExamDeletes.has(e.id)) {
      cachedMap[e.id] = pickNewerExam(cachedMap[e.id], e);
    }
  });
  pendingExamSaves.forEach((pExam, id) => {
    if (!fallbackDeletedIds.has(id) && !pendingExamDeletes.has(id)) {
      cachedMap[id] = pickNewerExam(cachedMap[id], pExam);
    }
  });
  const finalExams = Object.values(cachedMap)
    .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

  return filterPublishedOnly
    ? finalExams.filter(e => (e.status || '').trim().toLowerCase() === 'published')
    : finalExams;
}

// Build legacy-compatible class labels for a targeted student query.
const getExaminationClassAliases = (classGrade: string): string[] => {
  const raw = (classGrade || '').trim();
  if (!raw) return [];
  const compact = raw.toLowerCase()
    .replace(/senior\\s*secondary/g, 'ss')
    .replace(/junior\\s*secondary/g, 'jss')
    .replace(/[\\s._-]/g, '');
  const match = compact.match(/^(ss|jss)(\\d+)$/);
  const aliases = new Set<string>([
    raw, compact, compact.toUpperCase(),
    raw.replace(/\\s+/g, ''),
    raw.replace(/\\s+/g, ' ')
  ]);
  if (match) {
    const prefix = match[1].toUpperCase();
    const number = match[2];
    const full = prefix === 'SS' ? 'Senior Secondary' : 'Junior Secondary';
    aliases.add(`${prefix}${number}`);
    aliases.add(`${prefix} ${number}`);
    aliases.add(`${full} ${number}`);
    aliases.add(`${full.toLowerCase()} ${number}`);
    aliases.add(`${full.replace(' ', '')} ${number}`);
  }
  // School-wide examinations must remain visible to every class.
  ['all', 'All', 'ALL', 'all classes', 'All Classes'].forEach(v => aliases.add(v));
  return Array.from(aliases).filter(Boolean).slice(0, 30);
};

export function subscribeExaminations(
  filterPublishedOnly: boolean,
  callback: (exams: Examination[]) => void,
  studentClassGrade?: string
): () => void {
  let firestoreExams: Examination[] = [];
  let hasAnyRemote = false;
  let hasServerSnapshot = false;

  const emitMerged = () => {
    const deletedIds = getDeletedExamIds();
    const mergedMap: Record<string, Examination> = {};

    if (!hasServerSnapshot) {
      readLocalExaminations().forEach(e => {
        if (!deletedIds.has(e.id) && !pendingExamDeletes.has(e.id)) {
          mergedMap[e.id] = pickNewerExam(mergedMap[e.id], e);
        }
      });
    }

    if (hasAnyRemote) {
      firestoreExams.forEach(e => {
        if (!deletedIds.has(e.id) && !pendingExamDeletes.has(e.id)) {
          mergedMap[e.id] = pickNewerExam(mergedMap[e.id], e);
        }
      });
    }

    pendingExamSaves.forEach((pExam, id) => {
      if (!deletedIds.has(id) && !pendingExamDeletes.has(id)) {
        mergedMap[id] = pickNewerExam(mergedMap[id], pExam);
      }
    });

    const sorted = Object.values(mergedMap)
      .filter(e => !deletedIds.has(e.id) && !pendingExamDeletes.has(e.id))
      .sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());

    writeLocalExaminations(sorted);
    callback(
      filterPublishedOnly
        ? sorted.filter(e => (e.status || '').trim().toLowerCase() === 'published')
        : sorted
    );
  };

  emitMerged();
  const hasSqlToken = Boolean(getStoredPortalApiToken());

  const refreshFromSql = () => {
    if (!getStoredPortalApiToken()) return;
    void fetchExaminations(filterPublishedOnly, false)
      .then(list => callback(list))
      .catch(() => {});
  };

  let releaseSyncState: () => void = () => {};
  let unsubFirestore: () => void = () => {};

  if (hasSqlToken) {
    refreshFromSql();
  } else {
    releaseSyncState = retainSyncStateListener();
    const classAliases = studentClassGrade ? getExaminationClassAliases(studentClassGrade) : [];
    const examsQuery = studentClassGrade && classAliases.length > 0
      ? query(collection(db, 'examinations'), where('classGrade', 'in', classAliases), limit(200))
      : filterPublishedOnly
        ? query(collection(db, 'examinations'), where('status', '==', 'published'), limit(200))
        : query(collection(db, 'examinations'), limit(500));

    unsubFirestore = attachGuardedSnapshot(() =>
      onSnapshot(
        examsQuery,
        { includeMetadataChanges: false },
        snapshot => {
          hasAnyRemote = true;
          if (!snapshot.metadata.fromCache) {
            hasServerSnapshot = true;
          }
          const deletedIds = getDeletedExamIds();
          const list: Examination[] = [];
          snapshot.forEach(docSnap => {
            if (!deletedIds.has(docSnap.id) && !pendingExamDeletes.has(docSnap.id)) {
              list.push({ id: docSnap.id, ...docSnap.data() } as Examination);
            }
          });
          firestoreExams = list;
          emitMerged();
        },
        err => {
          reportFirestoreQuotaIfNeeded(err);
          console.warn('Examinations real-time listener fallback:', err);
        }
      )
    );
  }

  const onSync = (ev?: Event) => {
    const detail = (ev as CustomEvent<{ fromSse?: boolean }> | undefined)?.detail;
    if (detail?.fromSse && getStoredPortalApiToken()) {
      refreshFromSql();
    } else {
      emitMerged();
    }
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('prime_cbt_exams_updated', onSync);
    window.addEventListener('storage', onSync);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (
        ev.data?.type === 'EXAM_SAVED' ||
        ev.data?.type === 'EXAM_DELETED' ||
        ev.data?.type === 'EXAMS_BATCH_DELETED' ||
        ev.data?.type === 'EXAMS_UPDATED' ||
        ev.data?.type === 'TIMER_RESTARTED'
      ) {
        emitMerged();
      }
    };
  } catch {}

  return () => {
    releaseSyncState();
    if (unsubFirestore) unsubFirestore();
    if (typeof window !== 'undefined') {
      window.removeEventListener('prime_cbt_exams_updated', onSync);
      window.removeEventListener('storage', onSync);
    }
    if (bc) {
      try { bc.close(); } catch {}
    }
  };
}

export async function getExaminationById(examId: string): Promise<Examination | null> {
  const deletedIds = getDeletedExamIds();
  if (deletedIds.has(examId) || pendingExamDeletes.has(examId)) return null;

  const pending = pendingExamSaves.get(examId);
  if (pending) return pending;

  try {
    const sqlExam = await fetchPortalEntityByIdFromCloudSql<Examination>('examinations', examId, getFirebaseIdToken).catch(() => null);
    if (sqlExam && !getDeletedExamIds().has(sqlExam.id)) {
      return sqlExam;
    }
    if (!isFirestoreQuotaExhausted()) {
      const ref = doc(db, 'examinations', examId);
      const snap = await getDocServerWithFallback(ref, 2500);
      if (snap.exists() && !getDeletedExamIds().has(snap.id)) {
        return { id: snap.id, ...snap.data() } as Examination;
      }
      if (!snap.metadata.fromCache) {
        return null;
      }
    }
  } catch {}

  try {
    const list = readLocalExaminations();
    const match = list.find(e => e.id === examId);
    if (match && !deletedIds.has(match.id)) return match;
  } catch {}

  return null;
}

export async function saveExamination(exam: Examination): Promise<void> {
  // Clear any tombstone for this exam ID
  pendingExamDeletes.delete(exam.id);
  unmarkExamAsDeleted(exam.id);
  markSchoolBootstrappedLocal();
  invalidateCollectionCache('examinations');

  // Explicitly preserve empty string for cleared dates so merge:true overwrites stale dates in Firestore
  const normalizedExam: Examination = {
    ...exam,
    startDate: (exam.startDate || '').trim(),
    endDate: (exam.endDate || '').trim(),
    updatedAt: new Date().toISOString()
  };
  const cleanExam = sanitizeFirestoreData(normalizedExam);
  const fsPayload = toFirestoreSafeEntityPayload('examinations', cleanExam as unknown as Record<string, unknown>, {
    omitEmptySecrets: false
  });
  pendingExamSaves.set(cleanExam.id, cleanExam);
  stageEntityForFirestoreSync('examinations', cleanExam.id, fsPayload);

  // 1. Immediately mirror to localStorage without resurrecting default exams
  try {
    const list = readLocalExaminations();
    const filtered = list.filter(e => e.id !== cleanExam.id);
    const updated = [cleanExam, ...filtered];
    writeLocalExaminations(updated);
  } catch (err) {
    console.warn('LocalStorage exam cache error:', err);
  }

  // 2. Broadcast immediately to student portals and all browser tabs
  broadcastExamSync('EXAM_SAVED', { examId: cleanExam.id, status: cleanExam.status });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'examinations',
    [cleanExam as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const path = `examinations/${cleanExam.id}`;
  const mirrorToFirestore = () =>
    Promise.all([
      setDoc(doc(db, 'examinations', cleanExam.id), fsPayload, { merge: true }),
      clearCloudDeletion('deletedExamIds', cleanExam.id)
    ]).then(() => {
      clearEntityFromFirestoreOutbox('examinations', cleanExam.id, cleanExam.updatedAt);
      const curr = pendingExamSaves.get(cleanExam.id);
      if (curr && curr.updatedAt === cleanExam.updatedAt) {
        pendingExamSaves.delete(cleanExam.id);
      }
    });

  if (sqlSaved) {
    const curr = pendingExamSaves.get(cleanExam.id);
    if (curr && curr.updatedAt === cleanExam.updatedAt) {
      pendingExamSaves.delete(cleanExam.id);
    }
    runFirestoreMirrorBackground(mirrorToFirestore, OperationType.WRITE, path);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorToFirestore(), OperationType.WRITE, path);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving examination');
  }
}

async function deleteExamQuestionsSubcollection(examId: string): Promise<void> {
  try {
    const qSnap = await getDocs(collection(db, 'examinations', examId, 'questions'));
    if (!qSnap.empty) {
      await Promise.all(qSnap.docs.map(d => deleteDoc(d.ref).catch(() => {})));
    }
  } catch {}
}

export async function deleteExamination(examId: string): Promise<void> {
  pendingExamSaves.delete(examId);
  pendingExamDeletes.add(examId);
  markExamAsDeleted(examId);
  markSchoolBootstrappedLocal();
  stageEntityDeleteForFirestoreSync('examinations', [examId]);

  // Update localStorage immediately
  try {
    const raw = localStorage.getItem('prime_cbt_saved_examinations');
    if (raw) {
      const list: Examination[] = JSON.parse(raw);
      localStorage.setItem('prime_cbt_saved_examinations', JSON.stringify(list.filter(e => e.id !== examId)));
    }
    localStorage.removeItem(`prime_cbt_questions_${examId}`);
  } catch (e) {}

  // Broadcast deletion to student portals and tabs immediately
  invalidateCollectionCache('examinations');
  broadcastExamSync('EXAM_DELETED', { examId });

  const sqlDeleted = await deletePortalEntityInCloudSql('examinations', examId, getFirebaseIdToken).catch(() => false);

  const path = `examinations/${examId}`;
  const mirrorDelete = () =>
    Promise.all([
      deleteDoc(doc(db, 'examinations', examId)),
      deleteExamQuestionsSubcollection(examId),
      recordCloudDeletion('deletedExamIds', [examId])
    ])
      .then(() => {
        clearEntityDeleteFromFirestoreOutbox('examinations', [examId]);
      })
      .finally(() => {
        pendingExamDeletes.delete(examId);
      });

  if (sqlDeleted) {
    pendingExamDeletes.delete(examId);
    runFirestoreMirrorBackground(mirrorDelete, OperationType.DELETE, path);
  } else {
    let fbDeleted = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorDelete(), OperationType.DELETE, path, 12000);
        fbDeleted = true;
      } catch {}
    } else {
      pendingExamDeletes.delete(examId);
    }
    assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting examination');
  }
}

// Mass Delete Examinations
export async function deleteExaminationsBatch(examIds: string[]): Promise<void> {
  if (!examIds || examIds.length === 0) return;
  examIds.forEach(id => {
    pendingExamSaves.delete(id);
    pendingExamDeletes.add(id);
  });
  markExamsAsDeletedBatch(examIds);
  markSchoolBootstrappedLocal();
  stageEntityDeleteForFirestoreSync('examinations', examIds);

  const idSet = new Set(examIds);
  try {
    const raw = localStorage.getItem('prime_cbt_saved_examinations');
    if (raw) {
      const list: Examination[] = JSON.parse(raw);
      localStorage.setItem('prime_cbt_saved_examinations', JSON.stringify(list.filter(e => !idSet.has(e.id))));
    }
    examIds.forEach(id => localStorage.removeItem(`prime_cbt_questions_${id}`));
  } catch (e) {}

  // Broadcast mass deletion immediately
  invalidateCollectionCache('examinations');
  broadcastExamSync('EXAMS_BATCH_DELETED', { examIds });

  const sqlResults = await Promise.all(
    examIds.map(id => deletePortalEntityInCloudSql('examinations', id, getFirebaseIdToken).catch(() => false))
  );
  const allSqlDeleted = sqlResults.every(Boolean);

  const mirrorDeleteBatch = () =>
    Promise.all([
      ...examIds.map(async (id) => {
        await deleteDoc(doc(db, 'examinations', id));
        await deleteExamQuestionsSubcollection(id);
      }),
      recordCloudDeletion('deletedExamIds', examIds)
    ])
      .then(() => {
        clearEntityDeleteFromFirestoreOutbox('examinations', examIds);
      })
      .finally(() => {
        examIds.forEach(id => pendingExamDeletes.delete(id));
      });

  if (allSqlDeleted) {
    examIds.forEach(id => pendingExamDeletes.delete(id));
    runFirestoreMirrorBackground(mirrorDeleteBatch, OperationType.DELETE, 'examinations/batch');
  } else {
    let fbDeleted = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorDeleteBatch(), OperationType.DELETE, 'examinations/batch', 12000);
        fbDeleted = true;
      } catch {}
    } else {
      examIds.forEach(id => pendingExamDeletes.delete(id));
    }
    assertSqlPrimaryWriteSuccess(allSqlDeleted, fbDeleted, 'Batch deleting examinations');
  }
}

// Restart Student Exam Timer & Unlock Retake (Preserves all prior exam submissions as 1st Exam, 2nd Exam, etc.)
export async function restartStudentExamTimer(studentId: string, examId: string): Promise<void> {
  const attemptId = `attempt_${studentId}_${examId}`;
  const now = new Date().toISOString();

  // 1. Clear local active timer/answers cache (keep past submissions intact!)
  try {
    localStorage.removeItem(`prime_cbt_attempt_${attemptId}`);
    localStorage.removeItem(`cbt_timer_${attemptId}`);
    localStorage.removeItem(`cbt_answers_${attemptId}`);
    localStorage.removeItem(`cbt_flagged_${attemptId}`);
    sessionStorage.removeItem(`prime_cbt_attempt_${attemptId}`);
  } catch (e) {}

  const retakeAttempt: ExamAttempt = {
    id: attemptId,
    examId,
    studentId,
    studentAdmissionNumber: '',
    studentName: '',
    startTime: now,
    endTime: now,
    status: 'retake_granted',
    savedAnswers: {},
    flaggedQuestions: {},
    lastHeartbeatAt: now,
    retakeGrantedAt: now
  };

  try {
    localStorage.setItem(`prime_cbt_attempt_${attemptId}`, JSON.stringify(retakeAttempt));
  } catch {}

  // 2. Broadcast immediately so student dashboard/screen enables retake right now
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('prime_cbt_timer_restarted', { detail: { studentId, examId, retakeGrantedAt: now } }));
    window.dispatchEvent(new CustomEvent('prime_cbt_exams_updated', { detail: { type: 'TIMER_RESTARTED', studentId, examId } }));
    window.dispatchEvent(new Event('storage'));
    try {
      const bc = new BroadcastChannel('prime_cbt_sync_channel');
      bc.postMessage({ type: 'TIMER_RESTARTED', studentId, examId, retakeGrantedAt: now, timestamp: Date.now() });
      bc.close();
    } catch (e) {}
  }

  // 3. Save to Cloud SQL first, mirror retake unlock to Firestore in background
  const sqlAttempt = await saveAttemptToCloudSql(attemptId, retakeAttempt, getFirebaseIdToken).catch(() => null);
  const mirrorFs = () => setDoc(doc(db, 'attempts', attemptId), sanitizeFirestoreData(retakeAttempt), { merge: true });
  if (sqlAttempt) {
    runFirestoreMirrorBackground(mirrorFs, OperationType.WRITE, `attempts/${attemptId}`);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorFs(), OperationType.WRITE, `attempts/${attemptId}`);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(Boolean(sqlAttempt), fbSaved, 'Granting exam retake');
  }
}

export async function markExamAttemptSubmitted(attemptId: string): Promise<void> {
  const now = new Date().toISOString();
  try {
    localStorage.removeItem(`prime_cbt_attempt_${attemptId}`);
  } catch {}
  const sqlAttempt = await saveAttemptToCloudSql(attemptId, { status: 'submitted', lastHeartbeatAt: now }, getFirebaseIdToken).catch(() => null);
  const mirrorFs = () =>
    setDoc(
      doc(db, 'attempts', attemptId),
      { status: 'submitted', lastHeartbeatAt: now },
      { merge: true }
    );
  if (sqlAttempt) {
    runFirestoreMirrorBackground(mirrorFs, OperationType.WRITE, `attempts/${attemptId}`);
  } else if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    await commitFirestoreFast(mirrorFs(), OperationType.WRITE, `attempts/${attemptId}`).catch(() => {});
  }
}

export async function fetchStudentAttempts(studentId: string): Promise<ExamAttempt[]> {
  const map = new Map<string, ExamAttempt>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(`prime_cbt_attempt_attempt_${studentId}_`)) {
        const raw = localStorage.getItem(k);
        if (raw) {
          const parsed = JSON.parse(raw) as ExamAttempt;
          if (parsed && parsed.id) map.set(parsed.id, parsed);
        }
      }
    }
  } catch {}

  try {
    const sqlAttempts = await fetchAttemptsFromCloudSql({ studentId }, getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlAttempts)) {
      sqlAttempts.forEach(a => {
        if (a?.id) map.set(a.id, a);
      });
      return Array.from(map.values());
    }
    if (!isFirestoreQuotaExhausted()) {
      const q = query(collection(db, 'attempts'), where('studentId', '==', studentId));
      const snap = await getDocsServerWithFallback(q, 3500).catch(() => getDocsFromCache(q));
      snap.forEach(d => {
        const data = { id: d.id, ...d.data() } as ExamAttempt;
        map.set(d.id, data);
      });
    }
  } catch {}

  return Array.from(map.values());
}

function extractQuestionCreatedMs(id?: string): number {
  if (!id) return 0;
  const match = id.match(/(?:^|[-_])(1\d{12})(?:[-_]|$)/);
  return match ? Number(match[1]) : 0;
}

export function hasDuplicateOrGappedQuestionNumbers(questions: Question[]): boolean {
  if (!questions || questions.length === 0) return false;
  const sorted = [...questions].sort(
    (a, b) => (Number(a.questionNumber) || 0) - (Number(b.questionNumber) || 0)
  );
  for (let i = 0; i < sorted.length; i++) {
    if (Number(sorted[i].questionNumber) !== i + 1) return true;
  }
  return false;
}

export function arrangeSequentialQuestionNumbers(
  list: Question[],
  preferredSubject?: string
): Question[] {
  if (!list || list.length === 0) return [];
  const normPref = (preferredSubject || '').trim().toLowerCase();

  const byId = new Map<string, Question>();
  list.forEach(q => {
    if (q && q.id) byId.set(q.id, q);
  });
  const uniqueList = Array.from(byId.values());

  // Group by normalized subject so same-subject questions remain cleanly arranged together
  const subjectGroups = new Map<string, Question[]>();
  uniqueList.forEach(q => {
    const subjRaw = (q.subject || preferredSubject || 'General').trim();
    const subjKey = subjRaw.toLowerCase();
    const arr = subjectGroups.get(subjKey) || [];
    arr.push(
      preferredSubject && (!q.subject || q.subject === 'General')
        ? { ...q, subject: preferredSubject }
        : q
    );
    subjectGroups.set(subjKey, arr);
  });

  const orderedSubjectKeys = Array.from(subjectGroups.keys()).sort((a, b) => {
    if (normPref) {
      if (a === normPref && b !== normPref) return -1;
      if (b === normPref && a !== normPref) return 1;
    }
    return a.localeCompare(b);
  });

  const arranged: Question[] = [];

  for (const subjKey of orderedSubjectKeys) {
    const group = subjectGroups.get(subjKey) || [];
    const preSorted = [...group].sort((a, b) => {
      const nDiff = (Number(a.questionNumber) || 999999) - (Number(b.questionNumber) || 999999);
      if (nDiff !== 0) return nDiff;
      const tDiff = extractQuestionCreatedMs(a.id) - extractQuestionCreatedMs(b.id);
      if (tDiff !== 0) return tDiff;
      return (a.id || '').localeCompare(b.id || '');
    });

    // Separate duplicate numberings into sequential waves so Batch 1 (Q1-20) stays before Batch 2 (Q21-40)
    const waves: Question[][] = [];
    for (const q of preSorted) {
      const qNum = Number(q.questionNumber) || 0;
      let placed = false;
      for (const wave of waves) {
        if (!wave.some(existing => (Number(existing.questionNumber) || 0) === qNum)) {
          wave.push(q);
          placed = true;
          break;
        }
      }
      if (!placed) {
        waves.push([q]);
      }
    }

    waves.forEach(wave => {
      wave.sort((a, b) => (Number(a.questionNumber) || 999999) - (Number(b.questionNumber) || 999999));
      arranged.push(...wave);
    });
  }

  return arranged.map((q, idx) => ({
    ...q,
    questionNumber: idx + 1
  }));
}

function readLocalQuestionsCache(examId: string): Question[] {
  try {
    const raw = localStorage.getItem(`prime_cbt_questions_${examId}`);
    if (raw) {
      const parsed: Question[] = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.sort(
          (a, b) =>
            (Number(a.questionNumber) || 0) - (Number(b.questionNumber) || 0) ||
            (a.id || '').localeCompare(b.id || '')
        );
      }
    }
  } catch {}
  return [];
}

function writeLocalQuestionsCache(examId: string, list: Question[]): void {
  try {
    localStorage.setItem(`prime_cbt_questions_${examId}`, JSON.stringify(list));
  } catch {}
  try {
    const exams = readLocalExaminations();
    let modified = false;
    const now = new Date().toISOString();
    const updated = exams.map(e => {
      if (e.id === examId) {
        modified = true;
        return { ...e, totalQuestions: list.length, updatedAt: now };
      }
      return e;
    });
    if (modified) writeLocalExaminations(updated);
  } catch {}
}

const questionsFetchCache = new Map<string, { questions: Question[]; fetchedAt: number }>();
const inFlightQuestionsFetch = new Map<string, Promise<Question[]>>();
const QUESTIONS_CACHE_TTL_MS = 60_000;

function invalidateQuestionsCache(examId?: string) {
  if (examId) {
    questionsFetchCache.delete(examId);
    inFlightQuestionsFetch.delete(examId);
  } else {
    questionsFetchCache.clear();
    inFlightQuestionsFetch.clear();
  }
}

// Question Service methods (Cloud SQL Primary with TTL Cache + Deduplication + Firestore Mirror)
export async function fetchQuestions(examId: string, forceServer = false): Promise<Question[]> {
  if (getDeletedExamIds().has(examId) || pendingExamDeletes.has(examId)) {
    return [];
  }

  const now = Date.now();
  if (!forceServer) {
    const cachedMem = questionsFetchCache.get(examId);
    if (cachedMem && now - cachedMem.fetchedAt < QUESTIONS_CACHE_TTL_MS) {
      return cachedMem.questions;
    }
    const existingFlight = inFlightQuestionsFetch.get(examId);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const loadPromise = (async (): Promise<Question[]> => {
    const colRef = collection(db, 'examinations', examId, 'questions');
    const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;

    try {
      const sqlQuestions = await fetchQuestionsFromCloudSql(examId, getFirebaseIdToken).catch(() => null);
      if (Array.isArray(sqlQuestions)) {
        const sortedSql = [...sqlQuestions].sort(
          (a, b) =>
            (Number(a.questionNumber) || 0) - (Number(b.questionNumber) || 0) ||
            extractQuestionCreatedMs(a.id) - extractQuestionCreatedMs(b.id) ||
            (a.id || '').localeCompare(b.id || '')
        );
        questionsFetchCache.set(examId, { questions: sortedSql, fetchedAt: Date.now() });
        try {
          localStorage.setItem(`prime_cbt_questions_${examId}`, JSON.stringify(sortedSql));
        } catch {}
        return sortedSql;
      }

      const snapshot =
        isOnline && !isFirestoreQuotaExhausted()
          ? (forceServer ? await getDocsServerWithFallback(colRef, 4500) : await getDocs(colRef))
          : await getDocs(colRef);

      if (!snapshot.metadata.fromCache || !isOnline) {
        const questions: Question[] = [];
        snapshot.forEach(docSnap => {
          questions.push({ id: docSnap.id, ...docSnap.data() } as Question);
        });
        const sorted = questions.sort(
          (a, b) =>
            (Number(a.questionNumber) || 0) - (Number(b.questionNumber) || 0) ||
            extractQuestionCreatedMs(a.id) - extractQuestionCreatedMs(b.id) ||
            (a.id || '').localeCompare(b.id || '')
        );
        if (sorted.length > 0 || !snapshot.metadata.fromCache) {
          questionsFetchCache.set(examId, { questions: sorted, fetchedAt: Date.now() });
          try {
            localStorage.setItem(`prime_cbt_questions_${examId}`, JSON.stringify(sorted));
          } catch {}
          return sorted;
        }
      }
    } catch (error) {
      reportFirestoreQuotaIfNeeded(error);
      console.warn('Questions fetch fallback to local cache:', examId, error);
    } finally {
      inFlightQuestionsFetch.delete(examId);
    }

    const cached = readLocalQuestionsCache(examId);
    if (cached.length > 0) {
      questionsFetchCache.set(examId, { questions: cached, fetchedAt: Date.now() });
      return cached;
    }

    if (!isSchoolBootstrapped()) {
      return DEFAULT_QUESTIONS_MAP[examId] || [];
    }
    return [];
  })();

  if (!forceServer) {
    inFlightQuestionsFetch.set(examId, loadPromise);
  }
  return loadPromise;
}

// Re-indexes all questions in an examination sequentially (1..N) without duplicates or gaps and persists to Cloud SQL + Firestore
export async function renumberExamQuestions(
  examId: string,
  preferredSubject?: string
): Promise<Question[]> {
  if (!examId || getDeletedExamIds().has(examId) || pendingExamDeletes.has(examId)) {
    return [];
  }

  let subjectHint = preferredSubject;
  if (!subjectHint) {
    const localExam = readLocalExaminations().find(e => e.id === examId);
    if (localExam?.subjectName) {
      subjectHint = localExam.subjectName;
    } else {
      const remoteExam = await getExaminationById(examId).catch(() => null);
      if (remoteExam?.subjectName) subjectHint = remoteExam.subjectName;
    }
  }

  const colRef = collection(db, 'examinations', examId, 'questions');
  const existingMap = new Map<string, Question>();
  readLocalQuestionsCache(examId).forEach(q => {
    if (q && q.id) existingMap.set(q.id, q);
  });

  try {
    const sqlQs = await fetchQuestionsFromCloudSql(examId, getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlQs)) {
      existingMap.clear();
      sqlQs.forEach(q => {
        if (q?.id) existingMap.set(q.id, q);
      });
    } else if (!isFirestoreQuotaExhausted()) {
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      const snap = isOnline
        ? await getDocsServerWithFallback(colRef, 4500)
        : await getDocs(colRef);
      if (!snap.metadata.fromCache) {
        existingMap.clear();
      }
      snap.forEach(d => {
        existingMap.set(d.id, { id: d.id, ...d.data() } as Question);
      });
    }
  } catch {}

  const rawList = Array.from(existingMap.values());
  const arranged = arrangeSequentialQuestionNumbers(rawList, subjectHint);
  writeLocalQuestionsCache(examId, arranged);

  const prevById = new Map<string, Question>();
  rawList.forEach(q => prevById.set(q.id, q));

  const changedDocs = arranged.filter(q => {
    const prev = prevById.get(q.id);
    return !prev || prev.questionNumber !== q.questionNumber || prev.subject !== q.subject;
  });

  const now = new Date().toISOString();
  const sqlSavedList = await saveQuestionsToCloudSql(examId, arranged, true, getFirebaseIdToken).catch(() => null);
  const sqlSaved = Array.isArray(sqlSavedList);

  const commitFirestoreChanges = async () => {
    const CHUNK_SIZE = 350;
    if (changedDocs.length === 0) {
      await setDoc(
        doc(db, 'examinations', examId),
        { totalQuestions: arranged.length, updatedAt: now },
        { merge: true }
      );
      return;
    }
    for (let i = 0; i < changedDocs.length; i += CHUNK_SIZE) {
      const chunk = changedDocs.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      chunk.forEach(q => {
        batch.set(doc(db, 'examinations', examId, 'questions', q.id), sanitizeFirestoreData(q), { merge: true });
      });
      if (i + CHUNK_SIZE >= changedDocs.length) {
        batch.set(
          doc(db, 'examinations', examId),
          { totalQuestions: arranged.length, updatedAt: now },
          { merge: true }
        );
      }
      await batch.commit();
    }
  };

  if (sqlSaved) {
    const localExam = readLocalExaminations().find(e => e.id === examId);
    if (localExam) {
      void savePortalEntitiesToCloudSql(
        'examinations',
        [{ ...localExam, totalQuestions: arranged.length, updatedAt: now } as unknown as { id: string } & Record<string, unknown>],
        getFirebaseIdToken
      ).catch(() => false);
    }
    runFirestoreMirrorBackground(commitFirestoreChanges, OperationType.WRITE, `examinations/${examId}/questions/renumber`);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(commitFirestoreChanges(), OperationType.WRITE, `examinations/${examId}/questions/renumber`, 10000);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Renumbering exam questions');
  }
  invalidateQuestionsCache(examId);
  broadcastExamSync('EXAM_SAVED', { examId });
  return arranged;
}

export async function saveQuestion(examId: string, question: Question): Promise<void> {
  const cleanQuestion = sanitizeFirestoreData(question);
  const existingMap = new Map<string, Question>();
  readLocalQuestionsCache(examId).forEach(q => {
    if (q && q.id) existingMap.set(q.id, q);
  });

  if (existingMap.size === 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
    try {
      const sqlQs = await fetchQuestionsFromCloudSql(examId, getFirebaseIdToken).catch(() => null);
      if (Array.isArray(sqlQs)) {
        sqlQs.forEach(q => {
          if (q?.id) existingMap.set(q.id, q);
        });
      } else if (!isFirestoreQuotaExhausted()) {
        const snap = await getDocsServerWithFallback(collection(db, 'examinations', examId, 'questions'), 3000);
        snap.forEach(d => {
          existingMap.set(d.id, { id: d.id, ...d.data() } as Question);
        });
      }
    } catch {}
  }

  const prevExisting = Array.from(existingMap.values());
  const others = arrangeSequentialQuestionNumbers(
    prevExisting.filter(q => q.id !== cleanQuestion.id),
    cleanQuestion.subject
  );

  const requestedPos = Math.max(
    1,
    Math.min(others.length + 1, Number(cleanQuestion.questionNumber) || others.length + 1)
  );
  const mergedOrdered = [...others];
  mergedOrdered.splice(requestedPos - 1, 0, cleanQuestion);
  const finalOrdered = mergedOrdered.map((q, idx) => ({
    ...q,
    questionNumber: idx + 1
  }));

  writeLocalQuestionsCache(examId, finalOrdered);

  const prevNumMap = new Map<string, number>();
  prevExisting.forEach(q => prevNumMap.set(q.id, Number(q.questionNumber)));
  const docsToWrite = finalOrdered.filter(
    q => q.id === cleanQuestion.id || prevNumMap.get(q.id) !== q.questionNumber
  );

  const path = `examinations/${examId}/questions/${cleanQuestion.id}`;
  const now = new Date().toISOString();
  const sqlSavedList = await saveQuestionsToCloudSql(examId, finalOrdered, true, getFirebaseIdToken).catch(() => null);
  const sqlSaved = Array.isArray(sqlSavedList);

  const mirrorToFirestore = async () => {
    const batch = writeBatch(db);
    docsToWrite.forEach(q => {
      batch.set(doc(db, 'examinations', examId, 'questions', q.id), sanitizeFirestoreData(q), { merge: true });
    });
    batch.set(
      doc(db, 'examinations', examId),
      { totalQuestions: finalOrdered.length, updatedAt: now },
      { merge: true }
    );
    await batch.commit();
  };

  if (sqlSaved) {
    const localExam = readLocalExaminations().find(e => e.id === examId);
    if (localExam) {
      void savePortalEntitiesToCloudSql(
        'examinations',
        [{ ...localExam, totalQuestions: finalOrdered.length, updatedAt: now } as unknown as { id: string } & Record<string, unknown>],
        getFirebaseIdToken
      ).catch(() => false);
    }
    runFirestoreMirrorBackground(mirrorToFirestore, OperationType.WRITE, path);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(mirrorToFirestore(), OperationType.WRITE, path);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving exam question');
  }
  invalidateQuestionsCache(examId);
  broadcastExamSync('EXAM_SAVED', { examId });
}

// Batch save questions atomically to Cloud SQL + background Firestore mirror
export async function saveQuestionsBatch(examId: string, newQuestions: Question[], replaceExisting = true): Promise<void> {
  const cleanNew = newQuestions.map(q => sanitizeFirestoreData(q));
  const examMeta = readLocalExaminations().find(e => e.id === examId);
  const subjectHint = examMeta?.subjectName || cleanNew.find(q => q.subject && q.subject !== 'General')?.subject;

  let existingRemote: Question[] = [];
  const existingIdsOnServer = new Set<string>();
  try {
    const sqlQs = await fetchQuestionsFromCloudSql(examId, getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlQs)) {
      sqlQs.forEach(q => {
        if (q?.id) {
          existingIdsOnServer.add(q.id);
          existingRemote.push(q);
        }
      });
    } else if (!isFirestoreQuotaExhausted()) {
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      const colRef = collection(db, 'examinations', examId, 'questions');
      const existingSnap = isOnline
        ? await getDocsServerWithFallback(colRef, 4500)
        : await getDocs(colRef);
      existingSnap.forEach(d => {
        existingIdsOnServer.add(d.id);
        existingRemote.push({ id: d.id, ...d.data() } as Question);
      });
    } else {
      existingRemote = readLocalQuestionsCache(examId);
    }
  } catch {
    existingRemote = readLocalQuestionsCache(examId);
  }

  const newIds = new Set(cleanNew.map(q => q.id));
  let finalList: Question[] = [];
  let changedExisting: Question[] = [];

  if (replaceExisting) {
    finalList = arrangeSequentialQuestionNumbers(cleanNew, subjectHint);
  } else {
    const baseExisting =
      existingRemote.length > 0 ? existingRemote : readLocalQuestionsCache(examId);
    const keptExistingRaw = baseExisting.filter(q => !newIds.has(q.id));
    const arrangedExisting = arrangeSequentialQuestionNumbers(keptExistingRaw, subjectHint);

    const prevNumMap = new Map<string, number>();
    keptExistingRaw.forEach(q => prevNumMap.set(q.id, Number(q.questionNumber)));
    changedExisting = arrangedExisting.filter(q => prevNumMap.get(q.id) !== q.questionNumber);

    const incomingSorted = [...cleanNew].sort(
      (a, b) => (Number(a.questionNumber) || 0) - (Number(b.questionNumber) || 0)
    );
    const offset = arrangedExisting.length;
    const numberedIncoming = incomingSorted.map((q, idx) => ({
      ...q,
      subject: q.subject && q.subject !== 'General' ? q.subject : subjectHint || q.subject || 'General',
      questionNumber: offset + idx + 1
    }));

    finalList = [...arrangedExisting, ...numberedIncoming];
  }

  writeLocalQuestionsCache(examId, finalList);

  const now = new Date().toISOString();
  const sqlSavedList = await saveQuestionsToCloudSql(examId, finalList, true, getFirebaseIdToken).catch(() => null);
  const sqlSaved = Array.isArray(sqlSavedList);

  const syncBatch = async () => {
    const deleteRefs: ReturnType<typeof doc>[] = [];
    if (replaceExisting) {
      const keepIds = new Set(finalList.map(q => q.id));
      existingIdsOnServer.forEach(id => {
        if (!keepIds.has(id)) {
          deleteRefs.push(doc(db, 'examinations', examId, 'questions', id));
        }
      });
    }

    const docsToUpsert = replaceExisting
      ? finalList
      : [...changedExisting, ...finalList.filter(q => newIds.has(q.id))];

    const CHUNK_SIZE = 350;

    type BatchOp =
      | { type: 'delete'; ref: ReturnType<typeof doc> }
      | { type: 'set'; q: Question };

    const allOps: BatchOp[] = [
      ...deleteRefs.map(ref => ({ type: 'delete' as const, ref })),
      ...docsToUpsert.map(q => ({ type: 'set' as const, q: sanitizeFirestoreData(q) }))
    ];

    if (allOps.length === 0) {
      const batch = writeBatch(db);
      batch.set(
        doc(db, 'examinations', examId),
        { totalQuestions: finalList.length, updatedAt: now },
        { merge: true }
      );
      await batch.commit();
      return;
    }

    for (let i = 0; i < allOps.length; i += CHUNK_SIZE) {
      const chunk = allOps.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      chunk.forEach(op => {
        if (op.type === 'delete') {
          batch.delete(op.ref);
        } else {
          batch.set(doc(db, 'examinations', examId, 'questions', op.q.id), op.q, { merge: true });
        }
      });
      if (i + CHUNK_SIZE >= allOps.length) {
        batch.set(
          doc(db, 'examinations', examId),
          { totalQuestions: finalList.length, updatedAt: now },
          { merge: true }
        );
      }
      await batch.commit();
    }
  };

  if (sqlSaved) {
    if (examMeta) {
      void savePortalEntitiesToCloudSql(
        'examinations',
        [{ ...examMeta, totalQuestions: finalList.length, updatedAt: now } as unknown as { id: string } & Record<string, unknown>],
        getFirebaseIdToken
      ).catch(() => false);
    }
    runFirestoreMirrorBackground(syncBatch, OperationType.WRITE, `examinations/${examId}/questions`);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(syncBatch(), OperationType.WRITE, `examinations/${examId}/questions`, 15000);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving exam questions batch');
  }
  invalidateQuestionsCache(examId);
  broadcastExamSync('EXAM_SAVED', { examId });
}

export async function deleteQuestion(examId: string, questionId: string): Promise<void> {
  const localBefore = readLocalQuestionsCache(examId).filter(q => q.id !== questionId);
  const renumberedLocal = localBefore.length > 0 ? arrangeSequentialQuestionNumbers(localBefore) : [];
  writeLocalQuestionsCache(examId, renumberedLocal);

  const path = `examinations/${examId}/questions/${questionId}`;
  const now = new Date().toISOString();

  const sqlDeleted = await deleteQuestionInCloudSql(examId, questionId, getFirebaseIdToken).catch(() => false);
  if (sqlDeleted) {
    const sqlRemaining = await fetchQuestionsFromCloudSql(examId, getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlRemaining)) {
      const arrangedSql = arrangeSequentialQuestionNumbers(sqlRemaining);
      writeLocalQuestionsCache(examId, arrangedSql);
      if (arrangedSql.length > 0) {
        void saveQuestionsToCloudSql(examId, arrangedSql, true, getFirebaseIdToken).catch(() => null);
      }
      const examMeta = readLocalExaminations().find(e => e.id === examId);
      if (examMeta) {
        void savePortalEntitiesToCloudSql(
          'examinations',
          [{ ...examMeta, totalQuestions: arrangedSql.length, updatedAt: now } as unknown as { id: string } & Record<string, unknown>],
          getFirebaseIdToken
        ).catch(() => false);
      }
    }
  }

  const runFirestoreDelete = async () => {
    await deleteDoc(doc(db, 'examinations', examId, 'questions', questionId));
    try {
      const colRef = collection(db, 'examinations', examId, 'questions');
      const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;
      const snap = isOnline
        ? await getDocsServerWithFallback(colRef, 4000)
        : await getDocs(colRef);
      const remaining: Question[] = [];
      snap.forEach(d => {
        if (d.id !== questionId) remaining.push({ id: d.id, ...d.data() } as Question);
      });

      const arranged = arrangeSequentialQuestionNumbers(remaining);
      const prevMap = new Map<string, number>();
      remaining.forEach(q => prevMap.set(q.id, Number(q.questionNumber)));
      const shifted = arranged.filter(q => prevMap.get(q.id) !== q.questionNumber);

      writeLocalQuestionsCache(examId, arranged);

      const batch = writeBatch(db);
      shifted.forEach(q => {
        batch.set(doc(db, 'examinations', examId, 'questions', q.id), sanitizeFirestoreData(q), { merge: true });
      });
      batch.set(
        doc(db, 'examinations', examId),
        { totalQuestions: arranged.length, updatedAt: now },
        { merge: true }
      );
      await batch.commit();
    } catch {}
  };

  if (sqlDeleted) {
    runFirestoreMirrorBackground(runFirestoreDelete, OperationType.DELETE, path);
  } else {
    let fbDeleted = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(runFirestoreDelete(), OperationType.DELETE, path);
        fbDeleted = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting exam question');
  }
  invalidateQuestionsCache(examId);
  broadcastExamSync('EXAM_SAVED', { examId });
}

// -------------------------------------------------------------
// Campus Communications & WhatsApp-Style Real-Time Chat Services
// -------------------------------------------------------------
function broadcastChatSync(channelId: string) {
  try {
    const bc = new BroadcastChannel('prime_cbt_chat_channel');
    bc.postMessage({ type: 'CHAT_UPDATED', channelId });
    bc.close();
  } catch {}
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('campusChatUpdated', { detail: { channelId } }));
  }
}

function readLocalChannelMessages(channelId: string): ChatMessage[] {
  try {
    const raw = localStorage.getItem(`prime_cbt_chat_${channelId}`);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function writeLocalChannelMessages(channelId: string, msgs: ChatMessage[]) {
  try {
    void idbSet(`prime_cbt_chat_${channelId}`, msgs.slice(0, 250));
    safeLocalStorageSet(
      `prime_cbt_chat_${channelId}`,
      JSON.stringify(compactMessagesForLocalStorage(msgs, 50)),
      'normal'
    );
  } catch {}
}

function mergeSortedMessages(a: ChatMessage[], b: ChatMessage[], descending = false): ChatMessage[] {
  const map: Record<string, ChatMessage> = {};
  a.forEach(m => { if (m && m.id) map[m.id] = m; });
  b.forEach(m => { if (m && m.id) map[m.id] = m; });
  return Object.values(map).sort((x, y) => {
    const diff = new Date(x.timestamp).getTime() - new Date(y.timestamp).getTime();
    return descending ? -diff : diff;
  });
}

export async function fetchChatMessages(channelId: string): Promise<ChatMessage[]> {
  const cached = readLocalChannelMessages(channelId);
  try {
    const sqlMsgs = await fetchPortalEntitiesFromCloudSql<ChatMessage>('chat_messages', getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlMsgs)) {
      const channelMsgs = sqlMsgs.filter(m => m && m.channelId === channelId);
      const sorted = mergeSortedMessages([], channelMsgs);
      writeLocalChannelMessages(channelId, sorted);
      return sorted;
    }

    const q = query(collection(db, 'chat_messages'), where('channelId', '==', channelId), limit(150));
    const snapshot = await getDocs(q);
    if (!snapshot.empty) {
      const msgs: ChatMessage[] = [];
      snapshot.forEach(docSnap => {
        msgs.push({ id: docSnap.id, ...docSnap.data() } as ChatMessage);
      });
      const sorted = mergeSortedMessages(cached, msgs);
      writeLocalChannelMessages(channelId, sorted);
      return sorted;
    }
  } catch (e) {
    reportFirestoreQuotaIfNeeded(e);
    console.warn('Chat fetch fallback:', e);
  }
  return cached;
}

export function subscribeChatMessages(
  channelId: string,
  onUpdate: (msgs: ChatMessage[]) => void
): () => void {
  let active = true;
  // Emit cached immediately for instant zero-lag WhatsApp UI
  onUpdate(readLocalChannelMessages(channelId));

  const pullChannelFromSql = async () => {
    if (!active || !getStoredPortalApiToken()) return;
    try {
      const sqlMsgs = await fetchPortalEntitiesFromCloudSql<ChatMessage>('chat_messages', getFirebaseIdToken).catch(() => null);
      if (!active || !Array.isArray(sqlMsgs)) return;
      const channelMsgs = mergeSortedMessages([], sqlMsgs.filter(m => m && m.channelId === channelId));
      writeLocalChannelMessages(channelId, channelMsgs);
      onUpdate(channelMsgs);
    } catch {}
  };

  if (getStoredPortalApiToken()) {
    void pullChannelFromSql();
  }

  const unsubFirestore = !getStoredPortalApiToken()
    ? attachGuardedSnapshot(() =>
        onSnapshot(
          query(collection(db, 'chat_messages'), where('channelId', '==', channelId), limit(150)),
          (snapshot) => {
            const remote: ChatMessage[] = [];
            snapshot.forEach(docSnap => {
              remote.push({ id: docSnap.id, ...docSnap.data() } as ChatMessage);
            });
            const merged = mergeSortedMessages(readLocalChannelMessages(channelId), remote);
            writeLocalChannelMessages(channelId, merged);
            onUpdate(merged);
          },
          (err) => {
            reportFirestoreQuotaIfNeeded(err);
            console.warn('Real-time channel subscription fallback:', err);
          }
        )
      )
    : () => {};

  const handleLocalSync = (ev?: Event) => {
    const customEv = ev as CustomEvent<{ channelId?: string; fromSse?: boolean }> | undefined;
    if (customEv?.detail?.fromSse && getStoredPortalApiToken()) {
      void pullChannelFromSql();
      return;
    }
    onUpdate(readLocalChannelMessages(channelId));
  };

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_chat_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.channelId === channelId) {
        handleLocalSync();
      }
    };
  } catch {}

  if (typeof window !== 'undefined') {
    window.addEventListener('campusChatUpdated', handleLocalSync);
  }

  return () => {
    active = false;
    unsubFirestore();
    if (bc) {
      try { bc.close(); } catch {}
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('campusChatUpdated', handleLocalSync);
    }
  };
}

export function subscribeAllChatMessages(
  onUpdate: (msgs: ChatMessage[]) => void
): () => void {
  let active = true;
  const readMaster = (): ChatMessage[] => {
    try {
      const raw = localStorage.getItem('prime_cbt_all_campus_chats');
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  };

  onUpdate(readMaster());

  const pullMasterFromSql = async () => {
    if (!active || !getStoredPortalApiToken()) return;
    try {
      const sqlMsgs = await fetchPortalEntitiesFromCloudSql<ChatMessage>('chat_messages', getFirebaseIdToken).catch(() => null);
      if (!active || !Array.isArray(sqlMsgs)) return;
      const sorted = mergeSortedMessages([], sqlMsgs, true).slice(0, 250);
      void idbSet('prime_cbt_all_campus_chats', sorted);
      safeLocalStorageSet(
        'prime_cbt_all_campus_chats',
        JSON.stringify(compactMessagesForLocalStorage(sorted, 60)),
        'normal'
      );
      onUpdate(sorted);
    } catch {}
  };

  if (getStoredPortalApiToken()) {
    void pullMasterFromSql();
  }

  const unsubFirestore = !getStoredPortalApiToken()
    ? attachGuardedSnapshot(() =>
        onSnapshot(
          query(collection(db, 'chat_messages'), limit(35)),
          (snapshot) => {
            const remote: ChatMessage[] = [];
            snapshot.forEach(docSnap => {
              remote.push({ id: docSnap.id, ...docSnap.data() } as ChatMessage);
            });
            const merged = mergeSortedMessages(readMaster(), remote, true).slice(0, 250);
            void idbSet('prime_cbt_all_campus_chats', merged);
            safeLocalStorageSet(
              'prime_cbt_all_campus_chats',
              JSON.stringify(compactMessagesForLocalStorage(merged, 60)),
              'normal'
            );
            onUpdate(merged);
          },
          (err) => {
            reportFirestoreQuotaIfNeeded(err);
            console.warn('Master chat subscription fallback:', err);
          }
        )
      )
    : () => {};

  const handleLocalSync = (ev?: Event) => {
    const customEv = ev as CustomEvent<{ fromSse?: boolean }> | undefined;
    if (customEv?.detail?.fromSse && getStoredPortalApiToken()) {
      void pullMasterFromSql();
      return;
    }
    onUpdate(readMaster());
  };

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_chat_channel');
    bc.onmessage = () => handleLocalSync();
  } catch {}

  if (typeof window !== 'undefined') {
    window.addEventListener('campusChatUpdated', handleLocalSync);
  }

  return () => {
    active = false;
    unsubFirestore();
    if (bc) {
      try { bc.close(); } catch {}
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('campusChatUpdated', handleLocalSync);
    }
  };
}

export async function sendChatMessage(message: ChatMessage): Promise<void> {
  // Sanitize undefined properties so Firestore never rejects optional fields
  const cleanMsg = sanitizeFirestoreData({
    ...message,
    deliveredTo: message.deliveredTo && message.deliveredTo.length > 0 ? message.deliveredTo : [message.senderId],
    readBy: message.readBy && message.readBy.length > 0 ? message.readBy : [message.senderId]
  }) as ChatMessage;

  // 1. Immediately update local caches for instant WhatsApp-speed bubble render
  try {
    const channelList = readLocalChannelMessages(cleanMsg.channelId);
    const updatedChannel = mergeSortedMessages(channelList, [cleanMsg]);
    writeLocalChannelMessages(cleanMsg.channelId, updatedChannel);

    const masterRaw = localStorage.getItem('prime_cbt_all_campus_chats');
    const masterList: ChatMessage[] = masterRaw ? JSON.parse(masterRaw) : [];
    const updatedMaster = mergeSortedMessages(masterList, [cleanMsg], true).slice(0, 1000);
    localStorage.setItem('prime_cbt_all_campus_chats', JSON.stringify(updatedMaster));
  } catch {}

  broadcastChatSync(cleanMsg.channelId);

  // 2. Persist to Cloud SQL primary, then mirror to Firestore in background
  const sqlSaved = await savePortalEntitiesToCloudSql(
    'chat_messages',
    [cleanMsg as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () => setDoc(doc(db, 'chat_messages', cleanMsg.id), cleanMsg, { merge: true }),
      OperationType.WRITE,
      `chat_messages/${cleanMsg.id}`
    );
    return;
  }

  let fbSaved = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await setDoc(doc(db, 'chat_messages', cleanMsg.id), cleanMsg, { merge: true });
      fbSaved = true;
    } catch (e) {
      console.warn('Firestore chat write error:', e);
    }
  }
  assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Sending chat message');
}

function patchLocalChatMessage(
  messageId: string,
  channelId: string,
  updater: (msg: ChatMessage) => ChatMessage
) {
  try {
    const channelList = readLocalChannelMessages(channelId).map(m =>
      m.id === messageId ? updater(m) : m
    );
    writeLocalChannelMessages(channelId, channelList);

    const masterRaw = localStorage.getItem('prime_cbt_all_campus_chats');
    if (masterRaw) {
      const masterList: ChatMessage[] = JSON.parse(masterRaw);
      const updatedMaster = masterList.map(m =>
        m.id === messageId ? updater(m) : m
      );
      localStorage.setItem('prime_cbt_all_campus_chats', JSON.stringify(updatedMaster));
    }
  } catch {}
  broadcastChatSync(channelId);
}

export async function editChatMessage(
  messageId: string,
  channelId: string,
  newText: string
): Promise<void> {
  const cleanText = newText.trim();
  if (!cleanText) return;
  const editedAt = new Date().toISOString();

  let patchedMsg: ChatMessage | undefined;
  patchLocalChatMessage(messageId, channelId, m => {
    patchedMsg = {
      ...m,
      text: cleanText,
      editedAt
    };
    return patchedMsg;
  });

  const sqlPayload = (patchedMsg || { id: messageId, channelId, text: cleanText, editedAt }) as { id: string } & Record<string, unknown>;
  const sqlSaved = await savePortalEntitiesToCloudSql('chat_messages', [sqlPayload], getFirebaseIdToken).catch(() => false);
  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () => updateDoc(doc(db, 'chat_messages', messageId), { text: cleanText, editedAt }),
      OperationType.UPDATE,
      `chat_messages/${messageId}`
    );
    return;
  }

  let fbSaved = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await updateDoc(doc(db, 'chat_messages', messageId), {
        text: cleanText,
        editedAt
      });
      fbSaved = true;
    } catch (e) {
      console.warn('Firestore chat edit error:', e);
    }
  }
  assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Editing chat message');
}

export async function toggleChatReaction(
  messageId: string,
  channelId: string,
  userId: string,
  emoji: string,
  currentReactions?: Record<string, string[]>
): Promise<void> {
  const nextReactions: Record<string, string[]> = {};
  if (currentReactions) {
    for (const [k, users] of Object.entries(currentReactions)) {
      if (Array.isArray(users)) {
        const filtered = users.filter(u => u !== userId);
        if (filtered.length > 0) nextReactions[k] = filtered;
      }
    }
  }
  const alreadyHadThis = currentReactions?.[emoji]?.includes(userId);
  if (!alreadyHadThis) {
    nextReactions[emoji] = [...(nextReactions[emoji] || []), userId];
  }

  let patchedMsg: ChatMessage | undefined;
  patchLocalChatMessage(messageId, channelId, m => {
    patchedMsg = { ...m, reactions: nextReactions };
    return patchedMsg;
  });

  const sqlSaved = patchedMsg
    ? await savePortalEntitiesToCloudSql('chat_messages', [patchedMsg as unknown as { id: string } & Record<string, unknown>], getFirebaseIdToken).catch(() => false)
    : false;
  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () => updateDoc(doc(db, 'chat_messages', messageId), { reactions: nextReactions }),
      OperationType.UPDATE,
      `chat_messages/${messageId}`
    );
    return;
  }
  if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
    try {
      await updateDoc(doc(db, 'chat_messages', messageId), { reactions: nextReactions });
    } catch (e) {
      console.warn('Firestore chat reaction error:', e);
    }
  }
}

export async function toggleStarChatMessage(
  messageId: string,
  channelId: string,
  userId: string,
  currentlyStarred: boolean
): Promise<void> {
  let patchedMsg: ChatMessage | undefined;
  patchLocalChatMessage(messageId, channelId, m => {
    const existing = m.starredBy || [];
    const next = currentlyStarred
      ? existing.filter(id => id !== userId)
      : Array.from(new Set([...existing, userId]));
    patchedMsg = { ...m, starredBy: next };
    return patchedMsg;
  });

  const sqlSaved = patchedMsg
    ? await savePortalEntitiesToCloudSql('chat_messages', [patchedMsg as unknown as { id: string } & Record<string, unknown>], getFirebaseIdToken).catch(() => false)
    : false;
  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () =>
        updateDoc(doc(db, 'chat_messages', messageId), {
          starredBy: currentlyStarred ? arrayRemove(userId) : arrayUnion(userId)
        }),
      OperationType.UPDATE,
      `chat_messages/${messageId}`
    );
    return;
  }
  if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
    try {
      await updateDoc(doc(db, 'chat_messages', messageId), {
        starredBy: currentlyStarred ? arrayRemove(userId) : arrayUnion(userId)
      });
    } catch (e) {
      console.warn('Firestore chat star error:', e);
    }
  }
}

export async function deleteChatMessageForMe(
  messageId: string,
  channelId: string,
  userId: string
): Promise<void> {
  let patchedMsg: ChatMessage | undefined;
  patchLocalChatMessage(messageId, channelId, m => {
    patchedMsg = {
      ...m,
      deletedFor: Array.from(new Set([...(m.deletedFor || []), userId]))
    };
    return patchedMsg;
  });

  const sqlSaved = patchedMsg
    ? await savePortalEntitiesToCloudSql('chat_messages', [patchedMsg as unknown as { id: string } & Record<string, unknown>], getFirebaseIdToken).catch(() => false)
    : false;
  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () => updateDoc(doc(db, 'chat_messages', messageId), { deletedFor: arrayUnion(userId) }),
      OperationType.UPDATE,
      `chat_messages/${messageId}`
    );
    return;
  }
  if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
    try {
      await updateDoc(doc(db, 'chat_messages', messageId), { deletedFor: arrayUnion(userId) });
    } catch (e) {
      console.warn('Firestore chat delete-for-me error:', e);
    }
  }
}

export async function clearChatChannelForMe(
  channelId: string,
  msgs: ChatMessage[],
  userId: string
): Promise<void> {
  const toHide = msgs.filter(m => m.channelId === channelId && !(m.deletedFor || []).includes(userId));
  if (toHide.length === 0) return;

  const updatedPayloads = toHide.map(m => ({
    ...m,
    deletedFor: Array.from(new Set([...(m.deletedFor || []), userId]))
  }));

  try {
    const channelList = readLocalChannelMessages(channelId).map(m => ({
      ...m,
      deletedFor: Array.from(new Set([...(m.deletedFor || []), userId]))
    }));
    writeLocalChannelMessages(channelId, channelList);

    const masterRaw = localStorage.getItem('prime_cbt_all_campus_chats');
    if (masterRaw) {
      const masterList: ChatMessage[] = JSON.parse(masterRaw);
      const updatedMaster = masterList.map(m =>
        m.channelId === channelId
          ? { ...m, deletedFor: Array.from(new Set([...(m.deletedFor || []), userId])) }
          : m
      );
      localStorage.setItem('prime_cbt_all_campus_chats', JSON.stringify(updatedMaster));
    }
  } catch {}
  broadcastChatSync(channelId);

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'chat_messages',
    updatedPayloads as unknown as Array<{ id: string } & Record<string, unknown>>,
    getFirebaseIdToken
  ).catch(() => false);

  const runFsClear = async () => {
    const batch = writeBatch(db);
    toHide.slice(0, 400).forEach(m => {
      batch.update(doc(db, 'chat_messages', m.id), {
        deletedFor: arrayUnion(userId)
      });
    });
    await batch.commit();
  };

  if (sqlSaved) {
    runFirestoreMirrorBackground(runFsClear, OperationType.WRITE, `chat_messages/${channelId}`);
    return;
  }
  if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
    try {
      await runFsClear();
    } catch (e) {
      console.warn('Firestore clear chat error:', e);
    }
  }
}

export async function markChatMessagesDelivered(
  msgs: ChatMessage[],
  userId: string
): Promise<void> {
  if (!userId) return;
  const pending = msgs
    .filter(m => m.senderId !== userId && !(m.deliveredTo || []).includes(userId))
    .slice(0, 40);
  if (pending.length === 0) return;

  const updatedPayloads = pending.map(m => ({
    ...m,
    deliveredTo: Array.from(new Set([...(m.deliveredTo || []), userId]))
  }));
  const sqlSaved = await savePortalEntitiesToCloudSql(
    'chat_messages',
    updatedPayloads as unknown as Array<{ id: string } & Record<string, unknown>>,
    getFirebaseIdToken
  ).catch(() => false);

  const runFsDelivered = async () => {
    const batch = writeBatch(db);
    pending.forEach(m => {
      batch.update(doc(db, 'chat_messages', m.id), {
        deliveredTo: arrayUnion(userId)
      });
    });
    await batch.commit();
  };

  if (sqlSaved) {
    runFirestoreMirrorBackground(runFsDelivered, OperationType.WRITE, 'chat_messages');
    return;
  }
  if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
    try {
      await runFsDelivered();
    } catch {}
  }
}

export async function markChatMessagesRead(
  msgs: ChatMessage[],
  userId: string
): Promise<void> {
  if (!userId) return;
  const unread = msgs
    .filter(m => m.senderId !== userId && !(m.readBy || []).includes(userId))
    .slice(0, 60);
  if (unread.length === 0) return;

  const updatedPayloads: ChatMessage[] = [];
  unread.forEach(m => {
    const nextMsg: ChatMessage = {
      ...m,
      deliveredTo: Array.from(new Set([...(m.deliveredTo || []), userId])),
      readBy: Array.from(new Set([...(m.readBy || []), userId]))
    };
    updatedPayloads.push(nextMsg);
    patchLocalChatMessage(m.id, m.channelId, cur => ({
      ...cur,
      deliveredTo: Array.from(new Set([...(cur.deliveredTo || []), userId])),
      readBy: Array.from(new Set([...(cur.readBy || []), userId]))
    }));
  });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'chat_messages',
    updatedPayloads as unknown as Array<{ id: string } & Record<string, unknown>>,
    getFirebaseIdToken
  ).catch(() => false);

  const runFsRead = async () => {
    const batch = writeBatch(db);
    unread.forEach(m => {
      batch.update(doc(db, 'chat_messages', m.id), {
        deliveredTo: arrayUnion(userId),
        readBy: arrayUnion(userId)
      });
    });
    await batch.commit();
  };

  if (sqlSaved) {
    runFirestoreMirrorBackground(runFsRead, OperationType.WRITE, 'chat_messages');
    return;
  }
  if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
    try {
      await runFsRead();
    } catch {}
  }
}

export function toSafePresenceId(userId: string): string {
  return (userId || 'anon').trim().replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 170) || 'anon';
}

export async function updateChatPresence(
  presence: Omit<ChatPresence, 'id'>
): Promise<void> {
  const safeId = toSafePresenceId(presence.userId);
  const payload = sanitizeFirestoreData({
    id: safeId,
    ...presence
  }) as ChatPresence;

  try {
    const raw = localStorage.getItem('prime_cbt_chat_presence_cache');
    const cache: Record<string, ChatPresence> = raw ? JSON.parse(raw) : {};
    cache[safeId] = payload;
    localStorage.setItem('prime_cbt_chat_presence_cache', JSON.stringify(cache));
    const bc = new BroadcastChannel('prime_cbt_presence_channel');
    bc.postMessage({ type: 'PRESENCE_UPDATED', presence: payload });
    bc.close();
  } catch {}

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'chat_presence',
    [payload as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () => setDoc(doc(db, 'chat_presence', safeId), payload, { merge: true }),
      OperationType.WRITE,
      `chat_presence/${safeId}`
    );
    return;
  }

  if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
    try {
      await setDoc(doc(db, 'chat_presence', safeId), payload, { merge: true });
    } catch {}
  }
}

export function subscribeChatPresence(
  onUpdate: (presenceMap: Record<string, ChatPresence>) => void
): () => void {
  let active = true;
  const readCache = (): Record<string, ChatPresence> => {
    try {
      const raw = localStorage.getItem('prime_cbt_chat_presence_cache');
      const parsed: Record<string, ChatPresence> = raw ? JSON.parse(raw) : {};
      const byUser: Record<string, ChatPresence> = {};
      Object.values(parsed).forEach(p => {
        if (p && p.userId) byUser[p.userId] = p;
      });
      return byUser;
    } catch {
      return {};
    }
  };

  onUpdate(readCache());

  const pullPresenceFromSql = async () => {
    if (!active || !getStoredPortalApiToken()) return;
    try {
      const sqlRows = await fetchPortalEntitiesFromCloudSql<ChatPresence>('chat_presence', getFirebaseIdToken).catch(() => null);
      if (!active || !Array.isArray(sqlRows)) return;
      const byUser: Record<string, ChatPresence> = {};
      const byDocId: Record<string, ChatPresence> = {};
      sqlRows.forEach(data => {
        if (data?.userId) {
          byUser[data.userId] = data;
          byDocId[data.id || toSafePresenceId(data.userId)] = data;
        }
      });
      try {
        localStorage.setItem('prime_cbt_chat_presence_cache', JSON.stringify(byDocId));
      } catch {}
      onUpdate(byUser);
    } catch {}
  };

  let unsubSse = () => {};
  if (getStoredPortalApiToken()) {
    void pullPresenceFromSql();
    unsubSse = subscribeCloudSqlPortalEvents(['chat_presence'], () => {
      void pullPresenceFromSql();
    });
  }

  const unsubFirestore = !getStoredPortalApiToken()
    ? attachGuardedSnapshot(() =>
        onSnapshot(
          query(collection(db, 'chat_presence'), limit(400)),
          (snapshot) => {
            const byUser: Record<string, ChatPresence> = {};
            const byDocId: Record<string, ChatPresence> = {};
            snapshot.forEach(docSnap => {
              const data = { id: docSnap.id, ...docSnap.data() } as ChatPresence;
              if (data.userId) {
                byUser[data.userId] = data;
                byDocId[docSnap.id] = data;
              }
            });
            try {
              localStorage.setItem('prime_cbt_chat_presence_cache', JSON.stringify(byDocId));
            } catch {}
            onUpdate(byUser);
          },
          (err) => {
            reportFirestoreQuotaIfNeeded(err);
          }
        )
      )
    : () => {};

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_presence_channel');
    bc.onmessage = () => onUpdate(readCache());
  } catch {}

  return () => {
    active = false;
    unsubSse();
    unsubFirestore();
    if (bc) {
      try { bc.close(); } catch {}
    }
  };
}

export async function deleteChatMessage(messageId: string, channelId: string): Promise<void> {
  const deletedPatch: Partial<ChatMessage> = {
    deleted: true,
    text: 'This message was deleted',
    attachmentUrl: '',
    attachmentName: ''
  };

  let patchedMsg: ChatMessage | undefined;
  try {
    const channelList = readLocalChannelMessages(channelId).map(m => {
      if (m.id === messageId) {
        patchedMsg = { ...m, ...deletedPatch, attachmentType: undefined };
        return patchedMsg;
      }
      return m;
    });
    writeLocalChannelMessages(channelId, channelList);

    const masterRaw = localStorage.getItem('prime_cbt_all_campus_chats');
    if (masterRaw) {
      const masterList: ChatMessage[] = JSON.parse(masterRaw);
      const updatedMaster = masterList.map(m =>
        m.id === messageId ? { ...m, ...deletedPatch, attachmentType: undefined } : m
      );
      localStorage.setItem('prime_cbt_all_campus_chats', JSON.stringify(updatedMaster));
    }
  } catch {}

  broadcastChatSync(channelId);

  const sqlPayload = (patchedMsg || { id: messageId, channelId, ...deletedPatch }) as { id: string } & Record<string, unknown>;
  const sqlSaved = await savePortalEntitiesToCloudSql('chat_messages', [sqlPayload], getFirebaseIdToken).catch(() => false);
  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () =>
        updateDoc(
          doc(db, 'chat_messages', messageId),
          { deleted: true, text: 'This message was deleted', attachmentUrl: '', attachmentName: '' }
        ),
      OperationType.UPDATE,
      `chat_messages/${messageId}`
    );
    return;
  }

  let fbSaved = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await updateDoc(
        doc(db, 'chat_messages', messageId),
        { deleted: true, text: 'This message was deleted', attachmentUrl: '', attachmentName: '' }
      );
      fbSaved = true;
    } catch (e) {
      console.warn('Firestore chat delete error:', e);
    }
  }
  assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Deleting chat message');
}

// Super Admin Chat Oversight
export async function fetchAllChatMessagesForAdmin(): Promise<ChatMessage[]> {
  let cached: ChatMessage[] = [];
  try {
    const masterRaw = localStorage.getItem('prime_cbt_all_campus_chats');
    if (masterRaw) cached = JSON.parse(masterRaw);
  } catch {}

  try {
    const sqlMsgs = await fetchPortalEntitiesFromCloudSql<ChatMessage>('chat_messages', getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlMsgs)) {
      const sorted = mergeSortedMessages([], sqlMsgs, true);
      try {
        localStorage.setItem('prime_cbt_all_campus_chats', JSON.stringify(sorted.slice(0, 1000)));
      } catch {}
      return sorted;
    }

    const snapshot = await getDocs(query(collection(db, 'chat_messages'), limit(500)));
    if (!snapshot.empty) {
      const msgs: ChatMessage[] = [];
      snapshot.forEach(docSnap => {
        msgs.push({ id: docSnap.id, ...docSnap.data() } as ChatMessage);
      });
      const sorted = mergeSortedMessages(cached, msgs, true);
      try {
        localStorage.setItem('prime_cbt_all_campus_chats', JSON.stringify(sorted.slice(0, 1000)));
      } catch {}
      return sorted;
    }
  } catch (e) {
    reportFirestoreQuotaIfNeeded(e);
    console.warn('Master chat fetch fallback:', e);
  }

  return cached;
}

// -------------------------------------------------------------
// Teacher Lesson Notes & Scheme of Work Studio Services
// -------------------------------------------------------------
const pickNewerLessonNote = (a: LessonNote | undefined, b: LessonNote): LessonNote => {
  if (!a) return b;
  const tA = new Date(a.updatedAt || a.createdAt || 0).getTime() || 0;
  const tB = new Date(b.updatedAt || b.createdAt || 0).getTime() || 0;
  return tB >= tA ? { ...a, ...b } : { ...b, ...a };
};

export async function fetchLessonNotes(teacherId?: string, forceServer = false): Promise<LessonNote[]> {
  const deleted = getTombstoneSet(DELETED_LESSON_NOTES_KEY);
  let cachedList: LessonNote[] = [];
  try {
    const raw = localStorage.getItem('prime_cbt_saved_lesson_notes');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        cachedList = parsed.filter((n: LessonNote) => n && !deleted.has(n.id) && !pendingLessonNoteDeletes.has(n.id));
      }
    }
  } catch {}

  try {
    const sqlNotes = await fetchPortalEntitiesFromCloudSql<LessonNote>('lesson_notes', getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlNotes)) {
      const mergedMap: Record<string, LessonNote> = {};
      if (teacherId) {
        cachedList.forEach(n => {
          if (n.teacherId !== teacherId) mergedMap[n.id] = n;
        });
      }
      sqlNotes
        .filter(n => n?.id && !deleted.has(n.id) && !pendingLessonNoteDeletes.has(n.id) && (!teacherId || n.teacherId === teacherId))
        .forEach(note => {
          mergedMap[note.id] = pickNewerLessonNote(mergedMap[note.id], note);
        });
      pendingLessonNoteSaves.forEach((pn, id) => {
        if (!deleted.has(id) && !pendingLessonNoteDeletes.has(id)) {
          mergedMap[id] = pickNewerLessonNote(mergedMap[id], pn);
        }
      });
      const allNotes = Object.values(mergedMap).sort(
        (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
      );
      try {
        localStorage.setItem('prime_cbt_saved_lesson_notes', JSON.stringify(allNotes));
      } catch {}
      return teacherId ? allNotes.filter(n => n.teacherId === teacherId) : allNotes;
    }

    const q = teacherId
      ? query(collection(db, 'lesson_notes'), where('teacherId', '==', teacherId))
      : collection(db, 'lesson_notes');
    const [, snapshot] = await Promise.all([
      isFirestoreQuotaExhausted() ? Promise.resolve(null) : fetchCloudSyncState(forceServer).catch(() => null),
      isFirestoreQuotaExhausted()
        ? Promise.resolve(null)
        : (forceServer ? getDocsServerWithFallback(q, 4500) : getDocs(q)).catch(() => null)
    ]);
    const isAuthoritative = Boolean(snapshot && !snapshot.metadata.fromCache);

    const mergedMap: Record<string, LessonNote> = {};
    if (!isAuthoritative) {
      cachedList.forEach(n => {
        if (!teacherId || n.teacherId === teacherId) mergedMap[n.id] = n;
      });
    } else if (teacherId) {
      cachedList.forEach(n => {
        if (n.teacherId !== teacherId) mergedMap[n.id] = n;
      });
    }

    if (snapshot) {
      snapshot.forEach(docSnap => {
        if (deleted.has(docSnap.id) || pendingLessonNoteDeletes.has(docSnap.id)) return;
        const note = { id: docSnap.id, ...docSnap.data() } as LessonNote;
        mergedMap[note.id] = pickNewerLessonNote(mergedMap[note.id], note);
      });
    }

    pendingLessonNoteSaves.forEach((pn, id) => {
      if (!deleted.has(id) && !pendingLessonNoteDeletes.has(id)) {
        mergedMap[id] = pickNewerLessonNote(mergedMap[id], pn);
      }
    });

    const allNotes = Object.values(mergedMap).sort(
      (a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime()
    );
    try {
      localStorage.setItem('prime_cbt_saved_lesson_notes', JSON.stringify(allNotes));
    } catch {}
    return teacherId ? allNotes.filter(n => n.teacherId === teacherId) : allNotes;
  } catch (e) {
    console.warn('Lesson notes fetch fallback:', e);
  }

  const fallback = teacherId ? cachedList.filter(n => n.teacherId === teacherId) : cachedList;
  return fallback.sort((a, b) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime());
}

export async function saveLessonNote(note: LessonNote): Promise<void> {
  pendingLessonNoteDeletes.delete(note.id);
  removeTombstone(DELETED_LESSON_NOTES_KEY, note.id);

  const cleanNote = sanitizeFirestoreData<LessonNote>({
    ...note,
    updatedAt: new Date().toISOString()
  });
  const fsPayload = toFirestoreSafeEntityPayload('lesson_notes', cleanNote as unknown as Record<string, unknown>, {
    omitEmptySecrets: false
  });
  pendingLessonNoteSaves.set(cleanNote.id, cleanNote);
  stageEntityForFirestoreSync('lesson_notes', cleanNote.id, fsPayload);

  try {
    const raw = localStorage.getItem('prime_cbt_saved_lesson_notes');
    const list: LessonNote[] = raw ? JSON.parse(raw) : [];
    const filtered = list.filter(n => n.id !== cleanNote.id);
    localStorage.setItem('prime_cbt_saved_lesson_notes', JSON.stringify([cleanNote, ...filtered]));
  } catch {}

  broadcastEntitySync('lessonNotesUpdated', 'LESSON_NOTES_UPDATED', { noteId: cleanNote.id });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'lesson_notes',
    [cleanNote as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const runMirror = () =>
    Promise.all([
      setDoc(doc(db, 'lesson_notes', cleanNote.id), fsPayload, { merge: true }),
      clearCloudDeletion('deletedLessonNoteIds', cleanNote.id)
    ]).then(() => {
      clearEntityFromFirestoreOutbox('lesson_notes', cleanNote.id, cleanNote.updatedAt);
      const curr = pendingLessonNoteSaves.get(cleanNote.id);
      if (curr && curr.updatedAt === cleanNote.updatedAt) {
        pendingLessonNoteSaves.delete(cleanNote.id);
      }
    });

  if (sqlSaved) {
    const curr = pendingLessonNoteSaves.get(cleanNote.id);
    if (curr && curr.updatedAt === cleanNote.updatedAt) {
      pendingLessonNoteSaves.delete(cleanNote.id);
    }
    runFirestoreMirrorBackground(runMirror, OperationType.WRITE, `lesson_notes/${cleanNote.id}`);
    return;
  }

  let fbSaved = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await commitFirestoreFast(runMirror(), OperationType.WRITE, `lesson_notes/${cleanNote.id}`);
      fbSaved = true;
    } catch {}
  }
  assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving lesson note');
}

export async function deleteLessonNote(noteId: string): Promise<void> {
  pendingLessonNoteSaves.delete(noteId);
  pendingLessonNoteDeletes.add(noteId);
  addTombstone(DELETED_LESSON_NOTES_KEY, noteId);
  stageEntityDeleteForFirestoreSync('lesson_notes', [noteId]);

  try {
    pruneLocalStorageListByIds('prime_cbt_saved_lesson_notes', [noteId]);
  } catch {}

  broadcastEntitySync('lessonNotesUpdated', 'LESSON_NOTES_UPDATED', { noteId, deleted: true });

  const sqlDeleted = await deletePortalEntityInCloudSql('lesson_notes', noteId, getFirebaseIdToken).catch(() => false);

  const runMirror = () =>
    Promise.all([
      deleteDoc(doc(db, 'lesson_notes', noteId)),
      recordCloudDeletion('deletedLessonNoteIds', [noteId])
    ])
      .then(() => {
        clearEntityDeleteFromFirestoreOutbox('lesson_notes', [noteId]);
      })
      .finally(() => {
        pendingLessonNoteDeletes.delete(noteId);
      });

  if (sqlDeleted) {
    pendingLessonNoteDeletes.delete(noteId);
    runFirestoreMirrorBackground(runMirror, OperationType.DELETE, `lesson_notes/${noteId}`);
    return;
  }

  let fbDeleted = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await commitFirestoreFast(runMirror(), OperationType.DELETE, `lesson_notes/${noteId}`);
      fbDeleted = true;
    } catch {}
  }
  assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting lesson note');
}

// Student Management methods
const pickNewerStudent = (existing: Student | undefined, incoming: Student): Student => {
  if (!existing) return incoming;
  const tExisting = new Date(existing.updatedAt || existing.registeredAt || 0).getTime() || 0;
  const tIncoming = new Date(incoming.updatedAt || incoming.registeredAt || 0).getTime() || 0;
  if (tIncoming >= tExisting) {
    return {
      ...existing,
      ...incoming,
      password: incoming.password || existing.password,
      parentPin: incoming.parentPin || existing.parentPin
    };
  }
  return {
    ...incoming,
    ...existing,
    password: existing.password || incoming.password,
    parentPin: existing.parentPin || incoming.parentPin
  };
};

function readLocalStudentsList(): Student[] {
  const deleted = getTombstoneSet(DELETED_STUDENTS_KEY);
  try {
    const local = localStorage.getItem(SAVED_STUDENTS_KEY);
    if (local) {
      const parsed = JSON.parse(local);
      if (Array.isArray(parsed)) {
        return parsed.filter((s: Student) => s && s.id && !deleted.has(s.id) && !pendingStudentDeletes.has(s.id));
      }
    }
  } catch {}
  if (isSchoolBootstrapped()) return [];
  return DEFAULT_STUDENTS.filter(s => !deleted.has(s.id) && !pendingStudentDeletes.has(s.id));
}

function writeLocalStudentsList(list: Student[]) {
  try {
    void idbSet(SAVED_STUDENTS_KEY, list);
    safeLocalStorageSet(SAVED_STUDENTS_KEY, JSON.stringify(list), 'critical');
  } catch {}
}

export async function fetchStudents(classGrade?: string, forceServer = false): Promise<Student[]> {
  const path = 'students';
  const mergedMap = new Map<string, Student>();
  const deleted = getTombstoneSet(DELETED_STUDENTS_KEY);
  const localBefore = readLocalStudentsList();
  const localSecretById = new Map(localBefore.map(s => [s.id, s]));

  try {
    const sqlStudents = await fetchPortalEntitiesFromCloudSql<Student>('students', getFirebaseIdToken).catch(() => null);

    if (Array.isArray(sqlStudents)) {
      sqlStudents.forEach(ss => {
        if (!ss?.id || deleted.has(ss.id) || pendingStudentDeletes.has(ss.id)) return;
        const accessCode =
          ss.accessCode && ss.accessCode.trim() !== ''
            ? ss.accessCode.trim().toUpperCase()
            : deriveDeterministicStudentAccessCode(ss.id);
        const existingLocal = localSecretById.get(ss.id);
        mergedMap.set(
          ss.id,
          pickNewerStudent(existingLocal ? { ...existingLocal, ...ss, accessCode } : undefined, {
            ...ss,
            accessCode,
            password: ss.password || existingLocal?.password,
            parentPin: ss.parentPin || existingLocal?.parentPin
          })
        );
      });

      pendingStudentSaves.forEach((ps, id) => {
        if (!deleted.has(id) && !pendingStudentDeletes.has(id)) {
          mergedMap.set(id, pickNewerStudent(mergedMap.get(id), ps));
        }
      });

      const allStudents = Array.from(mergedMap.values());
      writeLocalStudentsList(allStudents);
      return classGrade ? allStudents.filter(s => s.classGrade === classGrade) : allStudents;
    }

    const queryPromise = isFirestoreQuotaExhausted()
      ? Promise.resolve(null)
      : (classGrade
          ? (forceServer
              ? getDocsServerWithFallback(query(collection(db, path), where('classGrade', '==', classGrade)), 3500)
              : getDocs(query(collection(db, path), where('classGrade', '==', classGrade))))
          : fetchCollectionAuthoritative(path, forceServer)
        ).catch(() => null);

    const [, snapshot] = await Promise.all([
      fetchCloudSyncState(forceServer).catch(() => null),
      queryPromise
    ]);

    const isAuthoritative = Boolean(snapshot && !snapshot.metadata.fromCache);
    localBefore.forEach(s => {
      if (!deleted.has(s.id) && !pendingStudentDeletes.has(s.id)) mergedMap.set(s.id, s);
    });

    if (snapshot) {
      snapshot.forEach(docSnap => {
        if (deleted.has(docSnap.id) || pendingStudentDeletes.has(docSnap.id)) return;
        const data = docSnap.data() as Student;
        const accessCode =
          data.accessCode && data.accessCode.trim() !== ''
            ? data.accessCode.trim().toUpperCase()
            : deriveDeterministicStudentAccessCode(docSnap.id);
        const fStu: Student = { ...data, id: docSnap.id, accessCode };
        mergedMap.set(fStu.id, pickNewerStudent(mergedMap.get(fStu.id), fStu));
      });
    }

    pendingStudentSaves.forEach((ps, id) => {
      if (!deleted.has(id) && !pendingStudentDeletes.has(id)) {
        mergedMap.set(id, pickNewerStudent(mergedMap.get(id), ps));
      }
    });

    if (mergedMap.size === 0 && !isAuthoritative && !isSchoolBootstrapped()) {
      DEFAULT_STUDENTS.filter(s => !deleted.has(s.id)).forEach(s => mergedMap.set(s.id, s));
    }
  } catch (error) {
    console.warn('Fallback to cached students directory:', error);
    localBefore.forEach(s => {
      if (!deleted.has(s.id) && !pendingStudentDeletes.has(s.id)) mergedMap.set(s.id, s);
    });
    pendingStudentSaves.forEach((ps, id) => {
      if (!deleted.has(id) && !pendingStudentDeletes.has(id)) {
        mergedMap.set(id, pickNewerStudent(mergedMap.get(id), ps));
      }
    });
  }

  const allStudents = Array.from(mergedMap.values());
  writeLocalStudentsList(allStudents);

  if (classGrade) {
    return allStudents.filter(s => s.classGrade === classGrade);
  }
  return allStudents;
}

export async function saveStudent(student: Student): Promise<Student> {
  const path = `students/${student.id}`;
  pendingStudentDeletes.delete(student.id);
  removeTombstone(DELETED_STUDENTS_KEY, student.id);

  const existingLocal = readLocalStudentsList().find(s => s.id === student.id);
  const accessCode =
    student.accessCode && student.accessCode.trim() !== ''
      ? student.accessCode.trim().toUpperCase()
      : existingLocal?.accessCode || generateStudentAccessCode();

  const resolvedRawPassword =
    typeof student.password === 'string' && student.password.trim() !== ''
      ? student.password.trim()
      : (existingLocal?.password?.trim() || '');
  const hashedStudentPassword = resolvedRawPassword ? await hashSecret(resolvedRawPassword) : '';

  const resolvedRawParentPin =
    typeof student.parentPin === 'string' && student.parentPin.trim() !== ''
      ? student.parentPin.trim()
      : (existingLocal?.parentPin?.trim() || '');
  const hashedParentPin = resolvedRawParentPin ? await hashSecret(resolvedRawParentPin) : '';

  const cleanStudent = sanitizeFirestoreData<Student>({
    ...existingLocal,
    ...student,
    accessCode,
    email: student.email ?? existingLocal?.email ?? '',
    password: hashedStudentPassword,
    passportUrl: student.passportUrl ?? existingLocal?.passportUrl ?? '',
    phoneNumber: student.phoneNumber ?? existingLocal?.phoneNumber ?? '',
    parentName: student.parentName ?? existingLocal?.parentName ?? '',
    parentPhone: student.parentPhone ?? existingLocal?.parentPhone ?? '',
    parentEmail: (student.parentEmail ?? existingLocal?.parentEmail ?? '').trim().toLowerCase(),
    parentPin: hashedParentPin,
    withheldReason: student.withheldReason ?? '',
    bio: student.bio ?? existingLocal?.bio ?? '',
    department: student.department ?? existingLocal?.department ?? '',
    gender: student.gender ?? existingLocal?.gender ?? '',
    dateOfBirth: student.dateOfBirth ?? existingLocal?.dateOfBirth ?? '',
    stateOfOrigin: student.stateOfOrigin ?? existingLocal?.stateOfOrigin ?? '',
    withheldSubjectIds: Array.isArray(student.withheldSubjectIds) ? student.withheldSubjectIds : [],
    updatedAt: new Date().toISOString()
  });

  const fsPayload = toFirestoreSafeEntityPayload('students', cleanStudent as unknown as Record<string, unknown>, {
    omitEmptySecrets: true
  });

  pendingStudentSaves.set(cleanStudent.id, cleanStudent);
  stageEntityForFirestoreSync('students', cleanStudent.id, fsPayload);

  try {
    const list = readLocalStudentsList();
    // Always match strictly by unique document ID so students with duplicate admissionNumbers never overwrite each other
    const idx = list.findIndex(s => s.id === cleanStudent.id);
    if (idx >= 0) {
      list[idx] = { ...list[idx], ...cleanStudent };
    } else {
      list.push(cleanStudent);
    }
    writeLocalStudentsList(list);
  } catch {}

  try {
    const activeRaw = sessionStorage.getItem('prime_edutech_active_student');
    if (activeRaw) {
      const parsed = JSON.parse(activeRaw) as Student;
      if (parsed.id === cleanStudent.id) {
        sessionStorage.setItem('prime_edutech_active_student', JSON.stringify({ ...parsed, ...cleanStudent }));
      }
    }
  } catch {}

  invalidateCollectionCache('students');
  broadcastEntitySync('studentsUpdated', 'STUDENTS_UPDATED', { student: cleanStudent, studentId: cleanStudent.id });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'students',
    [cleanStudent as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const runMirror = () =>
    Promise.all([
      setDoc(doc(db, 'students', cleanStudent.id), fsPayload, { merge: true }),
      clearCloudDeletion('deletedStudentIds', cleanStudent.id)
    ]).then(() => {
      clearEntityFromFirestoreOutbox('students', cleanStudent.id, cleanStudent.updatedAt);
      const curr = pendingStudentSaves.get(cleanStudent.id);
      if (curr && curr.updatedAt === cleanStudent.updatedAt) {
        pendingStudentSaves.delete(cleanStudent.id);
      }
    });

  if (sqlSaved) {
    const curr = pendingStudentSaves.get(cleanStudent.id);
    if (curr && curr.updatedAt === cleanStudent.updatedAt) {
      pendingStudentSaves.delete(cleanStudent.id);
    }
    runFirestoreMirrorBackground(runMirror, OperationType.WRITE, path);
    return cleanStudent;
  }

  let fbSaved = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await commitFirestoreFast(runMirror(), OperationType.WRITE, path);
      fbSaved = true;
    } catch {}
  }
  assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving student record');
  return cleanStudent;
}

export async function saveStudentsBatch(
  studentsList: Student[]
): Promise<{ savedCount: number; syncedToCloud: boolean; students: Student[] }> {
  if (!studentsList || studentsList.length === 0) {
    return { savedCount: 0, syncedToCloud: true, students: [] };
  }

  const now = new Date().toISOString();
  const existingById = new Map(readLocalStudentsList().map(s => [s.id, s]));
  const cleanList: Student[] = studentsList.map(student => {
    pendingStudentDeletes.delete(student.id);
    removeTombstone(DELETED_STUDENTS_KEY, student.id);
    const prev = existingById.get(student.id);
    const accessCode =
      student.accessCode && student.accessCode.trim() !== ''
        ? student.accessCode.trim().toUpperCase()
        : prev?.accessCode || generateStudentAccessCode();
    return sanitizeFirestoreData<Student>({
      ...prev,
      ...student,
      accessCode,
      email: student.email ?? prev?.email ?? '',
      password: student.password || prev?.password || '',
      parentPin: student.parentPin || prev?.parentPin || '',
      passportUrl: student.passportUrl ?? prev?.passportUrl ?? '',
      phoneNumber: student.phoneNumber ?? prev?.phoneNumber ?? '',
      withheldReason: student.withheldReason ?? '',
      bio: student.bio ?? prev?.bio ?? '',
      department: student.department ?? prev?.department ?? '',
      gender: student.gender ?? prev?.gender ?? '',
      dateOfBirth: student.dateOfBirth ?? prev?.dateOfBirth ?? '',
      stateOfOrigin: student.stateOfOrigin ?? prev?.stateOfOrigin ?? '',
      withheldSubjectIds: Array.isArray(student.withheldSubjectIds) ? student.withheldSubjectIds : [],
      updatedAt: now
    });
  });

  cleanList.forEach(s => {
    pendingStudentSaves.set(s.id, s);
    const fsPayload = toFirestoreSafeEntityPayload('students', s as unknown as Record<string, unknown>, {
      omitEmptySecrets: true
    });
    stageEntityForFirestoreSync('students', s.id, fsPayload);
  });

  try {
    const existing = readLocalStudentsList();
    const byId = new Map<string, Student>();
    existing.forEach(s => byId.set(s.id, s));
    cleanList.forEach(s => byId.set(s.id, { ...byId.get(s.id), ...s }));
    writeLocalStudentsList(Array.from(byId.values()));
  } catch {}

  invalidateCollectionCache('students');
  broadcastEntitySync('studentsUpdated', 'STUDENTS_UPDATED', { count: cleanList.length });

  const sqlOk = await savePortalEntitiesToCloudSql(
    'students',
    cleanList as unknown as Array<{ id: string } & Record<string, unknown>>,
    getFirebaseIdToken
  ).catch(() => false);

  const runFsBatch = async () => {
    const CHUNK_SIZE = 350;
    for (let i = 0; i < cleanList.length; i += CHUNK_SIZE) {
      const chunk = cleanList.slice(i, i + CHUNK_SIZE);
      const batch = writeBatch(db);
      chunk.forEach(s => {
        const fsPayload = toFirestoreSafeEntityPayload('students', s as unknown as Record<string, unknown>, {
          omitEmptySecrets: true
        });
        batch.set(doc(db, 'students', s.id), fsPayload, { merge: true });
      });
      await batch.commit();
    }
    await clearCloudDeletionsBatch('deletedStudentIds', cleanList.map(s => s.id));
    cleanList.forEach(s => {
      clearEntityFromFirestoreOutbox('students', s.id, s.updatedAt);
      const curr = pendingStudentSaves.get(s.id);
      if (curr && curr.updatedAt === s.updatedAt) {
        pendingStudentSaves.delete(s.id);
      }
    });
  };

  if (sqlOk) {
    cleanList.forEach(s => {
      const curr = pendingStudentSaves.get(s.id);
      if (curr && curr.updatedAt === s.updatedAt) {
        pendingStudentSaves.delete(s.id);
      }
    });
    runFirestoreMirrorBackground(runFsBatch, OperationType.WRITE, 'students/batch');
    return { savedCount: cleanList.length, syncedToCloud: true, students: cleanList };
  }

  let fsCommitted = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await commitFirestoreFast(runFsBatch(), OperationType.WRITE, 'students/batch', 15000);
      fsCommitted = true;
    } catch {}
  }
  assertSqlPrimaryWriteSuccess(sqlOk, fsCommitted, 'Saving students batch');
  return { savedCount: cleanList.length, syncedToCloud: sqlOk || fsCommitted, students: cleanList };
}

export async function promoteStudentsClassBatch(
  allStudents: Student[],
  studentIds: string[],
  targetClassGrade: string,
  targetAcademicSession: string,
  newStatus: 'active' | 'graduated' = 'active'
): Promise<{ promotedCount: number; syncedToCloud: boolean }> {
  const idSet = new Set(studentIds);
  const targets = allStudents
    .filter(s => idSet.has(s.id))
    .map(s => ({
      ...s,
      classGrade: newStatus === 'graduated' ? s.classGrade : targetClassGrade,
      academicSession: targetAcademicSession || s.academicSession,
      status: newStatus,
      updatedAt: new Date().toISOString()
    }));

  if (targets.length === 0) {
    return { promotedCount: 0, syncedToCloud: true };
  }

  const res = await saveStudentsBatch(targets);
  return { promotedCount: res.savedCount, syncedToCloud: res.syncedToCloud };
}

export async function deleteStudent(studentId: string): Promise<void> {
  const path = `students/${studentId}`;
  pendingStudentSaves.delete(studentId);
  pendingStudentDeletes.add(studentId);
  addTombstone(DELETED_STUDENTS_KEY, studentId);
  stageEntityDeleteForFirestoreSync('students', [studentId]);

  try {
    writeLocalStudentsList(readLocalStudentsList().filter(s => s.id !== studentId));
  } catch {}

  invalidateCollectionCache('students');
  broadcastEntitySync('studentsUpdated', 'STUDENTS_UPDATED', { studentId, deleted: true });

  const sqlDeleted = await deletePortalEntityInCloudSql('students', studentId, getFirebaseIdToken).catch(() => false);

  const runMirror = () =>
    Promise.all([
      deleteDoc(doc(db, 'students', studentId)),
      recordCloudDeletion('deletedStudentIds', [studentId])
    ])
      .then(() => {
        clearEntityDeleteFromFirestoreOutbox('students', [studentId]);
      })
      .finally(() => {
        pendingStudentDeletes.delete(studentId);
      });

  if (sqlDeleted) {
    pendingStudentDeletes.delete(studentId);
    runFirestoreMirrorBackground(runMirror, OperationType.DELETE, path);
    return;
  }

  let fbDeleted = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await commitFirestoreFast(runMirror(), OperationType.DELETE, path);
      fbDeleted = true;
    } catch {}
  }
  assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting student record');
}

export function subscribeStudents(callback: (students: Student[]) => void): () => void {
  let active = true;
  let firestoreList: Student[] = [];
  let hasServerSnapshot = false;
  let hasAnyRemote = false;

  const emitMerged = () => {
    if (!active) return;
    const deleted = getTombstoneSet(DELETED_STUDENTS_KEY);
    const merged = new Map<string, Student>();

    if (!hasServerSnapshot) {
      readLocalStudentsList().forEach(s => {
        if (!deleted.has(s.id) && !pendingStudentDeletes.has(s.id)) merged.set(s.id, s);
      });
    }

    if (hasAnyRemote) {
      firestoreList.forEach(fs => {
        if (!deleted.has(fs.id) && !pendingStudentDeletes.has(fs.id)) {
          merged.set(fs.id, pickNewerStudent(merged.get(fs.id), fs));
        }
      });
    }

    pendingStudentSaves.forEach((ps, id) => {
      if (!deleted.has(id) && !pendingStudentDeletes.has(id)) {
        merged.set(id, pickNewerStudent(merged.get(id), ps));
      }
    });

    const result = Array.from(merged.values());
    writeLocalStudentsList(result);
    callback(result);
  };

  const pullSql = async () => {
    if (!active || !getStoredPortalApiToken()) return;
    try {
      const list = await fetchStudents(undefined, false);
      if (active) callback(list);
    } catch {}
  };

  emitMerged();
  if (getStoredPortalApiToken()) {
    void pullSql();
  }

  const releaseSyncState = getStoredPortalApiToken() ? () => {} : retainSyncStateListener();

  const unsubFirestore = !getStoredPortalApiToken()
    ? attachGuardedSnapshot(() =>
        onSnapshot(
          query(collection(db, 'students'), limit(2000)),
          { includeMetadataChanges: false },
          snapshot => {
            hasAnyRemote = true;
            if (!snapshot.metadata.fromCache) {
              hasServerSnapshot = true;
            }
            const remote: Student[] = [];
            snapshot.forEach(docSnap => {
              const data = docSnap.data() as Student;
              remote.push({
                ...data,
                id: docSnap.id,
                accessCode:
                  data.accessCode && data.accessCode.trim() !== ''
                    ? data.accessCode.trim().toUpperCase()
                    : deriveDeterministicStudentAccessCode(docSnap.id)
              });
            });
            firestoreList = remote;
            emitMerged();
          },
          err => {
            reportFirestoreQuotaIfNeeded(err);
            console.warn('Students snapshot listener fallback:', err);
          }
        )
      )
    : () => {};

  const onSync = (ev?: Event) => {
    const customEv = ev as CustomEvent<{ fromSse?: boolean }> | undefined;
    if (customEv?.detail?.fromSse && getStoredPortalApiToken()) {
      void pullSql();
      return;
    }
    emitMerged();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('studentsUpdated', onSync);
    window.addEventListener('storage', onSync);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.type === 'STUDENTS_UPDATED') onSync();
    };
  } catch {}

  return () => {
    active = false;
    releaseSyncState();
    if (unsubFirestore) unsubFirestore();
    if (typeof window !== 'undefined') {
      window.removeEventListener('studentsUpdated', onSync);
      window.removeEventListener('storage', onSync);
    }
    if (bc) {
      try { bc.close(); } catch {}
    }
  };
}

// Single-document student listener for Student Portal session sync (1 doc read instead of full school roster)
export function subscribeSingleStudent(
  studentId: string,
  callback: (student: Student | null) => void
): () => void {
  if (!studentId) {
    callback(null);
    return () => {};
  }
  let active = true;
  const emitLocal = () => {
    const localMatch = readLocalStudentsList().find(s => s.id === studentId) || null;
    if (localMatch) callback(localMatch);
  };
  emitLocal();

  const pullSingleFromSql = async () => {
    if (!active || !getStoredPortalApiToken()) return;
    try {
      const stu = await fetchPortalEntityByIdFromCloudSql<Student>('students', studentId, getFirebaseIdToken).catch(() => null);
      if (!active || !stu?.id) return;
      const normalized: Student = {
        ...stu,
        accessCode:
          stu.accessCode && stu.accessCode.trim() !== ''
            ? stu.accessCode.trim().toUpperCase()
            : deriveDeterministicStudentAccessCode(stu.id)
      };
      const localList = readLocalStudentsList();
      const idx = localList.findIndex(s => s.id === normalized.id);
      if (idx >= 0) localList[idx] = pickNewerStudent(localList[idx], normalized);
      else localList.push(normalized);
      writeLocalStudentsList(localList);
      callback(normalized);
    } catch {}
  };

  if (getStoredPortalApiToken()) {
    void pullSingleFromSql();
  }

  const unsub = !getStoredPortalApiToken()
    ? attachGuardedSnapshot(() =>
        onSnapshot(
          doc(db, 'students', studentId),
          { includeMetadataChanges: false },
          snap => {
            if (!snap.exists()) return;
            const data = snap.data() as Student;
            const normalized: Student = {
              ...data,
              id: snap.id,
              accessCode:
                data.accessCode && data.accessCode.trim() !== ''
                  ? data.accessCode.trim().toUpperCase()
                  : deriveDeterministicStudentAccessCode(snap.id)
            };
            callback(normalized);
          },
          err => {
            reportFirestoreQuotaIfNeeded(err);
          }
        )
      )
    : () => {};

  const onSync = (ev?: Event) => {
    const customEv = ev as CustomEvent<{ fromSse?: boolean }> | undefined;
    if (customEv?.detail?.fromSse && getStoredPortalApiToken()) {
      void pullSingleFromSql();
      return;
    }
    emitLocal();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('studentsUpdated', onSync);
  }
  return () => {
    active = false;
    if (unsub) unsub();
    if (typeof window !== 'undefined') {
      window.removeEventListener('studentsUpdated', onSync);
    }
  };
}

// Single-document teacher listener for Faculty Portal session sync
export function subscribeSingleStaffMember(
  staffId: string,
  callback: (staff: StaffMember | null) => void
): () => void {
  if (!staffId) {
    callback(null);
    return () => {};
  }
  let active = true;
  const emitLocal = () => {
    const localMatch = readLocalStaffList().find(s => s.id === staffId) || null;
    if (localMatch) callback(localMatch);
  };
  emitLocal();

  const pullSingleFromSql = async () => {
    if (!active || !getStoredPortalApiToken()) return;
    try {
      const rec = await fetchPortalEntityByIdFromCloudSql<StaffMember>('staff', staffId, getFirebaseIdToken).catch(() => null);
      if (!active || !rec?.id) return;
      const normalized = normalizeStaffRecord(rec);
      const list = readLocalStaffList();
      const idx = list.findIndex(s => s.id === normalized.id);
      if (idx >= 0) list[idx] = { ...list[idx], ...normalized };
      else list.push(normalized);
      writeLocalStaffList(list);
      callback(normalized);
    } catch {}
  };

  if (getStoredPortalApiToken()) {
    void pullSingleFromSql();
  }

  const unsub = !getStoredPortalApiToken()
    ? attachGuardedSnapshot(() =>
        onSnapshot(
          doc(db, 'teachers', staffId),
          { includeMetadataChanges: false },
          snap => {
            if (!snap.exists()) return;
            callback({ id: snap.id, ...snap.data() } as StaffMember);
          },
          err => {
            reportFirestoreQuotaIfNeeded(err);
          }
        )
      )
    : () => {};

  const onSync = (ev?: Event) => {
    const customEv = ev as CustomEvent<{ fromSse?: boolean }> | undefined;
    if (customEv?.detail?.fromSse && getStoredPortalApiToken()) {
      void pullSingleFromSql();
      return;
    }
    emitLocal();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('staffUpdated', onSync);
  }
  return () => {
    active = false;
    if (unsub) unsub();
    if (typeof window !== 'undefined') {
      window.removeEventListener('staffUpdated', onSync);
    }
  };
}

// Student Authentication via Unique Passcode (e.g. PRM-4821)
export async function authenticateStudentByCode(rawCode: string): Promise<Student | null> {
  const cleanCode = rawCode.trim().toUpperCase();
  if (!cleanCode) return null;

  const sqlLogin = await loginPortalToCloudSql(
    { role: 'student', identifier: cleanCode },
    getFirebaseIdToken
  );
  if (sqlLogin.ok && sqlLogin.student && sqlLogin.student.status === 'active') {
    return sqlLogin.student;
  }

  const deleted = getTombstoneSet(DELETED_STUDENTS_KEY);
  const path = 'students';
  try {
    const qCode = query(collection(db, path), where('accessCode', '==', cleanCode));
    const snapCode = await getDocsServerWithFallback(qCode, 3500).catch(() => getDocsFromCache(qCode));
    if (!snapCode.empty) {
      for (const docSnap of snapCode.docs) {
        if (deleted.has(docSnap.id)) continue;
        const data = docSnap.data() as Student;
        if (data.status === 'active') {
          return { ...data, id: docSnap.id, accessCode: data.accessCode || cleanCode };
        }
      }
    }

    const qAdm = query(collection(db, path), where('admissionNumber', '==', cleanCode));
    const snapAdm = await getDocsServerWithFallback(qAdm, 3500).catch(() => getDocsFromCache(qAdm));
    if (!snapAdm.empty) {
      for (const docSnap of snapAdm.docs) {
        if (deleted.has(docSnap.id)) continue;
        const data = docSnap.data() as Student;
        if (data.status === 'active') {
          return { ...data, id: docSnap.id, accessCode: data.accessCode || cleanCode };
        }
      }
    }
  } catch (error) {
    console.warn('Student Firestore query by passcode fallback to local list:', error);
  }

  const localMatch = readLocalStudentsList().find(
    s => s.status === 'active' &&
         ((s.accessCode && s.accessCode.toUpperCase() === cleanCode) ||
          s.admissionNumber.toUpperCase() === cleanCode)
  );

  return localMatch || null;
}

// Legacy Student Authentication: Validates Admission Number, First Name, and Surname
export async function authenticateStudent(
  admissionNumber: string,
  firstName: string,
  surnamePassword: string
): Promise<Student | null> {
  const cleanAdm = admissionNumber.trim().toUpperCase();
  const cleanFirst = firstName.trim().toLowerCase();
  const cleanSurname = surnamePassword.trim().toLowerCase();
  const deleted = getTombstoneSet(DELETED_STUDENTS_KEY);

  const sqlLogin = await loginPortalToCloudSql(
    { role: 'student', identifier: cleanAdm },
    getFirebaseIdToken
  );
  if (
    sqlLogin.ok &&
    sqlLogin.student &&
    sqlLogin.student.status === 'active' &&
    sqlLogin.student.firstName.trim().toLowerCase() === cleanFirst &&
    sqlLogin.student.surname.trim().toLowerCase() === cleanSurname
  ) {
    return sqlLogin.student;
  }

  const path = 'students';
  try {
    const q = query(collection(db, path), where('admissionNumber', '==', cleanAdm));
    const snapshot = await getDocsServerWithFallback(q, 3500).catch(() => getDocsFromCache(q));
    if (!snapshot.empty) {
      for (const docSnap of snapshot.docs) {
        if (deleted.has(docSnap.id)) continue;
        const data = docSnap.data() as Student;
        if (
          data.status === 'active' &&
          data.firstName.trim().toLowerCase() === cleanFirst &&
          data.surname.trim().toLowerCase() === cleanSurname
        ) {
          return {
            ...data,
            id: docSnap.id,
            accessCode: data.accessCode || deriveDeterministicStudentAccessCode(docSnap.id)
          };
        }
      }
    }
  } catch (error) {
    console.warn('Student Firestore query fallback to cached roster:', error);
  }

  const localMatch = readLocalStudentsList().find(
    s => s.status === 'active' &&
         s.admissionNumber.toUpperCase() === cleanAdm &&
         s.firstName.toLowerCase() === cleanFirst &&
         s.surname.toLowerCase() === cleanSurname
  );

  return localMatch || null;
}

// Asynchronously bootstrap school data ONCE on fresh database; never re-seeds deleted items
export async function ensureInitialSchoolData(): Promise<void> {
  try {
    const publicSqlSettings = await fetchPublicSchoolSettingsFromCloudSql().catch(() => null);
    if (publicSqlSettings && (publicSqlSettings.schoolName || publicSqlSettings.academicSession)) {
      markSchoolBootstrappedLocal();
      return;
    }

    if (
      isFirestoreQuotaExhausted() ||
      (typeof navigator !== 'undefined' && navigator.onLine === false) ||
      lastConnectionResult === false
    ) {
      return;
    }
    if (isSchoolBootstrapped()) {
      void fetchCloudSyncState(false).catch(() => null);
      return;
    }
    const syncState = await fetchCloudSyncState(false);
    if (syncState?.hasBootstrapped) {
      markSchoolBootstrappedLocal();
      return;
    }

    const [examSnap, staffSnap, classSnap, subjectSnap, studentSnap] = await Promise.all([
      getDocs(query(collection(db, 'examinations'), limit(1))),
      getDocs(query(collection(db, 'teachers'), limit(1))),
      getDocs(query(collection(db, 'classes'), limit(1))),
      getDocs(query(collection(db, 'subjects'), limit(1))),
      getDocs(query(collection(db, 'students'), limit(1)))
    ]);

    const alreadyProvisioned =
      !examSnap.empty || !staffSnap.empty || !classSnap.empty || !studentSnap.empty;

    if (alreadyProvisioned) {
      // School already exists in Firestore — lock bootstrap so deleted defaults never resurrect
      await setDoc(
        doc(db, 'settings', 'syncState'),
        { hasBootstrapped: true, updatedAt: new Date().toISOString() },
        { merge: true }
      ).catch(() => {});
      markSchoolBootstrappedLocal();

      // Only seed teachers if teachers collection itself was completely empty
      if (staffSnap.empty) {
        for (const staff of DEFAULT_STAFF) {
          await saveStaffMember(staff).catch(() => {});
        }
      }
      return;
    }

    // Fresh blank database: seed defaults once
    for (const cls of DEFAULT_SCHOOL_CLASSES) {
      await saveSchoolClass(cls).catch(() => {});
    }
    if (subjectSnap.empty) {
      for (const sub of DEFAULT_SUBJECTS) {
        await saveSubject(sub).catch(() => {});
      }
    }
    for (const std of DEFAULT_STUDENTS) {
      await saveStudent(std).catch(() => {});
    }
    for (const staff of DEFAULT_STAFF) {
      await saveStaffMember(staff).catch(() => {});
    }
    for (const exam of DEFAULT_EXAMINATIONS) {
      await saveExamination(exam).catch(() => {});
      const qs = DEFAULT_QUESTIONS_MAP[exam.id] || [];
      for (const q of qs) {
        await saveQuestion(exam.id, q).catch(() => {});
      }
    }

    await setDoc(
      doc(db, 'settings', 'syncState'),
      { hasBootstrapped: true, updatedAt: new Date().toISOString() },
      { merge: true }
    ).catch(() => {});
    markSchoolBootstrappedLocal();
  } catch (err) {
    console.warn('Initial school data ensure notice:', err);
  }
}

// Exam Attempts & Disconnection Recovery
export async function createExamAttempt(attempt: ExamAttempt): Promise<void> {
  const cleanAttempt = sanitizeFirestoreData<ExamAttempt>({
    ...attempt,
    tabSwitchCount: attempt.tabSwitchCount ?? 0,
    answeredCount: attempt.answeredCount ?? Object.keys(attempt.savedAnswers || {}).length,
    lastHeartbeatAt: attempt.lastHeartbeatAt || new Date().toISOString()
  });
  try {
    localStorage.setItem(`prime_cbt_attempt_${attempt.id}`, JSON.stringify(cleanAttempt));
  } catch {}

  const sqlAttempt = await saveAttemptToCloudSql(attempt.id, cleanAttempt, getFirebaseIdToken).catch(() => null);
  const sqlSaved = Boolean(sqlAttempt);
  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () => setDoc(doc(db, 'attempts', attempt.id), cleanAttempt, { merge: true }),
      OperationType.WRITE,
      `attempts/${attempt.id}`
    );
    return;
  }

  let fbSaved = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await commitFirestoreFast(
        setDoc(doc(db, 'attempts', attempt.id), cleanAttempt, { merge: true }),
        OperationType.WRITE,
        `attempts/${attempt.id}`
      );
      fbSaved = true;
    } catch (error) {
      console.warn('Attempt cached in localStorage:', error);
    }
  }
  assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Starting exam attempt');
}

export async function getExamAttempt(attemptId: string): Promise<ExamAttempt | null> {
  try {
    const sqlAttempt = await fetchAttemptByIdFromCloudSql(attemptId, getFirebaseIdToken).catch(() => null);
    if (sqlAttempt) {
      try {
        localStorage.setItem(`prime_cbt_attempt_${attemptId}`, JSON.stringify(sqlAttempt));
      } catch {}
      return sqlAttempt;
    }

    const docRef = doc(db, 'attempts', attemptId);
    const snap = await getDocServerWithFallback(docRef, 3500).catch(() => getDocFromCache(docRef));
    if (snap.exists()) {
      const data = { id: snap.id, ...snap.data() } as ExamAttempt;
      try {
        localStorage.setItem(`prime_cbt_attempt_${attemptId}`, JSON.stringify(data));
      } catch {}
      return data;
    }
    const local = localStorage.getItem(`prime_cbt_attempt_${attemptId}`);
    return local ? JSON.parse(local) : null;
  } catch {
    const local = localStorage.getItem(`prime_cbt_attempt_${attemptId}`);
    return local ? JSON.parse(local) : null;
  }
}

export async function updateExamAttemptProgress(
  attemptId: string,
  answers: Record<string, 'A' | 'B' | 'C' | 'D'>,
  flagged?: Record<string, boolean>,
  meta?: {
    savedTheoryAnswers?: Record<string, string>;
    tabSwitchCount?: number;
    currentQuestionIndex?: number;
    answeredCount?: number;
    totalQuestions?: number;
    lastWarning?: string;
    examTitle?: string;
    subjectName?: string;
    classGrade?: string;
    activeDeviceSessionId?: string;
    deviceLockLabel?: string;
  }
): Promise<void> {
  const now = new Date().toISOString();
  const payload = sanitizeFirestoreData({
    savedAnswers: answers,
    flaggedQuestions: flagged || {},
    ...(meta?.savedTheoryAnswers !== undefined ? { savedTheoryAnswers: meta.savedTheoryAnswers } : {}),
    answeredCount: meta?.answeredCount ?? Object.keys(answers || {}).length,
    ...(meta?.tabSwitchCount !== undefined ? { tabSwitchCount: meta.tabSwitchCount } : {}),
    ...(meta?.currentQuestionIndex !== undefined ? { currentQuestionIndex: meta.currentQuestionIndex } : {}),
    ...(meta?.totalQuestions !== undefined ? { totalQuestions: meta.totalQuestions } : {}),
    ...(meta?.lastWarning !== undefined ? { lastWarning: meta.lastWarning } : {}),
    ...(meta?.examTitle ? { examTitle: meta.examTitle } : {}),
    ...(meta?.subjectName ? { subjectName: meta.subjectName } : {}),
    ...(meta?.classGrade ? { classGrade: meta.classGrade } : {}),
    ...(meta?.activeDeviceSessionId !== undefined ? { activeDeviceSessionId: meta.activeDeviceSessionId } : {}),
    ...(meta?.deviceLockLabel !== undefined ? { deviceLockLabel: meta.deviceLockLabel } : {}),
    lastHeartbeatAt: now
  });

  let mergedAttempt: Partial<ExamAttempt> = { id: attemptId, ...payload };
  try {
    const local = localStorage.getItem(`prime_cbt_attempt_${attemptId}`);
    if (local) {
      const parsed = JSON.parse(local);
      mergedAttempt = { ...parsed, ...payload, id: attemptId };
      localStorage.setItem(`prime_cbt_attempt_${attemptId}`, JSON.stringify(mergedAttempt));
    }
  } catch {}

  const sqlSaved = await saveAttemptToCloudSql(attemptId, mergedAttempt, getFirebaseIdToken).catch(() => null);
  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () => setDoc(doc(db, 'attempts', attemptId), payload, { merge: true }),
      OperationType.WRITE,
      `attempts/${attemptId}`
    );
    return;
  }

  if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
    try {
      await setDoc(doc(db, 'attempts', attemptId), payload, { merge: true });
    } catch (err) {
      console.warn('Attempt heartbeat cached locally:', err);
    }
  }
}

export function subscribeExamAttempts(
  callback: (attempts: ExamAttempt[]) => void,
  examId?: string
): () => void {
  let active = true;

  const pullFromSql = async () => {
    if (!active || !getStoredPortalApiToken()) return;
    try {
      const sqlList = await fetchAttemptsFromCloudSql(
        { examId: examId || undefined },
        getFirebaseIdToken
      ).catch(() => null);
      if (!active || !Array.isArray(sqlList)) return;
      sqlList.sort(
        (a, b) => new Date(b.lastHeartbeatAt || 0).getTime() - new Date(a.lastHeartbeatAt || 0).getTime()
      );
      callback(sqlList);
    } catch {}
  };

  let unsubSse = () => {};
  if (getStoredPortalApiToken()) {
    void pullFromSql();
    unsubSse = subscribeCloudSqlPortalEvents(['attempts'], () => {
      void pullFromSql();
    });
  }

  const colRef = examId
    ? query(collection(db, 'attempts'), where('examId', '==', examId), limit(500))
    : query(collection(db, 'attempts'), limit(500));

  const unsub = !getStoredPortalApiToken()
    ? attachGuardedSnapshot(() =>
        onSnapshot(
          colRef,
          { includeMetadataChanges: false },
          snapshot => {
            const list: ExamAttempt[] = [];
            snapshot.forEach(d => {
              list.push({ id: d.id, ...d.data() } as ExamAttempt);
            });
            list.sort(
              (a, b) => new Date(b.lastHeartbeatAt || 0).getTime() - new Date(a.lastHeartbeatAt || 0).getTime()
            );
            callback(list);
          },
          err => {
            reportFirestoreQuotaIfNeeded(err);
            console.warn('Live exam monitor snapshot warning:', err);
          }
        )
      )
    : () => {};

  return () => {
    active = false;
    unsubSse();
    if (unsub) unsub();
  };
}

export function subscribeSingleExamAttempt(
  attemptId: string,
  callback: (attempt: ExamAttempt | null) => void
): () => void {
  if (!attemptId) return () => {};
  let active = true;

  const pullFromSql = async () => {
    if (!active || !getStoredPortalApiToken()) return;
    try {
      const attempt = await fetchAttemptByIdFromCloudSql(attemptId, getFirebaseIdToken).catch(() => null);
      if (active && attempt) callback(attempt);
    } catch {}
  };

  let unsubSse = () => {};
  if (getStoredPortalApiToken()) {
    void pullFromSql();
    unsubSse = subscribeCloudSqlPortalEvents(['attempts'], ev => {
      if (!ev.scopeId || ev.scopeId === attemptId) {
        void pullFromSql();
      }
    });
  }

  const unsubFs = !getStoredPortalApiToken()
    ? attachGuardedSnapshot(() =>
        onSnapshot(
          doc(db, 'attempts', attemptId),
          { includeMetadataChanges: false },
          snap => {
            if (!snap.exists()) return;
            callback({ id: snap.id, ...snap.data() } as ExamAttempt);
          },
          err => {
            reportFirestoreQuotaIfNeeded(err);
          }
        )
      )
    : () => {};

  return () => {
    active = false;
    unsubSse();
    if (unsubFs) unsubFs();
  };
}

export async function extendExamAttemptTime(attemptId: string, extraMinutes: number): Promise<ExamAttempt | null> {
  const existing = await getExamAttempt(attemptId);
  const nowMs = Date.now();
  const baseDeadline = existing?.endTime ? Math.max(nowMs, new Date(existing.endTime).getTime()) : nowMs;
  const newEndTime = new Date(baseDeadline + Math.max(1, extraMinutes) * 60 * 1000).toISOString();
  const nowIso = new Date(nowMs).toISOString();

  const patch: Partial<ExamAttempt> = {
    endTime: newEndTime,
    status: 'in_progress',
    lastWarning: `Invigilator extended timer by +${extraMinutes} min(s)`,
    lastHeartbeatAt: nowIso
  };

  const mergedPayload: Partial<ExamAttempt> = existing ? { ...existing, ...patch, id: attemptId } : { id: attemptId, ...patch };
  const sqlSaved = await saveAttemptToCloudSql(attemptId, mergedPayload, getFirebaseIdToken).catch(() => null);

  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () => setDoc(doc(db, 'attempts', attemptId), sanitizeFirestoreData(patch), { merge: true }),
      OperationType.WRITE,
      `attempts/${attemptId}`
    );
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(
          setDoc(doc(db, 'attempts', attemptId), sanitizeFirestoreData(patch), { merge: true }),
          OperationType.WRITE,
          `attempts/${attemptId}`
        );
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(Boolean(sqlSaved), fbSaved, 'Extending exam timer');
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('prime_cbt_attempt_updated', { detail: { attemptId, ...patch } }));
    try {
      const bc = new BroadcastChannel('prime_cbt_sync_channel');
      bc.postMessage({ type: 'TIMER_EXTENDED', attemptId, ...patch });
      bc.close();
    } catch {}
  }

  return existing ? { ...existing, ...patch } : sqlSaved;
}

export async function forceSubmitExamAttempt(attemptId: string, reason = 'Force-submitted by Invigilator'): Promise<void> {
  const existing = await getExamAttempt(attemptId).catch(() => null);
  const nowIso = new Date().toISOString();
  const patch: Partial<ExamAttempt> = {
    status: 'submitted',
    lastWarning: reason,
    lastHeartbeatAt: nowIso
  };
  const mergedPayload: Partial<ExamAttempt> = existing ? { ...existing, ...patch, id: attemptId } : { id: attemptId, ...patch };
  const sqlSaved = await saveAttemptToCloudSql(attemptId, mergedPayload, getFirebaseIdToken).catch(() => null);

  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () => setDoc(doc(db, 'attempts', attemptId), sanitizeFirestoreData(patch), { merge: true }),
      OperationType.WRITE,
      `attempts/${attemptId}`
    );
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(
          setDoc(doc(db, 'attempts', attemptId), sanitizeFirestoreData(patch), { merge: true }),
          OperationType.WRITE,
          `attempts/${attemptId}`
        );
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(Boolean(sqlSaved), fbSaved, 'Force-submitting exam attempt');
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('prime_cbt_force_submit_attempt', { detail: { attemptId, reason } }));
    try {
      const bc = new BroadcastChannel('prime_cbt_sync_channel');
      bc.postMessage({ type: 'FORCE_SUBMIT_ATTEMPT', attemptId, reason });
      bc.close();
    } catch {}
  }
}

export async function releaseExamDeviceLock(attemptId: string, actorName = 'Invigilator'): Promise<void> {
  const existing = await getExamAttempt(attemptId).catch(() => null);
  const nowIso = new Date().toISOString();
  const patch: Partial<ExamAttempt> = {
    activeDeviceSessionId: '',
    deviceLockLabel: '',
    lastWarning: `Device lock released by ${actorName} (${new Date(nowIso).toLocaleTimeString()})`,
    lastHeartbeatAt: nowIso
  };
  try {
    const local = localStorage.getItem(`prime_cbt_attempt_${attemptId}`);
    if (local) {
      const parsed = JSON.parse(local);
      localStorage.setItem(`prime_cbt_attempt_${attemptId}`, JSON.stringify({ ...parsed, ...patch }));
    }
  } catch {}

  const mergedPayload: Partial<ExamAttempt> = existing ? { ...existing, ...patch, id: attemptId } : { id: attemptId, ...patch };
  const sqlSaved = await saveAttemptToCloudSql(attemptId, mergedPayload, getFirebaseIdToken).catch(() => null);

  if (sqlSaved) {
    runFirestoreMirrorBackground(
      () => setDoc(doc(db, 'attempts', attemptId), sanitizeFirestoreData(patch), { merge: true }),
      OperationType.WRITE,
      `attempts/${attemptId}`
    );
    return;
  }

  let fbSaved = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await commitFirestoreFast(
        setDoc(doc(db, 'attempts', attemptId), sanitizeFirestoreData(patch), { merge: true }),
        OperationType.WRITE,
        `attempts/${attemptId}`
      );
      fbSaved = true;
    } catch {}
  }
  assertSqlPrimaryWriteSuccess(Boolean(sqlSaved), fbSaved, 'Releasing exam device lock');
}

// In-memory submission cache + compact localStorage writer (prevents 5MB quota overflow & slow JSON serialization)
const FULL_DETAIL_STORAGE_LIMIT = 40;
let inMemorySubmissionsCache: Submission[] | null = null;

function compactSubmissionsForStorage(list: Submission[]): Submission[] {
  const sorted = [...list].sort(
    (a, b) => new Date(b.submittedAt || 0).getTime() - new Date(a.submittedAt || 0).getTime()
  );
  return sorted.map((s, idx) => {
    if (idx < FULL_DETAIL_STORAGE_LIMIT) return s;
    if (!s.detailedResults && !s.answers) return s;
    const { detailedResults: _dr, answers: _ans, ...summary } = s;
    return summary as Submission;
  });
}

function readLocalSubmissionsList(): Submission[] {
  const deleted = getTombstoneSet(DELETED_SUBMISSIONS_KEY);
  const filterValid = (arr: Submission[]) =>
    arr.filter(s => s && (!s.id || (!deleted.has(s.id) && !pendingSubmissionDeletes.has(s.id))));

  if (inMemorySubmissionsCache) {
    return filterValid(inMemorySubmissionsCache);
  }
  try {
    const raw = localStorage.getItem('prime_cbt_submissions');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const clean = filterValid(parsed);
        inMemorySubmissionsCache = clean;
        return clean;
      }
    }
  } catch {}
  return [];
}

function writeLocalSubmissionsList(list: Submission[]) {
  const deleted = getTombstoneSet(DELETED_SUBMISSIONS_KEY);
  const filtered = list.filter(s => s && (!s.id || (!deleted.has(s.id) && !pendingSubmissionDeletes.has(s.id))));
  inMemorySubmissionsCache = filtered;
  try {
    void idbSet('prime_cbt_submissions', filtered.slice(0, 200));
    safeLocalStorageSet('prime_cbt_submissions', JSON.stringify(compactSubmissionsForStorage(filtered)), 'normal');
  } catch {}
}

export async function fetchSubmissionById(submissionId: string): Promise<Submission | null> {
  if (!submissionId) return null;
  const cached = readLocalSubmissionsList().find(s => s.id === submissionId && Array.isArray(s.detailedResults));
  if (cached) return cached;
  try {
    const sqlSub = await fetchPortalEntityByIdFromCloudSql<Submission>('submissions', submissionId, getFirebaseIdToken).catch(() => null);
    if (sqlSub) return sqlSub;
    const snap = await getDoc(doc(db, 'submissions', submissionId));
    if (snap.exists()) {
      return { id: snap.id, ...snap.data() } as Submission;
    }
  } catch {}
  return null;
}

// Submissions & Results (Every sitting stored separately: 1st Exam, 2nd Exam, etc.)
export async function saveSubmission(submission: Submission): Promise<string> {
  const path = 'submissions';
  const subId =
    submission.id ||
    `sub_${submission.studentId}_${submission.examId}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

  const localList = readLocalSubmissionsList();

  // Compute ordinal sitting number per student + normalized subject + session + term using fast SQL or local read
  let computedAttemptNumber = submission.attemptNumber;
  if (!computedAttemptNumber) {
    try {
      const normSubj = (submission.subject || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
      const normSess = (submission.academicSession || '').trim().toUpperCase();
      const normTerm = (submission.term || '').trim().toUpperCase().replace(/\s+/g, '');

      let existingForStudent = localList.filter(s => s.studentId === submission.studentId);
      if (existingForStudent.length === 0) {
        const sqlAllSubs = await fetchPortalEntitiesFromCloudSql<Submission>('submissions', getFirebaseIdToken).catch(() => null);
        if (Array.isArray(sqlAllSubs)) {
          existingForStudent = sqlAllSubs.filter(s => s.studentId === submission.studentId);
        } else if (!isFirestoreQuotaExhausted()) {
          try {
            const snap = await Promise.race([
              getDocs(query(collection(db, path), where('studentId', '==', submission.studentId), limit(100))),
              new Promise<null>(resolve => setTimeout(() => resolve(null), 1200))
            ]);
            if (snap) {
              const arr: Submission[] = [];
              snap.forEach(d => arr.push({ id: d.id, ...d.data() } as Submission));
              existingForStudent = arr;
            }
          } catch {}
        }
      }
      const priorSameSubject = existingForStudent.filter(s => {
        if (s.id === subId) return false;
        const sSubj = (s.subject || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        const sSess = (s.academicSession || '').trim().toUpperCase();
        const sTerm = (s.term || '').trim().toUpperCase().replace(/\s+/g, '');
        return sSubj === normSubj && sSess === normSess && sTerm === normTerm;
      });
      computedAttemptNumber = priorSameSubject.length + 1;
    } catch {
      computedAttemptNumber = 1;
    }
  }

  pendingSubmissionDeletes.delete(subId);
  removeTombstone(DELETED_SUBMISSIONS_KEY, subId);

  const sittingLabel = submission.sittingLabel || formatOrdinalExamLabel(computedAttemptNumber);
  const cleanSub = sanitizeFirestoreData({
    ...submission,
    id: subId,
    attemptNumber: computedAttemptNumber,
    sittingLabel
  });
  const fsPayload = toFirestoreSafeEntityPayload('submissions', cleanSub as unknown as Record<string, unknown>, {
    omitEmptySecrets: false
  });
  pendingSubmissionSaves.set(subId, cleanSub);
  stageEntityForFirestoreSync('submissions', subId, fsPayload);

  // Mutate caller object so immediate result slip displays exact sitting label & ID
  submission.id = subId;
  submission.attemptNumber = computedAttemptNumber;
  submission.sittingLabel = sittingLabel;

  // Mirror immediately in memory + compact localStorage — NEVER erase previous sittings
  const filtered = localList.filter(s => s.id !== subId);
  filtered.unshift(cleanSub);
  writeLocalSubmissionsList(filtered);
  invalidateSubmissionsCache();

  broadcastExamSync('SUBMISSIONS_UPDATED', { examId: cleanSub.examId, studentId: cleanSub.studentId, submissionId: subId });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'submissions',
    [cleanSub as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const runMirror = () =>
    Promise.all([
      setDoc(doc(db, path, subId), fsPayload, { merge: true }),
      clearCloudDeletion('deletedSubmissionIds', subId)
    ]).then(() => {
      clearEntityFromFirestoreOutbox('submissions', subId);
      pendingSubmissionSaves.delete(subId);
    });

  if (sqlSaved) {
    pendingSubmissionSaves.delete(subId);
    runFirestoreMirrorBackground(runMirror, OperationType.WRITE, `${path}/${subId}`);
    return subId;
  }

  let fbSaved = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await commitFirestoreFast(runMirror(), OperationType.WRITE, `${path}/${subId}`, 3500);
      fbSaved = true;
    } catch (error) {
      console.warn('Submission Firestore write queued offline:', error);
    }
  }
  assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving exam submission');
  return subId;
}

// Recompute 1st CA, 2nd CA, and Exam scores on an assessment record from its CbtExamEntry list,
// resetting any column whose CBT entries were moved out while preserving unrelated columns.
function recalculateCaComponentsFromEntries(
  existing: Partial<StudentAssessmentRecord> | undefined,
  nextEntries: CbtExamEntry[],
  affectedComponents: Set<CbtTargetComponent>,
  caWeights: ReturnType<typeof resolveCaWeights>
): { firstCaScore: number; secondCaScore: number; examScore: number } {
  let firstCaScore = Math.min(caWeights.firstCaMax, Math.max(0, existing?.firstCaScore ?? existing?.testScore ?? 0));
  let secondCaScore = Math.min(caWeights.secondCaMax, Math.max(0, existing?.secondCaScore ?? existing?.projectScore ?? 0));
  let examScore = Math.min(caWeights.examMax, Math.max(0, existing?.examScore ?? 0));

  const computeAvgFor = (comp: CbtTargetComponent, maxVal: number): number | null => {
    const items = nextEntries.filter(e => (e.targetCaComponent || 'exam') === comp);
    if (items.length === 0) return null;
    const avg = Math.round(items.reduce((sum, e) => sum + (e.scaledScore || 0), 0) / items.length);
    return Math.min(maxVal, Math.max(0, avg));
  };

  if (affectedComponents.has('first_ca')) {
    const val = computeAvgFor('first_ca', caWeights.firstCaMax);
    firstCaScore = val !== null ? val : 0;
  }
  if (affectedComponents.has('second_ca')) {
    const val = computeAvgFor('second_ca', caWeights.secondCaMax);
    secondCaScore = val !== null ? val : 0;
  }
  if (affectedComponents.has('exam')) {
    const val = computeAvgFor('exam', caWeights.examMax);
    examScore = val !== null ? val : 0;
  }

  return { firstCaScore, secondCaScore, examScore };
}

// Auto-fill CBT score into the student's Continuous Assessment / Terminal Report Sheet record
// Routes into 1st CA, 2nd CA, or Term's Exam based on exam.targetCaComponent while preserving all sittings and manual CA scores safely
export async function syncCbtSubmissionToReportSheet(
  submission: Submission,
  exam?: Examination
): Promise<{ scaledExamScore: number; examMax: number; targetCaComponent: CbtTargetComponent }> {
  await ensureDurableCaHydrated();

  const cachedLocalExam = !exam && !submission.targetCaComponent && submission.examId
    ? readLocalExaminations().find(e => e.id === submission.examId)
    : undefined;

  const [settings, fetchedExam, existingPool] = await Promise.all([
    fetchSchoolSettings(false).catch(() => DEFAULT_SCHOOL_SETTINGS),
    exam
      ? Promise.resolve(exam)
      : cachedLocalExam
      ? Promise.resolve(cachedLocalExam)
      : (!submission.targetCaComponent && submission.examId
          ? getExaminationById(submission.examId).catch(() => null)
          : Promise.resolve(null)),
    fetchAssessmentRecords(
      exam?.subjectId || cachedLocalExam?.subjectId || undefined,
      submission.classGrade,
      submission.academicSession,
      submission.term,
      submission.subject,
      submission.studentId
    ).catch(() => [] as StudentAssessmentRecord[])
  ]);

  const caWeights = resolveCaWeights(settings?.caWeights);
  const resolvedExam: Partial<Examination> | undefined = exam || fetchedExam || undefined;

  const targetComponent: CbtTargetComponent = resolveExamTargetComponent(resolvedExam, submission);
  const componentMax = getTargetComponentMax(targetComponent, caWeights);

  // If theory/essay sections are still awaiting teacher marking, withhold broadsheet sync until graded
  if (submission.gradingStatus === 'pending_theory') {
    return { scaledExamScore: 0, examMax: componentMax, targetCaComponent: targetComponent };
  }

  const scaledScore = Math.min(
    componentMax,
    Math.max(0, Math.round(((submission.percentage || 0) / 100) * componentMax))
  );

  // Resolve subject ID reliably from exam, local cache, or Firestore
  let resolvedSubjectId = resolvedExam?.subjectId || '';
  if (!resolvedSubjectId) {
    const normTarget = (submission.subject || '').trim().toLowerCase();
    const localSub = readLocalSubjectsList().find(s => s.name.trim().toLowerCase() === normTarget);
    if (localSub) {
      resolvedSubjectId = localSub.id;
    } else {
      try {
        const subjects = await fetchSubjects(false);
        const matchedSub = subjects.find(s => s.name.trim().toLowerCase() === normTarget);
        if (matchedSub) resolvedSubjectId = matchedSub.id;
      } catch {}
    }
  }
  if (!resolvedSubjectId) {
    resolvedSubjectId = `sub_${(submission.subject || 'general').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
  }

  const normSubjKey = normalizeCaSubjectKey(submission.subject);
  const normAdm = (submission.admissionNumber || '').trim().toUpperCase();
  const targetSessCode = normalizeSessionCode(submission.academicSession || settings.academicSession);
  const targetTermCode = normalizeTermCode(submission.term || settings.currentTerm);

  // Search BOTH server-merged existingPool AND all local/dirty CA caches (resilient across classGrade formatting/offline)
  const localCandidates = [
    ...readLocalCaRecords(),
    ...Array.from(pendingCaRecordSaves.values())
  ];
  const combinedCandidates = [...existingPool, ...localCandidates];

  let existing: StudentAssessmentRecord | undefined;
  combinedCandidates.forEach(r => {
    if (!r) return;
    const sameStudent = doesCaRecordBelongToStudent(r, submission.studentId, submission.admissionNumber);
    if (!sameStudent) return;
    const rSubjKey = normalizeCaSubjectKey(r.subjectName || resolveSubjectNameFromLocal(r.subjectId));
    const sameSubject =
      (resolvedSubjectId && r.subjectId === resolvedSubjectId) ||
      (normSubjKey && rSubjKey && rSubjKey === normSubjKey);
    if (!sameSubject) return;
    const sameSess = !targetSessCode || !r.academicSession || normalizeSessionCode(r.academicSession) === targetSessCode;
    const sameTerm = !targetTermCode || !r.term || normalizeTermCode(r.term) === targetTermCode;
    if (sameSess && sameTerm) {
      existing = pickNewerRecord(existing, r);
    }
  });

  const recordId =
    existing?.id ||
    buildCanonicalCaRecordId(
      submission.studentId || submission.admissionNumber || 'stu',
      resolvedSubjectId,
      submission.academicSession || settings.academicSession || '2025/2026',
      submission.term || settings.currentTerm || '1st Term'
    );

  // Build separate CBT sitting entries list without overwriting earlier sittings or other columns
  const priorEntries: CbtExamEntry[] = Array.isArray(existing?.examEntries) ? [...existing.examEntries] : [];
  if (priorEntries.length === 0 && existing?.cbtSubmissionId && existing.cbtSubmissionId !== submission.id && (existing.examScore || 0) > 0) {
    priorEntries.push({
      submissionId: existing.cbtSubmissionId,
      examId: 'legacy',
      examTitle: `${submission.subject} CBT Paper`,
      sittingNumber: 1,
      sittingLabel: '1st Exam',
      targetCaComponent: 'exam',
      rawScore: existing.examScore,
      totalQuestions: caWeights.examMax,
      percentage: Math.round((existing.examScore / Math.max(1, caWeights.examMax)) * 100),
      scaledScore: existing.examScore,
      examMax: caWeights.examMax,
      submittedAt: existing.updatedAt || new Date().toISOString()
    });
  }

  const subId = submission.id || `sub_${submission.studentId}_${submission.examId}_${Date.now()}`;
  const affectedComponents = new Set<CbtTargetComponent>([targetComponent]);
  const prevEntry = priorEntries.find(e => e.submissionId === subId);
  if (prevEntry?.targetCaComponent && prevEntry.targetCaComponent !== targetComponent) {
    affectedComponents.add(prevEntry.targetCaComponent);
  }

  const incomingEntry: CbtExamEntry = {
    submissionId: subId,
    examId: submission.examId,
    examTitle: submission.examTitle,
    sittingNumber: submission.attemptNumber || (priorEntries.length + 1),
    sittingLabel: submission.sittingLabel || formatOrdinalExamLabel(submission.attemptNumber || (priorEntries.length + 1)),
    targetCaComponent: targetComponent,
    rawScore: submission.score,
    totalQuestions: submission.totalQuestions,
    percentage: submission.percentage,
    scaledScore,
    examMax: componentMax,
    submittedAt: submission.submittedAt
  };

  const mergedEntriesMap = new Map<string, CbtExamEntry>();
  priorEntries.forEach(e => { if (e && e.submissionId) mergedEntriesMap.set(e.submissionId, e); });
  mergedEntriesMap.set(subId, incomingEntry);

  const nextEntries = Array.from(mergedEntriesMap.values())
    .sort((a, b) => new Date(a.submittedAt || 0).getTime() - new Date(b.submittedAt || 0).getTime())
    .map((entry, idx) => ({
      ...entry,
      sittingNumber: idx + 1,
      sittingLabel: formatOrdinalExamLabel(idx + 1)
    }));

  const assignmentScore = Math.min(caWeights.assignmentMax, Math.max(0, existing?.assignmentScore ?? 0));
  const { firstCaScore, secondCaScore, examScore } = recalculateCaComponentsFromEntries(
    existing,
    nextEntries,
    affectedComponents,
    caWeights
  );

  const maxTotal =
    (caWeights.assignmentMax || 0) +
    (caWeights.firstCaMax || 0) +
    (caWeights.secondCaMax || 0) +
    (caWeights.examMax || 0) || 100;
  const totalScore = Math.min(maxTotal, assignmentScore + firstCaScore + secondCaScore + examScore);
  const pct = maxTotal > 0 ? Math.round((totalScore / maxTotal) * 100) : totalScore;
  const gradeInfo = calculateGrade(pct);
  const nowIso = new Date().toISOString();

  const record: StudentAssessmentRecord = {
    id: recordId,
    studentId: submission.studentId,
    studentName: submission.studentName,
    admissionNumber: submission.admissionNumber,
    classGrade: submission.classGrade,
    subjectId: existing?.subjectId || resolvedSubjectId,
    subjectName: submission.subject || existing?.subjectName || 'Subject',
    academicSession: submission.academicSession || settings.academicSession,
    term: (submission.term as '1st Term' | '2nd Term' | '3rd Term') || (settings.currentTerm as any) || '1st Term',
    assignmentScore,
    firstCaScore,
    secondCaScore,
    testScore: firstCaScore,
    projectScore: secondCaScore,
    examScore,
    totalScore,
    grade: gradeInfo.grade,
    remark: gradeInfo.remark.toUpperCase(),
    cbtSubmissionId: subId,
    examEntries: nextEntries,
    isAutoSynced: true,
    explicitlySaved: true,
    manualScoreEdit: existing?.manualScoreEdit,
    clearedComponents: existing?.clearedComponents,
    teacherComment: existing?.teacherComment || '',
    teacherSignature: existing?.teacherSignature || 'Signed',
    updatedAt: nowIso
  };

  if (existing) {
    await saveAssessmentRecord(record);
  } else {
    // No existing local/fetched baseline found (e.g. student submitted from a device while server read quota was reached):
    // Persist locally immediately, and write ONLY CBT-targeted fields to Firestore via { merge: true }
    // so untouched teacher Assignment/1st CA/2nd CA scores already in Firestore are NEVER overwritten with 0.
    const cleanLocal = normalizeCleanCaRecord(record);
    stageCaRecordsIntoOutbox([cleanLocal]);
    flushCaStorageImmediately();
    broadcastEntitySync('caRecordsUpdated', 'CA_RECORDS_UPDATED', {
      recordIds: [cleanLocal.id],
      count: 1
    });

    const partialPatch: Record<string, unknown> = {
      id: cleanLocal.id,
      studentId: cleanLocal.studentId,
      studentName: cleanLocal.studentName,
      admissionNumber: cleanLocal.admissionNumber,
      classGrade: cleanLocal.classGrade,
      subjectId: cleanLocal.subjectId,
      subjectName: cleanLocal.subjectName,
      academicSession: cleanLocal.academicSession,
      term: cleanLocal.term,
      cbtSubmissionId: subId,
      examEntries: nextEntries,
      isAutoSynced: true,
      explicitlySaved: true,
      updatedAt: nowIso
    };
    if (affectedComponents.has('first_ca')) {
      partialPatch.firstCaScore = firstCaScore;
      partialPatch.testScore = firstCaScore;
    }
    if (affectedComponents.has('second_ca')) {
      partialPatch.secondCaScore = secondCaScore;
      partialPatch.projectScore = secondCaScore;
    }
    if (affectedComponents.has('exam')) {
      partialPatch.examScore = examScore;
    }

    const sqlSyncTask = saveCaRecordsToCloudSql(
      [partialPatch as Partial<StudentAssessmentRecord> & { id: string }],
      getFirebaseIdToken
    ).catch(() => null);

    const firestoreTask = isFirestoreQuotaExhausted()
      ? Promise.resolve(false)
      : setDoc(doc(db, 'caRecords', cleanLocal.id), sanitizeFirestoreData(partialPatch), { merge: true })
          .then(() => {
            clearLastFirestoreWriteFailure();
            return true;
          })
          .catch(err => {
            reportFirestoreQuotaIfNeeded(err);
            recordFirestoreWriteFailure(err, `caRecords/${cleanLocal.id}`);
            // Partial patch stays queued in dirty outbox; leave full cleanLocal only if offline
            if (!isRetryableNetworkError(err)) {
              console.warn('Partial CBT sync notice:', err);
            }
            return false;
          });

    const [savedSql, savedFs] = await Promise.all([sqlSyncTask, firestoreTask]);
    if (savedSql && savedSql.length > 0) {
      const localMap = ensureLocalCaRecordsMap();
      savedSql.forEach(sRec => {
        if (sRec?.id) {
          localMap.set(sRec.id, pickNewerRecord(localMap.get(sRec.id), sRec));
        }
      });
      flushCaStorageImmediately();
    }
    if ((savedSql && savedSql.length > 0) || savedFs) {
      clearConfirmedDirtyCaRecords([cleanLocal]);
    }
  }
  return { scaledExamScore: scaledScore, examMax: componentMax, targetCaComponent: targetComponent };
}

/**
 * Automatically re-correlates existing CBT submissions and CA broadsheet records whenever an exam's
 * targetCaComponent (1st CA / 2nd CA / Exam), subject, or class is modified after students have submitted.
 */
export async function reconcileExamTargetComponentInBroadsheet(
  updatedExam: Examination,
  previousExam?: Examination | null
): Promise<{ updatedSubmissions: number; updatedRecords: number; targetCaComponent: CbtTargetComponent }> {
  const newTarget = resolveExamTargetComponent(updatedExam);
  const prevTarget = previousExam ? resolveExamTargetComponent(previousExam) : undefined;

  const [settings, examSubs, existingRecords] = await Promise.all([
    fetchSchoolSettings(false).catch(() => DEFAULT_SCHOOL_SETTINGS),
    fetchSubmissions(updatedExam.id).catch(() => [] as Submission[]),
    fetchAssessmentRecords(
      updatedExam.subjectId,
      updatedExam.classGrade,
      updatedExam.academicSession,
      updatedExam.term,
      updatedExam.subjectName
    ).catch(() => [] as StudentAssessmentRecord[])
  ]);

  if (examSubs.length === 0 && existingRecords.length === 0) {
    return { updatedSubmissions: 0, updatedRecords: 0, targetCaComponent: newTarget };
  }

  const caWeights = resolveCaWeights(settings?.caWeights);
  const newCompMax = getTargetComponentMax(newTarget, caWeights);
  const maxTotal =
    (caWeights.assignmentMax || 0) +
    (caWeights.firstCaMax || 0) +
    (caWeights.secondCaMax || 0) +
    (caWeights.examMax || 0) || 100;

  // 1. Update matching Submission documents so result slips reflect the updated component
  const subsToPatch = examSubs.filter(
    sub =>
      sub.targetCaComponent !== newTarget ||
      sub.subject !== updatedExam.subjectName ||
      sub.classGrade !== updatedExam.classGrade
  );
  if (subsToPatch.length > 0) {
    const localSubs = readLocalSubmissionsList();
    const patchedById = new Map<string, Submission>();
    subsToPatch.forEach(sub => {
      const patched: Submission = sanitizeFirestoreData({
        ...sub,
        targetCaComponent: newTarget,
        subject: updatedExam.subjectName || sub.subject,
        classGrade: updatedExam.classGrade || sub.classGrade
      });
      if (patched.id) {
        pendingSubmissionSaves.set(patched.id, patched);
        patchedById.set(patched.id, patched);
      }
    });
    if (patchedById.size > 0) {
      const nextLocal = localSubs.map(s => (s.id && patchedById.has(s.id) ? patchedById.get(s.id)! : s));
      writeLocalSubmissionsList(nextLocal);
      broadcastExamSync('SUBMISSIONS_UPDATED', { examId: updatedExam.id });

      const batchWrite = (async () => {
        const list = Array.from(patchedById.values());
        await savePortalEntitiesToCloudSql(
          'submissions',
          list as unknown as Array<{ id: string } & Record<string, unknown>>,
          getFirebaseIdToken
        ).catch(() => false);
        if (!isFirestoreQuotaExhausted()) {
          for (let i = 0; i < list.length; i += 350) {
            const chunk = list.slice(i, i + 350);
            const batch = writeBatch(db);
            chunk.forEach(s => {
              if (s.id) batch.set(doc(db, 'submissions', s.id), s, { merge: true });
            });
            await batch.commit();
          }
        }
        list.forEach(s => {
          if (s.id) pendingSubmissionSaves.delete(s.id);
        });
      })();
      await commitFirestoreFast(batchWrite, OperationType.WRITE, 'submissions/reconcile', 5000);
    }
  }

  // 2. Re-correlate broadsheet CA records
  const subIdsForExam = new Set(examSubs.map(s => s.id).filter(Boolean) as string[]);
  const subsByStudent = new Map<string, Submission[]>();
  const subsByAdm = new Map<string, Submission[]>();
  examSubs.forEach(sub => {
    if (sub.studentId) {
      const list = subsByStudent.get(sub.studentId) || [];
      list.push(sub);
      subsByStudent.set(sub.studentId, list);
    }
    if (sub.admissionNumber) {
      const key = sub.admissionNumber.trim().toUpperCase();
      const list = subsByAdm.get(key) || [];
      list.push(sub);
      subsByAdm.set(key, list);
    }
  });

  const recordByStudent = new Map<string, StudentAssessmentRecord>();
  const recordByAdm = new Map<string, StudentAssessmentRecord>();
  existingRecords.forEach(r => {
    if (r.studentId) recordByStudent.set(r.studentId, r);
    if (r.admissionNumber) recordByAdm.set(r.admissionNumber.trim().toUpperCase(), r);
  });

  const targetStudentsMap = new Map<string, StudentAssessmentRecord | null>();
  existingRecords.forEach(r => {
    const hasExamEntry = (r.examEntries || []).some(
      e => e.examId === updatedExam.id || (e.submissionId && subIdsForExam.has(e.submissionId))
    );
    const hasStudentSub =
      subsByStudent.has(r.studentId) ||
      Boolean(r.admissionNumber && subsByAdm.has(r.admissionNumber.trim().toUpperCase()));
    if (hasExamEntry || hasStudentSub) {
      targetStudentsMap.set(r.studentId, r);
    }
  });
  examSubs.forEach(sub => {
    const key = sub.studentId || `adm_${sub.admissionNumber}`;
    if (!targetStudentsMap.has(key)) {
      const existingRec =
        (sub.studentId ? recordByStudent.get(sub.studentId) : undefined) ||
        (sub.admissionNumber ? recordByAdm.get(sub.admissionNumber.trim().toUpperCase()) : undefined) ||
        null;
      targetStudentsMap.set(existingRec?.studentId || key, existingRec);
    }
  });

  const recordsToSave: StudentAssessmentRecord[] = [];
  const nowIso = new Date().toISOString();

  targetStudentsMap.forEach((existingRec, studentKey) => {
    const stuSubs = [
      ...(subsByStudent.get(existingRec?.studentId || studentKey) || []),
      ...(existingRec?.admissionNumber ? (subsByAdm.get(existingRec.admissionNumber.trim().toUpperCase()) || []) : [])
    ];
    const dedupStuSubs = new Map<string, Submission>();
    stuSubs.forEach(s => dedupStuSubs.set(s.id || `${s.examId}_${s.submittedAt}`, s));

    const priorEntries: CbtExamEntry[] = Array.isArray(existingRec?.examEntries) ? [...existingRec!.examEntries] : [];
    const affectedComponents = new Set<CbtTargetComponent>([newTarget]);
    if (prevTarget && prevTarget !== newTarget) {
      affectedComponents.add(prevTarget);
    }

    const entryMap = new Map<string, CbtExamEntry>();
    priorEntries.forEach(entry => {
      const belongsToExam =
        entry.examId === updatedExam.id ||
        (entry.submissionId && subIdsForExam.has(entry.submissionId));
      if (belongsToExam) {
        if (entry.targetCaComponent && entry.targetCaComponent !== newTarget) {
          affectedComponents.add(entry.targetCaComponent);
        }
        const scaled = Math.min(newCompMax, Math.max(0, Math.round(((entry.percentage || 0) / 100) * newCompMax)));
        entryMap.set(entry.submissionId, {
          ...entry,
          examId: updatedExam.id,
          examTitle: updatedExam.title || entry.examTitle,
          targetCaComponent: newTarget,
          scaledScore: scaled,
          examMax: newCompMax
        });
      } else if (entry.submissionId) {
        entryMap.set(entry.submissionId, entry);
      }
    });

    dedupStuSubs.forEach(sub => {
      const subId = sub.id || `sub_${sub.studentId}_${sub.examId}_${sub.submittedAt}`;
      const scaled = Math.min(newCompMax, Math.max(0, Math.round(((sub.percentage || 0) / 100) * newCompMax)));
      const prev = entryMap.get(subId);
      if (prev?.targetCaComponent && prev.targetCaComponent !== newTarget) {
        affectedComponents.add(prev.targetCaComponent);
      }
      entryMap.set(subId, {
        submissionId: subId,
        examId: updatedExam.id,
        examTitle: updatedExam.title || sub.examTitle,
        sittingNumber: sub.attemptNumber || 1,
        sittingLabel: sub.sittingLabel || formatOrdinalExamLabel(sub.attemptNumber || 1),
        targetCaComponent: newTarget,
        rawScore: sub.score,
        totalQuestions: sub.totalQuestions,
        percentage: sub.percentage,
        scaledScore: scaled,
        examMax: newCompMax,
        submittedAt: sub.submittedAt
      });
    });

    if (entryMap.size === 0) return;

    const nextEntries = Array.from(entryMap.values())
      .sort((a, b) => new Date(a.submittedAt || 0).getTime() - new Date(b.submittedAt || 0).getTime())
      .map((entry, idx) => ({
        ...entry,
        sittingNumber: idx + 1,
        sittingLabel: formatOrdinalExamLabel(idx + 1)
      }));

    const firstSub = Array.from(dedupStuSubs.values())[0];
    const assignmentScore = Math.min(caWeights.assignmentMax, Math.max(0, existingRec?.assignmentScore ?? 0));
    const { firstCaScore, secondCaScore, examScore } = recalculateCaComponentsFromEntries(
      existingRec || undefined,
      nextEntries,
      affectedComponents,
      caWeights
    );
    const totalScore = Math.min(maxTotal, assignmentScore + firstCaScore + secondCaScore + examScore);
    const pct = maxTotal > 0 ? Math.round((totalScore / maxTotal) * 100) : totalScore;
    const gradeInfo = calculateGrade(pct);

    const canonicalId =
      existingRec?.id ||
      buildCanonicalCaRecordId(
        firstSub?.studentId || firstSub?.admissionNumber || studentKey,
        updatedExam.subjectId || updatedExam.subjectName || 'sub',
        updatedExam.academicSession || settings.academicSession || '2025/2026',
        updatedExam.term || settings.currentTerm || '1st Term'
      );

    recordsToSave.push({
      id: canonicalId,
      studentId: existingRec?.studentId || firstSub?.studentId || studentKey,
      studentName: existingRec?.studentName || firstSub?.studentName || 'Student',
      admissionNumber: existingRec?.admissionNumber || firstSub?.admissionNumber || '',
      classGrade: existingRec?.classGrade || updatedExam.classGrade || firstSub?.classGrade || '',
      subjectId: existingRec?.subjectId || updatedExam.subjectId,
      subjectName: updatedExam.subjectName || existingRec?.subjectName || 'Subject',
      academicSession: existingRec?.academicSession || updatedExam.academicSession || settings.academicSession,
      term: ((existingRec?.term || updatedExam.term || settings.currentTerm) as '1st Term' | '2nd Term' | '3rd Term') || '1st Term',
      assignmentScore,
      firstCaScore,
      secondCaScore,
      testScore: firstCaScore,
      projectScore: secondCaScore,
      examScore,
      totalScore,
      grade: gradeInfo.grade,
      remark: gradeInfo.remark.toUpperCase(),
      cbtSubmissionId: nextEntries[nextEntries.length - 1]?.submissionId,
      examEntries: nextEntries,
      isAutoSynced: true,
      teacherComment: existingRec?.teacherComment || '',
      teacherSignature: existingRec?.teacherSignature || 'Signed',
      updatedAt: nowIso
    });
  });

  if (recordsToSave.length > 0) {
    await saveAssessmentBatch(recordsToSave);
  }

  return {
    updatedSubmissions: subsToPatch.length,
    updatedRecords: recordsToSave.length,
    targetCaComponent: newTarget
  };
}

const submissionsFetchCache = new Map<string, { list: Submission[]; fetchedAt: number }>();
const inFlightSubmissionsFetch = new Map<string, Promise<Submission[]>>();
const SUBMISSIONS_CACHE_TTL_MS = 60_000;

function invalidateSubmissionsCache() {
  submissionsFetchCache.clear();
  inFlightSubmissionsFetch.clear();
}

export async function fetchSubmissions(examId?: string, studentId?: string, forceServer = false): Promise<Submission[]> {
  const cacheKey = `${examId || '*'}::${studentId || '*'}`;
  const now = Date.now();
  if (!forceServer) {
    const cached = submissionsFetchCache.get(cacheKey);
    if (cached && now - cached.fetchedAt < SUBMISSIONS_CACHE_TTL_MS) {
      return cached.list;
    }
    const existingFlight = inFlightSubmissionsFetch.get(cacheKey);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const runFetch = (async (): Promise<Submission[]> => {
    const path = 'submissions';
    const mergedMap = new Map<string, Submission>();
    const deleted = getTombstoneSet(DELETED_SUBMISSIONS_KEY);

    const matches = (s: Submission) => {
      if (s.id && (deleted.has(s.id) || pendingSubmissionDeletes.has(s.id))) return false;
      if (examId && s.examId !== examId) return false;
      if (studentId && s.studentId !== studentId) return false;
      return true;
    };

    const allLocal = readLocalSubmissionsList();

    try {
      const sqlSubs = await fetchPortalEntitiesFromCloudSql<Submission>(
        'submissions',
        getFirebaseIdToken
      ).catch(() => null);

      let snapshot: QuerySnapshot<DocumentData> | null = null;
      if (!Array.isArray(sqlSubs)) {
        let q;
        if (examId && studentId) {
          q = query(
            collection(db, path),
            where('examId', '==', examId),
            where('studentId', '==', studentId),
            limit(200)
          );
        } else if (examId) {
          q = query(collection(db, path), where('examId', '==', examId), limit(500));
        } else if (studentId) {
          q = query(collection(db, path), where('studentId', '==', studentId), limit(300));
        } else {
          q = query(collection(db, path), limit(1500));
        }
        const [, firestoreSnapshot] = await Promise.all([
          fetchCloudSyncState(forceServer).catch(() => null),
          isFirestoreQuotaExhausted()
            ? Promise.resolve(null)
            : (forceServer ? getDocsServerWithFallback(q, 3500) : getDocs(q)).catch(() => null)
        ]);
        snapshot = firestoreSnapshot;
      }

      const isAuthoritative = Array.isArray(sqlSubs) ||
        Boolean(snapshot && !snapshot.metadata.fromCache);
      if (!isAuthoritative) {
        allLocal.forEach(s => {
          if (matches(s)) mergedMap.set(s.id || `${s.studentId}_${s.examId}_${s.submittedAt}`, s);
        });
      }

      const remoteSubs: Submission[] = [];
      if (Array.isArray(sqlSubs)) {
        sqlSubs.forEach(sub => {
          if (!sub || (sub.id && (deleted.has(sub.id) || pendingSubmissionDeletes.has(sub.id)))) return;
          if (!matches(sub)) return;
          remoteSubs.push(sub);
          mergedMap.set(sub.id || `${sub.studentId}_${sub.examId}_${sub.submittedAt}`, sub);
        });
      }

      if (snapshot) {
        snapshot.forEach(docSnap => {
          if (deleted.has(docSnap.id) || pendingSubmissionDeletes.has(docSnap.id)) return;
          const sub = { id: docSnap.id, ...docSnap.data() } as Submission;
          remoteSubs.push(sub);
          mergedMap.set(sub.id || `${sub.studentId}_${sub.examId}_${sub.submittedAt}`, sub);
        });
      }

      pendingSubmissionSaves.forEach((ps, id) => {
        if (!deleted.has(id) && !pendingSubmissionDeletes.has(id) && matches(ps)) {
          mergedMap.set(id, ps);
        }
      });

      if (isAuthoritative) {
        const preserved = allLocal.filter(s => !matches(s));
        const pendingMatching = Array.from(pendingSubmissionSaves.values()).filter(
          ps => matches(ps) && !remoteSubs.some(rs => rs.id === ps.id)
        );
        writeLocalSubmissionsList([...pendingMatching, ...Array.from(mergedMap.values()), ...preserved]);
      }
    } catch (error) {
      console.warn('Submissions fetch fallback to local cache:', error);
      allLocal.forEach(s => {
        if (matches(s)) mergedMap.set(s.id || `${s.studentId}_${s.examId}_${s.submittedAt}`, s);
      });
      pendingSubmissionSaves.forEach((ps, id) => {
        if (!deleted.has(id) && !pendingSubmissionDeletes.has(id) && matches(ps)) {
          mergedMap.set(id, ps);
        }
      });
    } finally {
      inFlightSubmissionsFetch.delete(cacheKey);
    }

    const enriched = enrichSubmissionsWithOrdinals(Array.from(mergedMap.values()));
    submissionsFetchCache.set(cacheKey, { list: enriched, fetchedAt: Date.now() });
    return enriched;
  })();

  if (!forceServer) {
    inFlightSubmissionsFetch.set(cacheKey, runFetch);
  }
  return runFetch;
}

export function subscribeStudentSubmissions(
  studentId: string,
  callback: (subs: Submission[]) => void
): () => void {
  let active = true;
  let remoteSubs: Submission[] = [];
  let hasServer = false;
  let hasAny = false;

  const emit = () => {
    if (!active) return;
    const deleted = getTombstoneSet(DELETED_SUBMISSIONS_KEY);
    const allLocal = readLocalSubmissionsList();

    const map = new Map<string, Submission>();
    if (!hasServer) {
      allLocal.filter(s => s.studentId === studentId).forEach(s => {
        map.set(s.id || `${s.studentId}_${s.examId}_${s.submittedAt}`, s);
      });
    }
    if (hasAny) {
      remoteSubs.forEach(s => {
        if (!s.id || (!deleted.has(s.id) && !pendingSubmissionDeletes.has(s.id))) {
          map.set(s.id || `${s.studentId}_${s.examId}_${s.submittedAt}`, s);
        }
      });
    }
    pendingSubmissionSaves.forEach((ps, id) => {
      if (ps.studentId === studentId && !deleted.has(id) && !pendingSubmissionDeletes.has(id)) {
        map.set(id, ps);
      }
    });

    const list = enrichSubmissionsWithOrdinals(Array.from(map.values()));
    if (hasServer) {
      const others = allLocal.filter(s => s.studentId !== studentId);
      writeLocalSubmissionsList([...list, ...others]);
    }
    callback(list);
  };

  const pullSql = async () => {
    if (!active || !getStoredPortalApiToken()) return;
    try {
      const list = await fetchSubmissions(undefined, studentId, false);
      if (active) callback(list);
    } catch {}
  };

  emit();
  if (getStoredPortalApiToken()) {
    void pullSql();
  }

  const releaseSyncState = getStoredPortalApiToken() ? () => {} : retainSyncStateListener();

  const q = query(collection(db, 'submissions'), where('studentId', '==', studentId), limit(300));
  const unsub = !getStoredPortalApiToken()
    ? attachGuardedSnapshot(() =>
        onSnapshot(
          q,
          { includeMetadataChanges: false },
          snapshot => {
            hasAny = true;
            if (!snapshot.metadata.fromCache) hasServer = true;
            const arr: Submission[] = [];
            snapshot.forEach(docSnap => {
              arr.push({ id: docSnap.id, ...docSnap.data() } as Submission);
            });
            remoteSubs = arr;
            emit();
          },
          err => {
            reportFirestoreQuotaIfNeeded(err);
            console.warn('Student submissions snapshot fallback:', err);
          }
        )
      )
    : () => {};

  const onSync = (ev?: Event) => {
    const customEv = ev as CustomEvent<{ fromSse?: boolean }> | undefined;
    if (customEv?.detail?.fromSse && getStoredPortalApiToken()) {
      void pullSql();
      return;
    }
    emit();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('submissionsUpdated', onSync);
    window.addEventListener('prime_cbt_exams_updated', onSync);
    window.addEventListener('prime_cbt_timer_restarted', onSync);
    window.addEventListener('storage', onSync);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.type === 'SUBMISSIONS_UPDATED' || ev.data?.type === 'TIMER_RESTARTED') {
        onSync();
      }
    };
  } catch {}

  return () => {
    active = false;
    releaseSyncState();
    if (unsub) unsub();
    if (typeof window !== 'undefined') {
      window.removeEventListener('submissionsUpdated', onSync);
      window.removeEventListener('prime_cbt_exams_updated', onSync);
      window.removeEventListener('prime_cbt_timer_restarted', onSync);
      window.removeEventListener('storage', onSync);
    }
    if (bc) {
      try { bc.close(); } catch {}
    }
  };
}

export function subscribeSubmissions(callback: (subs: Submission[]) => void): () => void {
  let active = true;
  let remoteSubs: Submission[] = [];
  let hasServer = false;
  let hasAny = false;

  const emit = () => {
    if (!active) return;
    const deleted = getTombstoneSet(DELETED_SUBMISSIONS_KEY);
    const allLocal = readLocalSubmissionsList();

    const map = new Map<string, Submission>();
    if (!hasServer) {
      allLocal.forEach(s => map.set(s.id || `${s.studentId}_${s.examId}_${s.submittedAt}`, s));
    }
    if (hasAny) {
      remoteSubs.forEach(s => {
        if (!s.id || (!deleted.has(s.id) && !pendingSubmissionDeletes.has(s.id))) {
          map.set(s.id || `${s.studentId}_${s.examId}_${s.submittedAt}`, s);
        }
      });
    }
    pendingSubmissionSaves.forEach((ps, id) => {
      if (!deleted.has(id) && !pendingSubmissionDeletes.has(id)) {
        map.set(id, ps);
      }
    });

    const list = enrichSubmissionsWithOrdinals(Array.from(map.values()));
    writeLocalSubmissionsList(list);
    callback(list);
  };

  const pullSql = async () => {
    if (!active || !getStoredPortalApiToken()) return;
    try {
      const list = await fetchSubmissions(undefined, undefined, false);
      if (active) callback(list);
    } catch {}
  };

  emit();
  if (getStoredPortalApiToken()) {
    void pullSql();
  }

  const releaseSyncState = getStoredPortalApiToken() ? () => {} : retainSyncStateListener();

  const unsub = !getStoredPortalApiToken()
    ? attachGuardedSnapshot(() =>
        onSnapshot(
          query(collection(db, 'submissions'), limit(1500)),
          { includeMetadataChanges: false },
          snapshot => {
            hasAny = true;
            if (!snapshot.metadata.fromCache) hasServer = true;
            const arr: Submission[] = [];
            snapshot.forEach(docSnap => {
              arr.push({ id: docSnap.id, ...docSnap.data() } as Submission);
            });
            remoteSubs = arr;
            emit();
          },
          err => {
            reportFirestoreQuotaIfNeeded(err);
            console.warn('Submissions snapshot fallback:', err);
          }
        )
      )
    : () => {};

  const onSync = (ev?: Event) => {
    const customEv = ev as CustomEvent<{ fromSse?: boolean }> | undefined;
    if (customEv?.detail?.fromSse && getStoredPortalApiToken()) {
      void pullSql();
      return;
    }
    emit();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('submissionsUpdated', onSync);
    window.addEventListener('prime_cbt_exams_updated', onSync);
    window.addEventListener('prime_cbt_timer_restarted', onSync);
    window.addEventListener('storage', onSync);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.type === 'SUBMISSIONS_UPDATED' || ev.data?.type === 'TIMER_RESTARTED') {
        onSync();
      }
    };
  } catch {}

  return () => {
    active = false;
    releaseSyncState();
    if (unsub) unsub();
    if (typeof window !== 'undefined') {
      window.removeEventListener('submissionsUpdated', onSync);
      window.removeEventListener('prime_cbt_exams_updated', onSync);
      window.removeEventListener('prime_cbt_timer_restarted', onSync);
      window.removeEventListener('storage', onSync);
    }
    if (bc) {
      try { bc.close(); } catch {}
    }
  };
}

const normalizeClassCode = (val?: string) =>
  (val || '').trim().toLowerCase().replace(/[\s.\-_]/g, '');

const normalizeTermCode = (val?: string) => {
  const clean = (val || '').trim().toLowerCase().replace(/[\s\-_]/g, '');
  if (clean.startsWith('first') || clean === '1st') return '1stterm';
  if (clean.startsWith('second') || clean === '2nd') return '2ndterm';
  if (clean.startsWith('third') || clean === '3rd') return '3rdterm';
  return clean;
};

const normalizeSessionCode = (val?: string) =>
  (val || '').trim().replace(/[^a-zA-Z0-9]/g, '').toLowerCase();

const normalizeCaSubjectKey = (val?: string) =>
  (val || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');

const clampScore = (val: unknown, maxVal = 100): number => {
  const num = Number(val);
  if (!Number.isFinite(num)) return 0;
  return Math.min(maxVal, Math.max(0, Math.round(num * 100) / 100));
};

const clipStr = (val: unknown, maxLen: number, fallback = ''): string => {
  if (typeof val !== 'string') return fallback;
  const trimmed = val.trim();
  return trimmed ? trimmed.slice(0, maxLen) : fallback;
};

const normalizeTermWriteLabel = (val?: string): '1st Term' | '2nd Term' | '3rd Term' => {
  const code = normalizeTermCode(val);
  if (code === '2ndterm') return '2nd Term';
  if (code === '3rdterm') return '3rd Term';
  return '1st Term';
};

const getCaFirstScore = (r?: Partial<StudentAssessmentRecord>): number => {
  if (!r) return 0;
  return typeof r.firstCaScore === 'number' && Number.isFinite(r.firstCaScore)
    ? r.firstCaScore
    : (typeof r.testScore === 'number' && Number.isFinite(r.testScore) ? r.testScore : 0);
};

const getCaSecondScore = (r?: Partial<StudentAssessmentRecord>): number => {
  if (!r) return 0;
  return typeof r.secondCaScore === 'number' && Number.isFinite(r.secondCaScore)
    ? r.secondCaScore
    : (typeof r.projectScore === 'number' && Number.isFinite(r.projectScore) ? r.projectScore : 0);
};

const pickNewerRecord = (
  a: StudentAssessmentRecord | undefined,
  b: StudentAssessmentRecord
): StudentAssessmentRecord => {
  if (!a) return b;
  const aHasScores = hasTeacherEnteredSubjectScores(a);
  const bHasScores = hasTeacherEnteredSubjectScores(b);
  if (aHasScores && !bHasScores && !b.explicitlySaved) return a;
  if (bHasScores && !aHasScores && !a.explicitlySaved) return b;

  const tA = new Date(a.updatedAt || 0).getTime() || 0;
  const tB = new Date(b.updatedAt || 0).getTime() || 0;
  const winner = tB >= tA ? b : a;
  const loser = winner === b ? a : b;

  // Never let a CBT auto-sync (or partial sync without explicit manualScoreEdit) wipe out
  // existing non-zero teacher-entered CA/Assignment/Exam scores back to 0!
  const clearedSet = new Set(winner.clearedComponents || []);
  const winnerTargets = new Set<CbtTargetComponent>();
  if (Array.isArray(winner.examEntries)) {
    winner.examEntries.forEach(e => winnerTargets.add(e.targetCaComponent || 'exam'));
  }

  let assignmentScore = Number(winner.assignmentScore || 0);
  let firstCaScore = getCaFirstScore(winner);
  let secondCaScore = getCaSecondScore(winner);
  let examScore = Number(winner.examScore || 0);
  let rescuedAny = false;

  const shouldProtectUntouched = Boolean(winner.isAutoSynced && !winner.manualScoreEdit);

  if (shouldProtectUntouched) {
    const loserAssignment = Number(loser.assignmentScore || 0);
    if (assignmentScore === 0 && loserAssignment > 0 && !clearedSet.has('assignment')) {
      assignmentScore = loserAssignment;
      rescuedAny = true;
    }

    const loserFirstCa = getCaFirstScore(loser);
    if (firstCaScore === 0 && loserFirstCa > 0 && !clearedSet.has('first_ca') && (!winnerTargets.has('first_ca') || Boolean(loser.manualScoreEdit))) {
      firstCaScore = loserFirstCa;
      rescuedAny = true;
    }

    const loserSecondCa = getCaSecondScore(loser);
    if (secondCaScore === 0 && loserSecondCa > 0 && !clearedSet.has('second_ca') && (!winnerTargets.has('second_ca') || Boolean(loser.manualScoreEdit))) {
      secondCaScore = loserSecondCa;
      rescuedAny = true;
    }

    const loserExam = Number(loser.examScore || 0);
    if (examScore === 0 && loserExam > 0 && !clearedSet.has('exam') && (!winnerTargets.has('exam') || Boolean(loser.manualScoreEdit))) {
      examScore = loserExam;
      rescuedAny = true;
    }
  }

  // Merge distinct CBT sittings so neither side drops earlier sittings
  let mergedEntries = winner.examEntries;
  if (Array.isArray(loser.examEntries) && loser.examEntries.length > 0) {
    const entryMap = new Map<string, CbtExamEntry>();
    loser.examEntries.forEach(e => {
      if (e?.submissionId) entryMap.set(e.submissionId, e);
    });
    (winner.examEntries || []).forEach(e => {
      if (e?.submissionId) entryMap.set(e.submissionId, e);
    });
    if (entryMap.size > (winner.examEntries?.length || 0)) {
      mergedEntries = Array.from(entryMap.values())
        .sort((x, y) => new Date(x.submittedAt || 0).getTime() - new Date(y.submittedAt || 0).getTime())
        .map((item, idx) => ({
          ...item,
          sittingNumber: idx + 1,
          sittingLabel: formatOrdinalExamLabel(idx + 1)
        }));
    }
  }

  if (!rescuedAny && mergedEntries === winner.examEntries) {
    return winner;
  }

  const totalScore = Math.min(100, assignmentScore + firstCaScore + secondCaScore + examScore);
  const gradeInfo = calculateGrade(totalScore);
  const keepWinnerGrade = Boolean(winner.manualGradeEdit && winner.grade);
  const keepLoserGrade = Boolean(!keepWinnerGrade && loser.manualGradeEdit && loser.grade && !winner.manualScoreEdit);

  return {
    ...winner,
    assignmentScore,
    firstCaScore,
    secondCaScore,
    testScore: firstCaScore,
    projectScore: secondCaScore,
    examScore,
    totalScore,
    grade: keepWinnerGrade
      ? winner.grade.trim().toUpperCase()
      : keepLoserGrade
      ? loser.grade.trim().toUpperCase()
      : gradeInfo.grade,
    remark: keepWinnerGrade
      ? (winner.remark || gradeInfo.remark).toUpperCase()
      : keepLoserGrade
      ? (loser.remark || gradeInfo.remark).toUpperCase()
      : gradeInfo.remark.toUpperCase(),
    manualScoreEdit: Boolean(winner.manualScoreEdit || loser.manualScoreEdit),
    manualGradeEdit: keepWinnerGrade || keepLoserGrade,
    teacherComment: winner.teacherComment || loser.teacherComment || '',
    classAverage: typeof winner.classAverage === 'number' ? winner.classAverage : loser.classAverage,
    examEntries: mergedEntries
  };
};

function readLocalSubjectsCatalog(): Subject[] {
  try {
    const raw = localStorage.getItem(SAVED_SUBJECTS_KEY);
    if (raw) {
      const list = JSON.parse(raw) as Subject[];
      if (Array.isArray(list)) return list;
    }
  } catch {}
  return [];
}

function resolveSubjectNameFromLocal(subjectId?: string): string {
  if (!subjectId) return '';
  const match = readLocalSubjectsCatalog().find(s => s && s.id === subjectId);
  return match?.name || '';
}

function resolveSubjectAliases(subjectId?: string, subjectName?: string): {
  resolvedName: string;
  normSubjKey: string;
  aliasSubjectIds: Set<string>;
} {
  const catalog = readLocalSubjectsCatalog();
  const matchedById = subjectId ? catalog.find(s => s && s.id === subjectId) : undefined;
  const resolvedName = (subjectName || matchedById?.name || '').trim();
  const normSubjKey = normalizeCaSubjectKey(resolvedName);
  const aliasSubjectIds = new Set<string>();
  if (subjectId) aliasSubjectIds.add(subjectId);
  if (normSubjKey) {
    catalog.forEach(s => {
      if (s?.id && s?.name && normalizeCaSubjectKey(s.name) === normSubjKey) {
        aliasSubjectIds.add(s.id);
      }
    });
  }
  return { resolvedName, normSubjKey, aliasSubjectIds };
}

function expandClassGradeVariants(classGrade?: string): string[] {
  const clean = (classGrade || '').trim();
  if (!clean) return [];
  const variants = new Set<string>([clean, clean.toUpperCase()]);
  const compact = clean.replace(/[\s.]+/g, '');
  if (compact) {
    variants.add(compact);
    variants.add(compact.toUpperCase());
  }
  const spaced = compact.replace(/^(JSS|SS|JS)([0-9]+[A-Z]?)$/i, '$1 $2');
  if (spaced) {
    variants.add(spaced);
    variants.add(spaced.toUpperCase());
  }
  const dotted = compact.replace(/^(JSS|SS|JS)([0-9]+[A-Z]?)$/i, (_, pfx, num) => `${pfx.split('').join('.')} ${num}`);
  if (dotted) {
    variants.add(dotted);
    variants.add(dotted.toUpperCase());
  }
  return Array.from(variants).filter(Boolean).slice(0, 10);
}

let localCaRecordsMap: Map<string, StudentAssessmentRecord> | null = null;
let caStorageFlushTimer: ReturnType<typeof setTimeout> | null = null;
let durableCaHydrationPromise: Promise<void> | null = null;

function ensureDurableCaHydrated(): Promise<void> {
  if (durableCaHydrationPromise) return durableCaHydrationPromise;
  durableCaHydrationPromise = (async () => {
    try {
      const [idbRecords, idbDirty] = await Promise.all([
        idbGet<StudentAssessmentRecord[]>(SAVED_CA_RECORDS_KEY),
        idbGet<Record<string, StudentAssessmentRecord>>(DIRTY_CA_RECORDS_KEY)
      ]);
      const deleted = getTombstoneSet(DELETED_CA_RECORDS_KEY);
      const memMap = ensureLocalCaRecordsMap();
      let changed = false;

      if (Array.isArray(idbRecords)) {
        idbRecords.forEach(r => {
          if (r && r.id && !deleted.has(r.id) && !pendingCaRecordDeletes.has(r.id)) {
            const merged = pickNewerRecord(memMap.get(r.id), r);
            if (memMap.get(r.id) !== merged) {
              memMap.set(r.id, merged);
              changed = true;
            }
          }
        });
      }

      if (idbDirty && typeof idbDirty === 'object') {
        Object.entries(idbDirty).forEach(([id, rec]) => {
          if (rec && id && !deleted.has(id) && !pendingCaRecordDeletes.has(id)) {
            const nextPending = pickNewerRecord(pendingCaRecordSaves.get(id), rec);
            pendingCaRecordSaves.set(id, nextPending);
            memMap.set(id, pickNewerRecord(memMap.get(id), nextPending));
            changed = true;
          }
        });
      }

      if (changed) {
        flushCaStorageImmediately();
        broadcastEntitySync('caRecordsUpdated', 'CA_RECORDS_UPDATED', { hydratedFromIdb: true });
        if (pendingCaRecordSaves.size > 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
          flushDirtyCaRecords().catch(() => {});
        }
      }
    } catch {}
  })();
  return durableCaHydrationPromise;
}

if (typeof window !== 'undefined') {
  void ensureDurableCaHydrated();
}

function ensureLocalCaRecordsMap(): Map<string, StudentAssessmentRecord> {
  if (localCaRecordsMap) return localCaRecordsMap;
  const deleted = getTombstoneSet(DELETED_CA_RECORDS_KEY);
  const map = new Map<string, StudentAssessmentRecord>();
  try {
    const raw = localStorage.getItem(SAVED_CA_RECORDS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        parsed.forEach((r: StudentAssessmentRecord) => {
          if (r && r.id && !deleted.has(r.id) && !pendingCaRecordDeletes.has(r.id)) {
            map.set(r.id, pickNewerRecord(map.get(r.id), r));
          }
        });
      }
    }
  } catch {}
  localCaRecordsMap = map;
  return map;
}

function pruneLocalCaRecordsMapByIds(ids: string[]) {
  if (!localCaRecordsMap || !ids || ids.length === 0) return;
  ids.forEach(id => localCaRecordsMap!.delete(id));
}

function flushCaStorageImmediately() {
  if (caStorageFlushTimer) {
    clearTimeout(caStorageFlushTimer);
    caStorageFlushTimer = null;
  }
  if (!localCaRecordsMap) return;
  try {
    const deleted = getTombstoneSet(DELETED_CA_RECORDS_KEY);
    pendingCaRecordSaves.forEach((pr, id) => {
      if (pr && !deleted.has(id) && !pendingCaRecordDeletes.has(id)) {
        localCaRecordsMap!.set(id, pickNewerRecord(localCaRecordsMap!.get(id), pr));
      }
    });
    const serializedRecords = Array.from(localCaRecordsMap.values());
    void idbSet(SAVED_CA_RECORDS_KEY, serializedRecords);
    safeLocalStorageSet(SAVED_CA_RECORDS_KEY, JSON.stringify(serializedRecords), 'critical');
  } catch {}
}

function scheduleCaStorageFlush() {
  if (typeof window === 'undefined') {
    flushCaStorageImmediately();
    return;
  }
  if (caStorageFlushTimer) clearTimeout(caStorageFlushTimer);
  caStorageFlushTimer = setTimeout(() => {
    caStorageFlushTimer = null;
    flushCaStorageImmediately();
  }, 400);
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => flushCaStorageImmediately());
  window.addEventListener('beforeunload', () => flushCaStorageImmediately());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      flushCaStorageImmediately();
    } else if (document.visibilityState === 'visible' && navigator.onLine !== false) {
      if (pendingCaRecordSaves.size > 0) flushDirtyCaRecords().catch(() => {});
      if (pendingTermReportSaves.size > 0) flushDirtyTermReports().catch(() => {});
    }
  });
}

function readLocalCaRecords(): StudentAssessmentRecord[] {
  const deleted = getTombstoneSet(DELETED_CA_RECORDS_KEY);
  const map = ensureLocalCaRecordsMap();
  const result: StudentAssessmentRecord[] = [];
  map.forEach((r, id) => {
    if (!deleted.has(id) && !pendingCaRecordDeletes.has(id)) {
      result.push(r);
    }
  });
  return result;
}

function writeLocalCaRecordsMerged(incoming: StudentAssessmentRecord[]) {
  const deleted = getTombstoneSet(DELETED_CA_RECORDS_KEY);
  const map = new Map<string, StudentAssessmentRecord>();
  // Always seed from existing cached records first so partial/filtered callers never wipe unrelated classes, terms, or subjects
  ensureLocalCaRecordsMap().forEach((existingRec, id) => {
    if (existingRec && id && !deleted.has(id) && !pendingCaRecordDeletes.has(id)) {
      map.set(id, existingRec);
    }
  });
  incoming.forEach(r => {
    if (r && r.id && !deleted.has(r.id) && !pendingCaRecordDeletes.has(r.id)) {
      map.set(r.id, pickNewerRecord(map.get(r.id), r));
    }
  });
  // Always preserve every dirty record in localStorage & IndexedDB so server snapshots never erase unsynced scores
  pendingCaRecordSaves.forEach((pr, id) => {
    if (pr && !deleted.has(id) && !pendingCaRecordDeletes.has(id)) {
      map.set(id, pickNewerRecord(map.get(id), pr));
    }
  });
  localCaRecordsMap = map;
  flushCaStorageImmediately();
}

function normalizeCleanCaRecord(record: StudentAssessmentRecord): StudentAssessmentRecord {
  const safeStudentId = clipStr(record.studentId || record.admissionNumber, 128, 'unknown_student');
  const safeSubjectId = clipStr(record.subjectId || record.subjectName, 100, 'sub_general');
  const safeClassGrade = clipStr(record.classGrade, 50, 'General');
  const safeSession = clipStr(record.academicSession, 30, '2025/2026');
  const safeTerm = normalizeTermWriteLabel(record.term);

  const canonicalId = clipStr(
    (record.id || '').replace(/[^a-zA-Z0-9_-]/g, '_'),
    180,
    buildCanonicalCaRecordId(safeStudentId, safeSubjectId, safeSession, safeTerm).slice(0, 180)
  );

  const firstCa = clampScore(
    typeof record.firstCaScore === 'number' ? record.firstCaScore : record.testScore,
    100
  );
  const secondCa = clampScore(
    typeof record.secondCaScore === 'number' ? record.secondCaScore : record.projectScore,
    100
  );
  const assignmentScore = clampScore(record.assignmentScore, 100);
  const examScore = clampScore(record.examScore, 100);
  const rawTotal =
    typeof record.totalScore === 'number' && Number.isFinite(record.totalScore)
      ? record.totalScore
      : assignmentScore + firstCa + secondCa + examScore;
  const totalScore = clampScore(rawTotal, 100);

  const normalizedBase: StudentAssessmentRecord = {
    ...record,
    id: canonicalId,
    studentId: safeStudentId,
    studentName: clipStr(record.studentName, 140, 'Student'),
    admissionNumber: clipStr(record.admissionNumber, 60, ''),
    classGrade: safeClassGrade,
    subjectId: safeSubjectId,
    subjectName: clipStr(record.subjectName || resolveSubjectNameFromLocal(safeSubjectId), 100, 'SUBJECT'),
    academicSession: safeSession,
    term: safeTerm,
    assignmentScore,
    firstCaScore: firstCa,
    secondCaScore: secondCa,
    testScore: firstCa,
    projectScore: secondCa,
    examScore,
    totalScore,
    grade: clipStr(record.grade, 10, ''),
    remark: clipStr(record.remark, 60, ''),
    teacherSignature: clipStr(record.teacherSignature, 120, 'Signed'),
    teacherComment: clipStr(record.teacherComment, 500, ''),
    cbtSubmissionId: record.cbtSubmissionId ? clipStr(record.cbtSubmissionId, 128) : undefined,
    examEntries: Array.isArray(record.examEntries) ? record.examEntries.slice(0, 100) : undefined,
    updatedAt: clipStr(record.updatedAt, 60, new Date().toISOString())
  };

  return sanitizeFirestoreData<StudentAssessmentRecord>({
    ...normalizedBase,
    explicitlySaved: Boolean(record.explicitlySaved || hasTeacherEnteredSubjectScores(normalizedBase))
  });
}

function stageCaRecordsIntoOutbox(cleanRecords: StudentAssessmentRecord[]) {
  if (cleanRecords.length === 0) return;
  invalidateCaQueryCache();
  const ids = cleanRecords.map(r => r.id);
  ids.forEach(id => {
    pendingCaRecordDeletes.delete(id);
    removeTombstone(DELETED_CA_RECORDS_KEY, id);
  });

  // Synchronously persist only the small dirty outbox so immediate refreshes never lose edits
  const dirtyStorage = readDirtyCaRecordsStorage();
  const memMap = ensureLocalCaRecordsMap();
  cleanRecords.forEach(rec => {
    pendingCaRecordSaves.set(rec.id, rec);
    dirtyStorage[rec.id] = rec;
    memMap.set(rec.id, pickNewerRecord(memMap.get(rec.id), rec));
  });
  writeDirtyCaRecordsStorage(dirtyStorage);

  // Flush full SAVED_CA_RECORDS_KEY safely without risking immediate-refresh loss
  scheduleCaStorageFlush();
}

function clearConfirmedDirtyCaRecords(committedRecords: StudentAssessmentRecord[]) {
  if (committedRecords.length === 0) return;
  const dirtyStorage = readDirtyCaRecordsStorage();
  let changed = false;

  committedRecords.forEach(rec => {
    const curr = pendingCaRecordSaves.get(rec.id);
    if (curr && curr.updatedAt === rec.updatedAt) {
      pendingCaRecordSaves.delete(rec.id);
    }
    if (dirtyStorage[rec.id] && dirtyStorage[rec.id].updatedAt === rec.updatedAt) {
      delete dirtyStorage[rec.id];
      changed = true;
    }
  });

  if (changed) {
    writeDirtyCaRecordsStorage(dirtyStorage);
  }
}

/**
 * Synchronously persists edited CA rows to localStorage & the durable dirty-outbox
 * so an immediate page refresh or browser close never loses typed scores.
 */
export function stageCaRecordsLocalDraft(records: StudentAssessmentRecord[]): void {
  if (!records || records.length === 0) return;
  const cleanRecords = records.map(r =>
    normalizeCleanCaRecord({
      ...r,
      updatedAt: r.updatedAt || new Date().toISOString()
    })
  );
  stageCaRecordsIntoOutbox(cleanRecords);
  broadcastEntitySync('caRecordsUpdated', 'CA_RECORDS_UPDATED', {
    stagedCount: cleanRecords.length
  });
}

export function getDirtyCaRecordsCount(): number {
  return pendingCaRecordSaves.size;
}

function deduplicateCaRecordsByEntity(records: StudentAssessmentRecord[]): StudentAssessmentRecord[] {
  const byLogicalKey = new Map<string, StudentAssessmentRecord>();
  records.forEach(rec => {
    if (!rec) return;
    const stuKey = (rec.studentId || rec.admissionNumber || rec.id || '').trim().toUpperCase();
    const subjKey = normalizeCaSubjectKey(rec.subjectName || resolveSubjectNameFromLocal(rec.subjectId) || rec.subjectId);
    const sessKey = normalizeSessionCode(rec.academicSession);
    const termKey = normalizeTermCode(rec.term);
    const logicalKey = stuKey && subjKey ? `${stuKey}::${subjKey}::${sessKey}::${termKey}` : rec.id;
    const prev = byLogicalKey.get(logicalKey);
    if (!prev) {
      byLogicalKey.set(logicalKey, rec);
      return;
    }
    byLogicalKey.set(logicalKey, pickNewerRecord(prev, rec));
  });
  return Array.from(byLogicalKey.values());
}

function isRetryableNetworkError(error: unknown): boolean {
  if (isQuotaExceededError(error)) return true;
  const msg = (error instanceof Error ? error.message : String(error)).toLowerCase();
  return (
    msg.includes('offline') ||
    msg.includes('unavailable') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('could not reach') ||
    msg.includes('deadline-exceeded') ||
    msg.includes('timed out')
  );
}

let caLegacyRuleSchemaOnly = false;

function isPermissionDeniedError(error: unknown): boolean {
  const code = ((error as { code?: string })?.code || '').toLowerCase();
  const msg = (error instanceof Error ? error.message : String(error || '')).toLowerCase();
  return (
    code === 'permission-denied' ||
    msg.includes('permission-denied') ||
    msg.includes('missing or insufficient permissions')
  );
}

function hasExtendedCaRuleFields(rec: StudentAssessmentRecord): boolean {
  return (
    rec.manualScoreEdit !== undefined ||
    rec.manualGradeEdit !== undefined ||
    rec.clearedComponents !== undefined
  );
}

function toFirestoreCaRecordPayload(
  rec: StudentAssessmentRecord,
  legacyOnly: boolean
): StudentAssessmentRecord {
  if (!legacyOnly) return rec;
  const {
    manualScoreEdit,
    manualGradeEdit: _manualGradeEdit,
    clearedComponents: _clearedComponents,
    ...compat
  } = rec;
  if (manualScoreEdit) {
    compat.isAutoSynced = false;
  }
  return compat as StudentAssessmentRecord;
}

async function commitCaRecordsBatchToFirestore(
  cleanRecords: StudentAssessmentRecord[],
  timeoutMs = 12000
): Promise<boolean> {
  if (cleanRecords.length === 0) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }

  const savedSql = await saveCaRecordsToCloudSql(cleanRecords, getFirebaseIdToken).catch(() => null);
  if (savedSql && savedSql.length > 0) {
    const localMap = ensureLocalCaRecordsMap();
    savedSql.forEach(sRec => {
      if (sRec?.id) {
        localMap.set(sRec.id, pickNewerRecord(localMap.get(sRec.id), sRec));
      }
    });
    flushCaStorageImmediately();
  }

  const confirmedRecords: StudentAssessmentRecord[] = [];
  let hadFailure = false;

  const commitFirestoreWork = async (): Promise<boolean> => {
    if (isFirestoreQuotaExhausted()) {
      recordFirestoreWriteFailure(new Error('resource-exhausted: Free daily quota reached'), 'caRecords');
      return false;
    }
    const CHUNK_SIZE = 350;
    for (let i = 0; i < cleanRecords.length; i += CHUNK_SIZE) {
      const chunk = cleanRecords.slice(i, i + CHUNK_SIZE);
      const writeChunk = async (legacyOnly: boolean) => {
        const batch = writeBatch(db);
        chunk.forEach(rec => {
          batch.set(
            doc(db, 'caRecords', rec.id),
            toFirestoreCaRecordPayload(rec, legacyOnly),
            { merge: true }
          );
        });
        await batch.commit();
      };

      try {
        await writeChunk(caLegacyRuleSchemaOnly);
        confirmedRecords.push(...chunk);
      } catch (chunkErr) {
        if (isRetryableNetworkError(chunkErr)) {
          throw chunkErr;
        }
        if (
          !caLegacyRuleSchemaOnly &&
          isPermissionDeniedError(chunkErr) &&
          chunk.some(hasExtendedCaRuleFields)
        ) {
          try {
            await writeChunk(true);
            caLegacyRuleSchemaOnly = true;
            confirmedRecords.push(...chunk);
            continue;
          } catch (compatErr) {
            if (isRetryableNetworkError(compatErr)) {
              throw compatErr;
            }
          }
        }
        // Fallback: isolate per-record writes so one invalid doc never aborts the entire sheet
        for (const rec of chunk) {
          try {
            await setDoc(
              doc(db, 'caRecords', rec.id),
              toFirestoreCaRecordPayload(rec, caLegacyRuleSchemaOnly),
              { merge: true }
            );
            confirmedRecords.push(rec);
          } catch (docErr) {
            if (isRetryableNetworkError(docErr)) {
              throw docErr;
            }
            if (
              !caLegacyRuleSchemaOnly &&
              isPermissionDeniedError(docErr) &&
              hasExtendedCaRuleFields(rec)
            ) {
              try {
                await setDoc(
                  doc(db, 'caRecords', rec.id),
                  toFirestoreCaRecordPayload(rec, true),
                  { merge: true }
                );
                caLegacyRuleSchemaOnly = true;
                confirmedRecords.push(rec);
                continue;
              } catch (compatDocErr) {
                if (isRetryableNetworkError(compatDocErr)) {
                  throw compatDocErr;
                }
                hadFailure = true;
                recordFirestoreWriteFailure(compatDocErr, `caRecords/${rec.id}`);
                console.warn(`CA record write skipped for ${rec.id}:`, compatDocErr);
                continue;
              }
            }
            hadFailure = true;
            recordFirestoreWriteFailure(docErr, `caRecords/${rec.id}`);
            console.warn(`CA record write skipped for ${rec.id}:`, docErr);
          }
        }
      }
    }
    if (confirmedRecords.length > 0) {
      await clearCloudDeletionsBatch(
        'deletedCaRecordIds',
        confirmedRecords.map(r => r.id)
      ).catch(() => {});
    }
    if (!hadFailure && confirmedRecords.length === cleanRecords.length) {
      clearLastFirestoreWriteFailure();
      return true;
    }
    return false;
  };

  const sqlOk = Boolean(savedSql && savedSql.length === cleanRecords.length);
  if (sqlOk) {
    clearConfirmedDirtyCaRecords(cleanRecords);
    clearLastFirestoreWriteFailure();
    invalidateCaQueryCache();
    runFirestoreMirrorBackground(() => commitFirestoreWork(), OperationType.WRITE, 'caRecords');
    return true;
  }

  let fsOk = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    let timedOut = false;
    fsOk = await Promise.race([
      commitFirestoreWork(),
      new Promise<never>((_, reject) =>
        setTimeout(() => {
          timedOut = true;
          reject(new Error('Firestore commit timed out'));
        }, timeoutMs)
      )
    ]).catch(error => {
      reportFirestoreQuotaIfNeeded(error);
      recordFirestoreWriteFailure(error, 'caRecords');
      if (timedOut || isRetryableNetworkError(error)) {
        console.warn('CA records queued in durable outbox awaiting cloud sync:', error);
        return false;
      }
      console.error('Firestore CA batch commit failed:', error);
      return false;
    });
  }

  if (confirmedRecords.length > 0) {
    clearConfirmedDirtyCaRecords(confirmedRecords);
  }
  if (!fsOk) {
    const sqlErr = getLastCloudSqlError();
    if (sqlErr?.message) {
      recordFirestoreWriteFailure(new Error(sqlErr.message), 'caRecords');
    }
  }
  assertSqlPrimaryWriteSuccess(sqlOk, fsOk, 'Saving continuous assessment records');
  return fsOk;
}

let activeCaFlushPromise: Promise<{ flushed: number; remaining: number; syncedToCloud: boolean }> | null = null;

export async function flushDirtyCaRecords(): Promise<{
  flushed: number;
  remaining: number;
  syncedToCloud: boolean;
}> {
  if (pendingCaRecordSaves.size === 0) {
    return { flushed: 0, remaining: 0, syncedToCloud: true };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { flushed: 0, remaining: pendingCaRecordSaves.size, syncedToCloud: false };
  }
  if (activeCaFlushPromise) {
    return activeCaFlushPromise;
  }

  activeCaFlushPromise = (async () => {
    const snapshotList = Array.from(pendingCaRecordSaves.values());
    if (snapshotList.length === 0) {
      return { flushed: 0, remaining: 0, syncedToCloud: true };
    }
    try {
      const synced = await commitCaRecordsBatchToFirestore(snapshotList, 20000);
      return {
        flushed: synced ? snapshotList.length : 0,
        remaining: pendingCaRecordSaves.size,
        syncedToCloud: synced
      };
    } finally {
      activeCaFlushPromise = null;
    }
  })();

  return activeCaFlushPromise;
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (pendingCaRecordSaves.size > 0) {
      flushDirtyCaRecords()
        .then(res => {
          if (res.flushed > 0) {
            broadcastEntitySync('caRecordsUpdated', 'CA_RECORDS_UPDATED', { flushed: res.flushed });
          }
        })
        .catch(() => {});
    }
    if (pendingTermReportSaves.size > 0) {
      flushDirtyTermReports()
        .then(res => {
          if (res.flushed > 0) {
            broadcastEntitySync('termReportsUpdated', 'TERM_REPORT_UPDATED', { flushed: res.flushed });
          }
        })
        .catch(() => {});
    }
  });
}

const PLACEHOLDER_ADMISSION_NUMBERS = new Set([
  '',
  'ADM/000',
  'N/A',
  'NA',
  'NONE',
  '000',
  'NULL',
  '-',
  'UNKNOWN'
]);

export function doesCaRecordBelongToStudent(
  rec: Partial<StudentAssessmentRecord>,
  studentId?: string,
  admissionNumber?: string,
  knownActiveStudentIds?: Set<string>
): boolean {
  const cleanTargetId = (studentId || '').trim();
  const recStudentId = (rec.studentId || '').trim();
  if (cleanTargetId && recStudentId === cleanTargetId) {
    return true;
  }

  const normTargetAdm = (admissionNumber || '').replace(/\s+/g, '').toUpperCase();
  const recAdm = (rec.admissionNumber || '').replace(/\s+/g, '').toUpperCase();
  if (!normTargetAdm || PLACEHOLDER_ADMISSION_NUMBERS.has(normTargetAdm) || !recAdm || recAdm !== normTargetAdm) {
    return false;
  }

  if (!recStudentId) {
    return true;
  }

  // Only reject by admissionNumber if rec.studentId clearly belongs to a DIFFERENT active student in the school roster
  const knownIds =
    knownActiveStudentIds ||
    new Set(
      readLocalStudentsList()
        .map(s => (s.id || '').trim())
        .filter(Boolean)
    );

  if (knownIds.has(recStudentId) && recStudentId !== cleanTargetId) {
    return false;
  }
  return true;
}

// Executes one or more single-field Firestore queries in parallel (zero composite indexes required)
async function executeSingleFieldCaQueries(
  queries: Array<Query<DocumentData>>,
  forceServer = false
): Promise<{ docs: Array<{ id: string; data: StudentAssessmentRecord }>; isAuthoritative: boolean; hadError: boolean }> {
  const settled = await Promise.allSettled(
    queries.map(q => (forceServer ? getDocsServerWithFallback(q, 4500) : getDocs(q)))
  );
  const docMap = new Map<string, { id: string; data: StudentAssessmentRecord }>();
  let isAuthoritative = false;
  let hadError = false;
  settled.forEach(res => {
    if (res.status !== 'fulfilled') {
      hadError = true;
      reportFirestoreQuotaIfNeeded(res.reason);
      return;
    }
    const snap = res.value;
    if (!snap.metadata.fromCache) isAuthoritative = true;
    snap.forEach(docSnap => {
      docMap.set(docSnap.id, {
        id: docSnap.id,
        data: docSnap.data() as StudentAssessmentRecord
      });
    });
  });
  return { docs: Array.from(docMap.values()), isAuthoritative, hadError };
}

function buildCaClassQuery(classGrade?: string): Query<DocumentData> {
  const colRef = collection(db, 'caRecords');
  const variants = expandClassGradeVariants(classGrade);
  if (variants.length === 1) {
    return query(colRef, where('classGrade', '==', variants[0]), limit(2500));
  }
  if (variants.length > 1) {
    return query(colRef, where('classGrade', 'in', variants), limit(2500));
  }
  return query(colRef, limit(2500));
}

function buildCaFilterContext(
  subjectId?: string,
  classGrade?: string,
  academicSession?: string,
  term?: string,
  subjectName?: string,
  studentId?: string
) {
  const deleted = getTombstoneSet(DELETED_CA_RECORDS_KEY);
  const normClass = normalizeClassCode(classGrade);
  const normTerm = normalizeTermCode(term);
  const normSession = normalizeSessionCode(academicSession);
  const { resolvedName, normSubjKey, aliasSubjectIds } = resolveSubjectAliases(subjectId, subjectName);

  const matchesFilters = (r: StudentAssessmentRecord) => {
    if (r.id && (deleted.has(r.id) || pendingCaRecordDeletes.has(r.id))) return false;
    if (studentId && !doesCaRecordBelongToStudent(r, studentId, r.admissionNumber)) return false;

    if (subjectId || normSubjKey) {
      const rSubjKey = normalizeCaSubjectKey(r.subjectName);
      const nameMatches = Boolean(normSubjKey && rSubjKey && rSubjKey === normSubjKey);
      const isSpecificSubjectId = Boolean(subjectId && !subjectId.startsWith('sub_general'));
      const idMatches = Boolean(
        isSpecificSubjectId &&
          (r.subjectId === subjectId || aliasSubjectIds.has(r.subjectId))
      );
      if (!nameMatches && !idMatches) return false;
    }

    if (normClass && normalizeClassCode(r.classGrade) !== normClass) return false;
    if (normSession && normalizeSessionCode(r.academicSession) !== normSession) return false;
    if (normTerm && normalizeTermCode(r.term) !== normTerm) return false;
    return true;
  };

  const buildQueries = () => {
    const colRef = collection(db, 'caRecords');
    const queries: Array<Query<DocumentData>> = [];

    if (studentId) {
      queries.push(query(colRef, where('studentId', '==', studentId), limit(150)));
    } else if (classGrade) {
      // Single bounded 'in' query retrieves all classGrade spelling/spacing variants with 1 listener instead of 6
      queries.push(buildCaClassQuery(classGrade));
    } else if (subjectId || resolvedName) {
      const idList = Array.from(aliasSubjectIds).slice(0, 10);
      if (idList.length === 1) {
        queries.push(query(colRef, where('subjectId', '==', idList[0]), limit(1500)));
      } else if (idList.length > 1) {
        queries.push(query(colRef, where('subjectId', 'in', idList), limit(1500)));
      }
      if (resolvedName) {
        const variants = Array.from(
          new Set([
            resolvedName,
            resolvedName.trim(),
            resolvedName.trim().toUpperCase()
          ])
        )
          .filter(Boolean)
          .slice(0, 10);
        if (variants.length === 1) {
          queries.push(query(colRef, where('subjectName', '==', variants[0]), limit(1500)));
        } else if (variants.length > 1) {
          queries.push(query(colRef, where('subjectName', 'in', variants), limit(1500)));
        }
      }
    } else if (academicSession) {
      queries.push(query(colRef, where('academicSession', '==', academicSession), limit(1500)));
    } else {
      queries.push(query(colRef, limit(1500)));
    }

    return queries;
  };

  return { deleted, resolvedName, matchesFilters, buildQueries };
}

// =========================================================================
// Shared Pooled CA Real-Time Streams (eliminates listener teardown/re-read churn)
// =========================================================================
interface SharedCaStreamEntry {
  remoteDocs: StudentAssessmentRecord[];
  hasRemoteData: boolean;
  hasServerSnapshot: boolean;
  hasListenerError: boolean;
  lastSyncedAt: number;
  subscribers: Set<() => void>;
  unsubscribes: Array<() => void>;
  lingerTimer: ReturnType<typeof setTimeout> | null;
  refreshSql?: () => void;
}

const CA_STREAM_LINGER_MS = 30_000;
const sharedClassCaStreams = new Map<string, SharedCaStreamEntry>();
const sharedStudentCaStreams = new Map<string, SharedCaStreamEntry>();

function retainSharedClassCaStream(classGrade: string, onNotify: () => void): { entry: SharedCaStreamEntry; release: () => void } {
  const key = normalizeClassCode(classGrade) || '__ALL__';
  let entry = sharedClassCaStreams.get(key);

  if (!entry) {
    entry = {
      remoteDocs: [],
      hasRemoteData: false,
      hasServerSnapshot: false,
      hasListenerError: false,
      lastSyncedAt: 0,
      subscribers: new Set(),
      unsubscribes: [],
      lingerTimer: null
    };
    sharedClassCaStreams.set(key, entry);

    const activeEntry = entry;
    let sqlDocs: StudentAssessmentRecord[] = [];
    let fsDocs: StudentAssessmentRecord[] = [];

    const rebuildClassDocs = () => {
      const byId = new Map<string, StudentAssessmentRecord>();
      sqlDocs.forEach(r => {
        if (r?.id) byId.set(r.id, pickNewerRecord(byId.get(r.id), r));
      });
      fsDocs.forEach(r => {
        if (r?.id) byId.set(r.id, pickNewerRecord(byId.get(r.id), r));
      });
      activeEntry.remoteDocs = Array.from(byId.values());
      activeEntry.hasRemoteData = true;
      activeEntry.lastSyncedAt = Date.now();
      activeEntry.subscribers.forEach(fn => {
        try {
          fn();
        } catch {}
      });
    };

    const pullFromCloudSql = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      fetchCaRecordsFromCloudSql({ classGrade: classGrade || undefined }, getFirebaseIdToken)
        .then(records => {
          if (!records) return;
          sqlDocs = records;
          activeEntry.hasServerSnapshot = true;
          activeEntry.hasListenerError = false;
          rebuildClassDocs();
        })
        .catch(() => {});
    };
    activeEntry.refreshSql = pullFromCloudSql;

    pullFromCloudSql();
    if (typeof window !== 'undefined') {
      const handleRefresh = () => pullFromCloudSql();
      const handleVis = () => {
        if (document.visibilityState === 'visible') pullFromCloudSql();
      };
      window.addEventListener('caRecordsUpdated', handleRefresh);
      window.addEventListener('online', handleRefresh);
      document.addEventListener('visibilitychange', handleVis);
      activeEntry.unsubscribes.push(() => {
        window.removeEventListener('caRecordsUpdated', handleRefresh);
        window.removeEventListener('online', handleRefresh);
        document.removeEventListener('visibilitychange', handleVis);
      });
    }

    if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
      try {
        const q = classGrade ? buildCaClassQuery(classGrade) : query(collection(db, 'caRecords'), limit(1500));
        const unsub = attachGuardedSnapshot(() =>
          onSnapshot(
            q,
            { includeMetadataChanges: false },
            snapshot => {
              const list: StudentAssessmentRecord[] = [];
              snapshot.forEach(docSnap => {
                list.push({ ...(docSnap.data() as StudentAssessmentRecord), id: docSnap.id });
              });
              fsDocs = list;
              activeEntry.hasListenerError = false;
              if (!snapshot.metadata.fromCache) {
                activeEntry.hasServerSnapshot = true;
              }
              rebuildClassDocs();
            },
            err => {
              if (!activeEntry.hasServerSnapshot) {
                activeEntry.hasListenerError = true;
              }
              reportFirestoreQuotaIfNeeded(err);
              console.warn('Shared class broadsheet listener notice:', err);
              activeEntry.subscribers.forEach(fn => {
                try {
                  fn();
                } catch {}
              });
            }
          )
        );
        activeEntry.unsubscribes.push(unsub);
      } catch (err) {
        if (!activeEntry.hasServerSnapshot) {
          activeEntry.hasListenerError = true;
        }
        console.warn('Unable to attach shared class broadsheet listener:', err);
      }
    }
  } else if (Date.now() - entry.lastSyncedAt > 120_000) {
    entry.refreshSql?.();
  }

  if (entry.lingerTimer) {
    clearTimeout(entry.lingerTimer);
    entry.lingerTimer = null;
  }
  entry.subscribers.add(onNotify);

  const release = () => {
    entry!.subscribers.delete(onNotify);
    if (entry!.subscribers.size === 0 && !entry!.lingerTimer) {
      entry!.lingerTimer = setTimeout(() => {
        if (entry!.subscribers.size === 0) {
          entry!.unsubscribes.forEach(u => {
            try {
              u();
            } catch {}
          });
          sharedClassCaStreams.delete(key);
        }
      }, CA_STREAM_LINGER_MS);
    }
  };

  return { entry, release };
}

function retainSharedStudentCaStream(
  studentId: string,
  admissionNumber: string,
  onNotify: () => void
): { entry: SharedCaStreamEntry; release: () => void } {
  const cleanId = (studentId || '').trim();
  const cleanAdm = (admissionNumber || '').trim();
  const normAdm = cleanAdm.toUpperCase();
  const streamKey = `${cleanId}::${normAdm}`;

  let entry = sharedStudentCaStreams.get(streamKey);
  if (!entry) {
    entry = {
      remoteDocs: [],
      hasRemoteData: false,
      hasServerSnapshot: false,
      hasListenerError: false,
      lastSyncedAt: 0,
      subscribers: new Set(),
      unsubscribes: [],
      lingerTimer: null
    };
    sharedStudentCaStreams.set(streamKey, entry);

    const activeEntry = entry;
    let sqlDocs: StudentAssessmentRecord[] = [];
    const slotDocs = new Map<number, StudentAssessmentRecord[]>();
    const serverFlags = new Map<number, boolean>();

    const rebuildRemoteDocs = () => {
      const byId = new Map<string, StudentAssessmentRecord>();
      sqlDocs.forEach(r => {
        if (r?.id) byId.set(r.id, pickNewerRecord(byId.get(r.id), r));
      });
      slotDocs.forEach(list => {
        list.forEach(r => byId.set(r.id, pickNewerRecord(byId.get(r.id), r)));
      });
      activeEntry.remoteDocs = Array.from(byId.values());
      activeEntry.hasRemoteData = true;
      activeEntry.lastSyncedAt = Date.now();
      activeEntry.subscribers.forEach(fn => {
        try {
          fn();
        } catch {}
      });
    };

    const pullFromCloudSql = () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      fetchCaRecordsFromCloudSql(
        {
          studentId: cleanId || undefined,
          admissionNumber: cleanAdm && !PLACEHOLDER_ADMISSION_NUMBERS.has(normAdm) ? cleanAdm : undefined
        },
        getFirebaseIdToken
      )
        .then(records => {
          if (!records) return;
          sqlDocs = records;
          activeEntry.hasServerSnapshot = true;
          activeEntry.hasListenerError = false;
          rebuildRemoteDocs();
        })
        .catch(() => {});
    };
    activeEntry.refreshSql = pullFromCloudSql;

    pullFromCloudSql();
    if (typeof window !== 'undefined') {
      const handleRefresh = () => pullFromCloudSql();
      const handleVis = () => {
        if (document.visibilityState === 'visible') pullFromCloudSql();
      };
      window.addEventListener('caRecordsUpdated', handleRefresh);
      window.addEventListener('online', handleRefresh);
      document.addEventListener('visibilitychange', handleVis);
      activeEntry.unsubscribes.push(() => {
        window.removeEventListener('caRecordsUpdated', handleRefresh);
        window.removeEventListener('online', handleRefresh);
        document.removeEventListener('visibilitychange', handleVis);
      });
    }

    if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
      try {
        const colRef = collection(db, 'caRecords');
        const queries: Array<Query<DocumentData>> = [];
        if (cleanId) {
          queries.push(query(colRef, where('studentId', '==', cleanId), limit(150)));
        }
        if (cleanAdm && !PLACEHOLDER_ADMISSION_NUMBERS.has(normAdm)) {
          const admVariants = Array.from(new Set([cleanAdm, normAdm])).filter(Boolean);
          if (admVariants.length === 1) {
            queries.push(query(colRef, where('admissionNumber', '==', admVariants[0]), limit(150)));
          } else if (admVariants.length > 1) {
            queries.push(query(colRef, where('admissionNumber', 'in', admVariants), limit(150)));
          }
        }
        if (queries.length === 0) {
          queries.push(query(colRef, limit(150)));
        }

        queries.forEach((q, slotIdx) => {
          serverFlags.set(slotIdx, false);
          const unsub = attachGuardedSnapshot(() =>
            onSnapshot(
              q,
              { includeMetadataChanges: false },
              snapshot => {
                serverFlags.set(slotIdx, !snapshot.metadata.fromCache);
                activeEntry.hasServerSnapshot =
                  sqlDocs.length > 0 ||
                  (!activeEntry.hasListenerError && Array.from(serverFlags.values()).every(Boolean));
                const list: StudentAssessmentRecord[] = [];
                snapshot.forEach(docSnap => {
                  list.push({ ...(docSnap.data() as StudentAssessmentRecord), id: docSnap.id });
                });
                slotDocs.set(slotIdx, list);
                rebuildRemoteDocs();
              },
              err => {
                if (sqlDocs.length === 0) {
                  activeEntry.hasListenerError = true;
                  activeEntry.hasServerSnapshot = false;
                }
                reportFirestoreQuotaIfNeeded(err);
                console.warn('Student CA live listener fallback:', err);
                activeEntry.subscribers.forEach(fn => {
                  try {
                    fn();
                  } catch {}
                });
              }
            )
          );
          activeEntry.unsubscribes.push(unsub);
        });
      } catch (err) {
        if (sqlDocs.length === 0) {
          activeEntry.hasListenerError = true;
        }
        console.warn('Unable to attach shared student CA listener:', err);
      }
    }
  } else if (Date.now() - entry.lastSyncedAt > 120_000) {
    entry.refreshSql?.();
  }

  if (entry.lingerTimer) {
    clearTimeout(entry.lingerTimer);
    entry.lingerTimer = null;
  }
  entry.subscribers.add(onNotify);

  const release = () => {
    entry!.subscribers.delete(onNotify);
    if (entry!.subscribers.size === 0 && !entry!.lingerTimer) {
      entry!.lingerTimer = setTimeout(() => {
        if (entry!.subscribers.size === 0) {
          entry!.unsubscribes.forEach(u => {
            try {
              u();
            } catch {}
          });
          sharedStudentCaStreams.delete(streamKey);
        }
      }, CA_STREAM_LINGER_MS);
    }
  };

  return { entry, release };
}

const caRecordsQueryCache = new Map<string, { list: StudentAssessmentRecord[]; fetchedAt: number }>();
const inFlightCaQueries = new Map<string, Promise<StudentAssessmentRecord[]>>();
const CA_QUERY_CACHE_TTL_MS = 60_000;

function invalidateCaQueryCache() {
  caRecordsQueryCache.clear();
  inFlightCaQueries.clear();
}

// Continuous Assessment / Master Gradebook Records
export async function fetchAssessmentRecords(
  subjectId?: string,
  classGrade?: string,
  academicSession?: string,
  term?: string,
  subjectName?: string,
  studentId?: string,
  forceServer = false
): Promise<StudentAssessmentRecord[]> {
  await ensureDurableCaHydrated();
  const flushTask =
    pendingCaRecordSaves.size > 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)
      ? flushDirtyCaRecords().catch(() => null)
      : Promise.resolve(null);

  const { deleted, matchesFilters, buildQueries } = buildCaFilterContext(
    subjectId,
    classGrade,
    academicSession,
    term,
    subjectName,
    studentId
  );
  const mergedMap: Record<string, StudentAssessmentRecord> = {};
  const allLocal = readLocalCaRecords();

  // Seed with local records first; newer remote records or deleted tombstones reconcile cleanly below
  allLocal.forEach(r => {
    if (matchesFilters(r)) {
      mergedMap[r.id] = pickNewerRecord(mergedMap[r.id], r);
    }
  });

  // Reuse warm shared class CA stream in memory if recently synced & not forceServer
  const normClassKey = classGrade ? normalizeClassCode(classGrade) : '';
  const warmClassStream = normClassKey ? sharedClassCaStreams.get(normClassKey) : undefined;
  if (
    !forceServer &&
    warmClassStream &&
    warmClassStream.hasRemoteData &&
    warmClassStream.hasServerSnapshot &&
    !warmClassStream.hasListenerError &&
    Date.now() - warmClassStream.lastSyncedAt < 120_000
  ) {
    warmClassStream.remoteDocs.forEach(rec => {
      if (!deleted.has(rec.id) && !pendingCaRecordDeletes.has(rec.id) && matchesFilters(rec)) {
        mergedMap[rec.id] = pickNewerRecord(mergedMap[rec.id], rec);
      }
    });
    pendingCaRecordSaves.forEach((pRec, id) => {
      if (!deleted.has(id) && !pendingCaRecordDeletes.has(id) && matchesFilters(pRec)) {
        mergedMap[id] = pickNewerRecord(mergedMap[id], pRec);
      }
    });
    return deduplicateCaRecordsByEntity(Object.values(mergedMap));
  }

  const queryCacheKey = `${subjectId || ''}|${normClassKey}|${academicSession || ''}|${term || ''}|${subjectName || ''}|${studentId || ''}`;
  if (!forceServer) {
    const cached = caRecordsQueryCache.get(queryCacheKey);
    if (cached && Date.now() - cached.fetchedAt < CA_QUERY_CACHE_TTL_MS) {
      cached.list.forEach(rec => {
        if (!deleted.has(rec.id) && !pendingCaRecordDeletes.has(rec.id) && matchesFilters(rec)) {
          mergedMap[rec.id] = pickNewerRecord(mergedMap[rec.id], rec);
        }
      });
      pendingCaRecordSaves.forEach((pRec, id) => {
        if (!deleted.has(id) && !pendingCaRecordDeletes.has(id) && matchesFilters(pRec)) {
          mergedMap[id] = pickNewerRecord(mergedMap[id], pRec);
        }
      });
      return deduplicateCaRecordsByEntity(Object.values(mergedMap));
    }
    const existingFlight = inFlightCaQueries.get(queryCacheKey);
    if (existingFlight) {
      return existingFlight;
    }
  }

  const runFetch = (async (): Promise<StudentAssessmentRecord[]> => {
    try {
      const [, sqlRecords] = await Promise.all([
        flushTask,
        fetchCaRecordsFromCloudSql(
          {
            classGrade: classGrade || undefined,
            studentId: studentId || undefined,
            academicSession: academicSession || undefined,
            term: term || undefined,
            subjectId: subjectName ? undefined : subjectId || undefined
          },
          getFirebaseIdToken
        ).catch(() => null)
      ]);

      if (Array.isArray(sqlRecords)) {
        sqlRecords.forEach(rec => {
          if (!rec?.id || deleted.has(rec.id) || pendingCaRecordDeletes.has(rec.id)) return;
          if (matchesFilters(rec)) {
            mergedMap[rec.id] = pickNewerRecord(mergedMap[rec.id], rec);
          }
        });
        pendingCaRecordSaves.forEach((pRec, id) => {
          if (!deleted.has(id) && !pendingCaRecordDeletes.has(id) && matchesFilters(pRec)) {
            mergedMap[id] = pickNewerRecord(mergedMap[id], pRec);
          }
        });
        const preserved = allLocal.filter(r => !matchesFilters(r));
        writeLocalCaRecordsMerged([...preserved, ...Object.values(mergedMap)]);
      } else {
        const queries = buildQueries();
        const syncStateTask = fetchCloudSyncState(forceServer).catch(() => null);
        const firestoreTask = isFirestoreQuotaExhausted()
          ? Promise.resolve({ docs: [] as Array<{ id: string; data: StudentAssessmentRecord }>, isAuthoritative: false, hadError: false })
          : executeSingleFieldCaQueries(queries, forceServer);

        const [, { docs, isAuthoritative }] = await Promise.all([syncStateTask, firestoreTask]);

        docs.forEach(({ id, data }) => {
          if (deleted.has(id) || pendingCaRecordDeletes.has(id)) return;
          const rec = { ...data, id } as StudentAssessmentRecord;
          if (matchesFilters(rec)) {
            mergedMap[rec.id] = pickNewerRecord(mergedMap[rec.id], rec);
          }
        });

        pendingCaRecordSaves.forEach((pRec, id) => {
          if (!deleted.has(id) && !pendingCaRecordDeletes.has(id) && matchesFilters(pRec)) {
            mergedMap[id] = pickNewerRecord(mergedMap[id], pRec);
          }
        });

        if (isAuthoritative || docs.length > 0) {
          const preserved = allLocal.filter(r => !matchesFilters(r));
          writeLocalCaRecordsMerged([...preserved, ...Object.values(mergedMap)]);
        }
      }
    } catch (error) {
      reportFirestoreQuotaIfNeeded(error);
      console.warn('Fallback fetching CA records from local cache:', error);
      pendingCaRecordSaves.forEach((pRec, id) => {
        if (!deleted.has(id) && !pendingCaRecordDeletes.has(id) && matchesFilters(pRec)) {
          mergedMap[id] = pickNewerRecord(mergedMap[id], pRec);
        }
      });
    } finally {
      inFlightCaQueries.delete(queryCacheKey);
    }

    const deduped = deduplicateCaRecordsByEntity(Object.values(mergedMap));
    caRecordsQueryCache.set(queryCacheKey, { list: deduped, fetchedAt: Date.now() });
    return deduped;
  })();

  if (!forceServer) {
    inFlightCaQueries.set(queryCacheKey, runFetch);
  }
  return runFetch;
}

// Live real-time subscription for Teacher & Admin Broadsheet (pooled by classGrade so switching subjects consumes zero extra reads)
export function subscribeClassSubjectAssessmentRecords(
  subjectId: string,
  classGrade: string,
  academicSession: string,
  term: string,
  subjectName: string | undefined,
  callback: (records: StudentAssessmentRecord[]) => void
): () => void {
  void ensureDurableCaHydrated();
  if (pendingCaRecordSaves.size > 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
    flushDirtyCaRecords().catch(() => {});
  }

  const { deleted, matchesFilters } = buildCaFilterContext(
    subjectId,
    classGrade,
    academicSession,
    term,
    subjectName
  );

  let streamEntry: SharedCaStreamEntry | null = null;

  const mergeAndEmit = () => {
    const mergedMap: Record<string, StudentAssessmentRecord> = {};
    const allLocal = readLocalCaRecords();

    allLocal.forEach(lr => {
      if (matchesFilters(lr)) {
        mergedMap[lr.id] = pickNewerRecord(mergedMap[lr.id], lr);
      }
    });

    if (streamEntry && streamEntry.remoteDocs.length > 0) {
      streamEntry.remoteDocs.forEach(rec => {
        if (!deleted.has(rec.id) && !pendingCaRecordDeletes.has(rec.id) && matchesFilters(rec)) {
          mergedMap[rec.id] = pickNewerRecord(mergedMap[rec.id], rec);
        }
      });
    }

    pendingCaRecordSaves.forEach((pRec, id) => {
      if (!deleted.has(id) && !pendingCaRecordDeletes.has(id) && matchesFilters(pRec)) {
        mergedMap[id] = pickNewerRecord(mergedMap[id], pRec);
      }
    });

    const deduped = deduplicateCaRecordsByEntity(Object.values(mergedMap));
    const preserved = allLocal.filter(r => !matchesFilters(r));
    writeLocalCaRecordsMerged([...preserved, ...deduped]);
    callback(deduped);
  };

  const { entry, release } = retainSharedClassCaStream(classGrade, mergeAndEmit);
  streamEntry = entry;

  mergeAndEmit();
  const releaseSyncState = getStoredPortalApiToken() ? () => {} : retainSyncStateListener();

  const handleLocalSync = () => mergeAndEmit();
  if (typeof window !== 'undefined') {
    window.addEventListener('caRecordsUpdated', handleLocalSync);
    window.addEventListener('storage', handleLocalSync);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.type === 'CA_RECORDS_UPDATED') {
        mergeAndEmit();
      }
    };
  } catch {}

  return () => {
    release();
    releaseSyncState();
    if (typeof window !== 'undefined') {
      window.removeEventListener('caRecordsUpdated', handleLocalSync);
      window.removeEventListener('storage', handleLocalSync);
    }
    if (bc) {
      try {
        bc.close();
      } catch {}
    }
  };
}

export async function saveAssessmentRecord(
  record: StudentAssessmentRecord
): Promise<{ savedCount: number; syncedToCloud: boolean }> {
  return saveAssessmentBatch([record]);
}

export async function saveAssessmentBatch(
  records: StudentAssessmentRecord[]
): Promise<{ savedCount: number; syncedToCloud: boolean }> {
  if (!records || records.length === 0) {
    return { savedCount: 0, syncedToCloud: true };
  }

  const now = new Date().toISOString();
  const cleanRecords = records.map(rec =>
    normalizeCleanCaRecord({
      ...rec,
      updatedAt: now
    })
  );

  // Persist locally & into durable dirty outbox immediately BEFORE cloud commit
  stageCaRecordsIntoOutbox(cleanRecords);
  flushCaStorageImmediately();

  broadcastEntitySync('caRecordsUpdated', 'CA_RECORDS_UPDATED', {
    recordIds: cleanRecords.map(r => r.id),
    count: cleanRecords.length
  });

  const syncedToCloud = await commitCaRecordsBatchToFirestore(cleanRecords);
  return { savedCount: cleanRecords.length, syncedToCloud };
}

export async function deleteAssessmentRecord(recordId: string): Promise<void> {
  const cleanId = recordId.replace(/[^a-zA-Z0-9_-]/g, '_');
  pendingCaRecordSaves.delete(cleanId);
  const dirtyStorage = readDirtyCaRecordsStorage();
  if (dirtyStorage[cleanId]) {
    delete dirtyStorage[cleanId];
    writeDirtyCaRecordsStorage(dirtyStorage);
  }
  pendingCaRecordDeletes.add(cleanId);
  addTombstone(DELETED_CA_RECORDS_KEY, cleanId);

  pruneLocalCaRecordsMapByIds([cleanId]);
  flushCaStorageImmediately();
  invalidateCaQueryCache();

  broadcastEntitySync('caRecordsUpdated', 'CA_RECORDS_UPDATED', { id: cleanId, recordId: cleanId, deleted: true });

  const sqlDeleted = await deleteCaRecordInCloudSql(cleanId, getFirebaseIdToken).catch(() => false);
  const delMirror = () =>
    Promise.all([
      deleteDoc(doc(db, 'caRecords', cleanId)),
      recordCloudDeletion('deletedCaRecordIds', [cleanId])
    ]).finally(() => {
      pendingCaRecordDeletes.delete(cleanId);
    });

  if (sqlDeleted) {
    pendingCaRecordDeletes.delete(cleanId);
    runFirestoreMirrorBackground(delMirror, OperationType.DELETE, `caRecords/${cleanId}`);
  } else {
    let fbDeleted = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(delMirror(), OperationType.DELETE, `caRecords/${cleanId}`);
        fbDeleted = true;
      } catch {}
    } else {
      pendingCaRecordDeletes.delete(cleanId);
    }
    assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting continuous assessment record');
  }
}

export async function deleteSubmission(submissionId: string): Promise<void> {
  const path = `submissions/${submissionId}`;
  pendingSubmissionSaves.delete(submissionId);
  pendingSubmissionDeletes.add(submissionId);
  addTombstone(DELETED_SUBMISSIONS_KEY, submissionId);
  stageEntityDeleteForFirestoreSync('submissions', [submissionId]);

  writeLocalSubmissionsList(readLocalSubmissionsList().filter(s => s.id !== submissionId));
  invalidateSubmissionsCache();

  broadcastExamSync('SUBMISSIONS_UPDATED', { submissionId, deleted: true });

  const sqlDeleted = await deletePortalEntityInCloudSql('submissions', submissionId, getFirebaseIdToken).catch(() => false);
  const delMirror = () =>
    Promise.all([
      deleteDoc(doc(db, 'submissions', submissionId)),
      recordCloudDeletion('deletedSubmissionIds', [submissionId])
    ])
      .then(() => {
        clearEntityDeleteFromFirestoreOutbox('submissions', [submissionId]);
      })
      .finally(() => {
        pendingSubmissionDeletes.delete(submissionId);
      });

  if (sqlDeleted) {
    pendingSubmissionDeletes.delete(submissionId);
    runFirestoreMirrorBackground(delMirror, OperationType.DELETE, path);
  } else {
    let fbDeleted = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(delMirror(), OperationType.DELETE, path);
        fbDeleted = true;
      } catch {}
    } else {
      pendingSubmissionDeletes.delete(submissionId);
    }
    assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting exam submission');
  }
}

// Real-time listener for a student's continuous assessment records (pooled, quota-resilient, safe admissionNumber matching)
export function subscribeStudentAssessmentRecords(
  studentId: string,
  admissionNumber: string,
  callback: (records: StudentAssessmentRecord[]) => void
): () => void {
  void ensureDurableCaHydrated();
  if (pendingCaRecordSaves.size > 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
    flushDirtyCaRecords().catch(() => {});
  }

  let streamEntry: SharedCaStreamEntry | null = null;

  const isStudentMatch = (r: Partial<StudentAssessmentRecord>, knownIds: Set<string>) =>
    doesCaRecordBelongToStudent(r, studentId, admissionNumber, knownIds);

  const mergeAndEmit = () => {
    const deleted = getTombstoneSet(DELETED_CA_RECORDS_KEY);
    const mergedMap: Record<string, StudentAssessmentRecord> = {};
    const knownIds = new Set(
      readLocalStudentsList()
        .map(s => (s.id || '').trim())
        .filter(Boolean)
    );

    const allLocal = readLocalCaRecords();

    // Always seed with non-deleted local records using pickNewerRecord so local/quota-blocked entries never vanish
    allLocal.forEach(lr => {
      if (!deleted.has(lr.id) && !pendingCaRecordDeletes.has(lr.id) && isStudentMatch(lr, knownIds)) {
        mergedMap[lr.id] = pickNewerRecord(mergedMap[lr.id], lr);
      }
    });

    // Also inherit any already-loaded records from warm shared class streams in memory
    sharedClassCaStreams.forEach(clsEntry => {
      clsEntry.remoteDocs.forEach(r => {
        if (!deleted.has(r.id) && !pendingCaRecordDeletes.has(r.id) && isStudentMatch(r, knownIds)) {
          mergedMap[r.id] = pickNewerRecord(mergedMap[r.id], r);
        }
      });
    });

    if (streamEntry && streamEntry.remoteDocs.length > 0) {
      streamEntry.remoteDocs.forEach(r => {
        if (!deleted.has(r.id) && !pendingCaRecordDeletes.has(r.id) && isStudentMatch(r, knownIds)) {
          mergedMap[r.id] = pickNewerRecord(mergedMap[r.id], r);
        }
      });
    }

    // Always merge durable dirty-outbox records on top
    pendingCaRecordSaves.forEach((pr, id) => {
      if (!deleted.has(id) && !pendingCaRecordDeletes.has(id) && isStudentMatch(pr, knownIds)) {
        mergedMap[id] = pickNewerRecord(mergedMap[id], pr);
      }
    });

    const result = deduplicateCaRecordsByEntity(Object.values(mergedMap));
    if (result.length > 0 || (streamEntry?.hasServerSnapshot && !streamEntry.hasListenerError)) {
      const others = allLocal.filter(r => !isStudentMatch(r, knownIds));
      writeLocalCaRecordsMerged([...others, ...result]);
    }
    callback(result);
  };

  const { entry, release } = retainSharedStudentCaStream(studentId, admissionNumber, mergeAndEmit);
  streamEntry = entry;

  mergeAndEmit();
  const releaseSyncState = getStoredPortalApiToken() ? () => {} : retainSyncStateListener();

  const handleLocalUpdate = () => mergeAndEmit();
  if (typeof window !== 'undefined') {
    window.addEventListener('caRecordsUpdated', handleLocalUpdate);
    window.addEventListener('storage', handleLocalUpdate);
  }

  let bc: BroadcastChannel | null = null;
  try {
    bc = new BroadcastChannel('prime_cbt_sync_channel');
    bc.onmessage = (ev) => {
      if (ev.data?.type === 'CA_RECORDS_UPDATED') {
        mergeAndEmit();
      }
    };
  } catch {}

  return () => {
    release();
    releaseSyncState();
    if (typeof window !== 'undefined') {
      window.removeEventListener('caRecordsUpdated', handleLocalUpdate);
      window.removeEventListener('storage', handleLocalUpdate);
    }
    if (bc) {
      try {
        bc.close();
      } catch {}
    }
  };
}

// Fetch cumulative records across all terms for a student (targeted bounded queries)
export async function fetchStudentAllAssessmentRecords(
  studentId: string,
  admissionNumber: string
): Promise<StudentAssessmentRecord[]> {
  await ensureDurableCaHydrated();
  const path = 'caRecords';
  const flushTask =
    pendingCaRecordSaves.size > 0 && (typeof navigator === 'undefined' || navigator.onLine !== false)
      ? flushDirtyCaRecords().catch(() => null)
      : Promise.resolve(null);
  const deleted = getTombstoneSet(DELETED_CA_RECORDS_KEY);
  const cleanAdm = (admissionNumber || '').trim();
  const normAdm = cleanAdm.toUpperCase();
  const knownIds = new Set(
    readLocalStudentsList()
      .map(s => (s.id || '').trim())
      .filter(Boolean)
  );

  const isStudentMatch = (r: Partial<StudentAssessmentRecord>) =>
    doesCaRecordBelongToStudent(r, studentId, admissionNumber, knownIds);

  const allLocal = readLocalCaRecords();
  const mergedMap: Record<string, StudentAssessmentRecord> = {};

  allLocal.forEach(lr => {
    if (!deleted.has(lr.id) && !pendingCaRecordDeletes.has(lr.id) && isStudentMatch(lr)) {
      mergedMap[lr.id] = pickNewerRecord(mergedMap[lr.id], lr);
    }
  });

  try {
    const [, sqlRecords] = await Promise.all([
      flushTask,
      fetchCaRecordsFromCloudSql(
        {
          studentId: studentId || undefined,
          admissionNumber: cleanAdm && !PLACEHOLDER_ADMISSION_NUMBERS.has(normAdm) ? cleanAdm : undefined
        },
        getFirebaseIdToken
      ).catch(() => null)
    ]);

    if (Array.isArray(sqlRecords)) {
      sqlRecords.forEach(rec => {
        if (!rec?.id || deleted.has(rec.id) || pendingCaRecordDeletes.has(rec.id)) return;
        if (isStudentMatch(rec)) {
          mergedMap[rec.id] = pickNewerRecord(mergedMap[rec.id], rec);
        }
      });

      pendingCaRecordSaves.forEach((pr, id) => {
        if (!deleted.has(id) && !pendingCaRecordDeletes.has(id) && isStudentMatch(pr)) {
          mergedMap[id] = pickNewerRecord(mergedMap[id], pr);
        }
      });

      const result = deduplicateCaRecordsByEntity(Object.values(mergedMap));
      if (result.length > 0) {
        const others = allLocal.filter(r => !isStudentMatch(r));
        writeLocalCaRecordsMerged([...others, ...result]);
      }
      return result;
    }

    const colRef = collection(db, path);
    const queries: Array<Query<DocumentData>> = [];
    if (studentId) {
      queries.push(query(colRef, where('studentId', '==', studentId), limit(150)));
    }
    if (cleanAdm && !PLACEHOLDER_ADMISSION_NUMBERS.has(normAdm)) {
      const admVariants = Array.from(new Set([cleanAdm, normAdm])).filter(Boolean);
      if (admVariants.length === 1) {
        queries.push(query(colRef, where('admissionNumber', '==', admVariants[0]), limit(150)));
      } else if (admVariants.length > 1) {
        queries.push(query(colRef, where('admissionNumber', 'in', admVariants), limit(150)));
      }
    }
    if (queries.length === 0) {
      queries.push(query(colRef, limit(150)));
    }

    const syncTask = fetchCloudSyncState(false).catch(() => null);
    const firestoreTask = isFirestoreQuotaExhausted()
      ? Promise.resolve({ docs: [] as Array<{ id: string; data: StudentAssessmentRecord }>, isAuthoritative: false, hadError: false })
      : executeSingleFieldCaQueries(queries, false);

    const [, { docs, isAuthoritative, hadError }] = await Promise.all([syncTask, firestoreTask]);

    docs.forEach(({ id, data }) => {
      if (deleted.has(id) || pendingCaRecordDeletes.has(id)) return;
      if (isStudentMatch(data)) {
        const rec = { ...data, id } as StudentAssessmentRecord;
        mergedMap[rec.id] = pickNewerRecord(mergedMap[rec.id], rec);
      }
    });

    pendingCaRecordSaves.forEach((pr, id) => {
      if (!deleted.has(id) && !pendingCaRecordDeletes.has(id) && isStudentMatch(pr)) {
        mergedMap[id] = pickNewerRecord(mergedMap[id], pr);
      }
    });

    const result = deduplicateCaRecordsByEntity(Object.values(mergedMap));
    if (isAuthoritative && !hadError && result.length > 0) {
      const others = allLocal.filter(r => !isStudentMatch(r));
      writeLocalCaRecordsMerged([...others, ...result]);
    }
    return result;
  } catch (err) {
    reportFirestoreQuotaIfNeeded(err);
    console.warn('Fallback fetching cumulative student records:', err);
    pendingCaRecordSaves.forEach((pr, id) => {
      if (!deleted.has(id) && !pendingCaRecordDeletes.has(id) && isStudentMatch(pr)) {
        mergedMap[id] = pickNewerRecord(mergedMap[id], pr);
      }
    });
    return deduplicateCaRecordsByEntity(Object.values(mergedMap));
  }
}

// Update student profile (passport, email, password, etc.)
export async function updateStudentProfile(
  studentId: string,
  updates: Partial<Student>
): Promise<Student> {
  const path = `students/${studentId}`;
  pendingStudentDeletes.delete(studentId);
  removeTombstone(DELETED_STUDENTS_KEY, studentId);

  const nextUpdates: Partial<Student> = { ...updates };
  if (typeof nextUpdates.password === 'string' && nextUpdates.password.trim() !== '') {
    nextUpdates.password = await hashSecret(nextUpdates.password.trim());
  }
  if (typeof nextUpdates.parentPin === 'string' && nextUpdates.parentPin.trim() !== '') {
    nextUpdates.parentPin = await hashSecret(nextUpdates.parentPin.trim());
  }
  if (typeof nextUpdates.parentEmail === 'string') {
    nextUpdates.parentEmail = nextUpdates.parentEmail.trim().toLowerCase();
  }

  const cleanUpdates = sanitizeFirestoreData<Partial<Student>>({
    ...nextUpdates,
    updatedAt: new Date().toISOString()
  });

  let mergedStudent: Student = { id: studentId, ...cleanUpdates } as Student;
  try {
    const list = readLocalStudentsList();
    // Always match strictly by unique studentId so duplicate admissionNumbers never cross-contaminate
    const idx = list.findIndex(s => s.id === studentId);
    if (idx >= 0) {
      mergedStudent = { ...list[idx], ...cleanUpdates, id: studentId };
      list[idx] = mergedStudent;
    } else {
      list.push(mergedStudent);
    }
    writeLocalStudentsList(list);
  } catch {}

  try {
    const activeRaw = sessionStorage.getItem('prime_edutech_active_student');
    if (activeRaw) {
      const parsed = JSON.parse(activeRaw) as Student;
      if (parsed.id === studentId) {
        mergedStudent = { ...parsed, ...mergedStudent };
        sessionStorage.setItem('prime_edutech_active_student', JSON.stringify(mergedStudent));
      }
    }
  } catch {}

  const fsPayload = toFirestoreSafeEntityPayload('students', mergedStudent as unknown as Record<string, unknown>, {
    omitEmptySecrets: true
  });
  const fsUpdates = toFirestoreSafeEntityPayload('students', { ...cleanUpdates, id: studentId } as unknown as Record<string, unknown>, {
    omitEmptySecrets: true
  });

  pendingStudentSaves.set(studentId, mergedStudent);
  stageEntityForFirestoreSync('students', studentId, fsPayload);
  invalidateCollectionCache('students');
  broadcastEntitySync('studentsUpdated', 'STUDENTS_UPDATED', { student: mergedStudent, studentId });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'students',
    [mergedStudent as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const fsWrite = () =>
    setDoc(doc(db, 'students', studentId), fsUpdates, { merge: true }).then(() => {
      clearEntityFromFirestoreOutbox('students', studentId, mergedStudent.updatedAt);
      const curr = pendingStudentSaves.get(studentId);
      if (curr && curr.updatedAt === mergedStudent.updatedAt) {
        pendingStudentSaves.delete(studentId);
      }
    });

  if (sqlSaved) {
    const curr = pendingStudentSaves.get(studentId);
    if (curr && curr.updatedAt === mergedStudent.updatedAt) {
      pendingStudentSaves.delete(studentId);
    }
    runFirestoreMirrorBackground(fsWrite, OperationType.WRITE, path);
    return mergedStudent;
  }

  let fbSaved = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    try {
      await commitFirestoreFast(fsWrite(), OperationType.WRITE, path);
      fbSaved = true;
    } catch {}
  }
  assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Updating student profile');
  return mergedStudent;
}

// Targeted Fast Student Authentication (Cloud SQL Primary + Bounded Firestore Fallback)
export async function authenticateStudentWithCredentials(
  identifier: string,
  password?: string
): Promise<{ success: boolean; student?: Student; error?: string }> {
  const cleanId = identifier.trim();
  if (!cleanId) {
    return { success: false, error: 'Please enter your unique Passcode, Admission Number, or Connected Email.' };
  }

  const cleanUpper = cleanId.toUpperCase();
  const cleanLower = cleanId.toLowerCase();
  const stuRateKey = `student:${cleanLower}`;
  const stuRate = checkLoginRateLimit(stuRateKey);
  if (!stuRate.allowed) {
    return {
      success: false,
      error: `Too many failed student login attempts. Please wait ${stuRate.remainingSeconds} seconds before trying again.`
    };
  }

  const isEmailInput = cleanId.includes('@');
  const isOnline = isClientOnline();

  // 1. Primary Authoritative Cloud SQL Login (zero Firestore reads)
  let sqlLoginError: string | undefined;
  let sqlHttpStatus: number | undefined;
  if (isOnline) {
    const sqlLogin = await loginPortalToCloudSql(
      { role: 'student', identifier: cleanId, password },
      getFirebaseIdToken
    );
    sqlLoginError = sqlLogin.error;
    sqlHttpStatus = sqlLogin.httpStatus;

    if (sqlLogin.httpStatus === 403) {
      return {
        success: false,
        error: sqlLogin.error || 'Access Suspended: Your student profile is currently inactive.'
      };
    }

    if (sqlLogin.ok && sqlLogin.student) {
      const sqlStu = sqlLogin.student;
      if (sqlStu.status !== 'active') {
        return {
          success: false,
          error: `Access Suspended: The student profile for ${sqlStu.fullName} is currently inactive.`
        };
      }
      const localList = readLocalStudentsList();
      const idx = localList.findIndex(s => s.id === sqlStu.id);
      if (idx >= 0) {
        localList[idx] = pickNewerStudent(localList[idx], sqlStu);
      } else {
        localList.push(sqlStu);
      }
      writeLocalStudentsList(localList);
      clearLoginRateLimit(stuRateKey);
      void syncDeviceSnapshotToCloudSql('student');
      void recordSecurityAuditLog({
        actorId: sqlStu.id,
        actorName: sqlStu.fullName,
        actorRole: 'student',
        action: 'Student Signed In',
        category: 'auth',
        severity: 'info',
        targetLabel: `${sqlStu.classGrade} · ${sqlStu.admissionNumber}`,
        details: `${sqlStu.fullName} authenticated via ${isEmailInput ? 'Connected Email' : 'Passcode/Admission ID'}.`
      });
      return { success: true, student: sqlStu };
    }

    if (sqlLogin.error && /password|invalid/i.test(sqlLogin.error)) {
      const attempt = recordFailedLoginAttempt(stuRateKey);
      return {
        success: false,
        error: attempt.locked
          ? `Too many invalid attempts. Wait ${attempt.remainingSeconds} seconds.`
          : sqlLogin.error
      };
    }
  }

  // 2. Offline / Unreachable-SQL Fallback: Local cache + targeted Firestore queries
  const deleted = getTombstoneSet(DELETED_STUDENTS_KEY);
  const candidateMap = new Map<string, Student>();

  const collectStudent = (docId: string, rawData: Student) => {
    if (!docId || deleted.has(docId) || pendingStudentDeletes.has(docId)) return;
    const accessCode =
      rawData.accessCode && rawData.accessCode.trim() !== ''
        ? rawData.accessCode.trim().toUpperCase()
        : deriveDeterministicStudentAccessCode(docId);
    const normalized: Student = { ...rawData, id: docId, accessCode };
    candidateMap.set(docId, pickNewerStudent(candidateMap.get(docId), normalized));
  };

  readLocalStudentsList().forEach(s => collectStudent(s.id, s));
  pendingStudentSaves.forEach((ps, id) => collectStudent(id, ps));

  const studentsCol = collection(db, 'students');
  if (sqlHttpStatus !== 403 && !(/password|invalid|suspended/i.test(sqlLoginError || '')) && !isFirestoreQuotaExhausted()) {
    try {
      const targetedPromises: Array<Promise<void>> = [];

      if (isEmailInput) {
        const emailVariants = Array.from(new Set([cleanId, cleanLower]));
        emailVariants.forEach(em => {
          const qEmail = query(studentsCol, where('email', '==', em));
          targetedPromises.push(
            (isOnline ? getDocsServerWithFallback(qEmail, 2500) : getDocs(qEmail))
              .then(snap => snap.forEach(d => collectStudent(d.id, d.data() as Student)))
              .catch(() => {})
          );
        });
      } else {
        const qCode = query(studentsCol, where('accessCode', '==', cleanUpper));
        targetedPromises.push(
          (isOnline ? getDocsServerWithFallback(qCode, 2500) : getDocs(qCode))
            .then(snap => snap.forEach(d => collectStudent(d.id, d.data() as Student)))
            .catch(() => {})
        );

        const admVariants = Array.from(new Set([cleanId, cleanUpper]));
        admVariants.forEach(adm => {
          const qAdm = query(studentsCol, where('admissionNumber', '==', adm));
          targetedPromises.push(
            (isOnline ? getDocsServerWithFallback(qAdm, 2500) : getDocs(qAdm))
              .then(snap => snap.forEach(d => collectStudent(d.id, d.data() as Student)))
              .catch(() => {})
          );
        });

        const directRef = doc(db, 'students', cleanId);
        targetedPromises.push(
          (isOnline ? getDocServerWithFallback(directRef, 2000) : getDoc(directRef))
            .then(d => {
              if (d.exists()) collectStudent(d.id, d.data() as Student);
            })
            .catch(() => {})
        );
      }

      await Promise.all(targetedPromises);
    } catch (err) {
      console.warn('Targeted student authentication lookup warning:', err);
    }
  }

  const pickBestMatch = (pool: Student[]): { student?: Student; ambiguousAdmission?: Student[] } => {
    const activePool = pool.filter(s => s.status === 'active');

    const emailMatches = activePool.filter(s => s.email && s.email.trim().toLowerCase() === cleanLower);
    if (emailMatches.length === 1) return { student: emailMatches[0] };
    if (emailMatches.length > 1) {
      const exactPw = password ? emailMatches.find(s => s.password === password.trim()) : undefined;
      if (exactPw) return { student: exactPw };
      return { student: emailMatches[0] };
    }

    const codeMatch = activePool.find(s => s.accessCode && s.accessCode.trim().toUpperCase() === cleanUpper);
    if (codeMatch) return { student: codeMatch };

    const idMatch = activePool.find(s => s.id.trim().toUpperCase() === cleanUpper);
    if (idMatch) return { student: idMatch };

    const admMatches = activePool.filter(s => (s.admissionNumber || '').trim().toUpperCase() === cleanUpper);
    if (admMatches.length === 1) return { student: admMatches[0] };
    if (admMatches.length > 1) return { ambiguousAdmission: admMatches };

    return {};
  };

  let resolution = pickBestMatch(Array.from(candidateMap.values()));

  if (!resolution.student && !resolution.ambiguousAdmission && !isOnline) {
    try {
      const fullRoster = await fetchStudents(undefined, false);
      fullRoster.forEach(s => collectStudent(s.id, s));
      resolution = pickBestMatch(Array.from(candidateMap.values()));
    } catch {}
  }

  if (resolution.ambiguousAdmission && resolution.ambiguousAdmission.length > 1) {
    const namesPreview = resolution.ambiguousAdmission
      .slice(0, 3)
      .map(s => `${s.fullName} (${s.accessCode})`)
      .join(', ');
    return {
      success: false,
      error: `Admission Number "${cleanUpper}" is shared by multiple student records (${namesPreview}). Please sign in using your unique Student Passcode (PRM-...) or Connected Email to open the right profile.`
    };
  }

  const matched = resolution.student;
  if (matched) {
    let needsHashUpgrade = false;
    if (isEmailInput) {
      if (matched.password && matched.password.trim() !== '') {
        if (!password || !password.trim()) {
          return { success: false, error: 'Please enter your personal security password.' };
        }
        const check = await verifySecret(password.trim(), matched.password);
        if (!check.valid) {
          const attempt = recordFailedLoginAttempt(stuRateKey);
          void recordSecurityAuditLog({
            actorId: matched.id,
            actorName: matched.fullName,
            actorRole: 'student',
            action: 'Student Password Failed',
            category: 'auth',
            severity: attempt.locked ? 'critical' : 'warning',
            targetLabel: matched.admissionNumber,
            details: `Failed email login attempt #${attempt.failures} for ${matched.fullName}.`
          });
          return {
            success: false,
            error: attempt.locked
              ? `Too many wrong passwords. Sign-in locked for ${attempt.remainingSeconds} seconds.`
              : 'Incorrect personal security password. Please re-enter your password.'
          };
        }
        needsHashUpgrade = check.needsMigration;
      }
    } else if (matched.password && password && password.trim() !== '') {
      const check = await verifySecret(password.trim(), matched.password);
      if (!check.valid) {
        const attempt = recordFailedLoginAttempt(stuRateKey);
        return {
          success: false,
          error: attempt.locked
            ? `Too many invalid attempts. Wait ${attempt.remainingSeconds} seconds.`
            : 'Invalid password. You have set a personal password for this account.'
        };
      }
      needsHashUpgrade = check.needsMigration;
    }

    let finalStudent = matched;
    if (isOnline && !isFirestoreQuotaExhausted()) {
      try {
        const freshSnap = await getDocServerWithFallback(doc(db, 'students', matched.id), 1800);
        if (freshSnap.exists()) {
          const d = freshSnap.data() as Student;
          finalStudent = pickNewerStudent(matched, {
            ...d,
            id: freshSnap.id,
            accessCode:
              d.accessCode && d.accessCode.trim() !== ''
                ? d.accessCode.trim().toUpperCase()
                : matched.accessCode
          });
        }
      } catch {}
    }

    if (finalStudent.status !== 'active') {
      return {
        success: false,
        error: `Access Suspended: The student profile for ${finalStudent.fullName} is currently inactive.`
      };
    }

    clearLoginRateLimit(stuRateKey);
    if (needsHashUpgrade && password) {
      updateStudentProfile(finalStudent.id, { password: password.trim() }).catch(() => {});
    }

    if (isOnline && !getStoredPortalApiToken()) {
      await loginPortalToCloudSql(
        { role: 'student', identifier: cleanId || finalStudent.accessCode || finalStudent.id, password },
        getFirebaseIdToken
      ).catch(() => null);
      void syncDeviceSnapshotToCloudSql('student');
    }

    void recordSecurityAuditLog({
      actorId: finalStudent.id,
      actorName: finalStudent.fullName,
      actorRole: 'student',
      action: 'Student Signed In',
      category: 'auth',
      severity: 'info',
      targetLabel: `${finalStudent.classGrade} · ${finalStudent.admissionNumber}`,
      details: `${finalStudent.fullName} authenticated via ${isEmailInput ? 'Connected Email' : 'Passcode/Admission ID'}.`
    });

    return { success: true, student: finalStudent };
  }

  const inactiveMatch = Array.from(candidateMap.values()).find(
    s =>
      s.status !== 'active' &&
      ((s.accessCode && s.accessCode.toUpperCase() === cleanUpper) ||
        s.admissionNumber.toUpperCase() === cleanUpper ||
        (s.email && s.email.toLowerCase() === cleanLower))
  );
  if (inactiveMatch) {
    return {
      success: false,
      error: `Student account for "${inactiveMatch.fullName}" is currently marked as ${inactiveMatch.status}. Contact school administration.`
    };
  }

  return {
    success: false,
    error: sqlLoginError || `No student profile found for "${cleanId}". Please verify your credentials or ask your subject teacher.`
  };
}

/**
 * Class-wide assessment fetch across ALL subjects for Master Broadsheet ranking & class averages
 */
export async function fetchClassAllAssessmentRecords(
  classGrade: string,
  academicSession: string,
  term: string,
  forceServer = false
): Promise<StudentAssessmentRecord[]> {
  return fetchAssessmentRecords(undefined, classGrade, academicSession, term, undefined, undefined, forceServer);
}

/**
 * Fetches accurate class-wide overall average (%) and cohort counts for a class/session/term.
 * Uses the server-side PostgreSQL aggregate endpoint first so even student sessions receive
 * the true class average without exposing peer scores.
 */
export async function fetchClassAverageSummary(
  classGrade: string,
  academicSession: string,
  term: string
): Promise<ClassAverageSummaryPayload | null> {
  const cls = (classGrade || '').trim();
  if (!cls) return null;

  const sqlSummary = await fetchClassAverageSummaryFromCloudSql(
    { classGrade: cls, academicSession, term },
    getFirebaseIdToken
  ).catch(() => null);

  if (sqlSummary) {
    return sqlSummary;
  }

  try {
    const [records, students, subjects, schoolSettings] = await Promise.all([
      fetchClassAllAssessmentRecords(cls, academicSession, term, false).catch(() => [] as StudentAssessmentRecord[]),
      fetchStudents(undefined, false).catch(() => [] as Student[]),
      fetchSubjects().catch(() => [] as Subject[]),
      fetchSchoolSettings(false).catch(() => null)
    ]);
    if (!records || records.length === 0) return null;

    const stats = computeClassAssessmentStats({
      records,
      students: students.length > 0 ? students : undefined,
      subjects: subjects.length > 0 ? subjects : undefined,
      classGrade: cls,
      academicSession,
      term,
      caWeights: schoolSettings?.caWeights
    });

    if (stats.scoredStudentCount === 0) return null;
    // Prevent a student-scoped fallback (1 scored student out of >1 enrolled) from masking as class average
    if (stats.scoredStudentCount === 1 && stats.totalStudentsInClass > 1) {
      return null;
    }

    return {
      classGrade: cls,
      classAverage: stats.classAverage,
      classAverageLabel: stats.classAverageLabel,
      scoredStudentCount: stats.scoredStudentCount,
      totalStudentsInClass: stats.totalStudentsInClass,
      durable: false
    };
  } catch {
    return null;
  }
}

/**
 * Durable Outbox & Batch Persistence for Terminal Student Report Cards (Psychomotor, Skills, Remarks, Ranking)
 */
const DIRTY_TERM_REPORTS_KEY = 'prime_term_reports_dirty';
const pendingTermReportSaves = new Map<string, StudentTermReportData>();

function readDirtyTermReportsStorage(): Record<string, StudentTermReportData> {
  try {
    const raw = localStorage.getItem(DIRTY_TERM_REPORTS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeDirtyTermReportsStorage(mapObj: Record<string, StudentTermReportData>): void {
  try {
    if (Object.keys(mapObj).length === 0) {
      localStorage.removeItem(DIRTY_TERM_REPORTS_KEY);
      void idbSet(DIRTY_TERM_REPORTS_KEY, {});
    } else {
      safeLocalStorageSet(DIRTY_TERM_REPORTS_KEY, JSON.stringify(mapObj), 'critical');
      void idbSet(DIRTY_TERM_REPORTS_KEY, mapObj);
    }
  } catch {}
}

(function hydrateTermReportOutbox() {
  const stored = readDirtyTermReportsStorage();
  Object.entries(stored).forEach(([id, rep]) => {
    if (rep && id) pendingTermReportSaves.set(id, rep);
  });
  if (typeof window !== 'undefined') {
    void (async () => {
      try {
        const idbDirty = await idbGet<Record<string, StudentTermReportData>>(DIRTY_TERM_REPORTS_KEY);
        if (idbDirty && typeof idbDirty === 'object') {
          let added = false;
          Object.entries(idbDirty).forEach(([id, rep]) => {
            if (rep && id && !pendingTermReportSaves.has(id)) {
              pendingTermReportSaves.set(id, rep);
              added = true;
            }
          });
          if (added) {
            broadcastEntitySync('termReportsUpdated', 'TERM_REPORT_UPDATED', { hydratedFromIdb: true });
            if (navigator.onLine !== false) {
              flushDirtyTermReports().catch(() => {});
            }
          }
        }
      } catch {}
    })();
  }
})();

function stageTermReportsIntoOutbox(reports: StudentTermReportData[]): void {
  const dirty = readDirtyTermReportsStorage();
  reports.forEach(r => {
    pendingTermReportSaves.set(r.id, r);
    dirty[r.id] = r;
    safeLocalStorageSet(`prime_term_report_${r.id}`, JSON.stringify(r), 'normal');
  });
  writeDirtyTermReportsStorage(dirty);

  try {
    const allKey = 'prime_term_reports_all';
    const existing = localStorage.getItem(allKey);
    const list: StudentTermReportData[] = existing ? JSON.parse(existing) : [];
    const byId = new Map<string, StudentTermReportData>();
    if (Array.isArray(list)) list.forEach(item => byId.set(item.id, item));
    reports.forEach(r => byId.set(r.id, r));
    const mergedList = Array.from(byId.values());
    void idbSet(allKey, mergedList);
    safeLocalStorageSet(allKey, JSON.stringify(mergedList), 'critical');
  } catch {}
}

function clearConfirmedDirtyTermReports(reports: StudentTermReportData[]): void {
  const dirty = readDirtyTermReportsStorage();
  reports.forEach(r => {
    const inMem = pendingTermReportSaves.get(r.id);
    if (!inMem || inMem.updatedAt === r.updatedAt) {
      pendingTermReportSaves.delete(r.id);
    }
    const stored = dirty[r.id];
    if (!stored || stored.updatedAt === r.updatedAt) {
      delete dirty[r.id];
    }
  });
  writeDirtyTermReportsStorage(dirty);
}

async function commitTermReportsBatchToFirestore(
  cleanReports: StudentTermReportData[],
  timeoutMs = 20000
): Promise<boolean> {
  if (cleanReports.length === 0) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false;
  }

  const sqlOk = await saveTermReportsToCloudSql(cleanReports, getFirebaseIdToken).catch(() => false);

  const confirmedReports: StudentTermReportData[] = [];
  let hadFailure = false;

  const commitFirestoreWork = async (): Promise<boolean> => {
    if (isFirestoreQuotaExhausted()) {
      recordFirestoreWriteFailure(new Error('resource-exhausted: Free daily quota reached'), 'termReports');
      return false;
    }
    const CHUNK_SIZE = 350;
    for (let i = 0; i < cleanReports.length; i += CHUNK_SIZE) {
      const chunk = cleanReports.slice(i, i + CHUNK_SIZE);
      try {
        const batch = writeBatch(db);
        chunk.forEach(rep => {
          batch.set(doc(db, 'termReports', rep.id), rep, { merge: true });
        });
        await batch.commit();
        confirmedReports.push(...chunk);
      } catch (chunkErr) {
        if (isRetryableNetworkError(chunkErr)) {
          throw chunkErr;
        }
        for (const rep of chunk) {
          try {
            await setDoc(doc(db, 'termReports', rep.id), rep, { merge: true });
            confirmedReports.push(rep);
          } catch (docErr) {
            if (isRetryableNetworkError(docErr)) {
              throw docErr;
            }
            hadFailure = true;
            recordFirestoreWriteFailure(docErr, `termReports/${rep.id}`);
            console.error(`Term report write failed for ${rep.id}:`, docErr);
          }
        }
      }
    }
    if (!hadFailure && confirmedReports.length === cleanReports.length) {
      clearLastFirestoreWriteFailure();
      return true;
    }
    return false;
  };

  if (sqlOk) {
    clearConfirmedDirtyTermReports(cleanReports);
    clearLastFirestoreWriteFailure();
    runFirestoreMirrorBackground(() => commitFirestoreWork(), OperationType.WRITE, 'termReports');
    return true;
  }

  let fsOk = false;
  if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
    let timedOut = false;
    fsOk = await Promise.race([
      commitFirestoreWork(),
      new Promise<never>((_, reject) =>
        setTimeout(() => {
          timedOut = true;
          reject(new Error('Firestore termReports batch timed out'));
        }, timeoutMs)
      )
    ]).catch(err => {
      reportFirestoreQuotaIfNeeded(err);
      recordFirestoreWriteFailure(err, 'termReports');
      if (timedOut || isRetryableNetworkError(err)) {
        console.warn('Term reports queued in durable outbox awaiting cloud sync:', err);
        return false;
      }
      console.error('Firestore termReports batch commit failed:', err);
      return false;
    });
  }

  if (confirmedReports.length > 0) {
    clearConfirmedDirtyTermReports(confirmedReports);
  }
  if (!fsOk) {
    const sqlErr = getLastCloudSqlError();
    if (sqlErr?.message) {
      recordFirestoreWriteFailure(new Error(sqlErr.message), 'termReports');
    }
  }
  assertSqlPrimaryWriteSuccess(sqlOk, fsOk, 'Saving term report');
  return fsOk;
}

export async function flushDirtyTermReports(): Promise<{
  flushed: number;
  remaining: number;
  syncedToCloud: boolean;
}> {
  if (pendingTermReportSaves.size === 0) {
    return { flushed: 0, remaining: 0, syncedToCloud: true };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return { flushed: 0, remaining: pendingTermReportSaves.size, syncedToCloud: false };
  }
  const snapshot = Array.from(pendingTermReportSaves.values());
  const synced = await commitTermReportsBatchToFirestore(snapshot, 20000).catch(() => false);
  return {
    flushed: synced ? snapshot.length : 0,
    remaining: pendingTermReportSaves.size,
    syncedToCloud: synced
  };
}

export async function fetchStudentTermReport(
  studentId: string,
  academicSession: string,
  term: string,
  fallbackStudent?: Partial<Student> | null
): Promise<StudentTermReportData> {
  const cleanStudentId = (studentId || fallbackStudent?.admissionNumber || 'stu').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanSession = (academicSession || '2024-2025').replace(/[^a-zA-Z0-9_-]/g, '_');
  const cleanTerm = (term || '1stTerm').replace(/[^a-zA-Z0-9_-]/g, '_');
  const reportDocId = `report_${cleanStudentId}_${cleanSession}_${cleanTerm}`;

  const dirtyDraft = pendingTermReportSaves.get(reportDocId);
  const normAdm = (fallbackStudent?.admissionNumber || '').trim().toUpperCase();
  const targetTermNorm = normalizeTermCode(term);
  const targetSessNorm = normalizeSessionCode(academicSession);

  let latestReport: StudentTermReportData | null = null;
  const considerReport = (cand?: StudentTermReportData | null) => {
    if (!cand) return;
    if (
      !latestReport ||
      new Date(cand.updatedAt || 0).getTime() >= new Date(latestReport.updatedAt || 0).getTime()
    ) {
      latestReport = cand;
    }
  };

  try {
    const sqlReports = await fetchTermReportsFromCloudSql(
      {
        studentId: studentId || undefined,
        admissionNumber: normAdm && !PLACEHOLDER_ADMISSION_NUMBERS.has(normAdm) ? fallbackStudent?.admissionNumber || normAdm : undefined,
        academicSession,
        term
      },
      getFirebaseIdToken
    ).catch(() => null);

    if (Array.isArray(sqlReports)) {
      sqlReports.forEach(r => {
        if (!r?.id) return;
        const idOk = r.id === reportDocId || r.studentId === studentId;
        const admOk = Boolean(normAdm && !PLACEHOLDER_ADMISSION_NUMBERS.has(normAdm) && (r.admissionNumber || '').trim().toUpperCase() === normAdm);
        const termMatch = !targetTermNorm || normalizeTermCode(r.term) === targetTermNorm;
        const sessMatch = !targetSessNorm || normalizeSessionCode(r.academicSession) === targetSessNorm;
        if ((idOk || admOk) && termMatch && sessMatch) {
          considerReport(r);
        }
      });
      considerReport(dirtyDraft);
      if (latestReport) {
        const winner = latestReport as StudentTermReportData;
        try {
          safeLocalStorageSet(`prime_term_report_${reportDocId}`, JSON.stringify(winner), 'normal');
        } catch {}
        return winner;
      }
    } else if (!isFirestoreQuotaExhausted()) {
      const docRef = doc(db, 'termReports', reportDocId);
      const snap = await getDocServerWithFallback(docRef, 3000);
      if (snap.exists()) {
        considerReport({ id: snap.id, ...snap.data() } as StudentTermReportData);
      } else if (normAdm && !PLACEHOLDER_ADMISSION_NUMBERS.has(normAdm)) {
        const admSnap = await getDocs(
          query(collection(db, 'termReports'), where('admissionNumber', '==', fallbackStudent?.admissionNumber || normAdm), limit(12))
        );
        admSnap.forEach(d => {
          const rep = { id: d.id, ...d.data() } as StudentTermReportData;
          const termMatch = !targetTermNorm || normalizeTermCode(rep.term) === targetTermNorm;
          const sessMatch = !targetSessNorm || normalizeSessionCode(rep.academicSession) === targetSessNorm;
          if (termMatch && sessMatch) {
            considerReport(rep);
          }
        });
      }
      considerReport(dirtyDraft);
      if (latestReport) {
        const winner = latestReport as StudentTermReportData;
        try {
          safeLocalStorageSet(`prime_term_report_${reportDocId}`, JSON.stringify(winner), 'normal');
        } catch {}
        return winner;
      }
    }
  } catch (err) {
    reportFirestoreQuotaIfNeeded(err);
    console.warn('Firestore fetch warning for termReport, checking local cache:', err);
  }

  if (dirtyDraft) return dirtyDraft;

  try {
    const local = localStorage.getItem(`prime_term_report_${reportDocId}`);
    if (local) {
      return JSON.parse(local) as StudentTermReportData;
    }
    const allRaw = localStorage.getItem('prime_term_reports_all');
    const localList = allRaw
      ? (JSON.parse(allRaw) as StudentTermReportData[])
      : await idbGet<StudentTermReportData[]>('prime_term_reports_all');
    if (Array.isArray(localList)) {
      const match = localList.find(r => {
        const idOk = r.studentId === studentId || r.id === reportDocId;
        const admOk = Boolean(normAdm && !PLACEHOLDER_ADMISSION_NUMBERS.has(normAdm) && (r.admissionNumber || '').trim().toUpperCase() === normAdm);
        const termOk = !targetTermNorm || normalizeTermCode(r.term) === targetTermNorm;
        const sessOk = !targetSessNorm || normalizeSessionCode(r.academicSession) === targetSessNorm;
        return (idOk || admOk) && termOk && sessOk;
      });
      if (match) return match;
    }
  } catch {}

  const clsUpper = (fallbackStudent?.classGrade || '').toUpperCase();
  return {
    id: reportDocId,
    studentId: studentId || fallbackStudent?.id || 'stu-default',
    studentName: fallbackStudent?.fullName || '',
    admissionNumber: fallbackStudent?.admissionNumber || '',
    classGrade: fallbackStudent?.classGrade || '',
    academicSession: academicSession || '2025/2026',
    term: (term as any) || '1st Term',
    age: '',
    house: '',
    sex: fallbackStudent?.gender || '',
    noInClass: '',
    department: fallbackStudent?.department || '',
    category: clsUpper.includes('JSS') ? 'JUNIOR SECONDARY' : 'SENIOR SECONDARY',
    classAverage: '',
    overallPosition: '',
    behaviours: { ...DEFAULT_PSYCHOMOTOR },
    skills: { ...DEFAULT_SKILLS },
    classTeacherRemarks: "STAY FOCUS AND YOU'LL REACH YOUR GOALS.",
    principalRemarks: "GOOD PROGRESS! BUT MORE EFFORT ARE NEEDED.",
    nextTermBegins: "5TH JANUARY, 2026",
    nextTermFees: "26,000",
    principalSignature: "Signed",
    proprietressSignature: "Signed",
    customLabels: {},
    updatedAt: new Date().toISOString()
  };
}

export async function saveTermReportsBatch(
  reports: StudentTermReportData[]
): Promise<{ savedCount: number; syncedToCloud: boolean }> {
  if (!reports || reports.length === 0) {
    return { savedCount: 0, syncedToCloud: true };
  }
  const now = new Date().toISOString();
  const cleanReports = reports.map(rep => {
    const cleanId = (rep.id || `report_${rep.studentId}_${rep.academicSession}_${rep.term}`)
      .replace(/[^a-zA-Z0-9_-]/g, '_');
    return sanitizeFirestoreData<StudentTermReportData>({
      ...rep,
      id: cleanId,
      updatedAt: now
    });
  });

  stageTermReportsIntoOutbox(cleanReports);
  broadcastEntitySync('termReportsUpdated', 'TERM_REPORT_UPDATED', {
    count: cleanReports.length,
    reportIds: cleanReports.map(r => r.id)
  });

  const syncedToCloud = await commitTermReportsBatchToFirestore(cleanReports, 20000);
  return { savedCount: cleanReports.length, syncedToCloud };
}

export async function saveStudentTermReport(
  report: StudentTermReportData
): Promise<{ savedCount: number; syncedToCloud: boolean }> {
  return saveTermReportsBatch([report]);
}

export async function fetchClassTermReports(
  classGrade: string,
  academicSession: string,
  term: string
): Promise<StudentTermReportData[]> {
  const mergedMap: Record<string, StudentTermReportData> = {};
  const allKey = 'prime_term_reports_all';
  const normCls = normalizeClassCode(classGrade);
  const normSess = normalizeSessionCode(academicSession);
  const normTrm = normalizeTermCode(term);

  const matchesClassTerm = (r: StudentTermReportData) =>
    (!normCls || normalizeClassCode(r.classGrade) === normCls) &&
    (!normSess || normalizeSessionCode(r.academicSession) === normSess) &&
    (!normTrm || normalizeTermCode(r.term) === normTrm);

  let allLocal: StudentTermReportData[] = [];
  try {
    const existing = localStorage.getItem(allKey);
    if (existing) {
      const parsed = JSON.parse(existing);
      if (Array.isArray(parsed)) allLocal = parsed;
    }
    if (allLocal.length === 0) {
      const idbReports = await idbGet<StudentTermReportData[]>(allKey);
      if (Array.isArray(idbReports)) allLocal = idbReports;
    }
  } catch {}

  allLocal.forEach(r => {
    if (matchesClassTerm(r)) {
      mergedMap[r.id] = r;
    }
  });

  try {
    const sqlReports = await fetchTermReportsFromCloudSql(
      { classGrade, academicSession, term },
      getFirebaseIdToken
    ).catch(() => null);

    if (Array.isArray(sqlReports)) {
      sqlReports.forEach(r => {
        if (matchesClassTerm(r)) {
          const prev = mergedMap[r.id];
          if (!prev || new Date(r.updatedAt || 0).getTime() >= new Date(prev.updatedAt || 0).getTime()) {
            mergedMap[r.id] = r;
          }
        }
      });
      pendingTermReportSaves.forEach(pr => {
        if (matchesClassTerm(pr)) {
          const prev = mergedMap[pr.id];
          if (!prev || new Date(pr.updatedAt || 0).getTime() >= new Date(prev.updatedAt || 0).getTime()) {
            mergedMap[pr.id] = pr;
          }
        }
      });
      const others = allLocal.filter(r => !matchesClassTerm(r));
      const nextAll = [...others, ...Object.values(mergedMap)];
      void idbSet(allKey, nextAll);
      safeLocalStorageSet(allKey, JSON.stringify(nextAll), 'critical');
    } else {
      const snap = !isFirestoreQuotaExhausted()
        ? await (() => {
            const variants = expandClassGradeVariants(classGrade);
            const q =
              variants.length === 1
                ? query(collection(db, 'termReports'), where('classGrade', '==', variants[0]), limit(500))
                : variants.length > 1
                ? query(collection(db, 'termReports'), where('classGrade', 'in', variants), limit(500))
                : query(collection(db, 'termReports'), limit(500));
            return getDocs(q);
          })()
        : null;

      if (snap) {
        snap.forEach(d => {
          const r = { id: d.id, ...d.data() } as StudentTermReportData;
          if (matchesClassTerm(r)) {
            const prev = mergedMap[r.id];
            if (!prev || new Date(r.updatedAt || 0).getTime() >= new Date(prev.updatedAt || 0).getTime()) {
              mergedMap[r.id] = r;
            }
          }
        });
      }

      pendingTermReportSaves.forEach(pr => {
        if (matchesClassTerm(pr)) {
          const prev = mergedMap[pr.id];
          if (!prev || new Date(pr.updatedAt || 0).getTime() >= new Date(prev.updatedAt || 0).getTime()) {
            mergedMap[pr.id] = pr;
          }
        }
      });

      if (snap && !snap.metadata.fromCache) {
        const others = allLocal.filter(r => !matchesClassTerm(r));
        const nextAll = [...others, ...Object.values(mergedMap)];
        void idbSet(allKey, nextAll);
        safeLocalStorageSet(allKey, JSON.stringify(nextAll), 'critical');
      }
    }
  } catch (err) {
    reportFirestoreQuotaIfNeeded(err);
    console.warn('Firestore fetchClassTermReports fallback to local:', err);
    pendingTermReportSaves.forEach(pr => {
      if (matchesClassTerm(pr)) {
        mergedMap[pr.id] = pr;
      }
    });
  }

  return Object.values(mergedMap);
}

// =========================================================================
// Security Audit Logs, Passkey Unlock, Session Revocation & QR Verification
// =========================================================================
const LOCAL_AUDIT_LOGS_KEY = 'hwhs_security_audit_logs_v1';

export async function recordSecurityAuditLog(
  entry: Omit<SecurityAuditLog, 'id' | 'timestamp' | 'deviceSummary'> & {
    deviceSummary?: string;
  }
): Promise<void> {
  const nowIso = new Date().toISOString();
  const id = `audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const payload = sanitizeFirestoreData<SecurityAuditLog>({
    id,
    actorId: (entry.actorId || 'system').slice(0, 140),
    actorName: (entry.actorName || 'System').slice(0, 140),
    actorRole: entry.actorRole,
    action: (entry.action || 'Event').slice(0, 120),
    category: entry.category,
    severity: entry.severity,
    targetLabel: entry.targetLabel ? entry.targetLabel.slice(0, 160) : '',
    details: (entry.details || '').slice(0, 600),
    deviceSummary: (entry.deviceSummary || getDeviceSummary()).slice(0, 120),
    timestamp: nowIso
  });

  try {
    const raw = localStorage.getItem(LOCAL_AUDIT_LOGS_KEY);
    const list: SecurityAuditLog[] = raw ? JSON.parse(raw) : [];
    const next = [payload, ...list].slice(0, 120);
    localStorage.setItem(LOCAL_AUDIT_LOGS_KEY, JSON.stringify(next));
    window.dispatchEvent(new CustomEvent('auditLogsUpdated'));
  } catch {}

  try {
    const sqlSaved = await savePortalEntitiesToCloudSql(
      'security_audit_logs',
      [payload as unknown as { id: string } & Record<string, unknown>],
      getFirebaseIdToken
    ).catch(() => false);

    if (sqlSaved) {
      runFirestoreMirrorBackground(
        () => setDoc(doc(db, 'security_audit_logs', id), payload),
        OperationType.CREATE,
        `security_audit_logs/${id}`
      );
    } else if (!getStoredPortalApiToken() && !isFirestoreQuotaExhausted()) {
      await commitFirestoreFast(
        setDoc(doc(db, 'security_audit_logs', id), payload),
        OperationType.CREATE,
        `security_audit_logs/${id}`,
        2500
      );
    }
  } catch {}
}

export async function fetchSecurityAuditLogs(): Promise<SecurityAuditLog[]> {
  let localLogs: SecurityAuditLog[] = [];
  try {
    const raw = localStorage.getItem(LOCAL_AUDIT_LOGS_KEY);
    if (raw) localLogs = JSON.parse(raw);
  } catch {}

  try {
    const sqlLogs = await fetchPortalEntitiesFromCloudSql<SecurityAuditLog>('security_audit_logs', getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlLogs)) {
      const sorted = sqlLogs
        .slice()
        .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
        .slice(0, 200);
      try {
        localStorage.setItem(LOCAL_AUDIT_LOGS_KEY, JSON.stringify(sorted));
      } catch {}
      return sorted;
    }

    if (isFirestoreQuotaExhausted()) {
      return localLogs.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
    }

    const snap = await getDocsServerWithFallback(query(collection(db, 'security_audit_logs'), limit(200)), 3500);
    const map = new Map<string, SecurityAuditLog>();
    localLogs.forEach(l => map.set(l.id, l));
    snap.forEach(d => {
      map.set(d.id, { id: d.id, ...d.data() } as SecurityAuditLog);
    });
    const sorted = Array.from(map.values())
      .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
      .slice(0, 150);
    try {
      localStorage.setItem(LOCAL_AUDIT_LOGS_KEY, JSON.stringify(sorted));
    } catch {}
    return sorted;
  } catch (err) {
    reportFirestoreQuotaIfNeeded(err);
    return localLogs.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
  }
}

export function subscribeSecurityAuditLogs(callback: (logs: SecurityAuditLog[]) => void): () => void {
  const emitLocal = () => {
    try {
      const raw = localStorage.getItem(LOCAL_AUDIT_LOGS_KEY);
      if (raw) {
        const list = (JSON.parse(raw) as SecurityAuditLog[]).sort(
          (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
        );
        callback(list);
      }
    } catch {}
  };
  emitLocal();

  const hasSqlToken = Boolean(getStoredPortalApiToken());
  const refreshFromSql = () => {
    if (!getStoredPortalApiToken()) return;
    void fetchSecurityAuditLogs().then(list => callback(list)).catch(() => {});
  };

  let unsub: (() => void) | undefined;
  if (hasSqlToken) {
    refreshFromSql();
  } else if (!isFirestoreQuotaExhausted()) {
    unsub = attachGuardedSnapshot(() =>
      onSnapshot(
        query(collection(db, 'security_audit_logs'), limit(200)),
        snap => {
          const map = new Map<string, SecurityAuditLog>();
          snap.forEach(d => map.set(d.id, { id: d.id, ...d.data() } as SecurityAuditLog));
          try {
            const raw = localStorage.getItem(LOCAL_AUDIT_LOGS_KEY);
            if (raw) {
              (JSON.parse(raw) as SecurityAuditLog[]).forEach(l => {
                if (!map.has(l.id)) map.set(l.id, l);
              });
            }
          } catch {}
          const sorted = Array.from(map.values())
            .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
            .slice(0, 150);
          try {
            localStorage.setItem(LOCAL_AUDIT_LOGS_KEY, JSON.stringify(sorted));
          } catch {}
          callback(sorted);
        },
        err => {
          reportFirestoreQuotaIfNeeded(err);
        }
      )
    );
  }

  const onLocal = (ev?: Event) => {
    const detail = (ev as CustomEvent<{ fromSse?: boolean }> | undefined)?.detail;
    if (detail?.fromSse && getStoredPortalApiToken()) {
      refreshFromSql();
    } else {
      emitLocal();
    }
  };
  window.addEventListener('auditLogsUpdated', onLocal);
  return () => {
    if (unsub) unsub();
    window.removeEventListener('auditLogsUpdated', onLocal);
  };
}

export async function revokeUserSessions(
  targetType: 'admin' | 'teacher' | 'student',
  userId: string,
  actorEmail: string,
  targetLabel?: string
): Promise<string> {
  const revokedAt = new Date().toISOString();
  if (targetType === 'admin') {
    const existingList = await fetchAdmins().catch(() => readLocalAdminsList());
    const existing = existingList.find(
      a => a.id === userId || a.email.toLowerCase() === userId.toLowerCase()
    );
    const adminId = existing?.id || userId;
    const updatedAdmin: AdminUser = {
      ...(existing || {
        id: adminId,
        email: targetLabel || userId,
        fullName: targetLabel || 'Administrator',
        role: 'admin',
        passcode: '',
        status: 'active',
        createdAt: revokedAt
      }),
      id: adminId,
      sessionRevokedBefore: revokedAt,
      updatedAt: revokedAt
    };

    try {
      const nextLocal = readLocalAdminsList().map(a => (a.id === adminId ? updatedAdmin : a));
      if (!nextLocal.some(a => a.id === adminId)) nextLocal.push(updatedAdmin);
      writeLocalAdminsList(nextLocal);
    } catch {}
    invalidateCollectionCache('admins');
    broadcastEntitySync('adminsUpdated', 'ADMINS_UPDATED', { admin: updatedAdmin, adminId });

    const sqlSaved = await savePortalEntitiesToCloudSql(
      'admins',
      [updatedAdmin as unknown as { id: string } & Record<string, unknown>],
      getFirebaseIdToken
    ).catch(() => false);

    const fsWrite = () =>
      setDoc(doc(db, 'admins', adminId), { sessionRevokedBefore: revokedAt, updatedAt: revokedAt }, { merge: true });

    if (sqlSaved) {
      runFirestoreMirrorBackground(fsWrite, OperationType.UPDATE, `admins/${adminId}`);
    } else {
      let fbSaved = false;
      if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
        try {
          await commitFirestoreFast(fsWrite(), OperationType.UPDATE, `admins/${adminId}`);
          fbSaved = true;
        } catch {}
      }
      assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Revoking administrator sessions');
    }
  } else if (targetType === 'teacher') {
    await updateTeacherProfile(userId, { sessionRevokedBefore: revokedAt });
  } else {
    await updateStudentProfile(userId, { sessionRevokedBefore: revokedAt });
  }

  await recordSecurityAuditLog({
    actorId: actorEmail,
    actorName: actorEmail,
    actorRole: 'super_admin',
    action: 'Remote Sessions Revoked',
    category: 'admin_policy',
    severity: 'warning',
    targetLabel: targetLabel || userId,
    details: `Active browser sessions revoked for ${targetType} (${targetLabel || userId}). Users must re-authenticate.`
  });
  return revokedAt;
}

export async function authenticateByVerifiedPasskey(
  portal: 'admin' | 'teacher' | 'student' | 'parent',
  userId: string
): Promise<{
  success: boolean;
  admin?: AdminUser;
  staff?: StaffMember;
  student?: Student;
  error?: string;
}> {
  try {
    const hasPortalToken = Boolean(getStoredPortalApiToken());

    if (portal === 'admin') {
      let matched: AdminUser | undefined;
      if (hasPortalToken) {
        const admins = await fetchAdmins();
        matched = admins.find(a => a.id === userId || a.email.toLowerCase() === userId.toLowerCase());
      } else {
        matched = readLocalAdminsList().find(
          a => a.id === userId || a.email.toLowerCase() === userId.toLowerCase()
        );
        if (!matched && !isFirestoreQuotaExhausted()) {
          const admins = await fetchAdmins();
          matched = admins.find(a => a.id === userId || a.email.toLowerCase() === userId.toLowerCase());
        }
      }
      if (!matched || matched.status !== 'active') {
        return { success: false, error: 'Administrator account is unavailable or suspended.' };
      }
      if (!getStoredPortalApiToken()) {
        const fbUserEmail = (auth.currentUser?.email || '').trim().toLowerCase();
        if (fbUserEmail && fbUserEmail === matched.email.trim().toLowerCase()) {
          await loginPortalToCloudSql({ role: 'admin', identifier: matched.email }, getFirebaseIdToken);
        }
      }
      if (!getStoredPortalApiToken() && !auth.currentUser) {
        return {
          success: false,
          error: 'Server session expired. Please sign in once with Google or your Security Key to refresh biometric unlock.'
        };
      }
      void recordSecurityAuditLog({
        actorId: matched.id,
        actorName: matched.fullName,
        actorRole: matched.role === 'super_admin' ? 'super_admin' : 'admin',
        action: 'Admin Biometric Passkey Sign-In',
        category: 'auth',
        severity: 'info',
        targetLabel: matched.email,
        details: `${matched.fullName} unlocked console with device biometric passkey.`
      });
      return { success: true, admin: matched };
    }

    if (portal === 'teacher') {
      const sqlStaff = hasPortalToken
        ? await fetchPortalEntityByIdFromCloudSql<StaffMember>('staff', userId, getFirebaseIdToken).catch(() => null)
        : null;
      let matched: StaffMember | undefined = sqlStaff ? normalizeStaffRecord(sqlStaff) : undefined;
      if (!matched) {
        const localMatch = readLocalStaffList().find(s => s.id === userId || s.uniqueId === userId);
        if (localMatch) {
          matched = normalizeStaffRecord(localMatch);
        } else if (!isFirestoreQuotaExhausted()) {
          const snap = await getDocServerWithFallback(doc(db, 'teachers', userId), 2500).catch(() => null);
          if (snap && snap.exists()) {
            matched = normalizeStaffRecord({ id: snap.id, ...snap.data() } as StaffMember);
          } else {
            const staffList = await fetchStaffMembers();
            matched = staffList.find(s => s.id === userId || s.uniqueId === userId);
          }
        }
      }
      if (!matched || matched.status !== 'active') {
        return { success: false, error: 'Faculty account is unavailable or suspended.' };
      }
      if (!getStoredPortalApiToken()) {
        const fbUserEmail = (auth.currentUser?.email || '').trim().toLowerCase();
        if (fbUserEmail && matched.email && fbUserEmail === matched.email.trim().toLowerCase()) {
          await loginPortalToCloudSql({ role: 'teacher', identifier: matched.email }, getFirebaseIdToken);
        } else if (!matched.password || !matched.password.trim()) {
          await loginPortalToCloudSql(
            { role: 'teacher', identifier: matched.uniqueId || matched.id },
            noFirebaseToken
          );
        }
      }
      if (!getStoredPortalApiToken() && !auth.currentUser) {
        return {
          success: false,
          error: 'Server session expired. Please sign in once with your Staff Password or Google to refresh biometric unlock.'
        };
      }
      void recordSecurityAuditLog({
        actorId: matched.uniqueId || matched.id,
        actorName: matched.fullName,
        actorRole: 'teacher',
        action: 'Teacher Biometric Passkey Sign-In',
        category: 'auth',
        severity: 'info',
        targetLabel: matched.uniqueId,
        details: `${matched.fullName} unlocked faculty portal with device biometric passkey.`
      });
      return { success: true, staff: normalizeStaffRecord(matched) };
    }

    const sqlStudent = hasPortalToken
      ? await fetchPortalEntityByIdFromCloudSql<Student>('students', userId, getFirebaseIdToken).catch(() => null)
      : null;
    let matched: Student | undefined = sqlStudent || undefined;
    if (!matched) {
      const localMatch = readLocalStudentsList().find(s => s.id === userId);
      if (localMatch) {
        matched = localMatch;
      } else if (!isFirestoreQuotaExhausted()) {
        const stuSnap = await getDocServerWithFallback(doc(db, 'students', userId), 2500).catch(() => null);
        if (stuSnap && stuSnap.exists()) {
          matched = { id: stuSnap.id, ...stuSnap.data() } as Student;
        } else {
          const students = await fetchStudents();
          matched = students.find(s => s.id === userId);
        }
      }
    }
    if (!matched || matched.status === 'suspended') {
      return {
        success: false,
        error: portal === 'parent' ? 'Ward profile is unavailable or suspended.' : 'Student account is unavailable or inactive.'
      };
    }
    if (portal === 'student' && !getStoredPortalApiToken()) {
      if (!matched.password || !matched.password.trim()) {
        await loginPortalToCloudSql(
          { role: 'student', identifier: matched.accessCode || matched.id },
          noFirebaseToken
        );
      }
      if (!getStoredPortalApiToken() && !auth.currentUser) {
        return {
          success: false,
          error: 'Server session expired. Please sign in once with your Passcode or Password to refresh biometric unlock.'
        };
      }
    }
    void recordSecurityAuditLog({
      actorId: matched.id,
      actorName: portal === 'parent' ? matched.parentName || `Guardian (${matched.fullName})` : matched.fullName,
      actorRole: portal === 'parent' ? 'parent' : 'student',
      action: portal === 'parent' ? 'Parent Biometric Passkey Sign-In' : 'Student Biometric Passkey Sign-In',
      category: 'auth',
      severity: 'info',
      targetLabel: matched.admissionNumber,
      details:
        portal === 'parent'
          ? `Guardian unlocked ward monitor for ${matched.fullName} with device biometric passkey.`
          : `${matched.fullName} signed in using device biometric passkey.`
    });
    return { success: true, student: matched };
  } catch (err: any) {
    return { success: false, error: err?.message || 'Passkey session lookup failed.' };
  }
}

export async function publishResultVerificationRecord(record: ResultVerificationRecord): Promise<void> {
  const payload = sanitizeFirestoreData<ResultVerificationRecord>({
    ...record,
    admissionNumber: (record.admissionNumber || '').trim() || record.studentId || 'ADM/000',
    updatedAt: new Date().toISOString()
  });
  try {
    localStorage.setItem(`hwhs_res_ver_${payload.id}`, JSON.stringify(payload));
  } catch {}

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'result_verifications',
    [payload as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const fsWrite = () => setDoc(doc(db, 'result_verifications', payload.id), payload, { merge: true });

  if (sqlSaved) {
    runFirestoreMirrorBackground(fsWrite, OperationType.WRITE, `result_verifications/${payload.id}`);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(fsWrite(), OperationType.WRITE, `result_verifications/${payload.id}`, 2500);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Publishing result verification record');
  }
}

export async function fetchResultVerificationRecord(
  verificationId: string
): Promise<ResultVerificationRecord | null> {
  try {
    const sqlRec = await fetchPublicResultVerificationFromCloudSql(verificationId).catch(() => null);
    if (sqlRec) {
      try {
        localStorage.setItem(`hwhs_res_ver_${verificationId}`, JSON.stringify(sqlRec));
      } catch {}
      return sqlRec;
    }
    if (!isFirestoreQuotaExhausted()) {
      const snap = await getDocServerWithFallback(doc(db, 'result_verifications', verificationId), 3500);
      if (snap.exists()) {
        return { id: snap.id, ...snap.data() } as ResultVerificationRecord;
      }
    }
  } catch {}
  try {
    const raw = localStorage.getItem(`hwhs_res_ver_${verificationId}`);
    return raw ? (JSON.parse(raw) as ResultVerificationRecord) : null;
  } catch {
    return null;
  }
}

// =========================================================================
// Feature #3: Theory / Essay Marking Queue Grading Service
// =========================================================================
export async function gradeSubmissionTheoryScores(
  submissionId: string,
  grades: Record<string, { score: number; feedback?: string }>,
  graderName: string
): Promise<Submission | null> {
  let existing: Submission | null = await fetchSubmissionById(submissionId);
  if (!existing) {
    existing = readLocalSubmissionsList().find(s => s.id === submissionId) || null;
  }
  if (!existing) return null;

  const nowIso = new Date().toISOString();
  let objectiveScore = existing.objectiveScore ?? 0;
  let objectiveMax = existing.objectiveMax ?? 0;
  let theoryScore = 0;
  let theoryMax = 0;

  // Fallback recompute objective breakdown if missing on older submission shape
  const hasBreakdown = existing.objectiveMax !== undefined;
  if (!hasBreakdown && Array.isArray(existing.detailedResults)) {
    objectiveScore = 0;
    objectiveMax = 0;
  }

  const nextDetails = (existing.detailedResults || []).map((item, idx) => {
    const itemKey = item.questionId || `q_${item.questionNumber || idx + 1}`;
    const isTheory = item.questionType === 'theory';
    if (!isTheory) {
      if (!hasBreakdown) {
        objectiveMax += 1;
        if (item.isCorrect) objectiveScore += 1;
      }
      return item;
    }

    const qMax = Math.max(1, Number(item.maxMarks) || 10);
    theoryMax += qMax;
    const entry = grades[itemKey] || grades[String(item.questionNumber)];
    const awarded = entry
      ? Math.min(qMax, Math.max(0, Number(entry.score) || 0))
      : Math.min(qMax, Math.max(0, Number(item.awardedMarks) || 0));
    const feedback = entry?.feedback !== undefined ? entry.feedback.trim() : item.teacherFeedback || '';

    theoryScore += awarded;
    return {
      ...item,
      awardedMarks: awarded,
      teacherFeedback: feedback,
      isCorrect: awarded >= Math.ceil(qMax * 0.5)
    };
  });

  const finalObjMax = Math.max(0, objectiveMax);
  const finalObjScore = Math.max(0, objectiveScore);
  const combinedTotal = Math.max(1, finalObjMax + theoryMax);
  const combinedScore = Math.min(combinedTotal, Math.max(0, finalObjScore + theoryScore));
  const combinedPercentage = Math.min(100, Math.max(0, Math.round((combinedScore / combinedTotal) * 100)));

  const updated: Submission = sanitizeFirestoreData<Submission>({
    ...existing,
    id: submissionId,
    detailedResults: nextDetails,
    objectiveScore: finalObjScore,
    objectiveMax: finalObjMax,
    theoryScore,
    theoryMax,
    score: combinedScore,
    totalQuestions: combinedTotal,
    percentage: combinedPercentage,
    gradingStatus: 'fully_graded',
    gradedBy: graderName,
    gradedAt: nowIso
  });

  const fsPayload = toFirestoreSafeEntityPayload('submissions', updated as unknown as Record<string, unknown>, {
    omitEmptySecrets: false
  });
  pendingSubmissionSaves.set(submissionId, updated);
  stageEntityForFirestoreSync('submissions', submissionId, fsPayload);
  const localList = readLocalSubmissionsList();
  const idx = localList.findIndex(s => s.id === submissionId);
  if (idx >= 0) {
    localList[idx] = updated;
  } else {
    localList.unshift(updated);
  }
  writeLocalSubmissionsList(localList);
  broadcastExamSync('SUBMISSIONS_UPDATED', { submissionId, examId: updated.examId });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'submissions',
    [updated as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const runMirror = () =>
    setDoc(doc(db, 'submissions', submissionId), fsPayload, { merge: true }).then(() => {
      clearEntityFromFirestoreOutbox('submissions', submissionId);
      pendingSubmissionSaves.delete(submissionId);
    });

  if (sqlSaved) {
    pendingSubmissionSaves.delete(submissionId);
    runFirestoreMirrorBackground(runMirror, OperationType.UPDATE, `submissions/${submissionId}`);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(runMirror(), OperationType.UPDATE, `submissions/${submissionId}`, 3500);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving theory grades');
  }

  try {
    await syncCbtSubmissionToReportSheet(updated);
  } catch (err) {
    console.warn('Broadsheet re-sync after theory grading warning:', err);
  }

  void recordSecurityAuditLog({
    actorId: graderName,
    actorName: graderName,
    actorRole: 'teacher',
    action: 'Theory / Essay CBT Script Graded',
    category: 'grade_change',
    severity: 'info',
    targetLabel: `${updated.studentName} (${updated.subject})`,
    details: `Theory marks (${theoryScore}/${theoryMax}) combined with MCQ (${finalObjScore}/${finalObjMax}) -> ${combinedPercentage}% synced to CA broadsheet.`
  });

  return updated;
}

// =========================================================================
// Feature #4A: Digital Attendance Register Services
// =========================================================================
const LOCAL_ATTENDANCE_KEY = 'hwhs_attendance_records_v1';

export function buildAttendanceRecordId(
  date: string,
  classGrade: string,
  academicSession: string,
  term: string
): string {
  const clean = (s: string) =>
    (s || '')
      .trim()
      .replace(/[^a-zA-Z0-9]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 40);
  return `att_${clean(date)}_${clean(classGrade)}_${clean(academicSession)}_${clean(term)}`;
}

function readLocalAttendanceRecords(): AttendanceRecord[] {
  try {
    const raw = localStorage.getItem(LOCAL_ATTENDANCE_KEY);
    return raw ? (JSON.parse(raw) as AttendanceRecord[]) : [];
  } catch {
    return [];
  }
}

function writeLocalAttendanceRecords(list: AttendanceRecord[]) {
  try {
    localStorage.setItem(LOCAL_ATTENDANCE_KEY, JSON.stringify(list));
    window.dispatchEvent(new CustomEvent('attendanceUpdated'));
  } catch {}
}

const attendanceFetchCache = new Map<string, number>();

export async function fetchAttendanceRecords(
  classGrade?: string,
  academicSession?: string,
  term?: string,
  forceServer = false
): Promise<AttendanceRecord[]> {
  const map = new Map<string, AttendanceRecord>();
  const allLocal = readLocalAttendanceRecords();
  allLocal.forEach(r => map.set(r.id, r));

  const normClass = normalizeClassCode(classGrade) || '*';

  const matchesAttFilter = (r: AttendanceRecord) => {
    if (classGrade && normalizeClassCode(r.classGrade) !== normClass) return false;
    if (academicSession && r.academicSession !== academicSession) return false;
    if (term && r.term !== term) return false;
    return true;
  };

  const pickNewerAtt = (existing: AttendanceRecord | undefined, incoming: AttendanceRecord): AttendanceRecord => {
    if (!existing) return incoming;
    return getEntityTimestampMs(incoming as unknown as Record<string, unknown>) >=
      getEntityTimestampMs(existing as unknown as Record<string, unknown>)
      ? incoming
      : existing;
  };

  try {
    const sqlRecords = await fetchPortalEntitiesFromCloudSql<AttendanceRecord>('attendance_records', getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlRecords)) {
      sqlRecords.forEach(r => {
        if (!r?.id) return;
        map.set(r.id, pickNewerAtt(map.get(r.id), r));
      });
      writeLocalAttendanceRecords(Array.from(map.values()));
    } else {
      const lastFetched = attendanceFetchCache.get(normClass) || 0;
      const shouldFetchFs = (forceServer || Date.now() - lastFetched > 120_000) && !isFirestoreQuotaExhausted();
      if (shouldFetchFs) {
        const variants = classGrade ? expandClassGradeVariants(classGrade) : [];
        const q =
          variants.length === 1
            ? query(collection(db, 'attendance_records'), where('classGrade', '==', variants[0]), limit(250))
            : variants.length > 1
            ? query(collection(db, 'attendance_records'), where('classGrade', 'in', variants), limit(250))
            : query(collection(db, 'attendance_records'), limit(500));
        const snap = await (forceServer ? getDocsServerWithFallback(q, 3500) : getDocs(q)).catch(err => {
          reportFirestoreQuotaIfNeeded(err);
          return null;
        });
        if (snap) {
          snap.forEach(d => {
            const rec = { id: d.id, ...d.data() } as AttendanceRecord;
            map.set(d.id, pickNewerAtt(map.get(d.id), rec));
          });
          attendanceFetchCache.set(normClass, Date.now());
          writeLocalAttendanceRecords(Array.from(map.values()));
        }
      }
    }
  } catch (err) {
    reportFirestoreQuotaIfNeeded(err);
  }

  return Array.from(map.values())
    .filter(matchesAttFilter)
    .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
}

export async function saveAttendanceRecord(record: AttendanceRecord): Promise<AttendanceRecord> {
  const clean = sanitizeFirestoreData<AttendanceRecord>({
    ...record,
    id: record.id || buildAttendanceRecordId(record.date, record.classGrade, record.academicSession, record.term),
    updatedAt: new Date().toISOString()
  });
  const fsPayload = toFirestoreSafeEntityPayload('attendance_records', clean as unknown as Record<string, unknown>, {
    omitEmptySecrets: false
  });
  stageEntityForFirestoreSync('attendance_records', clean.id, fsPayload);

  const local = readLocalAttendanceRecords();
  const idx = local.findIndex(r => r.id === clean.id);
  if (idx >= 0) local[idx] = clean;
  else local.unshift(clean);
  attendanceFetchCache.clear();
  writeLocalAttendanceRecords(local);
  broadcastEntitySync('attendanceUpdated', 'ATTENDANCE_UPDATED', { recordId: clean.id });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'attendance_records',
    [clean as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const writeMirror = () =>
    setDoc(doc(db, 'attendance_records', clean.id), fsPayload, { merge: true }).then(() => {
      clearEntityFromFirestoreOutbox('attendance_records', clean.id, clean.updatedAt);
    });

  if (sqlSaved) {
    runFirestoreMirrorBackground(writeMirror, OperationType.WRITE, `attendance_records/${clean.id}`);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(writeMirror(), OperationType.WRITE, `attendance_records/${clean.id}`, 3000);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving attendance record');
  }
  return clean;
}

export function subscribeAttendanceRecords(
  callback: (records: AttendanceRecord[]) => void,
  classGradeFilter?: string
): () => void {
  const normFilter = normalizeClassCode(classGradeFilter);
  const filterList = (list: AttendanceRecord[]) =>
    (normFilter ? list.filter(r => normalizeClassCode(r.classGrade) === normFilter) : list)
      .sort((a, b) => (b.date || '').localeCompare(a.date || ''));

  callback(filterList(readLocalAttendanceRecords()));

  const hasSqlToken = Boolean(getStoredPortalApiToken());
  const refreshFromSql = () => {
    if (!getStoredPortalApiToken()) return;
    void fetchAttendanceRecords(classGradeFilter).then(list => callback(filterList(list))).catch(() => {});
  };

  let unsub: (() => void) | undefined;
  if (hasSqlToken) {
    refreshFromSql();
  } else if (!isFirestoreQuotaExhausted()) {
    const variants = classGradeFilter ? expandClassGradeVariants(classGradeFilter) : [];
    const q =
      variants.length === 1
        ? query(collection(db, 'attendance_records'), where('classGrade', '==', variants[0]), limit(250))
        : variants.length > 1
        ? query(collection(db, 'attendance_records'), where('classGrade', 'in', variants), limit(250))
        : query(collection(db, 'attendance_records'), limit(500));

    unsub = attachGuardedSnapshot(() =>
      onSnapshot(
        q,
        snap => {
          const map = new Map<string, AttendanceRecord>();
          if (normFilter) {
            readLocalAttendanceRecords().forEach(r => map.set(r.id, r));
          }
          snap.forEach(d => map.set(d.id, { id: d.id, ...d.data() } as AttendanceRecord));
          const allList = Array.from(map.values()).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
          writeLocalAttendanceRecords(allList);
          callback(filterList(allList));
        },
        err => {
          reportFirestoreQuotaIfNeeded(err);
        }
      )
    );
  }

  const onLocal = (ev?: Event) => {
    const detail = (ev as CustomEvent<{ fromSse?: boolean }> | undefined)?.detail;
    if (detail?.fromSse && getStoredPortalApiToken()) {
      refreshFromSql();
    } else {
      callback(filterList(readLocalAttendanceRecords()));
    }
  };
  window.addEventListener('attendanceUpdated', onLocal);
  return () => {
    if (unsub) unsub();
    window.removeEventListener('attendanceUpdated', onLocal);
  };
}

// =========================================================================
// Feature #4B: Weekly Class Timetable Services
// =========================================================================
const LOCAL_TIMETABLES_KEY = 'hwhs_class_timetables_v1';

export function buildTimetableId(classGrade: string, academicSession: string, term: string): string {
  const clean = (s: string) =>
    (s || '')
      .trim()
      .replace(/[^a-zA-Z0-9]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 40);
  return `tt_${clean(classGrade)}_${clean(academicSession)}_${clean(term)}`;
}

function readLocalTimetables(): ClassTimetable[] {
  try {
    const raw = localStorage.getItem(LOCAL_TIMETABLES_KEY);
    return raw ? (JSON.parse(raw) as ClassTimetable[]) : [];
  } catch {
    return [];
  }
}

function writeLocalTimetables(list: ClassTimetable[]) {
  try {
    localStorage.setItem(LOCAL_TIMETABLES_KEY, JSON.stringify(list));
    window.dispatchEvent(new CustomEvent('timetablesUpdated'));
  } catch {}
}

const timetableFetchCache = new Map<string, number>();

export async function fetchClassTimetables(
  classGrade?: string,
  academicSession?: string,
  term?: string,
  forceServer = false
): Promise<ClassTimetable[]> {
  const map = new Map<string, ClassTimetable>();
  readLocalTimetables().forEach(t => map.set(t.id, t));

  const normClass = normalizeClassCode(classGrade) || '*';

  const matchesTtFilter = (t: ClassTimetable) => {
    if (classGrade && normalizeClassCode(t.classGrade) !== normClass) return false;
    if (academicSession && t.academicSession !== academicSession) return false;
    if (term && t.term !== term) return false;
    return true;
  };

  const pickNewerTt = (existing: ClassTimetable | undefined, incoming: ClassTimetable): ClassTimetable => {
    if (!existing) return incoming;
    return getEntityTimestampMs(incoming as unknown as Record<string, unknown>) >=
      getEntityTimestampMs(existing as unknown as Record<string, unknown>)
      ? incoming
      : existing;
  };

  try {
    const sqlTimetables = await fetchPortalEntitiesFromCloudSql<ClassTimetable>('class_timetables', getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlTimetables)) {
      sqlTimetables.forEach(t => {
        if (!t?.id) return;
        map.set(t.id, pickNewerTt(map.get(t.id), t));
      });
      writeLocalTimetables(Array.from(map.values()));
    } else {
      const lastFetched = timetableFetchCache.get(normClass) || 0;
      const shouldFetchFs = (forceServer || Date.now() - lastFetched > 180_000) && !isFirestoreQuotaExhausted();
      if (shouldFetchFs) {
        const variants = classGrade ? expandClassGradeVariants(classGrade) : [];
        const q =
          variants.length === 1
            ? query(collection(db, 'class_timetables'), where('classGrade', '==', variants[0]), limit(50))
            : variants.length > 1
            ? query(collection(db, 'class_timetables'), where('classGrade', 'in', variants), limit(50))
            : query(collection(db, 'class_timetables'), limit(200));
        const snap = await (forceServer ? getDocsServerWithFallback(q, 3500) : getDocs(q)).catch(err => {
          reportFirestoreQuotaIfNeeded(err);
          return null;
        });
        if (snap) {
          snap.forEach(d => {
            const rec = { id: d.id, ...d.data() } as ClassTimetable;
            map.set(d.id, pickNewerTt(map.get(d.id), rec));
          });
          timetableFetchCache.set(normClass, Date.now());
          writeLocalTimetables(Array.from(map.values()));
        }
      }
    }
  } catch (err) {
    reportFirestoreQuotaIfNeeded(err);
  }

  return Array.from(map.values()).filter(matchesTtFilter);
}

export async function saveClassTimetable(timetable: ClassTimetable): Promise<ClassTimetable> {
  const clean = sanitizeFirestoreData<ClassTimetable>({
    ...timetable,
    id: timetable.id || buildTimetableId(timetable.classGrade, timetable.academicSession, timetable.term),
    updatedAt: new Date().toISOString()
  });
  const fsPayload = toFirestoreSafeEntityPayload('class_timetables', clean as unknown as Record<string, unknown>, {
    omitEmptySecrets: false
  });
  stageEntityForFirestoreSync('class_timetables', clean.id, fsPayload);

  const local = readLocalTimetables();
  const idx = local.findIndex(t => t.id === clean.id);
  if (idx >= 0) local[idx] = clean;
  else local.push(clean);
  timetableFetchCache.clear();
  writeLocalTimetables(local);
  broadcastEntitySync('timetablesUpdated', 'TIMETABLES_UPDATED', { timetableId: clean.id });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'class_timetables',
    [clean as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const writeMirror = () =>
    setDoc(doc(db, 'class_timetables', clean.id), fsPayload, { merge: true }).then(() => {
      clearEntityFromFirestoreOutbox('class_timetables', clean.id, clean.updatedAt);
    });

  if (sqlSaved) {
    runFirestoreMirrorBackground(writeMirror, OperationType.WRITE, `class_timetables/${clean.id}`);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(writeMirror(), OperationType.WRITE, `class_timetables/${clean.id}`, 3000);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving class timetable');
  }
  return clean;
}

export function subscribeClassTimetables(
  callback: (timetables: ClassTimetable[]) => void,
  classGradeFilter?: string
): () => void {
  const normFilter = normalizeClassCode(classGradeFilter);
  const filterList = (list: ClassTimetable[]) =>
    normFilter ? list.filter(t => normalizeClassCode(t.classGrade) === normFilter) : list;

  callback(filterList(readLocalTimetables()));

  const hasSqlToken = Boolean(getStoredPortalApiToken());
  const refreshFromSql = () => {
    if (!getStoredPortalApiToken()) return;
    void fetchClassTimetables(classGradeFilter).then(list => callback(filterList(list))).catch(() => {});
  };

  let unsub: (() => void) | undefined;
  if (hasSqlToken) {
    refreshFromSql();
  } else if (!isFirestoreQuotaExhausted()) {
    const variants = classGradeFilter ? expandClassGradeVariants(classGradeFilter) : [];
    const q =
      variants.length === 1
        ? query(collection(db, 'class_timetables'), where('classGrade', '==', variants[0]), limit(50))
        : variants.length > 1
        ? query(collection(db, 'class_timetables'), where('classGrade', 'in', variants), limit(50))
        : query(collection(db, 'class_timetables'), limit(200));

    unsub = attachGuardedSnapshot(() =>
      onSnapshot(
        q,
        snap => {
          const map = new Map<string, ClassTimetable>();
          if (normFilter) {
            readLocalTimetables().forEach(t => map.set(t.id, t));
          }
          snap.forEach(d => map.set(d.id, { id: d.id, ...d.data() } as ClassTimetable));
          const allList = Array.from(map.values());
          writeLocalTimetables(allList);
          callback(filterList(allList));
        },
        err => {
          reportFirestoreQuotaIfNeeded(err);
        }
      )
    );
  }
  const onLocal = (ev?: Event) => {
    const detail = (ev as CustomEvent<{ fromSse?: boolean }> | undefined)?.detail;
    if (detail?.fromSse && getStoredPortalApiToken()) {
      refreshFromSql();
    } else {
      callback(filterList(readLocalTimetables()));
    }
  };
  window.addEventListener('timetablesUpdated', onLocal);
  return () => {
    if (unsub) unsub();
    window.removeEventListener('timetablesUpdated', onLocal);
  };
}

// =========================================================================
// Feature #5: Bursary & School Fees Ledger Services
// =========================================================================
const LOCAL_FEES_KEY = 'hwhs_fee_records_v1';

export function buildFeeRecordId(studentId: string, academicSession: string, term: string): string {
  const clean = (s: string) =>
    (s || '')
      .trim()
      .replace(/[^a-zA-Z0-9]/g, '_')
      .replace(/_+/g, '_')
      .slice(0, 42);
  return `fee_${clean(studentId)}_${clean(academicSession)}_${clean(term)}`;
}

function readLocalFeeRecords(): FeeRecord[] {
  try {
    const raw = localStorage.getItem(LOCAL_FEES_KEY);
    return raw ? (JSON.parse(raw) as FeeRecord[]) : [];
  } catch {
    return [];
  }
}

function writeLocalFeeRecords(list: FeeRecord[]) {
  try {
    localStorage.setItem(LOCAL_FEES_KEY, JSON.stringify(list));
    window.dispatchEvent(new CustomEvent('feeRecordsUpdated'));
  } catch {}
}

const feeFetchCache = new Map<string, number>();

export async function fetchFeeRecords(
  academicSession?: string,
  term?: string,
  studentIdFilter?: string,
  forceServer = false
): Promise<FeeRecord[]> {
  const map = new Map<string, FeeRecord>();
  readLocalFeeRecords().forEach(r => map.set(r.id, r));

  const cacheKey = studentIdFilter || '*';

  const matchesFeeFilter = (r: FeeRecord) => {
    if (studentIdFilter && r.studentId !== studentIdFilter) return false;
    if (academicSession && r.academicSession !== academicSession) return false;
    if (term && r.term !== term) return false;
    return true;
  };

  const pickNewerFee = (existing: FeeRecord | undefined, incoming: FeeRecord): FeeRecord => {
    if (!existing) return incoming;
    return getEntityTimestampMs(incoming as unknown as Record<string, unknown>) >=
      getEntityTimestampMs(existing as unknown as Record<string, unknown>)
      ? incoming
      : existing;
  };

  try {
    const sqlFees = await fetchPortalEntitiesFromCloudSql<FeeRecord>('fee_records', getFirebaseIdToken).catch(() => null);
    if (Array.isArray(sqlFees)) {
      sqlFees.forEach(r => {
        if (!r?.id) return;
        map.set(r.id, pickNewerFee(map.get(r.id), r));
      });
      writeLocalFeeRecords(Array.from(map.values()));
    } else {
      const lastFetched = feeFetchCache.get(cacheKey) || 0;
      const shouldFetchFs = (forceServer || Date.now() - lastFetched > 120_000) && !isFirestoreQuotaExhausted();
      if (shouldFetchFs) {
        const q = studentIdFilter
          ? query(collection(db, 'fee_records'), where('studentId', '==', studentIdFilter), limit(50))
          : query(collection(db, 'fee_records'), limit(1500));
        const snap = await (forceServer ? getDocsServerWithFallback(q, 3500) : getDocs(q)).catch(err => {
          reportFirestoreQuotaIfNeeded(err);
          return null;
        });
        if (snap) {
          snap.forEach(d => {
            const rec = { id: d.id, ...d.data() } as FeeRecord;
            map.set(d.id, pickNewerFee(map.get(d.id), rec));
          });
          feeFetchCache.set(cacheKey, Date.now());
          writeLocalFeeRecords(Array.from(map.values()));
        }
      }
    }
  } catch (err) {
    reportFirestoreQuotaIfNeeded(err);
  }

  return Array.from(map.values())
    .filter(matchesFeeFilter)
    .sort((a, b) => (a.studentName || '').localeCompare(b.studentName || ''));
}

export async function saveFeeRecord(record: FeeRecord): Promise<FeeRecord> {
  const tuition = Math.max(0, Number(record.tuitionAmount) || 0);
  const other = Math.max(0, Number(record.otherFeesAmount) || 0);
  const discount = Math.max(0, Number(record.discountAmount) || 0);
  const totalBilled = Math.max(0, tuition + other - discount);
  const history = Array.isArray(record.paymentHistory) ? record.paymentHistory : [];
  const amountPaid =
    history.length > 0
      ? history.reduce((sum, p) => sum + Math.max(0, Number(p.amount) || 0), 0)
      : Math.max(0, Number(record.amountPaid) || 0);
  const balance = Math.max(0, totalBilled - amountPaid);
  const status: FeeRecord['status'] =
    record.status === 'waived' || (totalBilled === 0 && discount > 0)
      ? 'waived'
      : balance <= 0
      ? 'paid'
      : amountPaid > 0
      ? 'partial'
      : 'unpaid';

  const clean = sanitizeFirestoreData<FeeRecord>({
    ...record,
    id: record.id || buildFeeRecordId(record.studentId, record.academicSession, record.term),
    tuitionAmount: tuition,
    otherFeesAmount: other,
    discountAmount: discount,
    totalBilled,
    amountPaid,
    balance,
    status,
    paymentHistory: history,
    updatedAt: new Date().toISOString()
  });
  const fsPayload = toFirestoreSafeEntityPayload('fee_records', clean as unknown as Record<string, unknown>, {
    omitEmptySecrets: false
  });
  stageEntityForFirestoreSync('fee_records', clean.id, fsPayload);

  const local = readLocalFeeRecords();
  const idx = local.findIndex(r => r.id === clean.id);
  if (idx >= 0) local[idx] = clean;
  else local.push(clean);
  feeFetchCache.clear();
  writeLocalFeeRecords(local);
  broadcastEntitySync('feeRecordsUpdated', 'FEE_RECORDS_UPDATED', { feeId: clean.id });

  const sqlSaved = await savePortalEntitiesToCloudSql(
    'fee_records',
    [clean as unknown as { id: string } & Record<string, unknown>],
    getFirebaseIdToken
  ).catch(() => false);

  const writeMirror = () =>
    setDoc(doc(db, 'fee_records', clean.id), fsPayload, { merge: true }).then(() => {
      clearEntityFromFirestoreOutbox('fee_records', clean.id, clean.updatedAt);
    });

  if (sqlSaved) {
    runFirestoreMirrorBackground(writeMirror, OperationType.WRITE, `fee_records/${clean.id}`);
  } else {
    let fbSaved = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(writeMirror(), OperationType.WRITE, `fee_records/${clean.id}`, 3000);
        fbSaved = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlSaved, fbSaved, 'Saving fee record');
  }

  // Sync optional bursary result-withhold rule automatically onto Student profile
  if (clean.autoWithholdIfOwing !== undefined) {
    try {
      const shouldWithhold = Boolean(clean.autoWithholdIfOwing && clean.balance > 0 && clean.status !== 'waived');
      await updateStudentProfile(clean.studentId, {
        resultWithheld: shouldWithhold,
        withheldReason: shouldWithhold ? 'Pending bursary fees clearance' : ''
      });
    } catch {}
  }

  return clean;
}

export async function recordFeePayment(
  feeRecord: FeeRecord,
  paymentInput: Omit<FeePaymentEntry, 'id' | 'receiptNumber' | 'paidAt' | 'recordedBy'>,
  actorName: string
): Promise<FeeRecord> {
  const receiptSuffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  const datePart = new Date().toISOString().slice(2, 10).replace(/-/g, '');
  const entry: FeePaymentEntry = {
    id: `pay_${Date.now()}_${receiptSuffix.toLowerCase()}`,
    receiptNumber: `HWHS-RCP-${datePart}-${receiptSuffix}`,
    amount: Math.max(0, Number(paymentInput.amount) || 0),
    method: paymentInput.method,
    reference: (paymentInput.reference || '').trim(),
    note: (paymentInput.note || '').trim(),
    recordedBy: actorName,
    paidAt: new Date().toISOString()
  };

  const nextHistory = [...(feeRecord.paymentHistory || []), entry];
  const saved = await saveFeeRecord({
    ...feeRecord,
    paymentHistory: nextHistory,
    updatedBy: actorName
  });

  void recordSecurityAuditLog({
    actorId: actorName,
    actorName,
    actorRole: 'admin',
    action: 'Bursary Fee Payment Recorded',
    category: 'admin_policy',
    severity: 'info',
    targetLabel: `${saved.studentName} (${saved.admissionNumber})`,
    details: `Recorded NGN ${entry.amount.toLocaleString()} (${entry.method}) · Receipt ${entry.receiptNumber}. Remaining balance: NGN ${saved.balance.toLocaleString()}.`
  });

  return saved;
}

export async function deleteFeeRecord(feeId: string): Promise<void> {
  stageEntityDeleteForFirestoreSync('fee_records', [feeId]);
  const next = readLocalFeeRecords().filter(r => r.id !== feeId);
  feeFetchCache.clear();
  writeLocalFeeRecords(next);
  broadcastEntitySync('feeRecordsUpdated', 'FEE_RECORDS_UPDATED', { feeId, deleted: true });

  const sqlDeleted = await deletePortalEntityInCloudSql('fee_records', feeId, getFirebaseIdToken).catch(() => false);
  const fsDel = () =>
    deleteDoc(doc(db, 'fee_records', feeId)).then(() => {
      clearEntityDeleteFromFirestoreOutbox('fee_records', [feeId]);
    });

  if (sqlDeleted) {
    runFirestoreMirrorBackground(fsDel, OperationType.DELETE, `fee_records/${feeId}`);
  } else {
    let fbDeleted = false;
    if (!getStoredPortalApiToken() && isClientOnline() && !isFirestoreQuotaExhausted()) {
      try {
        await commitFirestoreFast(fsDel(), OperationType.DELETE, `fee_records/${feeId}`);
        fbDeleted = true;
      } catch {}
    }
    assertSqlPrimaryWriteSuccess(sqlDeleted, fbDeleted, 'Deleting fee record');
  }
}

export function subscribeFeeRecords(
  callback: (records: FeeRecord[]) => void,
  studentIdFilter?: string
): () => void {
  const filterList = (list: FeeRecord[]) =>
    (studentIdFilter ? list.filter(r => r.studentId === studentIdFilter) : list)
      .sort((a, b) => (a.studentName || '').localeCompare(b.studentName || ''));

  callback(filterList(readLocalFeeRecords()));

  const hasSqlToken = Boolean(getStoredPortalApiToken());
  const refreshFromSql = () => {
    if (!getStoredPortalApiToken()) return;
    void fetchFeeRecords(undefined, undefined, studentIdFilter).then(list => callback(filterList(list))).catch(() => {});
  };

  let unsub: (() => void) | undefined;
  if (hasSqlToken) {
    refreshFromSql();
  } else if (!isFirestoreQuotaExhausted()) {
    const q = studentIdFilter
      ? query(collection(db, 'fee_records'), where('studentId', '==', studentIdFilter), limit(50))
      : query(collection(db, 'fee_records'), limit(1500));

    unsub = attachGuardedSnapshot(() =>
      onSnapshot(
        q,
        snap => {
          const map = new Map<string, FeeRecord>();
          if (studentIdFilter) {
            readLocalFeeRecords().forEach(r => map.set(r.id, r));
          }
          snap.forEach(d => map.set(d.id, { id: d.id, ...d.data() } as FeeRecord));
          const allList = Array.from(map.values()).sort((a, b) => (a.studentName || '').localeCompare(b.studentName || ''));
          writeLocalFeeRecords(allList);
          callback(filterList(allList));
        },
        err => {
          reportFirestoreQuotaIfNeeded(err);
        }
      )
    );
  }
  const onLocal = (ev?: Event) => {
    const detail = (ev as CustomEvent<{ fromSse?: boolean }> | undefined)?.detail;
    if (detail?.fromSse && getStoredPortalApiToken()) {
      refreshFromSql();
    } else {
      callback(filterList(readLocalFeeRecords()));
    }
  };
  window.addEventListener('feeRecordsUpdated', onLocal);
  return () => {
    if (unsub) unsub();
    window.removeEventListener('feeRecordsUpdated', onLocal);
  };
}

// =========================================================================
// Feature #6: Parent / Guardian Portal Authentication Services
// =========================================================================
const normalizePhoneDigits = (raw?: string): string => (raw || '').replace(/\D+/g, '');

export async function authenticateParentWithCredentials(
  studentIdentifier: string,
  guardianCredential: string
): Promise<{ success: boolean; ward?: Student; wards?: Student[]; error?: string }> {
  const cleanId = studentIdentifier.trim();
  const cleanCred = guardianCredential.trim();
  if (!cleanId) {
    return { success: false, error: "Please enter your child's Admission Number or Student Passcode." };
  }
  if (!cleanCred) {
    return { success: false, error: 'Please enter your Guardian PIN or Registered Guardian Phone Number.' };
  }

  const rateKey = `parent:${cleanId.toLowerCase()}`;
  const rate = checkLoginRateLimit(rateKey);
  if (!rate.allowed) {
    return {
      success: false,
      error: `Too many failed Guardian login attempts. Please wait ${rate.remainingSeconds} seconds.`
    };
  }

  const cleanUpper = cleanId.toUpperCase();
  const cleanLower = cleanId.toLowerCase();
  const deleted = getTombstoneSet(DELETED_STUDENTS_KEY);
  const candidateMap = new Map<string, Student>();

  const collect = (docId: string, rawData: Student) => {
    if (!docId || deleted.has(docId) || pendingStudentDeletes.has(docId)) return;
    const accessCode =
      rawData.accessCode && rawData.accessCode.trim() !== ''
        ? rawData.accessCode.trim().toUpperCase()
        : deriveDeterministicStudentAccessCode(docId);
    candidateMap.set(docId, pickNewerStudent(candidateMap.get(docId), { ...rawData, id: docId, accessCode }));
  };

  readLocalStudentsList().forEach(s => collect(s.id, s));
  pendingStudentSaves.forEach((ps, id) => collect(id, ps));

  const studentsCol = collection(db, 'students');
  const isOnline = typeof navigator === 'undefined' || navigator.onLine !== false;

  try {
    if (!isFirestoreQuotaExhausted()) {
      const targeted: Array<Promise<void>> = [];
      const qCode = query(studentsCol, where('accessCode', '==', cleanUpper));
      targeted.push(
        (isOnline ? getDocsServerWithFallback(qCode, 2500) : getDocs(qCode))
          .then(snap => snap.forEach(d => collect(d.id, d.data() as Student)))
          .catch(() => {})
      );

      Array.from(new Set([cleanId, cleanUpper])).forEach(adm => {
        const qAdm = query(studentsCol, where('admissionNumber', '==', adm));
        targeted.push(
          (isOnline ? getDocsServerWithFallback(qAdm, 2500) : getDocs(qAdm))
            .then(snap => snap.forEach(d => collect(d.id, d.data() as Student)))
            .catch(() => {})
        );
      });

      if (cleanId.includes('@')) {
        Array.from(new Set([cleanId, cleanLower])).forEach(em => {
          const qEm = query(studentsCol, where('parentEmail', '==', em));
          targeted.push(
            (isOnline ? getDocsServerWithFallback(qEm, 2500) : getDocs(qEm))
              .then(snap => snap.forEach(d => collect(d.id, d.data() as Student)))
              .catch(() => {})
          );
        });
      }

      await Promise.all(targeted);
    }
  } catch {}

  const findMatchingWards = (pool: Student[]): Student[] => {
    const nonSuspended = pool.filter(s => s.status !== 'suspended');
    const byEmail = cleanId.includes('@')
      ? nonSuspended.filter(s => (s.parentEmail || '').trim().toLowerCase() === cleanLower)
      : [];
    if (byEmail.length > 0) return byEmail;

    const byCode = nonSuspended.filter(s => (s.accessCode || '').trim().toUpperCase() === cleanUpper);
    if (byCode.length > 0) return byCode;

    const byAdm = nonSuspended.filter(s => (s.admissionNumber || '').trim().toUpperCase() === cleanUpper);
    if (byAdm.length > 0) return byAdm;

    return nonSuspended.filter(s => s.id.trim().toUpperCase() === cleanUpper);
  };

  let matchedList = findMatchingWards(Array.from(candidateMap.values()));
  if (matchedList.length === 0) {
    try {
      const fullRoster = await fetchStudents(undefined, false);
      fullRoster.forEach(s => collect(s.id, s));
      matchedList = findMatchingWards(Array.from(candidateMap.values()));
    } catch {}
  }

  if (matchedList.length === 0) {
    const suspendedMatch = Array.from(candidateMap.values()).find(
      s =>
        s.status === 'suspended' &&
        ((s.admissionNumber || '').trim().toUpperCase() === cleanUpper ||
          (s.accessCode || '').trim().toUpperCase() === cleanUpper)
    );
    if (suspendedMatch) {
      return {
        success: false,
        error: `Student profile for ${suspendedMatch.fullName} is currently suspended. Please contact school administration.`
      };
    }
    return {
      success: false,
      error: `No student record found matching "${cleanId}". Verify the Admission Number or Student Passcode.`
    };
  }

  const verifyCredentialForWard = async (
    ward: Student
  ): Promise<{ ok: boolean; needsPinHashUpgrade: boolean }> => {
    if (ward.parentPin && ward.parentPin.trim() !== '') {
      const pinCheck = await verifySecret(cleanCred, ward.parentPin);
      if (pinCheck.valid) {
        return { ok: true, needsPinHashUpgrade: pinCheck.needsMigration };
      }
      return { ok: false, needsPinHashUpgrade: false };
    }

    // Fallback when admin/student hasn't set a dedicated Guardian PIN yet:
    // accept registered Guardian/Parent Phone Number or (if looked up by Admission Number) Student Passcode
    const credDigits = normalizePhoneDigits(cleanCred);
    const parentDigits = normalizePhoneDigits(ward.parentPhone);
    const altDigits = normalizePhoneDigits(ward.phoneNumber);
    const phoneMatches = (storedDigits: string) => {
      if (credDigits.length < 7 || storedDigits.length < 7) return false;
      const tailCred = credDigits.slice(-10);
      const tailStored = storedDigits.slice(-10);
      return tailCred === tailStored || storedDigits.endsWith(credDigits) || credDigits.endsWith(storedDigits);
    };
    if (phoneMatches(parentDigits) || phoneMatches(altDigits)) {
      return { ok: true, needsPinHashUpgrade: false };
    }

    if (
      !cleanId.includes('@') &&
      ward.accessCode &&
      cleanUpper !== ward.accessCode.trim().toUpperCase() &&
      cleanCred.toUpperCase() === ward.accessCode.trim().toUpperCase()
    ) {
      return { ok: true, needsPinHashUpgrade: false };
    }

    return { ok: false, needsPinHashUpgrade: false };
  };

  let verifiedWard: Student | null = null;
  let needsUpgrade = false;
  for (const w of matchedList) {
    const res = await verifyCredentialForWard(w);
    if (res.ok) {
      verifiedWard = w;
      needsUpgrade = res.needsPinHashUpgrade;
      break;
    }
  }

  if (!verifiedWard) {
    const attempt = recordFailedLoginAttempt(rateKey);
    const primary = matchedList[0];
    void recordSecurityAuditLog({
      actorId: primary.id,
      actorName: primary.parentName || `Guardian (${primary.fullName})`,
      actorRole: 'parent',
      action: 'Parent Login Failed',
      category: 'auth',
      severity: attempt.locked ? 'critical' : 'warning',
      targetLabel: primary.admissionNumber,
      details: `Failed Guardian verification attempt #${attempt.failures} for ward ${primary.fullName}.`
    });
    const hasConfiguredPin = matchedList.some(w => Boolean(w.parentPin && w.parentPin.trim()));
    return {
      success: false,
      error: attempt.locked
        ? `Too many invalid Guardian attempts. Locked for ${attempt.remainingSeconds} seconds.`
        : hasConfiguredPin
        ? 'Incorrect Guardian PIN. Please verify the PIN configured on your ward profile.'
        : 'Verification failed. Enter the Guardian PIN, registered Parent Phone Number, or Student Passcode.'
    };
  }

  clearLoginRateLimit(rateKey);
  if (needsUpgrade) {
    updateStudentProfile(verifiedWard.id, { parentPin: cleanCred }).catch(() => {});
  }

  // If guardian signed in with parentEmail and has multiple linked wards, include them all
  const siblingWards =
    verifiedWard.parentEmail && verifiedWard.parentEmail.trim() !== ''
      ? Array.from(candidateMap.values()).filter(
          s =>
            s.status !== 'suspended' &&
            (s.parentEmail || '').trim().toLowerCase() === verifiedWard!.parentEmail!.trim().toLowerCase()
        )
      : [verifiedWard];

  const finalWards = siblingWards.length > 0 ? siblingWards : [verifiedWard];

  void recordSecurityAuditLog({
    actorId: verifiedWard.id,
    actorName: verifiedWard.parentName || `Guardian (${verifiedWard.fullName})`,
    actorRole: 'parent',
    action: 'Parent / Guardian Signed In',
    category: 'auth',
    severity: 'info',
    targetLabel: `${verifiedWard.fullName} (${verifiedWard.admissionNumber})`,
    details: `Guardian accessed Parent Portal for ${verifiedWard.fullName} (${verifiedWard.classGrade}).`
  });

  return { success: true, ward: verifiedWard, wards: finalWards };
}

export async function signInParentWithGoogle(): Promise<{
  success: boolean;
  ward?: Student;
  wards?: Student[];
  error?: string;
}> {
  try {
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    const cred = await signInWithPopup(auth, googleProvider);
    const email = (cred.user.email || '').trim().toLowerCase();
    if (!email || !cred.user.emailVerified) {
      await fbSignOut(auth).catch(() => {});
      return {
        success: false,
        error: 'A verified Google email address is required for Parent Portal sign-in.'
      };
    }

    const matchedMap = new Map<string, Student>();
    try {
      if (!isFirestoreQuotaExhausted()) {
        const qParent = query(collection(db, 'students'), where('parentEmail', '==', email));
        const snap = await getDocsServerWithFallback(qParent, 3000).catch(() => getDocsFromCache(qParent));
        snap.forEach(d => matchedMap.set(d.id, { ...(d.data() as Student), id: d.id }));
      }
    } catch {}

    if (matchedMap.size === 0) {
      const allStudents = await fetchStudents(undefined, false);
      allStudents.forEach(s => {
        if ((s.parentEmail || '').trim().toLowerCase() === email) {
          matchedMap.set(s.id, s);
        }
      });
    }

    const wards = Array.from(matchedMap.values()).filter(s => s.status !== 'suspended');
    if (wards.length === 0) {
      await fbSignOut(auth).catch(() => {});
      return {
        success: false,
        error: `Google account "${email}" is not linked as a Parent/Guardian email on any active student record yet.`
      };
    }

    const primary = wards[0];
    void recordSecurityAuditLog({
      actorId: email,
      actorName: primary.parentName || cred.user.displayName || 'Parent / Guardian',
      actorRole: 'parent',
      action: 'Parent Google OAuth Sign-In',
      category: 'auth',
      severity: 'info',
      targetLabel: wards.map(w => w.admissionNumber).join(', '),
      details: `Verified Parent Google Sign-In (${email}) linked to ${wards.length} ward(s).`
    });

    return { success: true, ward: primary, wards };
  } catch (err: any) {
    if (err?.code === 'auth/popup-closed-by-user') {
      return { success: false, error: 'Google sign-in popup closed.' };
    }
    return {
      success: false,
      error: err?.message || 'Parent Google Sign-In failed.'
    };
  }
}



