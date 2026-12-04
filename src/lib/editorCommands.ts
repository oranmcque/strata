import { EDITOR_LANGUAGES, type EditorLanguageId } from './syntaxHighlight';

export interface EditTransformResult {
  value: string;
  selStart: number;
  selEnd: number;
}

export interface SearchMatch {
  start: number;
  end: number;
}

export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export function getCursorLineCol(value: string, offset: number): {
  line: number;
  col: number;
  lineCount: number;
} {
  const clamped = Math.max(0, Math.min(offset, value.length));
  let line = 1;
  let lastNewline = -1;
  for (let i = 0; i < clamped; i++) {
    if (value.charCodeAt(i) === 10) {
      line++;
      lastNewline = i;
    }
  }
  let lineCount = line;
  for (let i = clamped; i < value.length; i++) {
    if (value.charCodeAt(i) === 10) lineCount++;
  }
  return {
    line,
    col: clamped - lastNewline,
    lineCount,
  };
}

export function getOffsetForLineCol(value: string, targetLine: number, targetCol = 1): number {
  const lines = value.split('\n');
  const clampedLine = Math.max(1, Math.min(targetLine, lines.length));
  let offset = 0;
  for (let i = 0; i < clampedLine - 1; i++) {
    offset += lines[i].length + 1;
  }
  const lineText = lines[clampedLine - 1] ?? '';
  const clampedCol = Math.max(0, Math.min(targetCol - 1, lineText.length));
  return offset + clampedCol;
}

function getSelectedLineBounds(value: string, selStart: number, selEnd: number) {
  const lineStart = value.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const effectiveEnd = selEnd > selStart && value[selEnd - 1] === '\n' ? selEnd - 1 : selEnd;
  const nextNewline = value.indexOf('\n', effectiveEnd);
  const lineEnd = nextNewline === -1 ? value.length : nextNewline;
  return { lineStart, lineEnd };
}

export function applyIndent(
  value: string,
  selStart: number,
  selEnd: number,
  tabSize: number,
  outdent: boolean
): EditTransformResult {
  const indentUnit = ' '.repeat(tabSize);

  // Single caret indent: insert spaces directly
  if (!outdent && selStart === selEnd) {
    const next = value.slice(0, selStart) + indentUnit + value.slice(selEnd);
    return { value: next, selStart: selStart + indentUnit.length, selEnd: selStart + indentUnit.length };
  }

  const { lineStart, lineEnd } = getSelectedLineBounds(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split('\n');

  let firstDelta = 0;
  let totalDelta = 0;

  const updated = lines.map((ln, idx) => {
    if (!outdent) {
      if (idx === 0) firstDelta = indentUnit.length;
      totalDelta += indentUnit.length;
      return indentUnit + ln;
    }

    let removed = 0;
    if (ln.startsWith('\t')) {
      removed = 1;
    } else {
      while (removed < tabSize && ln[removed] === ' ') removed++;
    }
    if (idx === 0) firstDelta = -removed;
    totalDelta -= removed;
    return ln.slice(removed);
  });

  const next = value.slice(0, lineStart) + updated.join('\n') + value.slice(lineEnd);
  const nextStart = Math.max(lineStart, selStart + firstDelta);
  const nextEnd = Math.max(nextStart, selEnd + totalDelta);

  return { value: next, selStart: nextStart, selEnd: nextEnd };
}

export function applyAutoIndentEnter(
  value: string,
  selStart: number,
  selEnd: number,
  tabSize: number
): EditTransformResult {
  const lineStart = value.lastIndexOf('\n', Math.max(0, selStart - 1)) + 1;
  const beforeCursorOnLine = value.slice(lineStart, selStart);
  const indentMatch = beforeCursorOnLine.match(/^[\t ]*/);
  const baseIndent = indentMatch ? indentMatch[0] : '';
  const trimmedBefore = beforeCursorOnLine.trimEnd();
  const afterChar = value[selEnd] ?? '';

  const indentUnit = ' '.repeat(tabSize);
  const opensBlock =
    trimmedBefore.endsWith('{') ||
    trimmedBefore.endsWith('[') ||
    trimmedBefore.endsWith('(') ||
    trimmedBefore.endsWith(':') ||
    /\b(?:then|do|else)$/.test(trimmedBefore);

  const isMatchingPair =
    (trimmedBefore.endsWith('{') && afterChar === '}') ||
    (trimmedBefore.endsWith('[') && afterChar === ']') ||
    (trimmedBefore.endsWith('(') && afterChar === ')');

  if (isMatchingPair) {
    const inner = `\n${baseIndent}${indentUnit}`;
    const closing = `\n${baseIndent}`;
    const next = value.slice(0, selStart) + inner + closing + value.slice(selEnd);
    const caret = selStart + inner.length;
    return { value: next, selStart: caret, selEnd: caret };
  }

  const nextIndent = opensBlock ? baseIndent + indentUnit : baseIndent;
  const insertion = `\n${nextIndent}`;
  const next = value.slice(0, selStart) + insertion + value.slice(selEnd);
  const caret = selStart + insertion.length;
  return { value: next, selStart: caret, selEnd: caret };
}

export function applyToggleComment(
  value: string,
  selStart: number,
  selEnd: number,
  language: EditorLanguageId
): EditTransformResult | null {
  const commentCfg = EDITOR_LANGUAGES[language].lineComment;
  if (!commentCfg) return null;

  const { prefix, suffix = '' } = commentCfg;
  const prefixTrim = prefix.trimEnd();
  const suffixTrim = suffix.trimStart();

  const { lineStart, lineEnd } = getSelectedLineBounds(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);
  const lines = block.split('\n');

  const nonEmpty = lines.filter((l) => l.trim().length > 0);
  const allCommented =
    nonEmpty.length > 0 &&
    nonEmpty.every((l) => {
      const t = l.trim();
      return t.startsWith(prefixTrim) && (!suffixTrim || t.endsWith(suffixTrim));
    });

  let firstDelta = 0;
  let totalDelta = 0;

  const updated = lines.map((ln, idx) => {
    if (ln.trim().length === 0) return ln;
    const leadMatch = ln.match(/^[\t ]*/);
    const lead = leadMatch ? leadMatch[0] : '';
    const body = ln.slice(lead.length);

    if (allCommented) {
      let nextBody = body.startsWith(prefix) ? body.slice(prefix.length) : body.slice(prefixTrim.length);
      if (suffixTrim) {
        if (nextBody.endsWith(suffix)) {
          nextBody = nextBody.slice(0, -suffix.length);
        } else if (nextBody.endsWith(suffixTrim)) {
          nextBody = nextBody.slice(0, -suffixTrim.length);
        }
      }
      const nextLine = lead + nextBody;
      const delta = nextLine.length - ln.length;
      if (idx === 0) firstDelta = delta;
      totalDelta += delta;
      return nextLine;
    }

    const nextLine = `${lead}${prefix}${body}${suffix}`;
    const delta = nextLine.length - ln.length;
    if (idx === 0) firstDelta = delta;
    totalDelta += delta;
    return nextLine;
  });

  const next = value.slice(0, lineStart) + updated.join('\n') + value.slice(lineEnd);
  const nextStart = Math.max(lineStart, selStart + firstDelta);
  const nextEnd = Math.max(nextStart, selEnd + totalDelta);
  return { value: next, selStart: nextStart, selEnd: nextEnd };
}

export function applyMoveLines(
  value: string,
  selStart: number,
  selEnd: number,
  direction: -1 | 1
): EditTransformResult | null {
  const { lineStart, lineEnd } = getSelectedLineBounds(value, selStart, selEnd);
  const block = value.slice(lineStart, lineEnd);

  if (direction === -1) {
    if (lineStart === 0) return null;
    const prevLineStart = value.lastIndexOf('\n', lineStart - 2) + 1;
    const prevLine = value.slice(prevLineStart, lineStart - 1);
    const next = value.slice(0, prevLineStart) + block + '\n' + prevLine + value.slice(lineEnd);
    const shift = -(prevLine.length + 1);
    return { value: next, selStart: selStart + shift, selEnd: selEnd + shift };
  }

  if (lineEnd >= value.length) return null;
  const nextLineEndIdx = value.indexOf('\n', lineEnd + 1);
  const nextLineEnd = nextLineEndIdx === -1 ? value.length : nextLineEndIdx;
  const nextLine = value.slice(lineEnd + 1, nextLineEnd);
  const next = value.slice(0, lineStart) + nextLine + '\n' + block + value.slice(nextLineEnd);
  const shift = nextLine.length + 1;
  return { value: next, selStart: selStart + shift, selEnd: selEnd + shift };
}

export function applyDuplicateSelectionOrLine(
  value: string,
  selStart: number,
  selEnd: number
): EditTransformResult {
  if (selStart !== selEnd) {
    const selected = value.slice(selStart, selEnd);
    const next = value.slice(0, selEnd) + selected + value.slice(selEnd);
    return { value: next, selStart: selEnd, selEnd: selEnd + selected.length };
  }

  const { lineStart, lineEnd } = getSelectedLineBounds(value, selStart, selEnd);
  const line = value.slice(lineStart, lineEnd);
  const next = value.slice(0, lineEnd) + '\n' + line + value.slice(lineEnd);
  const shift = line.length + 1;
  return { value: next, selStart: selStart + shift, selEnd: selEnd + shift };
}

export function selectWordAtCursor(value: string, pos: number): { start: number; end: number } | null {
  const isWord = (c: string) => /[A-Za-z0-9_$-]/.test(c);
  let start = pos;
  let end = pos;
  while (start > 0 && isWord(value[start - 1])) start--;
  while (end < value.length && isWord(value[end])) end++;
  if (start === end) return null;
  return { start, end };
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function findAllMatches(
  value: string,
  query: string,
  options: SearchOptions
): { matches: SearchMatch[]; error: string | null } {
  if (!query) return { matches: [], error: null };

  try {
    let pattern = options.regex ? query : escapeRegExp(query);
    if (options.wholeWord) {
      pattern = `\\b(?:${pattern})\\b`;
    }
    const flags = options.caseSensitive ? 'g' : 'gi';
    const re = new RegExp(pattern, flags);
    const matches: SearchMatch[] = [];
    const MAX_MATCHES = 5000;

    let m: RegExpExecArray | null;
    while ((m = re.exec(value)) !== null) {
      if (m[0].length === 0) {
        re.lastIndex++;
        continue;
      }
      matches.push({ start: m.index, end: m.index + m[0].length });
      if (matches.length >= MAX_MATCHES) break;
    }

    return { matches, error: null };
  } catch (err) {
    return {
      matches: [],
      error: err instanceof Error ? err.message : 'Invalid regular expression',
    };
  }
}
