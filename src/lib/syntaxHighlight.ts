export type EditorLanguageId =
  | 'conf'
  | 'shell'
  | 'json'
  | 'yaml'
  | 'env'
  | 'ini'
  | 'javascript'
  | 'typescript'
  | 'html'
  | 'css'
  | 'markdown'
  | 'plain';

export type TokenKind =
  | 'plain'
  | 'comment'
  | 'keyword'
  | 'string'
  | 'number'
  | 'key'
  | 'variable'
  | 'operator'
  | 'boolean'
  | 'tag'
  | 'attr'
  | 'heading'
  | 'section'
  | 'function';

export interface SyntaxToken {
  kind: TokenKind;
  text: string;
}

export interface LanguageMeta {
  id: EditorLanguageId;
  label: string;
  lineComment: { prefix: string; suffix?: string } | null;
}

export const EDITOR_LANGUAGES: Record<EditorLanguageId, LanguageMeta> = {
  conf: { id: 'conf', label: 'Config / Nginx', lineComment: { prefix: '# ' } },
  shell: { id: 'shell', label: 'Shell / Bash', lineComment: { prefix: '# ' } },
  json: { id: 'json', label: 'JSON', lineComment: null },
  yaml: { id: 'yaml', label: 'YAML', lineComment: { prefix: '# ' } },
  env: { id: 'env', label: 'Dotenv', lineComment: { prefix: '# ' } },
  ini: { id: 'ini', label: 'INI / TOML', lineComment: { prefix: '# ' } },
  javascript: { id: 'javascript', label: 'JavaScript', lineComment: { prefix: '// ' } },
  typescript: { id: 'typescript', label: 'TypeScript', lineComment: { prefix: '// ' } },
  html: { id: 'html', label: 'HTML / XML', lineComment: { prefix: '<!-- ', suffix: ' -->' } },
  css: { id: 'css', label: 'CSS', lineComment: { prefix: '/* ', suffix: ' */' } },
  markdown: { id: 'markdown', label: 'Markdown', lineComment: { prefix: '<!-- ', suffix: ' -->' } },
  plain: { id: 'plain', label: 'Plain Text', lineComment: { prefix: '# ' } },
};

export const EDITOR_LANGUAGE_LIST: LanguageMeta[] = Object.values(EDITOR_LANGUAGES);

export function detectLanguage(filename: string): EditorLanguageId {
  const base = filename.split('/').pop()?.toLowerCase() ?? '';
  if (base === '.env' || base.startsWith('.env.')) return 'env';
  if (base === 'dockerfile' || base === 'makefile' || base.endsWith('.dockerfile')) return 'shell';
  if (base === 'caddyfile' || base === 'nginx.conf' || base.endsWith('.conf') || base.endsWith('.caddy')) {
    return 'conf';
  }
  if (base.endsWith('.service') || base.endsWith('.socket') || base.endsWith('.timer') || base.endsWith('.ini') || base.endsWith('.cfg') || base.endsWith('.toml')) {
    return 'ini';
  }

  const dotIdx = base.lastIndexOf('.');
  const ext = dotIdx > 0 ? base.slice(dotIdx) : '';

  switch (ext) {
    case '.sh':
    case '.bash':
    case '.zsh':
      return 'shell';
    case '.json':
    case '.jsonc':
      return 'json';
    case '.yml':
    case '.yaml':
      return 'yaml';
    case '.js':
    case '.jsx':
    case '.mjs':
    case '.cjs':
      return 'javascript';
    case '.ts':
    case '.tsx':
    case '.mts':
    case '.cts':
      return 'typescript';
    case '.html':
    case '.htm':
    case '.xml':
    case '.svg':
      return 'html';
    case '.css':
    case '.scss':
      return 'css';
    case '.md':
    case '.markdown':
      return 'markdown';
    case '.conf':
      return 'conf';
    case '.ini':
    case '.toml':
    case '.cfg':
      return 'ini';
    case '.env':
      return 'env';
    default:
      return 'plain';
  }
}

export const TOKEN_CLASSES: Record<TokenKind, string> = {
  plain: 'text-slate-800 dark:text-slate-200',
  comment: 'text-slate-400 dark:text-slate-500 italic',
  keyword: 'text-indigo-600 dark:text-sky-400 font-medium',
  string: 'text-emerald-700 dark:text-emerald-300',
  number: 'text-amber-700 dark:text-amber-300',
  key: 'text-blue-700 dark:text-indigo-300',
  variable: 'text-rose-600 dark:text-rose-300',
  operator: 'text-slate-500 dark:text-slate-400',
  boolean: 'text-violet-700 dark:text-violet-300 font-medium',
  tag: 'text-blue-700 dark:text-sky-300 font-medium',
  attr: 'text-teal-700 dark:text-teal-300',
  heading: 'text-blue-700 dark:text-sky-300 font-semibold',
  section: 'text-amber-700 dark:text-amber-300 font-semibold',
  function: 'text-cyan-700 dark:text-cyan-300',
};

const JS_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'debugger',
  'default', 'delete', 'do', 'else', 'export', 'extends', 'finally', 'for', 'from',
  'function', 'if', 'import', 'in', 'instanceof', 'let', 'new', 'of', 'return', 'static',
  'super', 'switch', 'this', 'throw', 'try', 'typeof', 'var', 'void', 'while', 'with', 'yield',
]);

const TS_EXTRA_KEYWORDS = new Set([
  'abstract', 'any', 'as', 'asserts', 'bigint', 'boolean', 'declare', 'enum', 'implements',
  'infer', 'interface', 'is', 'keyof', 'module', 'namespace', 'never', 'number', 'object',
  'override', 'private', 'protected', 'public', 'readonly', 'satisfies', 'string', 'symbol',
  'type', 'unique', 'unknown',
]);

const JS_BOOLEANS = new Set(['true', 'false', 'null', 'undefined', 'NaN', 'Infinity']);

const SHELL_KEYWORDS = new Set([
  'if', 'then', 'else', 'elif', 'fi', 'for', 'in', 'do', 'done', 'while', 'until',
  'case', 'esac', 'function', 'select', 'time', 'export', 'local', 'readonly', 'declare',
  'typeset', 'unset', 'shift', 'return', 'exit', 'break', 'continue', 'source', 'exec',
  'eval', 'trap', 'set', 'echo', 'printf', 'read', 'cd', 'pwd', 'test', 'sudo', 'chmod',
  'chown', 'mkdir', 'rm', 'cp', 'mv', 'curl', 'wget', 'systemctl', 'docker', 'git',
  'FROM', 'RUN', 'CMD', 'LABEL', 'EXPOSE', 'ENV', 'ADD', 'COPY', 'ENTRYPOINT', 'VOLUME', 'USER', 'WORKDIR', 'ARG',
]);

const CONF_DIRECTIVES = new Set([
  'server', 'location', 'listen', 'server_name', 'root', 'index', 'proxy_pass',
  'proxy_set_header', 'proxy_http_version', 'proxy_redirect', 'proxy_read_timeout',
  'upstream', 'http', 'events', 'stream', 'worker_processes', 'worker_connections',
  'ssl_certificate', 'ssl_certificate_key', 'ssl_protocols', 'ssl_ciphers',
  'include', 'return', 'rewrite', 'try_files', 'error_page', 'access_log', 'error_log',
  'gzip', 'gzip_types', 'add_header', 'client_max_body_size', 'keepalive_timeout',
  'sendfile', 'tcp_nopush', 'default_type', 'types', 'map', 'set', 'if', 'limit_req',
  'reverse_proxy', 'file_server', 'encode', 'tls', 'handle', 'handle_path', 'route', 'header', 'redir', 'log',
]);

const BOOLEANS_GENERAL = new Set(['true', 'false', 'null', 'yes', 'no', 'on', 'off']);

interface ScanState {
  inBlockComment: boolean;
  inCodeFence: boolean;
}

function pushToken(out: SyntaxToken[], kind: TokenKind, text: string) {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.kind === kind) {
    last.text += text;
  } else {
    out.push({ kind, text });
  }
}

function scanQuotedString(line: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < line.length) {
    if (line[i] === '\\' && i + 1 < line.length) {
      i += 2;
      continue;
    }
    if (line[i] === quote) {
      return i + 1;
    }
    i++;
  }
  return line.length;
}

function tokenizeJsTs(line: string, isTs: boolean, state: ScanState): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;

  while (i < len) {
    if (state.inBlockComment) {
      const endIdx = line.indexOf('*/', i);
      if (endIdx === -1) {
        pushToken(out, 'comment', line.slice(i));
        return out;
      }
      pushToken(out, 'comment', line.slice(i, endIdx + 2));
      state.inBlockComment = false;
      i = endIdx + 2;
      continue;
    }

    const ch = line[i];

    // Line comment
    if (ch === '/' && line[i + 1] === '/') {
      pushToken(out, 'comment', line.slice(i));
      return out;
    }

    // Block comment start
    if (ch === '/' && line[i + 1] === '*') {
      const endIdx = line.indexOf('*/', i + 2);
      if (endIdx === -1) {
        pushToken(out, 'comment', line.slice(i));
        state.inBlockComment = true;
        return out;
      }
      pushToken(out, 'comment', line.slice(i, endIdx + 2));
      i = endIdx + 2;
      continue;
    }

    // Strings & template literals (single-line safe)
    if (ch === '"' || ch === "'" || ch === '`') {
      const end = scanQuotedString(line, i, ch);
      pushToken(out, 'string', line.slice(i, end));
      i = end;
      continue;
    }

    // Numbers
    if ((ch >= '0' && ch <= '9') || (ch === '.' && line[i + 1] >= '0' && line[i + 1] <= '9')) {
      const match = line.slice(i).match(/^(?:0x[0-9a-fA-F_]+|0b[01_]+|0o[0-7_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?n?)/);
      if (match) {
        pushToken(out, 'number', match[0]);
        i += match[0].length;
        continue;
      }
    }

    // Identifiers / keywords / function calls
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_$]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (JS_KEYWORDS.has(word) || (isTs && TS_EXTRA_KEYWORDS.has(word))) {
        pushToken(out, 'keyword', word);
      } else if (JS_BOOLEANS.has(word)) {
        pushToken(out, 'boolean', word);
      } else {
        // Peek ahead for function call or object property key
        let k = j;
        while (k < len && line[k] === ' ') k++;
        if (line[k] === '(') {
          pushToken(out, 'function', word);
        } else if (line[k] === ':' && line[k + 1] !== ':') {
          pushToken(out, 'key', word);
        } else {
          pushToken(out, 'plain', word);
        }
      }
      i = j;
      continue;
    }

    // Operators
    if ('=+-*/%<>!&|^~?:'.includes(ch)) {
      pushToken(out, 'operator', ch);
      i++;
      continue;
    }

    pushToken(out, 'plain', ch);
    i++;
  }

  return out;
}

function tokenizeJson(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;

  while (i < len) {
    const ch = line[i];

    // Allow // comments in JSONC gracefully
    if (ch === '/' && line[i + 1] === '/') {
      pushToken(out, 'comment', line.slice(i));
      return out;
    }

    if (ch === '"') {
      const end = scanQuotedString(line, i, '"');
      const str = line.slice(i, end);
      let k = end;
      while (k < len && (line[k] === ' ' || line[k] === '\t')) k++;
      pushToken(out, line[k] === ':' ? 'key' : 'string', str);
      i = end;
      continue;
    }

    if (ch === '-' || (ch >= '0' && ch <= '9')) {
      const match = line.slice(i).match(/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/);
      if (match) {
        pushToken(out, 'number', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if (/[a-z]/.test(ch)) {
      const match = line.slice(i).match(/^(?:true|false|null)\b/);
      if (match) {
        pushToken(out, 'boolean', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if ('{}[]:,'.includes(ch)) {
      pushToken(out, 'operator', ch);
      i++;
      continue;
    }

    pushToken(out, 'plain', ch);
    i++;
  }

  return out;
}

function tokenizeShell(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  if (line.startsWith('#!')) {
    pushToken(out, 'section', line);
    return out;
  }

  let i = 0;
  const len = line.length;
  while (i < len) {
    const ch = line[i];

    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      pushToken(out, 'comment', line.slice(i));
      return out;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const end = scanQuotedString(line, i, ch);
      pushToken(out, 'string', line.slice(i, end));
      i = end;
      continue;
    }

    if (ch === '$') {
      const match = line.slice(i).match(/^\$(?:\{[^}]+\}|[A-Za-z_][A-Za-z0-9_]*|[0-9@#?$!*_-])/);
      if (match) {
        pushToken(out, 'variable', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if (ch === '-' && (i === 0 || /\s/.test(line[i - 1]))) {
      const match = line.slice(i).match(/^--?[A-Za-z0-9_-]+/);
      if (match) {
        pushToken(out, 'attr', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_-]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (line[j] === '=' && !word.includes('-')) {
        pushToken(out, 'key', word);
      } else if (SHELL_KEYWORDS.has(word)) {
        pushToken(out, 'keyword', word);
      } else if (word === 'true' || word === 'false') {
        pushToken(out, 'boolean', word);
      } else {
        pushToken(out, 'plain', word);
      }
      i = j;
      continue;
    }

    if (ch >= '0' && ch <= '9' && (i === 0 || /[\s=([:,]/.test(line[i - 1]))) {
      const match = line.slice(i).match(/^\d+(?:\.\d+)?/);
      if (match) {
        pushToken(out, 'number', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if ('|&;><='.includes(ch)) {
      pushToken(out, 'operator', ch);
      i++;
      continue;
    }

    pushToken(out, 'plain', ch);
    i++;
  }

  return out;
}

function tokenizeYaml(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    pushToken(out, 'comment', line);
    return out;
  }
  if (/^---\s*$/.test(trimmed) || /^\.\.\.\s*$/.test(trimmed)) {
    pushToken(out, 'section', line);
    return out;
  }

  // Leading whitespace + optional list dash + key:
  const keyMatch = line.match(/^(\s*)(-\s+)?([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')(\s*:)(.*)$/);
  if (keyMatch) {
    const [, indent, dash, key, colon, rest] = keyMatch;
    if (indent) pushToken(out, 'plain', indent);
    if (dash) pushToken(out, 'operator', dash);
    pushToken(out, 'key', key);
    pushToken(out, 'operator', colon);
    tokenizeYamlValue(rest, out);
    return out;
  }

  const listMatch = line.match(/^(\s*)(-\s+)(.*)$/);
  if (listMatch) {
    const [, indent, dash, rest] = listMatch;
    if (indent) pushToken(out, 'plain', indent);
    pushToken(out, 'operator', dash);
    tokenizeYamlValue(rest, out);
    return out;
  }

  tokenizeYamlValue(line, out);
  return out;
}

function tokenizeYamlValue(segment: string, out: SyntaxToken[]) {
  let i = 0;
  const len = segment.length;
  while (i < len) {
    const ch = segment[i];
    if (ch === '#' && (i === 0 || /\s/.test(segment[i - 1]))) {
      pushToken(out, 'comment', segment.slice(i));
      return;
    }
    if (ch === '"' || ch === "'") {
      const end = scanQuotedString(segment, i, ch);
      pushToken(out, 'string', segment.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '$' && segment[i + 1] === '{') {
      const end = segment.indexOf('}', i + 2);
      if (end !== -1) {
        pushToken(out, 'variable', segment.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    if ((ch === '&' || ch === '*') && /[A-Za-z0-9_-]/.test(segment[i + 1] ?? '')) {
      const match = segment.slice(i).match(/^[&*][A-Za-z0-9_-]+/);
      if (match) {
        pushToken(out, 'variable', match[0]);
        i += match[0].length;
        continue;
      }
    }
    if (/[A-Za-z0-9_-]/.test(ch)) {
      const match = segment.slice(i).match(/^-?\d+(?:\.\d+)?(?=\s|$|#|,|\]|\})/);
      if (match && (i === 0 || /[\s[:,]/.test(segment[i - 1]))) {
        pushToken(out, 'number', match[0]);
        i += match[0].length;
        continue;
      }
      const boolMatch = segment.slice(i).match(/^(?:true|false|null|yes|no|on|off|~)\b/i);
      if (boolMatch && (i === 0 || /[\s[:,]/.test(segment[i - 1]))) {
        pushToken(out, 'boolean', boolMatch[0]);
        i += boolMatch[0].length;
        continue;
      }
    }
    pushToken(out, 'plain', ch);
    i++;
  }
}

function tokenizeEnv(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#')) {
    pushToken(out, 'comment', line);
    return out;
  }

  const m = line.match(/^(\s*)(export\s+)?([A-Za-z_][A-Za-z0-9_.-]*)(\s*=\s*)(.*)$/);
  if (!m) {
    pushToken(out, 'plain', line);
    return out;
  }

  const [, indent, exp, key, eq, val] = m;
  if (indent) pushToken(out, 'plain', indent);
  if (exp) pushToken(out, 'keyword', exp);
  pushToken(out, 'key', key);
  pushToken(out, 'operator', eq);

  // Highlight value portion
  let i = 0;
  while (i < val.length) {
    const ch = val[i];
    if (ch === '#' && i > 0 && /\s/.test(val[i - 1])) {
      pushToken(out, 'comment', val.slice(i));
      return out;
    }
    if (ch === '"' || ch === "'") {
      const end = scanQuotedString(val, i, ch);
      pushToken(out, 'string', val.slice(i, end));
      i = end;
      continue;
    }
    if (ch === '$') {
      const match = val.slice(i).match(/^\$(?:\{[^}]+\}|[A-Za-z_][A-Za-z0-9_]*)/);
      if (match) {
        pushToken(out, 'variable', match[0]);
        i += match[0].length;
        continue;
      }
    }
    if (i === 0 && /^(?:true|false)$/i.test(val.trim())) {
      pushToken(out, 'boolean', val);
      return out;
    }
    if (i === 0 && /^-?\d+(?:\.\d+)?$/.test(val.trim())) {
      pushToken(out, 'number', val);
      return out;
    }
    pushToken(out, 'string', ch);
    i++;
  }

  return out;
}

function tokenizeIni(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const trimmed = line.trimStart();
  if (trimmed.startsWith('#') || trimmed.startsWith(';')) {
    pushToken(out, 'comment', line);
    return out;
  }
  if (/^\s*\[[^\]]+\]\s*$/.test(line)) {
    pushToken(out, 'section', line);
    return out;
  }

  const m = line.match(/^(\s*)([A-Za-z0-9_.-]+)(\s*=\s*)(.*)$/);
  if (m) {
    const [, indent, key, eq, val] = m;
    if (indent) pushToken(out, 'plain', indent);
    pushToken(out, 'key', key);
    pushToken(out, 'operator', eq);
    tokenizeYamlValue(val, out);
    return out;
  }

  pushToken(out, 'plain', line);
  return out;
}

function tokenizeConf(line: string): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;
  let seenFirstWord = false;

  while (i < len) {
    const ch = line[i];

    if (ch === '#') {
      pushToken(out, 'comment', line.slice(i));
      return out;
    }

    if (ch === '"' || ch === "'") {
      const end = scanQuotedString(line, i, ch);
      pushToken(out, 'string', line.slice(i, end));
      i = end;
      continue;
    }

    if (ch === '$') {
      const match = line.slice(i).match(/^\$[A-Za-z_][A-Za-z0-9_]*/);
      if (match) {
        pushToken(out, 'variable', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_.-]/.test(line[j])) j++;
      const word = line.slice(i, j);
      if (CONF_DIRECTIVES.has(word)) {
        pushToken(out, 'keyword', word);
      } else if (!seenFirstWord) {
        pushToken(out, 'key', word);
      } else if (BOOLEANS_GENERAL.has(word.toLowerCase())) {
        pushToken(out, 'boolean', word);
      } else {
        pushToken(out, 'plain', word);
      }
      seenFirstWord = true;
      i = j;
      continue;
    }

    if (ch >= '0' && ch <= '9') {
      const match = line.slice(i).match(/^\d+(?:\.\d+)?(?:ms|s|m|h|d|k|K|m|M|g|G|%)?/);
      if (match) {
        pushToken(out, 'number', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if ('{};='.includes(ch)) {
      pushToken(out, 'operator', ch);
      i++;
      continue;
    }

    pushToken(out, 'plain', ch);
    i++;
  }

  return out;
}

function tokenizeHtml(line: string, state: ScanState): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;

  while (i < len) {
    if (state.inBlockComment) {
      const end = line.indexOf('-->', i);
      if (end === -1) {
        pushToken(out, 'comment', line.slice(i));
        return out;
      }
      pushToken(out, 'comment', line.slice(i, end + 3));
      state.inBlockComment = false;
      i = end + 3;
      continue;
    }

    if (line.startsWith('<!--', i)) {
      const end = line.indexOf('-->', i + 4);
      if (end === -1) {
        pushToken(out, 'comment', line.slice(i));
        state.inBlockComment = true;
        return out;
      }
      pushToken(out, 'comment', line.slice(i, end + 3));
      i = end + 3;
      continue;
    }

    if (line[i] === '<') {
      const tagEnd = line.indexOf('>', i + 1);
      const rawTag = tagEnd === -1 ? line.slice(i) : line.slice(i, tagEnd + 1);
      // Parse inside tag: <tagName attr="val">
      const nameMatch = rawTag.match(/^(<\/?[!A-Za-z][A-Za-z0-9:_-]*)/);
      if (nameMatch) {
        pushToken(out, 'tag', nameMatch[1]);
        let j = nameMatch[1].length;
        while (j < rawTag.length) {
          const c = rawTag[j];
          if (c === '"' || c === "'") {
            const end = scanQuotedString(rawTag, j, c);
            pushToken(out, 'string', rawTag.slice(j, end));
            j = end;
            continue;
          }
          if (c === '>' || (c === '/' && rawTag[j + 1] === '>')) {
            pushToken(out, 'tag', rawTag.slice(j));
            break;
          }
          if (/[A-Za-z_:@-]/.test(c)) {
            let k = j + 1;
            while (k < rawTag.length && /[A-Za-z0-9_:@.-]/.test(rawTag[k])) k++;
            pushToken(out, 'attr', rawTag.slice(j, k));
            j = k;
            continue;
          }
          pushToken(out, 'operator', c);
          j++;
        }
      } else {
        pushToken(out, 'plain', rawTag);
      }
      i = tagEnd === -1 ? len : tagEnd + 1;
      continue;
    }

    const nextLt = line.indexOf('<', i);
    pushToken(out, 'plain', nextLt === -1 ? line.slice(i) : line.slice(i, nextLt));
    i = nextLt === -1 ? len : nextLt;
  }

  return out;
}

function tokenizeCss(line: string, state: ScanState): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  let i = 0;
  const len = line.length;

  while (i < len) {
    if (state.inBlockComment) {
      const end = line.indexOf('*/', i);
      if (end === -1) {
        pushToken(out, 'comment', line.slice(i));
        return out;
      }
      pushToken(out, 'comment', line.slice(i, end + 2));
      state.inBlockComment = false;
      i = end + 2;
      continue;
    }

    const ch = line[i];

    if (ch === '/' && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2);
      if (end === -1) {
        pushToken(out, 'comment', line.slice(i));
        state.inBlockComment = true;
        return out;
      }
      pushToken(out, 'comment', line.slice(i, end + 2));
      i = end + 2;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const end = scanQuotedString(line, i, ch);
      pushToken(out, 'string', line.slice(i, end));
      i = end;
      continue;
    }

    if (ch === '@') {
      const match = line.slice(i).match(/^@[A-Za-z-]+/);
      if (match) {
        pushToken(out, 'keyword', match[0]);
        i += match[0].length;
        continue;
      }
    }

    if (ch === '#') {
      const hex = line.slice(i).match(/^#[0-9a-fA-F]{3,8}\b/);
      if (hex) {
        pushToken(out, 'number', hex[0]);
        i += hex[0].length;
        continue;
      }
    }

    if (ch === '-' && line[i + 1] === '-') {
      const v = line.slice(i).match(/^--[A-Za-z0-9_-]+/);
      if (v) {
        pushToken(out, 'variable', v[0]);
        i += v[0].length;
        continue;
      }
    }

    if (ch >= '0' && ch <= '9') {
      const num = line.slice(i).match(/^\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw|vmin|vmax|deg|ms|s|fr|ch)?/);
      if (num) {
        pushToken(out, 'number', num[0]);
        i += num[0].length;
        continue;
      }
    }

    if (/[A-Za-z_-]/.test(ch)) {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_-]/.test(line[j])) j++;
      const word = line.slice(i, j);
      let k = j;
      while (k < len && line[k] === ' ') k++;
      if (line[k] === ':' && line[k + 1] !== ':') {
        pushToken(out, 'key', word);
      } else if (line[k] === '(') {
        pushToken(out, 'function', word);
      } else {
        pushToken(out, 'plain', word);
      }
      i = j;
      continue;
    }

    if ('{}:;,()>'.includes(ch)) {
      pushToken(out, 'operator', ch);
      i++;
      continue;
    }

    pushToken(out, 'plain', ch);
    i++;
  }

  return out;
}

function tokenizeMarkdown(line: string, state: ScanState): SyntaxToken[] {
  const out: SyntaxToken[] = [];
  const trimmed = line.trimStart();

  if (trimmed.startsWith('```')) {
    state.inCodeFence = !state.inCodeFence;
    pushToken(out, 'section', line);
    return out;
  }

  if (state.inCodeFence) {
    pushToken(out, 'string', line);
    return out;
  }

  if (/^#{1,6}\s/.test(trimmed)) {
    pushToken(out, 'heading', line);
    return out;
  }

  if (trimmed.startsWith('>')) {
    pushToken(out, 'comment', line);
    return out;
  }

  let i = 0;
  const listMatch = line.match(/^(\s*(?:[-*+]|\d+\.)\s+)/);
  if (listMatch) {
    pushToken(out, 'operator', listMatch[1]);
    i = listMatch[1].length;
  }

  while (i < line.length) {
    const ch = line[i];
    if (ch === '`') {
      const end = line.indexOf('`', i + 1);
      if (end !== -1) {
        pushToken(out, 'string', line.slice(i, end + 1));
        i = end + 1;
        continue;
      }
    }
    if (ch === '*' && line[i + 1] === '*') {
      const end = line.indexOf('**', i + 2);
      if (end !== -1) {
        pushToken(out, 'keyword', line.slice(i, end + 2));
        i = end + 2;
        continue;
      }
    }
    if (ch === '[') {
      const linkMatch = line.slice(i).match(/^\[[^\]]+\]\([^)]+\)/);
      if (linkMatch) {
        pushToken(out, 'attr', linkMatch[0]);
        i += linkMatch[0].length;
        continue;
      }
    }
    pushToken(out, 'plain', ch);
    i++;
  }

  return out;
}

// Cap full syntax tokenization on huge files (> 3500 lines or > 300KB) so editing remains instant 60fps
export const MAX_HIGHLIGHT_LINES = 3500;
export const MAX_HIGHLIGHT_CHARS = 300_000;

export function tokenizeDocument(content: string, language: EditorLanguageId): SyntaxToken[][] {
  const lines = content.split('\n');
  if (language === 'plain' || lines.length > MAX_HIGHLIGHT_LINES || content.length > MAX_HIGHLIGHT_CHARS) {
    return lines.map((line) => (line ? [{ kind: 'plain', text: line }] : []));
  }

  const state: ScanState = { inBlockComment: false, inCodeFence: false };

  return lines.map((line) => {
    if (!line) return [];
    switch (language) {
      case 'javascript':
        return tokenizeJsTs(line, false, state);
      case 'typescript':
        return tokenizeJsTs(line, true, state);
      case 'json':
        return tokenizeJson(line);
      case 'shell':
        return tokenizeShell(line);
      case 'yaml':
        return tokenizeYaml(line);
      case 'env':
        return tokenizeEnv(line);
      case 'ini':
        return tokenizeIni(line);
      case 'conf':
        return tokenizeConf(line);
      case 'html':
        return tokenizeHtml(line, state);
      case 'css':
        return tokenizeCss(line, state);
      case 'markdown':
        return tokenizeMarkdown(line, state);
      default:
        return [{ kind: 'plain', text: line }];
    }
  });
}
