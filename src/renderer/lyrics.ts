export interface LyricWord {
  time: number;
  end: number;
  /** Includes the trailing space, if the word has one. */
  text: string;
}

export interface LyricLine {
  time: number;
  end: number;
  text: string;
  /** Always filled: real word timings when the source has them, otherwise spread evenly over the line. */
  words: LyricWord[];
  /** Sung by a second voice: shown on the right. */
  right?: boolean;
  /** Background vocals: shown smaller under the line they belong to. */
  background?: boolean;
}

/**
 * - `word`: each word has its own timing
 * - `line`: each line has a start time
 * - `static`: text only, nothing to follow
 */
export type LyricKind = 'word' | 'line' | 'static' | 'none';

export interface Lyrics {
  kind: LyricKind;
  lines: LyricLine[];
}

export const NO_LYRICS: Lyrics = { kind: 'none', lines: [] };

const LINE_STAMP = /\[(\d+):(\d+(?:[.:]\d+)?)\]/g;
const WORD_STAMP = /<(\d+):(\d+(?:\.\d+)?)>/g;
const seconds = (minutes: string, rest: string) => Number(minutes) * 60 + Number(rest.replace(':', '.'));

/** Spreads a line's words over its duration, weighted by length, for sources without word timing. */
function spreadWords(text: string, time: number, end: number): LyricWord[] {
  const tokens = text.match(/\S+\s*/g) ?? [];
  const total = tokens.reduce((sum, token) => sum + token.length, 0) || 1;
  let at = time;
  return tokens.map((token) => {
    const length = ((end - time) * token.length) / total;
    const word = { time: at, end: at + length, text: token };
    at += length;
    return word;
  });
}

/** A guess at how long a line takes to sing when the source only gives its start. */
const singTime = (text: string) => Math.max(1.8, text.split(/\s+/).length * 0.45 + 0.8);

interface RawLine {
  time: number;
  text: string;
  /** Inline word stamps, if the line had any. */
  words: { time: number; text: string }[] | null;
}

/** Parses LRC (including the enhanced, word-stamped variant). Untimed text comes back as `static`. */
export function parseLyrics(source: string | null): Lyrics {
  if (!source?.trim()) return NO_LYRICS;

  const raw: RawLine[] = [];
  const plain: string[] = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const times: number[] = [];
    let end = 0;
    LINE_STAMP.lastIndex = 0;
    for (let m = LINE_STAMP.exec(rawLine); m && m.index === end; m = LINE_STAMP.exec(rawLine)) {
      times.push(seconds(m[1], m[2]));
      end = LINE_STAMP.lastIndex;
    }
    const body = rawLine.slice(end);
    if (!times.length) {
      // Metadata tags like [ar:...] are not lyrics.
      if (!/^\s*\[[a-z#]+:.*\]\s*$/i.test(body)) plain.push(body.trim());
      continue;
    }

    let words: RawLine['words'] = null;
    const stamps = [...body.matchAll(WORD_STAMP)];
    if (stamps.length) {
      const stamped: NonNullable<RawLine['words']> = [];
      const lead = body.slice(0, stamps[0].index);
      if (lead.trim()) stamped.push({ time: times[0], text: lead });
      stamps.forEach((stamp, n) => {
        const text = body.slice(stamp.index + stamp[0].length, stamps[n + 1]?.index ?? body.length);
        if (text.trim()) stamped.push({ time: seconds(stamp[1], stamp[2]), text });
      });
      words = stamped;
    }
    const text = body.replace(WORD_STAMP, '').trim();
    for (const time of times) {
      // Word stamps belong to the first timestamp only; a repeated line falls back to even spreading.
      raw.push({ time, text, words: time === times[0] ? words : null });
    }
  }

  if (!raw.length) {
    const text = plain.join('\n').trim();
    if (!text) return NO_LYRICS;
    return {
      kind: 'static',
      lines: text.split('\n').map((line) => ({ time: 0, end: 0, text: line, words: [] })),
    };
  }

  raw.sort((a, b) => a.time - b.time);
  const lines: LyricLine[] = [];
  let wordTimed = false;
  raw.forEach((line, n) => {
    if (!line.text) return; // a blank timed line only marks where the previous one ends
    const next = raw[n + 1]?.time ?? Infinity;
    if (line.words?.length) {
      wordTimed = true;
      const words = line.words.map((word, k, all) => {
        const until = all[k + 1]?.time ?? Math.min(next, word.time + Math.max(0.4, word.text.length * 0.12));
        return { time: word.time, end: Math.max(word.time, until), text: word.text };
      });
      lines.push({ time: line.time, end: words[words.length - 1].end, text: line.text, words });
    } else {
      const end = Math.min(next, line.time + singTime(line.text));
      lines.push({ time: line.time, end, text: line.text, words: spreadWords(line.text, line.time, end) });
    }
  });
  return { kind: wordTimed ? 'word' : 'line', lines };
}

/** TTML clock values: `1:02.5`, `00:01:02.500`, `62.5s` or `62.5`. */
function ttmlTime(value: string | null): number {
  if (!value) return NaN;
  const text = value.trim().replace(/s$/, '');
  return text.split(':').reduce((total, part) => total * 60 + Number(part), 0);
}

/** Parses a TTML lyrics file: word timings, second voices and background vocals. */
export function parseTtml(source: string | null): Lyrics {
  if (!source?.trim()) return NO_LYRICS;
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) return NO_LYRICS;

  const lines: LyricLine[] = [];
  let firstVoice: string | null = null;
  let wordTimed = false;

  /** Reads the timed spans directly inside `parent` into one line. */
  const readLine = (parent: Element, fallbackTime: number, fallbackEnd: number): LyricLine | null => {
    const words: LyricWord[] = [];
    for (const node of parent.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        // Whitespace between spans is the space after the previous word.
        if (words.length && /\s/.test(node.textContent ?? '') && !/\s$/.test(words[words.length - 1].text)) {
          words[words.length - 1].text += ' ';
        }
        continue;
      }
      const span = node as Element;
      if (span.getAttribute('ttm:role') === 'x-bg') continue; // read separately as its own line
      const time = ttmlTime(span.getAttribute('begin'));
      const text = span.textContent ?? '';
      if (Number.isNaN(time) || !text.trim()) continue;
      const end = ttmlTime(span.getAttribute('end'));
      words.push({ time, end: Number.isNaN(end) ? time + 0.4 : end, text });
    }
    if (words.length) {
      wordTimed = true;
      const text = words.map((word) => word.text).join('').trim();
      return { time: words[0].time, end: words[words.length - 1].end, text, words };
    }
    const text = [...parent.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join('')
      .trim();
    if (!text || Number.isNaN(fallbackTime)) return null;
    const end = Number.isNaN(fallbackEnd) ? fallbackTime + singTime(text) : fallbackEnd;
    return { time: fallbackTime, end, text, words: spreadWords(text, fallbackTime, end) };
  };

  for (const p of doc.getElementsByTagName('p')) {
    const begin = ttmlTime(p.getAttribute('begin'));
    const end = ttmlTime(p.getAttribute('end'));
    const voice = p.getAttribute('ttm:agent');
    firstVoice ??= voice;
    const right = voice !== null && voice !== firstVoice;

    const line = readLine(p, begin, end);
    if (line) lines.push({ ...line, right });
    for (const child of p.children) {
      if (child.getAttribute('ttm:role') !== 'x-bg') continue;
      const background = readLine(child, ttmlTime(child.getAttribute('begin')), ttmlTime(child.getAttribute('end')));
      if (!background) continue;
      background.text = background.text.replace(/^\(|\)$/g, '');
      lines.push({ ...background, right, background: true });
    }
  }

  if (!lines.length) return NO_LYRICS;
  lines.sort((a, b) => a.time - b.time);
  return { kind: wordTimed ? 'word' : 'line', lines };
}

/** Index of the last line that has started by `time`, or -1 before the first one. */
export function lineAt(lines: { time: number }[], time: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid].time <= time) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}
