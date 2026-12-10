import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import type { DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };
import { adminAuth } from '../lib/firebase-admin.ts';

export interface PortalActor {
  uid: string;
  role: 'admin' | 'teacher' | 'student' | 'firebase';
  actorId: string;
  email?: string;
}

export interface AuthRequest extends Request {
  user?: DecodedIdToken;
  portalActor?: PortalActor;
}

const PORTAL_TOKEN_PREFIX = 'hwhs_tok.';
const PORTAL_TOKEN_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

function getPortalSigningSecret(): string {
  const envSecret = process.env['PORTAL_SESSION_SECRET'];
  if (envSecret && envSecret.length >= 16) return envSecret;
  const seed = `${process.env['SQL_PASSWORD'] || ''}:${firebaseConfig.projectId}:${firebaseConfig.firestoreDatabaseId}`;
  return crypto.createHash('sha256').update(seed).digest('hex');
}

export function signPortalSessionToken(actor: Omit<PortalActor, 'uid'> & { uid?: string }): string {
  const payload = {
    uid: actor.uid || `${actor.role}:${actor.actorId}`,
    role: actor.role,
    actorId: actor.actorId,
    email: actor.email || '',
    exp: Date.now() + PORTAL_TOKEN_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getPortalSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${PORTAL_TOKEN_PREFIX}${encoded}.${sig}`;
}

export function verifyPortalSessionToken(token: string): PortalActor | null {
  if (!token.startsWith(PORTAL_TOKEN_PREFIX)) return null;
  const body = token.slice(PORTAL_TOKEN_PREFIX.length);
  const dotIdx = body.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = body.slice(0, dotIdx);
  const providedSig = body.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac('sha256', getPortalSigningSecret())
    .update(encoded)
    .digest('base64url');
  try {
    const a = Buffer.from(providedSig, 'utf-8');
    const b = Buffer.from(expectedSig, 'utf-8');
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as {
      uid: string;
      role: PortalActor['role'];
      actorId: string;
      email?: string;
      exp: number;
    };
    if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) return null;
    return {
      uid: parsed.uid,
      role: parsed.role,
      actorId: parsed.actorId,
      email: parsed.email
    };
  } catch {
    return null;
  }
}

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing token' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Empty token' });
    return;
  }

  try {
    req.user = await adminAuth.verifyIdToken(token);
    req.portalActor = {
      uid: req.user.uid,
      role: 'firebase',
      actorId: req.user.uid,
      email: req.user.email
    };
    next();
    return;
  } catch (error) {
    console.error('Error verifying Firebase ID token:', error);
    res.status(401).json({ error: 'Unauthorized: Invalid token' });
    return;
  }
};

export const requirePortalAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Unauthorized: Missing token' });
    return;
  }

  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    res.status(401).json({ error: 'Unauthorized: Empty token' });
    return;
  }

  const portalActor = verifyPortalSessionToken(token);
  if (portalActor) {
    req.portalActor = portalActor;
    next();
    return;
  }

  try {
    const decoded = await adminAuth.verifyIdToken(token);
    req.user = decoded;
    req.portalActor = {
      uid: decoded.uid,
      role: 'firebase',
      actorId: decoded.uid,
      email: decoded.email
    };
    next();
    return;
  } catch {
    res.status(401).json({ error: 'Unauthorized: Invalid session token' });
    return;
  }
};
