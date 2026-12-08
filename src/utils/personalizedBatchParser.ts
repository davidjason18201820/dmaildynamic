import { readSheet } from 'read-excel-file/browser';
import { isValidEmail } from './contactParser';

export interface ParsedCustomEmailItem {
  email: string;
  first_name?: string;
  company?: string;
  subject: string;
  body: string;
}

export interface ParsedAttachmentBatch {
  fileName: string;
  kind: 'personalized_batch' | 'contacts' | 'document';
  items: ParsedCustomEmailItem[];
  contactsCount?: number;
  rawText: string;
}

const EMAIL_FINDER_REGEX = /[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+/;

function normalizeHeader(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^\ufeff/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function detectDelimiter(sample: string): ',' | '\t' | ';' {
  const firstLines = sample.split(/\r?\n/).slice(0, 5).join('\n');
  let tabs = 0;
  let commas = 0;
  let semis = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLines.length; i++) {
    const ch = firstLines[i];
    if (ch === '"') {
      if (inQuotes && firstLines[i + 1] === '"') i++;
      else inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === '\t') tabs++;
      else if (ch === ',') commas++;
      else if (ch === ';') semis++;
    }
  }
  if (tabs > commas && tabs >= semis) return '\t';
  if (semis > commas && semis > tabs) return ';';
  return ',';
}

function parseDelimitedGrid(text: string): string[][] {
  const clean = text.replace(/^\ufeff/, '');
  const delimiter = detectDelimiter(clean);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"') {
      if (inQuotes && clean[i + 1] === '"') {
        currentCell += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if ((ch === '\r' || ch === '\n') && !inQuotes) {
      if (ch === '\r' && clean[i + 1] === '\n') i++;
      currentRow.push(currentCell.trim());
      if (currentRow.some((c) => c.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  currentRow.push(currentCell.trim());
  if (currentRow.some((c) => c.length > 0)) {
    rows.push(currentRow);
  }
  return rows;
}

function pickField(record: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    const val = record[k];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

function rowsToPersonalizedItems(rows: Record<string, string>[]): {
  items: ParsedCustomEmailItem[];
  contactsCount: number;
} {
  const items: ParsedCustomEmailItem[] = [];
  const seenEmails = new Set<string>();
  let contactsCount = 0;

  for (const rawRow of rows) {
    const record: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawRow)) {
      const nk = normalizeHeader(k);
      if (nk) record[nk] = String(v ?? '').trim();
    }

    const rawEmail =
      pickField(record, [
        'email',
        'email_address',
        'to',
        'to_email',
        'recipient',
        'recipient_email',
        'work_email',
        'e_mail',
      ]) ||
      Object.values(record).find((v) => EMAIL_FINDER_REGEX.test(v)) ||
      '';

    const matchedEmail = rawEmail.match(EMAIL_FINDER_REGEX)?.[0]?.toLowerCase() ?? '';
    if (!matchedEmail || !isValidEmail(matchedEmail)) continue;
    if (seenEmails.has(matchedEmail)) continue;
    seenEmails.add(matchedEmail);
    contactsCount++;

    const firstName =
      pickField(record, ['first_name', 'firstname', 'first', 'recipient_name', 'name'])?.split(/\s+/)[0] ||
      undefined;
    const company = pickField(record, ['company', 'company_name', 'organization', 'org', 'account']) || undefined;
    const subject = pickField(record, [
      'subject',
      'subject_line',
      'email_subject',
      'offer_subject',
      'title',
    ]);
    const body = pickField(record, [
      'body',
      'message',
      'email_body',
      'custom_message',
      'personalized_message',
      'message_body',
      'content',
      'copy',
      'text',
      'draft',
      'email_text',
    ]);

    if (body) {
      items.push({
        email: matchedEmail,
        ...(firstName ? { first_name: firstName } : {}),
        ...(company ? { company } : {}),
        subject: subject || (company ? `Quick question on ${company}` : 'Quick note'),
        body,
      });
    }
  }

  return { items, contactsCount };
}

function tryParseCsvTable(text: string): { items: ParsedCustomEmailItem[]; contactsCount: number } {
  const grid = parseDelimitedGrid(text);
  if (grid.length < 2) return { items: [], contactsCount: 0 };
  const headers = grid[0].map((h) => normalizeHeader(h));
  const looksLikeHeader =
    headers.some((h) =>
      [
        'email',
        'email_address',
        'to',
        'to_email',
        'recipient',
        'subject',
        'subject_line',
        'body',
        'message',
        'personalized_message',
        'custom_message',
      ].includes(h),
    ) && !grid[0].some((cell) => EMAIL_FINDER_REGEX.test(cell));

  if (!looksLikeHeader) return { items: [], contactsCount: 0 };

  const records: Record<string, string>[] = [];
  for (let i = 1; i < grid.length; i++) {
    const cells = grid[i];
    const obj: Record<string, string> = {};
    headers.forEach((hdr, idx) => {
      obj[hdr || `col_${idx}`] = cells[idx] ?? '';
    });
    records.push(obj);
  }
  return rowsToPersonalizedItems(records);
}

function tryParsePipeLines(text: string): ParsedCustomEmailItem[] {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const items: ParsedCustomEmailItem[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    if (!line.includes('|')) continue;
    const parts = line.split('|').map((p) => p.trim());
    if (parts.length < 3) continue;
    const emailIdx = parts.findIndex((p) => EMAIL_FINDER_REGEX.test(p));
    if (emailIdx < 0) continue;
    const email = parts[emailIdx].match(EMAIL_FINDER_REGEX)?.[0]?.toLowerCase() ?? '';
    if (!email || !isValidEmail(email) || seen.has(email)) continue;

    // Supports:
    // 3 parts: email | subject | body
    // 4 parts: email | name | subject | body
    // 5 parts: email | name | company | subject | body
    const remaining = parts.filter((_, idx) => idx !== emailIdx);
    let first_name: string | undefined;
    let company: string | undefined;
    let subject = '';
    let body = '';

    if (remaining.length >= 4) {
      first_name = remaining[0] || undefined;
      company = remaining[1] || undefined;
      subject = remaining[2] || '';
      body = remaining.slice(3).join(' | ');
    } else if (remaining.length === 3) {
      first_name = remaining[0] || undefined;
      subject = remaining[1] || '';
      body = remaining[2] || '';
    } else {
      subject = remaining[0] || '';
      body = remaining.slice(1).join(' | ');
    }

    if (body.trim()) {
      seen.add(email);
      items.push({
        email,
        ...(first_name ? { first_name } : {}),
        ...(company ? { company } : {}),
        subject: subject.trim() || 'Quick note',
        body: body.trim(),
      });
    }
  }
  return items;
}

function tryParseLabeledBlocks(text: string): ParsedCustomEmailItem[] {
  const normalized = text.replace(/\r\n/g, '\n');
  // Split either on separator rules (--- / === / ***) OR right before repeating To:/Email:/Recipient: headers
  const hasExplicitSeparators = /^\s*(?:-{3,}|={3,}|\*{3,})\s*$/m.test(normalized);
  const rawBlocks = hasExplicitSeparators
    ? normalized.split(/^\s*(?:-{3,}|={3,}|\*{3,})\s*$/m)
    : normalized.split(/(?=^(?:to|email|recipient|e-mail)\s*:\s*\S+@\S+)/gim);

  const items: ParsedCustomEmailItem[] = [];
  const seen = new Set<string>();

  for (const block of rawBlocks) {
    const trimmed = block.trim();
    if (!trimmed) continue;

    const lines = trimmed.split('\n');
    let email = '';
    let first_name = '';
    let company = '';
    let subject = '';
    const bodyLines: string[] = [];
    let inBody = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!inBody) {
        const toMatch = line.match(/^(?:to|email|recipient|e-mail)\s*:\s*(.+)$/i);
        if (toMatch) {
          const found = toMatch[1].match(EMAIL_FINDER_REGEX)?.[0]?.toLowerCase() ?? '';
          if (found && isValidEmail(found)) email = found;
          const nameBracket = toMatch[1].match(/^([^<@\n]+)</);
          if (nameBracket && !first_name) first_name = nameBracket[1].trim().split(/\s+/)[0] || '';
          continue;
        }
        const nameMatch = line.match(/^(?:name|first\s*name|recipient\s*name)\s*:\s*(.+)$/i);
        if (nameMatch) {
          first_name = nameMatch[1].trim().split(/\s+/)[0] || '';
          continue;
        }
        const compMatch = line.match(/^(?:company|organization|org)\s*:\s*(.+)$/i);
        if (compMatch) {
          company = compMatch[1].trim();
          continue;
        }
        const subjMatch = line.match(/^(?:subject|subject\s*line|title)\s*:\s*(.+)$/i);
        if (subjMatch) {
          subject = subjMatch[1].trim();
          continue;
        }
        const bodyHeaderMatch = line.match(/^(?:body|message|email\s*body|custom\s*message|draft)\s*:\s*(.*)$/i);
        if (bodyHeaderMatch) {
          inBody = true;
          if (bodyHeaderMatch[1].trim()) bodyLines.push(bodyHeaderMatch[1]);
          continue;
        }
        if (email && subject) {
          inBody = true;
          if (line.trim()) bodyLines.push(line);
        }
      } else {
        bodyLines.push(line);
      }
    }

    const body = bodyLines.join('\n').trim();
    if (email && body && !seen.has(email)) {
      seen.add(email);
      items.push({
        email,
        ...(first_name ? { first_name } : {}),
        ...(company ? { company } : {}),
        subject: subject || (company ? `Quick question on ${company}` : 'Quick note'),
        body,
      });
    }
  }

  return items;
}

function tryParseJsonBatch(text: string): ParsedCustomEmailItem[] {
  const trimmed = text.trim();
  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) return [];
  try {
    const parsed = JSON.parse(trimmed);
    const list = Array.isArray(parsed)
      ? parsed
      : Array.isArray(parsed?.items)
        ? parsed.items
        : Array.isArray(parsed?.messages)
          ? parsed.messages
          : Array.isArray(parsed?.recipients)
            ? parsed.recipients
            : [];
    const records: Record<string, string>[] = list
      .filter((x: unknown): x is Record<string, unknown> => Boolean(x && typeof x === 'object'))
      .map((obj: Record<string, unknown>) =>
        Object.entries(obj).reduce<Record<string, string>>((acc, [k, v]) => {
          acc[k] = typeof v === 'string' || typeof v === 'number' ? String(v) : '';
          return acc;
        }, {}),
      );
    return rowsToPersonalizedItems(records).items;
  } catch {
    return [];
  }
}

export function parsePersonalizedBatchFromText(rawText: string): {
  items: ParsedCustomEmailItem[];
  contactsCount: number;
} {
  const jsonItems = tryParseJsonBatch(rawText);
  if (jsonItems.length > 0) {
    return { items: jsonItems, contactsCount: jsonItems.length };
  }

  const csvResult = tryParseCsvTable(rawText);
  if (csvResult.items.length > 0) {
    return csvResult;
  }

  const labeledItems = tryParseLabeledBlocks(rawText);
  if (labeledItems.length > 0) {
    return { items: labeledItems, contactsCount: labeledItems.length };
  }

  const pipeItems = tryParsePipeLines(rawText);
  if (pipeItems.length > 0) {
    return { items: pipeItems, contactsCount: pipeItems.length };
  }

  return { items: [], contactsCount: csvResult.contactsCount };
}

export async function parsePersonalizedBatchFile(file: File): Promise<ParsedAttachmentBatch> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';

  if (ext === 'xls') {
    throw new Error('Legacy .xls format is not supported. Please save as .xlsx, .csv, .json, or .txt.');
  }

  if (ext === 'xlsx') {
    const sheetRows = await readSheet(file);
    if (!sheetRows || sheetRows.length === 0) {
      return {
        fileName: file.name,
        kind: 'document',
        items: [],
        contactsCount: 0,
        rawText: '',
      };
    }

    const firstRow = sheetRows[0].map((c) => normalizeHeader(String(c ?? '')));
    const hasHeader =
      firstRow.some((c) =>
        [
          'email',
          'email_address',
          'to',
          'to_email',
          'recipient',
          'subject',
          'subject_line',
          'body',
          'message',
          'personalized_message',
        ].includes(c),
      ) && !sheetRows[0].some((c) => EMAIL_FINDER_REGEX.test(String(c ?? '')));

    const records: Record<string, string>[] = [];
    if (hasHeader) {
      for (let r = 1; r < sheetRows.length; r++) {
        const obj: Record<string, string> = {};
        firstRow.forEach((hdr, idx) => {
          obj[hdr || `col_${idx}`] = String(sheetRows[r]?.[idx] ?? '').trim();
        });
        records.push(obj);
      }
    } else {
      for (const row of sheetRows) {
        const cells = row.map((c) => String(c ?? '').trim());
        const emailIdx = cells.findIndex((c) => EMAIL_FINDER_REGEX.test(c));
        if (emailIdx >= 0) {
          const rest = cells.filter((_, i) => i !== emailIdx);
          records.push({
            email: cells[emailIdx],
            first_name: rest.length >= 4 ? rest[0] : '',
            company: rest.length >= 4 ? rest[1] : '',
            subject: rest.length >= 4 ? rest[2] : rest[0] || '',
            body: rest.length >= 4 ? rest[3] : rest[1] || '',
          });
        }
      }
    }

    const parsed = rowsToPersonalizedItems(records);
    const previewLines = sheetRows
      .slice(0, 60)
      .map((r) => r.map((c) => String(c ?? '').trim()).join(' | '))
      .join('\n');

    return {
      fileName: file.name,
      kind:
        parsed.items.length > 0
          ? 'personalized_batch'
          : parsed.contactsCount > 0
            ? 'contacts'
            : 'document',
      items: parsed.items,
      contactsCount: parsed.contactsCount,
      rawText: previewLines.slice(0, 32000),
    };
  }

  const rawText = await file.text();
  const parsed = parsePersonalizedBatchFromText(rawText);
  return {
    fileName: file.name,
    kind:
      parsed.items.length > 0
        ? 'personalized_batch'
        : parsed.contactsCount > 0
          ? 'contacts'
          : 'document',
    items: parsed.items,
    contactsCount: parsed.contactsCount,
    rawText: rawText.slice(0, 32000),
  };
}
