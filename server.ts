import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import {
  DEFAULT_ADMINS,
  DEFAULT_SCHOOL_CLASSES,
  DEFAULT_SCHOOL_SETTINGS,
  DEFAULT_STAFF,
  DEFAULT_STUDENTS,
  DEFAULT_SUBJECTS
} from './src/data/initialSchoolData.ts';
import {
  countAllPortalEntities,
  getOrCreateUser,
  hashSecretServer,
  markAllExamQuestionsDeleted,
  markCaRecordDeleted,
  markExamQuestionDeleted,
  markPortalEntityDeleted,
  queryCaRecords,
  queryExamAttempts,
  queryExamQuestions,
  queryPortalEntities,
  queryPortalEntityById,
  queryTermReports,
  upsertCaRecordsBatch,
  upsertExamAttempt,
  upsertExamQuestionsBatch,
  upsertPortalEntities,
  upsertTermReportsBatch,
  verifySecretServer
} from './src/db/portalStore.ts';
import { getStorageHealth, isSqlConfigured } from './src/db/index.ts';
import { adminAuth } from './src/lib/firebase-admin.ts';
import {
  requirePortalAuth,
  signPortalSessionToken,
  verifyPortalSessionToken,
  type AuthRequest,
  type PortalActor
} from './src/middleware/auth.ts';
import {
  deriveDeterministicStudentAccessCode,
  type AdminUser,
  type ExamAttempt,
  type Examination,
  type Question,
  type SchoolSettings,
  type StaffMember,
  type Student,
  type StudentAssessmentRecord,
  type StudentTermReportData,
  type Subject
} from './src/types/cbt.ts';
import { computeClassAssessmentStats } from './src/utils/resultCalculations.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '15mb' }));

const ALLOWED_COLLECTIONS = new Set([
  'admins',
  'staff',
  'students',
  'subjects',
  'classes',
  'examinations',
  'submissions',
  'settings',
  'lesson_notes',
  'attendance_records',
  'class_timetables',
  'fee_records',
  'result_verifications',
  'security_audit_logs',
  'chat_messages',
  'chat_presence'
]);

// =========================================================================
// Lightweight Real-Time SSE Event Broadcaster (zero external cost)
// =========================================================================
interface SseClient {
  res: express.Response;
  actor: PortalActor;
}
const sseClients = new Set<SseClient>();

function emitPortalEvent(type: string, scopeId = ''): void {
  if (sseClients.size === 0) return;
  const payload = JSON.stringify({ type, scopeId, ts: Date.now() });
  const frame = `event: portal_update\ndata: ${payload}\n\n`;
  sseClients.forEach(client => {
    try {
      client.res.write(frame);
    } catch {
      sseClients.delete(client);
    }
  });
}

setInterval(() => {
  if (sseClients.size === 0) return;
  sseClients.forEach(client => {
    try {
      client.res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      sseClients.delete(client);
    }
  });
}, 25_000).unref();

// Liveness/startup health check endpoint for Cloud Run; DB durability is enforced on /api/health/storage
// (and on /healthz only when REQUIRE_DURABLE_STORAGE=true is explicitly enabled).
app.get('/healthz', async (_req, res) => {
  if (process.env.REQUIRE_DURABLE_STORAGE === 'true') {
    const storage = await getStorageHealth();
    if (!storage.durable) {
      res.status(503).json({ ok: false, reason: 'durable_database_unavailable' });
      return;
    }
  }
  res.status(200).send('OK');
});

app.get('/api/health/storage', async (_req, res) => {
  const storage = await getStorageHealth();
  res.setHeader('Cache-Control', 'no-store');
  res.status(storage.durable ? 200 : 503).json({ ok: storage.durable, ...storage });
});

app.get('/api/portal/events', async (req, res) => {
  const authHeader = req.headers.authorization;
  const queryToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
  const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : '';
  const token = queryToken || bearer;

  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Missing SSE session token' });
    return;
  }

  let actor: PortalActor | null = verifyPortalSessionToken(token);
  if (!actor) {
    try {
      const decoded = await adminAuth.verifyIdToken(token);
      actor = {
        uid: decoded.uid,
        role: 'firebase',
        actorId: decoded.uid,
        email: decoded.email
      };
    } catch {
      actor = null;
    }
  }

  if (!actor) {
    res.status(401).json({ error: 'Unauthorized: Invalid SSE session token' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const client: SseClient = { res, actor };
  sseClients.add(client);
  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);

  req.on('close', () => {
    sseClients.delete(client);
  });
});

// =========================================================================
// Public Read-Only Endpoints (School Settings & QR Result Verification)
// =========================================================================
app.get('/api/public/school-settings', async (_req, res) => {
  try {
    await ensureDefaultCollectionSeeded('settings');
    const stored = await queryPortalEntityById<Record<string, unknown>>('settings', 'school');
    const settings = stored
      ? { ...DEFAULT_SCHOOL_SETTINGS, ...stored }
      : { ...DEFAULT_SCHOOL_SETTINGS };
    delete (settings as Record<string, unknown>).id;
    res.setHeader('Cache-Control', 'no-store');
    res.json({ settings, durable: isSqlConfigured });
  } catch (error) {
    console.error('Public school settings read failed:', error);
    res.status(503).json({ error: 'School settings database unavailable.' });
  }
});

app.get('/api/public/result-verifications/:id', async (req, res) => {
  try {
    const id = String(req.params.id || '').trim();
    if (!id) {
      res.status(400).json({ error: 'Verification ID is required.' });
      return;
    }
    const record = await queryPortalEntityById<Record<string, unknown>>('result_verifications', id);
    res.setHeader('Cache-Control', 'no-store');
    if (!record) {
      res.status(404).json({ record: null, durable: isSqlConfigured });
      return;
    }
    res.json({ record, durable: isSqlConfigured });
  } catch (error) {
    console.error('Public result verification lookup failed:', error);
    res.status(503).json({ error: 'Result verification database unavailable.' });
  }
});

const mergeEntityPool = <T extends { id?: string }>(defaults: T[], stored: T[]): T[] => {
  const byId = new Map<string, T>();
  defaults.forEach(item => {
    if (item?.id) byId.set(item.id, item);
  });
  stored.forEach(item => {
    if (item?.id) byId.set(item.id, { ...(byId.get(item.id) || {}), ...item });
  });
  return Array.from(byId.values());
};

const seedLocks = new Map<string, Promise<void>>();

async function ensureDefaultCollectionSeeded(collectionName: string): Promise<void> {
  if (!['admins', 'staff', 'classes', 'subjects', 'settings'].includes(collectionName)) {
    return;
  }
  const existingLock = seedLocks.get(collectionName);
  if (existingLock) return existingLock;

  const task = (async () => {
    try {
      const totalEver = await countAllPortalEntities(collectionName);
      if (totalEver > 0) return;

      if (collectionName === 'admins') {
        await upsertPortalEntities(
          'admins',
          DEFAULT_ADMINS.map(a => ({
            ...(a as unknown as Record<string, unknown>),
            id: a.id,
            passcode: a.passcode ? hashSecretServer(a.passcode) : hashSecretServer('admin2025')
          }))
        );
      } else if (collectionName === 'staff') {
        await upsertPortalEntities(
          'staff',
          DEFAULT_STAFF.map(s => ({ ...(s as unknown as Record<string, unknown>), id: s.id }))
        );
      } else if (collectionName === 'classes') {
        await upsertPortalEntities(
          'classes',
          DEFAULT_SCHOOL_CLASSES.map(c => ({ ...(c as unknown as Record<string, unknown>), id: c.id }))
        );
      } else if (collectionName === 'subjects') {
        await upsertPortalEntities(
          'subjects',
          DEFAULT_SUBJECTS.map(s => ({ ...(s as unknown as Record<string, unknown>), id: s.id }))
        );
      } else if (collectionName === 'settings') {
        await upsertPortalEntities('settings', [
          { id: 'school', ...(DEFAULT_SCHOOL_SETTINGS as unknown as Record<string, unknown>) }
        ]);
      }
    } catch (err) {
      console.warn(`Default seeding skipped for ${collectionName}:`, err);
    } finally {
      seedLocks.delete(collectionName);
    }
  })();

  seedLocks.set(collectionName, task);
  return task;
}

// =========================================================================
// Portal Authentication & Token Issuance (Firebase Auth + PostgreSQL Roster)
// =========================================================================
app.post('/api/portal/login', async (req, res) => {
  try {
    let verifiedFbUser: { uid: string; email: string; emailVerified?: boolean } | null = null;
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const fbToken = authHeader.slice('Bearer '.length).trim();
      if (fbToken && !fbToken.startsWith('hwhs_tok.')) {
        try {
          const decoded = await adminAuth.verifyIdToken(fbToken);
          await getOrCreateUser(decoded.uid, decoded.email || '');
          verifiedFbUser = {
            uid: decoded.uid,
            email: (decoded.email || '').trim().toLowerCase(),
            emailVerified: Boolean(decoded.email_verified)
          };
        } catch {
          // Fall through cleanly to credential verification
        }
      }
    }

    const { role, identifier = '', password = '' } = (req.body || {}) as {
      role?: 'admin' | 'teacher' | 'student';
      identifier?: string;
      password?: string;
    };
    const cleanId = String(identifier || '').trim();
    const cleanPw = String(password || '').trim();

    if (!role && verifiedFbUser) {
      const token = signPortalSessionToken({
        uid: verifiedFbUser.uid,
        role: 'firebase',
        actorId: verifiedFbUser.uid,
        email: verifiedFbUser.email
      });
      res.json({ token, role: 'firebase', actorId: verifiedFbUser.uid });
      return;
    }

    if (role === 'admin') {
      await ensureDefaultCollectionSeeded('admins');
      const storedAdmins = await queryPortalEntities<AdminUser>('admins');
      const hasMain = storedAdmins.some(
        a => a.email && a.email.trim().toLowerCase() === 'fathertemitope@gmail.com'
      );
      const pool = hasMain ? storedAdmins : mergeEntityPool(DEFAULT_ADMINS, storedAdmins);
      const lowerEmail = cleanId.toLowerCase();
      const matched = pool.find(a => a.email && a.email.trim().toLowerCase() === lowerEmail);

      if (!matched) {
        res.status(401).json({ error: 'Invalid administrator credentials.' });
        return;
      }
      if (matched.status === 'suspended') {
        res.status(403).json({
          error: `Access Suspended: The administrator account for "${matched.fullName}" has been suspended.`
        });
        return;
      }

      const googleEmailMatches = Boolean(
        verifiedFbUser &&
          verifiedFbUser.emailVerified &&
          verifiedFbUser.email === lowerEmail
      );

      if (!googleEmailMatches) {
        if (!cleanPw) {
          res.status(401).json({ error: 'Please enter your administrative security key / password.' });
          return;
        }
        const effectiveStoredPasscode =
          matched.passcode && matched.passcode.trim()
            ? matched.passcode
            : lowerEmail === 'fathertemitope@gmail.com'
            ? DEFAULT_ADMINS[0].passcode
            : '';
        if (!effectiveStoredPasscode || !verifySecretServer(cleanPw, effectiveStoredPasscode)) {
          res.status(401).json({ error: 'Invalid administrator credentials.' });
          return;
        }
      }

      const token = signPortalSessionToken({
        uid: verifiedFbUser?.uid,
        role: 'admin',
        actorId: matched.id || lowerEmail,
        email: lowerEmail
      });
      const safeAdmin = { ...matched };
      delete (safeAdmin as Partial<AdminUser>).passcode;
      res.json({ token, role: 'admin', actorId: matched.id || lowerEmail, admin: safeAdmin });
      return;
    }

    if (role === 'teacher') {
      await ensureDefaultCollectionSeeded('staff');
      const storedStaff = await queryPortalEntities<StaffMember>('staff');
      const upper = cleanId.toUpperCase();
      const lower = cleanId.toLowerCase();
      const matched = storedStaff.find(
        s =>
          (s.uniqueId && s.uniqueId.trim().toUpperCase() === upper) ||
          (s.email && s.email.trim().toLowerCase() === lower)
      );
      if (!matched) {
        res.status(401).json({ error: 'Staff profile not found.' });
        return;
      }
      if (matched.status !== 'active') {
        res.status(403).json({
          error: `Your faculty account is currently marked as ${matched.status}. Please contact the institutional administrator.`
        });
        return;
      }

      const googleEmailMatches = Boolean(
        verifiedFbUser &&
          verifiedFbUser.emailVerified &&
          matched.email &&
          verifiedFbUser.email === matched.email.trim().toLowerCase()
      );

      const hasPassword = Boolean(matched.password && matched.password.trim() !== '');
      if (!googleEmailMatches && hasPassword) {
        if (!cleanPw) {
          res.status(401).json({ error: 'Please enter your account password to verify your login.', requiresPassword: true });
          return;
        }
        if (!verifySecretServer(cleanPw, matched.password)) {
          res.status(401).json({ error: 'Incorrect staff password.', requiresPassword: true });
          return;
        }
      }

      const token = signPortalSessionToken({
        uid: verifiedFbUser?.uid,
        role: 'teacher',
        actorId: matched.id,
        email: matched.email
      });
      const safeStaff = { ...matched };
      delete (safeStaff as Partial<StaffMember>).password;
      res.json({
        token,
        role: 'teacher',
        actorId: matched.id,
        staff: safeStaff,
        hasPassword
      });
      return;
    }

    if (role === 'student') {
      const totalStudentsEver = await countAllPortalEntities('students');
      const storedStudents = await queryPortalEntities<Student>('students');
      const rawPool = totalStudentsEver === 0 ? mergeEntityPool(DEFAULT_STUDENTS, storedStudents) : storedStudents;
      const pool = rawPool.map(s => ({
        ...s,
        accessCode:
          s.accessCode && s.accessCode.trim() !== ''
            ? s.accessCode.trim().toUpperCase()
            : deriveDeterministicStudentAccessCode(s.id)
      }));
      const upper = cleanId.toUpperCase();
      const lower = cleanId.toLowerCase();
      const activePool = pool.filter(s => s.status === 'active');

      let matched: Student | undefined;
      const emailMatches = activePool.filter(s => s.email && s.email.trim().toLowerCase() === lower);
      if (emailMatches.length === 1) {
        matched = emailMatches[0];
      } else if (emailMatches.length > 1) {
        matched = (cleanPw ? emailMatches.find(s => verifySecretServer(cleanPw, s.password)) : undefined) || emailMatches[0];
      }

      if (!matched) {
        matched = activePool.find(s => s.accessCode && s.accessCode.trim().toUpperCase() === upper);
      }
      if (!matched) {
        matched = activePool.find(s => s.id.trim().toUpperCase() === upper);
      }
      if (!matched) {
        const admMatches = activePool.filter(
          s => (s.admissionNumber || '').trim().toUpperCase() === upper
        );
        if (admMatches.length === 1) {
          matched = admMatches[0];
        } else if (admMatches.length > 1) {
          const namesPreview = admMatches
            .slice(0, 3)
            .map(s => `${s.fullName} (${s.accessCode})`)
            .join(', ');
          res.status(401).json({
            error: `Admission Number "${upper}" is shared by multiple student records (${namesPreview}). Please sign in using your unique Student Passcode (PRM-...) or Connected Email to open the right profile.`
          });
          return;
        }
      }

      if (!matched) {
        const inactiveMatch = pool.find(
          s =>
            s.status !== 'active' &&
            ((s.accessCode && s.accessCode.trim().toUpperCase() === upper) ||
              (s.admissionNumber && s.admissionNumber.trim().toUpperCase() === upper) ||
              s.id.trim().toUpperCase() === upper ||
              (s.email && s.email.trim().toLowerCase() === lower))
        );
        if (inactiveMatch) {
          res.status(403).json({
            error: `Student account for "${inactiveMatch.fullName}" is currently marked as ${inactiveMatch.status}. Contact school administration.`
          });
          return;
        }
        res.status(401).json({ error: 'Student profile not found.' });
        return;
      }

      const googleEmailMatches = Boolean(
        verifiedFbUser &&
          verifiedFbUser.emailVerified &&
          matched.email &&
          verifiedFbUser.email === matched.email.trim().toLowerCase()
      );
      if (!googleEmailMatches && matched.password && matched.password.trim() !== '') {
        const isEmailLogin = cleanId.includes('@');
        if ((isEmailLogin || cleanPw) && !verifySecretServer(cleanPw, matched.password)) {
          res.status(401).json({ error: 'Incorrect student password.' });
          return;
        }
        if (isEmailLogin && !cleanPw) {
          res.status(401).json({ error: 'Password required for email login.' });
          return;
        }
      }
      const token = signPortalSessionToken({
        uid: verifiedFbUser?.uid,
        role: 'student',
        actorId: matched.id,
        email: matched.email
      });
      const safeStudent = { ...matched };
      delete (safeStudent as Partial<Student>).password;
      delete (safeStudent as Partial<Student>).parentPin;
      res.json({ token, role: 'student', actorId: matched.id, student: safeStudent });
      return;
    }

    res.status(400).json({ error: 'Unsupported authentication request.' });
  } catch (error) {
    console.error('Portal login error:', error);
    res.status(503).json({ error: 'Authentication database temporarily unavailable.' });
  }
});

// =========================================================================
// Continuous Assessment (CA) Broadsheet Cloud SQL Routes
// =========================================================================
app.get('/api/ca-records', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    const qClass = typeof req.query.classGrade === 'string' ? req.query.classGrade : undefined;
    const qStu = typeof req.query.studentId === 'string' ? req.query.studentId : undefined;
    const qAdm = typeof req.query.admissionNumber === 'string' ? req.query.admissionNumber : undefined;
    const qSub = typeof req.query.subjectId === 'string' ? req.query.subjectId : undefined;
    const qSess = typeof req.query.academicSession === 'string' ? req.query.academicSession : undefined;
    const qTerm = typeof req.query.term === 'string' ? req.query.term : undefined;

    let effectiveAdmissionNumber = actor.role === 'student' ? undefined : qAdm;
    if (actor.role === 'student') {
      const me = await queryPortalEntityById<Student>('students', actor.actorId);
      const adm = (me?.admissionNumber || '').trim();
      const normAdm = adm.toUpperCase();
      if (adm && !['', 'ADM/000', 'N/A', 'NA', 'NONE', '000', 'NULL', '-', 'UNKNOWN'].includes(normAdm)) {
        effectiveAdmissionNumber = adm;
      }
    }

    const effectiveStudentId = actor.role === 'student' ? actor.actorId : qStu;
    const records = await queryCaRecords({
      classGrade: qClass,
      studentId: effectiveStudentId,
      admissionNumber: effectiveAdmissionNumber,
      subjectId: qSub,
      academicSession: qSess,
      term: qTerm
    });

    res.json({ records, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed fetching CA records from Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to retrieve assessment records.' });
  }
});

app.get('/api/ca-records/class-summary', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    const qClass = typeof req.query.classGrade === 'string' ? req.query.classGrade.trim() : '';
    const qSess = typeof req.query.academicSession === 'string' ? req.query.academicSession.trim() : undefined;
    const qTerm = typeof req.query.term === 'string' ? req.query.term.trim() : undefined;

    let effectiveClass = qClass;
    if (actor.role === 'student') {
      const me = await queryPortalEntityById<Student>('students', actor.actorId);
      if (!me) {
        res.status(403).json({ error: 'Student profile not found.' });
        return;
      }
      effectiveClass = (me.classGrade || qClass || '').trim();
    }

    if (!effectiveClass) {
      res.status(400).json({ error: 'classGrade is required.' });
      return;
    }

    const [records, students, subjects, schoolSettings] = await Promise.all([
      queryCaRecords({
        classGrade: effectiveClass,
        academicSession: qSess,
        term: qTerm
      }),
      queryPortalEntities<Student>('students'),
      queryPortalEntities<Subject>('subjects'),
      queryPortalEntityById<SchoolSettings & { id?: string }>('settings', 'school')
    ]);

    const summary = computeClassAssessmentStats({
      records,
      students,
      subjects,
      classGrade: effectiveClass,
      academicSession: qSess,
      term: qTerm,
      caWeights: schoolSettings?.caWeights
    });

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      classGrade: effectiveClass,
      classAverage: summary.classAverage,
      classAverageLabel: summary.classAverageLabel,
      scoredStudentCount: summary.scoredStudentCount,
      totalStudentsInClass: summary.totalStudentsInClass,
      durable: isSqlConfigured
    });
  } catch (error) {
    console.error('Failed computing class assessment summary:', error);
    res.status(503).json({ error: 'Failed to compute class assessment summary.' });
  }
});

app.post('/api/ca-records/batch', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    if (!isSqlConfigured) {
      res.status(503).json({ error: 'Durable PostgreSQL database is not configured; assessment records were not saved.', durable: false });
      return;
    }
    const records = Array.isArray(req.body?.records)
      ? (req.body.records as Array<Partial<StudentAssessmentRecord> & { id: string }>)
      : [];

    if (records.length === 0) {
      res.json({ records: [], savedCount: 0, durable: true });
      return;
    }

    if (actor.role === 'student') {
      const allowed = records.every(
        r => r && r.studentId === actor.actorId && Boolean(r.isAutoSynced)
      );
      if (!allowed) {
        res.status(403).json({ error: 'Forbidden: Students cannot modify CA broadsheet marks.' });
        return;
      }
    }

    const normalizedRecords =
      actor.role === 'student'
        ? records.map(r => {
            const copy = { ...r, isAutoSynced: true, manualScoreEdit: false };
            delete copy.assignmentScore;
            return copy;
          })
        : records;

    const saved = await upsertCaRecordsBatch(normalizedRecords);
    emitPortalEvent('ca_records');
    res.json({ records: saved, savedCount: saved.length, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed saving CA records batch to Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to save assessment records.' });
  }
});

app.delete('/api/ca-records/:id', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    if (actor.role === 'student') {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (!isSqlConfigured) {
      res.status(503).json({ error: 'Durable PostgreSQL database is not configured.', durable: false });
      return;
    }
    const id = String(req.params.id || '').trim();
    if (!id) {
      res.status(400).json({ error: 'Record ID is required.' });
      return;
    }
    await markCaRecordDeleted(id);
    emitPortalEvent('ca_records', id);
    res.json({ ok: true, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed deleting CA record in Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to delete assessment record.' });
  }
});

// =========================================================================
// Terminal Report Cards Cloud SQL Routes
// =========================================================================
app.get('/api/term-reports', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    const qClass = typeof req.query.classGrade === 'string' ? req.query.classGrade : undefined;
    const qStu = typeof req.query.studentId === 'string' ? req.query.studentId : undefined;
    const qAdm = typeof req.query.admissionNumber === 'string' ? req.query.admissionNumber : undefined;
    const qSess = typeof req.query.academicSession === 'string' ? req.query.academicSession : undefined;
    const qTerm = typeof req.query.term === 'string' ? req.query.term : undefined;

    let effectiveAdmissionNumber = actor.role === 'student' ? undefined : qAdm;
    if (actor.role === 'student') {
      const me = await queryPortalEntityById<Student>('students', actor.actorId);
      const adm = (me?.admissionNumber || '').trim();
      const normAdm = adm.toUpperCase();
      if (adm && !['', 'ADM/000', 'N/A', 'NA', 'NONE', '000', 'NULL', '-', 'UNKNOWN'].includes(normAdm)) {
        effectiveAdmissionNumber = adm;
      }
    }

    const effectiveStudentId = actor.role === 'student' ? actor.actorId : qStu;
    const reports = await queryTermReports({
      classGrade: qClass,
      studentId: effectiveStudentId,
      admissionNumber: effectiveAdmissionNumber,
      academicSession: qSess,
      term: qTerm
    });
    res.json({ reports, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed fetching term reports from Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to retrieve terminal reports.' });
  }
});

app.post('/api/term-reports/batch', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    if (actor.role === 'student') {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (!isSqlConfigured) {
      res.status(503).json({ error: 'Durable PostgreSQL database is not configured; terminal reports were not saved.', durable: false });
      return;
    }
    const reports = Array.isArray(req.body?.reports) ? (req.body.reports as StudentTermReportData[]) : [];
    if (reports.length > 0) {
      await upsertTermReportsBatch(reports);
      emitPortalEvent('term_reports');
    }
    res.json({ savedCount: reports.length, durable: true });
  } catch (error) {
    console.error('Failed saving term reports to Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to save terminal reports.' });
  }
});

// =========================================================================
// Exam Questions & Live CBT Attempts Cloud SQL Routes
// =========================================================================
app.get('/api/portal/questions/:examId', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    const examId = String(req.params.examId || '').trim();
    if (!examId) {
      res.status(400).json({ error: 'Examination ID is required.' });
      return;
    }
    if (actor.role === 'student') {
      const exam = await queryPortalEntityById<Examination>('examinations', examId);
      if (exam && exam.status === 'draft') {
        res.status(403).json({ error: 'Forbidden: Examination is still in draft mode.' });
        return;
      }
    }
    const questions = await queryExamQuestions(examId);
    res.json({ questions, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed fetching questions from Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to retrieve examination questions.' });
  }
});

app.post('/api/portal/questions/:examId/batch', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    if (actor.role === 'student') {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (!isSqlConfigured) {
      res.status(503).json({ error: 'Durable PostgreSQL database is not configured; examination questions were not saved.', durable: false });
      return;
    }
    const examId = String(req.params.examId || '').trim();
    if (!examId) {
      res.status(400).json({ error: 'Examination ID is required.' });
      return;
    }
    const questions = Array.isArray(req.body?.questions) ? (req.body.questions as Question[]) : [];
    const replaceExisting = Boolean(req.body?.replaceExisting);
    const saved = await upsertExamQuestionsBatch(examId, questions, replaceExisting);

    const exam = await queryPortalEntityById<Examination>('examinations', examId);
    if (exam) {
      await upsertPortalEntities('examinations', [
        {
          ...(exam as unknown as Record<string, unknown>),
          id: examId,
          totalQuestions: saved.length,
          updatedAt: new Date().toISOString()
        }
      ]);
      emitPortalEvent('examinations', examId);
    }
    emitPortalEvent('questions', examId);

    res.json({ questions: saved, savedCount: saved.length, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed saving exam questions to Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to save examination questions.' });
  }
});

app.delete('/api/portal/questions/:examId/:questionId', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    if (actor.role === 'student') {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (!isSqlConfigured) {
      res.status(503).json({ error: 'Durable PostgreSQL database is not configured; examination question was not deleted.', durable: false });
      return;
    }
    const examId = String(req.params.examId || '').trim();
    const questionId = String(req.params.questionId || '').trim();
    if (!examId || !questionId) {
      res.status(400).json({ error: 'Examination ID and Question ID are required.' });
      return;
    }
    await markExamQuestionDeleted(examId, questionId);
    const remaining = await queryExamQuestions(examId);
    const renumbered = remaining.map((q, idx) => ({ ...q, questionNumber: idx + 1 }));
    if (renumbered.length > 0) {
      await upsertExamQuestionsBatch(examId, renumbered, true);
    }
    const exam = await queryPortalEntityById<Examination>('examinations', examId);
    if (exam) {
      await upsertPortalEntities('examinations', [
        {
          ...(exam as unknown as Record<string, unknown>),
          id: examId,
          totalQuestions: renumbered.length,
          updatedAt: new Date().toISOString()
        }
      ]);
      emitPortalEvent('examinations', examId);
    }
    emitPortalEvent('questions', examId);
    res.json({ ok: true, remainingCount: renumbered.length, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed deleting exam question in Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to delete examination question.' });
  }
});

app.get('/api/portal/attempts', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    const qExamId = typeof req.query.examId === 'string' ? req.query.examId.trim() : undefined;
    const qStudentId = typeof req.query.studentId === 'string' ? req.query.studentId.trim() : undefined;
    const qAttemptId = typeof req.query.attemptId === 'string' ? req.query.attemptId.trim() : undefined;

    const attempts = await queryExamAttempts({
      examId: qExamId,
      studentId: actor.role === 'student' ? actor.actorId : qStudentId,
      attemptId: qAttemptId
    });
    res.json({ attempts, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed fetching exam attempts from Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to retrieve exam attempts.' });
  }
});

app.get('/api/portal/attempts/:attemptId', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    const attemptId = String(req.params.attemptId || '').trim();
    if (!attemptId) {
      res.status(400).json({ error: 'Attempt ID is required.' });
      return;
    }
    const found = await queryExamAttempts({ attemptId });
    const attempt = found[0] || null;
    if (attempt && actor.role === 'student' && attempt.studentId !== actor.actorId) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    res.json({ attempt, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed fetching exam attempt from Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to retrieve exam attempt.' });
  }
});

app.post('/api/portal/attempts/:attemptId', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    if (!isSqlConfigured) {
      res.status(503).json({ error: 'Durable PostgreSQL database is not configured; examination attempt was not saved.', durable: false });
      return;
    }
    const attemptId = String(req.params.attemptId || '').trim();
    const incoming = (req.body?.attempt || {}) as Partial<ExamAttempt>;
    if (!attemptId) {
      res.status(400).json({ error: 'Attempt ID is required.' });
      return;
    }

    if (actor.role === 'student') {
      const targetStudentId = incoming.studentId || '';
      const idMatchesStudent = attemptId.startsWith(`attempt_${actor.actorId}_`);
      if ((targetStudentId && targetStudentId !== actor.actorId) || (!targetStudentId && !idMatchesStudent)) {
        res.status(403).json({ error: 'Forbidden: Students can only update their own exam sitting.' });
        return;
      }
      // Prevent students from forging invigilator overrides
      delete incoming.retakeGrantedBy;
      delete incoming.retakeGrantedAt;
      delete incoming.forceSubmittedBy;
      delete incoming.forceSubmittedReason;
      incoming.studentId = actor.actorId;
    }

    const saved = await upsertExamAttempt({ ...incoming, id: attemptId });
    emitPortalEvent('attempts', saved.examId || attemptId);
    res.json({ attempt: saved, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed saving exam attempt to Cloud SQL:', error);
    res.status(503).json({ error: 'Failed to save exam attempt.' });
  }
});

// =========================================================================
// School Roster, Subjects, Classes, Exams, Submissions & Settings Mirror
// =========================================================================
app.get('/api/portal/entities/:collection', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    const collection = String(req.params.collection || '').trim();
    if (!ALLOWED_COLLECTIONS.has(collection)) {
      res.status(400).json({ error: 'Invalid collection.' });
      return;
    }
    if (actor.role === 'student' && (collection === 'admins' || collection === 'security_audit_logs')) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    await ensureDefaultCollectionSeeded(collection);
    const idFilter = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    let items: Array<Record<string, unknown>>;
    if (idFilter) {
      const single = await queryPortalEntityById<Record<string, unknown>>(collection, idFilter);
      items = single ? [single] : [];
    } else {
      items = await queryPortalEntities<Record<string, unknown>>(collection);
    }

    if (actor.role === 'student') {
      if (collection === 'fee_records' || collection === 'submissions') {
        items = items.filter(item => item.studentId === actor.actorId);
      }
    }
    const sanitized =
      collection === 'admins' || collection === 'staff' || collection === 'students'
        ? items.map(item => {
            const copy = { ...item };
            delete copy.password;
            delete copy.passcode;
            delete copy.parentPin;
            return copy;
          })
        : items;

    res.json({ items: sanitized, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed querying portal entities:', error);
    res.status(503).json({ error: 'Failed to retrieve school data.' });
  }
});

app.post('/api/portal/entities/:collection/batch', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    const collection = String(req.params.collection || '').trim();
    if (!ALLOWED_COLLECTIONS.has(collection)) {
      res.status(400).json({ error: 'Invalid collection.' });
      return;
    }
    if (!isSqlConfigured) {
      res.status(503).json({
        error: 'Durable PostgreSQL database is not configured; school records were not saved.',
        durable: false
      });
      return;
    }
    if (!Array.isArray(req.body?.items)) {
      res.status(400).json({ error: 'Invalid request body: items array is required.' });
      return;
    }
    const items = (req.body.items as Array<{ id?: string; studentId?: string; senderId?: string } & Record<string, unknown>>).map(
      item =>
        collection === 'settings' && item && !item.id
          ? { ...item, id: 'school' }
          : (item as { id: string; studentId?: string; senderId?: string } & Record<string, unknown>)
    );

    let itemsToSave = items.filter((item): item is { id: string; studentId?: string; senderId?: string } & Record<string, unknown> =>
      Boolean(item && typeof item.id === 'string' && item.id.trim().length > 0)
    );
    if (actor.role === 'student') {
      const isSelfProfileUpdate =
        collection === 'students' && itemsToSave.length === 1 && itemsToSave[0]?.id === actor.actorId;
      const studentWritable =
        isSelfProfileUpdate ||
        (collection === 'submissions' && itemsToSave.every(i => i.studentId === actor.actorId)) ||
        (collection === 'chat_messages' && itemsToSave.every(i => !i.senderId || i.senderId === actor.actorId)) ||
        collection === 'chat_presence' ||
        collection === 'security_audit_logs';
      if (!studentWritable) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      if (isSelfProfileUpdate) {
        const existingStudent = await queryPortalEntityById<Record<string, unknown>>('students', actor.actorId);
        if (!existingStudent) {
          res.status(404).json({ error: 'Student profile not found.' });
          return;
        }
        const incoming = itemsToSave[0];
        const allowedSelfFields = [
          'firstName',
          'surname',
          'fullName',
          'email',
          'phoneNumber',
          'dateOfBirth',
          'stateOfOrigin',
          'department',
          'bio',
          'passportUrl',
          'password',
          'parentName',
          'parentPhone',
          'parentEmail',
          'parentPin',
          'updatedAt'
        ] as const;
        const safeSelfPatch: { id: string } & Record<string, unknown> = {
          ...existingStudent,
          id: actor.actorId
        };
        for (const key of allowedSelfFields) {
          if (Object.prototype.hasOwnProperty.call(incoming, key) && incoming[key] !== undefined) {
            safeSelfPatch[key] = incoming[key];
          }
        }
        itemsToSave = [safeSelfPatch];
      }
    }

    await upsertPortalEntities(collection, itemsToSave);
    emitPortalEvent(collection);
    res.json({ savedCount: itemsToSave.length, durable: true });
  } catch (error) {
    console.error('Failed saving portal entities batch:', error);
    res.status(503).json({ error: 'Failed to save school data.' });
  }
});

app.delete('/api/portal/entities/:collection/:id', requirePortalAuth, async (req: AuthRequest, res) => {
  try {
    const actor = req.portalActor!;
    if (actor.role === 'student') {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    if (!isSqlConfigured) {
      res.status(503).json({ error: 'Durable PostgreSQL database is not configured; school record was not deleted.', durable: false });
      return;
    }
    const collection = String(req.params.collection || '').trim();
    const id = String(req.params.id || '').trim();
    if (!ALLOWED_COLLECTIONS.has(collection) || !id) {
      res.status(400).json({ error: 'Invalid collection or ID.' });
      return;
    }
    await markPortalEntityDeleted(collection, id);
    if (collection === 'examinations') {
      await markAllExamQuestionsDeleted(id);
      emitPortalEvent('questions', id);
    }
    emitPortalEvent(collection, id);
    res.json({ ok: true, durable: isSqlConfigured });
  } catch (error) {
    console.error('Failed deleting portal entity:', error);
    res.status(503).json({ error: 'Failed to delete school record.' });
  }
});

// Gemini AI Lesson Note Generator API
app.post('/api/generate-lesson-note', async (req, res) => {
  const {
    subjectName = 'Computer Studies',
    classGrade = 'SS 2',
    term = '1st Term',
    weekNumber = 1,
    topic = '',
    subTopic = '',
    durationMinutes = 40,
    schemeOfWork = ''
  } = req.body;

  if (!topic) {
    return res.status(400).json({ error: 'Topic is required.' });
  }

  // If Gemini API Key is available, use GoogleGenAI
  if (process.env.GEMINI_API_KEY) {
    try {
      const ai = new GoogleGenAI({
        apiKey: process.env.GEMINI_API_KEY,
        httpOptions: {
          headers: {
            'User-Agent': 'aistudio-build',
          }
        }
      });

      const prompt = `You are a Senior Secondary School Curriculum Planner for Honey's World High School in Kwara State, Nigeria.
Generate a comprehensive, high-academic-standard lesson note conforming strictly to WAEC / NECO / NERDC secondary school syllabus guidelines.

Lesson Details:
- Institution: Honey's World High School, Gaa Ajanaku, Ilorin, Kwara State
- Subject: ${subjectName}
- Target Class: ${classGrade}
- Academic Session/Term: 2025/2026 Academic Session (${term})
- Week: Week ${weekNumber}
- Lesson Topic: ${topic}
- Sub-Topic / Focus: ${subTopic}
- Duration: ${durationMinutes} Minutes
- Scheme of Work Context: ${schemeOfWork || 'Standard NERDC curriculum guidelines'}

Please return a detailed JSON object containing:
- behavioralObjectives: Array of 4 clear, action-oriented objectives (Bloom's taxonomy).
- instructionalMaterials: Array of 4 teaching aids (whiteboard, hardware units, CBT terminals, charts).
- previousKnowledge: 1-2 sentences stating the students' entry behavior.
- content: Comprehensive expository notes with structured sections (roman numerals), clear explanations, sub-headings, and formulas or concepts.
- visualsAndCharts: An illustrative ASCII architectural block diagram, truth table, or schematic flowchart illustrating the core topic concepts.
- teacherActivities: Array of 4 specific teacher actions.
- studentActivities: Array of 4 specific student engagement actions.
- evaluationQuestions: Array of 4 formative test questions.
- summary: A concise 2-sentence lesson recap.
- assignment: An engaging homework task or diagram assignment.`;

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              behavioralObjectives: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              },
              instructionalMaterials: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              },
              previousKnowledge: { type: Type.STRING },
              content: { type: Type.STRING },
              visualsAndCharts: { type: Type.STRING },
              teacherActivities: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              },
              studentActivities: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              },
              evaluationQuestions: {
                type: Type.ARRAY,
                items: { type: Type.STRING }
              },
              summary: { type: Type.STRING },
              assignment: { type: Type.STRING }
            },
            required: [
              'behavioralObjectives',
              'instructionalMaterials',
              'previousKnowledge',
              'content',
              'visualsAndCharts',
              'teacherActivities',
              'studentActivities',
              'evaluationQuestions',
              'summary',
              'assignment'
            ]
          }
        }
      });

      const parsed = JSON.parse(response.text || '{}');
      return res.status(200).json({
        lessonNote: {
          subjectName,
          classGrade,
          term,
          weekNumber,
          topic,
          subTopic,
          durationMinutes,
          ...parsed
        }
      });
    } catch (err: any) {
      console.warn('Gemini generation error, using pedagogical template engine:', err);
    }
  }

  // High-standard fallback pedagogical response
  return res.status(200).json({
    lessonNote: {
      subjectName,
      classGrade,
      term,
      weekNumber,
      topic,
      subTopic,
      durationMinutes,
      behavioralObjectives: [
        `Define ${topic} and explain its fundamental principles accurately.`,
        `Identify and categorize the key components and functions involved in ${topic}.`,
        `Demonstrate practical application by solving curriculum evaluation problems.`,
        `Contrast key elements of ${subTopic || topic} according to WAEC and NECO standards.`
      ],
      instructionalMaterials: [
        'Interactive electronic smartboard & syllabus reference charts',
        'Physical demonstration hardware / laboratory apparatus',
        "Honey's World High School CBT Practice & Testing Terminals",
        'Curriculum textbook and student workbook materials'
      ],
      previousKnowledge: `Students have foundational knowledge of preparatory topics from previous terms and can identify basic computer and scientific concepts.`,
      content: `I. INTRODUCTION:\n${topic} is a foundational pillar of modern academic curriculum. Understanding its principles enables students to master analytical operations.\n\nII. KEY THEORETICAL PRINCIPLES:\n- Core mechanism and operational logic.\n- System structure and classification of constituent components.\n- Industrial and everyday applications in science, technology, and commerce.\n\nIII. STEP-BY-STEP EXPOSITION:\n1. Principle of Operation: How instructions are processed sequentially.\n2. Conversion & Measurement: Standard units and formulas.\n3. Common Pitfalls: Typical student misconceptions addressed in WAEC/NECO examinations.`,
      visualsAndCharts: `+-----------------------------------------------------------+\n|         CONCEPT ARCHITECTURE & FLOW DIAGRAM               |\n+-----------------------------------------------------------+\n|  [INPUT DATA / SIGNALS] ===> [PROCESSOR / CORE LOGIC]      |\n|                                    |                      |\n|                                    v                      |\n|                      [MEMORY / REGISTERS / STORAGE]       |\n|                                    |                      |\n|                                    v                      |\n|                       [VERIFIED OUTPUT / RESULT]          |\n+-----------------------------------------------------------+`,
      teacherActivities: [
        'Introduces the lesson topic using inductive questions.',
        'Explains the core concepts with diagrammatic illustrations on the board.',
        'Supervises student practice and guides problem-solving techniques.',
        'Conducts formative assessment and reviews challenging areas.'
      ],
      studentActivities: [
        'Copy core definitions and illustrative diagrams into their notebooks.',
        'Participate in classroom discussions and ask clarifying questions.',
        'Work through practical exercises individually and in pairs.',
        'Answer the formative evaluation review questions.'
      ],
      evaluationQuestions: [
        `What is the primary definition of ${topic}?`,
        `List three core functions or characteristics associated with this topic.`,
        `How does ${subTopic || topic} relate to general secondary school computing/science?`,
        `State one practical problem and how its solution is determined.`
      ],
      summary: `Students examined ${topic}, analyzed its constituent components, and verified its real-world and academic importance.`,
      assignment: `Write a short summary on ${topic} and attempt questions 1 through 5 in your curriculum review textbook.`,
      createdAt: new Date().toISOString()
    }
  });
});

// Server-side Gemini AI Academic Advisor API
app.post('/api/ai-advisor', async (req, res) => {
  const {
    fullName = 'Student',
    classGrade = '',
    admissionNumber = '',
    subjectAverages = [],
    caCount = 0,
    submissionCount = 0,
    overallAvg = 65
  } = (req.body || {}) as {
    fullName?: string;
    classGrade?: string;
    admissionNumber?: string;
    subjectAverages?: Array<{ subject: string; average: number; evalCount: number }>;
    caCount?: number;
    submissionCount?: number;
    overallAvg?: number;
  };

  if (!process.env.GEMINI_API_KEY) {
    res.status(200).json({ advice: null });
    return;
  }

  try {
    const ai = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        }
      }
    });

    const prompt = `
You are an elite University Academic Dean & Senior Pedagogical Advisor for West African / Nigerian secondary & university preparatory education.
Evaluate the performance of candidate ${fullName} (Class: ${classGrade}, Admission No: ${admissionNumber}).

Academic Profile Data:
- Evaluated Subjects: ${JSON.stringify(subjectAverages)}
- Continuous Assessment & CBT records: ${caCount} broad sheet records, ${submissionCount} exam submissions.
- Overall Average: ${overallAvg}%

Respond strictly in valid JSON with this exact schema (no markdown formatting, no code ticks):
{
  "executiveSummary": "A concise, motivating 2-3 sentence overview of the student's academic standing.",
  "cgpaProjection": "Projected honors tier based on current grades (e.g. Distinction / First Class, Upper Credit).",
  "strengths": [
    { "subject": "Subject Name", "score": 85, "praise": "Specific reason why they excel here" }
  ],
  "weakAreas": [
    { "subject": "Subject Name", "score": 45, "remedy": "Specific pedagogical remediation step" }
  ],
  "dailyStudyPlan": [
    {
      "day": "Monday",
      "focusSubject": "Subject",
      "recommendedTopic": "Topic",
      "durationMinutes": 45,
      "activity": "Step-by-step revision task"
    }
  ],
  "examTips": [
    "Practical test-taking tip 1",
    "Practical test-taking tip 2",
    "Practical test-taking tip 3"
  ],
  "motivationalQuote": "An inspiring academic quote"
}
`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: prompt,
      config: {
        responseMimeType: 'application/json'
      }
    });

    if (response.text) {
      const parsed = JSON.parse(response.text.trim());
      res.status(200).json({ advice: { ...parsed, isAiGenerated: true } });
      return;
    }
  } catch (err) {
    console.warn('Gemini AI advisor error, returning heuristic fallback signal:', err);
  }

  res.status(200).json({ advice: null });
});

async function startServer() {
  // Ensure unmatched /api/* routes always return JSON 404 (never Vite or SPA index.html)
  app.use('/api', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).json({
      error: `API endpoint not found: ${req.method} ${req.originalUrl}`
    });
  });

  const appRoot = fs.existsSync(path.join(__dirname, 'package.json'))
    ? __dirname
    : fs.existsSync(path.join(__dirname, '..', 'package.json'))
      ? path.resolve(__dirname, '..')
      : process.cwd();
  const distDir = path.join(appRoot, 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    // Serve compiled static assets from dist (including .well-known for Android Play Store TWA verification)
    app.use(express.static(distDir, {
      dotfiles: 'allow',
      setHeaders(res, filePath) {
        if (filePath.endsWith('assetlinks.json')) {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
        }
        if (
          filePath.endsWith('index.html') ||
          filePath.endsWith('sw.js') ||
          filePath.endsWith('sw-notifications.js') ||
          filePath.endsWith('manifest.webmanifest')
        ) {
          res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
        }
      }
    }));

    // Fallback all non-API routes to index.html for client-side SPA routing
    app.get('*', (req, res) => {
      if (req.path === '/api' || req.path.startsWith('/api/')) {
        res.setHeader('Cache-Control', 'no-store');
        res.status(404).json({ error: `API endpoint not found: ${req.method} ${req.originalUrl}` });
        return;
      }
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Ensure middleware/JSON parse errors on API routes return JSON instead of HTML
  app.use((err: unknown, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    const statusCandidate =
      typeof (err as { status?: number })?.status === 'number'
        ? (err as { status: number }).status
        : typeof (err as { statusCode?: number })?.statusCode === 'number'
          ? (err as { statusCode: number }).statusCode
          : 500;
    const status = statusCandidate >= 400 && statusCandidate < 600 ? statusCandidate : 500;
    const message = err instanceof Error && err.message ? err.message : 'Internal server error.';
    if (req.originalUrl === '/api' || req.originalUrl.startsWith('/api/') || req.originalUrl === '/healthz') {
      res.setHeader('Cache-Control', 'no-store');
      res.status(status).json({ error: message });
      return;
    }
    res.status(status).send(message);
  });

  // Bind HTTP server immediately so Cloud Run / container PORT health checks succeed without
  // blocking on external database timeouts; storage diagnostics run asynchronously after listen.
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Application running on http://0.0.0.0:${PORT}`);
    void getStorageHealth()
      .then(storage => {
        if (!storage.durable) {
          console.warn(
            `[startup] Durable PostgreSQL is not ready yet (configured=${storage.configured}, connected=${storage.connected}, schemaReady=${storage.schemaReady}, missing=${storage.missingTables.join(',') || 'none'}).`
          );
        } else {
          console.log('[startup] Durable PostgreSQL connected and schema verified.');
        }
      })
      .catch(err => {
        console.warn('[startup] Storage health probe error:', err);
      });
  });
}

void startServer().catch((error) => {
  console.error('[startup] Application did not start safely:', error);
  process.exitCode = 1;
});
