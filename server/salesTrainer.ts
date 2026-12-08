import fs from 'node:fs';
import path from 'node:path';
import { Type } from '@google/genai';
import {
  parseAiJson,
  runWithAiFailover,
  type AiRoutingConfig,
} from './aiRouter.ts';

export type SalesTechniqueCategory =
  | 'Cold Outreach'
  | 'Discovery & Qualification'
  | 'Objection Handling'
  | 'Closing'
  | 'Follow-Up';

export interface SalesTechnique {
  id: string;
  name: string;
  category: SalesTechniqueCategory;
  summary: string;
  whenToUse: string;
  closingTactics: string[];
  exampleScripts: string[];
  avoidMistakes?: string[];
  sourceUrls?: Array<{ title: string; uri: string }>;
  origin: 'core' | 'researched';
  enabled: boolean;
  researchedAt: string;
}

const DATA_DIR = process.env.DMAIL_DATA_DIR?.trim()
  ? path.resolve(process.env.DMAIL_DATA_DIR.trim())
  : path.resolve(process.cwd(), 'data');
const PLAYBOOK_FILE = path.resolve(DATA_DIR, 'sales-playbook.json');

const CORE_SALES_TECHNIQUES: SalesTechnique[] = [
  {
    id: 'core_voss_calibrated',
    name: 'Tactical Empathy & Calibrated Questions (Chris Voss)',
    category: 'Objection Handling',
    summary:
      'Defuse skepticism by labeling the prospect’s unspoken concern ("It sounds like...") and asking calibrated "How" or "What" questions that invite collaboration instead of resistance.',
    whenToUse:
      'Prospect replies with hesitation ("not sure now is the right time", "already have a vendor", "send more info").',
    closingTactics: [
      'Use "No"-oriented questions ("Would it be crazy to look at...?", "Have you given up on fixing...?") so busy buyers feel safe saying no and stay engaged.',
      'Replace "Why" with "How" or "What" ("What would have to be true for this to make sense this quarter?").',
    ],
    exampleScripts: [
      'It sounds like switching workflows mid-quarter is the last thing your team needs right now. What would have to change for a 10-minute look to feel worth it?',
      'Are you completely against seeing the 2-step benchmark we ran for similar teams before you decide?',
    ],
    avoidMistakes: [
      'Do not argue with objections or dump a wall of features when a buyer asks for "more info".',
    ],
    origin: 'core',
    enabled: true,
    researchedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'core_assumptive_micro_close',
    name: 'Assumptive Two-Slot & Micro-Commitment Close',
    category: 'Closing',
    summary:
      'When a prospect shows positive intent, skip extra pitching and lock the next concrete step using a low-friction choice between two specific time slots or a tiny yes.',
    whenToUse:
      'Prospect classifies as Hot Buyer / Interested, asks about pricing/onboarding, or says "sounds interesting".',
    closingTactics: [
      'Stop selling the moment the buyer leans in — transition straight to scheduling or next-step confirmation.',
      'Offer two concrete time windows in their likely timezone rather than open-ended "when works for you?".',
    ],
    exampleScripts: [
      'Happy to walk you through how we set that up. Do you prefer Tuesday at 10:30 AM or Thursday at 2:00 PM for a quick 15-minute walkthrough?',
      'If I put together a 1-page rollout breakdown for your team by tomorrow morning, would you be open to reviewing it together for 10 minutes?',
    ],
    avoidMistakes: [
      'Never send a calendar link alone without a warm human note or specific suggested times.',
    ],
    origin: 'core',
    enabled: true,
    researchedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'core_laer_value_anchor',
    name: 'LAER Objection Reframe & Cost-of-Inaction Anchor',
    category: 'Objection Handling',
    summary:
      'Listen, Acknowledge, Explore, Respond: validate the concern first, isolate the real blocker (budget vs. priority vs. authority), then anchor price against the measurable cost of leaving the problem unsolved.',
    whenToUse:
      'Prospect pushes back on budget, timing, or says "we handle this in-house".',
    closingTactics: [
      'Isolate before answering: "Aside from budget/timing, is there anything else holding you back from moving forward?"',
      'Anchor ROI to quantified upside or wasted hours/pipeline rather than discounting immediately.',
    ],
    exampleScripts: [
      'Totally fair — most teams we speak with already handle this internally. Out of curiosity, is it working well enough at scale, or are bottlenecks creeping in as volume grows?',
      'If this saves your team 8+ hours a week in manual follow-ups, would a pilot focused strictly on measurable payback over 30 days make sense?',
    ],
    avoidMistakes: [
      'Avoid defensive explanations or immediate price drops before diagnosing the real objection.',
    ],
    origin: 'core',
    enabled: true,
    researchedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'core_gap_spin_discovery',
    name: 'Gap Selling & SPIN Implication Framing',
    category: 'Discovery & Qualification',
    summary:
      'Move prospects from status quo to action by highlighting the gap between their current state and desired revenue/efficiency state, quantifying the operational cost of staying put.',
    whenToUse:
      'Crafting personalized offers, cold outreach angles, and Needs Info follow-ups where urgency is low.',
    closingTactics: [
      'Connect every pitch directly to an observable business signal (hiring, tech stack, local reviews, growth stage).',
      'Ask one sharp diagnostic question that helps the buyer calculate the cost of inaction.',
    ],
    exampleScripts: [
      'Noticed your team is scaling outbound without dedicated deliverability isolation — usually that costs 20–35% of inbox placement before anyone spots it. How are you measuring primary-inbox rate right now?',
    ],
    avoidMistakes: [
      'Do not lead with generic product descriptions ("We are an all-in-one platform that...") without diagnosing a specific gap.',
    ],
    origin: 'core',
    enabled: true,
    researchedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'core_trigger_proof_ask',
    name: 'Trigger → Problem → Proof → Low-Friction Ask (Cold Email)',
    category: 'Cold Outreach',
    summary:
      'High-deliverability B2B cold email structure under 85 words: relevant observation, concise problem hypothesis, crisp social proof/outcome, and an interest-based CTA instead of an aggressive meeting demand.',
    whenToUse:
      'Writing Step 1 cold campaigns, email variations, and custom direct emails.',
    closingTactics: [
      'Use an interest-based CTA ("Open to seeing how we did it?", "Worth a quick look?") on cold Step 1 instead of asking for 30 minutes.',
      'Keep paragraphs 1–2 sentences max and eliminate spammy hype.',
    ],
    exampleScripts: [
      'Hi {first_name}, saw {company} is expanding locally. Teams at your stage often lose qualified pipeline to slow manual follow-ups. We helped a peer recover 14 demos/mo without extra headcount. Open to a 3-bullet breakdown?',
    ],
    avoidMistakes: [
      'Never use ALL CAPS, exclamation clusters, fake "Re:" prefixes on cold Step 1, or 250-word pitches.',
    ],
    origin: 'core',
    enabled: true,
    researchedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'core_value_bump_breakup',
    name: 'Value-Add Follow-Up & Permission Breakup Close',
    category: 'Follow-Up',
    summary:
      'Follow-ups never say "just checking in" or "bumping this". Each touch brings a fresh angle, mini case study, or clean permission-based breakup that triggers loss-aversion replies.',
    whenToUse:
      'Campaign Steps 2 & 3 or direct follow-ups on sent messages with no response yet.',
    closingTactics: [
      'Lead Step 2 with a new insight or benchmark; never guilt-trip.',
      'Use a respectful takeaway close on Step 3 ("Should I close your file for now?") to surface hidden interest.',
    ],
    exampleScripts: [
      'Quick follow-up {first_name} — put together a 60-second teardown on how {company} could capture more replies from existing traffic. Worth sending over, or should I close the loop for now?',
    ],
    avoidMistakes: [
      'Never write "Just following up to see if you saw my last email."',
    ],
    origin: 'core',
    enabled: true,
    researchedAt: '2026-01-01T00:00:00.000Z',
  },
];

function ensurePlaybookDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function normalizeCategory(raw: unknown): SalesTechniqueCategory {
  const s = String(raw || '').toLowerCase();
  if (s.includes('cold') || s.includes('outreach') || s.includes('email')) return 'Cold Outreach';
  if (s.includes('discov') || s.includes('qualif') || s.includes('spin') || s.includes('meddic')) {
    return 'Discovery & Qualification';
  }
  if (s.includes('object') || s.includes('empathy') || s.includes('reframe')) {
    return 'Objection Handling';
  }
  if (s.includes('follow')) return 'Follow-Up';
  return 'Closing';
}

export function getSalesPlaybook(): SalesTechnique[] {
  try {
    ensurePlaybookDir();
    if (!fs.existsSync(PLAYBOOK_FILE)) {
      saveSalesPlaybook(CORE_SALES_TECHNIQUES);
      return CORE_SALES_TECHNIQUES;
    }
    const raw = JSON.parse(fs.readFileSync(PLAYBOOK_FILE, 'utf-8'));
    if (Array.isArray(raw) && raw.length > 0) {
      return raw as SalesTechnique[];
    }
  } catch {
    // Fall back to core curriculum if file unreadable
  }
  return CORE_SALES_TECHNIQUES;
}

export function saveSalesPlaybook(techniques: SalesTechnique[]): SalesTechnique[] {
  ensurePlaybookDir();
  const clean = techniques.slice(0, 80);
  const tempFile = `${PLAYBOOK_FILE}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(clean, null, 2), 'utf-8');
  fs.renameSync(tempFile, PLAYBOOK_FILE);
  return clean;
}

export function toggleSalesTechnique(id: string, enabled: boolean): SalesTechnique[] {
  const current = getSalesPlaybook();
  const next = current.map((t) => (t.id === id ? { ...t, enabled } : t));
  return saveSalesPlaybook(next);
}

export function deleteSalesTechnique(id: string): SalesTechnique[] {
  const current = getSalesPlaybook();
  const next = current.filter((t) => t.id !== id);
  return saveSalesPlaybook(next);
}

export function getActivePlaybookPromptContext(preferredTechnique?: string): string {
  const active = getSalesPlaybook().filter((t) => t.enabled);
  if (active.length === 0) return '';

  // Prioritize closing + objection handling + researched entries so prompt stays compact yet powerful
  const sorted = [...active].sort((a, b) => {
    const aMatch =
      preferredTechnique &&
      a.name.toLowerCase().includes(preferredTechnique.toLowerCase())
        ? 10
        : 0;
    const bMatch =
      preferredTechnique &&
      b.name.toLowerCase().includes(preferredTechnique.toLowerCase())
        ? 10
        : 0;
    if (aMatch !== bMatch) return bMatch - aMatch;
    const aRes = a.origin === 'researched' ? 2 : 0;
    const bRes = b.origin === 'researched' ? 2 : 0;
    return bRes - aRes;
  });

  const selected = sorted.slice(0, 8);
  const lines = selected.map((t) => {
    const tactics = t.closingTactics.slice(0, 2).join(' | ');
    const script = t.exampleScripts[0] ? ` Example: "${t.exampleScripts[0]}"` : '';
    return `- [${t.category}] ${t.name}: ${t.summary} Tactics: ${tactics}.${script}`;
  });

  return [
    'TRAINED SALES & CLOSING PLAYBOOK (actively apply these techniques naturally without naming frameworks awkwardly to prospects):',
    ...lines,
  ].join('\n');
}

async function fetchOpenWebSalesContext(topic: string): Promise<{
  notes: string[];
  urls: Array<{ title: string; uri: string }>;
}> {
  const notes: string[] = [];
  const urls: Array<{ title: string; uri: string }> = [];

  const searchTerms = [
    topic,
    'B2B sales closing techniques SPIN Sandler Challenger',
    'objection handling cold email copywriting',
  ];

  // Try DuckDuckGo Instant Answer API + Wikipedia OpenSearch (free, no key needed)
  for (const term of searchTerms.slice(0, 2)) {
    try {
      const ddgRes = await fetch(
        `https://api.duckduckgo.com/?q=${encodeURIComponent(term)}&format=json&no_html=1&skip_disambig=1`,
        { signal: AbortSignal.timeout(4500) },
      );
      if (ddgRes.ok) {
        const ddg = (await ddgRes.json()) as {
          AbstractText?: string;
          AbstractURL?: string;
          Heading?: string;
          RelatedTopics?: Array<{ Text?: string; FirstURL?: string }>;
        };
        if (ddg.AbstractText) {
          notes.push(`${ddg.Heading || term}: ${ddg.AbstractText}`);
        }
        if (ddg.AbstractURL) {
          urls.push({ title: ddg.Heading || term, uri: ddg.AbstractURL });
        }
        for (const rt of (ddg.RelatedTopics ?? []).slice(0, 4)) {
          if (rt.Text) notes.push(rt.Text);
          if (rt.FirstURL) urls.push({ title: rt.Text?.slice(0, 70) || term, uri: rt.FirstURL });
        }
      }
    } catch {
      // Non-fatal
    }

    try {
      const wikiRes = await fetch(
        `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(term)}&format=json&srlimit=4`,
        { signal: AbortSignal.timeout(4500) },
      );
      if (wikiRes.ok) {
        const wiki = (await wikiRes.json()) as {
          query?: { search?: Array<{ title?: string; snippet?: string; pageid?: number }> };
        };
        for (const item of wiki.query?.search ?? []) {
          const cleanSnippet = String(item.snippet || '')
            .replace(/<[^>]+>/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
          if (item.title && cleanSnippet) {
            notes.push(`${item.title}: ${cleanSnippet}`);
            urls.push({
              title: `${item.title} — Wikipedia`,
              uri: `https://en.wikipedia.org/wiki/${encodeURIComponent(item.title.replace(/\s+/g, '_'))}`,
            });
          }
        }
      }
    } catch {
      // Non-fatal
    }
  }

  return { notes: notes.slice(0, 10), urls: urls.slice(0, 8) };
}

export async function researchAndTrainSalesTechniques(params: {
  topic?: string;
  routing?: Partial<AiRoutingConfig>;
}): Promise<{
  addedCount: number;
  updatedCount: number;
  researchedTechniques: SalesTechnique[];
  allTechniques: SalesTechnique[];
  sourceUrls: Array<{ title: string; uri: string }>;
  researchSummary: string;
  providerUsed: string;
  modelUsed: string;
}> {
  const topic =
    (params.topic || '').trim() ||
    'High-converting B2B sales methodologies, cold email frameworks, objection handling, and deal closing techniques (SPIN, Challenger Sale, Sandler, MEDDIC, Chris Voss Tactical Empathy, Trial & Assumptive Closes)';

  // Step 1: Perform live Google Search-grounded research + open web lookup
  const [webFallback, groundedResearch] = await Promise.all([
    fetchOpenWebSalesContext(topic),
    runWithAiFailover({
      useSearchGrounding: true,
      expectJson: false,
      routing: params.routing,
      systemInstruction:
        'You are a world-class B2B Sales Enablement & Revenue Researcher. Research proven, modern sales techniques, psychological triggers, objection-handling plays, and deal closing methods from top sales methodologies and field studies. Be concrete, tactical, and focused on email/async B2B outreach and closing conversations.',
      prompt: [
        `Research topic: ${topic}`,
        '',
        'Gather and synthesize:',
        '1. Top proven frameworks and exact psychological mechanisms that drive buyer decisions.',
        '2. Specific closing techniques (micro-commitments, trial closes, assumptive closes, takeaway closes, calendar locks).',
        '3. Exact objection-handling plays for busy/skeptical B2B buyers (timing, budget, "send me info", existing vendor).',
        '4. High-converting phrasing examples and mistakes that hurt conversion or trigger spam filters.',
      ].join('\n'),
    }),
  ]);

  const combinedUrlsMap = new Map<string, { title: string; uri: string }>();
  for (const u of groundedResearch.groundingUrls ?? []) {
    if (u.uri) combinedUrlsMap.set(u.uri, u);
  }
  if (combinedUrlsMap.size === 0) {
    for (const u of webFallback.urls) {
      if (u.uri) combinedUrlsMap.set(u.uri, u);
    }
  }
  const sourceUrls = Array.from(combinedUrlsMap.values()).slice(0, 10);

  // Step 2: Distill the researched insights into structured actionable playbook modules
  const synthesis = await runWithAiFailover({
    expectJson: true,
    routing: params.routing,
    systemInstruction:
      'Convert the sales research notes into 4–5 distinct, battle-tested, practical B2B sales & closing playbook techniques ready to train an AI outreach & closing assistant. Return strict JSON.',
    prompt: [
      `Target Research Topic: ${topic}`,
      '',
      `Grounded Research Findings:\n${groundedResearch.text.slice(0, 7000)}`,
      webFallback.notes.length > 0
        ? `\nAdditional Web Notes:\n${webFallback.notes.join('\n').slice(0, 2000)}`
        : '',
      '',
      'Return JSON matching { "researchSummary": string, "techniques": Array<{ "name": string, "category": "Cold Outreach" | "Discovery & Qualification" | "Objection Handling" | "Closing" | "Follow-Up", "summary": string, "whenToUse": string, "closingTactics": string[], "exampleScripts": string[], "avoidMistakes": string[] }> }.',
    ]
      .filter(Boolean)
      .join('\n'),
    geminiSchema: {
      type: Type.OBJECT,
      properties: {
        researchSummary: { type: Type.STRING },
        techniques: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              name: { type: Type.STRING },
              category: { type: Type.STRING },
              summary: { type: Type.STRING },
              whenToUse: { type: Type.STRING },
              closingTactics: { type: Type.ARRAY, items: { type: Type.STRING } },
              exampleScripts: { type: Type.ARRAY, items: { type: Type.STRING } },
              avoidMistakes: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['name', 'category', 'summary', 'whenToUse', 'closingTactics', 'exampleScripts'],
          },
        },
      },
      required: ['researchSummary', 'techniques'],
    },
  });

  const parsed = parseAiJson<{
    researchSummary?: string;
    techniques?: Array<{
      name?: string;
      category?: string;
      summary?: string;
      whenToUse?: string;
      closingTactics?: string[];
      exampleScripts?: string[];
      avoidMistakes?: string[];
    }>;
  }>(synthesis.text);

  const now = new Date().toISOString();
  const rawList = Array.isArray(parsed?.techniques) ? parsed.techniques : [];
  const researchedTechniques: SalesTechnique[] = rawList
    .filter((item) => item.name && item.summary)
    .slice(0, 6)
    .map((item, idx) => ({
      id: `tech_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
      name: String(item.name).trim(),
      category: normalizeCategory(item.category),
      summary: String(item.summary).trim(),
      whenToUse: String(item.whenToUse || 'B2B outreach & prospect replies').trim(),
      closingTactics: Array.isArray(item.closingTactics)
        ? item.closingTactics.map(String).filter(Boolean).slice(0, 4)
        : [],
      exampleScripts: Array.isArray(item.exampleScripts)
        ? item.exampleScripts.map(String).filter(Boolean).slice(0, 3)
        : [],
      avoidMistakes: Array.isArray(item.avoidMistakes)
        ? item.avoidMistakes.map(String).filter(Boolean).slice(0, 3)
        : [],
      sourceUrls: sourceUrls.slice(0, 4),
      origin: 'researched',
      enabled: true,
      researchedAt: now,
    }));

  if (researchedTechniques.length === 0) {
    throw new Error('Research completed but returned no structured sales techniques. Try again.');
  }

  const existing = getSalesPlaybook();
  const byNormName = new Map<string, number>();
  existing.forEach((item, idx) => {
    byNormName.set(item.name.toLowerCase().replace(/[^a-z0-9]/g, ''), idx);
  });

  let addedCount = 0;
  let updatedCount = 0;
  const merged = [...existing];

  for (const tech of researchedTechniques) {
    const key = tech.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const existingIdx = byNormName.get(key);
    if (existingIdx !== undefined) {
      merged[existingIdx] = {
        ...tech,
        id: merged[existingIdx].id,
      };
      updatedCount++;
    } else {
      merged.unshift(tech);
      addedCount++;
    }
  }

  const saved = saveSalesPlaybook(merged);
  return {
    addedCount,
    updatedCount,
    researchedTechniques,
    allTechniques: saved,
    sourceUrls,
    researchSummary:
      String(parsed?.researchSummary || '').trim() ||
      `Researched and trained ${researchedTechniques.length} B2B sales & closing techniques.`,
    providerUsed: synthesis.providerUsed,
    modelUsed: synthesis.modelUsed,
  };
}
