import React from 'react';
import { LogOut, MessageSquare, Music, Volume2, VolumeX } from 'lucide-react';
import { SchoolSettings } from '../../types/cbt';
import { PWAInstallButton } from './PWAInstallButton';
import { useSoundscape } from '../../services/soundscape';

interface InstitutionalHeaderProps {
  currentPortal: 'landing' | 'teacher' | 'student' | 'parent' | 'admin';
  currentRoute: string;
  onNavigate: (route: string) => void;
  userDisplayName?: string | null;
  onLogout?: () => void;
  settings?: SchoolSettings;
  examInProgress?: boolean;
  onOpenChat?: () => void;
  unreadChatCount?: number;
}

export const InstitutionalHeader: React.FC<InstitutionalHeaderProps> = ({
  currentPortal,
  currentRoute,
  onNavigate,
  userDisplayName,
  onLogout,
  settings,
  examInProgress,
  onOpenChat,
  unreadChatCount = 0
}) => {
  const logoSrc = (settings?.schoolLogo || '').trim() || '/school-logo.png';
  const [logoError, setLogoError] = React.useState(false);
  const { musicPlaying, sfxEnabled, toggleMusic, toggleSfx, playSfx } = useSoundscape();

  React.useEffect(() => {
    setLogoError(false);
  }, [logoSrc]);

  const initials = (settings?.schoolName || 'HW')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map(w => w[0]?.toUpperCase() || '')
    .join('') || 'HW';

  return (
    <header className="sticky top-0 z-40 w-full bg-slate-900 text-white border-b border-slate-800 shadow-sm no-print">
      <div className="max-w-7xl mx-auto px-2.5 sm:px-6 lg:px-8">
        <div className="flex items-center justify-between gap-2 sm:gap-6 h-14 sm:h-16">
          {/* Zone 1: Institutional Wordmark */}
          <div
            onClick={() => {
              if (!examInProgress) {
                if (currentPortal === 'admin') onNavigate('/admin/dashboard');
                else if (currentPortal === 'teacher') onNavigate('/teacher/dashboard');
                else if (currentPortal === 'student') onNavigate('/student/dashboard');
                else if (currentPortal === 'parent') onNavigate('/parent/dashboard');
                else onNavigate('/');
              }
            }}
            className={`flex items-center gap-2 sm:gap-3 min-w-0 flex-1 cursor-pointer ${examInProgress ? 'pointer-events-none' : ''}`}
          >
            <div className="w-8 h-8 sm:w-10 sm:h-10 rounded-full bg-white p-0.5 border-2 border-amber-400 shadow-xs flex items-center justify-center overflow-hidden shrink-0">
              {!logoError ? (
                <img
                  src={logoSrc}
                  alt={settings?.schoolName ? `${settings.schoolName} Logo` : 'School Logo'}
                  className="w-full h-full object-contain rounded-full"
                  onError={() => setLogoError(true)}
                />
              ) : (
                <span className="text-blue-900 font-black text-xs font-serif">{initials}</span>
              )}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs sm:text-base lg:text-lg font-extrabold tracking-tight text-white flex items-center gap-1.5 sm:gap-2 min-w-0">
                <span className="truncate">{settings?.schoolName || "HONEY'S WORLD HIGH SCHOOL"}</span>
                <span className={`hidden sm:inline-block shrink-0 text-[10px] uppercase font-bold tracking-widest px-1.5 py-0.5 rounded border ${
                  currentPortal === 'admin'
                    ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                    : currentPortal === 'parent'
                    ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                    : 'bg-blue-950 text-blue-300 border-blue-800'
                }`}>
                  {currentPortal === 'admin'
                    ? 'Admin Authority'
                    : currentPortal === 'teacher'
                    ? 'Staff Portal'
                    : currentPortal === 'student'
                    ? 'Student Portal'
                    : currentPortal === 'parent'
                    ? 'Parent Portal'
                    : 'Assessment'}
                </span>
              </div>
              <div className="text-[11px] text-amber-300/90 hidden sm:block truncate font-medium">
                {settings?.address || 'Gaa Ajanaku, Ilorin, Kwara State'}
              </div>
            </div>
          </div>

          {/* Zone 2: Navigation Links */}
          <nav className="hidden md:flex items-center gap-6 text-xs font-semibold text-slate-300">
            {currentPortal === 'landing' && (
              <>
                <button
                  onClick={() => onNavigate('/student/login')}
                  className="hover:text-white transition-colors"
                >
                  Student Portal
                </button>
                <button
                  onClick={() => onNavigate('/teacher/login')}
                  className="hover:text-white transition-colors"
                >
                  Teacher Portal
                </button>
                <span className="text-slate-500 font-mono">
                  Session: {settings?.academicSession || '2025/2026'} · {settings?.currentTerm || '1st Term'}
                </span>
              </>
            )}

            {currentPortal === 'teacher' && !examInProgress && (
              <>
                <button
                  onClick={() => onNavigate('/teacher/dashboard')}
                  className={`hover:text-white transition-colors ${currentRoute === '/teacher/dashboard' ? 'text-amber-300 font-bold' : ''}`}
                >
                  Overview
                </button>
                <button
                  onClick={() => onNavigate('/teacher/examinations')}
                  className={`hover:text-white transition-colors ${currentRoute === '/teacher/examinations' ? 'text-amber-300 font-bold' : ''}`}
                >
                  Examinations
                </button>
                <button
                  onClick={() => onNavigate('/teacher/questions')}
                  className={`hover:text-white transition-colors ${currentRoute === '/teacher/questions' ? 'text-amber-300 font-bold' : ''}`}
                >
                  Question Bank
                </button>
                <button
                  onClick={() => onNavigate('/teacher/students')}
                  className={`hover:text-white transition-colors ${currentRoute === '/teacher/students' ? 'text-amber-300 font-bold' : ''}`}
                >
                  Students
                </button>
                <button
                  onClick={() => onNavigate('/teacher/results')}
                  className={`hover:text-white transition-colors ${currentRoute === '/teacher/results' ? 'text-amber-300 font-bold' : ''}`}
                >
                  Results
                </button>
                <button
                  onClick={() => onNavigate('/teacher/analytics')}
                  className={`hover:text-white transition-colors ${currentRoute === '/teacher/analytics' ? 'text-amber-300 font-bold' : ''}`}
                >
                  Analytics
                </button>
              </>
            )}

            {currentPortal === 'student' && !examInProgress && (
              <>
                <button
                  onClick={() => onNavigate('/student/dashboard')}
                  className={`hover:text-white transition-colors ${currentRoute === '/student/dashboard' ? 'text-amber-300 font-bold' : ''}`}
                >
                  My Examinations
                </button>
                <button
                  onClick={() => onNavigate('/student/history')}
                  className={`hover:text-white transition-colors ${currentRoute === '/student/history' ? 'text-amber-300 font-bold' : ''}`}
                >
                  Past Results
                </button>
                <button
                  onClick={() => onNavigate('/student/profile')}
                  className={`hover:text-white transition-colors ${currentRoute === '/student/profile' ? 'text-amber-300 font-bold' : ''}`}
                >
                  Student Profile
                </button>
              </>
            )}
          </nav>

          {/* Zone 3: Primary Action / User Profile */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Ambient Campus Sound & SFX Toggle (Available everywhere inside app) */}
            {!examInProgress && (
              <div className="flex items-center rounded-lg bg-slate-800 border border-slate-700 overflow-hidden">
                <button
                  type="button"
                  onClick={() => toggleMusic()}
                  className={`inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                    musicPlaying ? 'bg-amber-400 text-slate-950 font-bold' : 'text-slate-200 hover:bg-slate-700'
                  }`}
                  title={musicPlaying ? 'Pause Background Music' : 'Play Background Study Music'}
                >
                  <Music className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden lg:inline">{musicPlaying ? 'Music On' : 'Music'}</span>
                  {musicPlaying && (
                    <span className="hidden sm:inline-flex items-end gap-0.5 h-3" aria-hidden="true">
                      <span className="w-0.5 h-full bg-slate-950 animate-eq-1 rounded-xs" />
                      <span className="w-0.5 h-full bg-slate-950 animate-eq-2 rounded-xs" />
                      <span className="w-0.5 h-full bg-slate-950 animate-eq-3 rounded-xs" />
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => toggleSfx()}
                  className="px-1.5 sm:px-2 py-1.5 text-slate-300 hover:text-white hover:bg-slate-700 border-l border-slate-700 transition-colors cursor-pointer"
                  title={sfxEnabled ? 'Mute UI Sound Effects' : 'Enable UI Sound Effects'}
                  aria-label={sfxEnabled ? 'Mute UI Sound Effects' : 'Enable UI Sound Effects'}
                >
                  {sfxEnabled ? <Volume2 className="w-3.5 h-3.5 text-amber-300" /> : <VolumeX className="w-3.5 h-3.5 text-slate-500" />}
                </button>
              </div>
            )}

            {/* Install PWA Button on PC & Mobile Phones */}
            {!examInProgress && (
              <PWAInstallButton className="inline-flex" />
            )}

            {/* Campus Communications Button with Unread WhatsApp Badge */}
            {!examInProgress && userDisplayName && onOpenChat && (
              <button
                onClick={onOpenChat}
                className="relative px-2.5 py-1.5 bg-[#008069] hover:bg-[#006e5a] text-white rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer shadow-xs border border-emerald-500/40"
                title="Open Campus WhatsApp Chat & Messages"
              >
                <MessageSquare className="w-3.5 h-3.5 text-emerald-100" />
                <span className="hidden md:inline">Campus Chat</span>
                {unreadChatCount > 0 && (
                  <span className="min-w-[18px] h-[18px] px-1 rounded-full bg-[#25D366] text-slate-950 text-[10px] font-black flex items-center justify-center shadow-xs">
                    {unreadChatCount > 99 ? '99+' : unreadChatCount}
                  </span>
                )}
              </button>
            )}

            {examInProgress ? (
              <div className="px-3 py-1 text-xs font-bold bg-rose-600 text-white rounded-lg animate-pulse">
                Examination Active
              </div>
            ) : userDisplayName ? (
              <div className="flex items-center gap-3">
                <div className="text-right hidden sm:block">
                  <div className="text-xs font-bold text-white truncate max-w-[150px]">
                    {userDisplayName}
                  </div>
                  <div className="text-[10px] text-slate-400 capitalize">
                    {currentPortal === 'admin'
                      ? 'Institutional Administrator'
                      : currentPortal === 'teacher'
                      ? 'Faculty Staff'
                      : currentPortal === 'parent'
                      ? 'Parent / Guardian'
                      : 'Student Candidate'}
                  </div>
                </div>
                {onLogout && (
                  <button
                    onClick={onLogout}
                    className="p-2 text-slate-400 hover:text-rose-400 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                    title="Log Out"
                  >
                    <LogOut className="w-4 h-4" />
                  </button>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-1.5 sm:gap-2">
                {currentRoute !== '/student/login' && (
                  <button
                    onClick={() => {
                      playSfx('click');
                      onNavigate('/student/login');
                    }}
                    className="px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg border border-slate-700 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span className="sm:hidden">Student</span>
                    <span className="hidden sm:inline">Student Login</span>
                  </button>
                )}
                {currentRoute !== '/teacher/login' && (
                  <button
                    onClick={() => {
                      playSfx('click');
                      onNavigate('/teacher/login');
                    }}
                    className="px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-semibold text-white bg-blue-700 hover:bg-blue-600 rounded-lg shadow-sm transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <span className="sm:hidden">Staff</span>
                    <span className="hidden sm:inline">Staff Login</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
};
