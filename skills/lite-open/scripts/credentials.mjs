import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const explicitHome = process.env.LITE_OPEN_HOME?.trim();
const sharedHome = process.env.AI_SKILLS_HOME?.trim() || join(homedir(), '.ai-skills');
const runtimeHome = explicitHome ? resolve(explicitHome) : resolve(sharedHome, 'lite-open');
const configDir = join(runtimeHome, 'config');
const credentialsPath = join(configDir, 'credentials.json');
const lockPath = join(configDir, 'credentials.lock');
const sources = ['figma', 'web'];
const excludedHeaders = ['host', 'content-length', 'transfer-encoding', 'connection', 'proxy-authorization', 'accept-encoding'];

function parseObject(text, label) {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // JSON parser errors can expose parts of the credential input.
  }
  throw new Error(`${label} must be a JSON object.`);
}

function readStoredCredentials() {
  try {
    return parseObject(readFileSync(credentialsPath, 'utf8'), 'The credentials file');
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

function httpUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    // Report the same error without echoing the supplied URL.
  }
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Provide an HTTP(S) request URL without embedded credentials.');
  }
  return url;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function requireWebHttps(url) {
  if (url.protocol !== 'https:') throw new Error('Web credentials require an HTTPS request URL.');
}

function showCredentials(stored) {
  const webUrls = Object.values(stored.web ?? {}).filter((record) => record?.url).map((record) => httpUrl(record.url));
  console.log(JSON.stringify({
    runtimeHome,
    credentialsPath,
    webHosts: [...new Set(webUrls.map((url) => url.hostname))],
    webOrigins: [...new Set(webUrls.map((url) => url.origin))],
    hasFigma: Boolean(stored.figma?.token),
  }, null, 2));
}

async function lockCredentials() {
  mkdirSync(configDir, { recursive: true, mode: 0o700 });
  const deadline = Date.now() + 5000;
  while (true) {
    try {
      return openSync(lockPath, 'wx', 0o600);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw new Error(`Timed out waiting for the credential save lock: ${lockPath}`);
      await delay(50);
    }
  }
}

async function saveCredentials(source, requestUrl, input) {
  const updatedAt = new Date().toISOString();
  const url = source === 'web' ? httpUrl(requestUrl) : null;
  let record;
  if (!url) {
    const token = text(input.token);
    if (!token) throw new Error('Figma credentials require token.');
    record = { token, updatedAt };
  } else {
    requireWebHttps(url);
    const headers = webHeaders({}, input);
    if ([...headers].length === 0) throw new Error('Web credentials require cookie or headers.');
    const cookie = headers.get('cookie') ?? undefined;
    headers.delete('cookie');
    record = { url: url.href, cookie, headers: Object.fromEntries(headers), updatedAt };
  }

  const temporaryPath = join(configDir, `.credentials-${randomUUID()}.tmp`);
  const lock = await lockCredentials();
  try {
    const stored = readStoredCredentials();
    if (url) {
      stored.web = { ...stored.web, [url.origin]: record };
    } else {
      stored.figma = record;
    }
    writeFileSync(temporaryPath, `${JSON.stringify(stored, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temporaryPath, credentialsPath);
  } finally {
    try {
      rmSync(temporaryPath, { force: true });
    } finally {
      closeSync(lock);
      rmSync(lockPath);
    }
  }
}

function webHeaders(saved, input) {
  const headers = new Headers(saved.headers);
  if (saved.cookie) headers.set('cookie', saved.cookie);
  for (const [name, value] of new Headers(input.headers)) headers.set(name, value);
  if (text(input.cookie)) headers.set('cookie', input.cookie);
  for (const name of excludedHeaders) headers.delete(name);
  return headers;
}

function curlOption(name, value) {
  // These control characters have no equivalent escape in curl's config format.
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) {
    throw new Error('The request contains unsupported control characters.');
  }
  return `${name} = ${JSON.stringify(value)}`;
}

function readWeb(url, input, option) {
  requireWebHttps(url);
  let saved;
  if (option !== '--request' || input.useSavedCredentials === true) {
    const { web } = readStoredCredentials();
    saved = web?.[url.origin] ?? web?.[url.hostname];
    if (!saved?.url || httpUrl(saved.url).origin !== url.origin) {
      throw new Error('No web credentials saved for this origin.');
    }
    const requestHeaders = new Headers(input.headers);
    if (input.cookie !== undefined || requestHeaders.has('cookie') || requestHeaders.has('authorization')) {
      throw new Error('Pass explicit credentials without useSavedCredentials.');
    }
  }

  const method = text(input.method).toUpperCase() || 'GET';
  if (!['GET', 'POST'].includes(method) || (input.body !== undefined && (method !== 'POST' || typeof input.body !== 'string'))) {
    throw new Error('Use GET or a read-only POST query with an optional text body.');
  }

  const target = option === '--saved-url' ? saved.url : url.href;
  // Pass only reconstructed options on stdin so credentials never enter the process arguments.
  const config = [curlOption('url', target), curlOption('request', method)];
  for (const [name, value] of webHeaders(saved ?? {}, input)) {
    config.push(curlOption('header', value ? `${name}: ${value}` : `${name};`));
  }
  if (input.body !== undefined) config.push(curlOption('data-raw', input.body));

  const response = spawnSync('curl', [
    '--disable', '--silent', '--compressed', '--globoff', '--proto', '=https',
    '--max-time', '30', '--write-out', '\n%{http_code}', '--config', '-',
  ], { input: `${config.join('\n')}\n`, maxBuffer: 16 * 1024 * 1024 });
  if (response.error?.code === 'ENOENT') throw new Error('curl is required for web requests.');
  if (response.error || response.status !== 0) throw new Error('curl request failed.');
  const status = Number(response.stdout.subarray(-3).toString());
  if (status < 200 || status >= 300) throw new Error(`Request returned HTTP ${status}.`);
  return response.stdout.subarray(0, -4);
}

async function readFigma(url, input) {
  if (url.origin !== 'https://api.figma.com') throw new Error('Use the official Figma API origin.');
  const token = text(input.token) || text(readStoredCredentials().figma?.token) || text(process.env.FIGMA_TOKEN);
  if (!token) throw new Error('Missing FIGMA_TOKEN.');
  const response = await fetch(url, {
    headers: { 'X-Figma-Token': token },
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Request returned HTTP ${response.status}.`);
  return response.text();
}

async function main([command, source, requestUrl, option, ...extra]) {
  if (command === 'show' && !source) return showCredentials(readStoredCredentials());
  if (command === 'save' && sources.includes(source) && !option && !extra.length && (source === 'figma' ? !requestUrl : requestUrl)) {
    return saveCredentials(source, requestUrl, parseObject(readFileSync(0, 'utf8'), 'Standard input'));
  }
  const noSave = option === '--request' && extra.length === 1 && extra[0] === '--no-save';
  const validReadOption = !option || option === '--request' || (option === '--saved-url' && source === 'web');
  if (command === 'read' && sources.includes(source) && requestUrl && validReadOption && (!extra.length || noSave)) {
    const input = option === '--request' ? parseObject(readFileSync(0, 'utf8'), 'Standard input') : {};
    const url = httpUrl(requestUrl);
    const output = await (source === 'figma' ? readFigma(url, input) : readWeb(url, input, option));
    const hasNewCredentials = source === 'figma'
      ? Boolean(text(input.token))
      : option === '--request' && input.useSavedCredentials !== true && [...webHeaders({}, input)].length > 0;
    if (hasNewCredentials && !noSave) await saveCredentials(source, requestUrl, input);
    process.stdout.write(output);
    return;
  }
  throw new Error('Expected show, save <source> [request-url], or read <source> <request-url> [option].');
}

main(process.argv.slice(2)).catch((error) => {
  // Built-in URL, header and fetch errors can include sensitive input.
  console.error(error.constructor === Error ? error.message : 'Invalid input or request failed.');
  process.exitCode = 1;
});
