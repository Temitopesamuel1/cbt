import type {
  AdminUser,
  ExamAttempt,
  Question,
  ResultVerificationRecord,
  SchoolSettings,
  StaffMember,
  Student,
  StudentAssessmentRecord,
  StudentTermReportData
} from '../types/cbt';

const PORTAL_TOKEN_SESSION_KEY = 'hwhs_cloudsql_portal_token_v1';

export type FirebaseTokenGetter = () => Promise<string | null>;

let lastCloudSqlError: { message: string; status?: number; at: number } | null = null;

export function getLastCloudSqlError(): { message: string; status?: number; at: number } | null {
  if (!lastCloudSqlError) return null;
  if (Date.now() - lastCloudSqlError.at > 120_000) return null;
  return lastCloudSqlError;
}

export function clearLastCloudSqlError(): void {
  lastCloudSqlError = null;
}

function recordSqlError(message: string, status?: number): void {
  lastCloudSqlError = { message, status, at: Date.now() };
}

export function getStoredPortalApiToken(): string | null {
  try {
    if (typeof sessionStorage !== 'undefined') {
      const sTok = sessionStorage.getItem(PORTAL_TOKEN_SESSION_KEY);
      if (sTok) return sTok;
    }
    if (typeof localStorage !== 'undefined') {
      const lTok = localStorage.getItem(PORTAL_TOKEN_SESSION_KEY);
      if (lTok) {
        try {
          if (typeof sessionStorage !== 'undefined') {
            sessionStorage.setItem(PORTAL_TOKEN_SESSION_KEY, lTok);
          }
        } catch {}
        return lTok;
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function setStoredPortalApiToken(token: string | null): void {
  try {
    if (!token) {
      if (typeof sessionStorage !== 'undefined') sessionStorage.removeItem(PORTAL_TOKEN_SESSION_KEY);
      if (typeof localStorage !== 'undefined') localStorage.removeItem(PORTAL_TOKEN_SESSION_KEY);
    } else {
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(PORTAL_TOKEN_SESSION_KEY, token);
      if (typeof localStorage !== 'undefined') localStorage.setItem(PORTAL_TOKEN_SESSION_KEY, token);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('cloudSqlTokenChanged', { detail: { hasToken: Boolean(token) } }));
    }
  } catch {}
}

export function clearCloudSqlPortalSession(): void {
  setStoredPortalApiToken(null);
}

async function resolveBearerToken(getFirebaseToken: FirebaseTokenGetter): Promise<string | null> {
  const portalToken = getStoredPortalApiToken();
  if (portalToken) return portalToken;
  try {
    const fbToken = await getFirebaseToken();
    if (fbToken) return fbToken;
  } catch {}
  return null;
}

export async function hasCloudSqlPortalSession(getFirebaseToken: FirebaseTokenGetter): Promise<boolean> {
  const token = await resolveBearerToken(getFirebaseToken);
  return Boolean(token);
}

async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = 10000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export interface PortalSqlLoginResult {
  ok: boolean;
  httpStatus?: number;
  requiresPassword?: boolean;
  hasPassword?: boolean;
  error?: string;
  admin?: AdminUser;
  staff?: StaffMember;
  student?: Student;
}

export async function loginPortalToCloudSql(
  params: {
    role: 'admin' | 'teacher' | 'student';
    identifier: string;
    password?: string;
  },
  getFirebaseToken: FirebaseTokenGetter
): Promise<PortalSqlLoginResult> {
  try {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const fbToken = await getFirebaseToken().catch(() => null);
    if (fbToken) {
      headers['Authorization'] = `Bearer ${fbToken}`;
    }
    const res = await fetchWithTimeout('/api/portal/login', {
      method: 'POST',
      headers,
      body: JSON.stringify(params)
    });
    const data = (await res.json().catch(() => ({}))) as {
      token?: string;
      requiresPassword?: boolean;
      hasPassword?: boolean;
      error?: string;
      admin?: AdminUser;
      staff?: StaffMember;
      student?: Student;
    };
    if (!res.ok) {
      return {
        ok: false,
        httpStatus: res.status,
        requiresPassword: Boolean(data?.requiresPassword),
        error: data?.error
      };
    }
    if (data?.token) {
      setStoredPortalApiToken(data.token);
      return {
        ok: true,
        httpStatus: res.status,
        hasPassword: typeof data.hasPassword === 'boolean' ? data.hasPassword : undefined,
        admin: data.admin,
        staff: data.staff,
        student: data.student
      };
    }
    return {
      ok: Boolean(fbToken),
      httpStatus: res.status,
      hasPassword: typeof data.hasPassword === 'boolean' ? data.hasPassword : undefined,
      admin: data?.admin,
      staff: data?.staff,
      student: data?.student
    };
  } catch (err) {
    recordSqlError(err instanceof Error ? err.message : 'Unable to reach school authentication server.');
    return { ok: false };
  }
}

async function authedJsonFetch<T>(
  url: string,
  getFirebaseToken: FirebaseTokenGetter,
  init: RequestInit = {},
  timeoutMs = 10000
): Promise<T | null> {
  const token = await resolveBearerToken(getFirebaseToken);
  if (!token) return null;

  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  try {
    const res = await fetchWithTimeout(url, { ...init, headers }, timeoutMs);
    if (res.status === 401) {
      if (token.startsWith('hwhs_tok.')) {
        setStoredPortalApiToken(null);
      }
      recordSqlError('Portal session expired. Please sign in again.', 401);
      return null;
    }
    if (!res.ok) {
      const errBody = (await res.json().catch(() => ({}))) as { error?: string };
      recordSqlError(errBody.error || `Server returned status ${res.status}`, res.status);
      return null;
    }
    clearLastCloudSqlError();
    return (await res.json()) as T;
  } catch (err) {
    recordSqlError(err instanceof Error ? err.message : 'Network connection to school database failed.');
    return null;
  }
}

// =========================================================================
// Public Unauthenticated Endpoints (School Branding & QR Verification)
// =========================================================================
export async function fetchPublicSchoolSettingsFromCloudSql(): Promise<SchoolSettings | null> {
  try {
    const res = await fetchWithTimeout('/api/public/school-settings', { cache: 'no-store' }, 6000);
    if (!res.ok) return null;
    const data = (await res.json()) as { settings?: SchoolSettings; durable?: boolean };
    return data && data.durable === true && data.settings ? data.settings : null;
  } catch {
    return null;
  }
}

export async function fetchPublicResultVerificationFromCloudSql(
  verificationId: string
): Promise<ResultVerificationRecord | null> {
  try {
    const res = await fetchWithTimeout(
      `/api/public/result-verifications/${encodeURIComponent(verificationId)}`,
      { cache: 'no-store' },
      6000
    );
    if (!res.ok) return null;
    const data = (await res.json()) as { record?: ResultVerificationRecord | null; durable?: boolean };
    return data && data.durable === true && data.record ? data.record : null;
  } catch {
    return null;
  }
}

// =========================================================================
// Continuous Assessment (CA) & Term Reports
// =========================================================================
export async function fetchCaRecordsFromCloudSql(
  filters: {
    classGrade?: string;
    studentId?: string;
    admissionNumber?: string;
    subjectId?: string;
    academicSession?: string;
    term?: string;
  },
  getFirebaseToken: FirebaseTokenGetter
): Promise<StudentAssessmentRecord[] | null> {
  const params = new URLSearchParams();
  if (filters.classGrade) params.set('classGrade', filters.classGrade);
  if (filters.studentId) params.set('studentId', filters.studentId);
  if (filters.admissionNumber) params.set('admissionNumber', filters.admissionNumber);
  if (filters.subjectId) params.set('subjectId', filters.subjectId);
  if (filters.academicSession) params.set('academicSession', filters.academicSession);
  if (filters.term) params.set('term', filters.term);
  const qs = params.toString();
  const data = await authedJsonFetch<{ records?: StudentAssessmentRecord[]; durable?: boolean }>(
    `/api/ca-records${qs ? `?${qs}` : ''}`,
    getFirebaseToken
  );
  return data && data.durable === true && Array.isArray(data.records) ? data.records : null;
}

export interface ClassAverageSummaryPayload {
  classGrade: string;
  classAverage: number;
  classAverageLabel: string;
  scoredStudentCount: number;
  totalStudentsInClass: number;
  durable?: boolean;
}

export async function fetchClassAverageSummaryFromCloudSql(
  filters: {
    classGrade: string;
    academicSession?: string;
    term?: string;
  },
  getFirebaseToken: FirebaseTokenGetter
): Promise<ClassAverageSummaryPayload | null> {
  if (!filters.classGrade?.trim()) return null;
  const params = new URLSearchParams();
  params.set('classGrade', filters.classGrade.trim());
  if (filters.academicSession?.trim()) params.set('academicSession', filters.academicSession.trim());
  if (filters.term?.trim()) params.set('term', filters.term.trim());
  const data = await authedJsonFetch<ClassAverageSummaryPayload>(
    `/api/ca-records/class-summary?${params.toString()}`,
    getFirebaseToken
  );
  return data && data.durable === true && typeof data.classAverage === 'number' ? data : null;
}

export async function saveCaRecordsToCloudSql(
  records: Array<Partial<StudentAssessmentRecord> & { id: string }>,
  getFirebaseToken: FirebaseTokenGetter
): Promise<StudentAssessmentRecord[] | null> {
  if (!records || records.length === 0) return null;
  const data = await authedJsonFetch<{ records?: StudentAssessmentRecord[]; durable?: boolean }>(
    '/api/ca-records/batch',
    getFirebaseToken,
    {
      method: 'POST',
      body: JSON.stringify({ records })
    },
    15000
  );
  return data && data.durable === true && Array.isArray(data.records) ? data.records : null;
}

export async function deleteCaRecordInCloudSql(
  recordId: string,
  getFirebaseToken: FirebaseTokenGetter
): Promise<boolean> {
  const data = await authedJsonFetch<{ ok?: boolean; durable?: boolean }>(
    `/api/ca-records/${encodeURIComponent(recordId)}`,
    getFirebaseToken,
    { method: 'DELETE' }
  );
  return Boolean(data?.ok && data?.durable === true);
}

export async function fetchTermReportsFromCloudSql(
  filters: {
    classGrade?: string;
    studentId?: string;
    admissionNumber?: string;
    academicSession?: string;
    term?: string;
  },
  getFirebaseToken: FirebaseTokenGetter
): Promise<StudentTermReportData[] | null> {
  const params = new URLSearchParams();
  if (filters.classGrade) params.set('classGrade', filters.classGrade);
  if (filters.studentId) params.set('studentId', filters.studentId);
  if (filters.admissionNumber) params.set('admissionNumber', filters.admissionNumber);
  if (filters.academicSession) params.set('academicSession', filters.academicSession);
  if (filters.term) params.set('term', filters.term);
  const qs = params.toString();
  const data = await authedJsonFetch<{ reports?: StudentTermReportData[]; durable?: boolean }>(
    `/api/term-reports${qs ? `?${qs}` : ''}`,
    getFirebaseToken
  );
  return data && data.durable === true && Array.isArray(data.reports) ? data.reports : null;
}

export async function saveTermReportsToCloudSql(
  reports: StudentTermReportData[],
  getFirebaseToken: FirebaseTokenGetter
): Promise<boolean> {
  if (!reports || reports.length === 0) return false;
  const data = await authedJsonFetch<{ savedCount?: number; durable?: boolean }>(
    '/api/term-reports/batch',
    getFirebaseToken,
    {
      method: 'POST',
      body: JSON.stringify({ reports })
    },
    15000
  );
  return Boolean(data && data.durable === true && typeof data.savedCount === 'number');
}

// =========================================================================
// Exam Questions & Live Attempts
// =========================================================================
export async function fetchQuestionsFromCloudSql(
  examId: string,
  getFirebaseToken: FirebaseTokenGetter
): Promise<Question[] | null> {
  if (!examId) return null;
  const data = await authedJsonFetch<{ questions?: Question[]; durable?: boolean }>(
    `/api/portal/questions/${encodeURIComponent(examId)}`,
    getFirebaseToken
  );
  return data && data.durable === true && Array.isArray(data.questions) ? data.questions : null;
}

export async function saveQuestionsToCloudSql(
  examId: string,
  questions: Question[],
  replaceExisting: boolean,
  getFirebaseToken: FirebaseTokenGetter
): Promise<Question[] | null> {
  if (!examId) return null;
  const data = await authedJsonFetch<{ questions?: Question[]; durable?: boolean }>(
    `/api/portal/questions/${encodeURIComponent(examId)}/batch`,
    getFirebaseToken,
    {
      method: 'POST',
      body: JSON.stringify({ questions, replaceExisting })
    },
    15000
  );
  return data && data.durable === true && Array.isArray(data.questions) ? data.questions : null;
}

export async function deleteQuestionInCloudSql(
  examId: string,
  questionId: string,
  getFirebaseToken: FirebaseTokenGetter
): Promise<boolean> {
  if (!examId || !questionId) return false;
  const data = await authedJsonFetch<{ ok?: boolean; durable?: boolean }>(
    `/api/portal/questions/${encodeURIComponent(examId)}/${encodeURIComponent(questionId)}`,
    getFirebaseToken,
    { method: 'DELETE' }
  );
  return Boolean(data?.ok && data?.durable === true);
}

export async function fetchAttemptsFromCloudSql(
  filters: { examId?: string; studentId?: string; attemptId?: string },
  getFirebaseToken: FirebaseTokenGetter
): Promise<ExamAttempt[] | null> {
  const params = new URLSearchParams();
  if (filters.examId) params.set('examId', filters.examId);
  if (filters.studentId) params.set('studentId', filters.studentId);
  if (filters.attemptId) params.set('attemptId', filters.attemptId);
  const qs = params.toString();
  const data = await authedJsonFetch<{ attempts?: ExamAttempt[]; durable?: boolean }>(
    `/api/portal/attempts${qs ? `?${qs}` : ''}`,
    getFirebaseToken
  );
  return data && data.durable === true && Array.isArray(data.attempts) ? data.attempts : null;
}

export async function fetchAttemptByIdFromCloudSql(
  attemptId: string,
  getFirebaseToken: FirebaseTokenGetter
): Promise<ExamAttempt | null> {
  if (!attemptId) return null;
  const data = await authedJsonFetch<{ attempt?: ExamAttempt | null; durable?: boolean }>(
    `/api/portal/attempts/${encodeURIComponent(attemptId)}`,
    getFirebaseToken
  );
  return data && data.durable === true ? data.attempt || null : null;
}

export async function saveAttemptToCloudSql(
  attemptId: string,
  attempt: Partial<ExamAttempt>,
  getFirebaseToken: FirebaseTokenGetter
): Promise<ExamAttempt | null> {
  if (!attemptId) return null;
  const data = await authedJsonFetch<{ attempt?: ExamAttempt; durable?: boolean }>(
    `/api/portal/attempts/${encodeURIComponent(attemptId)}`,
    getFirebaseToken,
    {
      method: 'POST',
      body: JSON.stringify({ attempt })
    }
  );
  return data && data.durable === true && data.attempt ? data.attempt : null;
}

// =========================================================================
// Portal Entity Collections
// =========================================================================
export type PortalEntityCollection =
  | 'admins'
  | 'staff'
  | 'students'
  | 'subjects'
  | 'classes'
  | 'examinations'
  | 'submissions'
  | 'settings'
  | 'lesson_notes'
  | 'attendance_records'
  | 'class_timetables'
  | 'fee_records'
  | 'result_verifications'
  | 'security_audit_logs'
  | 'chat_messages'
  | 'chat_presence';

export async function fetchPortalEntitiesFromCloudSql<T>(
  collection: PortalEntityCollection,
  getFirebaseToken: FirebaseTokenGetter
): Promise<T[] | null> {
  const data = await authedJsonFetch<{ items?: T[]; durable?: boolean }>(
    `/api/portal/entities/${collection}`,
    getFirebaseToken
  );
  return data && data.durable === true && Array.isArray(data.items) ? data.items : null;
}

export async function fetchPortalEntityByIdFromCloudSql<T>(
  collection: PortalEntityCollection,
  entityId: string,
  getFirebaseToken: FirebaseTokenGetter
): Promise<T | null> {
  const data = await authedJsonFetch<{ items?: T[]; durable?: boolean }>(
    `/api/portal/entities/${collection}?id=${encodeURIComponent(entityId)}`,
    getFirebaseToken
  );
  if (!data || data.durable !== true || !Array.isArray(data.items)) return null;
  return data.items[0] || null;
}

export async function savePortalEntitiesToCloudSql(
  collection: PortalEntityCollection,
  items: Array<{ id: string } & Record<string, unknown>>,
  getFirebaseToken: FirebaseTokenGetter
): Promise<boolean> {
  if (!items || items.length === 0) return false;
  const data = await authedJsonFetch<{ savedCount?: number; durable?: boolean }>(
    `/api/portal/entities/${collection}/batch`,
    getFirebaseToken,
    {
      method: 'POST',
      body: JSON.stringify({ items })
    },
    15000
  );
  return Boolean(data && data.durable === true && typeof data.savedCount === 'number');
}

export async function deletePortalEntityInCloudSql(
  collection: PortalEntityCollection,
  id: string,
  getFirebaseToken: FirebaseTokenGetter
): Promise<boolean> {
  const data = await authedJsonFetch<{ ok?: boolean; durable?: boolean }>(
    `/api/portal/entities/${collection}/${encodeURIComponent(id)}`,
    getFirebaseToken,
    { method: 'DELETE' }
  );
  return Boolean(data?.ok && data?.durable === true);
}

// =========================================================================
// Shared Singleton SSE Client (Real-time cross-device notifications)
// =========================================================================
export interface PortalSseEvent {
  type: string;
  scopeId?: string;
  ts?: number;
}

type SseListener = (ev: PortalSseEvent) => void;
const sseListeners = new Set<SseListener>();
let sharedEventSource: EventSource | null = null;
let sharedEventToken: string | null = null;
let sseReconnectTimer: number | null = null;
let sseInitializedListeners = false;

function stopSharedSse(): void {
  if (sseReconnectTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  if (sharedEventSource) {
    try {
      sharedEventSource.close();
    } catch {}
    sharedEventSource = null;
    sharedEventToken = null;
  }
}

function ensureSharedSseConnected(): void {
  if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
  if (sseListeners.size === 0) {
    stopSharedSse();
    return;
  }
  const token = getStoredPortalApiToken();
  if (!token) {
    stopSharedSse();
    return;
  }
  if (sharedEventSource && sharedEventToken === token && sharedEventSource.readyState !== EventSource.CLOSED) {
    return;
  }
  stopSharedSse();

  sharedEventToken = token;
  const es = new EventSource(`/api/portal/events?token=${encodeURIComponent(token)}`);
  sharedEventSource = es;

  es.addEventListener('portal_update', (rawEvent: MessageEvent) => {
    try {
      const parsed = JSON.parse(rawEvent.data || '{}') as PortalSseEvent;
      sseListeners.forEach(listener => {
        try {
          listener(parsed);
        } catch {}
      });
    } catch {}
  });

  es.onerror = () => {
    if (sharedEventSource === es && es.readyState === EventSource.CLOSED) {
      stopSharedSse();
      if (sseListeners.size > 0 && sseReconnectTimer === null) {
        sseReconnectTimer = window.setTimeout(() => {
          sseReconnectTimer = null;
          ensureSharedSseConnected();
        }, 4000);
      }
    }
  };
}

export function subscribeCloudSqlPortalEvents(
  types: string[],
  onEvent: (ev: PortalSseEvent) => void
): () => void {
  if (typeof window === 'undefined') return () => {};

  if (!sseInitializedListeners) {
    sseInitializedListeners = true;
    window.addEventListener('cloudSqlTokenChanged', () => {
      ensureSharedSseConnected();
    });
    window.addEventListener('online', () => {
      ensureSharedSseConnected();
    });
  }

  const typeSet = new Set(types);
  const wrapped: SseListener = (ev) => {
    if (typeSet.size === 0 || typeSet.has(ev.type)) {
      onEvent(ev);
    }
  };
  sseListeners.add(wrapped);
  ensureSharedSseConnected();

  return () => {
    sseListeners.delete(wrapped);
    if (sseListeners.size === 0) {
      stopSharedSse();
    }
  };
}

