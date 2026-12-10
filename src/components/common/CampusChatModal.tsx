import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  MessageSquare,
  Users,
  Send,
  Paperclip,
  Image as ImageIcon,
  Camera,
  Mic,
  X,
  FileText,
  ShieldCheck,
  Check,
  CheckCheck,
  Search,
  Volume2,
  VolumeX,
  ArrowLeft,
  Reply,
  Trash2,
  Download,
  Smile,
  StopCircle,
  Eye,
  AlertCircle,
  Forward,
  Star,
  Pencil,
  Copy,
  Bell,
  BellOff,
  MoreVertical,
  ChevronDown,
  Info
} from 'lucide-react';
import {
  ChatMessage,
  ChatPresence,
  Student,
  StaffMember,
  SchoolClass
} from '../../types/cbt';
import {
  subscribeChatMessages,
  subscribeAllChatMessages,
  subscribeChatPresence,
  updateChatPresence,
  sendChatMessage,
  editChatMessage,
  toggleChatReaction,
  toggleStarChatMessage,
  deleteChatMessage,
  deleteChatMessageForMe,
  clearChatChannelForMe,
  markChatMessagesRead,
  fetchStaffMembers,
  fetchStudents,
  fetchSchoolClasses
} from '../../services/firebase';
import { DEFAULT_SCHOOL_CLASSES } from '../../data/initialSchoolData';

interface CampusChatModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentUser: {
    id: string;
    name: string;
    role: 'super_admin' | 'admin' | 'teacher' | 'student';
    classGrade?: string;
  };
  initialChannelId?: string | null;
  onActiveChannelChange?: (channelId: string | null) => void;
  mutedChannels?: string[];
  onToggleMuteChannel?: (channelId: string) => void;
  soundEnabled?: boolean;
  onToggleSound?: () => void;
  availableStaff?: StaffMember[];
  availableStudents?: Student[];
}

interface ChatChannelItem {
  id: string;
  name: string;
  subtitle: string;
  kind: 'group' | 'teacher' | 'student' | 'audit_dm';
  channelType: ChatMessage['channelType'];
  targetId?: string;
  targetName?: string;
  lastTimestamp?: number;
  lastPreview?: string;
  lastSender?: string;
  lastMsg?: ChatMessage;
  unreadCount: number;
}

// Keep base64 payload <= 385KB so Firestore rule optStr(attachmentUrl, 400000) succeeds reliably
const MAX_BINARY_BYTES = 280 * 1024;
const MAX_DATAURL_CHARS = 385_000;

const normalizeClassId = (cls?: string) =>
  `class-${(cls || 'SS 2').toLowerCase().replace(/\s+/g, '')}`;

const canonicalDmId = (idA: string, idB: string) =>
  `dm_${[idA.trim(), idB.trim()].sort().join('__')}`;

const formatBytes = (bytes: number) => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatDuration = (secs: number) => {
  const m = Math.floor(secs / 60);
  const s = secs % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
};

const formatTimeShort = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
};

const formatListTimestamp = (ts?: number) => {
  if (!ts) return '';
  const d = new Date(ts);
  const now = new Date();
  const isToday =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  if (isToday) {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getDate() === yesterday.getDate() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getFullYear() === yesterday.getFullYear();
  if (isYesterday) return 'Yesterday';
  return d.toLocaleDateString([], { day: '2-digit', month: 'short' });
};

const formatLastSeen = (presence?: ChatPresence): { online: boolean; label: string } => {
  if (!presence || !presence.lastSeen) return { online: false, label: 'offline' };
  const lastMs = new Date(presence.lastSeen).getTime() || 0;
  const ageMs = Date.now() - lastMs;
  if (presence.isOnline && ageMs < 95_000) {
    return { online: true, label: 'online' };
  }
  const d = new Date(lastMs);
  const now = new Date();
  const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const isToday =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  if (isToday) return { online: false, label: `last seen today at ${timeStr}` };
  return {
    online: false,
    label: `last seen ${d.toLocaleDateString([], { day: 'numeric', month: 'short' })} at ${timeStr}`
  };
};

const formatDateDivider = (iso: string) => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const isToday =
    d.getDate() === now.getDate() &&
    d.getMonth() === now.getMonth() &&
    d.getFullYear() === now.getFullYear();
  if (isToday) return 'TODAY';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    d.getDate() === yesterday.getDate() &&
    d.getMonth() === yesterday.getMonth() &&
    d.getFullYear() === yesterday.getFullYear();
  if (isYesterday) return 'YESTERDAY';
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase();
};

const SENDER_COLORS = [
  'text-emerald-700',
  'text-sky-700',
  'text-amber-700',
  'text-purple-700',
  'text-rose-700',
  'text-teal-700',
  'text-indigo-700'
];

const getSenderColor = (name: string) => {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return SENDER_COLORS[Math.abs(hash) % SENDER_COLORS.length];
};

const compressImageFile = (file: File): Promise<{ url: string; sizeLabel: string }> =>
  new Promise((resolve, reject) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const maxDim = 900;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas context unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0, width, height);
      let quality = 0.72;
      let dataUrl = canvas.toDataURL('image/jpeg', quality);
      while (dataUrl.length > MAX_DATAURL_CHARS && quality > 0.3) {
        quality -= 0.12;
        dataUrl = canvas.toDataURL('image/jpeg', quality);
      }
      const approxBytes = Math.round((dataUrl.length * 3) / 4);
      resolve({ url: dataUrl, sizeLabel: formatBytes(approxBytes) });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Invalid image file'));
    };
    img.src = objectUrl;
  });

const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const EMOJI_GROUPS: Record<string, string[]> = {
  Popular: ['😊', '😂', '❤️', '👍', '🙏', '🔥', '👏', '✅', '🎉', '🙌', '💯', '👋'],
  School: ['📚', '📝', '🎓', '✏️', '📐', '🔬', '💻', '📖', '🏆', '⏰', '💡', '❓'],
  Expressions: ['😀', '😄', '😅', '😇', '🤔', '😮', '😢', '🤝', '💪', '👀', '✨', '⭐']
};

export const CampusChatModal: React.FC<CampusChatModalProps> = ({
  isOpen,
  onClose,
  currentUser,
  initialChannelId = null,
  onActiveChannelChange,
  mutedChannels = [],
  onToggleMuteChannel,
  soundEnabled = true,
  onToggleSound,
  availableStaff = [],
  availableStudents = []
}) => {
  const isStaffOrAdmin =
    currentUser.role === 'teacher' ||
    currentUser.role === 'admin' ||
    currentUser.role === 'super_admin';
  const isSuperAdmin = currentUser.role === 'super_admin';

  const defaultChannelId = isStaffOrAdmin
    ? 'staff-general'
    : normalizeClassId(currentUser.classGrade);

  const [activeChannelId, setActiveChannelId] = useState<string>(
    initialChannelId || defaultChannelId
  );
  const [showMobileChat, setShowMobileChat] = useState<boolean>(Boolean(initialChannelId));
  const [sidebarTab, setSidebarTab] = useState<'all' | 'unread' | 'groups' | 'teachers' | 'students' | 'starred' | 'monitor'>('all');
  const [searchQuery, setSearchQuery] = useState('');

  // In-chat search & header menu
  const [showInChatSearch, setShowInChatSearch] = useState(false);
  const [inChatSearchQuery, setInChatSearchQuery] = useState('');
  const [showHeaderMenu, setShowHeaderMenu] = useState(false);

  // Roster & classes directory
  const [staffDirectory, setStaffDirectory] = useState<StaffMember[]>(availableStaff);
  const [studentDirectory, setStudentDirectory] = useState<Student[]>(availableStudents);
  const [classesDirectory, setClassesDirectory] = useState<SchoolClass[]>(DEFAULT_SCHOOL_CLASSES);

  // Live messages & presence state
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [allMessages, setAllMessages] = useState<ChatMessage[]>([]);
  const [presenceMap, setPresenceMap] = useState<Record<string, ChatPresence>>({});
  const [lastReadMap, setLastReadMap] = useState<Record<string, number>>(() => {
    try {
      const raw = localStorage.getItem(`prime_cbt_chat_lastread_${currentUser.id}`);
      return raw ? JSON.parse(raw) : {};
    } catch {
      return {};
    }
  });

  // Composer & media states
  const [inputText, setInputText] = useState('');
  const [replyingTo, setReplyingTo] = useState<ChatMessage | null>(null);
  const [editingMsg, setEditingMsg] = useState<ChatMessage | null>(null);
  const [activeMsgMenuId, setActiveMsgMenuId] = useState<string | null>(null);
  const [forwardingMsg, setForwardingMsg] = useState<ChatMessage | null>(null);
  const [forwardSelectedChannels, setForwardSelectedChannels] = useState<string[]>([]);
  const [messageInfoTarget, setMessageInfoTarget] = useState<ChatMessage | null>(null);

  const [showAttachMenu, setShowAttachMenu] = useState(false);
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [emojiTab, setEmojiTab] = useState<keyof typeof EMOJI_GROUPS>('Popular');
  const [chatNotice, setChatNotice] = useState<{ text: string; tone?: 'error' | 'info' } | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ url: string; name: string } | null>(null);
  const [attachmentPreview, setAttachmentPreview] = useState<{
    url: string;
    type: 'image' | 'audio' | 'document';
    name: string;
    sizeLabel?: string;
    voiceDurationSeconds?: number;
  } | null>(null);

  // Browser push permission state
  const [pushPerm, setPushPerm] = useState<NotificationPermission | 'unsupported'>(() => {
    if (typeof window === 'undefined' || typeof Notification === 'undefined') return 'unsupported';
    return Notification.permission;
  });

  // Live microphone recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<number | null>(null);
  const recordingSecondsRef = useRef<number>(0);

  const imageInputRef = useRef<HTMLInputElement>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const audioInputRef = useRef<HTMLInputElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const typingTimeoutRef = useRef<number | null>(null);
  const lastTypingEmitRef = useRef<number>(0);
  const markedReadIdsRef = useRef<Set<string>>(new Set());

  // Jump directly to notification channel when clicked
  useEffect(() => {
    if (isOpen && initialChannelId) {
      setActiveChannelId(initialChannelId);
      setShowMobileChat(true);
      setReplyingTo(null);
      setEditingMsg(null);
      setActiveMsgMenuId(null);
    }
  }, [isOpen, initialChannelId]);

  useEffect(() => {
    onActiveChannelChange?.(isOpen ? activeChannelId : null);
    return () => {
      if (!isOpen) onActiveChannelChange?.(null);
    };
  }, [isOpen, activeChannelId, onActiveChannelChange]);

  // Load cached directory, subscribe to presence, and run 60s online presence heartbeat ONLY while chat modal is open
  useEffect(() => {
    if (!isOpen) return;
    let mounted = true;

    const buildStaffList = (remoteStaff: StaffMember[]) => {
      if (!mounted) return;
      const staffMap = new Map<string, StaffMember>();
      [...availableStaff, ...remoteStaff].forEach(st => {
        const key = (st.uniqueId || st.id || '').trim();
        if (!key || key === currentUser.id) return;
        staffMap.set(key, { ...st, password: '' });
      });
      setStaffDirectory(Array.from(staffMap.values()));
    };

    if (availableStaff.length > 0) {
      buildStaffList([]);
    } else {
      fetchStaffMembers(false)
        .then(buildStaffList)
        .catch(() => {});
    }

    fetchSchoolClasses(false)
      .then((remoteClasses) => {
        if (mounted && remoteClasses && remoteClasses.length > 0) {
          setClassesDirectory(remoteClasses);
        }
      })
      .catch(() => {});

    const unsubPresence = subscribeChatPresence((map) => {
      if (mounted) setPresenceMap(map);
    });

    const syncModalPresence = (online: boolean) => {
      updateChatPresence({
        userId: currentUser.id,
        userName: currentUser.name,
        role: currentUser.role,
        isOnline: online,
        lastSeen: new Date().toISOString()
      });
    };
    syncModalPresence(true);
    const presenceInterval = window.setInterval(() => {
      if (!document.hidden) syncModalPresence(true);
    }, 60_000);

    const buildStudentList = (remoteStudents: Student[]) => {
      if (!mounted) return;
      const stuMap = new Map<string, Student>();
      [...availableStudents, ...remoteStudents].forEach(stu => {
        const key = (stu.id || stu.admissionNumber || '').trim();
        if (!key || key === currentUser.id) return;
        stuMap.set(key, { ...stu, password: '', accessCode: '' });
      });
      setStudentDirectory(Array.from(stuMap.values()));
    };

    if (availableStudents.length > 0) {
      buildStudentList([]);
    } else {
      fetchStudents(undefined, false)
        .then(buildStudentList)
        .catch(() => {});
    }

    return () => {
      mounted = false;
      window.clearInterval(presenceInterval);
      unsubPresence();
      syncModalPresence(false);
    };
  }, [isOpen, currentUser.id, currentUser.name, currentUser.role, availableStaff, availableStudents]);

  // Subscribe to ALL campus chats for live previews, unread badges, and Starred tab
  useEffect(() => {
    if (!isOpen) return;
    const unsub = subscribeAllChatMessages((msgs) => {
      setAllMessages(msgs);
    });
    return () => unsub();
  }, [isOpen]);

  // Subscribe to currently selected conversation & mark incoming as read (deduplicated)
  useEffect(() => {
    if (!isOpen || !activeChannelId) return;
    const unsub = subscribeChatMessages(activeChannelId, (msgs) => {
      const visible = msgs.filter(m => !(m.deletedFor || []).includes(currentUser.id));
      setMessages(visible);

      const newlyUnread = visible.filter(m => {
        if (!m.id || m.senderId === currentUser.id) return false;
        if ((m.readBy || []).includes(currentUser.id)) {
          markedReadIdsRef.current.add(m.id);
          return false;
        }
        if (markedReadIdsRef.current.has(m.id)) return false;
        markedReadIdsRef.current.add(m.id);
        return true;
      });
      if (newlyUnread.length > 0) {
        markChatMessagesRead(newlyUnread, currentUser.id);
      }

      setLastReadMap(prev => {
        const next = { ...prev, [activeChannelId]: Date.now() };
        try {
          localStorage.setItem(`prime_cbt_chat_lastread_${currentUser.id}`, JSON.stringify(next));
        } catch {}
        return next;
      });
      setTimeout(() => {
        messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
      }, 60);
    });
    return () => unsub();
  }, [activeChannelId, isOpen, currentUser.id]);

  // Emit live typing status
  const emitTypingStatus = useCallback(
    (isTypingNow: boolean) => {
      const now = Date.now();
      if (isTypingNow && now - lastTypingEmitRef.current < 1600) return;
      lastTypingEmitRef.current = now;
      updateChatPresence({
        userId: currentUser.id,
        userName: currentUser.name,
        role: currentUser.role,
        isOnline: true,
        lastSeen: new Date().toISOString(),
        typingInChannelId: isTypingNow ? activeChannelId : '',
        typingAt: isTypingNow ? new Date().toISOString() : ''
      });
    },
    [currentUser, activeChannelId]
  );

  // Cleanup active recorder & typing on close
  useEffect(() => {
    if (!isOpen && isRecording) {
      cancelVoiceRecording();
    }
    if (!isOpen) {
      emitTypingStatus(false);
    }
    return () => {
      if (recordingTimerRef.current) {
        window.clearInterval(recordingTimerRef.current);
      }
      if (typingTimeoutRef.current) {
        window.clearTimeout(typingTimeoutRef.current);
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try { mediaRecorderRef.current.stop(); } catch {}
      }
    };
  }, [isOpen]);

  // Active typers per channel (fresh within 5 seconds)
  const typingByChannel = useMemo(() => {
    const map: Record<string, string[]> = {};
    const now = Date.now();
    Object.values(presenceMap).forEach(p => {
      if (!p || p.userId === currentUser.id || !p.typingInChannelId || !p.typingAt) return;
      const age = now - (new Date(p.typingAt).getTime() || 0);
      if (age <= 5500) {
        if (!map[p.typingInChannelId]) map[p.typingInChannelId] = [];
        map[p.typingInChannelId].push(p.userName);
      }
    });
    return map;
  }, [presenceMap, currentUser.id]);

  // Compute aggregated channel stats
  const channelStats = useMemo(() => {
    const stats: Record<
      string,
      { lastMsg?: ChatMessage; lastTs: number; unread: number; channelName?: string }
    > = {};

    allMessages.forEach(msg => {
      if (msg.deletedFor?.includes(currentUser.id)) return;
      const ts = new Date(msg.timestamp).getTime() || 0;
      const existing = stats[msg.channelId];
      if (!existing) {
        stats[msg.channelId] = {
          lastMsg: msg,
          lastTs: ts,
          unread: 0,
          channelName: msg.channelName
        };
      } else if (ts >= existing.lastTs) {
        existing.lastMsg = msg;
        existing.lastTs = ts;
        if (msg.channelName) existing.channelName = msg.channelName;
      }

      const lastRead = lastReadMap[msg.channelId] || 0;
      const isAlreadyRead = (msg.readBy || []).includes(currentUser.id);
      if (
        msg.channelId !== activeChannelId &&
        msg.senderId !== currentUser.id &&
        ts > lastRead &&
        !isAlreadyRead &&
        !msg.deleted
      ) {
        stats[msg.channelId].unread += 1;
      }
    });

    return stats;
  }, [allMessages, lastReadMap, activeChannelId, currentUser.id]);

  const formatPreview = (msg?: ChatMessage) => {
    if (!msg) return '';
    if (msg.deleted) return '🚫 This message was deleted';
    if (msg.attachmentType === 'image') return msg.text ? `📷 ${msg.text}` : '📷 Photo';
    if (msg.attachmentType === 'audio') return msg.voiceDurationSeconds ? `🎤 Voice note (${formatDuration(msg.voiceDurationSeconds)})` : '🎵 Audio message';
    if (msg.attachmentType === 'document') return `📎 ${msg.attachmentName || 'Document'}`;
    return msg.text || '';
  };

  // Build unified sidebar channels list based on role
  const channels = useMemo<ChatChannelItem[]>(() => {
    const list: ChatChannelItem[] = [];
    const seenIds = new Set<string>();

    const attachStats = (item: Omit<ChatChannelItem, 'unreadCount' | 'lastTimestamp' | 'lastPreview' | 'lastSender' | 'lastMsg'>): ChatChannelItem => {
      const st = channelStats[item.id];
      return {
        ...item,
        lastTimestamp: st?.lastTs,
        lastPreview: st?.lastMsg ? formatPreview(st.lastMsg) : undefined,
        lastSender: st?.lastMsg?.senderId === currentUser.id ? 'You' : st?.lastMsg?.senderName,
        lastMsg: st?.lastMsg,
        unreadCount: st?.unread || 0
      };
    };

    if (isStaffOrAdmin) {
      seenIds.add('staff-general');
      list.push(
        attachStats({
          id: 'staff-general',
          name: 'Faculty Staff Room',
          subtitle: 'Teachers & Administration group chat',
          kind: 'group',
          channelType: 'staff_group'
        })
      );

      seenIds.add('campus-general');
      list.push(
        attachStats({
          id: 'campus-general',
          name: 'Campus General Forum',
          subtitle: 'School-wide faculty & student updates',
          kind: 'group',
          channelType: 'campus_group'
        })
      );

      classesDirectory.forEach(cls => {
        const cid = normalizeClassId(cls.code || cls.name);
        if (seenIds.has(cid)) return;
        seenIds.add(cid);
        list.push(
          attachStats({
            id: cid,
            name: `${cls.code || cls.name} Class Room`,
            subtitle: `${cls.name} students & subject teachers`,
            kind: 'group',
            channelType: 'student_class_group'
          })
        );
      });
    } else {
      const ownClassId = normalizeClassId(currentUser.classGrade);
      seenIds.add(ownClassId);
      list.push(
        attachStats({
          id: ownClassId,
          name: `${currentUser.classGrade || 'SS 2'} Class Room`,
          subtitle: 'Classmates & subject teachers group',
          kind: 'group',
          channelType: 'student_class_group'
        })
      );

      seenIds.add('campus-students');
      list.push(
        attachStats({
          id: 'campus-students',
          name: 'All Students Study Forum',
          subtitle: 'School-wide student study & peer group',
          kind: 'group',
          channelType: 'campus_group'
        })
      );

      seenIds.add('campus-general');
      list.push(
        attachStats({
          id: 'campus-general',
          name: 'Campus General Forum',
          subtitle: 'School-wide announcements & discussions',
          kind: 'group',
          channelType: 'campus_group'
        })
      );
    }

    staffDirectory.forEach(st => {
      const targetId = st.uniqueId || st.id;
      if (!targetId || targetId === currentUser.id) return;
      const cid = canonicalDmId(currentUser.id, targetId);
      if (seenIds.has(cid)) return;
      seenIds.add(cid);
      list.push(
        attachStats({
          id: cid,
          name: st.fullName,
          subtitle: st.assignedSubjectNames?.length ? `Teacher · ${st.assignedSubjectNames.slice(0, 2).join(', ')}` : 'Faculty Teacher',
          kind: 'teacher',
          channelType: currentUser.role === 'student' ? 'student_to_teacher' : 'direct_teacher',
          targetId,
          targetName: st.fullName
        })
      );
    });

    const sortedStudents = [...studentDirectory].sort((a, b) => {
      if (currentUser.classGrade) {
        const aSame = a.classGrade === currentUser.classGrade ? 0 : 1;
        const bSame = b.classGrade === currentUser.classGrade ? 0 : 1;
        if (aSame !== bSame) return aSame - bSame;
      }
      return a.fullName.localeCompare(b.fullName);
    });

    sortedStudents.forEach(stu => {
      const targetId = stu.id || stu.admissionNumber;
      if (!targetId || targetId === currentUser.id) return;
      const cid = canonicalDmId(currentUser.id, targetId);
      if (seenIds.has(cid)) return;
      seenIds.add(cid);
      list.push(
        attachStats({
          id: cid,
          name: stu.fullName,
          subtitle: `Student · ${stu.classGrade} (${stu.admissionNumber})`,
          kind: 'student',
          channelType: currentUser.role === 'student' ? 'direct_student' : 'student_to_teacher',
          targetId,
          targetName: stu.fullName
        })
      );
    });

    if (isSuperAdmin) {
      Object.entries(channelStats).forEach(([cid, st]) => {
        if (seenIds.has(cid)) return;
        seenIds.add(cid);
        list.push({
          id: cid,
          name: st.channelName || cid,
          subtitle: cid.startsWith('dm_') ? 'Private DM Audit (Super Admin)' : 'Campus Thread Audit',
          kind: 'audit_dm',
          channelType: st.lastMsg?.channelType || 'direct_student',
          lastTimestamp: st.lastTs,
          lastPreview: st.lastMsg ? formatPreview(st.lastMsg) : undefined,
          lastSender: st.lastMsg?.senderName,
          lastMsg: st.lastMsg,
          unreadCount: 0
        });
      });
    }

    return list.sort((a, b) => {
      const tsA = a.lastTimestamp || 0;
      const tsB = b.lastTimestamp || 0;
      if (tsA !== tsB) return tsB - tsA;
      if (a.kind === 'group' && b.kind !== 'group') return -1;
      if (b.kind === 'group' && a.kind !== 'group') return 1;
      return a.name.localeCompare(b.name);
    });
  }, [channelStats, isStaffOrAdmin, isSuperAdmin, classesDirectory, staffDirectory, studentDirectory, currentUser]);

  const starredMessages = useMemo(() => {
    return allMessages.filter(
      m =>
        !m.deleted &&
        !m.deletedFor?.includes(currentUser.id) &&
        (m.starredBy || []).includes(currentUser.id)
    );
  }, [allMessages, currentUser.id]);

  const filteredChannels = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return channels.filter(c => {
      if (sidebarTab === 'unread' && c.unreadCount === 0) return false;
      if (sidebarTab === 'groups' && c.kind !== 'group') return false;
      if (sidebarTab === 'teachers' && c.kind !== 'teacher') return false;
      if (sidebarTab === 'students' && c.kind !== 'student') return false;
      if (sidebarTab === 'monitor' && c.kind !== 'audit_dm') return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.subtitle.toLowerCase().includes(q) ||
        (c.lastPreview || '').toLowerCase().includes(q)
      );
    });
  }, [channels, sidebarTab, searchQuery]);

  const activeChannel = useMemo(
    () => channels.find(c => c.id === activeChannelId) || channels[0],
    [channels, activeChannelId]
  );

  // Filter visible messages by in-chat search query
  const displayedMessages = useMemo(() => {
    const q = inChatSearchQuery.trim().toLowerCase();
    if (!showInChatSearch || !q) return messages;
    return messages.filter(
      m =>
        m.text?.toLowerCase().includes(q) ||
        m.senderName?.toLowerCase().includes(q) ||
        m.attachmentName?.toLowerCase().includes(q)
    );
  }, [messages, showInChatSearch, inChatSearchQuery]);

  // Directory lookup for Message Info
  const userNameLookup = useMemo(() => {
    const map: Record<string, string> = { [currentUser.id]: `${currentUser.name} (You)` };
    staffDirectory.forEach(s => {
      if (s.uniqueId) map[s.uniqueId] = s.fullName;
      if (s.id) map[s.id] = s.fullName;
    });
    studentDirectory.forEach(s => {
      if (s.id) map[s.id] = s.fullName;
      if (s.admissionNumber) map[s.admissionNumber] = s.fullName;
    });
    Object.values(presenceMap).forEach(p => {
      if (p.userId && p.userName) map[p.userId] = p.userName;
    });
    return map;
  }, [currentUser, staffDirectory, studentDirectory, presenceMap]);

  useEffect(() => {
    if (!isStaffOrAdmin && activeChannelId === 'staff-general') {
      setActiveChannelId(normalizeClassId(currentUser.classGrade));
    }
  }, [isStaffOrAdmin, activeChannelId, currentUser.classGrade]);

  const showTempNotice = (text: string, tone: 'error' | 'info' = 'error') => {
    setChatNotice({ text, tone });
    window.setTimeout(() => setChatNotice(null), 3500);
  };

  // Request OS Browser Notification Permission
  const handleRequestPushAlerts = async () => {
    if (typeof Notification === 'undefined') {
      showTempNotice('In-app screen alerts are active; OS push notifications are unavailable on this browser.', 'info');
      return;
    }
    try {
      const result = await Notification.requestPermission();
      setPushPerm(result);
      if (result === 'granted') {
        showTempNotice('Desktop & lock-screen message notifications enabled!', 'info');
      } else {
        showTempNotice('Browser notification permission blocked. In-app WhatsApp popups will still show.', 'info');
      }
    } catch {
      showTempNotice('Could not request browser notification permission.', 'info');
    }
  };

  // Media Upload Handlers
  const handleImageSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setShowAttachMenu(false);
    if (!file) return;

    try {
      const { url, sizeLabel } = await compressImageFile(file);
      if (url.length > MAX_DATAURL_CHARS) {
        showTempNotice('Image is still too large after compression. Please select a smaller photo.');
        return;
      }
      setAttachmentPreview({ url, type: 'image', name: file.name || 'photo.jpg', sizeLabel });
    } catch {
      showTempNotice('Could not read selected image file.');
    }
  };

  const handleFileSelected = (e: React.ChangeEvent<HTMLInputElement>, type: 'document' | 'audio') => {
    const file = e.target.files?.[0];
    e.target.value = '';
    setShowAttachMenu(false);
    if (!file) return;

    if (file.size > MAX_BINARY_BYTES) {
      showTempNotice(`File too large (${formatBytes(file.size)}). Maximum allowed size is 280 KB for instant sync.`);
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = reader.result as string;
      if (dataUrl.length > MAX_DATAURL_CHARS) {
        showTempNotice('Encoded file exceeds 385 KB Firestore limit. Please send a smaller file.');
        return;
      }
      setAttachmentPreview({
        url: dataUrl,
        type,
        name: file.name,
        sizeLabel: formatBytes(file.size)
      });
    };
    reader.onerror = () => showTempNotice('Failed to read file.');
    reader.readAsDataURL(file);
  };

  // Voice Recording
  const startVoiceRecording = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showTempNotice('Microphone recording is not supported in this browser. Use Attach Audio File instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      audioChunksRef.current = [];
      recordingSecondsRef.current = 0;
      setRecordingSeconds(0);
      setIsRecording(true);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        stream.getTracks().forEach(t => t.stop());
        if (recordingTimerRef.current) {
          window.clearInterval(recordingTimerRef.current);
          recordingTimerRef.current = null;
        }
      };

      recorder.start();
      mediaRecorderRef.current = recorder;

      recordingTimerRef.current = window.setInterval(() => {
        recordingSecondsRef.current += 1;
        setRecordingSeconds(recordingSecondsRef.current);
        if (recordingSecondsRef.current >= 45) {
          stopAndAttachVoiceNote(true);
        }
      }, 1000);
    } catch {
      showTempNotice('Microphone permission denied. Enable microphone access or upload an audio file.');
    }
  };

  const cancelVoiceRecording = () => {
    if (recordingTimerRef.current) {
      window.clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (mediaRecorderRef.current) {
      mediaRecorderRef.current.onstop = () => {
        mediaRecorderRef.current?.stream?.getTracks().forEach(t => t.stop());
      };
      if (mediaRecorderRef.current.state !== 'inactive') {
        try { mediaRecorderRef.current.stop(); } catch {}
      }
    }
    audioChunksRef.current = [];
    setIsRecording(false);
    setRecordingSeconds(0);
  };

  const stopAndAttachVoiceNote = (sendImmediately = false) => {
    const recorder = mediaRecorderRef.current;
    if (!recorder) return;

    const finalDuration = Math.max(1, recordingSecondsRef.current);
    const stream = recorder.stream;

    recorder.onstop = () => {
      stream.getTracks().forEach(t => t.stop());
      if (recordingTimerRef.current) {
        window.clearInterval(recordingTimerRef.current);
        recordingTimerRef.current = null;
      }
      const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
      setIsRecording(false);
      setRecordingSeconds(0);

      if (blob.size > MAX_BINARY_BYTES) {
        showTempNotice(`Voice note too large (${formatBytes(blob.size)}). Keep recordings under 40 seconds.`);
        return;
      }

      const reader = new FileReader();
      reader.onload = async () => {
        const audioUrl = reader.result as string;
        const name = `voice_note_${Date.now()}.webm`;
        const sizeLabel = formatBytes(blob.size);
        if (sendImmediately) {
          await dispatchMessage('', {
            url: audioUrl,
            type: 'audio',
            name,
            sizeLabel,
            voiceDurationSeconds: finalDuration
          });
        } else {
          setAttachmentPreview({
            url: audioUrl,
            type: 'audio',
            name,
            sizeLabel,
            voiceDurationSeconds: finalDuration
          });
        }
      };
      reader.readAsDataURL(blob);
    };

    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
  };

  const dispatchMessage = async (
    textToSend: string,
    attachmentOverride?: {
      url: string;
      type: 'image' | 'audio' | 'document';
      name: string;
      sizeLabel?: string;
      voiceDurationSeconds?: number;
    } | null
  ) => {
    const cleanText = textToSend.trim();

    if (editingMsg) {
      if (!cleanText) return;
      const target = editingMsg;
      setEditingMsg(null);
      setInputText('');
      emitTypingStatus(false);
      await editChatMessage(target.id, target.channelId, cleanText);
      return;
    }

    const media = attachmentOverride !== undefined ? attachmentOverride : attachmentPreview;
    if (!cleanText && !media) return;

    const targetChannelName =
      activeChannel?.targetId && activeChannel?.targetName
        ? `${currentUser.name} ↔ ${activeChannel.targetName}`
        : activeChannel?.name || activeChannelId;

    const newMsg: ChatMessage = {
      id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      channelId: activeChannelId,
      channelName: targetChannelName,
      channelType: activeChannel?.channelType || 'campus_group',
      senderId: currentUser.id,
      senderName: currentUser.name,
      senderRole: currentUser.role,
      recipientId: activeChannel?.targetId,
      recipientName: activeChannel?.targetName,
      text: cleanText,
      attachmentUrl: media?.url,
      attachmentType: media?.type,
      attachmentName: media?.name,
      attachmentSize: media?.sizeLabel,
      voiceDurationSeconds: media?.voiceDurationSeconds,
      replyToId: replyingTo?.id,
      replyToSender: replyingTo?.senderName,
      replyToText: replyingTo
        ? replyingTo.text || (replyingTo.attachmentType === 'image' ? '📷 Photo' : replyingTo.attachmentType === 'audio' ? '🎤 Voice note' : `📎 ${replyingTo.attachmentName || 'Attachment'}`)
        : undefined,
      deliveredTo: [currentUser.id],
      readBy: [currentUser.id],
      timestamp: new Date().toISOString()
    };

    setMessages(prev => [...prev, newMsg]);
    if (attachmentOverride === undefined) {
      setInputText('');
      setAttachmentPreview(null);
    }
    setReplyingTo(null);
    setShowEmojiPicker(false);
    emitTypingStatus(false);
    setTimeout(() => {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }, 40);

    await sendChatMessage(newMsg);
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    await dispatchMessage(inputText);
  };

  const handleComposerChange = (val: string) => {
    setInputText(val);
    if (val.trim().length > 0) {
      emitTypingStatus(true);
      if (typingTimeoutRef.current) window.clearTimeout(typingTimeoutRef.current);
      typingTimeoutRef.current = window.setTimeout(() => {
        emitTypingStatus(false);
      }, 3500);
    } else {
      emitTypingStatus(false);
    }
  };

  const handleForwardSubmit = async () => {
    if (!forwardingMsg || forwardSelectedChannels.length === 0) return;
    const targets = channels.filter(c => forwardSelectedChannels.includes(c.id));
    setForwardingMsg(null);
    setForwardSelectedChannels([]);

    for (const target of targets) {
      const fwdMsg: ChatMessage = {
        id: `chat-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        channelId: target.id,
        channelName:
          target.targetId && target.targetName
            ? `${currentUser.name} ↔ ${target.targetName}`
            : target.name,
        channelType: target.channelType,
        senderId: currentUser.id,
        senderName: currentUser.name,
        senderRole: currentUser.role,
        recipientId: target.targetId,
        recipientName: target.targetName,
        text: forwardingMsg.text,
        attachmentUrl: forwardingMsg.attachmentUrl,
        attachmentType: forwardingMsg.attachmentType,
        attachmentName: forwardingMsg.attachmentName,
        attachmentSize: forwardingMsg.attachmentSize,
        voiceDurationSeconds: forwardingMsg.voiceDurationSeconds,
        isForwarded: true,
        forwardedFromName: forwardingMsg.senderName,
        deliveredTo: [currentUser.id],
        readBy: [currentUser.id],
        timestamp: new Date().toISOString()
      };
      await sendChatMessage(fwdMsg);
    }
    showTempNotice(`Forwarded to ${targets.length} chat${targets.length > 1 ? 's' : ''}!`, 'info');
  };

  const handleDeleteForEveryone = async (msg: ChatMessage) => {
    if (msg.senderId !== currentUser.id && !isSuperAdmin) return;
    setActiveMsgMenuId(null);
    await deleteChatMessage(msg.id, msg.channelId);
  };

  const handleDeleteForMe = async (msg: ChatMessage) => {
    setActiveMsgMenuId(null);
    await deleteChatMessageForMe(msg.id, msg.channelId, currentUser.id);
  };

  const handleCopyText = async (msg: ChatMessage) => {
    setActiveMsgMenuId(null);
    if (!msg.text) return;
    try {
      await navigator.clipboard.writeText(msg.text);
      showTempNotice('Message copied to clipboard', 'info');
    } catch {
      showTempNotice('Unable to copy text');
    }
  };

  const renderMessageTicks = (msg: ChatMessage) => {
    const othersRead = (msg.readBy || []).some(id => id !== currentUser.id);
    const othersDelivered = (msg.deliveredTo || []).some(id => id !== currentUser.id);
    if (othersRead) {
      return <CheckCheck className="w-3.5 h-3.5 text-[#53bdeb]" aria-label="Read" />;
    }
    if (othersDelivered) {
      return <CheckCheck className="w-3.5 h-3.5 text-slate-400" aria-label="Delivered" />;
    }
    return <Check className="w-3.5 h-3.5 text-slate-400" aria-label="Sent" />;
  };

  if (!isOpen) return null;

  let lastDateLabel = '';
  const activeTypers = typingByChannel[activeChannelId] || [];
  const activeTargetPresence = activeChannel?.targetId ? presenceMap[activeChannel.targetId] : undefined;
  const activeOnlineState = formatLastSeen(activeTargetPresence);
  const isMutedActive = mutedChannels.includes(activeChannelId);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 backdrop-blur-xs flex items-center justify-center p-0 sm:p-4 overflow-hidden"
      onClick={() => {
        setActiveMsgMenuId(null);
        setShowHeaderMenu(false);
      }}
    >
      <div
        className="bg-[#f0f2f5] sm:rounded-2xl max-w-6xl w-full h-full sm:h-[90vh] shadow-2xl border border-slate-300 flex overflow-hidden relative"
        onClick={(e) => e.stopPropagation()}
      >
        {/* ============================================================
            LEFT PANE: WHATSAPP CHATS & DIRECTORY SIDEBAR
           ============================================================ */}
        <div
          className={`${
            showMobileChat ? 'hidden md:flex' : 'flex'
          } w-full md:w-80 lg:w-96 bg-white border-r border-slate-200 flex-col shrink-0`}
        >
          {/* WhatsApp Header */}
          <div className="px-4 py-3 bg-[#008069] text-white flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-full bg-white/20 border border-white/30 flex items-center justify-center font-black text-sm shrink-0 relative">
                {currentUser.name.charAt(0).toUpperCase()}
                <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-[#25D366] border-2 border-[#008069]" />
              </div>
              <div className="min-w-0">
                <div className="font-bold text-sm truncate leading-tight">{currentUser.name}</div>
                <div className="text-[10px] text-emerald-100 uppercase tracking-wider font-semibold">
                  {currentUser.role.replace('_', ' ')} {currentUser.classGrade ? `· ${currentUser.classGrade}` : ''}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {onToggleSound && (
                <button
                  type="button"
                  onClick={onToggleSound}
                  className="p-1.5 rounded-lg hover:bg-white/15 text-white transition-colors cursor-pointer"
                  title={soundEnabled ? 'Mute chat notification chimes' : 'Enable chat notification chimes'}
                >
                  {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4 text-emerald-200" />}
                </button>
              )}
              {pushPerm !== 'unsupported' && pushPerm !== 'granted' && (
                <button
                  type="button"
                  onClick={handleRequestPushAlerts}
                  className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-amber-200 transition-colors cursor-pointer"
                  title="Enable lock-screen & browser popup notifications"
                >
                  <Bell className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="p-1.5 rounded-lg hover:bg-white/15 text-white transition-colors cursor-pointer"
                title="Close Campus Chat"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* Search Input + Filter Tabs */}
          <div className="p-2.5 bg-white border-b border-slate-100 shrink-0 space-y-2">
            <div className="relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search or start new chat..."
                className="w-full pl-9 pr-3 py-1.5 text-xs bg-[#f0f2f5] border border-transparent focus:border-[#008069] focus:bg-white rounded-lg focus:outline-hidden text-slate-800"
              />
            </div>

            <div className="flex items-center gap-1 overflow-x-auto pb-0.5 text-[11px] font-semibold">
              {(
                [
                  { id: 'all', label: 'All' },
                  { id: 'unread', label: 'Unread' },
                  { id: 'groups', label: 'Groups' },
                  { id: 'teachers', label: 'Teachers' },
                  { id: 'students', label: 'Students' },
                  { id: 'starred', label: `Starred (${starredMessages.length})` },
                  ...(isSuperAdmin ? [{ id: 'monitor', label: 'Audit' }] : [])
                ] as Array<{ id: typeof sidebarTab; label: string }>
              ).map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSidebarTab(tab.id)}
                  className={`px-2.5 py-1 rounded-lg shrink-0 transition-colors cursor-pointer whitespace-nowrap ${
                    sidebarTab === tab.id
                      ? 'bg-[#d9fdd3] text-[#008069] font-bold'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          {/* Starred Messages View OR Chat List */}
          <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
            {sidebarTab === 'starred' ? (
              starredMessages.length === 0 ? (
                <div className="p-8 text-center text-xs text-slate-400 space-y-2">
                  <Star className="w-7 h-7 mx-auto text-amber-400" />
                  <p>No starred messages yet. Tap the menu on any message bubble to star important notes.</p>
                </div>
              ) : (
                starredMessages.map(m => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => {
                      setActiveChannelId(m.channelId);
                      setShowMobileChat(true);
                      setSidebarTab('all');
                    }}
                    className="w-full p-3 text-left hover:bg-slate-50 space-y-1 cursor-pointer"
                  >
                    <div className="flex items-center justify-between text-[10px] text-slate-500">
                      <span className="font-bold text-[#008069] truncate">
                        {m.senderName} · {m.channelName || m.channelId}
                      </span>
                      <span className="flex items-center gap-1 shrink-0">
                        <Star className="w-3 h-3 text-amber-500 fill-amber-400" />
                        {formatTimeShort(m.timestamp)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-800 line-clamp-2">{formatPreview(m)}</p>
                  </button>
                ))
              )
            ) : filteredChannels.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-400">
                No matching chats or contacts found.
              </div>
            ) : (
              filteredChannels.map(item => {
                const isSelected = item.id === activeChannelId;
                const itemTypers = typingByChannel[item.id] || [];
                const targetOnline = item.targetId ? formatLastSeen(presenceMap[item.targetId]).online : false;
                const isMuted = mutedChannels.includes(item.id);
                const lastSentByMe = item.lastMsg?.senderId === currentUser.id;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveChannelId(item.id);
                      setShowMobileChat(true);
                      setReplyingTo(null);
                      setEditingMsg(null);
                      setActiveMsgMenuId(null);
                    }}
                    className={`w-full px-3.5 py-3 text-left flex items-center gap-3 transition-colors cursor-pointer ${
                      isSelected ? 'bg-[#f0f2f5]' : 'hover:bg-slate-50 bg-white'
                    }`}
                  >
                    <div
                      className={`w-11 h-11 rounded-full flex items-center justify-center font-black text-sm shrink-0 relative ${
                        item.kind === 'group'
                          ? 'bg-[#008069]/15 text-[#008069]'
                          : item.kind === 'teacher'
                          ? 'bg-amber-100 text-amber-800'
                          : item.kind === 'audit_dm'
                          ? 'bg-purple-100 text-purple-800'
                          : 'bg-sky-100 text-sky-800'
                      }`}
                    >
                      {item.kind === 'group' ? (
                        <Users className="w-5 h-5" />
                      ) : item.kind === 'audit_dm' ? (
                        <Eye className="w-5 h-5" />
                      ) : (
                        item.name.charAt(0).toUpperCase()
                      )}
                      {targetOnline && (
                        <span className="absolute bottom-0 right-0 w-3 h-3 rounded-full bg-[#25D366] border-2 border-white" title="Online" />
                      )}
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-xs text-slate-900 truncate flex items-center gap-1">
                          <span className="truncate">{item.name}</span>
                          {isMuted && <BellOff className="w-3 h-3 text-slate-400 shrink-0" />}
                        </span>
                        {item.lastTimestamp ? (
                          <span
                            className={`text-[10px] shrink-0 ${
                              item.unreadCount > 0 ? 'text-[#25D366] font-bold' : 'text-slate-400'
                            }`}
                          >
                            {formatListTimestamp(item.lastTimestamp)}
                          </span>
                        ) : null}
                      </div>

                      <div className="flex items-center justify-between gap-2 mt-0.5">
                        {itemTypers.length > 0 ? (
                          <p className="text-[11px] font-bold text-[#00a884] truncate">
                            {item.kind === 'group' ? `${itemTypers[0]} is typing...` : 'typing...'}
                          </p>
                        ) : (
                          <p className="text-[11px] text-slate-500 truncate flex items-center gap-1">
                            {lastSentByMe && item.lastMsg && !item.lastMsg.deleted && (
                              <span className="shrink-0 inline-flex">{renderMessageTicks(item.lastMsg)}</span>
                            )}
                            <span className="truncate">
                              {item.lastPreview
                                ? `${item.lastSender && item.lastSender !== 'You' && item.kind === 'group' ? `${item.lastSender}: ` : ''}${item.lastPreview}`
                                : item.subtitle}
                            </span>
                          </p>
                        )}

                        {item.unreadCount > 0 && (
                          <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#25D366] text-white text-[10px] font-black flex items-center justify-center shrink-0">
                            {item.unreadCount}
                          </span>
                        )}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="px-3 py-2 bg-emerald-50 border-t border-emerald-200 text-[10px] text-emerald-950 flex items-center justify-between gap-1.5 shrink-0">
            <span className="flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#008069] shrink-0" />
              <span>End-to-end school network</span>
            </span>
            <span className="font-semibold text-[#008069]">WhatsApp Sync</span>
          </div>
        </div>

        {/* ============================================================
            RIGHT PANE: ACTIVE WHATSAPP CONVERSATION WINDOW
           ============================================================ */}
        <div
          className={`${
            showMobileChat ? 'flex' : 'hidden md:flex'
          } flex-1 flex-col bg-[#efeae2] overflow-hidden relative`}
        >
          {/* WhatsApp Doodle Wallpaper */}
          <div
            className="pointer-events-none absolute inset-0 opacity-[0.06]"
            style={{
              backgroundImage:
                'radial-gradient(#008069 1px, transparent 1px), radial-gradient(#075e54 1px, #efeae2 1px)',
              backgroundSize: '28px 28px',
              backgroundPosition: '0 0, 14px 14px'
            }}
          />

          {/* Top Conversation Bar */}
          <div className="relative z-20 px-3 sm:px-4 py-2.5 bg-[#f0f2f5] border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setShowMobileChat(false)}
                className="md:hidden p-1.5 rounded-full hover:bg-slate-200 text-slate-700 cursor-pointer"
                aria-label="Back to chats"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>

              <div
                className={`w-10 h-10 rounded-full flex items-center justify-center font-black text-sm shrink-0 relative ${
                  activeChannel?.kind === 'group'
                    ? 'bg-[#008069] text-white'
                    : activeChannel?.kind === 'teacher'
                    ? 'bg-amber-600 text-white'
                    : 'bg-sky-700 text-white'
                }`}
              >
                {activeChannel?.kind === 'group' ? (
                  <Users className="w-5 h-5" />
                ) : (
                  (activeChannel?.name || 'C').charAt(0).toUpperCase()
                )}
                {activeChannel?.targetId && activeOnlineState.online && (
                  <span className="absolute bottom-0 right-0 w-2.5 h-2.5 rounded-full bg-[#25D366] border-2 border-[#f0f2f5]" />
                )}
              </div>

              <div className="min-w-0">
                <h4 className="font-bold text-sm text-slate-900 truncate flex items-center gap-1.5">
                  <span className="truncate">{activeChannel?.name || 'Campus Chat'}</span>
                  {isMutedActive && <BellOff className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
                </h4>
                <p className={`text-[11px] truncate ${activeTypers.length > 0 || activeOnlineState.online ? 'text-[#00a884] font-semibold' : 'text-slate-500'}`}>
                  {activeTypers.length > 0
                    ? activeChannel?.kind === 'group'
                      ? `${activeTypers.slice(0, 2).join(', ')} typing...`
                      : 'typing...'
                    : activeChannel?.targetId
                    ? activeOnlineState.label
                    : activeChannel?.subtitle || 'Tap here for group updates'}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0 relative">
              <button
                type="button"
                onClick={() => {
                  setShowInChatSearch(s => !s);
                  setInChatSearchQuery('');
                }}
                className={`p-2 rounded-lg transition-colors cursor-pointer ${
                  showInChatSearch ? 'bg-[#d9fdd3] text-[#008069]' : 'text-slate-600 hover:bg-slate-200'
                }`}
                title="Search messages in this chat"
              >
                <Search className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setShowHeaderMenu(m => !m);
                }}
                className="p-2 rounded-lg text-slate-600 hover:bg-slate-200 cursor-pointer"
                title="Chat options"
              >
                <MoreVertical className="w-4 h-4" />
              </button>

              {showHeaderMenu && (
                <div
                  className="absolute right-0 top-11 w-56 bg-white rounded-xl shadow-xl border border-slate-200 py-1.5 z-40 text-xs text-slate-800"
                  onClick={(e) => e.stopPropagation()}
                >
                  {onToggleMuteChannel && (
                    <button
                      type="button"
                      onClick={() => {
                        onToggleMuteChannel(activeChannelId);
                        setShowHeaderMenu(false);
                      }}
                      className="w-full px-3.5 py-2 text-left hover:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                    >
                      {isMutedActive ? <Bell className="w-4 h-4 text-[#008069]" /> : <BellOff className="w-4 h-4 text-slate-500" />}
                      <span>{isMutedActive ? 'Unmute notifications' : 'Mute notifications'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSidebarTab('starred');
                      setShowMobileChat(false);
                      setShowHeaderMenu(false);
                    }}
                    className="w-full px-3.5 py-2 text-left hover:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Star className="w-4 h-4 text-amber-500" />
                    <span>Starred messages</span>
                  </button>
                  {pushPerm !== 'unsupported' && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowHeaderMenu(false);
                        handleRequestPushAlerts();
                      }}
                      className="w-full px-3.5 py-2 text-left hover:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                    >
                      <Bell className="w-4 h-4 text-blue-600" />
                      <span>{pushPerm === 'granted' ? 'Browser Alerts Active' : 'Enable Lock-Screen Alerts'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={async () => {
                      setShowHeaderMenu(false);
                      await clearChatChannelForMe(activeChannelId, messages, currentUser.id);
                      showTempNotice('Chat cleared for you', 'info');
                    }}
                    className="w-full px-3.5 py-2 text-left hover:bg-rose-50 text-rose-700 flex items-center gap-2.5 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                    <span>Clear chat</span>
                  </button>
                </div>
              )}

              <button
                type="button"
                onClick={onClose}
                className="hidden md:flex p-1.5 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-200 cursor-pointer"
                title="Close Chat"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>

          {/* In-Chat Search Strip */}
          {showInChatSearch && (
            <div className="relative z-10 px-4 py-2 bg-white border-b border-slate-200 flex items-center gap-2 shrink-0">
              <Search className="w-4 h-4 text-[#008069] shrink-0" />
              <input
                type="text"
                autoFocus
                value={inChatSearchQuery}
                onChange={(e) => setInChatSearchQuery(e.target.value)}
                placeholder="Search messages inside this chat..."
                className="flex-1 text-xs text-slate-900 focus:outline-hidden"
              />
              {inChatSearchQuery && (
                <span className="text-[11px] font-semibold text-slate-500 shrink-0">
                  {displayedMessages.length} found
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowInChatSearch(false);
                  setInChatSearchQuery('');
                }}
                className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Inline Error / Info Toast */}
          {chatNotice && (
            <div
              className={`relative z-20 mx-4 mt-2 px-3 py-2 rounded-xl text-xs font-semibold flex items-center justify-between gap-2 shadow-xs border ${
                chatNotice.tone === 'info'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <AlertCircle className="w-4 h-4 shrink-0" />
                {chatNotice.text}
              </span>
              <button type="button" onClick={() => setChatNotice(null)} className="cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Messages Scroll Area */}
          <div className="relative z-10 flex-1 px-3 sm:px-6 py-4 overflow-y-auto space-y-2.5">
            {displayedMessages.length === 0 ? (
              <div className="my-12 max-w-sm mx-auto bg-white/90 backdrop-blur-xs rounded-2xl p-6 text-center shadow-xs border border-slate-200/70 space-y-2">
                <MessageSquare className="w-9 h-9 mx-auto text-[#008069]" />
                <div className="font-bold text-xs text-slate-800">
                  {inChatSearchQuery ? 'No matching messages' : `Start messaging in ${activeChannel?.name || 'this chat'}`}
                </div>
                <p className="text-[11px] text-slate-500">
                  {inChatSearchQuery
                    ? 'Try a different keyword or clear the search bar.'
                    : 'Messages, photos, documents, reactions, and voice notes sync instantly in real time across devices.'}
                </p>
              </div>
            ) : (
              displayedMessages.map(msg => {
                const isMe = msg.senderId === currentUser.id;
                const dateLabel = formatDateDivider(msg.timestamp);
                const showDateChip = dateLabel && dateLabel !== lastDateLabel;
                if (dateLabel) lastDateLabel = dateLabel;

                const isGroupChannel =
                  activeChannel?.kind === 'group' || activeChannel?.kind === 'audit_dm';
                const isStarred = (msg.starredBy || []).includes(currentUser.id);
                const reactionEntries = msg.reactions
                  ? Object.entries(msg.reactions).filter(([, users]) => Array.isArray(users) && users.length > 0)
                  : [];
                const menuOpen = activeMsgMenuId === msg.id;

                return (
                  <React.Fragment key={msg.id}>
                    {showDateChip && (
                      <div className="flex justify-center my-2">
                        <span className="px-3 py-1 rounded-lg bg-white/90 text-slate-600 text-[10px] font-bold shadow-2xs border border-slate-200/60">
                          {dateLabel}
                        </span>
                      </div>
                    )}

                    <div className={`flex flex-col ${isMe ? 'items-end' : 'items-start'} group relative`}>
                      <div
                        className={`relative max-w-[88%] sm:max-w-[72%] px-3 py-2 rounded-xl shadow-xs text-xs ${
                          isMe
                            ? 'bg-[#d9fdd3] text-slate-900 rounded-tr-xs'
                            : 'bg-white text-slate-900 rounded-tl-xs'
                        }`}
                      >
                        {/* Forwarded Badge */}
                        {!msg.deleted && msg.isForwarded && (
                          <div className="flex items-center gap-1 text-[10px] italic text-slate-500 mb-0.5">
                            <Forward className="w-3 h-3" />
                            <span>Forwarded</span>
                          </div>
                        )}

                        {/* Sender Header inside Groups */}
                        {!isMe && isGroupChannel && (
                          <div className="flex items-center gap-1.5 mb-0.5 pr-6">
                            <span className={`font-black text-[11px] ${getSenderColor(msg.senderName)}`}>
                              {msg.senderName}
                            </span>
                            <span className="text-[9px] uppercase px-1.5 py-0.2 rounded bg-slate-100 text-slate-500 font-bold">
                              {msg.senderRole.replace('_', ' ')}
                            </span>
                          </div>
                        )}

                        {/* Bubble Action Trigger Chevron (Tap-friendly + Hover) */}
                        {!msg.deleted && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveMsgMenuId(prev => (prev === msg.id ? null : msg.id));
                            }}
                            className={`absolute top-1 right-1 p-1 rounded-md transition-opacity cursor-pointer ${
                              menuOpen
                                ? 'opacity-100 bg-black/10 text-slate-800'
                                : 'opacity-70 sm:opacity-0 sm:group-hover:opacity-100 hover:bg-black/10 text-slate-500'
                            }`}
                            aria-label="Message actions"
                          >
                            <ChevronDown className="w-3.5 h-3.5" />
                          </button>
                        )}

                        {/* WhatsApp Context Popover Menu */}
                        {menuOpen && !msg.deleted && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className={`absolute top-7 ${isMe ? 'right-0' : 'left-0'} w-52 bg-white rounded-xl shadow-2xl border border-slate-200 py-1.5 z-40 text-xs text-slate-800`}
                          >
                            {/* Quick Reaction Row */}
                            <div className="px-2.5 py-1.5 border-b border-slate-100 flex items-center justify-between gap-1">
                              {REACTION_EMOJIS.map(emoji => {
                                const active = msg.reactions?.[emoji]?.includes(currentUser.id);
                                return (
                                  <button
                                    key={emoji}
                                    type="button"
                                    onClick={() => {
                                      setActiveMsgMenuId(null);
                                      toggleChatReaction(msg.id, msg.channelId, currentUser.id, emoji, msg.reactions);
                                    }}
                                    className={`w-7 h-7 rounded-lg flex items-center justify-center text-sm hover:scale-110 transition-transform cursor-pointer ${
                                      active ? 'bg-emerald-100' : 'hover:bg-slate-100'
                                    }`}
                                  >
                                    {emoji}
                                  </button>
                                );
                              })}
                            </div>

                            <button
                              type="button"
                              onClick={() => {
                                setReplyingTo(msg);
                                setEditingMsg(null);
                                setActiveMsgMenuId(null);
                                inputRef.current?.focus();
                              }}
                              className="w-full px-3 py-2 text-left hover:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                            >
                              <Reply className="w-3.5 h-3.5 text-[#008069]" />
                              <span>Reply</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setForwardingMsg(msg);
                                setForwardSelectedChannels([]);
                                setActiveMsgMenuId(null);
                              }}
                              className="w-full px-3 py-2 text-left hover:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                            >
                              <Forward className="w-3.5 h-3.5 text-slate-600" />
                              <span>Forward</span>
                            </button>

                            {msg.text && (
                              <button
                                type="button"
                                onClick={() => handleCopyText(msg)}
                                className="w-full px-3 py-2 text-left hover:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                              >
                                <Copy className="w-3.5 h-3.5 text-slate-600" />
                                <span>Copy text</span>
                              </button>
                            )}

                            {isMe && msg.text && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingMsg(msg);
                                  setReplyingTo(null);
                                  setInputText(msg.text);
                                  setActiveMsgMenuId(null);
                                  inputRef.current?.focus();
                                }}
                                className="w-full px-3 py-2 text-left hover:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                              >
                                <Pencil className="w-3.5 h-3.5 text-blue-600" />
                                <span>Edit message</span>
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => {
                                setActiveMsgMenuId(null);
                                toggleStarChatMessage(msg.id, msg.channelId, currentUser.id, isStarred);
                              }}
                              className="w-full px-3 py-2 text-left hover:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                            >
                              <Star className={`w-3.5 h-3.5 ${isStarred ? 'text-amber-500 fill-amber-400' : 'text-slate-600'}`} />
                              <span>{isStarred ? 'Unstar message' : 'Star message'}</span>
                            </button>

                            {isMe && (
                              <button
                                type="button"
                                onClick={() => {
                                  setMessageInfoTarget(msg);
                                  setActiveMsgMenuId(null);
                                }}
                                className="w-full px-3 py-2 text-left hover:bg-slate-100 flex items-center gap-2.5 cursor-pointer"
                              >
                                <Info className="w-3.5 h-3.5 text-slate-600" />
                                <span>Message info</span>
                              </button>
                            )}

                            <div className="my-1 border-t border-slate-100" />

                            <button
                              type="button"
                              onClick={() => handleDeleteForMe(msg)}
                              className="w-full px-3 py-2 text-left hover:bg-rose-50 text-rose-700 flex items-center gap-2.5 cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Delete for me</span>
                            </button>

                            {(isMe || isSuperAdmin) && (
                              <button
                                type="button"
                                onClick={() => handleDeleteForEveryone(msg)}
                                className="w-full px-3 py-2 text-left hover:bg-rose-50 text-rose-700 font-semibold flex items-center gap-2.5 cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                                <span>Delete for everyone</span>
                              </button>
                            )}
                          </div>
                        )}

                        {/* Quoted Reply Preview */}
                        {!msg.deleted && msg.replyToText && (
                          <div className="border-l-4 border-[#00a884] bg-black/5 rounded px-2 py-1 mb-1.5 text-[11px]">
                            <span className="font-bold text-[#008069] block truncate">
                              {msg.replyToSender || 'Message'}
                            </span>
                            <span className="text-slate-600 line-clamp-2">{msg.replyToText}</span>
                          </div>
                        )}

                        {/* Message Body */}
                        {msg.deleted ? (
                          <p className="italic text-slate-500 text-[11px] py-0.5 pr-4">
                            🚫 This message was deleted
                          </p>
                        ) : (
                          <div className="space-y-1.5">
                            {msg.attachmentUrl && msg.attachmentType === 'image' && (
                              <div className="rounded-lg overflow-hidden border border-black/10 bg-black/5 max-h-64">
                                <img
                                  src={msg.attachmentUrl}
                                  alt={msg.attachmentName || 'Shared photo'}
                                  className="w-full max-h-64 object-cover cursor-pointer hover:opacity-95"
                                  onClick={() =>
                                    setLightboxImage({
                                      url: msg.attachmentUrl!,
                                      name: msg.attachmentName || 'photo.jpg'
                                    })
                                  }
                                />
                              </div>
                            )}

                            {msg.attachmentUrl && msg.attachmentType === 'audio' && (
                              <div className="flex items-center gap-2 bg-black/5 p-2 rounded-lg min-w-[210px] sm:min-w-[250px]">
                                <div className="w-8 h-8 rounded-full bg-[#00a884] text-white flex items-center justify-center shrink-0">
                                  <Volume2 className="w-4 h-4" />
                                </div>
                                <div className="flex-1 min-w-0">
                                  <audio controls src={msg.attachmentUrl} className="w-full h-8" />
                                  <div className="flex items-center justify-between text-[10px] text-slate-500 mt-0.5">
                                    <span>{msg.voiceDurationSeconds ? `Voice Note · ${formatDuration(msg.voiceDurationSeconds)}` : msg.attachmentName || 'Audio'}</span>
                                    {msg.attachmentSize && <span>{msg.attachmentSize}</span>}
                                  </div>
                                </div>
                              </div>
                            )}

                            {msg.attachmentUrl && msg.attachmentType === 'document' && (
                              <a
                                href={msg.attachmentUrl}
                                download={msg.attachmentName || 'document'}
                                className="flex items-center justify-between gap-2.5 p-2.5 rounded-lg bg-black/5 hover:bg-black/10 transition-colors border border-black/10"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <div className="w-8 h-8 rounded-lg bg-[#008069] text-white flex items-center justify-center shrink-0">
                                    <FileText className="w-4 h-4" />
                                  </div>
                                  <div className="min-w-0">
                                    <div className="font-bold text-slate-900 truncate max-w-[180px]">
                                      {msg.attachmentName || 'Attachment'}
                                    </div>
                                    <div className="text-[10px] text-slate-500">
                                      {msg.attachmentSize || 'Document'} · Click to download
                                    </div>
                                  </div>
                                </div>
                                <Download className="w-4 h-4 text-[#008069] shrink-0" />
                              </a>
                            )}

                            <div className="flex items-end justify-between gap-3 pr-3">
                              {msg.text ? (
                                <p className="whitespace-pre-wrap leading-relaxed text-[13px] break-words">
                                  {msg.text}
                                </p>
                              ) : (
                                <span />
                              )}
                              <span className="inline-flex items-center gap-1 text-[10px] text-slate-500 shrink-0 ml-auto pt-1">
                                {isStarred && <Star className="w-2.5 h-2.5 text-amber-500 fill-amber-400" />}
                                {msg.editedAt && <span className="italic">edited</span>}
                                <span>{formatTimeShort(msg.timestamp)}</span>
                                {isMe && renderMessageTicks(msg)}
                              </span>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Reaction Pills Under Bubble */}
                      {reactionEntries.length > 0 && !msg.deleted && (
                        <div className="flex flex-wrap items-center gap-1 -mt-1.5 z-10 px-2">
                          {reactionEntries.map(([emoji, users]) => {
                            const iReacted = users.includes(currentUser.id);
                            return (
                              <button
                                key={emoji}
                                type="button"
                                onClick={() => toggleChatReaction(msg.id, msg.channelId, currentUser.id, emoji, msg.reactions)}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-lg text-[11px] border shadow-2xs cursor-pointer ${
                                  iReacted
                                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900 font-bold'
                                    : 'bg-white border-slate-200 text-slate-700'
                                }`}
                              >
                                <span>{emoji}</span>
                                {users.length > 1 && <span>{users.length}</span>}
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  </React.Fragment>
                );
              })
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Editing Message Banner */}
          {editingMsg && (
            <div className="relative z-10 px-4 py-2 bg-amber-50 border-t border-amber-200 flex items-center justify-between gap-3">
              <div className="flex-1 border-l-4 border-amber-500 bg-white rounded-r-lg px-3 py-1.5 text-xs min-w-0">
                <span className="font-bold text-amber-800 block">Editing message</span>
                <span className="text-slate-600 truncate block">{editingMsg.text}</span>
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingMsg(null);
                  setInputText('');
                }}
                className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Replying-To Banner */}
          {replyingTo && !editingMsg && (
            <div className="relative z-10 px-4 py-2 bg-[#f0f2f5] border-t border-slate-200 flex items-center justify-between gap-3">
              <div className="flex-1 border-l-4 border-[#00a884] bg-white rounded-r-lg px-3 py-1.5 text-xs min-w-0">
                <span className="font-bold text-[#008069] block truncate">
                  Replying to {replyingTo.senderId === currentUser.id ? 'Yourself' : replyingTo.senderName}
                </span>
                <span className="text-slate-600 truncate block">
                  {formatPreview(replyingTo)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setReplyingTo(null)}
                className="p-1 text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {/* Staged Attachment Preview */}
          {attachmentPreview && (
            <div className="relative z-10 px-4 py-2 bg-emerald-50 border-t border-emerald-200 flex items-center justify-between text-xs text-emerald-950">
              <div className="flex items-center gap-2.5 truncate">
                {attachmentPreview.type === 'image' && (
                  <img src={attachmentPreview.url} alt="Preview" className="w-10 h-10 rounded object-cover border border-emerald-300" />
                )}
                {attachmentPreview.type === 'audio' && <Volume2 className="w-5 h-5 text-[#008069]" />}
                {attachmentPreview.type === 'document' && <FileText className="w-5 h-5 text-[#008069]" />}
                <div className="truncate">
                  <div className="font-bold truncate">{attachmentPreview.name}</div>
                  <div className="text-[10px] text-emerald-700">
                    {attachmentPreview.sizeLabel || 'Ready'}
                    {attachmentPreview.voiceDurationSeconds ? ` · ${formatDuration(attachmentPreview.voiceDurationSeconds)}` : ''}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setAttachmentPreview(null)}
                className="text-rose-600 hover:text-rose-800 font-bold px-2 py-1 cursor-pointer"
              >
                Remove
              </button>
            </div>
          )}

          {/* Bottom Composer Area */}
          <div className="relative z-20 px-3 py-2.5 bg-[#f0f2f5] border-t border-slate-200 shrink-0">
            <input
              type="file"
              ref={imageInputRef}
              onChange={handleImageSelected}
              accept="image/*"
              className="hidden"
            />
            <input
              type="file"
              ref={cameraInputRef}
              onChange={handleImageSelected}
              accept="image/*"
              capture="environment"
              className="hidden"
            />
            <input
              type="file"
              ref={docInputRef}
              onChange={(e) => handleFileSelected(e, 'document')}
              accept=".pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv"
              className="hidden"
            />
            <input
              type="file"
              ref={audioInputRef}
              onChange={(e) => handleFileSelected(e, 'audio')}
              accept="audio/*"
              className="hidden"
            />

            {showAttachMenu && (
              <div className="absolute bottom-14 left-12 bg-white rounded-2xl shadow-xl border border-slate-200 p-2 w-56 space-y-1 z-30">
                <button
                  type="button"
                  onClick={() => cameraInputRef.current?.click()}
                  className="w-full px-3 py-2 rounded-xl hover:bg-slate-100 flex items-center gap-2.5 text-xs font-semibold text-slate-800 cursor-pointer"
                >
                  <Camera className="w-4 h-4 text-rose-600" />
                  <span>Take Photo (Camera)</span>
                </button>
                <button
                  type="button"
                  onClick={() => imageInputRef.current?.click()}
                  className="w-full px-3 py-2 rounded-xl hover:bg-slate-100 flex items-center gap-2.5 text-xs font-semibold text-slate-800 cursor-pointer"
                >
                  <ImageIcon className="w-4 h-4 text-purple-600" />
                  <span>Photos & Homework</span>
                </button>
                <button
                  type="button"
                  onClick={() => docInputRef.current?.click()}
                  className="w-full px-3 py-2 rounded-xl hover:bg-slate-100 flex items-center gap-2.5 text-xs font-semibold text-slate-800 cursor-pointer"
                >
                  <FileText className="w-4 h-4 text-indigo-600" />
                  <span>Document / PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => audioInputRef.current?.click()}
                  className="w-full px-3 py-2 rounded-xl hover:bg-slate-100 flex items-center gap-2.5 text-xs font-semibold text-slate-800 cursor-pointer"
                >
                  <Volume2 className="w-4 h-4 text-amber-600" />
                  <span>Audio File</span>
                </button>
              </div>
            )}

            {showEmojiPicker && (
              <div className="absolute bottom-14 left-3 bg-white rounded-2xl shadow-xl border border-slate-200 p-3 w-72 z-30 space-y-2">
                <div className="flex items-center gap-1 border-b border-slate-100 pb-1.5 text-[11px] font-bold">
                  {(Object.keys(EMOJI_GROUPS) as Array<keyof typeof EMOJI_GROUPS>).map(tab => (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setEmojiTab(tab)}
                      className={`px-2 py-1 rounded-lg cursor-pointer ${
                        emojiTab === tab ? 'bg-[#d9fdd3] text-[#008069]' : 'text-slate-500 hover:bg-slate-100'
                      }`}
                    >
                      {tab}
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-6 gap-1.5">
                  {EMOJI_GROUPS[emojiTab].map(emoji => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => {
                        handleComposerChange(inputText + emoji);
                        inputRef.current?.focus();
                      }}
                      className="w-9 h-9 rounded-lg hover:bg-slate-100 text-lg flex items-center justify-center cursor-pointer"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {isRecording ? (
              <div className="flex items-center justify-between gap-3 bg-white rounded-full px-4 py-2 border border-rose-300 shadow-xs">
                <button
                  type="button"
                  onClick={cancelVoiceRecording}
                  className="p-1.5 text-slate-500 hover:text-rose-600 rounded-full hover:bg-rose-50 cursor-pointer"
                  title="Discard recording"
                >
                  <Trash2 className="w-5 h-5" />
                </button>

                <div className="flex items-center gap-2 text-xs font-bold text-rose-600">
                  <span className="w-2.5 h-2.5 rounded-full bg-rose-600 animate-ping" />
                  <span>Recording Voice Note... {formatDuration(recordingSeconds)}</span>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => stopAndAttachVoiceNote(false)}
                    className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-full text-xs font-bold flex items-center gap-1 cursor-pointer"
                    title="Preview before sending"
                  >
                    <StopCircle className="w-3.5 h-3.5" />
                    <span>Preview</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => stopAndAttachVoiceNote(true)}
                    className="w-9 h-9 bg-[#00a884] hover:bg-[#008069] text-white rounded-full flex items-center justify-center shadow-xs cursor-pointer"
                    title="Send Voice Note"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmitForm} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowEmojiPicker(p => !p);
                    setShowAttachMenu(false);
                  }}
                  className="p-2 text-slate-600 hover:text-[#008069] rounded-full hover:bg-slate-200/70 transition-colors cursor-pointer"
                  title="Emoji"
                >
                  <Smile className="w-5 h-5" />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setShowAttachMenu(p => !p);
                    setShowEmojiPicker(false);
                  }}
                  className="p-2 text-slate-600 hover:text-[#008069] rounded-full hover:bg-slate-200/70 transition-colors cursor-pointer"
                  title="Attach camera, photo, document, or audio"
                >
                  <Paperclip className="w-5 h-5" />
                </button>

                <input
                  ref={inputRef}
                  type="text"
                  value={inputText}
                  onChange={(e) => handleComposerChange(e.target.value)}
                  onBlur={() => emitTypingStatus(false)}
                  placeholder={editingMsg ? 'Edit message...' : `Message ${activeChannel?.name || ''}...`}
                  className="flex-1 px-4 py-2.5 text-xs sm:text-sm bg-white border border-slate-200 rounded-full focus:outline-hidden focus:border-[#00a884] text-slate-900"
                />

                {inputText.trim() || attachmentPreview || editingMsg ? (
                  <button
                    type="submit"
                    className="w-10 h-10 bg-[#00a884] hover:bg-[#008069] text-white rounded-full flex items-center justify-center shadow-sm transition-all active:scale-95 cursor-pointer shrink-0"
                    title={editingMsg ? 'Save edit' : 'Send message'}
                  >
                    <Send className="w-4 h-4" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={startVoiceRecording}
                    className="w-10 h-10 bg-[#00a884] hover:bg-[#008069] text-white rounded-full flex items-center justify-center shadow-sm transition-all active:scale-95 cursor-pointer shrink-0"
                    title="Record live voice note"
                  >
                    <Mic className="w-4 h-4" />
                  </button>
                )}
              </form>
            )}
          </div>
        </div>
      </div>

      {/* Forward Message Modal */}
      {forwardingMsg && (
        <div
          className="fixed inset-0 z-[60] bg-slate-950/75 flex items-center justify-center p-4"
          onClick={() => setForwardingMsg(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden flex flex-col max-h-[80vh]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 bg-[#008069] text-white flex items-center justify-between">
              <div className="font-bold text-sm flex items-center gap-2">
                <Forward className="w-4 h-4" />
                <span>Forward message to...</span>
              </div>
              <button type="button" onClick={() => setForwardingMsg(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 text-xs text-slate-600 truncate">
              {formatPreview(forwardingMsg)}
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
              {channels.filter(c => c.kind !== 'audit_dm').map(c => {
                const checked = forwardSelectedChannels.includes(c.id);
                return (
                  <label
                    key={c.id}
                    className="px-4 py-2.5 flex items-center gap-3 hover:bg-slate-50 cursor-pointer text-xs"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setForwardSelectedChannels(prev =>
                          prev.includes(c.id) ? prev.filter(id => id !== c.id) : [...prev, c.id]
                        )
                      }
                      className="rounded border-slate-300 text-[#008069]"
                    />
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 truncate">{c.name}</div>
                      <div className="text-[11px] text-slate-500 truncate">{c.subtitle}</div>
                    </div>
                  </label>
                );
              })}
            </div>
            <div className="p-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setForwardingMsg(null)}
                className="px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-600 hover:bg-slate-200 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={forwardSelectedChannels.length === 0}
                onClick={handleForwardSubmit}
                className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#00a884] hover:bg-[#008069] text-white disabled:opacity-40 cursor-pointer"
              >
                Send ({forwardSelectedChannels.length})
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Message Info Modal (Read By / Delivered To) */}
      {messageInfoTarget && (
        <div
          className="fixed inset-0 z-[60] bg-slate-950/75 flex items-center justify-center p-4"
          onClick={() => setMessageInfoTarget(null)}
        >
          <div
            className="bg-white rounded-2xl max-w-sm w-full shadow-2xl border border-slate-200 overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 bg-[#008069] text-white flex items-center justify-between">
              <span className="font-bold text-sm">Message Info</span>
              <button type="button" onClick={() => setMessageInfoTarget(null)} className="cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-4 text-xs">
              <div className="p-2.5 rounded-xl bg-[#d9fdd3] text-slate-900">
                <p className="font-medium break-words">{formatPreview(messageInfoTarget)}</p>
                <span className="text-[10px] text-slate-500 block mt-1">{formatTimeShort(messageInfoTarget.timestamp)}</span>
              </div>
              <div>
                <div className="font-bold text-slate-700 flex items-center gap-1.5 mb-1.5">
                  <CheckCheck className="w-4 h-4 text-[#53bdeb]" />
                  <span>Read by</span>
                </div>
                <div className="space-y-1 max-h-32 overflow-y-auto text-slate-600">
                  {(messageInfoTarget.readBy || []).filter(id => id !== currentUser.id).length === 0 ? (
                    <p className="text-slate-400 italic">Not read by others yet</p>
                  ) : (
                    (messageInfoTarget.readBy || [])
                      .filter(id => id !== currentUser.id)
                      .map(id => <div key={id} className="py-0.5">{userNameLookup[id] || id}</div>)
                  )}
                </div>
              </div>
              <div>
                <div className="font-bold text-slate-700 flex items-center gap-1.5 mb-1.5">
                  <CheckCheck className="w-4 h-4 text-slate-400" />
                  <span>Delivered to</span>
                </div>
                <div className="space-y-1 max-h-32 overflow-y-auto text-slate-600">
                  {(messageInfoTarget.deliveredTo || []).filter(id => id !== currentUser.id).length === 0 ? (
                    <p className="text-slate-400 italic">Sent to server</p>
                  ) : (
                    (messageInfoTarget.deliveredTo || [])
                      .filter(id => id !== currentUser.id)
                      .map(id => <div key={id} className="py-0.5">{userNameLookup[id] || id}</div>)
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* In-App Image Lightbox Modal */}
      {lightboxImage && (
        <div
          className="fixed inset-0 z-[60] bg-black/90 flex flex-col items-center justify-center p-4"
          onClick={() => setLightboxImage(null)}
        >
          <div
            className="w-full max-w-4xl flex items-center justify-between text-white pb-3"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="text-xs font-bold truncate">{lightboxImage.name}</span>
            <div className="flex items-center gap-2">
              <a
                href={lightboxImage.url}
                download={lightboxImage.name}
                className="px-3 py-1.5 bg-[#00a884] hover:bg-[#008069] text-white rounded-lg text-xs font-bold flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download</span>
              </a>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>
          <img
            src={lightboxImage.url}
            alt={lightboxImage.name}
            className="max-h-[82vh] max-w-full rounded-xl object-contain shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
};
