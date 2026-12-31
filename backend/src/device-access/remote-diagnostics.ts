import type Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';

export type RemoteDiagnosticInput = {
  source?: unknown;
  event?: unknown;
  severity?: unknown;
  method?: unknown;
  url?: unknown;
  targetUrl?: unknown;
  statusCode?: unknown;
  code?: unknown;
  message?: unknown;
  details?: unknown;
};

function shortText(value: unknown, max = 300): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\b(authorization)\b\s*([=:])\s*(?:bearer|basic)\s+[^\s;,]+/gi, '$1$2[REDACTED]')
    .replace(/\b(cookie|set-cookie)\b\s*([=:])\s*[^; \t]+(?:[ \t]*;[ \t]*[^; \t]+)*/gi, '$1$2[REDACTED]')
    .replace(/\b(password|passwd|passphrase|pwd|pass|token|access[_-]?token|refresh[_-]?token|session(?:[_-]?id)?|ticket|sid|jwt|secret|authorization|cookie|set-cookie|api[_-]?key)\b\s*([=:])\s*[^&\s;,]+/gi, '$1$2[REDACTED]')
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .replace(/\b(https?:\/\/[^\s"'<>]+)[?#][^\s"'<>]*/gi, '$1')
    .slice(0, max);
}

function safeUrl(value: unknown): { value: string; protocol: string; hostname: string; port: number | null; path: string } {
  if (typeof value !== 'string' || !value.trim() || value.length > 8192) {
    return { value: '', protocol: '', hostname: '', port: null, path: '' };
  }
  try {
    const parsed = new URL(value.trim(), 'http://remote-diagnostic.invalid');
    const nested = parsed.searchParams.get('path');
    if (nested && /^(https?|wss?):\/\//i.test(nested)) return safeUrl(nested);
    const relative = parsed.hostname === 'remote-diagnostic.invalid';
    const protocol = relative ? '' : parsed.protocol;
    const hostname = relative ? '' : parsed.hostname;
    const portNumber = relative ? null : Number(parsed.port || (
      parsed.protocol === 'https:' || parsed.protocol === 'wss:' ? 443 :
      parsed.protocol === 'http:' || parsed.protocol === 'ws:' ? 80 : 0
    )) || null;
    const path = parsed.pathname || '/';
    const authority = relative ? '' : protocol + '//' + hostname + (parsed.port ? ':' + parsed.port : '');
    return { value: (authority + path).slice(0, 900), protocol, hostname, port: portNumber, path: path.slice(0, 500) };
  } catch {
    return { value: shortText(value, 300).split(/[?#]/, 1)[0], protocol: '', hostname: '', port: null, path: '' };
  }
}

function safeDetails(value: unknown): Record<string, string | number | boolean | null> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const allowed = new Set([
    'redirected','contentType','contentLength','elapsedMs','readyState','closeCode',
    'closeReason','line','column','sourceFile','configuredPort','upstreamPort',
    'protocol','frameLoaded','httpStatus','reason','host','port','path',
    'phase','documentTitle','domElementCount','bodyTextLength','bodyHtmlLength','scriptCount','linkCount','formCount','imageCount','frameCount','metaRefreshCount',
    'resourceType','initiatorType','tagName','result','durationMs','startTimeMs','responseEndMs','transferSize','encodedBodySize','decodedBodySize',
    'navigationType','routed','delaySeconds','consoleMethod','argumentCount','readyState','errorName','allowInvalidTls'
  ]);
  const output: Record<string, string | number | boolean | null> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!allowed.has(key)) continue;
    if (typeof raw === 'number' && Number.isFinite(raw)) output[key] = raw;
    else if (typeof raw === 'boolean') output[key] = raw;
    else if (raw === null) output[key] = null;
    else if (typeof raw === 'string') {
      output[key] = key.toLowerCase().includes('url') || key === 'sourceFile' || key === 'path'
        ? safeUrl(raw).value
        : shortText(raw, 180);
    }
  }
  return output;
}

export function writeRemoteDiagnostic(db: Database.Database, sessionId: string, input: RemoteDiagnosticInput): void {
  const sourceValue = shortText(input.source, 30);
  const source = ['system','proxy','websocket','browser','ui'].includes(sourceValue) ? sourceValue : 'browser';
  const event = shortText(input.event, 80).replace(/[^a-z0-9_.:-]/gi, '_') || 'unknown';
  const severityValue = shortText(input.severity, 20).toLowerCase();
  const severity = ['info','warning','error'].includes(severityValue) ? severityValue : 'info';
  const method = shortText(input.method, 12).toUpperCase();
  const requested = safeUrl(input.url);
  const target = safeUrl(input.targetUrl);
  const primary = target.hostname ? target : requested;
  const status = Number(input.statusCode);
  const statusCode = Number.isInteger(status) && status >= 0 && status <= 599 ? status : null;
  const code = shortText(input.code, 80);
  const message = shortText(input.message, 500);
  const details = JSON.stringify(safeDetails(input.details));
  db.prepare('INSERT INTO device_remote_diagnostics(id,session_id,created_at,source,event_type,severity,method,requested_url,target_url,protocol,hostname,port,status_code,error_code,error_message,details_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(randomUUID(),sessionId,Date.now(),source,event,severity,method || null,requested.value || null,target.value || null,primary.protocol || null,primary.hostname || null,primary.port,statusCode,code || null,message || null,details);
  db.prepare('DELETE FROM device_remote_diagnostics WHERE session_id=? AND id NOT IN (SELECT id FROM device_remote_diagnostics WHERE session_id=? ORDER BY created_at DESC LIMIT 500)')
    .run(sessionId,sessionId);
  db.prepare('DELETE FROM device_remote_diagnostics WHERE created_at < ?').run(Date.now() - 7 * 24 * 60 * 60 * 1000);
}
