export interface SensitiveValueRange {
  keyName: string;
  valueFrom: number;
  valueTo: number;
  rawValue: string;
  copyValue: string;
}

const EXPLICIT_SENSITIVE_KEYS = new Set([
  'database_url', 'db_url', 'mongo_uri', 'mongodb_uri', 'redis_url', 'amqp_url',
  'postgres_url', 'mysql_url', 'smtp_url', 'auth', '_auth', 'auth_token',
  'authtoken', 'api_key', 'apikey', 'secret_key', 'private_key', 'access_key',
  'auth_key', 'master_key', 'app_key', 'signing_key', 'encryption_key', 'db_key', 'jwt_key',
]);

const SENSITIVE_WORDS = new Set([
  'password', 'passwd', 'pwd', 'pass', 'passphrase', 'secret', 'token', 'private',
  'credential', 'credentials', 'cookie', 'session', 'jwt', 'bearer', 'dsn', 'signing',
  'encryption', 'webhook', 'oauth', 'cert', 'certificate', 'auth', 'apikey', 'authtoken',
  'clientsecret', 'accesskey', 'secretkey', 'privatekey',
]);

function basename(path: string): string {
  return path.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
}

export function isEnvironmentFile(path: string): boolean {
  const name = basename(path);
  return name === '.env' || name.startsWith('.env.') || name.endsWith('.env') ||
    name === '.envrc' || name === '.flaskenv' || name === '.dev.vars' ||
    name.startsWith('.dev.vars.') || name.endsWith('.secret') || name.endsWith('.secrets') ||
    name === '.npmrc' || name === '.pypirc' || name === '.netrc' || name === '.pgpass';
}

function normalizedKey(keyName: string): string {
  return keyName
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .toLowerCase()
    .replace(/^_+|_+$/g, '');
}

export function isSensitiveEnvKey(keyName: string): boolean {
  const normalized = normalizedKey(keyName);
  if (!normalized || /(^|_)(public_key|sort_key|hotkey|keyboard|keybind|pass_through|compass|bypass)(_|$)/.test(normalized)) {
    return false;
  }
  if (EXPLICIT_SENSITIVE_KEYS.has(normalized)) return true;
  if (normalized === 'key' || normalized.endsWith('_key')) return true;
  if (/(?:^|_)(?:database|db|mongo(?:db)?|redis|amqp|postgres|mysql|smtp)(?:_url|_uri)$/.test(normalized)) {
    return true;
  }
  const words = normalized.split('_').filter(Boolean);
  if (words.some((word) => SENSITIVE_WORDS.has(word))) return true;
  if (words.includes('key') && words.some((word) => ['api', 'secret', 'private', 'access', 'auth', 'master', 'app', 'signing', 'encryption', 'db', 'jwt', 'client'].includes(word))) {
    return true;
  }
  return false;
}

function findUnescapedQuote(line: string, quote: string, start: number): number {
  for (let index = start; index < line.length; index += 1) {
    if (line[index] !== quote) continue;
    let backslashes = 0;
    for (let previous = index - 1; previous >= start && line[previous] === '\\'; previous -= 1) backslashes += 1;
    if (backslashes % 2 === 0) return index;
  }
  return -1;
}

function hasEmbeddedUrlCredentials(value: string): boolean {
  return /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i.test(value);
}

function parseAssignment(line: string, fileName: string): SensitiveValueRange | null {
  let start = 0;
  while (start < line.length && /\s/.test(line[start])) start += 1;
  if (start >= line.length || line[start] === '#' || ((fileName === '.npmrc' || fileName === '.pypirc') && line[start] === ';')) return null;
  if (line.startsWith('export ', start)) start += 7;

  const equals = line.indexOf('=', start);
  if (equals < 0) return null;
  const keyName = line.slice(start, equals).trim();
  if (!keyName || !/^[A-Za-z0-9_./:-]+$/.test(keyName)) return null;
  const keyIsSensitive = isSensitiveEnvKey(keyName);

  let valueFrom = equals + 1;
  while (valueFrom < line.length && /\s/.test(line[valueFrom])) valueFrom += 1;
  if (valueFrom >= line.length) return null;
  const quote = line[valueFrom];
  if (quote === '"' || quote === "'") {
    const closingQuote = findUnescapedQuote(line, quote, valueFrom + 1);
    if (closingQuote < 0) return null;
    const innerFrom = valueFrom + 1;
    const rawValue = line.slice(innerFrom, closingQuote);
    if (!rawValue.trim() || (!keyIsSensitive && !hasEmbeddedUrlCredentials(rawValue))) return null;
    return { keyName, valueFrom: innerFrom, valueTo: closingQuote, rawValue, copyValue: rawValue };
  }

  let valueTo = line.length;
  for (let index = valueFrom; index < line.length; index += 1) {
    if (line[index] === '#' && index > valueFrom && /\s/.test(line[index - 1])) {
      valueTo = index;
      break;
    }
  }
  while (valueTo > valueFrom && /\s/.test(line[valueTo - 1])) valueTo -= 1;
  const rawValue = line.slice(valueFrom, valueTo);
  if (!rawValue.trim()) return null;
  if (!keyIsSensitive && !hasEmbeddedUrlCredentials(rawValue)) return null;
  if (/^[^\s:@]+:[^\s/@]+@/.test(rawValue)) {
    return { keyName, valueFrom, valueTo, rawValue, copyValue: rawValue };
  }
  return { keyName, valueFrom, valueTo, rawValue, copyValue: rawValue };
}

function parseNetrc(line: string): SensitiveValueRange | null {
  if (line.trimStart().startsWith('#')) return null;
  let index = 0;
  while (index < line.length) {
    while (index < line.length && /\s/.test(line[index])) index += 1;
    const wordFrom = index;
    while (index < line.length && !/\s/.test(line[index])) index += 1;
    if (line.slice(wordFrom, index).toLowerCase() !== 'password') continue;
    while (index < line.length && /\s/.test(line[index])) index += 1;
    const quote = line[index];
    const quoted = quote === '"' || quote === "'";
    const valueFrom = quoted ? index + 1 : index;
    let valueTo = valueFrom;
    if (quoted) {
      const close = findUnescapedQuote(line, quote, valueFrom);
      if (close < 0) return null;
      valueTo = close;
    } else {
      while (valueTo < line.length && !/\s/.test(line[valueTo])) valueTo += 1;
    }
    const rawValue = line.slice(valueFrom, valueTo);
    if (rawValue) return { keyName: 'password', valueFrom, valueTo, rawValue, copyValue: rawValue };
  }
  return null;
}

function parsePgpass(line: string): SensitiveValueRange | null {
  const columns: Array<{ from: number; to: number; value: string }> = [];
  let from = 0;
  let value = '';
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '\\' && index + 1 < line.length && line[index + 1] === ':') {
      value += ':';
      index += 1;
    } else if (character === ':') {
      columns.push({ from, to: index, value });
      value = '';
      from = index + 1;
    } else {
      value += character;
    }
  }
  columns.push({ from, to: line.length, value });
  if (columns.length !== 5) return null;
  const password = columns[4];
  if (!password || !password.value || password.value === '*') return null;
  const rawValue = line.slice(password.from, password.to);
  return { keyName: 'password', valueFrom: password.from, valueTo: password.to, rawValue, copyValue: password.value };
}

export function parseSensitiveValue(line: string, path: string): SensitiveValueRange | null {
  const fileName = basename(path);
  if (fileName === '.netrc') return parseNetrc(line);
  if (fileName === '.pgpass') return parsePgpass(line);
  return parseAssignment(line, fileName);
}

export function maskSensitiveEnvLine(line: string, path: string): string {
  const range = parseSensitiveValue(line, path);
  if (!range) return line;
  return `${line.slice(0, range.valueFrom)}${'•'.repeat(range.valueTo - range.valueFrom)}${line.slice(range.valueTo)}`;
}
