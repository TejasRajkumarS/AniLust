/**
 * Client-side subtitle normalization and conversion to WebVTT.
 *
 * Anime streams commonly provide subtitles in ASS/SSA (`[Script Info]`) or SRT
 * format, which native HTML5 `<track>` elements ignore. Converting them in-browser
 * to WebVTT Blob URLs lets captions render natively across all browsers.
 */

const LANG_NAME_TO_CODE: Record<string, string> = {
  en: 'en',
  eng: 'en',
  english: 'en',
  es: 'es',
  sp: 'es',
  spa: 'es',
  spanish: 'es',
  pt: 'pt',
  po: 'pt',
  por: 'pt',
  portuguese: 'pt',
  fr: 'fr',
  fre: 'fr',
  fra: 'fr',
  french: 'fr',
  de: 'de',
  ge: 'de',
  ger: 'de',
  deu: 'de',
  german: 'de',
  it: 'it',
  ita: 'it',
  italian: 'it',
  ja: 'ja',
  jp: 'ja',
  jpn: 'ja',
  japanese: 'ja',
  ko: 'ko',
  kor: 'ko',
  korean: 'ko',
  zh: 'zh',
  ch: 'zh',
  chi: 'zh',
  zho: 'zh',
  chinese: 'zh',
  ar: 'ar',
  ara: 'ar',
  arabic: 'ar',
  ru: 'ru',
  rus: 'ru',
  russian: 'ru',
  th: 'th',
  tha: 'th',
  thai: 'th',
  id: 'id',
  ind: 'id',
  indonesian: 'id',
  vi: 'vi',
  vie: 'vi',
  vietnamese: 'vi',
  hi: 'hi',
  hin: 'hi',
  hindi: 'hi',
};

/**
 * Extracts a clean BCP-47 language code from messy upstream `lang`/`label`
 * strings such as `"ch (inese (Simplified))"` or `"en ((Crunchyroll))"`.
 */
export function normalizeSubtitleLang(rawLang?: string, rawLabel?: string): string {
  const candidates = [rawLang, rawLabel].filter(Boolean) as string[];
  for (const raw of candidates) {
    const cleaned = raw.trim().toLowerCase();
    // Direct token before spaces/parens (e.g. "en ((Crunchyroll))" -> "en")
    const prefix = cleaned.split(/[\s(]/)[0];
    if (LANG_NAME_TO_CODE[prefix]) return LANG_NAME_TO_CODE[prefix];
    // Full-word match inside label (e.g. "German (Germany)" -> "de")
    for (const [word, code] of Object.entries(LANG_NAME_TO_CODE)) {
      if (word.length > 2 && cleaned.includes(word)) return code;
    }
  }
  return 'en';
}

/** Formats an ASS timestamp (`H:MM:SS.cc` or `HH:MM:SS.mmm`) into `HH:MM:SS.mmm`. */
function parseAssTime(raw: string): { seconds: number; vtt: string } | null {
  const match = raw.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})[.,](\d{1,3})$/);
  if (!match) return null;
  const h = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const s = parseInt(match[3], 10);
  const frac = match[4];
  const ms = frac.length === 3 ? parseInt(frac, 10) : parseInt(frac.padEnd(2, '0'), 10) * 10;
  const totalSeconds = h * 3600 + m * 60 + s + ms / 1000;
  const vtt = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
  return { seconds: totalSeconds, vtt };
}

const NAMED_ENTITIES: Record<string, string> = {
  apos: "'",
  quot: '"',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  nbsp: ' ',
};

/** Decodes HTML entities that upstream WebVTT/SRT generators leave encoded (e.g. `&#39;`). */
export function decodeSubtitleEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (NAMED_ENTITIES[lower]) return NAMED_ENTITIES[lower];
    if (lower === 'amp') return '&';
    if (lower.startsWith('#x')) {
      const cp = parseInt(lower.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    if (lower.startsWith('#')) {
      const cp = parseInt(lower.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : full;
    }
    return full;
  });
}

function cleanAssText(rawText: string): { text: string; lineSetting: string } {
  // Alignment tags: top (\an7,8,9), middle (\an4,5,6), bottom (default)
  const isTopAligned = /\{[^}]*\\an[789]\b/.test(rawText);
  const isMidAligned = !isTopAligned && /\{[^}]*\\an[456]\b/.test(rawText);
  const lineSetting = isTopAligned ? ' line:10%' : isMidAligned ? ' line:50%' : '';

  // Strip ASS vector drawing mode segments (`{\p1}...{\p0}` or `{\p1}...` to end)
  let text = rawText.replace(/\{[^}]*\\p[1-9]\d*[^}]*\}[\s\S]*?(?=\{[^}]*\\p0[^}]*\}|$)/g, '');

  // Preserve italics / bold / underline when paired cleanly, strip all other override blocks
  text = text
    .replace(/\{\\i1\}/gi, '<i>')
    .replace(/\{\\i0\}/gi, '</i>')
    .replace(/\{\\b1\}/gi, '<b>')
    .replace(/\{\\b0\}/gi, '</b>')
    .replace(/\{\\u1\}/gi, '<u>')
    .replace(/\{\\u0\}/gi, '</u>')
    .replace(/\{[^}]*\}/g, '');

  text = decodeSubtitleEntities(
    text
      .replace(/\\N/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\h/g, ' ')
      .replace(/\r/g, '')
  ).trim();

  // Remove lines that are purely empty or residual formatting tags
  const strippedPlain = text.replace(/<\/?[ibu]>/g, '').trim();
  if (!strippedPlain) return { text: '', lineSetting };

  return { text, lineSetting };
}

function convertAssToWebVTT(assContent: string): string | null {
  const lines = assContent.split('\n');
  let inEvents = false;
  let formatCols: string[] = ['Layer', 'Start', 'End', 'Style', 'Name', 'MarginL', 'MarginR', 'MarginV', 'Effect', 'Text'];

  const cues: Array<{ startSec: number; startVtt: string; endVtt: string; text: string; settings: string }> = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('[')) {
      inEvents = /^\[Events\]$/i.test(line);
      continue;
    }
    if (!inEvents) continue;

    if (/^Format:/i.test(line)) {
      formatCols = line
        .slice(line.indexOf(':') + 1)
        .split(',')
        .map(col => col.trim().toLowerCase());
      continue;
    }

    if (!/^Dialogue:/i.test(line)) continue;

    const payload = line.slice(line.indexOf(':') + 1).trimStart();
    const parts: string[] = [];
    let startIdx = 0;
    const expectedCommas = formatCols.length - 1;

    for (let i = 0; i < expectedCommas; i++) {
      const comma = payload.indexOf(',', startIdx);
      if (comma === -1) break;
      parts.push(payload.slice(startIdx, comma));
      startIdx = comma + 1;
    }
    parts.push(payload.slice(startIdx));

    const startCol = formatCols.indexOf('start');
    const endCol = formatCols.indexOf('end');
    const textCol = formatCols.indexOf('text');
    if (startCol < 0 || endCol < 0 || textCol < 0) continue;

    const startParsed = parseAssTime(parts[startCol] || '');
    const endParsed = parseAssTime(parts[endCol] || '');
    if (!startParsed || !endParsed || endParsed.seconds <= startParsed.seconds) continue;

    const { text, lineSetting } = cleanAssText(parts[textCol] || '');
    if (!text) continue;

    cues.push({
      startSec: startParsed.seconds,
      startVtt: startParsed.vtt,
      endVtt: endParsed.vtt,
      text,
      settings: lineSetting,
    });
  }

  if (cues.length === 0) return null;

  cues.sort((a, b) => a.startSec - b.startSec);

  const body = cues
    .map(c => `${c.startVtt} --> ${c.endVtt}${c.settings}\n${c.text}`)
    .join('\n\n');

  return `WEBVTT\n\n${body}\n`;
}

function convertSrtToWebVTT(srtContent: string): string | null {
  const converted = decodeSubtitleEntities(srtContent)
    .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
    .trim();
  if (!/\d{2}:\d{2}:\d{2}\.\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}\.\d{3}/.test(converted)) {
    return null;
  }
  return `WEBVTT\n\n${converted}\n`;
}

/** Normalizes upstream WebVTT cue text (decodes entities, cleans VTT tags cleanly). */
function normalizeWebVtt(vttContent: string): string {
  const lines = vttContent.split('\n');
  const normalized = lines.map(line => {
    if (
      /^WEBVTT\b/i.test(line) ||
      /^\d{2,}:\d{2}(?::\d{2})?\.\d{3}\s*-->/.test(line) ||
      /^NOTE\b/i.test(line) ||
      /^STYLE\b/i.test(line)
    ) {
      return line;
    }
    return decodeSubtitleEntities(line);
  });
  return `${normalized.join('\n')}\n`;
}

/**
 * Converts WebVTT, ASS/SSA, or SRT subtitle payloads into a valid WebVTT string.
 * Returns `null` for non-dialogue files (e.g. thumbnail sprite VTTs) or unparseable text.
 */
export function convertSubtitleToWebVTT(rawText: string): string | null {
  const text = rawText.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!text) return null;

  // Detect WebVTT
  if (/^WEBVTT\b/i.test(text)) {
    // Reject thumbnail preview tracks (e.g. Mochi sends sprite sheets in subtitles[])
    if (/NOTE\s+This is a thumbnail VTT/i.test(text) || /#xywh=\d+,\d+,\d+,\d+/i.test(text)) {
      return null;
    }
    return normalizeWebVtt(text);
  }

  // Detect ASS / SSA
  if (/^\[Script Info\]/i.test(text) || /^\[Events\]/im.test(text) || /^Dialogue:/im.test(text)) {
    return convertAssToWebVTT(text);
  }

  // Detect SRT
  return convertSrtToWebVTT(text);
}

/** Picks the best default subtitle index (prefer non-forced English, else first non-thumbnail). */
export function pickDefaultSubtitleIndex(subtitles: Array<{ lang?: string; label?: string }>): number {
  if (subtitles.length === 0) return -1;
  const nonForcedEn = subtitles.findIndex(s => {
    const code = normalizeSubtitleLang(s.lang, s.label);
    const label = (s.label || s.lang || '').toLowerCase();
    return code === 'en' && !/\bforced\b/i.test(label) && !/\bthumbnail\b/i.test(label);
  });
  if (nonForcedEn >= 0) return nonForcedEn;

  const anyEn = subtitles.findIndex(s => normalizeSubtitleLang(s.lang, s.label) === 'en');
  if (anyEn >= 0) return anyEn;

  return 0;
}
