import { readSheet } from 'read-excel-file/browser';
import { Contact } from '../types/outreach';

const EMAIL_REGEX = /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/;

export interface ParseContactsResult {
  validContacts: Contact[];
  duplicatesRemoved: number;
  invalidSyntaxCount: number;
  dncSkippedCount: number;
  totalProcessed: number;
}

export function isValidEmail(email: string): boolean {
  return EMAIL_REGEX.test(email.trim());
}

export function renderTemplateVariables(
  template: string,
  contact: Pick<Contact, 'first_name' | 'company' | 'website' | 'custom_1' | 'email'> & {
    offer?: string;
    offerSubject?: string;
  },
): string {
  return template
    .replace(/\{first_name\}/gi, contact.first_name || 'there')
    .replace(/\{company\}/gi, contact.company || 'your team')
    .replace(/\{website\}/gi, contact.website || '')
    .replace(/\{custom_1\}/gi, contact.custom_1 || '')
    .replace(/\{offer\}/gi, contact.offer || contact.custom_1 || '')
    .replace(/\{offer_subject\}/gi, contact.offerSubject || '')
    .replace(/\{email\}/gi, contact.email || '');
}

function inferNameFromEmail(email: string): string {
  const local = email.split('@')[0] || '';
  const cleaned = local.split(/[._+-]/)[0] || '';
  if (!cleaned || cleaned.length < 2) return 'there';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1).toLowerCase();
}

function inferCompanyFromEmail(email: string): string {
  const domain = email.split('@')[1] || '';
  const base = domain.split('.')[0] || '';
  if (!base || ['gmail', 'yahoo', 'outlook', 'hotmail', 'icloud', 'proton'].includes(base.toLowerCase())) {
    return 'your team';
  }
  return base.charAt(0).toUpperCase() + base.slice(1);
}

function splitCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if ((ch === ',' || ch === '\t' || ch === ';') && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

function normalizeRowsToContacts(
  rows: Record<string, string>[],
  existingEmails: Set<string>,
  dncEmails: Set<string>,
  sourceLabel: string,
): ParseContactsResult {
  const seen = new Set<string>(Array.from(existingEmails).map((e) => e.toLowerCase()));
  const validContacts: Contact[] = [];
  let duplicatesRemoved = 0;
  let invalidSyntaxCount = 0;
  let dncSkippedCount = 0;

  for (const row of rows) {
    const entries = Object.entries(row).reduce<Record<string, string>>((acc, [k, v]) => {
      acc[k.trim().toLowerCase().replace(/\s+/g, '_')] = String(v ?? '').trim();
      return acc;
    }, {});

    const rawEmail =
      entries.email ||
      entries.email_address ||
      entries.work_email ||
      entries.e_mail ||
      Object.values(entries).find((val) => val.includes('@')) ||
      '';

    const email = rawEmail.toLowerCase().trim();
    if (!email) {
      invalidSyntaxCount++;
      continue;
    }
    if (!isValidEmail(email)) {
      invalidSyntaxCount++;
      continue;
    }
    if (dncEmails.has(email)) {
      dncSkippedCount++;
      continue;
    }
    if (seen.has(email)) {
      duplicatesRemoved++;
      continue;
    }

    seen.add(email);

    const first_name =
      entries.first_name || entries.firstname || entries.name?.split(' ')[0] || inferNameFromEmail(email);
    const last_name = entries.last_name || entries.lastname || entries.name?.split(' ').slice(1).join(' ') || '';
    const company = entries.company || entries.organization || entries.company_name || inferCompanyFromEmail(email);
    const website =
      entries.website ||
      entries.url ||
      entries.domain ||
      (email.split('@')[1] ? `https://${email.split('@')[1]}` : '');
    const custom_1 = entries.custom_1 || entries.custom || entries.note || entries.role || '';
    const industry = entries.industry || 'B2B SaaS';
    const location = entries.location || entries.city || 'Remote';

    validContacts.push({
      id: `cnt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      email,
      first_name,
      last_name,
      company,
      website,
      custom_1,
      lead_source: sourceLabel,
      industry,
      location,
      enriched_data: {
        imported_via: sourceLabel,
        domain: email.split('@')[1] || '',
      },
      status: 'active',
      createdAt: new Date().toISOString(),
    });
  }

  return {
    validContacts,
    duplicatesRemoved,
    invalidSyntaxCount,
    dncSkippedCount,
    totalProcessed: rows.length,
  };
}

export function parseRawTextContacts(
  rawText: string,
  existingEmails: Set<string>,
  dncEmails: Set<string>,
  sourceLabel = 'Raw Paste / CSV',
): ParseContactsResult {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  if (lines.length === 0) {
    return {
      validContacts: [],
      duplicatesRemoved: 0,
      invalidSyntaxCount: 0,
      dncSkippedCount: 0,
      totalProcessed: 0,
    };
  }

  const firstCells = splitCsvLine(lines[0]).map((c) => c.toLowerCase());
  const looksLikeHeader =
    firstCells.some((c) => ['email', 'email_address', 'first_name', 'firstname', 'company', 'website'].includes(c)) &&
    !firstCells.some((c) => c.includes('@'));

  const rows: Record<string, string>[] = [];

  if (looksLikeHeader) {
    const headers = firstCells;
    for (let i = 1; i < lines.length; i++) {
      const cells = splitCsvLine(lines[i]);
      const obj: Record<string, string> = {};
      headers.forEach((h, idx) => {
        obj[h || `col_${idx}`] = cells[idx] ?? '';
      });
      rows.push(obj);
    }
  } else {
    for (const line of lines) {
      const cells = splitCsvLine(line);
      if (cells.length === 1) {
        rows.push({ email: cells[0] });
      } else {
        const emailIdx = cells.findIndex((c) => c.includes('@'));
        if (emailIdx >= 0) {
          rows.push({
            email: cells[emailIdx],
            first_name: cells[emailIdx === 0 ? 1 : 0] ?? '',
            company: cells[2] ?? '',
            website: cells[3] ?? '',
            custom_1: cells[4] ?? '',
          });
        } else {
          rows.push({ email: cells[0] });
        }
      }
    }
  }

  return normalizeRowsToContacts(rows, existingEmails, dncEmails, sourceLabel);
}

export async function parseSpreadsheetFile(
  file: File,
  existingEmails: Set<string>,
  dncEmails: Set<string>,
): Promise<ParseContactsResult> {
  const ext = file.name.split('.').pop()?.toLowerCase() || '';
  if (ext === 'txt' || ext === 'csv') {
    const text = await file.text();
    return parseRawTextContacts(text, existingEmails, dncEmails, `File: ${file.name}`);
  }

  if (ext === 'xls') {
    throw new Error('Legacy .xls binary format is not supported. Please save as .xlsx or .csv.');
  }

  const sheetRows = await readSheet(file);
  if (!sheetRows || sheetRows.length === 0) {
    return {
      validContacts: [],
      duplicatesRemoved: 0,
      invalidSyntaxCount: 0,
      dncSkippedCount: 0,
      totalProcessed: 0,
    };
  }

  const firstRow = sheetRows[0].map((cell) => String(cell ?? '').trim().toLowerCase());
  const looksLikeHeader =
    firstRow.some((c) => ['email', 'email_address', 'first_name', 'firstname', 'company', 'website'].includes(c)) &&
    !firstRow.some((c) => c.includes('@'));

  const jsonRows: Record<string, string>[] = [];
  if (looksLikeHeader) {
    for (let r = 1; r < sheetRows.length; r++) {
      const cells = sheetRows[r];
      const obj: Record<string, string> = {};
      firstRow.forEach((hdr, idx) => {
        obj[hdr || `col_${idx}`] = String(cells[idx] ?? '').trim();
      });
      jsonRows.push(obj);
    }
  } else {
    for (const cells of sheetRows) {
      const strCells = cells.map((c) => String(c ?? '').trim());
      const emailIdx = strCells.findIndex((c) => c.includes('@'));
      if (emailIdx >= 0) {
        jsonRows.push({
          email: strCells[emailIdx],
          first_name: strCells[emailIdx === 0 ? 1 : 0] ?? '',
          company: strCells[2] ?? '',
          website: strCells[3] ?? '',
          custom_1: strCells[4] ?? '',
        });
      } else {
        jsonRows.push({ email: strCells[0] ?? '' });
      }
    }
  }

  return normalizeRowsToContacts(jsonRows, existingEmails, dncEmails, `Excel: ${file.name}`);
}
