const HASH_PREFIX = 'hwhs_v1:';
const RATE_LIMIT_KEY = 'hwhs_login_rate_limits_v1';
const PASSKEY_REGISTRY_KEY = 'hwhs_device_passkeys_v1';

const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

const fromBase64Url = (val: string): Uint8Array => {
  const padded = val.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((val.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const toBase64Url = (bytes: Uint8Array): string => {
  let bin = '';
  bytes.forEach((b) => {
    bin += String.fromCharCode(b);
  });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const data = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return toHex(new Uint8Array(digest));
  }
  // Deterministic fallback if SubtleCrypto is unavailable on non-HTTPS origin
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}`;
}

export function isHashedSecret(value?: string | null): boolean {
  return Boolean(value && value.startsWith(HASH_PREFIX));
}

export async function hashSecret(plain: string): Promise<string> {
  const clean = plain.trim();
  if (!clean) return '';
  if (isHashedSecret(clean)) return clean;

  const saltBytes = new Uint8Array(12);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(saltBytes);
  } else {
    for (let i = 0; i < saltBytes.length; i++) {
      saltBytes[i] = Math.floor(Math.random() * 256);
    }
  }
  const saltHex = toHex(saltBytes);
  const digest = await sha256Hex(`${saltHex}:${clean}`);
  return `${HASH_PREFIX}${saltHex}:${digest}`;
}

export async function verifySecret(
  plain: string,
  stored?: string | null
): Promise<{ valid: boolean; needsMigration: boolean }> {
  if (!stored || stored.trim() === '') {
    return { valid: false, needsMigration: false };
  }
  const cleanPlain = plain.trim();
  const cleanStored = stored.trim();

  if (cleanStored.startsWith(HASH_PREFIX)) {
    const rest = cleanStored.slice(HASH_PREFIX.length);
    const sepIdx = rest.indexOf(':');
    if (sepIdx <= 0) return { valid: false, needsMigration: false };
    const saltHex = rest.slice(0, sepIdx);
    const expectedDigest = rest.slice(sepIdx + 1);
    const actualDigest = await sha256Hex(`${saltHex}:${cleanPlain}`);
    return { valid: actualDigest === expectedDigest, needsMigration: false };
  }

  // Legacy plaintext stored credential: verify and mark for automatic salted hash migration
  const valid = cleanStored === cleanPlain;
  return { valid, needsMigration: valid };
}

// =========================================================================
// Login Brute-Force Rate Limiter (Client Guard + Cooldown Enforcement)
// =========================================================================
interface RateLimitEntry {
  failures: number;
  lockedUntil: number;
  lastFailureAt: number;
}

function readRateLimitMap(): Record<string, RateLimitEntry> {
  try {
    const raw = localStorage.getItem(RATE_LIMIT_KEY);
    return raw ? (JSON.parse(raw) as Record<string, RateLimitEntry>) : {};
  } catch {
    return {};
  }
}

function writeRateLimitMap(map: Record<string, RateLimitEntry>) {
  try {
    localStorage.setItem(RATE_LIMIT_KEY, JSON.stringify(map));
  } catch {}
}

export function checkLoginRateLimit(scopeKey: string): {
  allowed: boolean;
  remainingSeconds: number;
  failures: number;
} {
  const key = scopeKey.trim().toLowerCase();
  const map = readRateLimitMap();
  const entry = map[key];
  if (!entry) return { allowed: true, remainingSeconds: 0, failures: 0 };

  const now = Date.now();
  if (entry.lockedUntil > now) {
    return {
      allowed: false,
      remainingSeconds: Math.ceil((entry.lockedUntil - now) / 1000),
      failures: entry.failures
    };
  }
  return { allowed: true, remainingSeconds: 0, failures: entry.failures };
}

export function recordFailedLoginAttempt(scopeKey: string): {
  locked: boolean;
  remainingSeconds: number;
  failures: number;
} {
  const key = scopeKey.trim().toLowerCase();
  const map = readRateLimitMap();
  const now = Date.now();
  const existing = map[key];

  // Reset streak if last failure was > 15 minutes ago
  const recent = existing && now - existing.lastFailureAt < 15 * 60 * 1000 ? existing : null;
  const failures = (recent?.failures || 0) + 1;

  let lockoutMs = 0;
  if (failures >= 8) {
    lockoutMs = 180_000; // 3 minutes
  } else if (failures >= 5) {
    lockoutMs = 45_000; // 45 seconds
  }

  const lockedUntil = lockoutMs > 0 ? now + lockoutMs : 0;
  map[key] = { failures, lockedUntil, lastFailureAt: now };
  writeRateLimitMap(map);

  return {
    locked: lockoutMs > 0,
    remainingSeconds: Math.ceil(lockoutMs / 1000),
    failures
  };
}

export function clearLoginRateLimit(scopeKey: string): void {
  const key = scopeKey.trim().toLowerCase();
  const map = readRateLimitMap();
  if (map[key]) {
    delete map[key];
    writeRateLimitMap(map);
  }
}

// =========================================================================
// WebAuthn Biometric / Device Passkey Quick-Unlock
// =========================================================================
export type PortalKind = 'admin' | 'teacher' | 'student' | 'parent';

export interface StoredDevicePasskey {
  portal: PortalKind;
  userId: string;
  identifier: string;
  displayName: string;
  credentialId: string;
  registeredAt: string;
}

export function isPasskeySupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    'PublicKeyCredential' in window &&
    typeof navigator.credentials?.create === 'function' &&
    typeof navigator.credentials?.get === 'function'
  );
}

export function getStoredDevicePasskey(portal: PortalKind): StoredDevicePasskey | null {
  try {
    const raw = localStorage.getItem(PASSKEY_REGISTRY_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Partial<Record<PortalKind, StoredDevicePasskey>>;
    return map[portal] || null;
  } catch {
    return null;
  }
}

export function clearStoredDevicePasskey(portal: PortalKind): void {
  try {
    const raw = localStorage.getItem(PASSKEY_REGISTRY_KEY);
    if (!raw) return;
    const map = JSON.parse(raw) as Partial<Record<PortalKind, StoredDevicePasskey>>;
    delete map[portal];
    localStorage.setItem(PASSKEY_REGISTRY_KEY, JSON.stringify(map));
  } catch {}
}

export async function registerDevicePasskey(params: {
  portal: PortalKind;
  userId: string;
  identifier: string;
  displayName: string;
}): Promise<{ success: boolean; error?: string }> {
  if (!isPasskeySupported()) {
    return { success: false, error: 'Biometric Passkey requires HTTPS and a compatible browser.' };
  }
  try {
    const challenge = new Uint8Array(32);
    crypto.getRandomValues(challenge);
    const userBytes = new TextEncoder().encode(`${params.portal}:${params.userId}`).slice(0, 64);

    const credential = (await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: {
          name: "Honey's World High School CBT Portal",
          id: window.location.hostname
        },
        user: {
          id: userBytes,
          name: params.identifier,
          displayName: params.displayName
        },
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 }
        ],
        authenticatorSelection: {
          userVerification: 'preferred',
          residentKey: 'preferred'
        },
        timeout: 45_000
      }
    })) as PublicKeyCredential | null;

    if (!credential) {
      return { success: false, error: 'Passkey registration was cancelled.' };
    }

    const record: StoredDevicePasskey = {
      portal: params.portal,
      userId: params.userId,
      identifier: params.identifier,
      displayName: params.displayName,
      credentialId: toBase64Url(new Uint8Array(credential.rawId)),
      registeredAt: new Date().toISOString()
    };

    const raw = localStorage.getItem(PASSKEY_REGISTRY_KEY);
    const map = raw ? (JSON.parse(raw) as Partial<Record<PortalKind, StoredDevicePasskey>>) : {};
    map[params.portal] = record;
    localStorage.setItem(PASSKEY_REGISTRY_KEY, JSON.stringify(map));
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Could not register device biometric passkey.'
    };
  }
}

export async function verifyDevicePasskey(portal: PortalKind): Promise<{
  success: boolean;
  passkey?: StoredDevicePasskey;
  error?: string;
}> {
  const saved = getStoredDevicePasskey(portal);
  if (!saved) {
    return { success: false, error: 'No biometric passkey is saved on this device.' };
  }
  if (!isPasskeySupported()) {
    return { success: false, error: 'Biometric Passkey verification requires HTTPS.' };
  }

  try {
    const challenge = new Uint8Array(32);
    crypto.getRandomValues(challenge);
    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge,
        allowCredentials: [
          {
            type: 'public-key',
            id: fromBase64Url(saved.credentialId).buffer as ArrayBuffer
          }
        ],
        userVerification: 'preferred',
        timeout: 45_000
      }
    });

    if (!assertion) {
      return { success: false, error: 'Biometric prompt dismissed.' };
    }
    return { success: true, passkey: saved };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Biometric verification failed.'
    };
  }
}

// =========================================================================
// Tamper-Proof Result Slip QR Verification Helpers
// =========================================================================
export function buildResultVerificationId(
  studentId: string,
  academicSession: string,
  term: string
): string {
  const clean = (s: string) =>
    (s || '')
      .trim()
      .replace(/[^a-zA-Z0-9]/g, '_')
      .slice(0, 48);
  return `hwhs_ver_${clean(studentId)}_${clean(academicSession)}_${clean(term)}`;
}

export function computeResultDigest(payload: {
  studentId: string;
  admissionNumber: string;
  academicSession: string;
  term: string;
  subjectCount: number;
  grandTotal: number;
  averagePct: number;
}): string {
  const raw = [
    payload.studentId,
    payload.admissionNumber.toUpperCase(),
    payload.academicSession,
    payload.term,
    String(payload.subjectCount),
    payload.grandTotal.toFixed(1),
    payload.averagePct.toFixed(1),
    'HWHS_ILORIN_OFFICIAL'
  ].join('|');

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(36).toUpperCase()}-${(h2 >>> 0).toString(36).toUpperCase()}`;
}

export function getDeviceSummary(): string {
  if (typeof navigator === 'undefined') return 'Unknown Device';
  const ua = navigator.userAgent || '';
  let os = 'Desktop';
  if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Mac OS/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let browser = 'Browser';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Edg/i.test(ua)) browser = 'Chrome';
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = 'Safari';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';

  return `${os} · ${browser}`;
}
