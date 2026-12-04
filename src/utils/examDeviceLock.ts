import { getDeviceSummary } from './security';

const EXAM_DEVICE_ID_KEY = 'hwhs_exam_device_session_id_v1';

export function getExamDeviceSessionId(): string {
  try {
    const existing = localStorage.getItem(EXAM_DEVICE_ID_KEY);
    if (existing && existing.trim().length >= 8) {
      return existing;
    }
    const generated = `dev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    localStorage.setItem(EXAM_DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return `dev_ephem_${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  }
}

export function getExamDeviceLockLabel(): string {
  const id = getExamDeviceSessionId();
  const suffix = id.slice(-4).toUpperCase();
  return `${getDeviceSummary()} · #${suffix}`;
}
