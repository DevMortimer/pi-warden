import { createHash } from "node:crypto";

const REPLACEMENT = "[redacted]";

/** Credential-key names that appear in assignments and config values: `api_key=`, `password:`, `secret`, etc. */
const CREDENTIAL_KEYS = /(?:api[_-]?key|apikey|access[_-]?key|secret[_-]?key|client[_-]?secret|private[_-]?key|passw(?:or)?d|passphrase|token|secret|credentials?)/i.source;

/**
 * `&` ends an unquoted value only as a separator: before another `name=` (a URL query), a second `&` (`&&`), or
 * whitespace or the end. Otherwise it is part of the value, as in a password.
 */
const VALUE_AMPERSAND = String.raw`&(?![a-z_][\w.-]*=|&|\s|$)`;

/**
 * Anchored credential-key name: lookbehind prevents restarting mid-identifier, and atomic lookaheads prevent O(N^2)
 * backtracking on repeated key names (`tokentokentoken...`) with no assignment operator or value.
 */
function credentialKeyName(operator: string): string {
  return String.raw`(?<![a-z0-9_-])(?=[a-z0-9_-]+${operator})(?=[a-z0-9_-]*?(?:${CREDENTIAL_KEYS}))[a-z0-9_-]+`;
}

/** Fast precheck so 200 KB inputs without any credential key name skip the lookbehind-anchored assignment regexes. */
const HAS_CREDENTIAL_KEY = new RegExp(CREDENTIAL_KEYS, "i");

/** PEM private key block; forbidding nested `-----BEGIN ` keeps unclosed headers O(N) instead of O(N^2). */
const PEM_PRIVATE_KEY_SOURCE = String.raw`-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[^-]|-(?!----BEGIN ))*?-----END [A-Z ]*PRIVATE KEY-----`;
const REDACT_PEM_PRIVATE_KEY = new RegExp(PEM_PRIVATE_KEY_SOURCE, "g");
const REDACT_QUOTED_CREDENTIAL = new RegExp(`(${credentialKeyName(String.raw`\s*[=:]`)}\\s*[=:]\\s*)(["'])[^"'\\n]*\\2`, "gi");
const REDACT_UNQUOTED_CREDENTIAL = new RegExp(`(${credentialKeyName(String.raw`\s*[=:]`)}\\s*[=:]\\s*["']?)((?:[^\\s"'&;]|${VALUE_AMPERSAND})+)`, "gi");

function isAsciiLetter(code: number): boolean {
  return (code >= 97 && code <= 122) || (code >= 65 && code <= 90);
}

function isSchemeChar(code: number): boolean {
  return isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 43 || code === 45 || code === 46;
}

function isWhitespaceAt(text: string, index: number, code: number): boolean {
  if (code <= 32) return code === 32 || (code >= 9 && code <= 13);
  return code >= 160 && /\s/.test(text[index]!);
}

/**
 * Single-pass O(N) scan for `<scheme>://<user>:<pass>@` anchored on `://` rather than an unanchored scheme regex
 * (which backtracks O(N^2) on long alphanumeric runs) or a negative lookbehind (which misses unified diff lines like
 * `+https://user:pass@host` because `+` and `-` are valid scheme characters).
 */
function scanUrlCredentials(text: string): Array<{ authStart: number; passStart: number; atIndex: number }> {
  const matches: Array<{ authStart: number; passStart: number; atIndex: number }> = [];
  let pos = 0;
  while (pos < text.length) {
    const sep = text.indexOf("://", pos);
    if (sep === -1) break;
    // Walk backward across scheme chars; `:` and `/` are not scheme chars, so scans never cross an earlier `://`.
    let hasSchemeLetter = false;
    for (let i = sep - 1; i >= 0; i--) {
      const code = text.charCodeAt(i);
      if (!isSchemeChar(code)) break;
      if (isAsciiLetter(code)) hasSchemeLetter = true;
    }
    const authStart = sep + 3;
    let colon = -1;
    let j = authStart;
    while (j < text.length) {
      const code = text.charCodeAt(j);
      if (code === 64 || code === 47 || isWhitespaceAt(text, j, code)) break; // `@`, `/`, or whitespace
      if (code === 58 && colon === -1) colon = j; // first `:` separates user from password
      j++;
    }
    if (hasSchemeLetter && j < text.length && text.charCodeAt(j) === 64 && colon > authStart && colon + 1 < j) {
      matches.push({ authStart, passStart: colon + 1, atIndex: j });
      pos = j + 1;
    } else if (j < text.length && text.charCodeAt(j) === 47 && j > authStart && text.charCodeAt(j - 1) === 58) {
      // Stopped at `/` right after `:`, which may begin a nested `://` (e.g. `http://a://u:p@host`).
      pos = j - 1;
    } else {
      pos = j + 1;
    }
  }
  return matches;
}

/** Any scheme, not just http(s): database and broker URLs (`postgres://`, `mysql://`, `redis://`, `amqp://`) carry passwords too. */
function redactUrlCredentials(text: string): string {
  const matches = scanUrlCredentials(text);
  if (matches.length === 0) return text;
  const parts: string[] = [];
  let last = 0;
  for (const match of matches) {
    parts.push(text.slice(last, match.authStart), REPLACEMENT);
    last = match.atIndex;
  }
  parts.push(text.slice(last));
  return parts.join("");
}

/** Best-effort credential scrubbing for text that leaves the machine. Ordered: multi-token shapes before bare tokens. */
const RULES: Array<[RegExp, string] | ((text: string) => string)> = [
  (text) => (text.includes("-----BEGIN ") && text.includes("-----END ") ? text.replace(REDACT_PEM_PRIVATE_KEY, REPLACEMENT) : text),
  // Keep `\s+` inside the optional scheme group so `authorization:` + trailing spaces cannot backtrack O(N^2).
  [/(authorization\s*[:=]\s*)(?:(?:basic|bearer|token)\s+)?\S+/gi, `$1${REPLACEMENT}`],
  [/\b(bearer\s+)\S+/gi, `$1${REPLACEMENT}`],
  // Quoted values can hold spaces (passphrases), so a quoted value is redacted whole before the unquoted rule.
  (text) => {
    if ((!text.includes("=") && !text.includes(":")) || !HAS_CREDENTIAL_KEY.test(text)) return text;
    return text.replace(REDACT_QUOTED_CREDENTIAL, `$1$2${REPLACEMENT}$2`).replace(REDACT_UNQUOTED_CREDENTIAL, `$1${REPLACEMENT}`);
  },
  redactUrlCredentials,
  [/\bsk-[A-Za-z0-9_-]{8,}/g, REPLACEMENT],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g, REPLACEMENT],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}/g, REPLACEMENT],
  [/\bAKIA[0-9A-Z]{16}\b/g, REPLACEMENT],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, REPLACEMENT],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, REPLACEMENT],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, REPLACEMENT],
];

export function redact(text: string): string {
  let out = text;
  for (const rule of RULES) out = typeof rule === "function" ? rule(out) : out.replace(rule[0], rule[1]);
  return out;
}

// ---------------------------------------------------------------------------
// Detection: what earns the "possible credentials" notice. Redaction above stays broad on purpose (it protects what
// leaves the machine); the notice must not fire on a name. `secret: boolean`, `TYPESAFE_API_KEY`, `savedKey`,
// `token: string` and `password=<your password>` are code and prose about credentials, not credentials.

/** Token shapes that are a credential by construction. */
const TOKEN_SHAPES: RegExp[] = [
  new RegExp(PEM_PRIVATE_KEY_SOURCE, "g"),
  // Exclude owner/repo slug segments (`sk-owner/repo`, `owner/sk-repo`) while keeping standalone keys and URL query values.
  /(?<![A-Za-z0-9._/-])\bsk-[A-Za-z0-9_-]{16,}(?![A-Za-z0-9_-]|\/[A-Za-z0-9._-])/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];
/** Single `=` or `:` assignment operator, excluding comparisons (`==`, `!=`, `<=`, `>=`), arrows (`=>`), and `::`. */
const ASSIGN_OP = String.raw`(?:(?<![!<>=])=(?![=>])|(?<!:):(?![:=]))`;
/** Backslash allowed inside a value except before JSON-escaped line breaks, tabs, or quotes (`\n`, `\r`, `\t`, `\"`, `\'`). */
const VALUE_ESCAPE = String.raw`\\(?![nrt"'])`;
/** `api_key=value`, `PASSWORD: value`: a credential-key name assigned a value on the same line. */
const CREDENTIAL_ASSIGNMENT = new RegExp(`${credentialKeyName(`[ \\t]*${ASSIGN_OP}`)}[ \\t]*${ASSIGN_OP}[ \\t]*["']?((?:[^\\s"'&;,\\\\)]|${VALUE_AMPERSAND}|${VALUE_ESCAPE})+)`, "gi");
const HEADER_VALUE = String.raw`((?:[^\s"'\\]|${VALUE_ESCAPE})+)`;
/** Assignments and headers whose value must still look like a secret. */
const ASSIGNMENTS: RegExp[] = [
  CREDENTIAL_ASSIGNMENT,
  new RegExp(`authorization[ \\t]*${ASSIGN_OP}[ \\t]*(?:(?:basic|bearer|token)[ \\t]+)?${HEADER_VALUE}`, "gi"),
  new RegExp(`\\bbearer[ \\t]+${HEADER_VALUE}`, "gi"),
];
/**
 * Code that follows `key =` or `key: value` in a source file, not a credential value: a call or an index on a
 * code-style name (`readKeySync(configPath`, `tokens.map((t`, `opts?.filter(x`, `arr[0]`), an unclosed Python/JS
 * slice truncated at `,` (`X_train[:`), a non-null assertion (`match[1]!.split(`), an arrow body (`x => y`), a
 * template literal (`` `x${y}` ``, `` tag`/\s+/` ``), or a type name with type arguments (`Record<string`,
 * `Map<string, Token>`).
 *
 * The name of a call or an index must read as code: camelCase, PascalCase, dotted path, or a lowercase/snake_case
 * call with code-shaped arguments. Values like `Pa9ss(9xyz`, `Tr0ub(4dor)&3xK9`, and `abc[123]DEFghi789` stay
 * credentials; `tests/credential-shapes.test.ts` carries them in assignment form.
 *
 * Every pattern here is linear. A repeated group must not overlap the character class that starts the next
 * iteration: an earlier version wrote the name alternatives as `[a-z]+(?:[A-Z][\w$]*)+`, whose `[\w$]*` could eat the
 * capital that the next iteration needed, so it backtracked exponentially on a long mixed-case value and froze the
 * guard on a recorded tool result.
 */
const CODE_VALUE: RegExp[] = [
  /^(?:[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+|[a-z]+(?:[A-Z][a-z0-9_$]*)+|[A-Z][a-z]+(?:[A-Z][a-z0-9_$]*)*)\s*[(\[]/,
  /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*\s*\[[^\]\n]*\]\s*(?:[.!(\[]|$)/,
  /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*\s*\[(?:[+-]?\d*|[A-Za-z_]\w*)?:(?:[+-]?\d*|[A-Za-z_]\w*)?(?::(?:[+-]?\d*|[A-Za-z_]\w*)?)?$/,
  /=>/,
  /`|\$\{/,
  /^[A-Z][\w$]*\s*</,
];
const LOWER_OR_SNAKE_CALLEE = /^(?:[a-z]{2,}|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)$/;
const PLAIN_NUMBER = /^[+-]?\d+(?:[,_]\d+)*(?:\.\d+)?$/;

function isCodeIdentifier(value: string): boolean {
  if (!value) return false;
  if (/^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/.test(value)) return true;
  if (/^[A-Z][A-Z0-9_]*$/.test(value)) return true;
  if (/^[a-z]+(?:[_-][a-z]+)+$/.test(value)) return true;
  if (/^[a-z_][a-z0-9_]*$/.test(value)) return !/\d{3,}/.test(value) && (value.match(/\d/g)?.length ?? 0) <= 2;
  if (/^[A-Z][a-z]+(?:[A-Z][a-z0-9]*)*$/.test(value) || /^[a-z]+(?:[A-Z][a-z0-9]*)+$/.test(value)) {
    return (value.match(/\d/g)?.length ?? 0) <= 1;
  }
  return false;
}

function isCodeExpression(value: string, depth = 0): boolean {
  if (CODE_VALUE.some(pattern => pattern.test(value))) return true;
  if (depth >= 2) return false;
  const open = value.indexOf("(");
  if (open <= 0) return false;
  const callee = value.slice(0, open).trimEnd();
  if (!LOWER_OR_SNAKE_CALLEE.test(callee)) return false;
  let rest = value.slice(open + 1);
  const close = rest.indexOf(")");
  if (close !== -1) {
    const after = rest.slice(close + 1).trim();
    if (after && !/^[.!(\[)]/.test(after)) return false;
    rest = rest.slice(0, close);
  }
  const arg = rest.trim();
  if (!arg || PLAIN_NUMBER.test(arg) || isCodeIdentifier(arg)) return true;
  const eq = arg.indexOf("=");
  if (eq > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(arg.slice(0, eq).trim())) {
    const rhs = arg.slice(eq + 1).trim();
    if (PLAIN_NUMBER.test(rhs) || isCodeIdentifier(rhs) || isCodeExpression(rhs, depth + 1)) return true;
  }
  return isCodeExpression(arg, depth + 1);
}

/** Words that sit after `secret:` in code and docs. */
const NOT_VALUES = new Set(["boolean", "string", "number", "object", "any", "unknown", "null", "undefined", "true", "false", "none", "nil", "void", "never", "required", "optional", "redacted", "hidden", "masked", "omitted", "unset", "missing", "empty", "changeme", "example", "placeholder", "password", "secret", "token", "value", "text", "str", "int", "bytes", "yes", "no", "on", "off", "auto", "default", "bearer", "basic", "env", "process", "os", "environ", "config", "settings", "input", "output", "prompt"]);

const LEADING_WRAP = "`\"'([{<";
const TRAILING_WRAP = "`\"')]}>.,;";
const QUOTE_WRAP = "`\"'";
const TRAIL_PUNCT = ".,;";

/** Linear wrapper strip: unanchored end-of-string alternation (`/[.,;]+$/g`) backtracks O(N^2) on long runs before a tail char. */
function stripOuter(value: string, leading: string, trailing: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && leading.includes(value[start]!)) start++;
  while (end > start && trailing.includes(value[end - 1]!)) end--;
  return value.slice(start, end);
}

function stripCodeWrapper(raw: string): string {
  let start = 0;
  let end = raw.length;
  while (start < end && QUOTE_WRAP.includes(raw[start]!)) start++;
  if (end > start && QUOTE_WRAP.includes(raw[end - 1]!)) {
    while (end > start && QUOTE_WRAP.includes(raw[end - 1]!)) end--;
  } else if (end > start && TRAIL_PUNCT.includes(raw[end - 1]!)) {
    while (end > start && TRAIL_PUNCT.includes(raw[end - 1]!)) end--;
  }
  return raw.slice(start, end);
}

/**
 * A value shape, not a name: at least 8 characters, not a type word or placeholder (`<redacted>`, `***`, `REDACTED`,
 * `xxxx`), not a plain number (`19415506`, `19,415,506`), not an identifier or expression in code (`findSecrets(text)`,
 * `output.secretIds`, `match[1]!.split(/\s+/`, a type name), not a reference to somewhere the value lives (`$VAR`,
 * `${...}`, `process.env.X`, `<your key>`, `[redacted]`), not an all-caps identifier, and with the mixture of
 * character classes that keys have (digits with letters, or both cases with punctuation).
 */
export function looksLikeSecretValue(value: string): boolean {
  const raw = value.trim();
  const text = stripOuter(raw, LEADING_WRAP, TRAILING_WRAP);
  if (text.length < 8 || text.length > 512) return false;
  if (/^<[^<>]*>$/.test(raw)) return false; // an angle-bracket placeholder: <redacted>, <...>, <sk-live-token>
  if (/\\[nrt]/.test(raw)) return false; // JSON-escaped line breaks or tabs belong to serialized prose, not credentials
  // Check code expressions before stripping brackets/parens so balanced indexes (`prompt_ids[1:]`) keep their closing `]`.
  const codeCandidate = stripCodeWrapper(raw);
  if (isCodeExpression(codeCandidate)) return false;
  if (codeCandidate.startsWith("[") && !codeCandidate.includes("]")) {
    const firstElement = codeCandidate.slice(1).trim();
    if (isCodeIdentifier(firstElement) || isCodeExpression(firstElement)) return false;
  }
  const lower = text.toLowerCase();
  if (NOT_VALUES.has(lower)) return false;
  if (/^[$%<\[{*]|^(?:process|os|env|settings|config|secrets?|vault|keychain|import\.meta)\.|^\$?\{|^\*+$|^x+$|^(?:your|my|the|a|an)[-_ ]/i.test(text)) return false;
  if (/^\d+(?:[,_]\d+)*$/.test(text)) return false; // a plain number, separators allowed: 19415506, 797330_123, 19,415,506
  // Metric key=number pairs (`total=20260.8M`, `count=1500k`, `p95=12.4ms`) after labels such as `tokenTurns:` are telemetry, not secrets.
  if (/^(?:[a-zA-Z_][\w.-]*=)?[+-]?\d+(?:[,_]\d+)*(?:\.\d+)?(?:%|k|m|g|t|b|kb|mb|gb|tb|kib|mib|gib|tib|ms|us|ns|s|h|d|x|bps|rps|ops|hz)?$/i.test(text)) return false;
  if (isCodeExpression(text)) return false; // a call, an index, an arrow body, or a template substitution
  if (/^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)+$/.test(text)) return false; // a property access: output.secretIds, opts?.value
  if (/^[A-Z][A-Z0-9_]{6,}$/.test(text)) return false; // an environment variable name
  if (/^[A-Z][a-z]+(?:[A-Z][a-z0-9]*)*$/.test(text) && !/\d{3,}/.test(text)) return false; // a class or type name in code
  if (/^[a-z]+(?:[A-Z][a-z0-9]*)+$/.test(text) && !/\d{3,}/.test(text)) return false; // a camelCase identifier
  if (/^[a-z]+(?:[_-][a-z]+)+$/.test(text)) return false; // snake or kebab words such as synthetic-secret
  if (/^\/|^\.\.?\//.test(text)) return false; // a path
  const digits = /\d/.test(text), lowerCase = /[a-z]/.test(text), upperCase = /[A-Z]/.test(text), symbol = /[^A-Za-z0-9]/.test(text);
  const classes = [digits, lowerCase, upperCase, symbol].filter(Boolean).length;
  return classes >= 2 && (digits || (lowerCase && upperCase));
}

/**
 * Words that name the value as a stand-in. They are rare in a real key and common in fixtures, docs, and tests.
 * `distinctive` markers are unambiguous enough to match inside a value; the rest must sit between separators.
 */
const SYNTHETIC_MARKERS = ["synthetic", "devtok", "example", "sample", "dummy", "fake", "placeholder", "changeme", "hunter2", "deadbeef", "cafebabe", "notreal", "foobar", "lorem", "acme"];
const SYNTHETIC_SEGMENTS = new Set(["test", "tests", "demo", "sample", "fake", "dummy", "staging", "sandbox", "localdev", "example", "examples", "placeholder", "notreal", "redacted", "masked", "changeme", "hunter2"]);
/** Values a doc or a fixture pastes as an example body: a run of the alphabet, a digit ladder, or one repeated unit. */
const SEQUENCE_RUN = 6;

/** An ascending or descending run of consecutive code points, such as `0123456789` or `abcdefghij`. */
function hasSequenceRun(text: string, min = SEQUENCE_RUN): boolean {
  let ascending = 1;
  let descending = 1;
  for (let index = 1; index < text.length; index++) {
    const step = text.charCodeAt(index) - text.charCodeAt(index - 1);
    ascending = step === 1 ? ascending + 1 : 1;
    descending = step === -1 ? descending + 1 : 1;
    if (ascending >= min || descending >= min) return true;
  }
  return false;
}

/** One unit repeated to fill the value (`abcabcabc`) or three or fewer distinct characters (`aaaa1111`). */
function isRepetitive(text: string): boolean {
  const lower = text.toLowerCase();
  const seen = new Set<string>();
  for (const ch of lower) {
    seen.add(ch);
    if (seen.size > 3) break;
  }
  if (seen.size <= 3) return true;
  for (let period = 1; period <= 4; period++) {
    if (lower.length < period * 2 || lower.length % period !== 0) continue;
    let repeated = true;
    for (let i = period; i < lower.length; i++) {
      if (lower.charCodeAt(i) !== lower.charCodeAt(i - period)) {
        repeated = false;
        break;
      }
    }
    if (repeated) return true;
  }
  return false;
}

/**
 * True for a credential-shaped value that is a stand-in rather than a credential: a name that says so
 * (`sk-synthetic-`, `devtok_`), a sequence or repeat used as an example body (`sk-live-abcdefghij123456`,
 * `0123456789abcdef`), or a documented dummy (`AKIAIOSFODNN7EXAMPLE`). Test fixtures and docs are full of these,
 * and announcing them costs the user a steer per read. Judged from the value alone, in the offline pattern layer.
 */
export function syntheticish(value: string): boolean {
  const text = stripOuter(value.trim(), LEADING_WRAP, TRAILING_WRAP);
  if (!text) return false;
  const lower = text.toLowerCase();
  if (SYNTHETIC_MARKERS.some(marker => lower.includes(marker))) return true;
  for (const segment of lower.split(/[^a-z0-9]+/)) if (SYNTHETIC_SEGMENTS.has(segment)) return true;
  const body = lower.replace(/^[a-z0-9]{2,6}[^a-z0-9]+/, "").replace(/[^a-z0-9]/g, "");
  return hasSequenceRun(text) || hasSequenceRun(body) || isRepetitive(body);
}

/** An `https://` URL; its query is read for the parameters of a signed URL. */
const HTTPS_URL = /https:\/\/[^\s"'<>`]+/g;
/** The expiry that makes a URL a short-lived signed URL. */
const SIGNED_EXPIRY = /[?&](?:X-Amz-Expires|X-Goog-Expires|Expires|se)=/i;
/** The query signature of a signed URL: S3 (including temporary-credential session tokens) and GCS presigned URLs, CloudFront, and storage `token=` links. */
const SIGNED_PARAM = /[?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token|X-Goog-Signature|X-Goog-Credential|Signature|token)=([^&#]*)/gi;

/** Start and end offsets of every signature parameter value in a signed `https://` URL in `text`. */
function signedUrlSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const url of text.matchAll(HTTPS_URL)) {
    if (!SIGNED_EXPIRY.test(url[0])) continue;
    for (const param of url[0].matchAll(SIGNED_PARAM)) {
      const end = url.index + param.index + param[0].length;
      spans.push([end - param[1]!.length, end]);
    }
  }
  return spans;
}

/** A literal for a `RegExp`, for the parameter names that come from the user's config. */
function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Start and end offsets of the value of every listed share-link parameter in an `https://` URL in `text`. A share link
 * carries a token that is what makes the link openable at all, and the same link is reused rather than expiring, so
 * its token is a stand-in like a signed URL's signature: `security.shareLinkParams` names the parameters to read.
 */
function shareLinkSpans(text: string, shareLinkParams: readonly string[]): Array<[number, number]> {
  const names = [...new Set(shareLinkParams.map((name) => name.trim()).filter(Boolean))];
  if (!names.length) return [];
  // The value stops at a backslash because a JSON body writes `&` as `\u0026`, and the name is matched with its case.
  const pattern = new RegExp(`[?&](?:${names.map(escapeRegExp).join("|")})=([^&#\\\\]*)`, "g");
  const spans: Array<[number, number]> = [];
  for (const url of text.matchAll(HTTPS_URL)) {
    for (const param of url[0].matchAll(pattern)) {
      const end = url.index + param.index + param[0].length;
      spans.push([end - param[1]!.length, end]);
    }
  }
  return spans;
}

/** True when the value is a credential by construction, so a listed share-link parameter must not excuse it. */
function isTokenShape(value: string): boolean {
  return TOKEN_SHAPES.some((shape) => new RegExp(shape.source).test(value));
}

/**
 * True when every occurrence of `value` in `text` sits inside one of `spans`. A signed URL expires within minutes and
 * grants one object; issue-tracker and storage API responses are full of them. A listed share-link token is excused
 * on the same terms: a value that also appears outside the URL is a credential wherever it is, and is masked there.
 */
function onlyInsideSpans(value: string, spans: ReadonlyArray<[number, number]>, text: string): boolean {
  if (!spans.length) return false;
  let found = false;
  for (let index = text.indexOf(value); index !== -1; index = text.indexOf(value, index + 1)) {
    if (!spans.some(([start, end]) => index >= start && index + value.length <= end)) return false;
    found = true;
  }
  return found;
}

/**
 * Split credentials into the ones worth announcing and the stand-ins that are only traced. With `text`, a value found
 * only in the query signature of a signed URL is a stand-in too, as is a value found only in a share-link parameter
 * named by `shareLinkParams`. A credential by construction stays real even inside a listed parameter, so a real key
 * that a tool result puts in a listed parameter is still masked.
 */
export function partitionSecrets(secrets: readonly string[], text?: string, shareLinkParams: readonly string[] = []): { real: string[]; synthetic: string[] } {
  const real: string[] = [];
  const synthetic: string[] = [];
  const signed = text === undefined ? [] : signedUrlSpans(text);
  const shared = text === undefined ? [] : shareLinkSpans(text, shareLinkParams);
  for (const value of secrets) {
    // The span test first, so the default (no listed parameter) costs nothing.
    const standIn = syntheticish(value) || onlyInsideSpans(value, signed, text ?? "") || (onlyInsideSpans(value, shared, text ?? "") && !isTokenShape(value));
    (standIn ? synthetic : real).push(value);
  }
  return { real, synthetic };
}

/** The credential-shaped values in `text`, deduplicated. Empty when the text only talks about credentials. */
export function findSecrets(text: string): string[] {
  const found = new Set<string>();
  const checked = new Set<string>();
  const recordIfSecret = (value: string): void => {
    if (!value || checked.has(value)) return;
    checked.add(value);
    if (looksLikeSecretValue(value)) found.add(value);
  };
  const hasPem = text.includes("-----BEGIN ") && text.includes("-----END ");
  for (let i = 0; i < TOKEN_SHAPES.length; i++) {
    if (i === 0 && !hasPem) continue;
    for (const match of text.matchAll(TOKEN_SHAPES[i]!)) found.add(match[0]);
  }
  const hasCredAssign = (text.includes("=") || text.includes(":")) && HAS_CREDENTIAL_KEY.test(text);
  for (const rule of ASSIGNMENTS) {
    if (rule === CREDENTIAL_ASSIGNMENT && !hasCredAssign) continue;
    for (const match of text.matchAll(rule)) if (match[1]) recordIfSecret(match[1]);
  }
  for (const match of scanUrlCredentials(text)) {
    recordIfSecret(text.slice(match.passStart, match.atIndex));
  }
  return [...found];
}

/**
 * `text` with every credential value that `findSecrets` detects replaced by `[redacted]`: token shapes, credential-key
 * assignments, `Authorization` and `Bearer` values, and URL passwords. Stand-ins (`syntheticish`, signed URL
 * signatures) stay readable. Masking the whole detected set means a value is never announced without being masked.
 */
export function maskSecrets(text: string, shareLinkParams: readonly string[] = []): { text: string; masked: number } {
  const { real } = partitionSecrets(findSecrets(text), text, shareLinkParams);
  let out = text;
  let masked = 0;
  // Longest first, so a value that contains another is replaced whole.
  for (const value of real.sort((a, b) => b.length - a.length)) {
    if (!out.includes(value)) continue;
    out = out.split(value).join(REPLACEMENT);
    masked++;
  }
  return { text: out, masked };
}

/** A short, stable id for a set of secrets; the values themselves never leave `findSecrets`. */
export function secretFingerprint(secrets: readonly string[]): string {
  return createHash("sha256").update([...secrets].sort().join("\n")).digest("hex").slice(0, 12);
}

/** One fingerprint per distinct value, so repeats are detectable even when the surrounding set changes. */
export function secretIds(secrets: readonly string[]): string[] {
  return [...new Set(secrets)].map((s) => createHash("sha256").update(s).digest("hex").slice(0, 12)).sort();
}
