import dns from 'node:dns/promises';
import net from 'node:net';
import { isPrivateOrReservedIp, runWithAiFailover, type AiRoutingConfig } from './aiRouter.ts';
import { HUMAN_WRITING_CONSTITUTION, polishHumanEmailCopy } from './humanVoiceEngine.ts';
import { getActiveSmtpAccountIds, sendViaSmtpAccount } from './smtpService.ts';

export interface DomainDeliverabilityReport {
  domain: string;
  checkedAt: string;
  overallScore: number;
  status: 'healthy' | 'warning' | 'critical';
  mx: {
    valid: boolean;
    provider: string;
    hosts: string[];
  };
  spf: {
    present: boolean;
    record: string | null;
    strictness: 'strict (-all)' | 'soft (~all)' | 'permissive' | 'missing';
    recommendation: string;
  };
  dmarc: {
    present: boolean;
    record: string | null;
    policy: 'reject' | 'quarantine' | 'none' | 'missing';
    recommendation: string;
  };
  dkim: {
    present: boolean;
    selectorsFound: Array<{ selector: string; record: string }>;
    recommendation: string;
  };
}

const DEFAULT_DKIM_SELECTORS = [
  'google',
  '20230601',
  '20221208',
  '20210112',
  'selector1',
  'selector2',
  'default',
  'k1',
  'zoho',
  'dkim',
  'mail',
  's1',
  's2',
];

function inferMxProviderName(hosts: string[]): string {
  const joined = hosts.join(' ').toLowerCase();
  if (joined.includes('google') || joined.includes('aspmx')) return 'Google Workspace';
  if (joined.includes('outlook') || joined.includes('protection.outlook')) return 'Microsoft 365';
  if (joined.includes('zoho')) return 'Zoho Mail';
  if (joined.includes('proton')) return 'Proton Mail';
  if (joined.includes('mimecast')) return 'Mimecast';
  if (joined.includes('fastmail')) return 'Fastmail';
  return hosts.length > 0 ? hosts[0] : 'None';
}

export function normalizeTargetDomain(input: string): string {
  let candidate = String(input || '').trim().toLowerCase();
  if (candidate.includes('@')) {
    candidate = candidate.split('@').pop() || '';
  }
  candidate = candidate.replace(/^https?:\/\//, '').split('/')[0].split(':')[0].trim();
  if (
    !candidate ||
    candidate.length > 253 ||
    net.isIP(candidate) !== 0 ||
    candidate === 'localhost' ||
    candidate.endsWith('.local') ||
    candidate.endsWith('.internal') ||
    !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(candidate) ||
    candidate.includes('..')
  ) {
    throw new Error('Provide a valid public sender domain or email address (e.g. company.com).');
  }
  return candidate;
}

export async function checkDomainDeliverability(
  domainOrEmail: string,
  extraSelectors: string[] = [],
): Promise<DomainDeliverabilityReport> {
  const domain = normalizeTargetDomain(domainOrEmail);

  // 1. MX Records
  let mxHosts: string[] = [];
  try {
    const mx = await dns.resolveMx(domain);
    mxHosts = mx
      .sort((a, b) => a.priority - b.priority)
      .map((m) => m.exchange.toLowerCase())
      .filter(Boolean);
  } catch {
    mxHosts = [];
  }
  const mxValid = mxHosts.length > 0;
  const mxProvider = inferMxProviderName(mxHosts);

  // 2. SPF Record (TXT on root domain)
  let spfRecord: string | null = null;
  try {
    const txtRows = await dns.resolveTxt(domain);
    for (const chunks of txtRows) {
      const joined = chunks.join('').trim();
      if (/^v=spf1\b/i.test(joined)) {
        spfRecord = joined;
        break;
      }
    }
  } catch {
    spfRecord = null;
  }

  let spfStrictness: DomainDeliverabilityReport['spf']['strictness'] = 'missing';
  let spfRecommendation =
    'Publish an SPF TXT record on your root domain, e.g. "v=spf1 include:_spf.google.com ~all" (or your SMTP host include).';
  if (spfRecord) {
    if (/\s-all\b/i.test(spfRecord)) {
      spfStrictness = 'strict (-all)';
      spfRecommendation = 'SPF strict (-all) policy is active and properly configured.';
    } else if (/\s~all\b/i.test(spfRecord)) {
      spfStrictness = 'soft (~all)';
      spfRecommendation = 'SPF softfail (~all) is active. Consider tightening to -all once all sending IPs are verified.';
    } else {
      spfStrictness = 'permissive';
      spfRecommendation = 'SPF exists but uses +all or ?all. Update to ~all or -all to prevent spoofing.';
    }
  }

  // 3. DMARC Record (TXT on _dmarc.<domain>)
  let dmarcRecord: string | null = null;
  try {
    const dmarcRows = await dns.resolveTxt(`_dmarc.${domain}`);
    for (const chunks of dmarcRows) {
      const joined = chunks.join('').trim();
      if (/^v=DMARC1\b/i.test(joined)) {
        dmarcRecord = joined;
        break;
      }
    }
  } catch {
    dmarcRecord = null;
  }

  let dmarcPolicy: DomainDeliverabilityReport['dmarc']['policy'] = 'missing';
  let dmarcRecommendation = `Add a TXT record at _dmarc.${domain}: "v=DMARC1; p=quarantine; pct=100; rua=mailto:dmarc@${domain}".`;
  if (dmarcRecord) {
    const pMatch = dmarcRecord.match(/\bp=(reject|quarantine|none)\b/i);
    const policy = (pMatch?.[1]?.toLowerCase() as 'reject' | 'quarantine' | 'none') || 'none';
    dmarcPolicy = policy;
    if (policy === 'reject') {
      dmarcRecommendation = 'DMARC p=reject enforcement is active — strongest protection for cold inbox placement.';
    } else if (policy === 'quarantine') {
      dmarcRecommendation = 'DMARC p=quarantine is active. Promote to p=reject when ready.';
    } else {
      dmarcRecommendation =
        'DMARC is in monitor mode (p=none). Upgrade to p=quarantine or p=reject so Gmail/Outlook trust your domain.';
    }
  }

  // 4. DKIM Selectors
  const selectorsToProbe = Array.from(
    new Set(
      [...extraSelectors.map((s) => s.trim().toLowerCase()).filter((s) => /^[a-z0-9._-]{1,40}$/.test(s)), ...DEFAULT_DKIM_SELECTORS],
    ),
  );

  const dkimChecks = await Promise.all(
    selectorsToProbe.map(async (selector) => {
      try {
        const rows = await dns.resolveTxt(`${selector}._domainkey.${domain}`);
        for (const chunks of rows) {
          const joined = chunks.join('').trim();
          if (joined.includes('v=DKIM1') || joined.includes('p=')) {
            return { selector, record: joined.slice(0, 180) };
          }
        }
        return null;
      } catch {
        return null;
      }
    }),
  );

  const selectorsFound = dkimChecks.filter((x): x is { selector: string; record: string } => Boolean(x));
  const dkimPresent = selectorsFound.length > 0;
  const dkimRecommendation = dkimPresent
    ? `Detected ${selectorsFound.length} DKIM selector(s): ${selectorsFound.map((s) => s.selector).join(', ')}.`
    : 'No common DKIM selector detected automatically. Enable DKIM signing in your mail provider admin console and enter your custom selector if non-standard.';

  let score = 0;
  if (mxValid) score += 25;
  if (spfStrictness === 'strict (-all)') score += 25;
  else if (spfStrictness === 'soft (~all)') score += 22;
  else if (spfStrictness === 'permissive') score += 12;
  if (dmarcPolicy === 'reject') score += 25;
  else if (dmarcPolicy === 'quarantine') score += 22;
  else if (dmarcPolicy === 'none') score += 14;
  if (dkimPresent) score += 25;

  const status: DomainDeliverabilityReport['status'] =
    score >= 85 ? 'healthy' : score >= 55 ? 'warning' : 'critical';

  return {
    domain,
    checkedAt: new Date().toISOString(),
    overallScore: score,
    status,
    mx: { valid: mxValid, provider: mxProvider, hosts: mxHosts },
    spf: { present: Boolean(spfRecord), record: spfRecord, strictness: spfStrictness, recommendation: spfRecommendation },
    dmarc: { present: Boolean(dmarcRecord), record: dmarcRecord, policy: dmarcPolicy, recommendation: dmarcRecommendation },
    dkim: { present: dkimPresent, selectorsFound, recommendation: dkimRecommendation },
  };
}

export async function assertSafeWebhookUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Invalid webhook URL format.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Webhook URL must start with https:// or http://.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Webhook URL cannot include embedded credentials.');
  }
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname ||
    hostname === 'localhost' ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.localhost')
  ) {
    throw new Error('Webhook URL must point to a public internet endpoint.');
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Webhook IP resolves to a blocked private or local network.');
    }
    return parsed;
  }
  const addrs = await dns.lookup(hostname, { all: true });
  if (!addrs.length || addrs.some((a) => isPrivateOrReservedIp(a.address))) {
    throw new Error('Webhook hostname resolves to a blocked private or local network.');
  }
  return parsed;
}

export async function pushCrmWebhook(
  webhookUrl: string,
  event: string,
  payload: Record<string, unknown>,
): Promise<{ status: number; ok: boolean; responseSnippet: string }> {
  const safeUrl = await assertSafeWebhookUrl(webhookUrl);
  const body = JSON.stringify({
    source: 'Dmail',
    event,
    timestamp: new Date().toISOString(),
    ...payload,
  });

  const res = await fetch(safeUrl.toString(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Dmail-Webhook/1.0',
    },
    body,
    signal: AbortSignal.timeout(8000),
  });

  const snippet = (await res.text().catch(() => '')).slice(0, 200);
  if (!res.ok) {
    throw new Error(`Webhook endpoint returned HTTP ${res.status}${snippet ? `: ${snippet}` : ''}`);
  }
  return { status: res.status, ok: true, responseSnippet: snippet };
}

const WARMUP_CONVERSATION_TOPICS = [
  'Quick note on Tuesday ops review',
  'Checking the Q3 supplier onboarding sheet',
  'Notes from this morning sync',
  'Updated schedule for next week',
  'Confirming the deck revision',
];

export async function runWarmupExchangeCycle(params: {
  workspaceId: string;
  accounts: Array<{ id: string; email: string; displayName: string }>;
  routing?: Partial<AiRoutingConfig>;
}): Promise<{
  logs: Array<{
    id: string;
    timestamp: string;
    fromEmail: string;
    toEmail: string;
    subject: string;
    status: 'sent' | 'failed';
    detail: string;
    fromAccountId: string;
  }>;
}> {
  const activeIds = new Set(getActiveSmtpAccountIds(params.workspaceId));
  const ready = params.accounts.filter((a) => activeIds.has(a.id));
  if (ready.length < 2) {
    throw new Error('Connect at least 2 active SMTP sender accounts to run peer-to-peer warmup.');
  }

  const logs: Array<{
    id: string;
    timestamp: string;
    fromEmail: string;
    toEmail: string;
    subject: string;
    status: 'sent' | 'failed';
    detail: string;
    fromAccountId: string;
  }> = [];

  for (let i = 0; i < ready.length; i++) {
    const sender = ready[i];
    const recipient = ready[(i + 1) % ready.length];
    const topic = WARMUP_CONVERSATION_TOPICS[i % WARMUP_CONVERSATION_TOPICS.length];
    const subject = `[DMail-Warmup] Re: ${topic}`;
    let body = `Hi ${recipient.displayName || 'there'},\n\nJust following up on our thread regarding ${topic.toLowerCase()}. Everything looks on track for this week—let me know if you need the updated notes before Friday.\n\nBest,\n${sender.displayName || sender.email.split('@')[0]}`;

    try {
      const aiRes = await runWithAiFailover({
        systemInstruction: [
          'Write a brief, natural 2-sentence note between coworkers who know each other—everyday phrasing, no corporate stiffness, no links, no sales jargon.',
          HUMAN_WRITING_CONSTITUTION,
        ].join('\n\n'),
        prompt: `From: ${sender.displayName} To: ${recipient.displayName}. Topic: ${topic}.`,
        expectJson: false,
        routing: params.routing,
      });
      if (aiRes.text.trim()) {
        body = polishHumanEmailCopy(aiRes.text.trim(), sender.displayName);
      }
    } catch {
      // Fall back to curated conversational warmup text if AI quota unavailable
    }

    try {
      await sendViaSmtpAccount({
        workspaceId: params.workspaceId,
        accountId: sender.id,
        to: recipient.email,
        subject,
        body,
      });
      logs.push({
        id: `warm_${Date.now()}_${i}`,
        timestamp: new Date().toISOString(),
        fromEmail: sender.email,
        toEmail: recipient.email,
        subject,
        status: 'sent',
        detail: 'Delivered peer warmup check-in successfully',
        fromAccountId: sender.id,
      });
    } catch (err: unknown) {
      logs.push({
        id: `warm_${Date.now()}_${i}`,
        timestamp: new Date().toISOString(),
        fromEmail: sender.email,
        toEmail: recipient.email,
        subject,
        status: 'failed',
        detail: err instanceof Error ? err.message : 'Warmup send failed',
        fromAccountId: sender.id,
      });
    }
  }

  return { logs };
}
