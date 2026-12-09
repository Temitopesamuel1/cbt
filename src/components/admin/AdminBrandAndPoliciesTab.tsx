import React, { useState, useEffect, useRef } from 'react';
import {
  School,
  MapPin,
  Sparkles,
  Phone,
  Mail,
  Globe,
  UserCheck,
  Megaphone,
  ToggleLeft,
  ToggleRight,
  Save,
  CheckCircle2,
  AlertCircle,
  Upload,
  RotateCcw,
  Music,
  Volume2,
  Play,
  Square,
  Trash2,
  Link2
} from 'lucide-react';
import { SchoolSettings, MusicTrack, resolveCaWeights } from '../../types/cbt';
import { saveSchoolSettings } from '../../services/firebase';
import { compressLogoFile } from '../../services/imageUtils';
import { BUILT_IN_MUSIC_TRACKS, soundscape, useSoundscape } from '../../services/soundscape';

interface AdminBrandAndPoliciesTabProps {
  settings: SchoolSettings;
  onSettingsUpdated: (updated: SchoolSettings) => void;
  showNotification: (text: string, type?: 'success' | 'error') => void;
}

export const AdminBrandAndPoliciesTab: React.FC<AdminBrandAndPoliciesTabProps> = ({
  settings,
  onSettingsUpdated,
  showNotification
}) => {
  const [form, setForm] = useState<SchoolSettings>({
    schoolName: settings.schoolName ?? "Honey's World High School",
    address: settings.address ?? 'Gaa Ajanaku, Ilorin, Kwara State',
    location: settings.location ?? 'Ilorin, Kwara State, Nigeria',
    motto: settings.motto ?? 'Knowledge, Character & Academic Excellence',
    principalName: settings.principalName ?? 'Mrs. A. B. Adeyemi (M.Ed, FSTAN)',
    examOfficerName: settings.examOfficerName ?? 'Mr. O. P. Balogun (M.Sc, Exam Officer)',
    resultTitle: settings.resultTitle ?? 'OFFICIAL CONTINUOUS ASSESSMENT & CBT EXAMINATION REPORT',
    resultSubtitle: settings.resultSubtitle ?? 'HONEY\'S WORLD HIGH SCHOOL · ILORIN, KWARA STATE',
    securityNotice: settings.securityNotice ?? 'Any alteration on this official slip renders it null and void. Generated directly from the school CBT and Assessment Cloud.',
    phone: settings.phone ?? '+234 803 000 0000',
    email: settings.email ?? 'info@honeysworldhigh.edu.ng',
    website: settings.website ?? 'www.honeysworldhigh.edu.ng',
    studentIdPrefix: settings.studentIdPrefix ?? 'HWHS',
    schoolLogo: settings.schoolLogo ?? '/school-logo.png',
    academicSession: settings.academicSession ?? '2025/2026',
    currentTerm: settings.currentTerm ?? '1st Term',
    passMarkPercentage: settings.passMarkPercentage ?? 50,
    allowImmediateResultViewing: settings.allowImmediateResultViewing ?? true,
    announcementBanner: settings.announcementBanner ?? 'Welcome to Honey\'s World High School Examination Portal. 1st Term Examinations & CA Assessments are now in progress.',
    isStudentPortalActive: settings.isStudentPortalActive ?? true,
    isTeacherPortalActive: settings.isTeacherPortalActive ?? true,
    enableAiAdvisor: settings.enableAiAdvisor ?? true,
    enablePracticeCenter: settings.enablePracticeCenter ?? true,
    enableChatHub: settings.enableChatHub ?? true,
    enableLessonGenerator: settings.enableLessonGenerator ?? true,
    caWeights: resolveCaWeights(settings.caWeights),
    gradingScale: settings.gradingScale,
    musicEnabled: settings.musicEnabled ?? true,
    activeMusicTrackId: settings.activeMusicTrackId ?? 'royal_anthem',
    musicVolume: typeof settings.musicVolume === 'number' ? settings.musicVolume : 0.85,
    customMusicTracks: Array.isArray(settings.customMusicTracks) ? settings.customMusicTracks : []
  });

  const lastSyncedUpdatedAtRef = useRef<string | undefined>(settings.updatedAt);
  const [logoProcessing, setLogoProcessing] = useState(false);
  const [newTrackTitle, setNewTrackTitle] = useState('');
  const [newTrackArtist, setNewTrackArtist] = useState('');
  const [newTrackUrl, setNewTrackUrl] = useState('');
  const [musicUploadBusy, setMusicUploadBusy] = useState(false);
  const soundState = useSoundscape();

  useEffect(() => {
    if (settings.updatedAt && settings.updatedAt === lastSyncedUpdatedAtRef.current) {
      return;
    }
    lastSyncedUpdatedAtRef.current = settings.updatedAt;
    setForm(prev => ({
      ...prev,
      ...settings,
      caWeights: resolveCaWeights(settings.caWeights),
      musicEnabled: settings.musicEnabled ?? true,
      activeMusicTrackId: settings.activeMusicTrackId ?? 'royal_anthem',
      musicVolume: typeof settings.musicVolume === 'number' ? settings.musicVolume : 0.85,
      customMusicTracks: Array.isArray(settings.customMusicTracks) ? settings.customMusicTracks : []
    }));
  }, [settings]);

  const [saving, setSaving] = useState(false);

  const persistSettings = async (nextSettings: SchoolSettings, successMsg: string) => {
    if (!nextSettings.schoolName.trim()) {
      showNotification('School Name cannot be empty.', 'error');
      return;
    }

    const logoStr = (nextSettings.schoolLogo || '').trim();
    if (logoStr.length > 480000) {
      showNotification('Logo image is too large for database sync. Please upload a smaller image or compress it.', 'error');
      return;
    }

    const customTracksPayloadSize = (nextSettings.customMusicTracks || []).reduce(
      (sum, t) => sum + (t.url?.length || 0) + (t.title?.length || 0),
      0
    );
    if (logoStr.length + customTracksPayloadSize > 720000) {
      showNotification(
        'Combined logo and uploaded audio size exceeds database limit. Use an MP3 Audio URL for full songs or remove an uploaded clip.',
        'error'
      );
      return;
    }

    const payload: SchoolSettings = {
      ...nextSettings,
      schoolLogo: logoStr || '/school-logo.png',
      musicEnabled: nextSettings.musicEnabled ?? true,
      activeMusicTrackId: nextSettings.activeMusicTrackId || 'royal_anthem',
      musicVolume:
        typeof nextSettings.musicVolume === 'number' && !Number.isNaN(nextSettings.musicVolume)
          ? Math.min(1, Math.max(0.05, nextSettings.musicVolume))
          : 0.85,
      customMusicTracks: Array.isArray(nextSettings.customMusicTracks)
        ? nextSettings.customMusicTracks.slice(0, 15)
        : []
    };

    setSaving(true);
    try {
      await saveSchoolSettings(payload);
      soundscape.applySchoolMusicConfig(payload);
      lastSyncedUpdatedAtRef.current = payload.updatedAt;
      setForm(payload);
      onSettingsUpdated(payload);
      showNotification(successMsg);
    } catch (err: any) {
      showNotification(err.message || 'Failed to save settings.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSelectActiveTrack = async (track: MusicTrack, publishNow = true) => {
    const nextForm: SchoolSettings = {
      ...form,
      musicEnabled: true,
      activeMusicTrackId: track.id
    };
    setForm(nextForm);
    soundscape.previewTrack(track, nextForm.musicVolume ?? 0.85);
    if (publishNow) {
      await persistSettings(
        nextForm,
        `Now playing "${track.title}" across all portals and connected devices!`
      );
    }
  };

  const handleAddTrackUrl = async () => {
    const url = newTrackUrl.trim();
    const title = newTrackTitle.trim();
    if (!title) {
      showNotification('Please enter a Track Title.', 'error');
      return;
    }
    if (!url || !/^https?:\/\//i.test(url)) {
      showNotification('Please enter a valid MP3/Audio URL starting with https:// or http://', 'error');
      return;
    }
    const newTrack: MusicTrack = {
      id: `trk_${Date.now()}`,
      title,
      artist: newTrackArtist.trim() || 'School Audio Stream',
      sourceType: 'url',
      url,
      addedAt: new Date().toISOString()
    };
    const nextTracks = [...(form.customMusicTracks || []), newTrack].slice(0, 15);
    const nextForm: SchoolSettings = {
      ...form,
      musicEnabled: true,
      activeMusicTrackId: newTrack.id,
      customMusicTracks: nextTracks
    };
    setNewTrackTitle('');
    setNewTrackArtist('');
    setNewTrackUrl('');
    setForm(nextForm);
    soundscape.previewTrack(newTrack, nextForm.musicVolume ?? 0.85);
    await persistSettings(
      nextForm,
      `Added "${newTrack.title}" and synced live to all devices!`
    );
  };

  const handleUploadAudioTrack = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 210 * 1024) {
      showNotification(
        'Audio file must be under 200 KB for direct upload. For full MP3 songs, paste a direct HTTPS Audio URL instead.',
        'error'
      );
      return;
    }
    setMusicUploadBusy(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('Could not read audio file.'));
        reader.readAsDataURL(file);
      });
      if (!dataUrl || dataUrl.length > 290000) {
        showNotification('Encoded audio clip exceeds 280 KB sync limit. Use an Audio URL for larger songs.', 'error');
        return;
      }
      const cleanName = file.name.replace(/\.[^.]+$/, '').slice(0, 60) || 'School Audio Clip';
      const newTrack: MusicTrack = {
        id: `trk_${Date.now()}`,
        title: newTrackTitle.trim() || cleanName,
        artist: newTrackArtist.trim() || 'Uploaded Campus Audio',
        sourceType: 'upload',
        url: dataUrl,
        addedAt: new Date().toISOString()
      };
      const nextTracks = [...(form.customMusicTracks || []), newTrack].slice(0, 15);
      const nextForm: SchoolSettings = {
        ...form,
        musicEnabled: true,
        activeMusicTrackId: newTrack.id,
        customMusicTracks: nextTracks
      };
      setNewTrackTitle('');
      setNewTrackArtist('');
      setForm(nextForm);
      soundscape.previewTrack(newTrack, nextForm.musicVolume ?? 0.85);
      await persistSettings(
        nextForm,
        `Uploaded "${newTrack.title}" and synced live across the app!`
      );
    } catch (err: any) {
      showNotification(err?.message || 'Failed to upload audio clip.', 'error');
    } finally {
      setMusicUploadBusy(false);
    }
  };

  const handleRemoveCustomTrack = async (trackId: string) => {
    const remaining = (form.customMusicTracks || []).filter(t => t.id !== trackId);
    const nextActive =
      form.activeMusicTrackId === trackId ? BUILT_IN_MUSIC_TRACKS[0].id : form.activeMusicTrackId;
    const nextForm: SchoolSettings = {
      ...form,
      activeMusicTrackId: nextActive,
      customMusicTracks: remaining
    };
    setForm(nextForm);
    await persistSettings(nextForm, 'Removed track and updated active school music.');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await persistSettings(
      form,
      'Institutional identity, logo, and system policies updated across the app and all result slips!'
    );
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLogoProcessing(true);
    try {
      const compressedDataUrl = await compressLogoFile(file, 320, 220000);
      const nextForm: SchoolSettings = { ...form, schoolLogo: compressedDataUrl };
      setForm(nextForm);
      await persistSettings(
        nextForm,
        'New school logo uploaded and published as both the App Logo and Result Slip Crest!'
      );
    } catch (err: any) {
      showNotification(err?.message || 'Could not process selected logo image.', 'error');
    } finally {
      setLogoProcessing(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-8 space-y-8">
      <div className="pb-6 border-b border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-blue-50 text-blue-900 text-[11px] font-bold border border-blue-200 uppercase tracking-wide mb-1">
            <School className="w-3.5 h-3.5 text-blue-700" />
            <span>Institutional Identity & Brand Controls</span>
          </div>
          <h2 className="text-xl font-black text-slate-900">School Identity & Global Announcements</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Everything you customize here instantly updates institutional branding on report cards, result slips, login gates, and system headers.
          </p>
        </div>

        <button
          onClick={handleSubmit}
          disabled={saving}
          className="px-5 py-2.5 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl shadow-md transition-colors flex items-center gap-2 shrink-0 disabled:opacity-50 cursor-pointer"
        >
          <Save className="w-4 h-4 text-amber-400" />
          <span>{saving ? 'Publishing Updates...' : 'Save Brand Settings'}</span>
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Section 1: Official School Identity */}
        <div>
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 mb-4 flex items-center gap-2">
            <School className="w-4 h-4 text-blue-900" />
            <span>1. Official Institutional Profile</span>
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Official School Name
              </label>
              <input
                type="text"
                required
                value={form.schoolName}
                onChange={(e) => setForm({ ...form, schoolName: e.target.value })}
                className="w-full px-3.5 py-2.5 text-sm bg-slate-50 border border-slate-300 rounded-xl font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Street Address / Location
              </label>
              <input
                type="text"
                required
                placeholder="Gaa Ajanaku, Ilorin, Kwara State"
                value={form.address || ''}
                onChange={(e) => setForm({ ...form, address: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                State & Country
              </label>
              <input
                type="text"
                placeholder="Ilorin, Kwara State, Nigeria"
                value={form.location || ''}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                School Motto / Slogan
              </label>
              <input
                type="text"
                placeholder="Knowledge, Character & Academic Excellence"
                value={form.motto || ''}
                onChange={(e) => setForm({ ...form, motto: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 italic"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Principal / Head of Institution
              </label>
              <input
                type="text"
                placeholder="Mrs. A. B. Adeyemi (M.Ed, FSTAN)"
                value={form.principalName || ''}
                onChange={(e) => setForm({ ...form, principalName: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 font-bold"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Examination Officer
              </label>
              <input
                type="text"
                placeholder="Mr. O. P. Balogun (M.Sc, Exam Officer)"
                value={form.examOfficerName || ''}
                onChange={(e) => setForm({ ...form, examOfficerName: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900 font-bold"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Student Admission Number Prefix
              </label>
              <input
                type="text"
                placeholder="HWHS"
                value={form.studentIdPrefix || 'HWHS'}
                onChange={(e) => setForm({ ...form, studentIdPrefix: e.target.value.toUpperCase() })}
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            {/* School Crest & App Logo CMS */}
            <div className="md:col-span-2 p-4 sm:p-5 bg-slate-50 rounded-2xl border border-slate-200 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                <div className="flex items-center gap-3 shrink-0">
                  <div className="text-center space-y-1">
                    <div className="w-16 h-16 rounded-full border-2 border-amber-400 bg-white p-1 flex items-center justify-center shadow-xs overflow-hidden">
                      <img
                        src={form.schoolLogo?.trim() || '/school-logo.png'}
                        alt="App Header Logo Preview"
                        className="w-full h-full object-contain rounded-full"
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (!img.dataset.fallbackApplied) {
                            img.dataset.fallbackApplied = '1';
                            img.src = '/school-logo.png';
                          }
                        }}
                      />
                    </div>
                    <span className="text-[9px] font-bold uppercase text-slate-500 block">App Logo</span>
                  </div>
                  <div className="text-center space-y-1">
                    <div className="w-16 h-16 rounded-xl border border-slate-300 bg-white p-1 flex items-center justify-center shadow-xs overflow-hidden">
                      <img
                        src={form.schoolLogo?.trim() || '/school-logo.png'}
                        alt="Result Slip Crest Preview"
                        className="w-full h-full object-contain"
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (!img.dataset.fallbackApplied) {
                            img.dataset.fallbackApplied = '1';
                            img.src = '/school-logo.png';
                          }
                        }}
                      />
                    </div>
                    <span className="text-[9px] font-bold uppercase text-slate-500 block">Result Crest</span>
                  </div>
                </div>

                <div className="flex-1 w-full space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="block text-xs font-bold text-slate-900">
                      School Crest & Official App Logo
                    </label>
                    <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                      Synced to App Header, Login Gates, Tab Icon & Result Slips
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={form.schoolLogo ?? ''}
                      onChange={(e) => setForm(prev => ({ ...prev, schoolLogo: e.target.value }))}
                      className="flex-1 min-w-[180px] px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
                      placeholder="Paste image URL or upload PNG/JPG/WebP logo..."
                    />
                    <label className={`px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold cursor-pointer shrink-0 flex items-center gap-1.5 ${logoProcessing ? 'opacity-50 pointer-events-none' : ''}`}>
                      <Upload className="w-3.5 h-3.5 text-amber-400" />
                      <span>{logoProcessing ? 'Optimizing...' : 'Upload & Publish Logo'}</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={handleLogoUpload}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={saving || logoProcessing}
                      onClick={() => persistSettings(form, 'School logo updated across the app and all result slips!')}
                      className="px-3 py-1.5 bg-blue-900 hover:bg-blue-800 text-white rounded-lg text-xs font-bold cursor-pointer shrink-0 disabled:opacity-50"
                    >
                      Apply URL
                    </button>
                    <button
                      type="button"
                      disabled={saving || logoProcessing}
                      onClick={() => {
                        const resetForm = { ...form, schoolLogo: '/school-logo.png' };
                        setForm(resetForm);
                        persistSettings(resetForm, 'School logo reset to default emblem.');
                      }}
                      className="px-2.5 py-1.5 bg-white hover:bg-slate-100 text-slate-700 border border-slate-300 rounded-lg text-xs font-semibold cursor-pointer shrink-0 flex items-center gap-1"
                      title="Reset to default school crest"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reset</span>
                    </button>
                  </div>
                  <span className="text-[10px] text-slate-500 block">
                    Uploads are automatically resized & compressed to stay fast. Updates apply immediately to the app header, login screens, browser icon, result slips, transcripts, and broadsheet printouts.
                  </span>
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Official Contact Phone
              </label>
              <input
                type="text"
                placeholder="+234 803 000 0000"
                value={form.phone || ''}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Official Contact Email
              </label>
              <input
                type="email"
                placeholder="info@honeysworldhigh.edu.ng"
                value={form.email || ''}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
          </div>
        </div>

        {/* Section 2: Official Result Slip Formatting (WordPress Style CMS) */}
        <div className="pt-6 border-t border-slate-100 space-y-4">
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 flex items-center gap-2">
            <School className="w-4 h-4 text-emerald-600" />
            <span>2. Official Result Slip Titles & Security Notice (CMS)</span>
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Result Slip Header Title
              </label>
              <input
                type="text"
                value={form.resultTitle || ''}
                onChange={(e) => setForm({ ...form, resultTitle: e.target.value })}
                placeholder="OFFICIAL CONTINUOUS ASSESSMENT & CBT EXAMINATION REPORT"
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl text-slate-900 font-bold focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Result Slip Subtitle / Location Heading
              </label>
              <input
                type="text"
                value={form.resultSubtitle || ''}
                onChange={(e) => setForm({ ...form, resultSubtitle: e.target.value })}
                placeholder="HONEY'S WORLD HIGH SCHOOL · ILORIN, KWARA STATE"
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                Security Notice on Result Slips
              </label>
              <input
                type="text"
                value={form.securityNotice || ''}
                onChange={(e) => setForm({ ...form, securityNotice: e.target.value })}
                placeholder="Any alteration on this official slip renders it null and void."
                className="w-full px-3.5 py-2.5 text-xs bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>
          </div>
        </div>

        {/* Section 2: Global Institutional Announcement */}
        <div className="pt-6 border-t border-slate-100">
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 mb-4 flex items-center gap-2">
            <Megaphone className="w-4 h-4 text-amber-600" />
            <span>2. Global Institutional Broadcast Banner</span>
          </h3>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              Broadcast Message (Displayed on Landing Gateway and Top Notice Ribbons)
            </label>
            <textarea
              rows={2}
              value={form.announcementBanner || ''}
              onChange={(e) => setForm({ ...form, announcementBanner: e.target.value })}
              placeholder="e.g. 1st Term Examinations commence on Monday. All candidates must bring their official admission slips."
              className="w-full px-3.5 py-2.5 text-xs bg-amber-50/50 border border-amber-200 rounded-xl text-slate-800 font-medium focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>
        </div>

        {/* Section 3: System Module Availability Switches */}
        <div className="pt-6 border-t border-slate-100">
          <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 mb-4 flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-emerald-600" />
            <span>3. System Module Availability & Access Controls</span>
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <div>
                <div className="font-bold text-xs text-slate-900">Student Portal Access</div>
                <div className="text-[11px] text-slate-500">Allow students to log in, take exams, and view results</div>
              </div>
              <button
                type="button"
                onClick={() => setForm({ ...form, isStudentPortalActive: !form.isStudentPortalActive })}
                className="cursor-pointer"
              >
                {form.isStudentPortalActive ? (
                  <span className="text-emerald-600 font-bold text-xs flex items-center gap-1">
                    <ToggleRight className="w-7 h-7" /> Active
                  </span>
                ) : (
                  <span className="text-slate-400 font-bold text-xs flex items-center gap-1">
                    <ToggleLeft className="w-7 h-7" /> Disabled
                  </span>
                )}
              </button>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <div>
                <div className="font-bold text-xs text-slate-900">Teacher Portal Access</div>
                <div className="text-[11px] text-slate-500">Allow teachers to log in, create exams, and input CA scores</div>
              </div>
              <button
                type="button"
                onClick={() => setForm({ ...form, isTeacherPortalActive: !form.isTeacherPortalActive })}
                className="cursor-pointer"
              >
                {form.isTeacherPortalActive ? (
                  <span className="text-emerald-600 font-bold text-xs flex items-center gap-1">
                    <ToggleRight className="w-7 h-7" /> Active
                  </span>
                ) : (
                  <span className="text-slate-400 font-bold text-xs flex items-center gap-1">
                    <ToggleLeft className="w-7 h-7" /> Disabled
                  </span>
                )}
              </button>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <div>
                <div className="font-bold text-xs text-slate-900">AI Academic Advisor</div>
                <div className="text-[11px] text-slate-500">Gemini 3.8 Flash personalized revision mentor in student portal</div>
              </div>
              <button
                type="button"
                onClick={() => setForm({ ...form, enableAiAdvisor: !form.enableAiAdvisor })}
                className="cursor-pointer"
              >
                {form.enableAiAdvisor ? (
                  <span className="text-emerald-600 font-bold text-xs flex items-center gap-1">
                    <ToggleRight className="w-7 h-7" /> Enabled
                  </span>
                ) : (
                  <span className="text-slate-400 font-bold text-xs flex items-center gap-1">
                    <ToggleLeft className="w-7 h-7" /> Disabled
                  </span>
                )}
              </button>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <div>
                <div className="font-bold text-xs text-slate-900">Campus Chat & Instant Messaging</div>
                <div className="text-[11px] text-slate-500">Enable staff rooms, class cohorts, and peer-to-peer messaging</div>
              </div>
              <button
                type="button"
                onClick={() => setForm({ ...form, enableChatHub: !form.enableChatHub })}
                className="cursor-pointer"
              >
                {form.enableChatHub ? (
                  <span className="text-emerald-600 font-bold text-xs flex items-center gap-1">
                    <ToggleRight className="w-7 h-7" /> Enabled
                  </span>
                ) : (
                  <span className="text-slate-400 font-bold text-xs flex items-center gap-1">
                    <ToggleLeft className="w-7 h-7" /> Disabled
                  </span>
                )}
              </button>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/70 flex items-center justify-between">
              <div>
                <div className="font-bold text-xs text-slate-900">AI Lesson Notes Studio for Teachers</div>
                <div className="text-[11px] text-slate-500">Curriculum-aligned scheme of work & secondary school lesson generator</div>
              </div>
              <button
                type="button"
                onClick={() => setForm({ ...form, enableLessonGenerator: !form.enableLessonGenerator })}
                className="cursor-pointer"
              >
                {form.enableLessonGenerator ? (
                  <span className="text-emerald-600 font-bold text-xs flex items-center gap-1">
                    <ToggleRight className="w-7 h-7" /> Enabled
                  </span>
                ) : (
                  <span className="text-slate-400 font-bold text-xs flex items-center gap-1">
                    <ToggleLeft className="w-7 h-7" /> Disabled
                  </span>
                )}
              </button>
            </div>
          </div>
        </div>

        {/* Section 4: Campus Background Music & Soundtrack Studio */}
        <div className="pt-6 border-t border-slate-100 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 flex items-center gap-2">
                <Music className="w-4 h-4 text-amber-600" />
                <span>4. Campus Background Music & Soundtrack Studio</span>
              </h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Select or add background music and control app loudness. Published changes reflect immediately across all sections & devices.
              </p>
            </div>
            <button
              type="button"
              disabled={saving}
              onClick={() =>
                persistSettings(
                  form,
                  'Campus background music track and loudness synced live across all devices!'
                )
              }
              className="px-4 py-2 bg-amber-400 hover:bg-amber-300 text-slate-950 font-black text-xs rounded-xl shadow-xs transition-colors flex items-center gap-1.5 shrink-0 cursor-pointer disabled:opacity-50"
            >
              <Music className="w-3.5 h-3.5" />
              <span>{saving ? 'Syncing Music...' : 'Save & Sync Music Live'}</span>
            </button>
          </div>

          {/* Master Toggle + Volume Slider */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/80 flex items-center justify-between gap-3">
              <div>
                <div className="font-bold text-xs text-slate-900">App Background Music</div>
                <div className="text-[11px] text-slate-500">
                  Plays continuously across landing & portals (auto-mutes during live CBT exams)
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const nextEnabled = !(form.musicEnabled ?? true);
                  const nextForm = { ...form, musicEnabled: nextEnabled };
                  setForm(nextForm);
                  if (nextEnabled) soundscape.startMusic(true);
                  else soundscape.stopMusic(false);
                }}
                className="cursor-pointer shrink-0"
              >
                {(form.musicEnabled ?? true) ? (
                  <span className="text-emerald-600 font-bold text-xs flex items-center gap-1">
                    <ToggleRight className="w-7 h-7" /> Enabled
                  </span>
                ) : (
                  <span className="text-slate-400 font-bold text-xs flex items-center gap-1">
                    <ToggleLeft className="w-7 h-7" /> Paused
                  </span>
                )}
              </button>
            </div>

            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50/80 space-y-2">
              <div className="flex items-center justify-between">
                <label className="font-bold text-xs text-slate-900 flex items-center gap-1.5">
                  <Volume2 className="w-4 h-4 text-blue-900" />
                  <span>Master Music Loudness</span>
                </label>
                <span className="text-xs font-black font-mono text-blue-900 bg-blue-50 px-2 py-0.5 rounded border border-blue-200">
                  {Math.round((form.musicVolume ?? 0.85) * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={100}
                step={5}
                value={Math.round((form.musicVolume ?? 0.85) * 100)}
                onChange={(e) => {
                  const nextVol = Math.min(1, Math.max(0.1, Number(e.target.value) / 100));
                  setForm(prev => ({ ...prev, musicVolume: nextVol }));
                  soundscape.setVolume(nextVol);
                }}
                className="w-full accent-slate-900 cursor-pointer"
              />
              <div className="flex justify-between text-[10px] text-slate-400 font-semibold">
                <span>Soft (10%)</span>
                <span>Balanced (60%)</span>
                <span>Loud Campus Audio (100%)</span>
              </div>
            </div>
          </div>

          {/* Built-in Studio Tracks */}
          <div className="space-y-2">
            <div className="text-xs font-bold text-slate-800">Built-In Studio Soundtracks</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {BUILT_IN_MUSIC_TRACKS.map(track => {
                const isSelected = (form.activeMusicTrackId || 'royal_anthem') === track.id;
                const isPreviewing = soundState.musicPlaying && soundState.activeTrackId === track.id;
                return (
                  <div
                    key={track.id}
                    className={`p-3.5 rounded-xl border transition-all flex flex-col justify-between gap-3 ${
                      isSelected
                        ? 'border-slate-900 bg-slate-900 text-white shadow-sm'
                        : 'border-slate-200 bg-white text-slate-900 hover:border-slate-400'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-extrabold truncate">{track.title}</span>
                        {isSelected && (
                          <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-amber-400 text-slate-950 shrink-0">
                            Active
                          </span>
                        )}
                      </div>
                      <div className={`text-[10px] mt-0.5 ${isSelected ? 'text-slate-300' : 'text-slate-500'}`}>
                        {track.artist}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (isPreviewing) soundscape.stopPreview();
                          else soundscape.previewTrack(track, form.musicVolume ?? 0.85);
                        }}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold flex items-center gap-1 cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-slate-800 hover:bg-slate-700 text-amber-300'
                            : 'bg-slate-100 hover:bg-slate-200 text-slate-800'
                        }`}
                      >
                        {isPreviewing ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                        <span>{isPreviewing ? 'Stop' : 'Preview'}</span>
                      </button>

                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleSelectActiveTrack(track, true)}
                        className={`flex-1 py-1 px-2.5 rounded-lg text-[11px] font-bold cursor-pointer transition-colors ${
                          isSelected
                            ? 'bg-amber-400 text-slate-950'
                            : 'bg-blue-900 hover:bg-blue-800 text-white'
                        }`}
                      >
                        {isSelected ? 'Selected' : 'Set Active'}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Custom Music Tracks (Audio URL or Compact Upload) */}
          <div className="p-4 sm:p-5 rounded-2xl border border-slate-200 bg-slate-50/70 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-xs font-black text-slate-900">
                  Add Custom School Song / Anthem ({(form.customMusicTracks || []).length}/15)
                </h4>
                <p className="text-[11px] text-slate-500">
                  Paste any direct HTTPS MP3/OGG URL for full-length songs, or upload a short audio loop under 200 KB.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <input
                type="text"
                placeholder="Track Title (e.g. School Anthem)"
                value={newTrackTitle}
                onChange={(e) => setNewTrackTitle(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
              <input
                type="text"
                placeholder="Artist / Choir Name (optional)"
                value={newTrackArtist}
                onChange={(e) => setNewTrackArtist(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
              <input
                type="url"
                placeholder="https://.../school-anthem.mp3"
                value={newTrackUrl}
                onChange={(e) => setNewTrackUrl(e.target.value)}
                className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-slate-900"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={saving}
                onClick={handleAddTrackUrl}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 text-white rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Link2 className="w-3.5 h-3.5 text-amber-400" />
                <span>Add Audio URL & Play</span>
              </button>

              <label
                className={`px-3.5 py-2 bg-white hover:bg-slate-100 text-slate-900 border border-slate-300 rounded-xl text-xs font-bold flex items-center gap-1.5 cursor-pointer ${
                  musicUploadBusy ? 'opacity-50 pointer-events-none' : ''
                }`}
              >
                <Upload className="w-3.5 h-3.5 text-blue-800" />
                <span>{musicUploadBusy ? 'Uploading...' : 'Upload Audio Clip (<200KB)'}</span>
                <input
                  type="file"
                  accept="audio/*"
                  className="hidden"
                  onChange={handleUploadAudioTrack}
                />
              </label>
            </div>

            {(form.customMusicTracks || []).length > 0 && (
              <div className="space-y-2 pt-2 border-t border-slate-200">
                {(form.customMusicTracks || []).map(track => {
                  const isSelected = form.activeMusicTrackId === track.id;
                  const isPreviewing = soundState.musicPlaying && soundState.activeTrackId === track.id;
                  return (
                    <div
                      key={track.id}
                      className={`p-3 rounded-xl border flex flex-wrap items-center justify-between gap-3 ${
                        isSelected
                          ? 'border-blue-900 bg-blue-50/70'
                          : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-900 truncate">{track.title}</span>
                          <span className="text-[10px] uppercase font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 border border-slate-200">
                            {track.sourceType === 'upload' ? 'Uploaded Clip' : 'Audio URL'}
                          </span>
                          {isSelected && (
                            <span className="text-[10px] uppercase font-black px-1.5 py-0.5 rounded bg-emerald-600 text-white">
                              Playing Live
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {track.artist || 'Custom School Audio'}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            if (isPreviewing) soundscape.stopPreview();
                            else soundscape.previewTrack(track, form.musicVolume ?? 0.85);
                          }}
                          className="px-2.5 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 text-[11px] font-bold flex items-center gap-1 cursor-pointer"
                        >
                          {isPreviewing ? <Square className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                          <span>{isPreviewing ? 'Stop' : 'Preview'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleSelectActiveTrack(track, true)}
                          className={`px-3 py-1.5 rounded-lg text-[11px] font-bold cursor-pointer ${
                            isSelected
                              ? 'bg-emerald-700 text-white'
                              : 'bg-slate-900 hover:bg-slate-800 text-white'
                          }`}
                        >
                          {isSelected ? 'Active' : 'Use Everywhere'}
                        </button>

                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => handleRemoveCustomTrack(track.id)}
                          className="p-1.5 text-rose-600 hover:bg-rose-50 rounded-lg cursor-pointer"
                          title="Remove track"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Submit */}
        <div className="pt-6 border-t border-slate-100 flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="px-6 py-3 bg-slate-900 hover:bg-slate-800 text-white font-black text-xs uppercase tracking-wider rounded-xl shadow-lg transition-all flex items-center gap-2 cursor-pointer"
          >
            <Save className="w-4 h-4 text-amber-400" />
            <span>{saving ? 'Publishing Brand Updates...' : 'Save All Institutional Settings'}</span>
          </button>
        </div>
      </form>
    </div>
  );
};
