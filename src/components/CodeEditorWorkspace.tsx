import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CornerDownLeft,
  Download,
  FileCode2,
  FolderOpen,
  Info,
  Lock,
  Plus,
  Redo2,
  Replace,
  Save,
  Search,
  Undo2,
  WrapText,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  applyAutoIndentEnter,
  applyDuplicateSelectionOrLine,
  applyIndent,
  applyMoveLines,
  applyToggleComment,
  findAllMatches,
  getCursorLineCol,
  getOffsetForLineCol,
  selectWordAtCursor,
  type SearchMatch,
} from '../lib/editorCommands';
import { formatBytes } from '../lib/format';
import {
  EDITOR_LANGUAGE_LIST,
  MAX_HIGHLIGHT_CHARS,
  MAX_HIGHLIGHT_LINES,
  TOKEN_CLASSES,
  tokenizeDocument,
  type EditorLanguageId,
  type SyntaxToken,
} from '../lib/syntaxHighlight';
import type { FileEntry } from '../types';
import { FileGlyph } from './FileGlyph';

export interface EditorHistorySnapshot {
  content: string;
  selStart: number;
  selEnd: number;
}

export interface EditorTab {
  key: string;
  entry: FileEntry;
  readOnly: boolean;
  locationLabel: string;
  content: string;
  originalContent: string;
  sha256: string | null;
  language: EditorLanguageId;
  loading: boolean;
  saving: boolean;
  error: string | null;
  savedFlash: boolean;
  history: EditorHistorySnapshot[];
  historyIndex: number;
  selStart: number;
  selEnd: number;
  scrollTop: number;
  scrollLeft: number;
}

interface CodeEditorWorkspaceProps {
  tabs: EditorTab[];
  activeTabKey: string | null;
  activeLocationId: string;
  activeLocationLabel: string;
  humanReadableSizes: boolean;
  onSelectTab: (key: string) => void;
  onCloseTab: (key: string) => void;
  onUpdateTab: (key: string, updater: (tab: EditorTab) => EditorTab) => void;
  onSaveTab: (key: string) => Promise<boolean>;
  onSaveAll: () => Promise<void>;
  onOpenEntryInTab: (entry: FileEntry) => void;
  onInspectEntry: (entry: FileEntry) => void;
  onBackToFiles: () => void;
  onNewFileClick: () => void;
}

const LINE_HEIGHT_PX = 22;
const MAX_HISTORY = 200;

interface LineMatchSlice {
  start: number;
  end: number;
  isActive: boolean;
}

function renderHighlightedLine(
  tokens: SyntaxToken[],
  lineMatches: LineMatchSlice[]
) {
  if (tokens.length === 0) {
    return '\u200b';
  }

  if (lineMatches.length === 0) {
    return tokens.map((tok, i) => (
      <span key={i} className={TOKEN_CLASSES[tok.kind]}>
        {tok.text}
      </span>
    ));
  }

  // Split tokens cleanly across search match boundaries without altering layout widths
  const out: React.ReactNode[] = [];
  let offset = 0;
  let matchIdx = 0;
  let keyCounter = 0;

  for (const tok of tokens) {
    let tokPos = 0;
    const tokLen = tok.text.length;
    const tokEnd = offset + tokLen;

    while (matchIdx < lineMatches.length && lineMatches[matchIdx].end <= offset) {
      matchIdx++;
    }

    let localMatchIdx = matchIdx;
    while (tokPos < tokLen) {
      const absPos = offset + tokPos;
      const m = lineMatches[localMatchIdx];

      if (!m || m.start >= tokEnd) {
        out.push(
          <span key={keyCounter++} className={TOKEN_CLASSES[tok.kind]}>
            {tok.text.slice(tokPos)}
          </span>
        );
        break;
      }

      if (absPos < m.start) {
        const chunkEnd = Math.min(tokLen, m.start - offset);
        out.push(
          <span key={keyCounter++} className={TOKEN_CLASSES[tok.kind]}>
            {tok.text.slice(tokPos, chunkEnd)}
          </span>
        );
        tokPos = chunkEnd;
        continue;
      }

      const chunkEnd = Math.min(tokLen, m.end - offset);
      out.push(
        <mark
          key={keyCounter++}
          className={`${TOKEN_CLASSES[tok.kind]} rounded-[2px] ${
            m.isActive
              ? 'bg-amber-400/55 dark:bg-amber-400/45'
              : 'bg-amber-300/30 dark:bg-amber-300/20'
          }`}
        >
          {tok.text.slice(tokPos, chunkEnd)}
        </mark>
      );
      tokPos = chunkEnd;
      if (offset + tokPos >= m.end) {
        localMatchIdx++;
      }
    }

    offset = tokEnd;
  }

  return out;
}

export function CodeEditorWorkspace({
  tabs,
  activeTabKey,
  activeLocationId,
  activeLocationLabel,
  humanReadableSizes,
  onSelectTab,
  onCloseTab,
  onUpdateTab,
  onSaveTab,
  onSaveAll,
  onOpenEntryInTab,
  onInspectEntry,
  onBackToFiles,
  onNewFileClick,
}: CodeEditorWorkspaceProps) {
  const activeTab = useMemo(
    () => tabs.find((t) => t.key === activeTabKey) ?? tabs[0] ?? null,
    [tabs, activeTabKey]
  );

  // Editor preferences
  const [wordWrap, setWordWrap] = useState(true);
  const [tabSize, setTabSize] = useState<2 | 4>(2);

  // Find & Replace UI state
  const [findOpen, setFindOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [findQuery, setFindQuery] = useState('');
  const [replaceValue, setReplaceValue] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  // Go to Line state
  const [gotoOpen, setGotoOpen] = useState(false);
  const [gotoInput, setGotoInput] = useState('');

  // Quick Open (Ctrl/Cmd+P) state
  const [quickOpenVisible, setQuickOpenVisible] = useState(false);
  const [quickOpenQuery, setQuickOpenQuery] = useState('');
  const [quickOpenEntries, setQuickOpenEntries] = useState<FileEntry[]>([]);
  const [quickOpenLoading, setQuickOpenLoading] = useState(false);
  const [quickOpenIdx, setQuickOpenIdx] = useState(0);

  // Unsaved tab close confirmation
  const [pendingCloseKey, setPendingCloseKey] = useState<string | null>(null);

  // Refs for direct zero-re-render scroll & selection sync
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLDivElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const gotoInputRef = useRef<HTMLInputElement | null>(null);
  const quickOpenInputRef = useRef<HTMLInputElement | null>(null);
  const lastHistoryPushRef = useRef<number>(0);

  const dirtyTabsCount = useMemo(
    () => tabs.filter((t) => !t.readOnly && t.content !== t.originalContent).length,
    [tabs]
  );

  const isDirty = Boolean(activeTab && !activeTab.readOnly && activeTab.content !== activeTab.originalContent);
  const canUndo = Boolean(activeTab && !activeTab.readOnly && activeTab.historyIndex > 0);
  const canRedo = Boolean(
    activeTab && !activeTab.readOnly && activeTab.historyIndex < activeTab.history.length - 1
  );

  // Restore scroll & selection when switching active tab
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta || !activeTab || activeTab.loading) return;
    ta.scrollTop = activeTab.scrollTop;
    ta.scrollLeft = activeTab.scrollLeft;
    if (preRef.current) {
      preRef.current.scrollTop = activeTab.scrollTop;
      preRef.current.scrollLeft = activeTab.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = activeTab.scrollTop;
    }
    requestAnimationFrame(() => {
      if (!textareaRef.current) return;
      textareaRef.current.setSelectionRange(activeTab.selStart, activeTab.selEnd);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab?.key, activeTab?.loading]);

  // Tokenize document lines (memoized per content + language)
  const tokenizedLines = useMemo(() => {
    if (!activeTab) return [];
    return tokenizeDocument(activeTab.content, activeTab.language);
  }, [activeTab?.content, activeTab?.language]);

  const rawLines = useMemo(() => {
    if (!activeTab) return [];
    return activeTab.content.split('\n');
  }, [activeTab?.content]);

  const isLargePlainFallback = Boolean(
    activeTab &&
      activeTab.language !== 'plain' &&
      (rawLines.length > MAX_HIGHLIGHT_LINES || activeTab.content.length > MAX_HIGHLIGHT_CHARS)
  );

  // Search matches across active document
  const searchResult = useMemo(() => {
    if (!activeTab || !findOpen || !findQuery) {
      return { matches: [] as SearchMatch[], error: null as string | null };
    }
    return findAllMatches(activeTab.content, findQuery, {
      caseSensitive,
      wholeWord,
      regex: useRegex,
    });
  }, [activeTab?.content, findOpen, findQuery, caseSensitive, wholeWord, useRegex]);

  const matches = searchResult.matches;

  // Clamp activeMatchIdx whenever matches change
  useEffect(() => {
    if (matches.length === 0) {
      setActiveMatchIdx(0);
    } else if (activeMatchIdx >= matches.length) {
      setActiveMatchIdx(0);
    }
  }, [matches.length, activeMatchIdx]);

  // Map global match ranges onto per-line match slices for O(1) lookup while rendering lines
  const matchesByLine = useMemo(() => {
    const map = new Map<number, LineMatchSlice[]>();
    if (!activeTab || matches.length === 0) return map;

    const lineStarts: number[] = [];
    let pos = 0;
    for (let i = 0; i < rawLines.length; i++) {
      lineStarts.push(pos);
      pos += rawLines[i].length + 1;
    }

    let lineCursor = 0;
    for (let mIdx = 0; mIdx < matches.length; mIdx++) {
      const m = matches[mIdx];
      const isActive = mIdx === activeMatchIdx;
      while (lineCursor + 1 < lineStarts.length && lineStarts[lineCursor + 1] <= m.start) {
        lineCursor++;
      }
      let ln = lineCursor;
      while (ln < lineStarts.length) {
        const lStart = lineStarts[ln];
        const lEnd = lStart + rawLines[ln].length;
        if (m.end <= lStart) break;
        const sliceStart = Math.max(0, m.start - lStart);
        const sliceEnd = Math.min(rawLines[ln].length, m.end - lStart);
        if (sliceEnd > sliceStart) {
          const arr = map.get(ln) ?? [];
          arr.push({ start: sliceStart, end: sliceEnd, isActive });
          map.set(ln, arr);
        }
        if (m.end <= lEnd + 1) break;
        ln++;
      }
    }
    return map;
  }, [activeTab, matches, activeMatchIdx, rawLines]);

  // Cursor line & column
  const cursorInfo = useMemo(() => {
    if (!activeTab) return { line: 1, col: 1, lineCount: 1 };
    return getCursorLineCol(activeTab.content, activeTab.selStart);
  }, [activeTab?.content, activeTab?.selStart]);

  const selectionLen = activeTab ? Math.abs(activeTab.selEnd - activeTab.selStart) : 0;

  // Scroll helper to bring an offset smoothly into view
  const focusAndScrollToOffset = useCallback(
    (start: number, end: number, contentStr?: string) => {
      const ta = textareaRef.current;
      if (!ta || !activeTab) return;
      const text = contentStr ?? activeTab.content;
      const { line } = getCursorLineCol(text, start);
      const targetY = Math.max(0, (line - 1) * LINE_HEIGHT_PX - ta.clientHeight * 0.35);

      requestAnimationFrame(() => {
        if (!textareaRef.current) return;
        textareaRef.current.focus();
        textareaRef.current.setSelectionRange(start, end);
        textareaRef.current.scrollTop = targetY;
        if (preRef.current) preRef.current.scrollTop = targetY;
        if (gutterRef.current) gutterRef.current.scrollTop = targetY;
      });
    },
    [activeTab]
  );

  // Apply content edit with per-tab undo/redo history management
  const commitEdit = useCallback(
    (
      nextContent: string,
      nextSelStart: number,
      nextSelEnd: number,
      options?: { forceNewSnapshot?: boolean; restoreFocus?: boolean }
    ) => {
      if (!activeTab || activeTab.readOnly) return;
      const now = Date.now();
      const shouldCoalesce =
        !options?.forceNewSnapshot &&
        now - lastHistoryPushRef.current < 450 &&
        activeTab.historyIndex > 0 &&
        activeTab.historyIndex === activeTab.history.length - 1;

      lastHistoryPushRef.current = now;

      onUpdateTab(activeTab.key, (tab) => {
        let nextHistory: EditorHistorySnapshot[];
        let nextIndex: number;

        if (shouldCoalesce) {
          nextHistory = [...tab.history];
          nextHistory[tab.historyIndex] = {
            content: nextContent,
            selStart: nextSelStart,
            selEnd: nextSelEnd,
          };
          nextIndex = tab.historyIndex;
        } else {
          const base = tab.history.slice(0, tab.historyIndex + 1);
          base.push({ content: nextContent, selStart: nextSelStart, selEnd: nextSelEnd });
          if (base.length > MAX_HISTORY) {
            base.shift();
          }
          nextHistory = base;
          nextIndex = base.length - 1;
        }

        return {
          ...tab,
          content: nextContent,
          selStart: nextSelStart,
          selEnd: nextSelEnd,
          history: nextHistory,
          historyIndex: nextIndex,
        };
      });

      if (options?.restoreFocus !== false) {
        requestAnimationFrame(() => {
          if (!textareaRef.current) return;
          textareaRef.current.setSelectionRange(nextSelStart, nextSelEnd);
        });
      }
    },
    [activeTab, onUpdateTab]
  );

  const handleUndo = useCallback(() => {
    if (!activeTab || activeTab.readOnly || activeTab.historyIndex <= 0) return;
    const prevIdx = activeTab.historyIndex - 1;
    const snap = activeTab.history[prevIdx];
    lastHistoryPushRef.current = 0;

    onUpdateTab(activeTab.key, (tab) => ({
      ...tab,
      content: snap.content,
      selStart: snap.selStart,
      selEnd: snap.selEnd,
      historyIndex: prevIdx,
    }));

    requestAnimationFrame(() => {
      if (!textareaRef.current) return;
      textareaRef.current.focus();
      textareaRef.current.setSelectionRange(snap.selStart, snap.selEnd);
    });
  }, [activeTab, onUpdateTab]);

  const handleRedo = useCallback(() => {
    if (!activeTab || activeTab.readOnly || activeTab.historyIndex >= activeTab.history.length - 1) return;
    const nextIdx = activeTab.historyIndex + 1;
    const snap = activeTab.history[nextIdx];
    lastHistoryPushRef.current = 0;

    onUpdateTab(activeTab.key, (tab) => ({
      ...tab,
      content: snap.content,
      selStart: snap.selStart,
      selEnd: snap.selEnd,
      historyIndex: nextIdx,
    }));

    requestAnimationFrame(() => {
      if (!textareaRef.current) return;
      textareaRef.current.focus();
      textareaRef.current.setSelectionRange(snap.selStart, snap.selEnd);
    });
  }, [activeTab, onUpdateTab]);

  const openFindBar = useCallback(
    (withReplace: boolean) => {
      setFindOpen(true);
      if (withReplace) setReplaceOpen(true);
      setGotoOpen(false);

      const ta = textareaRef.current;
      if (ta && activeTab && ta.selectionEnd > ta.selectionStart) {
        const selectedText = activeTab.content.slice(ta.selectionStart, ta.selectionEnd);
        if (!selectedText.includes('\n') && selectedText.length <= 120) {
          setFindQuery(selectedText);
        }
      }
      requestAnimationFrame(() => {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      });
    },
    [activeTab]
  );

  const jumpToMatch = useCallback(
    (idx: number) => {
      if (matches.length === 0 || !activeTab) return;
      const wrapped = ((idx % matches.length) + matches.length) % matches.length;
      setActiveMatchIdx(wrapped);
      const m = matches[wrapped];
      onUpdateTab(activeTab.key, (tab) => ({ ...tab, selStart: m.start, selEnd: m.end }));
      focusAndScrollToOffset(m.start, m.end);
    },
    [matches, activeTab, onUpdateTab, focusAndScrollToOffset]
  );

  const handleReplaceCurrent = useCallback(() => {
    if (!activeTab || activeTab.readOnly || matches.length === 0) return;
    const m = matches[activeMatchIdx] ?? matches[0];
    if (!m) return;

    const next = activeTab.content.slice(0, m.start) + replaceValue + activeTab.content.slice(m.end);
    const nextPos = m.start + replaceValue.length;
    commitEdit(next, nextPos, nextPos, { forceNewSnapshot: true, restoreFocus: false });
  }, [activeTab, matches, activeMatchIdx, replaceValue, commitEdit]);

  const handleReplaceAll = useCallback(() => {
    if (!activeTab || activeTab.readOnly || matches.length === 0) return;
    let out = '';
    let lastEnd = 0;
    for (const m of matches) {
      out += activeTab.content.slice(lastEnd, m.start) + replaceValue;
      lastEnd = m.end;
    }
    out += activeTab.content.slice(lastEnd);
    commitEdit(out, 0, 0, { forceNewSnapshot: true, restoreFocus: false });
  }, [activeTab, matches, replaceValue, commitEdit]);

  const handleGotoSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTab) return;
    const parts = gotoInput.trim().split(':');
    const lineNum = parseInt(parts[0] || '', 10);
    const colNum = parts[1] ? parseInt(parts[1], 10) : 1;
    if (!Number.isFinite(lineNum) || lineNum < 1) return;

    const offset = getOffsetForLineCol(activeTab.content, lineNum, Number.isFinite(colNum) ? colNum : 1);
    setGotoOpen(false);
    setGotoInput('');
    onUpdateTab(activeTab.key, (tab) => ({ ...tab, selStart: offset, selEnd: offset }));
    focusAndScrollToOffset(offset, offset);
  };

  // Load files for Quick Open palette (Ctrl/Cmd+P)
  const openQuickOpen = useCallback(async () => {
    setQuickOpenVisible(true);
    setQuickOpenQuery('');
    setQuickOpenIdx(0);
    setQuickOpenLoading(true);
    try {
      const res = await api.searchFiles('', 'all', activeLocationId || undefined);
      setQuickOpenEntries(res.entries.filter((e) => !e.isDirectory && e.isTextEditable));
    } catch {
      setQuickOpenEntries([]);
    } finally {
      setQuickOpenLoading(false);
      requestAnimationFrame(() => quickOpenInputRef.current?.focus());
    }
  }, [activeLocationId]);

  const filteredQuickOpen = useMemo(() => {
    const q = quickOpenQuery.trim().toLowerCase();
    if (!q) return quickOpenEntries.slice(0, 40);
    return quickOpenEntries
      .filter((e) => e.name.toLowerCase().includes(q) || e.path.toLowerCase().includes(q))
      .slice(0, 40);
  }, [quickOpenEntries, quickOpenQuery]);

  const requestCloseTab = useCallback(
    (key: string) => {
      const target = tabs.find((t) => t.key === key);
      if (!target) return;
      if (!target.readOnly && target.content !== target.originalContent) {
        setPendingCloseKey(key);
        onSelectTab(key);
        return;
      }
      if (pendingCloseKey === key) setPendingCloseKey(null);
      onCloseTab(key);
    },
    [tabs, pendingCloseKey, onSelectTab, onCloseTab]
  );

  // Global IDE keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'p') {
        e.preventDefault();
        openQuickOpen();
        return;
      }

      if (quickOpenVisible) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setQuickOpenVisible(false);
          textareaRef.current?.focus();
        }
        return;
      }

      if (mod && key === 's' && e.shiftKey) {
        e.preventDefault();
        onSaveAll();
        return;
      }

      if (mod && key === 's') {
        e.preventDefault();
        if (activeTab && !activeTab.readOnly) {
          onSaveTab(activeTab.key);
        }
        return;
      }

      if (mod && key === 'f') {
        e.preventDefault();
        openFindBar(false);
        return;
      }

      if (mod && key === 'h') {
        e.preventDefault();
        openFindBar(true);
        return;
      }

      if (mod && key === 'g') {
        e.preventDefault();
        setGotoOpen(true);
        setFindOpen(false);
        setGotoInput(String(cursorInfo.line));
        requestAnimationFrame(() => {
          gotoInputRef.current?.focus();
          gotoInputRef.current?.select();
        });
        return;
      }

      if (e.altKey && key === 'z') {
        e.preventDefault();
        setWordWrap((w) => !w);
        return;
      }

      if (e.altKey && key === 'w' && activeTab) {
        e.preventDefault();
        requestCloseTab(activeTab.key);
        return;
      }

      if (e.key === 'Escape') {
        if (findOpen) {
          setFindOpen(false);
          textareaRef.current?.focus();
        } else if (gotoOpen) {
          setGotoOpen(false);
          textareaRef.current?.focus();
        } else if (pendingCloseKey) {
          setPendingCloseKey(null);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeTab,
    cursorInfo.line,
    findOpen,
    gotoOpen,
    pendingCloseKey,
    quickOpenVisible,
    onSaveTab,
    onSaveAll,
    openFindBar,
    openQuickOpen,
    requestCloseTab,
  ]);

  // Textarea-specific editing shortcuts (Tab, Shift+Tab, Enter auto-indent, Ctrl+/, Undo/Redo, Move Lines, Duplicate, Ctrl+D)
  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (!activeTab) return;
    const ta = e.currentTarget;
    const selStart = ta.selectionStart;
    const selEnd = ta.selectionEnd;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();

    // Undo / Redo (per-tab stack)
    if (mod && key === 'z' && !e.shiftKey) {
      e.preventDefault();
      handleUndo();
      return;
    }
    if ((mod && key === 'z' && e.shiftKey) || (mod && key === 'y')) {
      e.preventDefault();
      handleRedo();
      return;
    }

    // Ctrl/Cmd+D: Select word under cursor, or jump to next occurrence
    if (mod && key === 'd' && !e.shiftKey) {
      e.preventDefault();
      if (selStart === selEnd) {
        const word = selectWordAtCursor(activeTab.content, selStart);
        if (word) {
          onUpdateTab(activeTab.key, (t) => ({ ...t, selStart: word.start, selEnd: word.end }));
          requestAnimationFrame(() => ta.setSelectionRange(word.start, word.end));
        }
      } else {
        const needle = activeTab.content.slice(selStart, selEnd);
        let nextIdx = activeTab.content.indexOf(needle, selEnd);
        if (nextIdx === -1) nextIdx = activeTab.content.indexOf(needle, 0);
        if (nextIdx !== -1) {
          onUpdateTab(activeTab.key, (t) => ({ ...t, selStart: nextIdx, selEnd: nextIdx + needle.length }));
          focusAndScrollToOffset(nextIdx, nextIdx + needle.length);
        }
      }
      return;
    }

    // Mutations blocked when Read-Only
    if (activeTab.readOnly) return;

    // Tab / Shift+Tab
    if (e.key === 'Tab') {
      e.preventDefault();
      const res = applyIndent(activeTab.content, selStart, selEnd, tabSize, e.shiftKey);
      commitEdit(res.value, res.selStart, res.selEnd, { forceNewSnapshot: true });
      return;
    }

    // Smart Auto-Indent on Enter
    if (e.key === 'Enter' && !mod && !e.altKey) {
      e.preventDefault();
      const res = applyAutoIndentEnter(activeTab.content, selStart, selEnd, tabSize);
      commitEdit(res.value, res.selStart, res.selEnd, { forceNewSnapshot: true });
      return;
    }

    // Toggle Line Comment (Ctrl/Cmd + /)
    if (mod && e.key === '/') {
      e.preventDefault();
      const res = applyToggleComment(activeTab.content, selStart, selEnd, activeTab.language);
      if (res) {
        commitEdit(res.value, res.selStart, res.selEnd, { forceNewSnapshot: true });
      }
      return;
    }

    // Duplicate Line / Selection (Ctrl/Cmd + Shift + D)
    if (mod && e.shiftKey && key === 'd') {
      e.preventDefault();
      const res = applyDuplicateSelectionOrLine(activeTab.content, selStart, selEnd);
      commitEdit(res.value, res.selStart, res.selEnd, { forceNewSnapshot: true });
      return;
    }

    // Move Line(s) Up / Down (Alt + Up / Down)
    if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      const res = applyMoveLines(
        activeTab.content,
        selStart,
        selEnd,
        e.key === 'ArrowUp' ? -1 : 1
      );
      if (res) {
        commitEdit(res.value, res.selStart, res.selEnd, { forceNewSnapshot: true });
      }
    }
  };

  const handleTextareaScroll = (e: React.UIEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
    if (activeTab) {
      // Mutate scroll ref fields directly without triggering React re-renders during scroll
      activeTab.scrollTop = ta.scrollTop;
      activeTab.scrollLeft = ta.scrollLeft;
    }
  };

  const syncCursorSelection = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
    if (!activeTab) return;
    const ta = e.currentTarget;
    if (ta.selectionStart !== activeTab.selStart || ta.selectionEnd !== activeTab.selEnd) {
      onUpdateTab(activeTab.key, (tab) => ({
        ...tab,
        selStart: ta.selectionStart,
        selEnd: ta.selectionEnd,
      }));
    }
  };

  const pendingCloseTab = pendingCloseKey ? tabs.find((t) => t.key === pendingCloseKey) ?? null : null;

  return (
    <div className="flex flex-col h-[calc(100vh-8.25rem)] lg:h-[calc(100vh-5.5rem)] min-h-[500px] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
      {/* 1. Multi-File Tab Strip */}
      <div className="h-10 bg-slate-100/90 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
        <div
          role="tablist"
          aria-label="Open files"
          className="flex items-stretch h-full overflow-x-auto flex-1 min-w-0 divide-x divide-slate-200/80 dark:divide-slate-800/80"
        >
          {tabs.map((tab) => {
            const isActive = tab.key === activeTab?.key;
            const tabDirty = !tab.readOnly && tab.content !== tab.originalContent;
            return (
              <div
                key={tab.key}
                role="tab"
                aria-selected={isActive}
                title={`${tab.locationLabel}: /${tab.entry.path}`}
                onClick={() => onSelectTab(tab.key)}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    requestCloseTab(tab.key);
                  }
                }}
                className={`group relative h-full px-3 flex items-center gap-2 text-xs cursor-pointer select-none whitespace-nowrap shrink-0 max-w-[220px] transition-colors ${
                  isActive
                    ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 font-medium'
                    : 'bg-transparent text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-900/60 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {isActive && (
                  <span className="absolute top-0 left-0 right-0 h-[2px] accent-bg" aria-hidden="true" />
                )}
                <FileGlyph category={tab.entry.category} size={14} />
                <span className="truncate">{tab.entry.name}</span>
                {tab.readOnly && (
                  <Lock size={11} className="text-slate-400 shrink-0" aria-label="Read-only" />
                )}
                {tabDirty && (
                  <span
                    title="Unsaved changes"
                    className="text-amber-500 font-bold leading-none shrink-0"
                  >
                    ●
                  </span>
                )}
                <button
                  type="button"
                  aria-label={`Close ${tab.entry.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    requestCloseTab(tab.key);
                  }}
                  className={`w-5 h-5 rounded flex items-center justify-center shrink-0 transition-colors ${
                    isActive
                      ? 'text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-200/70 dark:hover:bg-slate-800'
                      : 'text-slate-400 opacity-60 group-hover:opacity-100 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-300/60 dark:hover:bg-slate-800'
                  }`}
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}

          <button
            type="button"
            onClick={openQuickOpen}
            title="Quick open file (Ctrl/Cmd+P)"
            className="h-full px-3 flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-200/60 dark:hover:bg-slate-900/60 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus size={14} />
            <span className="hidden sm:inline">Open file</span>
          </button>
        </div>

        <div className="flex items-center gap-1 px-2 border-l border-slate-200 dark:border-slate-800 h-full shrink-0">
          {dirtyTabsCount > 1 && (
            <button
              type="button"
              onClick={onSaveAll}
              title="Save all modified tabs (Ctrl/Cmd+Shift+S)"
              className="h-7 px-2.5 rounded-md accent-soft accent-text text-[11px] font-semibold whitespace-nowrap hover:brightness-95 transition-all"
            >
              Save all ({dirtyTabsCount})
            </button>
          )}
          <button
            type="button"
            onClick={onBackToFiles}
            className="h-7 px-2.5 rounded-md text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 inline-flex items-center gap-1.5 whitespace-nowrap transition-colors"
          >
            <FolderOpen size={13} />
            <span className="hidden md:inline">Files</span>
          </button>
        </div>
      </div>

      {/* Empty State when no tabs are open */}
      {!activeTab ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center bg-slate-50/40 dark:bg-slate-950/40">
          <FileCode2 size={36} className="text-slate-300 dark:text-slate-700 mb-3" />
          <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
            No files open in Editor
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1 max-w-md">
            Open any config, script, or source file from your VPS locations, or press{' '}
            <kbd className="px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800 font-mono text-xs text-slate-700 dark:text-slate-200">
              Ctrl/Cmd+P
            </kbd>{' '}
            to jump straight to a file.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={openQuickOpen}
              className="min-h-[40px] px-4 rounded-lg accent-bg text-white text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Search size={14} />
              Quick open file
            </button>
            <button
              type="button"
              onClick={onNewFileClick}
              className="min-h-[40px] px-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
            >
              <Plus size={14} />
              New file
            </button>
            <button
              type="button"
              onClick={onBackToFiles}
              className="min-h-[40px] px-4 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium inline-flex items-center gap-2 whitespace-nowrap"
            >
              <FolderOpen size={14} />
              Browse files
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* 2. Streamlined Editor Action Toolbar */}
          <div className="min-h-[44px] px-3 py-1.5 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                {activeTab.locationLabel}: /{activeTab.entry.path}
              </span>
              {activeTab.readOnly && (
                <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-600 dark:text-amber-400 whitespace-nowrap shrink-0">
                  <Lock size={12} />
                  Read-Only
                </span>
              )}
              {activeTab.savedFlash && (
                <span className="text-xs font-medium text-emerald-600 dark:text-emerald-400 whitespace-nowrap shrink-0">
                  Saved
                </span>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {!activeTab.readOnly && (
                <>
                  <button
                    type="button"
                    disabled={!canUndo}
                    onClick={handleUndo}
                    title="Undo (Ctrl/Cmd+Z)"
                    aria-label="Undo"
                    className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 transition-colors"
                  >
                    <Undo2 size={15} />
                  </button>
                  <button
                    type="button"
                    disabled={!canRedo}
                    onClick={handleRedo}
                    title="Redo (Ctrl/Cmd+Shift+Z)"
                    aria-label="Redo"
                    className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-35 transition-colors"
                  >
                    <Redo2 size={15} />
                  </button>
                  <div className="w-px h-4 bg-slate-200 dark:bg-slate-800 mx-0.5" aria-hidden="true" />
                </>
              )}

              <button
                type="button"
                onClick={() => (findOpen ? setFindOpen(false) : openFindBar(false))}
                title="Find & Replace (Ctrl/Cmd+F)"
                aria-label="Find and Replace"
                className={`w-8 h-8 rounded-md flex items-center justify-center transition-colors ${
                  findOpen
                    ? 'accent-soft accent-text'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Search size={15} />
              </button>

              <button
                type="button"
                onClick={() => {
                  setGotoOpen((v) => !v);
                  setFindOpen(false);
                  setGotoInput(String(cursorInfo.line));
                  requestAnimationFrame(() => {
                    gotoInputRef.current?.focus();
                    gotoInputRef.current?.select();
                  });
                }}
                title="Go to Line (Ctrl/Cmd+G)"
                aria-label="Go to Line"
                className={`h-8 px-2 rounded-md text-xs font-mono font-medium transition-colors whitespace-nowrap ${
                  gotoOpen
                    ? 'accent-soft accent-text'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                :Ln
              </button>

              <button
                type="button"
                onClick={() => setWordWrap((w) => !w)}
                title="Toggle Word Wrap (Alt+Z)"
                aria-label="Toggle Word Wrap"
                className={`w-8 h-8 rounded-md flex items-center justify-center transition-colors ${
                  wordWrap
                    ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                    : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <WrapText size={15} />
              </button>

              <button
                type="button"
                onClick={() => onInspectEntry(activeTab.entry)}
                title="Details, SHA-256 & Unix permissions (chmod)"
                aria-label="File details and permissions"
                className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Info size={15} />
              </button>

              <button
                type="button"
                onClick={() =>
                  api.downloadFileAuthenticated(
                    activeTab.entry.path,
                    activeTab.entry.name,
                    activeTab.entry.locationId
                  )
                }
                title="Download file"
                aria-label="Download file"
                className="w-8 h-8 rounded-md flex items-center justify-center text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <Download size={15} />
              </button>

              {!activeTab.readOnly && (
                <button
                  type="button"
                  disabled={!isDirty || activeTab.saving}
                  onClick={() => onSaveTab(activeTab.key)}
                  title="Save file (Ctrl/Cmd+S)"
                  className="ml-1 h-8 px-3 rounded-lg accent-bg text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-40 transition-colors"
                >
                  <Save size={13} />
                  {activeTab.saving ? 'Saving...' : 'Save'}
                </button>
              )}
            </div>
          </div>

          {/* Unsaved Changes Confirmation Strip */}
          {pendingCloseTab && (
            <div className="px-3.5 py-2 bg-amber-50 dark:bg-amber-500/10 border-b border-amber-200 dark:border-amber-500/25 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
              <span className="font-medium text-amber-900 dark:text-amber-200">
                Save changes to <span className="font-mono">{pendingCloseTab.entry.name}</span> before closing?
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await onSaveTab(pendingCloseTab.key);
                    if (ok) {
                      setPendingCloseKey(null);
                      onCloseTab(pendingCloseTab.key);
                    }
                  }}
                  className="h-7 px-2.5 rounded-md accent-bg text-white font-medium whitespace-nowrap"
                >
                  Save & close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const key = pendingCloseTab.key;
                    setPendingCloseKey(null);
                    onCloseTab(key);
                  }}
                  className="h-7 px-2.5 rounded-md bg-red-600 hover:bg-red-700 text-white font-medium whitespace-nowrap"
                >
                  Discard
                </button>
                <button
                  type="button"
                  onClick={() => setPendingCloseKey(null)}
                  className="h-7 px-2.5 rounded-md border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 whitespace-nowrap"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Error Banner */}
          {activeTab.error && (
            <div className="px-4 py-2 text-xs text-red-600 dark:text-red-400 bg-red-50 dark:bg-red-500/10 border-b border-red-200 dark:border-red-900/40 shrink-0">
              {activeTab.error}
            </div>
          )}

          {/* Docked Sublime-Style Find & Replace Strip */}
          {findOpen && (
            <div className="px-3 py-2 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 space-y-1.5 shrink-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setReplaceOpen((v) => !v)}
                  aria-label="Toggle Replace row"
                  title="Toggle Replace"
                  className="w-7 h-7 rounded flex items-center justify-center text-slate-500 hover:bg-slate-200 dark:hover:bg-slate-800"
                >
                  {replaceOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>

                <div className="relative flex-1 min-w-[180px] max-w-sm">
                  <input
                    ref={findInputRef}
                    type="text"
                    value={findQuery}
                    onChange={(e) => {
                      setFindQuery(e.target.value);
                      setActiveMatchIdx(0);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        jumpToMatch(e.shiftKey ? activeMatchIdx - 1 : activeMatchIdx + 1);
                      } else if (e.key === 'Escape') {
                        setFindOpen(false);
                        textareaRef.current?.focus();
                      }
                    }}
                    placeholder="Find in file..."
                    className="w-full h-8 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                {/* Match option toggles */}
                <button
                  type="button"
                  onClick={() => setCaseSensitive((v) => !v)}
                  title="Match Case"
                  className={`h-8 px-2 rounded-md border font-mono text-xs font-medium transition-colors ${
                    caseSensitive
                      ? 'accent-border accent-soft accent-text'
                      : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  Aa
                </button>
                <button
                  type="button"
                  onClick={() => setWholeWord((v) => !v)}
                  title="Match Whole Word"
                  className={`h-8 px-2 rounded-md border font-mono text-xs font-medium transition-colors ${
                    wholeWord
                      ? 'accent-border accent-soft accent-text'
                      : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  \b
                </button>
                <button
                  type="button"
                  onClick={() => setUseRegex((v) => !v)}
                  title="Use Regular Expression"
                  className={`h-8 px-2 rounded-md border font-mono text-xs font-medium transition-colors ${
                    useRegex
                      ? 'accent-border accent-soft accent-text'
                      : 'border-slate-200 dark:border-slate-700 text-slate-500 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  .*
                </button>

                <span className="px-2 text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 whitespace-nowrap">
                  {searchResult.error
                    ? 'Invalid regex'
                    : !findQuery
                      ? '0 matches'
                      : matches.length === 0
                        ? 'No results'
                        : `${activeMatchIdx + 1} / ${matches.length}`}
                </span>

                <button
                  type="button"
                  disabled={matches.length === 0}
                  onClick={() => jumpToMatch(activeMatchIdx - 1)}
                  title="Previous Match (Shift+Enter)"
                  aria-label="Previous Match"
                  className="w-7 h-7 rounded flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-35"
                >
                  <ChevronUp size={15} />
                </button>
                <button
                  type="button"
                  disabled={matches.length === 0}
                  onClick={() => jumpToMatch(activeMatchIdx + 1)}
                  title="Next Match (Enter)"
                  aria-label="Next Match"
                  className="w-7 h-7 rounded flex items-center justify-center text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-800 disabled:opacity-35"
                >
                  <ChevronDown size={15} />
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setFindOpen(false);
                    textareaRef.current?.focus();
                  }}
                  aria-label="Close Find bar"
                  className="ml-auto w-7 h-7 rounded flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200 dark:hover:bg-slate-800"
                >
                  <X size={14} />
                </button>
              </div>

              {replaceOpen && (
                <div className="flex flex-wrap items-center gap-1.5 pl-8">
                  <input
                    type="text"
                    disabled={activeTab.readOnly}
                    value={replaceValue}
                    onChange={(e) => setReplaceValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !activeTab.readOnly) {
                        e.preventDefault();
                        handleReplaceCurrent();
                      }
                    }}
                    placeholder={activeTab.readOnly ? 'Read-Only location (replace disabled)' : 'Replace with...'}
                    className="flex-1 min-w-[180px] max-w-sm h-8 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:opacity-50"
                  />
                  <button
                    type="button"
                    disabled={activeTab.readOnly || matches.length === 0}
                    onClick={handleReplaceCurrent}
                    className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 inline-flex items-center gap-1 whitespace-nowrap disabled:opacity-40"
                  >
                    <Replace size={12} />
                    Replace
                  </button>
                  <button
                    type="button"
                    disabled={activeTab.readOnly || matches.length === 0}
                    onClick={handleReplaceAll}
                    className="h-8 px-2.5 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs font-medium text-slate-800 dark:text-slate-100 whitespace-nowrap disabled:opacity-40"
                  >
                    Replace all
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Docked Go to Line Strip */}
          {gotoOpen && (
            <form
              onSubmit={handleGotoSubmit}
              className="px-3.5 py-2 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2 shrink-0"
            >
              <label htmlFor="strata-goto-line" className="text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap">
                Go to Line (1–{cursorInfo.lineCount}):
              </label>
              <input
                id="strata-goto-line"
                ref={gotoInputRef}
                type="text"
                value={gotoInput}
                onChange={(e) => setGotoInput(e.target.value)}
                placeholder="e.g. 42 or 42:12"
                className="w-36 h-8 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <button
                type="submit"
                className="h-8 px-3 rounded-md accent-bg text-white text-xs font-medium inline-flex items-center gap-1 whitespace-nowrap"
              >
                <CornerDownLeft size={12} />
                Jump
              </button>
              <button
                type="button"
                onClick={() => {
                  setGotoOpen(false);
                  textareaRef.current?.focus();
                }}
                aria-label="Close Go to Line"
                className="ml-auto w-7 h-7 rounded flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X size={14} />
              </button>
            </form>
          )}

          {/* 3. Main Zero-Lag Code Editor Viewport */}
          <div className="relative flex-1 min-h-0 flex bg-white dark:bg-[#0d1117] overflow-hidden">
            {activeTab.loading ? (
              <div className="p-6 text-sm text-slate-500 dark:text-slate-400">
                Loading <span className="font-mono">{activeTab.entry.name}</span>...
              </div>
            ) : (
              <>
                {/* Pinned Left Gutter when Word Wrap is OFF (stays fixed during horizontal scroll) */}
                {!wordWrap && (
                  <div
                    ref={gutterRef}
                    aria-hidden="true"
                    className="w-14 shrink-0 overflow-hidden select-none bg-slate-50/80 dark:bg-slate-950/70 border-r border-slate-200/80 dark:border-slate-800/80 py-3.5 pr-3 text-right font-mono text-[12px] leading-[22px] tabular-nums"
                  >
                    {rawLines.map((_, idx) => {
                      const isCurrent = idx + 1 === cursorInfo.line;
                      return (
                        <div
                          key={idx}
                          className={`h-[22px] ${
                            isCurrent
                              ? 'text-slate-900 dark:text-slate-100 font-semibold'
                              : 'text-slate-400 dark:text-slate-600'
                          }`}
                        >
                          {idx + 1}
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Layered Synchronized Syntax Underlay + Native Transparent Textarea */}
                <div className="relative flex-1 min-w-0 h-full overflow-hidden">
                  {/* Subtle vertical gutter divider when Word Wrap is ON */}
                  {wordWrap && (
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute top-0 bottom-0 left-0 w-14 bg-slate-50/70 dark:bg-slate-950/60 border-r border-slate-200/80 dark:border-slate-800/80 z-0"
                    />
                  )}

                  {/* Syntax Highlighted Underlay (Pure React JSX — zero dangerouslySetInnerHTML) */}
                  <div
                    ref={preRef}
                    aria-hidden="true"
                    style={{ tabSize }}
                    className={`strata-editor-layer pointer-events-none absolute inset-0 z-10 overflow-hidden font-mono text-[13px] leading-[22px] pt-3.5 pb-16 pr-4 ${
                      wordWrap
                        ? 'pl-[68px] whitespace-pre-wrap break-words'
                        : 'pl-4 whitespace-pre'
                    }`}
                  >
                    {tokenizedLines.map((tokens, idx) => {
                      const isCurrent = idx + 1 === cursorInfo.line;
                      const lineMatches = matchesByLine.get(idx) ?? [];
                      return (
                        <div
                          key={idx}
                          className={`relative min-h-[22px] ${
                            isCurrent
                              ? wordWrap
                                ? 'bg-slate-100/80 dark:bg-slate-800/45 -ml-[12px] pl-[12px] -mr-4 pr-4'
                                : 'bg-slate-100/80 dark:bg-slate-800/45 -mx-4 px-4'
                              : ''
                          }`}
                        >
                          {wordWrap && (
                            <span
                              className={`absolute top-0 ${
                                isCurrent ? '-left-[56px]' : '-left-[68px]'
                              } w-14 pr-3 text-right text-[12px] leading-[22px] tabular-nums select-none ${
                                isCurrent
                                  ? 'text-slate-900 dark:text-slate-100 font-semibold'
                                  : 'text-slate-400 dark:text-slate-600'
                              }`}
                            >
                              {idx + 1}
                            </span>
                          )}
                          {renderHighlightedLine(tokens, lineMatches)}
                        </div>
                      );
                    })}
                  </div>

                  {/* Interactive Native Textarea */}
                  <textarea
                    ref={textareaRef}
                    value={activeTab.content}
                    readOnly={activeTab.readOnly}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    autoComplete="off"
                    wrap={wordWrap ? 'soft' : 'off'}
                    aria-label={`Code editor for ${activeTab.entry.name}`}
                    style={{ tabSize }}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      commitEdit(nextVal, e.target.selectionStart, e.target.selectionEnd, {
                        restoreFocus: false,
                      });
                    }}
                    onKeyDown={handleTextareaKeyDown}
                    onScroll={handleTextareaScroll}
                    onSelect={syncCursorSelection}
                    onClick={syncCursorSelection}
                    onKeyUp={syncCursorSelection}
                    className={`strata-editor-layer absolute inset-0 z-20 w-full h-full resize-none bg-transparent font-mono text-[13px] leading-[22px] text-transparent caret-slate-900 dark:caret-slate-100 selection:bg-blue-500/25 dark:selection:bg-sky-400/25 focus:outline-none pt-3.5 pb-16 pr-4 ${
                      wordWrap
                        ? 'pl-[68px] whitespace-pre-wrap break-words overflow-y-auto overflow-x-hidden'
                        : 'pl-4 whitespace-pre overflow-auto'
                    }`}
                  />
                </div>
              </>
            )}
          </div>

          {/* 4. Compact Real-State Editor Info Footer */}
          <div className="h-8 px-3 bg-slate-50 dark:bg-slate-950 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400 shrink-0">
            <div className="flex items-center gap-2.5 min-w-0 truncate">
              <span>
                Ln {cursorInfo.line}, Col {cursorInfo.col}
              </span>
              {selectionLen > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-slate-700 dark:text-slate-200">{selectionLen} selected</span>
                </>
              )}
              <span aria-hidden="true" className="hidden sm:inline">·</span>
              <span className="hidden sm:inline">
                {cursorInfo.lineCount} lines · {formatBytes(activeTab.entry.size, humanReadableSizes)}
              </span>
              {isLargePlainFallback && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-600 dark:text-amber-400 font-sans">
                    Large file mode
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setTabSize((s) => (s === 2 ? 4 : 2))}
                title="Switch indent size (2 or 4 spaces)"
                className="hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap"
              >
                Spaces: {tabSize}
              </button>

              <button
                type="button"
                onClick={() => setWordWrap((w) => !w)}
                title="Toggle word wrap (Alt+Z)"
                className="hidden sm:inline hover:text-slate-900 dark:hover:text-slate-100 transition-colors whitespace-nowrap"
              >
                Wrap: {wordWrap ? 'On' : 'Off'}
              </button>

              <select
                aria-label="Syntax highlighting language"
                value={activeTab.language}
                onChange={(e) => {
                  const nextLang = e.target.value as EditorLanguageId;
                  onUpdateTab(activeTab.key, (tab) => ({ ...tab, language: nextLang }));
                }}
                className="bg-transparent text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-slate-100 focus:outline-none cursor-pointer"
              >
                {EDITOR_LANGUAGE_LIST.map((lang) => (
                  <option key={lang.id} value={lang.id} className="bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100">
                    {lang.label}
                  </option>
                ))}
              </select>

              <span className="hidden md:inline">UTF-8</span>
            </div>
          </div>
        </>
      )}

      {/* Sublime-Style Quick Open File Palette (Ctrl/Cmd+P) */}
      {quickOpenVisible && (
        <div className="fixed inset-0 z-50 flex items-start justify-center pt-16 sm:pt-24 px-4">
          <div
            className="fixed inset-0 bg-slate-950/50 backdrop-blur-xs"
            onClick={() => setQuickOpenVisible(false)}
            aria-hidden="true"
          />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Quick open file"
            className="relative z-10 w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-2xl overflow-hidden"
          >
            <div className="px-3.5 py-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-2.5">
              <Search size={15} className="text-slate-400 shrink-0" />
              <input
                ref={quickOpenInputRef}
                type="text"
                value={quickOpenQuery}
                onChange={(e) => {
                  setQuickOpenQuery(e.target.value);
                  setQuickOpenIdx(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault();
                    setQuickOpenIdx((i) => Math.min(filteredQuickOpen.length - 1, i + 1));
                  } else if (e.key === 'ArrowUp') {
                    e.preventDefault();
                    setQuickOpenIdx((i) => Math.max(0, i - 1));
                  } else if (e.key === 'Enter' && filteredQuickOpen[quickOpenIdx]) {
                    e.preventDefault();
                    const picked = filteredQuickOpen[quickOpenIdx];
                    setQuickOpenVisible(false);
                    onOpenEntryInTab(picked);
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setQuickOpenVisible(false);
                  }
                }}
                placeholder={`Open file in ${activeLocationLabel}...`}
                className="flex-1 bg-transparent text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setQuickOpenVisible(false)}
                aria-label="Close Quick Open"
                className="w-7 h-7 rounded flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
              >
                <X size={14} />
              </button>
            </div>

            <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/70">
              {quickOpenLoading ? (
                <div className="px-4 py-6 text-xs text-slate-500 text-center">Indexing editable files...</div>
              ) : filteredQuickOpen.length === 0 ? (
                <div className="px-4 py-6 text-xs text-slate-500 text-center">
                  No editable files match "{quickOpenQuery}".
                </div>
              ) : (
                filteredQuickOpen.map((entry, idx) => {
                  const selected = idx === quickOpenIdx;
                  const alreadyOpen = tabs.some((t) => t.key === `${entry.locationId}:${entry.path}`);
                  return (
                    <button
                      key={`${entry.locationId}:${entry.path}`}
                      type="button"
                      onMouseEnter={() => setQuickOpenIdx(idx)}
                      onClick={() => {
                        setQuickOpenVisible(false);
                        onOpenEntryInTab(entry);
                      }}
                      className={`w-full px-3.5 py-2.5 flex items-center justify-between gap-3 text-left transition-colors ${
                        selected
                          ? 'accent-soft text-slate-900 dark:text-slate-100'
                          : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/60'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileGlyph category={entry.category} size={15} />
                        <div className="min-w-0">
                          <div className="text-xs font-medium truncate">{entry.name}</div>
                          <div className="text-[11px] font-mono text-slate-400 dark:text-slate-500 truncate">
                            /{entry.path}
                          </div>
                        </div>
                      </div>
                      {alreadyOpen && (
                        <span className="text-[11px] font-medium accent-text whitespace-nowrap shrink-0">
                          Open
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
