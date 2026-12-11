import type { AdminUser, StaffMember, Student, StudentAssessmentRecord, StudentTermReportData } from '../types/cbt';

const PORTAL_TOKEN_SESSION_KEY = 'hwhs_cloudsql_portal_token_v1';

export type FirebaseTokenGetter = () => Promise<string | null>;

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
  timeoutMs = 7000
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
  } catch {
    return { ok: false };
  }
}

async function authedJsonFetch<T>(
  url: string,
  getFirebaseToken: FirebaseTokenGetter,
  init: RequestInit = {},
  timeoutMs = 7000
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
      // Clear stale portal token on explicit 401
      if (token.startsWith('hwhs_tok.')) {
        setStoredPortalApiToken(null);
      }
      return null;
    }
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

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
    12000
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
    12000
  );
  return Boolean(data && data.durable === true && typeof data.savedCount === 'number');
}

export async function fetchPortalEntitiesFromCloudSql<T>(
  collection:
    | 'admins'
    | 'staff'
    | 'students'
    | 'subjects'
    | 'classes'
    | 'examinations'
    | 'submissions'
    | 'settings',
  getFirebaseToken: FirebaseTokenGetter
): Promise<T[] | null> {
  const data = await authedJsonFetch<{ items?: T[]; durable?: boolean }>(
    `/api/portal/entities/${collection}`,
    getFirebaseToken
  );
  return data && data.durable === true && Array.isArray(data.items) ? data.items : null;
}

export async function savePortalEntitiesToCloudSql(
  collection:
    | 'admins'
    | 'staff'
    | 'students'
    | 'subjects'
    | 'classes'
    | 'examinations'
    | 'submissions'
    | 'settings',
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
    12000
  );
  return Boolean(data && data.durable === true && typeof data.savedCount === 'number');
}

export async function deletePortalEntityInCloudSql(
  collection:
    | 'admins'
    | 'staff'
    | 'students'
    | 'subjects'
    | 'classes'
    | 'examinations'
    | 'submissions'
    | 'settings',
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
