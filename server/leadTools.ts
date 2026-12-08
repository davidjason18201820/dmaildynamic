import dns from 'node:dns/promises';
import net from 'node:net';
import {
  isPrivateOrReservedIp,
  runWithAiFailover,
  parseAiJson,
  hasEffectiveGeminiKey,
  hasAnyConfiguredAiKey,
  type AiRoutingConfig,
} from './aiRouter.ts';
import { getActivePlaybookPromptContext } from './salesTrainer.ts';
import { HUMAN_WRITING_CONSTITUTION, polishHumanEmailCopy } from './humanVoiceEngine.ts';

export interface EmailValidationResult {
  email: string;
  validSyntax: boolean;
  hasMxRecords: boolean;
  mxProvider: string;
  mxHosts: string[];
  hasSpf: boolean;
  isDisposable: boolean;
  isRoleBased: boolean;
  status: 'valid' | 'risky_role' | 'disposable' | 'no_mx' | 'invalid_syntax';
  score: number;
  reason: string;
}

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;

const DISPOSABLE_DOMAINS = new Set([
  'mailinator.com',
  'tempmail.com',
  '10minutemail.com',
  'guerrillamail.com',
  'yopmail.com',
  'trashmail.com',
  'sharklasers.com',
  'getnada.com',
  'dispostable.com',
  'fakeinbox.com',
  'maildrop.cc',
  'mintemail.com',
  'throwawaymail.com',
  'temp-mail.org',
  'burnermail.io',
]);

const ROLE_PREFIXES = new Set([
  'info',
  'support',
  'sales',
  'contact',
  'hello',
  'admin',
  'help',
  'noreply',
  'no-reply',
  'billing',
  'office',
  'team',
  'careers',
  'jobs',
  'press',
  'media',
  'webmaster',
]);

function inferMxProvider(mxHosts: string[]): string {
  const joined = mxHosts.join(' ').toLowerCase();
  if (joined.includes('google') || joined.includes('aspmx.l.google')) return 'Google Workspace';
  if (joined.includes('outlook') || joined.includes('protection.outlook')) return 'Microsoft 365';
  if (joined.includes('zoho')) return 'Zoho Mail';
  if (joined.includes('protonmail') || joined.includes('proton.ch')) return 'Proton Mail';
  if (joined.includes('mimecast')) return 'Mimecast';
  if (joined.includes('barracuda')) return 'Barracuda';
  if (joined.includes('yahoodns') || joined.includes('icloud')) return 'Consumer Mail';
  return mxHosts.length > 0 ? mxHosts[0] : 'None';
}

const mxCache = new Map<string, { hasMxRecords: boolean; mxHosts: string[]; hasSpf: boolean; fetchedAt: number }>();

export async function validateEmailReal(rawEmail: string, skipExternalDispApi = false): Promise<EmailValidationResult> {
  const email = rawEmail.trim().toLowerCase();
  if (!EMAIL_REGEX.test(email)) {
    return {
      email,
      validSyntax: false,
      hasMxRecords: false,
      mxProvider: 'None',
      mxHosts: [],
      hasSpf: false,
      isDisposable: false,
      isRoleBased: false,
      status: 'invalid_syntax',
      score: 0,
      reason: 'Invalid email syntax',
    };
  }

  const [localPart, domain] = email.split('@');
  const isRoleBased = ROLE_PREFIXES.has(localPart.toLowerCase());
  let isDisposable = DISPOSABLE_DOMAINS.has(domain.toLowerCase());

  const cached = mxCache.get(domain);
  const shouldCheckDispApi = !isDisposable && !skipExternalDispApi && !cached;

  const dispCheckPromise = shouldCheckDispApi
    ? fetch(`https://disposable.debounce.io/?email=${encodeURIComponent(email)}`, {
        signal: AbortSignal.timeout(1000),
      })
        .then(async (r) => {
          if (!r.ok) return false;
          const j = await r.json().catch(() => null);
          return j?.disposable === 'true' || j?.disposable === true;
        })
        .catch(() => false)
    : Promise.resolve(false);

  let mxHosts: string[] = [];
  let hasMxRecords = false;
  let hasSpf = false;

  const dnsPromise = (async () => {
    if (cached && Date.now() - cached.fetchedAt < 10 * 60_000) {
      mxHosts = cached.mxHosts;
      hasMxRecords = cached.hasMxRecords;
      hasSpf = cached.hasSpf;
      return;
    }
    try {
      const mx = await dns.resolveMx(domain);
      mxHosts = mx
        .sort((a, b) => a.priority - b.priority)
        .map((m) => m.exchange.toLowerCase())
        .filter(Boolean);
      hasMxRecords = mxHosts.length > 0;
    } catch {
      hasMxRecords = false;
    }

    if (hasMxRecords) {
      try {
        const txt = await dns.resolveTxt(domain);
        hasSpf = txt.some((chunks) => chunks.join('').toLowerCase().includes('v=spf1'));
      } catch {
        hasSpf = false;
      }
    }

    if (mxCache.size > 5000) mxCache.clear();
    mxCache.set(domain, { hasMxRecords, mxHosts, hasSpf, fetchedAt: Date.now() });
  })();

  const [dispApiResult] = await Promise.all([dispCheckPromise, dnsPromise]);
  if (dispApiResult) isDisposable = true;

  const mxProvider = inferMxProvider(mxHosts);

  if (isDisposable) {
    return {
      email,
      validSyntax: true,
      hasMxRecords,
      mxProvider,
      mxHosts,
      hasSpf,
      isDisposable: true,
      isRoleBased,
      status: 'disposable',
      score: 10,
      reason: 'Disposable / temporary email domain',
    };
  }

  if (!hasMxRecords) {
    return {
      email,
      validSyntax: true,
      hasMxRecords: false,
      mxProvider: 'None',
      mxHosts: [],
      hasSpf: false,
      isDisposable: false,
      isRoleBased,
      status: 'no_mx',
      score: 15,
      reason: 'Domain has no DNS MX mail server records',
    };
  }

  if (isRoleBased) {
    return {
      email,
      validSyntax: true,
      hasMxRecords: true,
      mxProvider,
      mxHosts,
      hasSpf,
      isDisposable: false,
      isRoleBased: true,
      status: 'risky_role',
      score: 72,
      reason: `Valid MX (${mxProvider}) · Role-based inbox (${localPart}@)`,
    };
  }

  return {
    email,
    validSyntax: true,
    hasMxRecords: true,
    mxProvider,
    mxHosts,
    hasSpf,
    isDisposable: false,
    isRoleBased: false,
    status: 'valid',
    score: hasSpf ? 98 : 90,
    reason: `Verified MX (${mxProvider})${hasSpf ? ' · SPF active' : ''}`,
  };
}

async function assertSafePublicWebsite(rawUrl: string): Promise<URL | null> {
  try {
    const normalized = rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`;
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
      return null;
    }
    if (net.isIP(hostname)) {
      return isPrivateOrReservedIp(hostname) ? null : parsed;
    }
    const addrs = await dns.lookup(hostname, { all: true });
    if (addrs.length === 0 || addrs.some((a) => isPrivateOrReservedIp(a.address))) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const websiteEmailCache = new Map<string, { emails: string[]; fetchedAt: number }>();
const inFlightSiteCrawls = new Map<string, Promise<string[]>>();

function extractEmailsFromHtml(rawHtml: string): string[] {
  const html = rawHtml
    .replace(/&#64;|&#x40;|&commat;/gi, '@')
    .replace(/%40/gi, '@')
    .replace(/\s*(?:\[at\]|\(at\)|&#0*64;)\s*/gi, '@')
    .replace(/\s*(?:\[dot\]|\(dot\))\s*/gi, '.');

  const found = new Set<string>();
  const emailExtractRegex = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
  const mailtoRegex = /mailto:([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/gi;
  const jsonLdEmailRegex = /"email"\s*:\s*"([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})"/gi;

  const candidates: string[] = [];
  let mt: RegExpExecArray | null;
  mailtoRegex.lastIndex = 0;
  while ((mt = mailtoRegex.exec(html)) !== null) {
    if (mt[1]) candidates.push(mt[1]);
  }
  jsonLdEmailRegex.lastIndex = 0;
  while ((mt = jsonLdEmailRegex.exec(html)) !== null) {
    if (mt[1]) candidates.push(mt[1]);
  }
  const matches = html.match(emailExtractRegex) ?? [];
  candidates.push(...matches);

  for (const m of candidates) {
    const lower = m.toLowerCase().trim();
    if (
      !lower.endsWith('.png') &&
      !lower.endsWith('.jpg') &&
      !lower.endsWith('.jpeg') &&
      !lower.endsWith('.svg') &&
      !lower.endsWith('.webp') &&
      !lower.endsWith('.gif') &&
      !lower.endsWith('.css') &&
      !lower.endsWith('.js') &&
      !lower.includes('sentry.io') &&
      !lower.includes('example.com') &&
      !lower.includes('wixpress.com') &&
      !lower.includes('squarespace.com') &&
      !lower.includes('godaddy.com') &&
      !lower.includes('noreply') &&
      !lower.includes('no-reply') &&
      !lower.includes('donotreply')
    ) {
      found.add(lower);
    }
  }
  return Array.from(found);
}

async function fetchPageEmails(target: string, timeoutMs: number): Promise<string[]> {
  try {
    let currentUrl: URL | null = new URL(target);
    let res: Response | null = null;
    for (let hop = 0; hop < 3 && currentUrl; hop++) {
      const candidateRes = await fetch(currentUrl.toString(), {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; DMailResearch/1.0; +https://dmail.local)',
          Accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.8',
        },
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (candidateRes.status >= 300 && candidateRes.status < 400) {
        const location = candidateRes.headers.get('location');
        if (!location) {
          currentUrl = null;
          break;
        }
        const nextRaw = new URL(location, currentUrl).toString();
        currentUrl = await assertSafePublicWebsite(nextRaw);
        continue;
      }
      res = candidateRes;
      break;
    }
    if (!res || !res.ok) return [];
    const ctype = res.headers.get('content-type') || '';
    if (!ctype.includes('text/html') && !ctype.includes('text/plain') && !ctype.includes('application/ld+json')) {
      return [];
    }
    const rawHtml = (await res.text()).slice(0, 220_000);
    return extractEmailsFromHtml(rawHtml);
  } catch {
    return [];
  }
}

async function crawlPublicWebsiteEmails(rawUrl: string, fastMode = false): Promise<string[]> {
  const safeUrl = await assertSafePublicWebsite(rawUrl);
  if (!safeUrl) return [];

  const cacheKey = safeUrl.origin.toLowerCase();
  const cached = websiteEmailCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < 20 * 60_000) {
    return cached.emails;
  }

  const existingFlight = inFlightSiteCrawls.get(cacheKey);
  if (existingFlight) return existingFlight;

  const crawlPromise = (async () => {
    try {
      const found = new Set<string>();
      const homeEmails = await fetchPageEmails(safeUrl.toString(), fastMode ? 2200 : 3000);
      for (const e of homeEmails) found.add(e);

      const enoughFromHome = fastMode ? found.size >= 1 : found.size >= 2;
      if (!enoughFromHome) {
        const subPaths = fastMode
          ? ['/contact', '/contact-us']
          : ['/contact', '/contact-us', '/about', '/about-us'];
        const subResults = await Promise.allSettled(
          subPaths.map((p) =>
            fetchPageEmails(new URL(p, safeUrl.origin).toString(), fastMode ? 1800 : 2500),
          ),
        );
        for (const r of subResults) {
          if (r.status === 'fulfilled') {
            for (const e of r.value) found.add(e);
          }
        }
      }

      const result = Array.from(found);
      if (websiteEmailCache.size > 3000) websiteEmailCache.clear();
      websiteEmailCache.set(cacheKey, { emails: result, fetchedAt: Date.now() });
      return result;
    } finally {
      inFlightSiteCrawls.delete(cacheKey);
    }
  })();

  inFlightSiteCrawls.set(cacheKey, crawlPromise);
  return crawlPromise;
}

export interface DiscoveredLead {
  email: string;
  first_name: string;
  last_name: string;
  company: string;
  website: string;
  custom_1: string;
  offer?: string;
  offerSubject?: string;
  lead_source: string;
  industry: string;
  location: string;
  enriched_data: Record<string, string>;
  validation: EmailValidationResult;
}

interface RawBusinessCandidate {
  company: string;
  website: string;
  location: string;
  industry: string;
  source: string;
  note: string;
  directEmail?: string;
  extra?: Record<string, string>;
}

const DIRECTORY_BLOCKLIST = new Set([
  'yelp.com',
  'linkedin.com',
  'facebook.com',
  'instagram.com',
  'x.com',
  'twitter.com',
  'wikipedia.org',
  'en.wikipedia.org',
  'yellowpages.com',
  'bbb.org',
  'angi.com',
  'thumbtack.com',
  'youtube.com',
  'reddit.com',
  'github.com',
  'crunchbase.com',
  'glassdoor.com',
  'g2.com',
  'capterra.com',
  'clutch.co',
  'google.com',
  'maps.google.com',
  'indeed.com',
  'zoominfo.com',
  'apollo.io',
  'builtinaustin.com',
  'builtin.com',
  'nextdoor.com',
  'mapquest.com',
  'homeadvisor.com',
  'houzz.com',
  'expertise.com',
]);

function isDirectoryHost(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase().replace(/^www\./, '');
    if (DIRECTORY_BLOCKLIST.has(host)) return true;
    for (const blocked of DIRECTORY_BLOCKLIST) {
      if (host.endsWith(`.${blocked}`)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

function extractCityToken(location: string): string {
  return location
    .split(',')[0]
    .replace(/\b(USA|US|UK|Canada)\b/gi, '')
    .trim();
}

function extractSearchKeywords(query: string, industry: string): string[] {
  const stopWords = new Set(['b2b', 'and', 'the', 'for', 'near', 'in', 'top', 'best', 'local', 'companies']);
  const tokens = `${query} ${industry}`
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w));
  return Array.from(new Set(tokens));
}

async function runStreamingLeadPipeline(params: {
  query: string;
  industry: string;
  location: string;
  limit: number;
  source: 'auto' | 'nominatim_osm' | 'github_orgs' | 'gemini_search' | 'overpass_bulk';
  fastMode: boolean;
  excludeEmails?: string[];
  routing?: Partial<AiRoutingConfig>;
  isCancelled?: () => boolean;
  onStatus?: (sourcesQueried: string[], scanned: number) => void;
  onBatchLeads?: (leads: DiscoveredLead[]) => void;
}): Promise<{
  leads: DiscoveredLead[];
  sourcesQueried: string[];
  companiesScanned: number;
}> {
  const { limit, source: searchMode, fastMode } = params;
  const sourcesQueried = new Set<string>();
  const seenBizKeys = new Set<string>();
  const seenDomains = new Set<string>();
  const seenCompanyNames = new Set<string>();
  const seenEmails = new Set<string>(
    (params.excludeEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean),
  );
  const queue: RawBusinessCandidate[] = [];
  const allLeads: DiscoveredLead[] = [];
  let totalScanned = 0;
  let sourcesDone = false;

  const sourceAbort = new AbortController();
  const isStopped = () => Boolean(params.isCancelled?.()) || allLeads.length >= limit;

  // Event-driven wake mechanism so crawler/verifier workers start the instant ANY source emits leads
  let waiters: Array<() => void> = [];
  const wakeWorkers = () => {
    const pending = waiters;
    waiters = [];
    for (const resolve of pending) resolve();
  };
  const waitForWork = () =>
    new Promise<void>((resolve) => {
      waiters.push(resolve);
    });

  const emitStatus = (sourceName?: string) => {
    if (sourceName) sourcesQueried.add(sourceName);
    params.onStatus?.(Array.from(sourcesQueried), totalScanned);
  };

  const enqueueBusinesses = (items: RawBusinessCandidate[], sourceName?: string) => {
    if (isStopped()) return;
    let added = 0;
    for (const biz of items) {
      const normSite = biz.website
        ? biz.website.startsWith('http://') || biz.website.startsWith('https://')
          ? biz.website
          : `https://${biz.website}`
        : '';
      const directLower = (biz.directEmail || '').trim().toLowerCase();
      if (directLower && !normSite && seenEmails.has(directLower)) continue;

      const key = `${directLower}|${normSite.toLowerCase()}|${biz.company.toLowerCase()}`;
      if (seenBizKeys.has(key)) continue;
      seenBizKeys.add(key);
      totalScanned++;

      if (biz.company) seenCompanyNames.add(biz.company.trim());
      if (normSite) {
        try {
          seenDomains.add(new URL(normSite).hostname.toLowerCase().replace(/^www\./, ''));
        } catch {
          // ignore invalid site URL
        }
      }

      const normalized: RawBusinessCandidate = {
        ...biz,
        website: normSite,
        directEmail: directLower || undefined,
      };
      if (normalized.directEmail) {
        queue.unshift(normalized);
      } else {
        queue.push(normalized);
      }
      added++;
    }
    if (sourceName) sourcesQueried.add(sourceName);
    if (added > 0 || sourceName) {
      emitStatus();
      wakeWorkers();
    }
  };

  const baseLocation = (params.location || '').trim();
  const baseCity = extractCityToken(baseLocation);
  const cleanQuery = (params.query || '').trim();
  const cleanIndustry = (params.industry || '').trim();

  const combinedSignal = (ms: number) =>
    AbortSignal.any([sourceAbort.signal, AbortSignal.timeout(ms)]);

  // Round-aware Producer 1: OpenStreetMap Overpass API
  const runOverpass = async (roundQuery: string, roundIndustry: string, roundLocation: string, roundIdx: number) => {
    const shouldRun =
      searchMode === 'overpass_bulk' ||
      ((searchMode === 'auto' || searchMode === 'nominatim_osm') && Boolean(roundLocation.trim()));
    if (!shouldRun || isStopped()) return;
    try {
      const geoTarget = roundLocation.trim() || roundQuery;
      if (!geoTarget) return;
      const geoRes = await fetch(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(geoTarget)}&format=jsonv2&limit=1`,
        {
          headers: { 'User-Agent': 'DMailOutreach/1.0 (https://dmail.local)', Accept: 'application/json' },
          signal: combinedSignal(4500),
        },
      );
      if (!geoRes.ok || isStopped()) return;
      const geoJson = (await geoRes.json()) as Array<{ boundingbox?: [string, string, string, string] }>;
      const bb = geoJson?.[0]?.boundingbox;
      if (!bb || bb.length !== 4) return;

      emitStatus('OpenStreetMap Overpass');
      const [south, north, west, east] = bb.map(Number);
      const bboxScale = 1 + roundIdx * 0.75;
      const maxSpan = (limit <= 30 ? 0.55 : 2.0) * bboxScale;
      const latSpan = Math.min(maxSpan, Math.max(0.08, (north - south) * bboxScale));
      const lonSpan = Math.min(maxSpan, Math.max(0.08, (east - west) * bboxScale));
      const midLat = (south + north) / 2;
      const midLon = (west + east) / 2;
      const s = (midLat - latSpan / 2).toFixed(4);
      const n = (midLat + latSpan / 2).toFixed(4);
      const w = (midLon - lonSpan / 2).toFixed(4);
      const e = (midLon + lonSpan / 2).toFixed(4);

      const roundKws = extractSearchKeywords(roundQuery, roundIndustry);
      const maxOverpass = limit <= 30 ? 120 : Math.min(2500, Math.max(300, limit * 4));
      const safePattern = roundKws
        .slice(0, 6)
        .map((kw) => kw.replace(/[^a-z0-9-]/gi, ''))
        .filter((kw) => kw.length >= 3)
        .join('|');
      const kwFilter =
        roundIdx >= 2 || !safePattern
          ? ''
          : `[~"^(name|office|shop|amenity|craft|description)$"~"${safePattern}",i]`;

      const ql = `[out:json][timeout:14];(
        nwr["email"]${kwFilter}(${s},${w},${n},${e});
        nwr["contact:email"]${kwFilter}(${s},${w},${n},${e});
        nwr["website"]${kwFilter}(${s},${w},${n},${e});
        nwr["contact:website"]${kwFilter}(${s},${w},${n},${e});
      );out tags ${maxOverpass};`;

      const overpassMirrors = [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter',
      ];

      for (const mirror of overpassMirrors) {
        if (isStopped()) break;
        try {
          const ovRes = await fetch(mirror, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'User-Agent': 'DMailOutreach/1.0 (https://dmail.local)',
            },
            body: `data=${encodeURIComponent(ql)}`,
            signal: combinedSignal(limit <= 30 ? 8000 : 15000),
          });
          if (!ovRes.ok) continue;
          const rawText = await ovRes.text();
          if (!rawText.trim().startsWith('{')) continue;
          const ovData = JSON.parse(rawText) as {
            elements?: Array<{ tags?: Record<string, string> }>;
          };
          const batch: RawBusinessCandidate[] = [];
          for (const el of ovData.elements ?? []) {
            const tags = el.tags ?? {};
            const directEmail = tags.email || tags['contact:email'] || '';
            const website = tags.website || tags['contact:website'] || tags.url || '';
            if (!directEmail && !website) continue;
            batch.push({
              company: tags.name || tags['name:en'] || tags.operator || 'Local Business',
              website,
              directEmail: directEmail || undefined,
              location:
                [tags['addr:city'], tags['addr:state'], tags['addr:country']].filter(Boolean).join(', ') ||
                roundLocation ||
                baseLocation,
              industry: roundIndustry || tags.office || tags.shop || tags.amenity || tags.craft || 'Commercial',
              source: 'Free API: OpenStreetMap Overpass',
              note:
                tags.description ||
                `${tags.office || tags.shop || tags.craft || tags.amenity || 'Business'} in ${roundLocation || baseLocation || 'target region'}`,
              extra: {
                ...(tags.phone || tags['contact:phone'] ? { phone: tags.phone || tags['contact:phone'] } : {}),
              },
            });
          }
          if (batch.length > 0) {
            enqueueBusinesses(batch, 'OpenStreetMap Overpass');
            break;
          }
        } catch {
          // Try next mirror
        }
      }
    } catch {
      // Ignore Overpass error/abort
    }
  };

  // Round-aware Producer 2: OpenStreetMap Nominatim
  const runNominatim = async (roundQuery: string, roundIndustry: string, roundLocation: string) => {
    if (!(searchMode === 'auto' || searchMode === 'nominatim_osm') || isStopped()) return;
    try {
      emitStatus('OpenStreetMap Nominatim');
      const roundCity = extractCityToken(roundLocation);
      const roundKws = extractSearchKeywords(roundQuery, roundIndustry);
      const queryCandidates: string[] = [];
      const addNomQuery = (q: string) => {
        const trimmed = q.replace(/\s+/g, ' ').trim();
        if (trimmed && !queryCandidates.includes(trimmed)) {
          queryCandidates.push(trimmed);
        }
      };

      if (roundQuery && roundCity) addNomQuery(`${roundQuery} ${roundCity}`);
      if (roundIndustry && roundCity && roundIndustry.toLowerCase() !== roundQuery.toLowerCase()) {
        addNomQuery(`${roundIndustry} ${roundCity}`);
      }
      for (const kw of roundKws.slice(0, 3)) {
        if (roundCity) addNomQuery(`${kw} ${roundCity}`);
      }
      if (!roundCity && roundQuery) addNomQuery(roundQuery);
      if (roundCity && queryCandidates.length < 4) {
        const isTech = /saas|software|tech|ai|dev|cloud|data|agency|b2b/i.test(`${roundQuery} ${roundIndustry}`);
        const fallbackMods = isTech
          ? ['agency', 'consulting', 'software', 'company']
          : ['services', 'company', 'office', 'studio'];
        for (const mod of fallbackMods) {
          if (queryCandidates.length >= 4) break;
          addNomQuery(`${mod} ${roundCity}`);
        }
      }

      await Promise.allSettled(
        queryCandidates.slice(0, 4).map(async (q) => {
          if (isStopped()) return;
          const osmUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=jsonv2&extratags=1&addressdetails=1&limit=40`;
          const res = await fetch(osmUrl, {
            headers: { 'User-Agent': 'DMailOutreach/1.0 (https://dmail.local)', Accept: 'application/json' },
            signal: combinedSignal(5000),
          });
          if (!res.ok) return;
          const items = (await res.json()) as Array<{
            name?: string;
            display_name?: string;
            extratags?: Record<string, string>;
            address?: Record<string, string>;
            type?: string;
          }>;
          const batch: RawBusinessCandidate[] = [];
          for (const item of items) {
            const tags = item.extratags ?? {};
            const website = tags.website || tags['contact:website'] || tags.url || '';
            const directEmail = tags.email || tags['contact:email'] || '';
            if (!website && !directEmail) continue;
            batch.push({
              company: item.name || item.display_name?.split(',')[0] || 'Business',
              website,
              directEmail: directEmail || undefined,
              location:
                [item.address?.city || item.address?.town, item.address?.state, item.address?.country]
                  .filter(Boolean)
                  .join(', ') || roundLocation || baseLocation,
              industry: roundIndustry || tags.office || item.type || 'Business',
              source: 'Free API: OpenStreetMap Nominatim',
              note: tags.description || `${item.type || 'Company'} in ${roundLocation || baseLocation || 'target region'}`,
              extra: {
                ...(tags.phone || tags['contact:phone'] ? { phone: tags.phone || tags['contact:phone'] } : {}),
                ...(tags.wikidata ? { wikidata: tags.wikidata } : {}),
              },
            });
          }
          enqueueBusinesses(batch, 'OpenStreetMap Nominatim');
        }),
      );
    } catch {
      // Ignore abort/network errors
    }
  };

  // Round-aware Producer 3: GitHub Public Organizations (with page offset across rounds)
  const seenGhLogins = new Set<string>();
  const runGitHubOrgs = async (roundQuery: string, roundIndustry: string, roundLocation: string, roundIdx: number) => {
    if (!(searchMode === 'auto' || searchMode === 'github_orgs') || isStopped()) return;
    try {
      emitStatus('GitHub Public Orgs');
      const roundCity = extractCityToken(roundLocation);
      const roundKws = extractSearchKeywords(roundQuery, roundIndustry);
      const ghQueries: string[] = [];
      const addGh = (q: string) => {
        const t = q.replace(/\s+/g, ' ').trim();
        if (t && !ghQueries.includes(t)) ghQueries.push(t);
      };

      const primaryTopic = roundQuery || roundIndustry || 'software';
      const firstKw = roundKws[0] || primaryTopic;

      if (roundCity) {
        addGh(`${primaryTopic} location:"${roundCity}" type:org`);
        if (firstKw.toLowerCase() !== primaryTopic.toLowerCase()) {
          addGh(`${firstKw} location:"${roundCity}" type:org`);
        }
        addGh(`${firstKw} ${roundCity} type:org`);
      }
      addGh(`${primaryTopic} type:org`);
      if (roundIndustry && roundIndustry.toLowerCase() !== primaryTopic.toLowerCase()) {
        addGh(`${roundIndustry} type:org`);
      }

      const pagesPerRound = limit > 100 ? 3 : limit > 25 ? 2 : 1;
      const startPage = 1 + roundIdx * pagesPerRound;
      const perPage = limit > 25 ? 40 : Math.min(Math.max(limit, 15), 30);
      let rateLimited = false;

      for (const ghQ of ghQueries.slice(0, 3)) {
        if (rateLimited || isStopped()) break;
        for (let page = startPage; page < startPage + pagesPerRound; page++) {
          if (rateLimited || isStopped()) break;
          const ghRes = await fetch(
            `https://api.github.com/search/users?q=${encodeURIComponent(ghQ)}&per_page=${perPage}&page=${page}`,
            {
              headers: { 'User-Agent': 'DMailOutreach/1.0', Accept: 'application/vnd.github+json' },
              signal: combinedSignal(4500),
            },
          );
          if (ghRes.status === 403 || ghRes.status === 429) {
            rateLimited = true;
            break;
          }
          if (!ghRes.ok) break;
          const ghData = (await ghRes.json()) as { items?: Array<{ login: string }> };
          const orgLogins = (ghData.items ?? [])
            .map((i) => i.login)
            .filter((login) => {
              if (seenGhLogins.has(login)) return false;
              seenGhLogins.add(login);
              return true;
            });
          if (orgLogins.length === 0) break;

          const detailBudget = limit <= 25 ? orgLogins.slice(0, 20) : orgLogins;
          for (let i = 0; i < detailBudget.length; i += 10) {
            if (rateLimited || isStopped()) break;
            const chunk = detailBudget.slice(i, i + 10);
            const orgDetails = await Promise.all(
              chunk.map(async (login) => {
                try {
                  const r = await fetch(`https://api.github.com/orgs/${encodeURIComponent(login)}`, {
                    headers: { 'User-Agent': 'DMailOutreach/1.0', Accept: 'application/vnd.github+json' },
                    signal: combinedSignal(3200),
                  });
                  if (r.status === 403 || r.status === 429) {
                    rateLimited = true;
                    return null;
                  }
                  return r.ok ? r.json() : null;
                } catch {
                  return null;
                }
              }),
            );
            const batch: RawBusinessCandidate[] = [];
            for (const org of orgDetails) {
              if (!org || (!org.email && !org.blog)) continue;
              const rawBlog = String(org.blog || '').trim();
              batch.push({
                company: org.name || org.login,
                website: rawBlog,
                directEmail: org.email || undefined,
                location: org.location || roundLocation || baseLocation || 'Remote',
                industry: roundIndustry || 'Software & Tech',
                source: 'Free API: GitHub Organizations',
                note: org.description || `${org.public_repos ?? 0} public repositories`,
                extra: {
                  github: org.html_url || '',
                  public_repos: String(org.public_repos ?? 0),
                },
              });
            }
            enqueueBusinesses(batch, 'GitHub Public Orgs');
          }
        }
      }
    } catch {
      // Ignore
    }
  };

  // Round-aware Producer 4: Wikidata SPARQL Public Organizations
  const runWikidata = async (roundQuery: string, roundIndustry: string, roundIdx: number) => {
    if (!(searchMode === 'auto' || searchMode === 'overpass_bulk') || isStopped()) return;
    try {
      emitStatus('Wikidata Business Graph');
      const roundKws = extractSearchKeywords(roundQuery, roundIndustry);
      const kwRaw = roundKws[roundIdx % Math.max(1, roundKws.length)] || roundQuery || roundIndustry || 'software';
      const kw = kwRaw.replace(/["\\]/g, '').slice(0, 40);
      if (kw.length < 3) return;
      const offset = roundIdx * 100;
      const sparql = `
        SELECT DISTINCT ?itemLabel ?website WHERE {
          ?item wdt:P31/wdt:P279* wd:Q4830453 .
          ?item wdt:P856 ?website .
          ?item rdfs:label ?itemLabel .
          FILTER(LANG(?itemLabel) = "en")
          FILTER(CONTAINS(LCASE(?itemLabel), "${kw.toLowerCase()}"))
        } LIMIT ${limit > 25 ? 200 : 50} OFFSET ${offset}
      `;
      const wdRes = await fetch(
        `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(sparql)}`,
        {
          headers: { 'User-Agent': 'DMailOutreach/1.0 (https://dmail.local)', Accept: 'application/sparql-results+json' },
          signal: combinedSignal(6500),
        },
      );
      if (!wdRes.ok) return;
      const wdData = (await wdRes.json()) as {
        results?: { bindings?: Array<{ itemLabel?: { value: string }; website?: { value: string } }> };
      };
      const batch: RawBusinessCandidate[] = [];
      for (const row of wdData.results?.bindings ?? []) {
        const company = row.itemLabel?.value;
        const website = row.website?.value;
        if (!company || !website) continue;
        batch.push({
          company,
          website,
          location: baseLocation || 'Global',
          industry: roundIndustry || 'Enterprise / Business',
          source: 'Free API: Wikidata SPARQL',
          note: `${company} official web profile`,
        });
      }
      enqueueBusinesses(batch, 'Wikidata Business Graph');
    } catch {
      // Ignore
    }
  };

  // Round-aware Producer 5: Hacker News Algolia Show HN / Launches (with page pagination)
  const runHackerNewsStartups = async (roundQuery: string, roundIndustry: string, roundIdx: number) => {
    if (searchMode !== 'auto' || isStopped()) return;
    const combinedText = `${roundQuery} ${roundIndustry}`.toLowerCase();
    const looksTech = /saas|software|tech|ai|dev|cloud|data|api|app|startup|platform|tool|b2b|crm|analytics|agency/.test(
      combinedText,
    );
    if (!looksTech) return;
    try {
      emitStatus('Open Startup Directory');
      const roundKws = extractSearchKeywords(roundQuery, roundIndustry);
      const searchTopic = roundKws.slice(0, 3).join(' ') || roundQuery || roundIndustry;
      const hnRes = await fetch(
        `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(searchTopic)}&tags=show_hn&page=${roundIdx}&hitsPerPage=${limit > 25 ? 80 : 30}`,
        { signal: combinedSignal(3500) },
      );
      if (!hnRes.ok) return;
      const hnJson = (await hnRes.json()) as {
        hits?: Array<{ title?: string; url?: string; story_text?: string }>;
      };
      const batch: RawBusinessCandidate[] = [];
      for (const hit of hnJson.hits ?? []) {
        if (!hit.url || isDirectoryHost(hit.url)) continue;
        try {
          const u = new URL(hit.url);
          const rawTitle = (hit.title || '').replace(/^Show HN:\s*/i, '');
          const cleanName = rawTitle.split(/[:–—-]/)[0]?.trim() || u.hostname.replace(/^www\./, '');
          batch.push({
            company: cleanName.slice(0, 60),
            website: u.origin,
            location: baseLocation || 'Global',
            industry: roundIndustry || 'Software & SaaS',
            source: 'Free API: Show HN Startups',
            note: rawTitle.slice(0, 140) || `${cleanName} product launch`,
          });
        } catch {
          // ignore malformed URL
        }
      }
      enqueueBusinesses(batch, 'Open Startup Directory');
    } catch {
      // Ignore
    }
  };

  // Round-aware Producer 6: AI Web / Search Grounded Discovery (with excludeDomains/company history across rounds)
  const runAiDiscovery = async (roundQuery: string, roundIndustry: string, roundLocation: string, roundIdx: number) => {
    const hasGeminiKey = hasEffectiveGeminiKey();
    const hasAnyAiKey = hasAnyConfiguredAiKey(params.routing);
    if (!hasAnyAiKey || isStopped()) return;
    if (searchMode !== 'gemini_search' && searchMode !== 'auto') return;

    try {
      const srcLabel = hasGeminiKey ? 'Web Grounded Discovery' : 'AI Lead Discovery';
      emitStatus(srcLabel);
      const remaining = Math.max(10, limit - allLeads.length);
      const neededCount = Math.min(Math.max(remaining * 2, 20), 50);
      const excludeList = Array.from(seenDomains).slice(-45);
      const aiRes = await runWithAiFailover({
        systemInstruction:
          'Find real, verifiable companies matching the user criteria. Output ONLY a JSON array of objects with fields: company, website, industry, location, note. Only include real businesses with real official websites (no directories like Yelp/LinkedIn/Clutch).',
        prompt: [
          `Research Round ${roundIdx + 1}: Find ${neededCount} NEW real companies matching:`,
          `Query: ${roundQuery || roundIndustry}`,
          roundIndustry ? `Industry: ${roundIndustry}` : '',
          `Location: ${roundLocation || baseLocation || 'Any'}`,
          excludeList.length > 0
            ? `Exclude already found domains (return completely different companies): ${excludeList.join(', ')}`
            : '',
          'Return JSON array only.',
        ]
          .filter(Boolean)
          .join('\n'),
        expectJson: !hasGeminiKey,
        useSearchGrounding: hasGeminiKey,
        routing: params.routing,
      });
      if (isStopped()) return;

      const batch: RawBusinessCandidate[] = [];
      const addAiParsedRows = (text: string) => {
        let added = 0;
        try {
          const parsed = parseAiJson(text);
          const rows = Array.isArray(parsed)
            ? parsed
            : Array.isArray(parsed?.companies)
              ? parsed.companies
              : Array.isArray(parsed?.leads)
                ? parsed.leads
                : Array.isArray(parsed?.results)
                  ? parsed.results
                  : [];
          for (const row of rows) {
            if (row?.company && row?.website) {
              const rawSite = String(row.website).trim();
              if (!rawSite || isDirectoryHost(rawSite.startsWith('http') ? rawSite : `https://${rawSite}`)) continue;
              batch.push({
                company: String(row.company),
                website: rawSite,
                location: String(row.location || roundLocation || baseLocation || 'Unspecified'),
                industry: String(row.industry || roundIndustry || 'B2B'),
                source: 'AI Web Discovery',
                note: String(row.note || ''),
              });
              added++;
            }
          }
        } catch {
          // Markdown / prose fallback below
        }

        if (added === 0) {
          const mdLinks = text.matchAll(/\[([^\]]{2,80})\]\((https?:\/\/[^)\s]+)\)/g);
          for (const m of mdLinks) {
            const title = m[1].trim();
            const href = m[2].trim();
            if (!href || isDirectoryHost(href)) continue;
            try {
              const origin = new URL(href).origin;
              batch.push({
                company: title,
                website: origin,
                location: roundLocation || baseLocation || 'Unspecified',
                industry: roundIndustry || 'Business',
                source: 'AI Web Discovery',
                note: `${title} discovered via web search`,
              });
              added++;
            } catch {
              // ignore malformed URL
            }
          }
        }
        return added;
      };

      let aiAdded = addAiParsedRows(aiRes.text);

      if (aiRes.groundingUrls?.length) {
        for (const g of aiRes.groundingUrls) {
          if (!g.uri || isDirectoryHost(g.uri)) continue;
          try {
            const u = new URL(g.uri);
            const cleanTitle = (g.title || u.hostname.replace(/^www\./, '')).split('|')[0].split(' - ')[0].trim();
            batch.push({
              company: cleanTitle || u.hostname,
              website: u.origin,
              location: roundLocation || baseLocation || 'Unspecified',
              industry: roundIndustry || 'Business',
              source: 'AI Web Discovery',
              note: `${cleanTitle || u.hostname} via live web grounding`,
            });
            aiAdded++;
          } catch {
            // ignore
          }
        }
      }

      if (aiAdded === 0 && !isStopped()) {
        try {
          const structRes = await runWithAiFailover({
            systemInstruction:
              'List real, established companies matching the user criteria. Return ONLY a JSON array of objects: [{ "company": string, "website": string, "industry": string, "location": string, "note": string }]. Use real company domains only.',
            prompt: `List ${Math.min(neededCount, 30)} real companies matching:\nQuery: ${roundQuery || roundIndustry}\nIndustry: ${roundIndustry}\nLocation: ${roundLocation || baseLocation || 'Any'}\n${excludeList.length > 0 ? `Exclude domains: ${excludeList.join(', ')}\n` : ''}Return JSON array only.`,
            expectJson: true,
            useSearchGrounding: false,
            routing: params.routing,
          });
          addAiParsedRows(structRes.text);
        } catch {
          // ignore secondary fallback error
        }
      }

      enqueueBusinesses(batch, srcLabel);
    } catch {
      // Ignore AI failure
    }
  };

  // Concurrent Crawler + Verifier Worker Pool draining continuously across all rounds
  let queueCursor = 0;
  const maxPoolScan = Math.max(limit * 8, 4000);
  const CONCURRENCY = fastMode ? 28 : 14;

  const worker = async () => {
    while (!isStopped()) {
      let biz: RawBusinessCandidate | undefined;
      while (queueCursor < queue.length && queueCursor < maxPoolScan && !isStopped()) {
        biz = queue[queueCursor++];
        if (biz) break;
      }
      if (!biz) {
        if (sourcesDone || queueCursor >= maxPoolScan) break;
        await waitForWork();
        continue;
      }

      const candidateEmails: string[] = [];
      if (biz.directEmail && EMAIL_REGEX.test(biz.directEmail)) {
        candidateEmails.push(biz.directEmail);
      }
      if (candidateEmails.length === 0 && biz.website) {
        const crawled = await crawlPublicWebsiteEmails(biz.website, fastMode);
        candidateEmails.push(...crawled.slice(0, 2));
      }

      const newlyVerified: DiscoveredLead[] = [];
      for (const email of candidateEmails) {
        if (isStopped()) break;
        if (seenEmails.has(email)) continue;
        seenEmails.add(email);

        const validation = await validateEmailReal(email, fastMode);
        if (!validation.validSyntax || validation.status === 'disposable') continue;

        const local = email.split('@')[0] || '';
        const guessedFirst = local.includes('.')
          ? local.split('.')[0].charAt(0).toUpperCase() + local.split('.')[0].slice(1)
          : biz.company.split(' ')[0] || 'Team';

        const lead: DiscoveredLead = {
          email,
          first_name: guessedFirst,
          last_name: '',
          company: biz.company,
          website: biz.website,
          custom_1: biz.note.slice(0, 140),
          lead_source: biz.source,
          industry: biz.industry,
          location: biz.location,
          enriched_data: {
            mx_provider: validation.mxProvider,
            spf_active: String(validation.hasSpf),
            validation_score: String(validation.score),
            validation_status: validation.status,
            ...(biz.extra ?? {}),
          },
          validation,
        };
        allLeads.push(lead);
        newlyVerified.push(lead);
      }

      if (newlyVerified.length > 0) {
        params.onBatchLeads?.(newlyVerified);
        if (allLeads.length >= limit) {
          sourceAbort.abort();
          wakeWorkers();
        }
      }
    }
  };

  // Multi-round orchestrator: expands query variations & regional scope until requested lead count is hit
  const maxRounds = limit > 100 ? 6 : limit > 25 ? 4 : 3;

  const generateExpandedVariants = async (): Promise<
    Array<{ query: string; industry: string; location: string }>
  > => {
    const locationParts = baseLocation.split(',').map((p) => p.trim()).filter(Boolean);
    const broaderLoc =
      locationParts.length > 1 ? locationParts.slice(1).join(', ') : baseLocation;

    const variants: Array<{ query: string; industry: string; location: string }> = [
      { query: cleanQuery, industry: cleanIndustry, location: baseLocation },
    ];

    if (hasAnyConfiguredAiKey(params.routing)) {
      try {
        const expRes = await runWithAiFailover({
          systemInstruction:
            'Generate 4 distinct B2B search variations (related niches, adjacent job titles/verticals, or nearby/broader metros) to discover more real companies without repeating earlier hits. Return JSON array only: [{ "query": string, "industry": string, "location": string }].',
          prompt: `Original Query: ${cleanQuery || cleanIndustry}\nIndustry: ${cleanIndustry}\nLocation: ${baseLocation || 'Any'}\nTarget Lead Count: ${limit}`,
          expectJson: true,
          routing: params.routing,
        });
        const parsed = parseAiJson(expRes.text);
        const rows = Array.isArray(parsed)
          ? parsed
          : Array.isArray(parsed?.variants)
            ? parsed.variants
            : [];
        for (const r of rows) {
          if (r && (r.query || r.industry)) {
            variants.push({
              query: String(r.query || cleanQuery || cleanIndustry).trim(),
              industry: String(r.industry || cleanIndustry).trim(),
              location: String(r.location || baseLocation).trim(),
            });
          }
        }
      } catch {
        // Use deterministic expansion below
      }
    }

    const baseTopic = cleanQuery || cleanIndustry || 'B2B services';
    const deterministicModifiers = [
      { query: `${baseTopic} agency`, industry: cleanIndustry || 'Services', location: baseLocation },
      { query: `${baseTopic} consulting`, industry: cleanIndustry || 'Consulting', location: broaderLoc || baseLocation },
      { query: `${baseTopic} solutions`, industry: cleanIndustry || 'B2B', location: baseCity || baseLocation },
      { query: `${cleanIndustry || baseTopic} company`, industry: cleanIndustry, location: '' },
      { query: baseTopic, industry: cleanIndustry, location: '' },
    ];
    for (const d of deterministicModifiers) {
      if (variants.length >= maxRounds) break;
      variants.push(d);
    }

    return variants.slice(0, maxRounds);
  };

  const workersPromise = Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  const producersPromise = (async () => {
    try {
      const variants = await generateExpandedVariants();
      let stagnantRounds = 0;

      for (let roundIdx = 0; roundIdx < variants.length && !isStopped(); roundIdx++) {
        const scannedBefore = totalScanned;
        const v = variants[roundIdx];

        await Promise.allSettled([
          runOverpass(v.query, v.industry, v.location, roundIdx),
          runNominatim(v.query, v.industry, v.location),
          runGitHubOrgs(v.query, v.industry, v.location, roundIdx),
          runWikidata(v.query, v.industry, roundIdx),
          runHackerNewsStartups(v.query, v.industry, roundIdx),
          runAiDiscovery(v.query, v.industry, v.location, roundIdx),
        ]);

        // Give workers a brief moment to verify newly queued companies from this round before checking target count
        let waitLoops = 0;
        while (!isStopped() && queueCursor < queue.length && waitLoops < 40) {
          await new Promise((r) => setTimeout(r, 250));
          waitLoops++;
        }

        if (isStopped()) break;
        if (totalScanned === scannedBefore) {
          stagnantRounds++;
          if (stagnantRounds >= 2) break;
        } else {
          stagnantRounds = 0;
        }
      }
    } finally {
      sourcesDone = true;
      wakeWorkers();
    }
  })();

  await Promise.all([producersPromise, workersPromise]);

  return {
    leads: allLeads.slice(0, limit),
    sourcesQueried: Array.from(sourcesQueried),
    companiesScanned: totalScanned,
  };
}

export async function generateOffersForLeads(params: {
  leads: Array<{
    email: string;
    first_name?: string;
    company: string;
    website?: string;
    industry?: string;
    location?: string;
    custom_1?: string;
  }>;
  offerContext: string;
  memoryContext?: string;
  routing?: Partial<AiRoutingConfig>;
}): Promise<{
  offers: Array<{ email: string; offerSubject: string; offer: string }>;
  providerUsed: string;
  modelUsed: string;
}> {
  const targetLeads = params.leads.slice(0, 30);
  if (targetLeads.length === 0) {
    return { offers: [], providerUsed: 'none', modelUsed: 'none' };
  }

  const playbookContext = getActivePlaybookPromptContext('Gap Selling');
  const res = await runWithAiFailover({
    systemInstruction: [
      'You are an experienced B2B outbound operator writing peer-to-peer offers grounded in real business context. For each lead, write a sharp 1–2 sentence personalized angle anchored to their company, website, industry, and location based on the pitch. Also give a natural 4–7 word subject line idea that sounds like an internal note, not an ad. Return ONLY a JSON array of objects: [{ "email": string, "offerSubject": string, "offer": string }].',
      HUMAN_WRITING_CONSTITUTION,
      params.memoryContext || '',
      playbookContext,
    ]
      .filter(Boolean)
      .join('\n\n'),
    prompt: [
      `User Service / Product Pitch:\n${params.offerContext.slice(0, 1200)}`,
      '',
      'Leads:',
      JSON.stringify(
        targetLeads.map((l) => ({
          email: l.email,
          first_name: l.first_name || '',
          company: l.company,
          website: l.website || '',
          industry: l.industry || '',
          location: l.location || '',
          note: l.custom_1 || '',
        })),
      ),
    ].join('\n'),
    expectJson: true,
    routing: params.routing,
  });

  const parsed = parseAiJson(res.text);
  const rows: Array<Record<string, unknown>> = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.offers)
      ? parsed.offers
      : Array.isArray(parsed?.results)
        ? parsed.results
        : [];

  const offers = rows
    .filter((r) => typeof r?.email === 'string' && (typeof r?.offer === 'string' || typeof r?.offerSubject === 'string'))
    .map((r) => ({
      email: String(r.email).trim().toLowerCase(),
      offerSubject: polishHumanEmailCopy(String(r.offerSubject || '').trim()),
      offer: polishHumanEmailCopy(String(r.offer || '').trim()),
    }));

  return {
    offers,
    providerUsed: res.providerUsed,
    modelUsed: res.modelUsed,
  };
}

export async function discoverFreeLeads(params: {
  query: string;
  industry: string;
  location: string;
  limit?: number;
  source?: 'auto' | 'nominatim_osm' | 'github_orgs' | 'gemini_search' | 'overpass_bulk';
  excludeEmails?: string[];
  routing?: Partial<AiRoutingConfig>;
}): Promise<{
  leads: DiscoveredLead[];
  sourcesQueried: string[];
  companiesScanned: number;
}> {
  const limit = Math.min(Math.max(Number(params.limit) || 10, 1), 200);
  return runStreamingLeadPipeline({
    query: params.query,
    industry: params.industry,
    location: params.location,
    limit,
    source: params.source || 'auto',
    fastMode: limit > 25,
    excludeEmails: params.excludeEmails,
    routing: params.routing,
  });
}

// High-Volume Background Discovery Job Registry (supports 1,000+ leads per search cleanly)
export interface LeadDiscoveryJob {
  id: string;
  status: 'running' | 'completed' | 'cancelled' | 'failed';
  targetLimit: number;
  companiesScanned: number;
  sourcesQueried: string[];
  leads: DiscoveredLead[];
  error?: string;
  startedAt: string;
  finishedAt?: string;
  cancelled: boolean;
}

const discoveryJobs = new Map<string, LeadDiscoveryJob>();

export function startLeadDiscoveryJob(params: {
  query: string;
  industry: string;
  location: string;
  limit: number;
  source?: 'auto' | 'nominatim_osm' | 'github_orgs' | 'gemini_search' | 'overpass_bulk';
  excludeEmails?: string[];
  generateOffers?: boolean;
  offerContext?: string;
  routing?: Partial<AiRoutingConfig>;
}): LeadDiscoveryJob {
  // Prune old completed jobs to prevent unbounded memory growth
  if (discoveryJobs.size > 25) {
    for (const [id, j] of discoveryJobs.entries()) {
      if (j.status !== 'running') discoveryJobs.delete(id);
    }
  }

  const targetLimit = Math.min(2000, Math.max(1, Number(params.limit) || 1000));
  const job: LeadDiscoveryJob = {
    id: `ljob_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    status: 'running',
    targetLimit,
    companiesScanned: 0,
    sourcesQueried: [],
    leads: [],
    startedAt: new Date().toISOString(),
    cancelled: false,
  };
  discoveryJobs.set(job.id, job);

  void (async () => {
    try {
      const pendingOfferBuffer: DiscoveredLead[] = [];

      const res = await runStreamingLeadPipeline({
        query: params.query,
        industry: params.industry,
        location: params.location,
        limit: targetLimit,
        source: params.source || 'auto',
        fastMode: targetLimit > 25,
        excludeEmails: params.excludeEmails,
        routing: params.routing,
        isCancelled: () => job.cancelled,
        onStatus: (srcs, scanned) => {
          job.sourcesQueried = srcs;
          job.companiesScanned = scanned;
        },
        onBatchLeads: (batch) => {
          for (const l of batch) {
            job.leads.push(l);
            if (params.generateOffers && params.offerContext?.trim()) {
              pendingOfferBuffer.push(l);
            }
          }
        },
      });

      job.sourcesQueried = res.sourcesQueried;
      job.companiesScanned = res.companiesScanned;

      if (job.cancelled) {
        job.status = 'cancelled';
        job.finishedAt = new Date().toISOString();
        return;
      }

      // Optionally enrich up to first 90 discovered leads in batches of 15 with personalized AI offers
      if (params.generateOffers && params.offerContext?.trim() && !job.cancelled) {
        const toEnrich = pendingOfferBuffer.slice(0, 90);
        for (let i = 0; i < toEnrich.length; i += 15) {
          if (job.cancelled) break;
          const chunk = toEnrich.slice(i, i + 15);
          try {
            const res = await generateOffersForLeads({
              leads: chunk,
              offerContext: params.offerContext,
              routing: params.routing,
            });
            const map = new Map(res.offers.map((o) => [o.email, o]));
            for (const item of chunk) {
              const found = map.get(item.email.toLowerCase());
              if (found) {
                item.offer = found.offer;
                item.offerSubject = found.offerSubject;
                item.enriched_data.tailored_offer = found.offer;
              }
            }
          } catch {
            // Continue gracefully if AI quota hits mid-enrichment
          }
        }
      }

      job.status = job.cancelled ? 'cancelled' : 'completed';
      job.finishedAt = new Date().toISOString();
    } catch (err: unknown) {
      job.status = 'failed';
      job.error = err instanceof Error ? err.message : 'Lead discovery job failed.';
      job.finishedAt = new Date().toISOString();
    }
  })();

  return job;
}

export function getLeadDiscoveryJobSnapshot(jobId: string, since = 0) {
  const job = discoveryJobs.get(jobId);
  if (!job) return null;
  const safeSince = Math.max(0, Number(since) || 0);
  return {
    id: job.id,
    status: job.status,
    targetLimit: job.targetLimit,
    companiesScanned: job.companiesScanned,
    sourcesQueried: job.sourcesQueried,
    totalFound: job.leads.length,
    newLeads: job.leads.slice(safeSince),
    nextCursor: job.leads.length,
    error: job.error,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  };
}

export function cancelLeadDiscoveryJob(jobId: string): boolean {
  const job = discoveryJobs.get(jobId);
  if (!job) return false;
  job.cancelled = true;
  if (job.status === 'running') {
    job.status = 'cancelled';
    job.finishedAt = new Date().toISOString();
  }
  return true;
}

const TECH_SIGNATURES: Array<{ name: string; pattern: RegExp }> = [
  { name: 'Shopify', pattern: /cdn\.shopify\.com|shopify\.theme/i },
  { name: 'WordPress', pattern: /wp-content|wp-includes/i },
  { name: 'Webflow', pattern: /webflow\.com|w-mod-js/i },
  { name: 'Next.js / React', pattern: /__NEXT_DATA__|_next\/static|data-reactroot/i },
  { name: 'HubSpot', pattern: /js\.hs-scripts\.com|hbspt\.forms/i },
  { name: 'Stripe', pattern: /js\.stripe\.com/i },
  { name: 'Klaviyo', pattern: /static\.klaviyo\.com/i },
  { name: 'Intercom', pattern: /widget\.intercom\.io/i },
  { name: 'Google Analytics', pattern: /googletagmanager\.com|gtag\(/i },
  { name: 'Calendly', pattern: /assets\.calendly\.com|calendly\.com/i },
];

export async function enrichLeadWebsites(params: {
  leads: Array<{
    id: string;
    email: string;
    company: string;
    website?: string;
    industry?: string;
    location?: string;
  }>;
  memoryContext?: string;
  routing?: Partial<AiRoutingConfig>;
}): Promise<{
  enrichments: Array<{
    id: string;
    email: string;
    companySummary: string;
    techStack: string;
    painPoints: string;
    decisionMakerHint: string;
    customHook: string;
  }>;
  providerUsed: string;
  modelUsed: string;
}> {
  const targets = params.leads.slice(0, 15);
  if (targets.length === 0) {
    return { enrichments: [], providerUsed: 'none', modelUsed: 'none' };
  }

  const scrapedRows = await Promise.all(
    targets.map(async (lead) => {
      const domainFromEmail = lead.email.includes('@') ? lead.email.split('@')[1] : '';
      const candidateUrl = lead.website?.trim() || (domainFromEmail ? `https://${domainFromEmail}` : '');
      const safeUrl = candidateUrl ? await assertSafePublicWebsite(candidateUrl) : null;

      let pageTitle = '';
      let metaDescription = '';
      let snippet = '';
      const detectedTech = new Set<string>();

      if (safeUrl) {
        for (const pathSuffix of ['', '/about', '/services']) {
          try {
            const target = pathSuffix ? new URL(pathSuffix, safeUrl.origin).toString() : safeUrl.toString();
            const res = await fetch(target, {
              headers: { 'User-Agent': 'Dmail-LeadEnricher/1.0' },
              redirect: 'manual',
              signal: AbortSignal.timeout(4500),
            });
            if (!res.ok) continue;
            const ctype = res.headers.get('content-type') || '';
            if (!ctype.includes('text/html')) continue;
            const html = (await res.text()).slice(0, 180000);

            for (const sig of TECH_SIGNATURES) {
              if (sig.pattern.test(html)) detectedTech.add(sig.name);
            }
            if (!pageTitle) {
              const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
              if (titleMatch?.[1]) pageTitle = titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 140);
            }
            if (!metaDescription) {
              const metaMatch = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
              if (metaMatch?.[1]) metaDescription = metaMatch[1].replace(/\s+/g, ' ').trim().slice(0, 220);
            }
            const cleanText = html
              .replace(/<script[\s\S]*?<\/script>/gi, ' ')
              .replace(/<style[\s\S]*?<\/style>/gi, ' ')
              .replace(/<[^>]+>/g, ' ')
              .replace(/\s+/g, ' ')
              .trim();
            snippet += `${cleanText.slice(0, 500)} `;
            if (snippet.length > 700) break;
          } catch {
            // Skip unreachable subpage
          }
        }
      }

      return {
        id: lead.id,
        email: lead.email,
        company: lead.company,
        website: safeUrl?.origin || lead.website || '',
        industry: lead.industry || '',
        location: lead.location || '',
        pageTitle,
        metaDescription,
        detectedTech: Array.from(detectedTech).join(', '),
        textSnippet: snippet.trim().slice(0, 700),
      };
    }),
  );

  try {
    const aiRes = await runWithAiFailover({
      systemInstruction: [
        'You are a sharp B2B researcher reading crawled website notes. Synthesize concise, factual enrichment fields—and make customHook sound like an observant human opening line, never generic flattery. Return ONLY a JSON array: [{ "id": string, "email": string, "companySummary": string (1 sentence), "techStack": string (comma list or "Unknown"), "painPoints": string (1-2 specific gaps or opportunities inferred from their site), "decisionMakerHint": string (likely buyer role e.g. Founder / VP Marketing), "customHook": string (1 natural opening line for cold outreach) }].',
        HUMAN_WRITING_CONSTITUTION,
        params.memoryContext || '',
      ]
        .filter(Boolean)
        .join('\n\n'),
      prompt: JSON.stringify(scrapedRows),
      expectJson: true,
      routing: params.routing,
    });

    const parsed = parseAiJson(aiRes.text);
    const arr: Array<Record<string, unknown>> = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.enrichments)
        ? parsed.enrichments
        : [];

    const enrichedById = new Map(arr.map((r) => [String(r.id || r.email || ''), r]));
    const enrichments = scrapedRows.map((row) => {
      const ai = enrichedById.get(row.id) || enrichedById.get(row.email) || {};
      return {
        id: row.id,
        email: row.email,
        companySummary: String(
          ai.companySummary || row.metaDescription || row.pageTitle || `${row.company} (${row.industry || 'B2B'})`,
        ).slice(0, 260),
        techStack: String(ai.techStack || row.detectedTech || 'Standard Web Stack').slice(0, 160),
        painPoints: String(
          ai.painPoints ||
            (row.detectedTech
              ? `Optimizing conversion & pipeline automation around ${row.detectedTech}`
              : 'Scaling qualified outbound pipeline & follow-up conversion'),
        ).slice(0, 240),
        decisionMakerHint: String(ai.decisionMakerHint || 'Founder / Head of Growth').slice(0, 100),
        customHook: String(
          ai.customHook ||
            (row.pageTitle
              ? `Noticed ${row.company} (${row.pageTitle.slice(0, 60)}) — quick idea on boosting conversion`
              : `Saw ${row.company}'s work in ${row.industry || 'your space'}`),
        ).slice(0, 220),
      };
    });

    return { enrichments, providerUsed: aiRes.providerUsed, modelUsed: aiRes.modelUsed };
  } catch {
    return {
      enrichments: scrapedRows.map((row) => ({
        id: row.id,
        email: row.email,
        companySummary: (row.metaDescription || row.pageTitle || `${row.company} (${row.industry || 'B2B'})`).slice(
          0,
          260,
        ),
        techStack: row.detectedTech || 'Not detected',
        painPoints: 'Lead follow-up speed & outbound conversion',
        decisionMakerHint: 'Founder / Managing Director',
        customHook: row.pageTitle
          ? `Checked out ${row.company} (${row.pageTitle.slice(0, 60)})`
          : `Reached out regarding ${row.company}`,
      })),
      providerUsed: 'scraper',
      modelUsed: 'html-metadata',
    };
  }
}

