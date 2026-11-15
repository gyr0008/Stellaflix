'use strict';

// 诊断日志策略：统一规定崩溃报告/诊断日志的**脱敏规则**与**大小/数量边界**。
//
// 背景（Batch 4）：
// - 崩溃报告曾把 token、Cookie、密码、完整用户目录和未脱敏媒体地址原样落盘；
// - crash-logs/ 目录与若干单文件诊断日志没有任何上限，长时运行会无限写盘；
// - 脱敏必须同时覆盖**原始文本**与 **JSON 序列化后的形态**（JSON.stringify 会把 `)`
//   变成 `\\`、并给键值加引号，只按纯文本匹配会整段漏脱敏）。
//
// 本模块是纯函数模块：不读写固定路径、不依赖 Electron，测试可直接 require。
// 大小/数量常量集中在这里，main.js 与 wallpaper-engine-runtime.js 共用。

const DEFAULTS = {
  // crash-logs/ 目录：最多 8 个文件、合计最多 4 MB（先按总量淘汰最旧，再按数量淘汰最旧）
  crashLogMaxFiles: 8,
  crashLogMaxTotalBytes: 4 * 1024 * 1024,
  // 单份崩溃报告上限：prune 永远保留最新一份，若单文件本身无上限，
  // 一个巨型 stack 就能让目录总量突破 crashLogMaxTotalBytes。
  crashLogMaxFileBytes: 1024 * 1024,
  // 单个启动错误日志文件上限
  startupErrorMaxBytes: 1024 * 1024,
  // 单次 unresponsive 指标日志上限
  metricsMaxBytes: 256 * 1024,
};

// 查询串/表单里的敏感键（值一律不落盘）。
// 说明：`path`/`file`/`filepath`/`media`/`src` 是本地媒体代理地址的常见键
// （`...?token=...&path=<本地绝对路径>`），必须一并脱敏，否则完整隐私路径会落盘。
const SENSITIVE_QUERY_KEYS = [
  'token', 'access_token', 'refresh_token', 'id_token', 'device_token',
  'client_secret', 'clientSecret', 'app_secret', 'api_key', 'apikey', 'api_secret',
  'secret', 'password', 'passwd', 'pwd', 'credential', 'credentials',
  'authorization', 'auth', 'cookie', 'session', 'session_id', 'sessionid',
  'signature', 'sign', 'sig',
  'path', 'filepath', 'file', 'filename', 'media', 'src',
];
// `code`/`key` 不放进通用敏感键：它们同时是「错误码」「快捷键」这类诊断字段名
// （如 startup-state.json 的 `code: SF-BOOT-GPU`），整类脱掉会让日志失去可诊断性。
// 但查询串里的 `?code=` / `?key=` 仍按凭证处理（OAuth code 等），见 QUERY_ONLY_KEYS。
const QUERY_ONLY_KEYS = ['code', 'key'];

// header 名/关键词：Authorization、Cookie、Set-Cookie、 Bearer 等。
const SENSITIVE_HEADER_WORDS = [
  'authorization', 'proxy-authorization', 'cookie', 'set-cookie', 'x-auth-token',
  'x-api-key', 'token', 'bearer', 'signature', 'password', 'secret',
];

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const SAFE_LITERAL = /^(?:true|false|null|undefined|NaN|[\d.\-]+)$/i;

// 强凭证键：值即使正好是纯数字/布尔也一律脱敏（`password=12345`、`token=000111`）。
const STRICT_CREDENTIAL_KEY_RE = /(?:password|passwd|pwd|secret|token|cookie|authorization|proxy-authorization|session|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|signature)/i;

// 值是否为「纯数字/布尔」这类不含凭证嫌疑的字面量——是则不脱敏，避免误伤 `?code=200`。
function isSafeLiteralValue(key, value) {
  if (STRICT_CREDENTIAL_KEY_RE.test(String(key || ''))) return false;
  return SAFE_LITERAL.test(String(value == null ? '' : value).trim());
}

// 构造：`key` 后跟 `:` 或 `=`，值为 引号包裹 / 非分隔符连续串。
function buildKeyValueRegex(words, options = {}) {
  const alternation = words.map(escapeRegExp).join('|');
  // 非引号值在**空白处**停下：否则 `password=SECRET user=admin` 会把 `user=admin` 一起脱掉。
  const valuePart = options.wholeLine
    ? String.raw`([^\r\n]*)`
    : String.raw`(?:"[^"]*"|'[^']*'|[^\s,;&]+)`;
  const flags = options.caseInsensitive === false ? 'g' : 'gi';
  return new RegExp(String.raw`(\b(?:${alternation})\b\s*[:=]\s*)${valuePart}`, flags);
}

// 值整体替换为 `[redacted]`；纯数字/布尔字面量保留（正常诊断参数不得误伤）。
function redactValue(match, separator) {
  const value = match.slice(separator.length);
  if (isSafeLiteralValue(value)) return match;
  return separator + '[redacted]';
}

const JSON_KEY_VALUE_RE = new RegExp(
  String.raw`("(?:${SENSITIVE_QUERY_KEYS.concat(SENSITIVE_HEADER_WORDS).map(escapeRegExp).join('|')})"\s*:\s*)"(?:[^"\\]|\\.)*"`,
  'gi',
);

// 强凭证键：值即使不是字符串（数字/布尔）也必须脱敏，
// 否则 `{"password":12345}` 这类形态会原样落盘。
const STRICT_JSON_KV_RE = new RegExp(
  String.raw`("(?:password|passwd|pwd|secret|token|cookie|authorization|proxy-authorization|session|sessionid|session_id|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?secret|signature)"\s*:\s*)(?:"(?:[^"\\]|\\.)*"|-?[\d.]+|true|false|null)`,
  'gi',
);

const HEADER_KV_RE = buildKeyValueRegex(SENSITIVE_HEADER_WORDS);
const FORM_KV_RE = buildKeyValueRegex(SENSITIVE_QUERY_KEYS);
// Cookie/Set-Cookie 的值可能含多个 `;` 分隔项，整段脱敏，避免只脱掉第一项。
const COOKIE_KV_RE = buildKeyValueRegex(['cookie', 'set-cookie'], { wholeLine: true });
// authorization 的值可能是多段的（`Digest username="bob", uri="/x"`）或方案词不在常见表里，
// 只脱第一段会留下 `username=`/`uri=`；因此整个 header 值一律脱敏（与 Cookie 同策略）。
const AUTH_HEADER_KV_RE = buildKeyValueRegex(['authorization', 'proxy-authorization'], { wholeLine: true });
// 鉴权方案 + 令牌（含 `Basic dXNlcjpwYXNz` 这类中间有空格的值）。
// 必须先于 header 规则执行：否则 header 规则会先把方案词当成「值」脱掉，后面的令牌就漏了。
const AUTH_SCHEME_RE = /\b(Bearer|Basic|DPoP|Negotiate|Token|Digest|MAC|AWS4-HMAC-SHA256)\s+[A-Za-z0-9._~+/=-]{2,}/gi;

const USERINFO_RE = /\b([a-zA-Z][a-zA-Z0-9+.\-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/g;

// 查询串敏感参数：`?token=` / `&token=`，同时兼容 HTML 实体分隔符 `&amp;`。
const QUERY_KEYS = SENSITIVE_QUERY_KEYS.concat(QUERY_ONLY_KEYS);
const QUERY_RE = new RegExp(
  String.raw`([?&](?:${QUERY_KEYS.map(escapeRegExp).join('|')})=)([^&\s"']*)`,
  'gi',
);
const QUERY_AMP_RE = new RegExp(
  String.raw`(&amp;(?:${QUERY_KEYS.map(escapeRegExp).join('|')})=)([^&\s"']*)`,
  'gi',
);

// Windows 用户目录：**只替换用户名段**，保留盘符与后续路径（既藏住隐私，又保留取证价值）。
// 分隔符允许 1~2 个反斜杠：崩溃 extras 先经 JSON.stringify，路径里的 `\` 会变成 `\\`，
// 只匹配单个反斜杠会让 JSON 形态下的隐私路径整段漏脱敏。
// 大小写不敏感（`C:\users\...` 也常见）；lookahead 必须包含引号——
// JSON 值形如 `"C:\\Users\\Alice"` 时路径正好结束于用户名，而用户名类又排除了引号，
// 少这枚 lookahead 会让整段路径失配、原样落盘。
const WIN_USER_DIR_RE = /(\b[A-Za-z]:\\{1,2}(?:Users|Documents and Settings)\\+)([^\\\/\s"']+)(?=[\\/]|$|[,;\s"'])/gi;
// 正斜杠形态（部分日志把路径规范化成 `C:/Users/<name>/...`；JSON.stringify 不影响斜杠）
const WIN_USER_DIR_FWD_RE = /(\b[A-Za-z]:\/(?:Users|Documents and Settings)\/)([^\\\/\s"']+)(?=[\\/]|$|[,;\s"'])/gi;
// UNC / 设备路径前缀（`\\server\share\Users\...`、`\\?\C:\Users\...`）。
// 分隔符必须是 `\` 的 **1~2 个**：崩溃 extras 先经 JSON.stringify，路径里的每个
// `\` 会变成 `\\`，只匹配单个分隔符会让 JSON 形态的 UNC 路径整段漏脱敏。
const UNC_USER_DIR_RE = /(\\{1,2}[^\\\/\s"']+\\{1,2}[^\\\/\s"']+\\{1,2}(?:Users|Documents and Settings)\\+)([^\\\/\s"']+)(?=[\\/]|$|[,;\s"'])/gi;
// Unix 用户目录：要求 `/Users|home|root` 出现在路径起点（避免误伤 URL 里的 `/host/home/...`）
const UNIX_USER_DIR_RE = /(?<![\w:/])\/(Users|home|root)\/[^/\s/]+/gi;
// percent-encoded 形态（本地媒体代理 `?path=C%3A%5CUsers%5C<name>%5C...`）：
// 不解码就匹配不到，用户名会原样留在日志里。
const WIN_USER_DIR_ENCODED_RE = /(%5[Cc]|%2[Ff]|\/|\\)(Users|home|root)(%5[Cc]|%2[Ff])([^%\s&"']+)/gi;

// 统一的文本脱敏入口：原始日志文本与 JSON 序列化文本都走这里。
function redactSensitiveText(value) {
  if (value == null) return '';
  let text = typeof value === 'string' ? value : String(value);

  // 1) 强凭证 JSON 键（含数字/布尔值）——必须先于通用 JSON 键规则
  text = text.replace(STRICT_JSON_KV_RE, (match, separator) => separator + '"[redacted]"');

  // 2) JSON 键值形态："token":"...", "Authorization":"Bearer ..."（引号会让普通 header 规则失配）
  text = text.replace(JSON_KEY_VALUE_RE, (match, separator) => {
    const valuePart = match.slice(separator.length);
    const key = separator.replace(/^"|"$/g, '').replace(/\s*:$/, '');
    if (isSafeLiteralValue(key, valuePart.replace(/^"|"$/g, ''))) return match;
    return separator + '"[redacted]"';
  });

  // 3) 鉴权方案 + 令牌
  text = text.replace(AUTH_SCHEME_RE, '$1 [redacted]');

  // 4) authorization header：整行值（多段凭证）
  text = text.replace(AUTH_HEADER_KV_RE, (match, separator) => separator + '[redacted]');

  // 5) header 形态：Authorization: Bearer ...（含引号包裹的值）
  text = text.replace(HEADER_KV_RE, (match, separator) => {
    const valuePart = match.slice(separator.length);
    const key = separator.trim().replace(/:$/, '');
    if (isSafeLiteralValue(key, valuePart.replace(/^["']|["']$/g, ''))) return match;
    return separator + '[redacted]';
  });

  // 6) Cookie / Set-Cookie：整段值脱敏（多值 Cookie 只脱第一项会漏掉 session 等凭证）
  text = text.replace(COOKIE_KV_RE, (match, separator) => separator + '[redacted]');

  // 7) 裸 key=value（非 URL 文本里的 password=/access_token= 等）
  text = text.replace(FORM_KV_RE, (match, separator) => {
    const valuePart = match.slice(separator.length);
    const key = separator.trim().replace(/:$/, '');
    if (isSafeLiteralValue(key, valuePart.replace(/^["']|["']$/g, ''))) return match;
    return separator + '[redacted]';
  });

  // 8) URL userinfo（https://user:pass@host）
  text = text.replace(USERINFO_RE, '$1[redacted]:[redacted]@');

  // 9) 查询串敏感参数（含 `&amp;` 实体分隔符）
  text = text.replace(QUERY_RE, (match, separator) => {
    const valuePart = match.slice(separator.length);
    const key = separator.replace(/^[?&]/, '').replace(/=$/, '');
    if (isSafeLiteralValue(key, valuePart)) return match;
    return separator + '[redacted]';
  });
  text = text.replace(QUERY_AMP_RE, (match, separator) => {
    const valuePart = match.slice(separator.length);
    const key = separator.replace(/^&amp;/, '').replace(/=$/, '');
    if (isSafeLiteralValue(key, valuePart)) return match;
    return separator + '[redacted]';
  });

  // 10) Windows 用户目录（含 JSON 双写形态）
  text = text.replace(WIN_USER_DIR_RE, '$1~');
  text = text.replace(WIN_USER_DIR_FWD_RE, '$1~');
  text = text.replace(UNC_USER_DIR_RE, '$1~');

  // 11) Unix 用户目录
  text = text.replace(UNIX_USER_DIR_RE, '/$1/~');

  // 12) percent-encoded 用户目录（媒体代理地址）
  text = text.replace(WIN_USER_DIR_ENCODED_RE, '$1$2$3~');

  return text;
}

// 对象形态：先序列化再脱敏。直接 stringify 后再走文本规则，可覆盖
// `{"url":"...?token=..","userData":"C:\\Users\\.."}` 这类真实崩溃 extras。
function redactSensitiveJson(value) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch (e) {
    text = String(value);
  }
  return redactSensitiveText(text);
}

function listLogFiles(dir) {
  const fs = require('fs');
  const path = require('path');
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return [];
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.log'))
    .map((entry) => {
      const full = path.join(dir, entry.name);
      let stat = null;
      try { stat = fs.statSync(full); } catch (e) { /* 文件可能刚被删 */ }
      return { name: entry.name, full, size: stat ? stat.size : 0, mtimeMs: stat ? stat.mtimeMs : 0 };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);
}

// 目录边界淘汰：先按总字节删最旧，再按文件数删最旧。
// **永远保留最新的一份**：刚写入的崩溃报告必须存在，否则 `_diag` 返回的路径是失效的，
// 且「上限」会退化成「删光」。
function pruneLogFiles(dir, options = {}) {
  const fs = require('fs');
  const maxFiles = Math.max(1, Number(options.maxFiles) || DEFAULTS.crashLogMaxFiles);
  const maxTotalBytes = Math.max(1, Number(options.maxTotalBytes) || DEFAULTS.crashLogMaxTotalBytes);
  const rows = listLogFiles(dir);
  if (!rows.length) return [];
  const removed = [];
  const removedSet = new Set();
  let total = rows.reduce((sum, row) => sum + row.size, 0);

  // 1) 总量：从最旧开始删，跳过最新文件（rows[0]）
  for (let i = rows.length - 1; i >= 0 && total > maxTotalBytes; i -= 1) {
    const row = rows[i];
    if (i === 0) break;
    try { fs.unlinkSync(row.full); } catch (e) { continue; }
    removed.push(row.name);
    removedSet.add(row.name);
    total -= row.size;
  }

  // 2) 数量：仍从最旧开始，且至少保留 1 个
  const alive = () => rows.filter((row) => !removedSet.has(row.name));
  while (alive().length > maxFiles) {
    const candidates = alive();
    if (candidates.length <= 1) break;
    const victim = candidates[candidates.length - 1]; // 最旧
    try { fs.unlinkSync(victim.full); } catch (e) { removedSet.add(victim.name); continue; }
    removed.push(victim.name);
    removedSet.add(victim.name);
  }
  return removed;
}

// 读取文件尾部若干字节（用于「保留尾部 1/4」）。
function readTailBytes(file, maxBytes) {
  const fs = require('fs');
  let fd;
  try {
    const size = fs.statSync(file).size;
    const start = Math.max(0, size - maxBytes);
    const length = Math.min(maxBytes, size);
    if (length <= 0) return Buffer.alloc(0);
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, start);
    return buf;
  } catch (e) {
    return Buffer.alloc(0);
  } finally {
    if (fd != null) { try { fs.closeSync(fd); } catch (e) { /* ignore */ } }
  }
}

const TRUNCATE_MARKER = Buffer.from('[truncated]\n', 'utf8');

// 有界追加：最终文件大小**严格不超过 maxBytes**。
// 超限时保留「尾部 1/4 旧内容 + 本次内容尾部」，并留下截断标记。
function appendBounded(file, text, maxBytes) {
  const fs = require('fs');
  const path = require('path');
  const limit = Math.max(1, Number(maxBytes) || DEFAULTS.startupErrorMaxBytes);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const payload = Buffer.from(String(text == null ? '' : text), 'utf8');
    const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
    if (size + payload.length <= limit) {
      fs.appendFileSync(file, payload);
      return true;
    }
    // 需要截断：旧内容尾部保留 1/4，剩余空间全部给本次内容（也保留其尾部）
    const keepBytes = Math.floor(limit / 4);
    let keep = readTailBytes(file, keepBytes);
    let body = payload;
    let room = limit - TRUNCATE_MARKER.length - keep.length;
    if (room < 0) {
      // 旧内容尾部本身就把空间吃光了：砍掉旧内容尾部，优先保证本次内容有位置
      keep = keep.subarray(Math.min(keep.length, -room));
      room = limit - TRUNCATE_MARKER.length - keep.length;
      if (room < 0) { keep = Buffer.alloc(0); room = limit - TRUNCATE_MARKER.length; }
    }
    if (body.length > room) body = body.subarray(body.length - Math.max(0, room));
    // 必须**重写**而不是追加：否则旧内容还在，文件大小只会继续增长，上限形同虚设。
    fs.writeFileSync(file, Buffer.concat([TRUNCATE_MARKER, keep, body]));
    return true;
  } catch (e) {
    return false;
  }
}

module.exports = {
  DEFAULTS,
  SENSITIVE_QUERY_KEYS,
  SENSITIVE_HEADER_WORDS,
  redactSensitiveText,
  redactSensitiveJson,
  listLogFiles,
  pruneLogFiles,
  appendBounded,
};
