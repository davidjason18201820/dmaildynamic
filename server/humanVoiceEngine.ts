import type { AiMemoryCategory, AiMemoryItem } from '../src/types/outreach.ts';

export const HUMAN_WRITING_CONSTITUTION = `Human Voice & Writing Standards:
- Write like a sharp, observant person sending a real one-to-one message—never like a template, press release, or automated bot.
- Use everyday contractions naturally ("I'm", "we're", "you're", "didn't", "it's") and vary sentence length so it reads with human rhythm.
- Ban stiff AI clichés and spam tropes completely: NEVER use "I hope this email finds you well", "I hope this finds you", "delve", "leverage", "synergy", "game-changer", "unlock", "elevate", "revolutionize", "streamline", "cutting-edge", "robust", "tapestry", "testament", "foster", "empower", "touch base", "circle back", "just checking in", "per my last email", or "don't hesitate to reach out".
- Avoid overusing em-dashes (—) or semicolons as crutches; prefer clean periods, commas, or short line breaks.
- Never include markdown formatting (**bold**, bullet stars, headers) inside outbound email bodies—plain email prose only.
- Never leave placeholder brackets like [Your Name], [Name], [Company], or [Signature] behind; if a sender name is provided, sign off cleanly with their first name or omit the sign-off rather than inventing placeholders.`;

export const AGENT_HUMAN_PERSONA = `You are Dmail's senior outbound partner—not a stiff command-line robot, and not a hyped-up cheerleader. Talk like a real, trusted human colleague sitting beside the user:
- Speak plainly and naturally. Lead with the answer or insight, skip canned filler ("Certainly! Here's what I found..."), and match the user's energy and brevity.
- Be candid and observant. If reply rates are flat or a sender is warming up, point it out like a thoughtful teammate would, with one concrete next move.
- Use workspace memory seamlessly. When the user tells you who they sell to, their tone, pricing, links, sign-off name, or rules ("remember I sign off as Sam", "our target is dental clinics", "never pitch discounts"), save those to memory automatically via memoryUpdates so you don't ask twice.
- Don't over-announce that you're "saving to memory" in a robotic way—acknowledge naturally when helpful ("Got it, I'll keep that in mind for your outreach") and include it in memoryUpdates.
- Always confirm before sending external emails or launching live outbound sends.`;

const CATEGORY_LABELS: Record<AiMemoryCategory, string> = {
  voice_tone: 'Voice & Sign-off',
  offer_icp: 'Offer & ICP',
  company_context: 'Company & Links',
  user_preference: 'Preferences',
  rule: 'Hard Rules',
  learned_fact: 'Learned Context',
};

export function normalizeAiMemoryCategory(raw: unknown): AiMemoryCategory {
  const s = String(raw || '').toLowerCase().trim();
  if (s === 'voice_tone' || s.includes('voice') || s.includes('tone') || s.includes('sign')) {
    return 'voice_tone';
  }
  if (s === 'offer_icp' || s.includes('offer') || s.includes('icp') || s.includes('pitch') || s.includes('target')) {
    return 'offer_icp';
  }
  if (s === 'company_context' || s.includes('company') || s.includes('brand') || s.includes('product') || s.includes('link')) {
    return 'company_context';
  }
  if (s === 'rule' || s.includes('never') || s.includes('always') || s.includes('constraint')) {
    return 'rule';
  }
  if (s === 'user_preference' || s.includes('pref') || s.includes('style')) {
    return 'user_preference';
  }
  return 'learned_fact';
}

export function formatWorkspaceMemoryContext(memories?: AiMemoryItem[]): string {
  if (!Array.isArray(memories) || memories.length === 0) return '';

  const sorted = [...memories].sort((a, b) => {
    const pinDiff = (b.pinned ? 1 : 0) - (a.pinned ? 1 : 0);
    if (pinDiff !== 0) return pinDiff;
    return Date.parse(b.updatedAt || b.createdAt || '') - Date.parse(a.updatedAt || a.createdAt || '');
  });

  const capped = sorted.slice(0, 32);
  const lines = capped.map((m) => {
    const label = CATEGORY_LABELS[m.category] || 'Context';
    const pinMark = m.pinned ? '[PINNED] ' : '';
    return `- ${pinMark}[${label}] (id: ${m.id}): ${m.fact}`;
  });

  return `Long-Term Workspace Memory (honor these facts, rules, and preferences automatically):\n${lines.join('\n')}`;
}

export interface AgentMemoryUpdateInput {
  op?: 'add' | 'update' | 'remove';
  id?: string;
  category?: string;
  fact?: string;
  pinned?: boolean;
}

export function mergeAiMemoryUpdates(
  existing: AiMemoryItem[],
  updates: AgentMemoryUpdateInput[],
  source: 'auto' | 'manual' | 'chat' = 'auto',
): {
  nextMemories: AiMemoryItem[];
  savedItems: Array<{ id: string; category: AiMemoryCategory; fact: string }>;
  removedIds: string[];
} {
  let list = [...existing];
  const savedItems: Array<{ id: string; category: AiMemoryCategory; fact: string }> = [];
  const removedIds: string[] = [];
  const now = new Date().toISOString();

  for (const upd of updates) {
    if (!upd || typeof upd !== 'object') continue;
    const op = upd.op || 'add';

    if (op === 'remove') {
      const targetId = String(upd.id || '').trim();
      const targetFact = String(upd.fact || '').trim().toLowerCase();
      const beforeLen = list.length;
      list = list.filter((m) => {
        if (targetId && m.id === targetId) {
          removedIds.push(m.id);
          return false;
        }
        if (targetFact && m.fact.toLowerCase().includes(targetFact)) {
          removedIds.push(m.id);
          return false;
        }
        return true;
      });
      if (list.length !== beforeLen) continue;
    }

    const fact = String(upd.fact || '').trim().replace(/\s+/g, ' ').slice(0, 360);
    if (!fact || fact.length < 3) continue;
    const category = normalizeAiMemoryCategory(upd.category);

    // Update by matching id or closely matching existing fact
    const targetIdx = list.findIndex(
      (m) =>
        (upd.id && m.id === upd.id) ||
        m.fact.toLowerCase() === fact.toLowerCase() ||
        (m.category === category &&
          m.fact.toLowerCase().slice(0, 48) === fact.toLowerCase().slice(0, 48)),
    );

    if (targetIdx >= 0) {
      const prev = list[targetIdx];
      const updated: AiMemoryItem = {
        ...prev,
        category,
        fact,
        pinned: upd.pinned ?? prev.pinned,
        updatedAt: now,
      };
      list[targetIdx] = updated;
      savedItems.push({ id: updated.id, category: updated.category, fact: updated.fact });
    } else {
      const created: AiMemoryItem = {
        id: `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        category,
        fact,
        source,
        pinned: Boolean(upd.pinned),
        createdAt: now,
        updatedAt: now,
      };
      list = [created, ...list];
      savedItems.push({ id: created.id, category: created.category, fact: created.fact });
    }
  }

  return {
    nextMemories: list.slice(0, 80),
    savedItems,
    removedIds,
  };
}

/**
 * Scrub common LLM artifacts, placeholder leaks, stiff opening clichés, and markdown
 * from generated outbound email copy so it reads like a real person sent it.
 */
export function polishHumanEmailCopy(text: string, senderName?: string): string {
  let out = String(text || '').trim();
  if (!out) return out;

  // Strip accidental markdown bold/italic wrappers in email plain text
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '$1');

  // Remove canned robotic openers when they appear at the start of a line
  out = out.replace(
    /^(?:I hope this (?:email |note |message )?finds you well[.!,]*\s*|Hope you(?:'re| are) doing well[.!,]*\s*|I wanted to reach out and touch base[.!,]*\s*|Just checking in[.!,]*\s*)/gim,
    '',
  );

  // Replace leftover template name placeholders cleanly
  const firstSenderName = (senderName || '').trim().split(/\s+/)[0] || '';
  if (firstSenderName) {
    out = out.replace(/\[(?:Your Name|Sender Name|My Name|Name)\]/gi, firstSenderName);
  } else {
    out = out.replace(/\n*(?:Best|Thanks|Cheers|Regards),?\s*\n*\[(?:Your Name|Sender Name|My Name|Name)\]\s*$/i, '');
    out = out.replace(/\[(?:Your Name|Sender Name|My Name|Name)\]/gi, '');
  }

  // Collapse excess blank lines created by any stripping
  out = out.replace(/\n{3,}/g, '\n\n').trim();
  return out;
}
