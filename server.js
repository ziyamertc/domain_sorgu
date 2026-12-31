import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath, domainToASCII } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = '127.0.0.1';

const BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';
// TLD'ler IANA RDAP listesinde olmadiginda kullanilacak bilinen sunucular.
const EXTRA_RDAP = {
  io: 'https://rdap.identitydigital.services/rdap/',
  co: 'https://rdap.centralnic.com/co/',
  me: 'https://rdap.identitydigital.services/rdap/',
  cc: 'https://tld-rdap.verisign.com/cc/v1/',
  tv: 'https://tld-rdap.verisign.com/tv/v1/',
};
const RDAP_ORG = 'https://rdap.org/domain/';

let bootstrapCache = { at: 0, map: null };
const resultCache = new Map();
const CACHE_TTL = 10 * 60 * 1000;

async function fetchWithTimeout(url, options = {}, ms = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function getRdapMap() {
  if (bootstrapCache.map && Date.now() - bootstrapCache.at < 24 * 60 * 60 * 1000) {
    return bootstrapCache.map;
  }
  const map = {};
  try {
    const res = await fetchWithTimeout(BOOTSTRAP_URL, {}, 10000);
    if (res.ok) {
      const data = await res.json();
      for (const [tlds, urls] of data.services || []) {
        for (const tld of tlds) map[tld] = urls[0];
      }
    }
  } catch {
    // Bootstrap alinamazsa bilinen sunucular ve rdap.org kullanilir.
  }
  bootstrapCache = { at: Date.now(), map };
  return map;
}

class LookupError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

function normalizeDomain(input) {
  let raw = String(input || '').trim().toLowerCase();
  raw = raw.replace(/^[a-z]+:\/\//, '');
  raw = raw.split(/[/?#]/)[0];
  raw = raw.replace(/^www\./, '');
  raw = raw.replace(/\.+$/, '');
  if (!raw) throw new LookupError('Lütfen bir alan adı girin.', 400);
  if (raw.includes(' ')) throw new LookupError('Alan adı boşluk içeremez.', 400);
  const ascii = domainToASCII(raw);
  if (!ascii) throw new LookupError('Geçersiz alan adı.', 400);
  const labels = ascii.split('.');
  const tld = labels[labels.length - 1];
  if (labels.length < 2 || !/^[a-z0-9-]{2,}$/.test(tld) || labels.some((l) => !l || l.length > 63)) {
    throw new LookupError('Geçersiz alan adı. Örnek: example.com', 400);
  }
  return { ascii, tld };
}

function getRegistrar(rdap) {
  const entities = rdap.entities || [];
  const findRegistrar = (list) => {
    for (const ent of list || []) {
      if ((ent.roles || []).includes('registrar')) {
        const vcard = ent.vcardArray?.[1] || [];
        const fn = vcard.find((v) => v[0] === 'fn');
        if (fn && fn[3]) return String(fn[3]);
      }
      const nested = findRegistrar(ent.entities);
      if (nested) return nested;
    }
    return null;
  };
  return findRegistrar(entities);
}

function getEventDate(rdap, action) {
  const ev = (rdap.events || []).find((e) => String(e.eventAction || '').toLowerCase() === action);
  if (!ev?.eventDate) return null;
  const d = new Date(ev.eventDate);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function lookupRdap(domain, tld) {
  const map = await getRdapMap();
  const base = map[tld] || EXTRA_RDAP[tld];
  const candidates = [];
  if (base) candidates.push(base.endsWith('/') ? base : base + '/');
  candidates.push(null); // rdap.org yonlendirmesi

  let networkError = null;
  for (const b of candidates) {
    const url = b ? `${b}domain/${encodeURIComponent(domain)}` : RDAP_ORG + encodeURIComponent(domain);
    try {
      const res = await fetchWithTimeout(url, {
        headers: { Accept: 'application/rdap+json, application/json' },
        redirect: 'follow',
      });
      if (res.status === 404) {
        // Sunucu cevap verdi ama kayit yok: diger kaynagi denemek anlamsiz olabilir, yine de bakalim.
        networkError = networkError || 'notfound';
        continue;
      }
      if (!res.ok) {
        networkError = networkError || `http_${res.status}`;
        continue;
      }
      const rdap = await res.json();
      const createdAt = getEventDate(rdap, 'registration');
      const expiresAt = getEventDate(rdap, 'expiration');
      if (!createdAt && !expiresAt) {
        networkError = networkError || 'nodata';
        continue;
      }
      return {
        source: 'RDAP',
        domain: rdap.ldhName ? rdap.ldhName.toLowerCase() : domain,
        registrar: getRegistrar(rdap),
        statuses: Array.isArray(rdap.status) ? rdap.status : [],
        createdAt,
        expiresAt,
      };
    } catch (err) {
      networkError = networkError || err.name || 'error';
    }
  }
  if (networkError === 'notfound') {
    throw new LookupError('Bu alan adı kayıtlı değil veya kayıt bilgisi bulunamadı.', 404);
  }
  throw new LookupError('Kayıt bilgisi alınamadı. Lütfen tekrar deneyin.', 502);
}

function whoisQuery(host, query, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(43, host);
    let data = '';
    const done = (err) => {
      socket.destroy();
      err ? reject(err) : resolve(data);
    };
    socket.setTimeout(timeoutMs, () => done(new Error('timeout')));
    socket.on('connect', () => socket.write(query + '\r\n'));
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.length > 200000) done();
    });
    socket.on('end', () => done());
    socket.on('error', (err) => done(err));
  });
}

function parseWhoisDate(text) {
  const d = new Date(text.replace(/\.$/, '').trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

async function lookupWhoisTr(domain) {
  let text;
  try {
    text = await whoisQuery('whois.trabis.gov.tr', domain);
  } catch {
    throw new LookupError('Kayıt bilgisi alınamadı. Lütfen tekrar deneyin.', 502);
  }
  if (/No match|not found|Bulunamadı/i.test(text) || !/Domain Name:/i.test(text)) {
    throw new LookupError('Bu alan adı kayıtlı değil veya kayıt bilgisi bulunamadı.', 404);
  }
  const createdMatch = text.match(/Created on\.*:\s*(.+)/i);
  const expiresMatch = text.match(/Expires on\.*:\s*(.+)/i);
  const statusMatch = text.match(/Domain Status:\s*(.+)/i);
  const registrarBlock = text.split(/\*\*\s*Registrar:/i)[1] || '';
  const orgMatch = registrarBlock.match(/Organization Name\s*:\s*(.+)/i);
  const createdAt = createdMatch ? parseWhoisDate(createdMatch[1]) : null;
  const expiresAt = expiresMatch ? parseWhoisDate(expiresMatch[1]) : null;
  if (!createdAt && !expiresAt) {
    throw new LookupError('Kayıt bilgisi alınamadı. Lütfen tekrar deneyin.', 502);
  }
  return {
    source: 'WHOIS',
    domain,
    registrar: orgMatch ? orgMatch[1].trim() : null,
    statuses: statusMatch ? [statusMatch[1].trim()] : [],
    createdAt,
    expiresAt,
  };
}

function buildResult(base) {
  const now = new Date();
  const DAY = 24 * 60 * 60 * 1000;
  const { createdAt, expiresAt } = base;
  const startOfToday = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

  let daysRemaining = null;
  let expired = false;
  let elapsedDays = null;
  let totalDays = null;
  let progress = null;

  if (expiresAt) {
    const expiryDay = Date.UTC(expiresAt.getUTCFullYear(), expiresAt.getUTCMonth(), expiresAt.getUTCDate());
    daysRemaining = Math.round((expiryDay - startOfToday) / DAY);
    expired = daysRemaining < 0;
    if (createdAt) {
      totalDays = Math.max(0, Math.round((expiresAt - createdAt) / DAY));
      elapsedDays = Math.max(0, Math.min(totalDays, Math.round((now - createdAt) / DAY)));
      progress = totalDays > 0 ? elapsedDays / totalDays : null;
    }
  }

  return {
    domain: base.domain,
    registrar: base.registrar || null,
    statuses: base.statuses || [],
    source: base.source,
    createdAt: createdAt ? createdAt.toISOString() : null,
    expiresAt: expiresAt ? expiresAt.toISOString() : null,
    daysRemaining,
    expired,
    elapsedDays,
    totalDays,
    progress,
    checkedAt: now.toISOString(),
  };
}

async function lookup(input) {
  const { ascii, tld } = normalizeDomain(input);
  const cached = resultCache.get(ascii);
  if (cached && Date.now() - cached.at < CACHE_TTL) return cached.value;

  let raw;
  if (tld === 'tr') {
    // .tr uzantisi icin RDAP yok; TRABIS WHOIS sunucusu kullanilir.
    raw = await lookupWhoisTr(ascii);
  } else {
    try {
      raw = await lookupRdap(ascii, tld);
    } catch (err) {
      throw err;
    }
  }
  const value = buildResult(raw);
  resultCache.set(ascii, { at: Date.now(), value });
  if (resultCache.size > 500) resultCache.delete(resultCache.keys().next().value);
  return value;
}

// Boşta olan bir alan adı için popüler uzantıları kontrol eder.
const AVAIL_TLDS = ['com', 'net', 'org', 'io', 'dev', 'app', 'me', 'tr'];

async function checkAvailability(input) {
  const raw = String(input || '').trim().toLowerCase().replace(/^www\./, '');
  const label = domainToASCII(raw);
  if (!label || !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) {
    throw new LookupError('Geçersiz alan adı.', 400);
  }
  const results = await Promise.all(AVAIL_TLDS.map(async (tld) => {
    const domain = `${label}.${tld}`;
    try {
      await lookup(domain);
      return { domain, tld, status: 'taken' };
    } catch (err) {
      if (err instanceof LookupError && err.status === 404) return { domain, tld, status: 'free' };
      return { domain, tld, status: 'unknown' };
    }
  }));
  return { name: label, results };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

export function createServer() {
  return http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || HOST}`);
  if (url.pathname === '/api/lookup') {
    try {
      const data = await lookup(url.searchParams.get('domain'));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    } catch (err) {
      const status = err instanceof LookupError ? err.status : 500;
      const message = err instanceof LookupError ? err.message : 'Beklenmeyen bir hata oluştu.';
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: message }));
    }
    return;
  }

  if (url.pathname === '/api/availability') {
    try {
      const data = await checkAvailability(url.searchParams.get('name'));
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    } catch (err) {
      const status = err instanceof LookupError ? err.status : 500;
      const message = err instanceof LookupError ? err.message : 'Beklenmeyen bir hata oluştu.';
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: message }));
    }
    return;
  }

  let filePath = path.join(__dirname, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  try {
    const data = await fs.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bulunamadı');
  }
  });
}

// Belirtilen portta dinlemeye başlar. port 0 verilirse boş bir port seçilir.
export function startServer(port = PORT, host = HOST) {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(port, host, () => resolve({ server: srv, port: srv.address().port, host }));
  });
}

// Doğrudan `node server.js` ile çalıştırıldığında web sunucusunu açar.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  startServer()
    .then(({ port, host }) => {
      console.log(`Domain sorgu uygulaması çalışıyor: http://${host}:${port}`);
    })
    .catch((err) => {
      console.error('Sunucu başlatılamadı:', err.message);
      process.exit(1);
    });
}
