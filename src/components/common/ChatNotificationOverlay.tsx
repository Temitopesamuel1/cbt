import React from 'react';
import { MessageSquare, X, Reply, BellOff, Users } from 'lucide-react';
import { ChatMessage } from '../../types/cbt';

export interface ChatUserIdentity {
  id: string;
  name: string;
  role: 'super_admin' | 'admin' | 'teacher' | 'student';
  classGrade?: string;
}

export interface IncomingChatToast {
  id: string;
  message: ChatMessage;
  channelTitle: string;
  preview: string;
  receivedAt: number;
}

export const normalizeClassChannelId = (cls?: string) =>
  `class-${(cls || 'SS 2').toLowerCase().replace(/\s+/g, '')}`;

export const isChannelRelevantForUser = (
  msg: ChatMessage,
  user: ChatUserIdentity
): boolean => {
  if (!msg || !user) return false;
  if (msg.senderId === user.id) return false;
  if (msg.deleted) return false;
  if (msg.deletedFor?.includes(user.id)) return false;

  const cid = msg.channelId || '';
  const isStaff = user.role === 'teacher' || user.role === 'admin' || user.role === 'super_admin';

  if (cid === 'staff-general') return isStaff;
  if (cid === 'campus-general') return true;
  if (cid === 'campus-students') return user.role === 'student' || isStaff;
  if (cid.startsWith('class-')) {
    if (isStaff) return true;
    return cid === normalizeClassChannelId(user.classGrade);
  }
  if (cid.startsWith('dm_')) {
    if (msg.recipientId && msg.recipientId === user.id) return true;
    const parts = cid.slice(3).split('__');
    return parts.includes(user.id.trim());
  }
  return false;
};

export const formatChatNotificationPreview = (msg: ChatMessage): string => {
  if (msg.deleted) return 'This message was deleted';
  if (msg.attachmentType === 'image') return msg.text ? `📷 Photo: ${msg.text}` : '📷 Sent a photo';
  if (msg.attachmentType === 'audio') {
    const dur = msg.voiceDurationSeconds
      ? ` (${Math.floor(msg.voiceDurationSeconds / 60)}:${(msg.voiceDurationSeconds % 60)
          .toString()
          .padStart(2, '0')})`
      : '';
    return `🎤 Voice note${dur}`;
  }
  if (msg.attachmentType === 'document') return `📎 ${msg.attachmentName || 'Document'}`;
  return msg.text || 'New message';
};

let sharedAudioCtx: AudioContext | null = null;

export function playWhatsAppNotificationSound() {
  if (typeof window === 'undefined') return;
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    if (!sharedAudioCtx) {
      sharedAudioCtx = new Ctx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      sharedAudioCtx.resume().catch(() => {});
    }

    const now = sharedAudioCtx.currentTime;
    const playTone = (freq: number, startOffset: number, duration: number, peakGain: number) => {
      if (!sharedAudioCtx) return;
      const osc = sharedAudioCtx.createOscillator();
      const gain = sharedAudioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.0001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + startOffset + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(sharedAudioCtx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    // Crisp two-note WhatsApp-like pop chime
    playTone(659.25, 0, 0.09, 0.14); // E5
    playTone(987.77, 0.085, 0.14, 0.16); // B5
  } catch {
    // Audio playback blocked before user gesture; fail silently
  }
}

interface ChatNotificationOverlayProps {
  toasts: IncomingChatToast[];
  onOpenChannel: (channelId: string) => void;
  onDismiss: (toastId: string) => void;
  onMuteChannel?: (channelId: string) => void;
}

export const ChatNotificationOverlay: React.FC<ChatNotificationOverlayProps> = ({
  toasts,
  onOpenChannel,
  onDismiss,
  onMuteChannel
}) => {
  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed top-18 right-3 left-3 sm:left-auto sm:w-96 z-50 flex flex-col gap-2 pointer-events-none no-print"
      aria-live="polite"
      aria-label="Incoming chat messages"
    >
      {toasts.slice(0, 3).map((toast) => {
        const isGroup = !toast.message.channelId.startsWith('dm_');
        return (
          <div
            key={toast.id}
            role="button"
            tabIndex={0}
            onClick={() => onOpenChannel(toast.message.channelId)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onOpenChannel(toast.message.channelId);
              }
            }}
            className="pointer-events-auto w-full bg-slate-900/95 backdrop-blur-md text-white rounded-2xl border border-emerald-500/40 shadow-2xl p-3 flex items-start gap-3 cursor-pointer hover:bg-slate-900 transition-all animate-in fade-in slide-in-from-top-3 duration-200"
          >
            {/* Avatar Badge */}
            <div className="w-10 h-10 rounded-full bg-[#00a884] text-white flex items-center justify-center font-black text-sm shrink-0 shadow-xs relative">
              {isGroup ? (
                <Users className="w-5 h-5" />
              ) : (
                toast.message.senderName.charAt(0).toUpperCase()
              )}
              <span className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-[#25D366] border-2 border-slate-900 flex items-center justify-center">
                <MessageSquare className="w-2 h-2 text-slate-950" />
              </span>
            </div>

            {/* Message Content */}
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-[#25D366] truncate">
                  {isGroup ? toast.channelTitle : 'Direct Message'}
                </span>
                <span className="text-[10px] text-slate-400 shrink-0">now</span>
              </div>

              <div className="font-bold text-xs text-white truncate mt-0.5">
                {toast.message.senderName}
              </div>

              <p className="text-xs text-slate-300 line-clamp-2 leading-snug mt-0.5 break-words">
                {toast.preview}
              </p>

              <div className="flex items-center gap-2 mt-2">
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#00a884] text-white text-[11px] font-bold">
                  <Reply className="w-3 h-3" />
                  <span>Open & Reply</span>
                </span>
                {onMuteChannel && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onMuteChannel(toast.message.channelId);
                      onDismiss(toast.id);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold cursor-pointer"
                    title="Mute notifications for this chat"
                  >
                    <BellOff className="w-3 h-3" />
                    <span>Mute</span>
                  </button>
                )}
              </div>
            </div>

            {/* Dismiss Button */}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onDismiss(toast.id);
              }}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 shrink-0 cursor-pointer"
              aria-label="Dismiss message notification"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
