export interface SeaCampaignAttribution {
  gclid?: string;
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  utmTerm?: string;
  landingPath: string;
  capturedAt: string;
}

const SEA_STORAGE_KEY = 'hwhs_sea_attribution';

export function captureSeaCampaignAttribution() {
  if (typeof window === 'undefined') return;
  try {
    const params = new URLSearchParams(window.location.search);
    const gclid = params.get('gclid') || undefined;
    const utmSource = params.get('utm_source') || undefined;
    const utmMedium = params.get('utm_medium') || undefined;
    const utmCampaign = params.get('utm_campaign') || undefined;
    const utmTerm = params.get('utm_term') || undefined;

    if (gclid || utmSource || utmMedium || utmCampaign) {
      const payload: SeaCampaignAttribution = {
        gclid,
        utmSource,
        utmMedium,
        utmCampaign,
        utmTerm,
        landingPath: window.location.pathname,
        capturedAt: new Date().toISOString()
      };
      sessionStorage.setItem(SEA_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {}
}

export function syncRouteSeoMetadata(route: string, schoolName = "Honey's World High School") {
  if (typeof document === 'undefined' || typeof window === 'undefined') return;

  const cleanSchool = schoolName.trim() || "Honey's World High School";
  let title = `${cleanSchool} | CBT Portal & Results`;
  let description =
    `Take timed CBT exams, track WAEC/NECO practice scores, and view official report sheets on the ${cleanSchool} Ilorin portal.`;

  if (route.startsWith('/student/login')) {
    title = `Student Portal Login | ${cleanSchool}`;
    description =
      `Sign in with your Student Passcode or Admission Number to take scheduled CBT exams and download verified term result slips at ${cleanSchool}.`;
  } else if (route.startsWith('/teacher/login')) {
    title = `Faculty & Staff Login | ${cleanSchool}`;
    description =
      `Authorized teachers and staff portal for CBT question banks, continuous assessment broadsheets, and lesson notes at ${cleanSchool}.`;
  } else if (route.startsWith('/parent/login')) {
    title = `Parent & Guardian Portal Login | ${cleanSchool}`;
    description =
      `Parents and guardians can monitor ward attendance, view official term report cards, check weekly timetables, and download bursary receipts at ${cleanSchool}.`;
  } else if (route.startsWith('/parent')) {
    title = `Parent & Guardian Ward Monitor | ${cleanSchool}`;
    description =
      `Track your ward's academic performance, daily roll-call attendance, class timetable, and fee clearance on the ${cleanSchool} Guardian Portal.`;
  } else if (route.startsWith('/verify')) {
    title = `Official Result Slip Verification | ${cleanSchool}`;
  } else if (route.startsWith('/student')) {
    title = `Student CBT & Results Dashboard | ${cleanSchool}`;
  } else if (route.startsWith('/teacher')) {
    title = `Faculty Examination Console | ${cleanSchool}`;
  } else if (route.startsWith('/admin')) {
    title = `Administration Console | ${cleanSchool}`;
  }

  document.title = title;

  const updateMeta = (selector: string, content: string) => {
    const el = document.querySelector<HTMLMetaElement>(selector);
    if (el) el.content = content;
  };

  updateMeta('meta[name="description"]', description);
  updateMeta('meta[property="og:title"]', title);
  updateMeta('meta[property="og:description"]', description);
  updateMeta('meta[name="twitter:title"]', title);
  updateMeta('meta[name="twitter:description"]', description);

  const canonicalHref = `${window.location.origin}${window.location.pathname}`;
  let canonical = document.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement('link');
    canonical.rel = 'canonical';
    document.head.appendChild(canonical);
  }
  canonical.href = canonicalHref;

  let ogUrl = document.querySelector<HTMLMetaElement>('meta[property="og:url"]');
  if (!ogUrl) {
    ogUrl = document.createElement('meta');
    ogUrl.setAttribute('property', 'og:url');
    document.head.appendChild(ogUrl);
  }
  ogUrl.content = canonicalHref;
}
